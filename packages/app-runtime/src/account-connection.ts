import {
  accountConnectionPath,
  appUserDistinctId,
  connectionReturn,
  hasAppAccess,
  userConnectionEntrypoint,
  type appCaller,
} from "@platform/contracts";
import type { z } from "zod";
import { appTarget } from "./service-target.ts";
import { userConnection } from "./user-connections.ts";
import type { ParentEnvironment, PublishedApp } from "./types.ts";

const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };

/** Why connecting did not finish, as the person's return page receives it in `connectionError`. */
type ConnectionError = "access" | "failed";

// A frame's new-tab link carries the page to return to, since the new tab's referrer is the
// frame's page, and the person who opened it, since the new tab can be signed in as someone else.
// `done` marks the page the new tab ends on, instead of opening the app a second time.
const [returnParameter, callerParameter, doneParameter] = ["return", "for", "done"];

// The page of the app the person opened the link from, or the app's start page.
const returnPage = (request: Request, origin: string) => {
  const carried = new URL(request.url).searchParams.get(returnParameter);

  if (carried !== null) return connectionReturn(origin, carried) ?? new URL("/", origin);

  try {
    const page = new URL(request.headers.get("referer") ?? "");

    if (page.origin === new URL(origin).origin)
      return connectionReturn(origin, `${page.pathname}${page.search}`) ?? new URL("/", origin);
  } catch {
    // Without a usable referrer, the person returns to the start page.
  }

  return new URL("/", origin);
};

const escape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

type Page = {
  title: string;
  text: string;
  actions?: { label: string; href: string; newTab?: boolean; primary?: boolean }[];
  script?: string;
  frameAncestors?: string[];
};

const page = ({ title, text, actions = [], script, frameAncestors = [] }: Page) => {
  const nonce = crypto.randomUUID();

  const links = actions
    .map(
      ({ label, href, newTab, primary }) =>
        `<a class="${primary ? "primary" : "secondary"}" href="${escape(href)}"${
          newTab ? ' target="_blank" rel="noopener"' : ""
        }>${escape(label)}</a>`,
    )
    .join("\n");

  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style nonce="${nonce}">
body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 15px/1.5 system-ui, sans-serif; color: #18181b; background: #fff; }
main { max-width: 28rem; padding: 1.5rem; text-align: center; }
h1 { font-size: 1.125rem; margin: 0 0 0.5rem; }
p { margin: 0 0 1.25rem; color: #52525b; }
.primary { display: inline-block; padding: 0.5rem 1rem; border-radius: 0.5rem; background: #18181b; color: #fff; font-weight: 600; text-decoration: none; }
.secondary { display: block; margin-top: 1rem; color: inherit; }
@media (prefers-color-scheme: dark) {
  body { color: #fafafa; background: #09090b; }
  p { color: #a1a1aa; }
  .primary { background: #fafafa; color: #18181b; }
}
</style>
</head>
<body>
<main>
<h1>${escape(title)}</h1>
<p>${escape(text)}</p>
${links}
</main>${script ? `\n<script nonce="${nonce}">${script}</script>` : ""}
</body>
</html>`;

  return new Response(body, {
    headers: {
      ...headers,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": [
        "default-src 'none'",
        `style-src 'nonce-${nonce}'`,
        ...(script ? [`script-src 'nonce-${nonce}'`] : []),
        "base-uri 'none'",
        "form-action 'none'",
        `frame-ancestors ${["'self'", ...frameAncestors].join(" ")}`,
      ].join("; "),
    },
  });
};

// Once the person has left for the new tab and comes back, the frame reopens the app, which
// then finds the account connected. Clients that report neither event keep the back link.
const returnOnFocus = `const destination = document.querySelector(".secondary").href;
let opened = false;
let away = false;
document.querySelector(".primary").addEventListener("click", () => { opened = true; });
const leave = () => { if (opened) away = true; };
const back = () => { if (away && document.visibilityState === "visible") location.replace(destination); };
addEventListener("blur", leave);
addEventListener("focus", back);
document.addEventListener("visibilitychange", () => (document.hidden ? leave() : back()));`;

/**
 * Account providers refuse to show their sign-in inside a frame, such as an app embedded in
 * Microsoft Teams. There the person continues in a new tab and the frame returns to the app.
 */
const newTabPage = (
  request: Request,
  destination: URL,
  caller: string,
  frameAncestors: string[],
) => {
  const link = new URL(request.url);
  link.searchParams.set(returnParameter, `${destination.pathname}${destination.search}`);
  link.searchParams.set(callerParameter, caller);

  return page({
    title: "Connect your account",
    text: "The sign-in can't open inside this window. Continue in a new tab, then come back here.",
    actions: [
      { label: "Continue in a new tab", href: link.href, newTab: true, primary: true },
      { label: "Back to the app", href: destination.href },
    ],
    script: returnOnFocus,
    frameAncestors,
  });
};

// Where the new tab ends. The app stays open only in the frame the person came from.
const donePage = (request: Request) => {
  const url = new URL(request.url);
  const error = url.searchParams.get("connectionError");

  if (error === null)
    return page({
      title: "Account connected",
      text: "You can close this tab and go back to the app.",
    });

  if (error === "access")
    return page({
      title: "You can't connect this account",
      text: "You don't have access to this connection. Ask your administrator for access.",
    });

  const retry = new URL(url);
  retry.searchParams.delete(doneParameter);
  retry.searchParams.delete("connectionError");

  return page({
    title: "Connecting didn't finish",
    text: "Try again, or close this tab and go back to the app.",
    actions: [{ label: "Try again", href: retry.href, primary: true }],
  });
};

/**
 * Sends the signed-in person to connect their account in the connector the app binds as the
 * path's name, then back to the page they came from. Only pages of this app are destinations,
 * and the ticket is made on this request, so the link never expires. When connecting cannot
 * start, they come back at once with the reason in `connectionError`. Opened inside a frame,
 * the link offers a new tab first, which ends on its own page.
 */
export const connectAccount = async (
  request: Request,
  environment: ParentEnvironment,
  context: ExecutionContext,
  app: PublishedApp,
  caller: z.infer<typeof appCaller>,
  frameAncestors: string[],
) => {
  const url = new URL(request.url);
  const name = url.pathname.slice(accountConnectionPath.length);
  const grant = Object.hasOwn(app.capabilities, name) ? app.capabilities[name] : undefined;
  const origin = app.origin ?? `https://${app.hostname}`;
  const destination = returnPage(request, origin);
  const person = await appUserDistinctId(caller);

  if (["iframe", "frame"].includes(request.headers.get("sec-fetch-dest") ?? ""))
    return newTabPage(request, destination, person, frameAncestors);

  // A new tab from a frame ends on its own page, and connects only the person from the frame.
  const fromFrame = url.searchParams.has(returnParameter);

  if (fromFrame && url.searchParams.has(doneParameter)) return donePage(request);

  if (fromFrame && url.searchParams.get(callerParameter) !== person)
    return page({
      title: "Signed in with another account",
      text: `This browser is signed in as ${caller.name || "someone else"}, but the app you came from uses another account. Open this page in a browser signed in with that account.`,
    });

  const completion = fromFrame ? new URL(`${url.pathname}${url.search}`, origin) : destination;

  if (fromFrame) completion.searchParams.set(doneParameter, "");

  const redirect = (location: string) =>
    new Response(null, { status: 303, headers: { ...headers, location } });

  const back = (error: ConnectionError) => {
    completion.searchParams.set("connectionError", error);

    return redirect(completion.href);
  };

  try {
    const target = grant
      ? await appTarget(environment, grant.organizationId, grant.hostname, userConnectionEntrypoint)
      : null;

    if (!grant || !target || target.app.appId !== grant.app) return back("failed");

    // The auth proxy applies the connector's groups when the browser opens it; check them here
    // instead, so the person stays in the app.
    const groups = (request.headers.get("x-auth-request-groups") ?? "").split(",").filter(Boolean);

    if (!hasAppAccess(target.route.access.groups, groups)) return back("access");

    const connection = userConnection(
      environment,
      context,
      target.app,
      grant.organizationId,
      caller,
    );

    return redirect((await connection.prepare(completion.href)).url);
  } catch {
    // Connector errors can contain provider data or credentials. Do not relay them.
    return back("failed");
  }
};

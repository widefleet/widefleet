import {
  accountConnectionPath,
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

// Carries the return page from a frame's new-tab link, whose referrer is the link page itself.
const returnParameter = "return";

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

const attribute = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

/**
 * Account providers refuse to show their sign-in inside a frame, such as an app embedded in
 * Microsoft Teams. There the person continues in a new tab, which returns to the same page.
 */
const newTabPage = (request: Request, destination: URL, frameAncestors: string[]) => {
  const link = new URL(request.url);
  link.searchParams.set(returnParameter, `${destination.pathname}${destination.search}`);
  const nonce = crypto.randomUUID();

  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect your account</title>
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
<h1>Connect your account</h1>
<p>The sign-in can't open inside this window. Continue in a new tab, then come back here.</p>
<a class="primary" href="${attribute(link.href)}" target="_blank" rel="noopener">Continue in a new tab</a>
<a class="secondary" href="${attribute(destination.href)}">Back to the app</a>
</main>
</body>
</html>`;

  return new Response(body, {
    headers: {
      ...headers,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": [
        "default-src 'none'",
        `style-src 'nonce-${nonce}'`,
        "base-uri 'none'",
        "form-action 'none'",
        `frame-ancestors ${["'self'", ...frameAncestors].join(" ")}`,
      ].join("; "),
    },
  });
};

/**
 * Sends the signed-in person to connect their account in the connector the app binds as the
 * path's name, then back to the page they came from. Only pages of this app are destinations,
 * and the ticket is made on this request, so the link never expires. When connecting cannot
 * start, they come back at once with the reason in `connectionError`. Opened inside a frame,
 * the link offers a new tab first.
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
  const destination = returnPage(request, app.origin ?? `https://${app.hostname}`);

  if (["iframe", "frame"].includes(request.headers.get("sec-fetch-dest") ?? ""))
    return newTabPage(request, destination, frameAncestors);

  const redirect = (location: string) =>
    new Response(null, { status: 303, headers: { ...headers, location } });

  const back = (error: ConnectionError) => {
    destination.searchParams.set("connectionError", error);

    return redirect(destination.href);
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

    return redirect((await connection.prepare(destination.href)).url);
  } catch {
    // Connector errors can contain provider data or credentials. Do not relay them.
    return back("failed");
  }
};

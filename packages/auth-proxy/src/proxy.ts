import { appAccessSnapshot, appCaller, hasAppAccess, picturePath } from "@platform/contracts";
import type { WebSocket as HandshakeSocket } from "@cloudflare/workers-types";
import { z } from "zod";
import { companyCookie, createAuthentication, cookiePrefix } from "./authentication.ts";
import {
  browserIdentity,
  browserLoginPath,
  signInBrowser,
  type BrowserLogin,
} from "./browser-login.ts";
import { authConfiguration, type AuthConfiguration } from "./configuration.ts";
import {
  clearEmbeddedSession,
  EmbeddedSignInFailure,
  embeddedIdentity,
  embeddedPage,
  embeddedPath,
  signInEmbedded,
} from "./embedded.ts";
import { issuer, proxyIdentity } from "./identity.ts";
import { pictureStore, type PictureStorage } from "./picture.ts";
import { authorization, failureSummary } from "./company-authorization.ts";

// A person proved their identity to the organization: at sign-in, when an expired
// session is renewed and when a host token starts an embedded session.
export interface AppUserActivity {
  trigger: "sign_in" | "renewal" | "embedded_sign_in";
  issuer: string;
  identity: z.infer<typeof proxyIdentity>;
  hostname?: string;
}

interface Apps {
  // Routes published by earlier releases name no people; the proxy reads them as rules.
  resolve: (hostname: string) => Promise<z.input<typeof appAccessSnapshot> | null>;
  pictures: PictureStorage;
  fetch: (request: Request, caller: z.infer<typeof appCaller>) => Promise<Response>;
  observe?: (activity: AppUserActivity) => void;
  // Consumes the pending browser login a link's code names, once. Without it, browser-login
  // links are not served.
  browserLogins?: { redeem: (code: string) => Promise<BrowserLogin | null> } | undefined;
}

// Workers runtimes carry the socket of a WebSocket handshake on its response.
const webSocket = z.object({
  webSocket: z.custom<HandshakeSocket>((value) => value !== null && value !== undefined),
});

const response = (status: number, message: string) =>
  new Response(message, {
    status,
    headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" },
  });

// Browsers keep a picture, or its absence, for a day, so a page full of colleagues asks the
// edge for each of them about once a day. The signed-in person's own path changes with it.
const pictureCaching = "private, max-age=86400";

// The subject in a picture path, as the app received it in `x-auth-request-picture`.
const pictureSubject = (segment: string) => {
  try {
    return decodeURIComponent(segment) || null;
  } catch {
    return null;
  }
};

const redirect = (url: string, headers = new Headers()) => {
  headers.set("location", url);
  headers.set("cache-control", "no-store");

  return new Response(null, { status: 302, headers });
};

const unambiguousCookies = (headers: Headers, prefix: string) => {
  const names = new Set<string>();

  for (const cookie of (headers.get("cookie") ?? "").split(";")) {
    const name = cookie.trim().split("=")[0] ?? "";

    if (!name.startsWith(`__Secure-${prefix}.`) && name !== `__Host-${prefix}.oauth_state`)
      continue;

    if (names.has(name)) return false;
    names.add(name);
  }

  return true;
};

export const createAuthProxy = (input: AuthConfiguration, apps: Apps) => {
  const configuration = authConfiguration.parse(input);
  const callback = new URL(configuration.redirectUrl);
  const basePath = `/oauth2/${configuration.organizationId}`;

  const appUrl = (url: URL) =>
    url.protocol === "https:" &&
    url.port === callback.port &&
    !url.username &&
    !url.password &&
    url.hostname.endsWith(`.${configuration.domain}`) &&
    url.hostname !== callback.hostname;

  const returnUrl = async (value: string | null) => {
    const parsed = z.url().safeParse(value);

    if (!parsed.success) return null;
    const url = new URL(parsed.data);

    return appUrl(url) && (await apps.resolve(url.hostname)) ? url : null;
  };

  const loginUrl = (url: URL) => {
    const target = new URL(`${basePath}/start`, callback);

    target.searchParams.set("rd", url.href);

    return target.href;
  };

  const embedded = embeddedPath(configuration.organizationId);

  const pictures = pictureStore(
    apps.pictures,
    configuration.organizationId,
    issuer(configuration.provider),
  );

  // An app's access rule names people by their identity under this organization's sign-in.
  const admits = (
    access: z.infer<typeof appAccessSnapshot>,
    identity: Pick<z.infer<typeof proxyIdentity>, "id" | "groups">,
  ) =>
    hasAppAccess(access, {
      issuer: issuer(configuration.provider),
      subject: identity.id,
      groups: identity.groups,
    });

  const observe = (activity: Omit<AppUserActivity, "issuer">) => {
    try {
      apps.observe?.({ ...activity, issuer: issuer(configuration.provider) });
    } catch {
      // Observation must not change sign-in or app responses.
    }
  };

  // Identity providers refuse to render their sign-in pages in frames, so a
  // framed app asks its embedding page for a host token instead.
  const embeddedLoginUrl = (url: URL) => {
    const target = new URL(embedded, callback);

    target.searchParams.set("rd", url.href);

    return target.href;
  };

  const embeddedSignIn = async (request: Request, url: URL) => {
    if (url.pathname === embedded && request.method === "GET") {
      const target = await returnUrl(url.searchParams.get("rd"));

      return target
        ? embeddedPage(configuration, target)
        : response(400, "Choose a registered app to sign in.");
    }

    if (url.pathname === `${embedded}/session` && request.method === "GET")
      return (await embeddedIdentity(configuration, request.headers))
        ? new Response(null, { status: 204, headers: { "cache-control": "no-store" } })
        : response(401, "Sign in to access this app.");

    if (url.pathname !== embedded || request.method !== "POST") return response(404, "Not found");

    // Only the sign-in page itself submits tokens. A JSON body also requires
    // a CORS preflight that this endpoint never grants.
    if (
      request.headers.get("origin") !== callback.origin ||
      !request.headers.get("content-type")?.startsWith("application/json")
    )
      return response(403, "Forbidden");

    const input = z
      .object({ token: z.string().min(1).max(16_384) })
      .safeParse(await request.json().catch(() => null));

    if (!input.success) return Response.json({ error: "invalid_token" }, { status: 400 });

    try {
      const headers = new Headers({ "cache-control": "no-store" });

      const session = await signInEmbedded(
        configuration,
        input.data.token,
        request.headers,
        pictures,
      );

      for (const cookie of session.cookies) headers.append("set-cookie", cookie);
      observe({ trigger: "embedded_sign_in", identity: session.identity });

      return new Response(null, { status: 204, headers });
    } catch (cause) {
      if (!(cause instanceof EmbeddedSignInFailure)) throw cause;
      const headers = new Headers({ "cache-control": "no-store" });

      if (cause.retryAfter) headers.set("retry-after", cause.retryAfter);

      return Response.json({ error: cause.code }, { status: cause.status, headers });
    }
  };

  const authentication = async (request: Request, url: URL) => {
    if (
      configuration.embeddingOrigins &&
      (url.pathname === embedded || url.pathname.startsWith(`${embedded}/`))
    )
      return embeddedSignIn(request, url);

    if (url.pathname === `${basePath}/error`)
      return response(401, "Company sign-in failed. Return to the app and try again.");

    if (url.pathname === `${basePath}/start` && request.method === "GET") {
      const target = await returnUrl(url.searchParams.get("rd"));

      if (!target) return response(400, "Choose a registered app to sign in.");
      const auth = await createAuthentication(configuration, true);

      const result = await auth.api.signInSocial({
        headers: request.headers,
        body: {
          provider: "company",
          callbackURL: target.href,
          errorCallbackURL: new URL(`${basePath}/error`, callback).href,
          disableRedirect: true,
        },
        asResponse: true,
      });

      if (!result.ok) return response(503, "Company sign-in is temporarily unavailable.");
      const destination = z.object({ url: z.url() }).parse(await result.json()).url;

      return redirect(destination, new Headers(result.headers));
    }

    if (url.pathname === `${basePath}/callback` && request.method === "GET") {
      if (["state", "code", "error"].some((key) => url.searchParams.getAll(key).length > 1))
        return response(400, "Invalid sign-in callback.");
      let verified: z.infer<typeof authorization> | undefined;

      const auth = await createAuthentication(
        configuration,
        true,
        (value) => {
          verified = value;
        },
        pictures,
      );

      const internal = new URL(url);

      internal.pathname = `${basePath}/callback/company`;
      const result = await auth.handler(new Request(internal, request));
      const headers = new Headers(result.headers);

      headers.set("cache-control", "no-store");
      const identity = proxyIdentity.safeParse(verified?.identity);

      // A verified identity alone does not complete sign-in; the session cookie does.
      if (
        identity.success &&
        result.headers
          .getSetCookie()
          .some((cookie) =>
            cookie.startsWith(`__Secure-${cookiePrefix(configuration)}.session_token=`),
          )
      )
        observe({ trigger: "sign_in", identity: identity.data });

      return new Response(result.body, { status: result.status, headers });
    }

    if (url.pathname === `${basePath}/sign_out` && request.method === "POST") {
      const auth = await createAuthentication(configuration, false);
      const internal = new URL(url);

      internal.pathname = `${basePath}/sign-out`;

      const result = await auth.handler(new Request(internal, request));

      if (!configuration.embeddingOrigins) return result;
      const signedOut = new Response(result.body, result);

      for (const cookie of clearEmbeddedSession(configuration, request.headers))
        signedOut.headers.append("set-cookie", cookie);

      return signedOut;
    }

    return response(404, "Not found");
  };

  return {
    async fetch(request: Request) {
      const url = new URL(request.url);

      if (!unambiguousCookies(request.headers, cookiePrefix(configuration)))
        return response(400, "Ambiguous sign-in cookies.");

      if (url.origin === callback.origin) {
        try {
          return await authentication(request, url);
        } catch {
          return response(503, "Company sign-in is temporarily unavailable.");
        }
      }

      if (!appUrl(url)) return response(404, "Not found");
      const resolved = await apps.resolve(url.hostname);

      if (!resolved) return response(404, "Not found");
      const access = appAccessSnapshot.parse(resolved);

      const picture = /^\/oauth2\/pictures\/([^/]+)$/.exec(url.pathname);

      if (url.pathname === browserLoginPath) {
        if (request.method !== "GET" || !apps.browserLogins) return response(404, "Not found");
        const code = url.searchParams.get("code");
        const login = code ? await apps.browserLogins.redeem(code) : null;

        const session = login
          ? await signInBrowser(configuration, login, url, request.headers)
          : null;

        if (!login || !session)
          return response(400, "This sign-in link is invalid, expired or already used.");

        if (!admits(access, login.identity))
          return response(403, "You do not have access to this app.");
        const headers = new Headers();

        for (const cookie of session.cookies) headers.append("set-cookie", cookie);

        return redirect(session.target.href, headers);
      }

      if (url.pathname.startsWith("/oauth2/") && !picture) {
        if (url.pathname !== "/oauth2/start" || request.method !== "GET")
          return response(404, "Not found");
        const target = await returnUrl(url.searchParams.get("rd") ?? url.origin);

        return target ? redirect(loginUrl(target)) : response(400, "Invalid sign-in destination.");
      }

      const auth = await createAuthentication(configuration, false);
      const session = await auth.api.getSession({ headers: request.headers });
      const verified = authorization.safeParse(session?.user.appAuthorization);

      let user = verified.success
        ? proxyIdentity.safeParse(verified.data.identity)
        : proxyIdentity.safeParse(null);

      let renewed: Response | undefined;

      const finish = (result: Response) => {
        for (const cookie of renewed?.headers.getSetCookie() ?? [])
          result.headers.append("set-cookie", cookie);

        return result;
      };

      if (verified.success && verified.data.expiresAt <= Date.now()) {
        try {
          const refreshing = await createAuthentication(configuration, true, undefined, pictures);
          renewed = await refreshing.api.renewAppSession({
            headers: request.headers,
            asResponse: true,
          });

          if (renewed.status === 401) user = proxyIdentity.safeParse(null);
          else if (renewed.status === 403)
            return finish(response(403, "You do not have access to this app."));
          else if (!renewed.ok) {
            const unavailable = response(503, "Company sign-in is temporarily unavailable.");
            const retryAfter = renewed.headers.get("retry-after");

            if (retryAfter) unavailable.headers.set("retry-after", retryAfter);

            return finish(unavailable);
          } else {
            user = proxyIdentity.safeParse(await renewed.json());

            if (user.success)
              observe({ trigger: "renewal", identity: user.data, hostname: url.hostname });
          }
        } catch (cause) {
          console.error("App session renewal failed", {
            stage: "proxy",
            ...failureSummary(cause),
          });

          return finish(response(503, "Company sign-in is temporarily unavailable."));
        }
      }

      // Embedded sessions have no refresh credential; the embedding page supplies
      // a new host token after they expire.
      if (!user.success && configuration.embeddingOrigins)
        user = proxyIdentity.safeParse(await embeddedIdentity(configuration, request.headers));

      // A browser an agent signed in to this app only, until the person's authorization expires.
      if (!user.success)
        user = proxyIdentity.safeParse(await browserIdentity(configuration, url, request.headers));

      if (!user.success) {
        return finish(
          request.headers.get("accept")?.includes("text/html")
            ? redirect(
                configuration.embeddingOrigins && request.headers.get("sec-fetch-dest") === "iframe"
                  ? embeddedLoginUrl(url)
                  : loginUrl(url),
              )
            : response(401, "Sign in to access this app."),
        );
      }

      if (!admits(access, user.data))
        return finish(response(403, "You do not have access to this app."));

      // Everyone who may use an app sees the pictures of the organization's people.
      if (picture) {
        if (request.method !== "GET") return finish(response(405, "Method not allowed"));

        const subject = pictureSubject(picture[1] ?? "");
        const stored = subject ? await pictures.read(subject) : null;

        if (!stored)
          return finish(
            new Response("Picture not found", {
              status: 404,
              headers: {
                "cache-control": pictureCaching,
                "content-type": "text/plain; charset=utf-8",
              },
            }),
          );
        const etag = `"${stored.version}"`;

        const headers = {
          etag,
          "cache-control": pictureCaching,
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
          "cross-origin-resource-policy": "same-origin",
        };

        return finish(
          request.headers.get("if-none-match") === etag
            ? new Response(null, { status: 304, headers })
            : new Response(stored.bytes, {
                headers: { ...headers, "content-type": stored.contentType },
              }),
        );
      }

      const headers = new Headers(request.headers);

      for (const key of request.headers.keys()) {
        if (
          ["cookie", "authorization", "proxy-authorization", "forwarded"].includes(key) ||
          key.startsWith("x-auth-request-") ||
          key.startsWith("x-forwarded-")
        )
          headers.delete(key);
      }

      headers.set("x-auth-request-user", user.data.id);
      headers.set("x-auth-request-preferred-username", user.data.name);

      if (user.data.email) headers.set("x-auth-request-email", user.data.email);
      headers.set("x-auth-request-groups", user.data.groups.join(","));

      if (user.data.picture)
        headers.set(
          "x-auth-request-picture",
          `${picturePath(user.data.id)}?v=${user.data.picture}`,
        );

      const caller = appCaller.parse({
        issuer: issuer(configuration.provider),
        subject: user.data.id,
        name: user.data.name,
      });

      const cookies = (request.headers.get("cookie") ?? "")
        .split(";")
        .filter((value) => !companyCookie(value.trim().split("=")[0] ?? ""));

      if (cookies.some((value) => value.trim())) headers.set("cookie", cookies.join(";"));

      const result = await apps
        .fetch(new Request(request, { headers, redirect: "manual" }), caller)
        .catch((cause: unknown) => {
          if (!renewed?.headers.getSetCookie().length) throw cause;

          return response(502, "The app is temporarily unavailable.");
        });

      // A WebSocket handshake keeps its socket and gets the same cookies as any other response.
      const handshake = webSocket.safeParse(result);

      const outgoing = handshake.success
        ? new Response(null, { status: 101, headers: result.headers, ...handshake.data })
        : new Response(result.body, result);

      outgoing.headers.delete("set-cookie");

      // App OAuth cookies stay on the app host. No app can read or overwrite
      // the proxy's company sign-in cookies, including another organization's.
      for (const cookie of result.headers.getSetCookie())
        if (!companyCookie(cookie.split("=")[0]?.trim() ?? "")) {
          const attributes = cookie.split(";");
          const value = attributes.shift();

          if (value)
            outgoing.headers.append(
              "set-cookie",
              [value, ...attributes.filter((part) => !/^\s*domain\s*=/i.test(part))].join(";"),
            );
        }

      return finish(outgoing);
    },
  };
};

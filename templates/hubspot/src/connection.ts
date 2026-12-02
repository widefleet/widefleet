import { waitUntil } from "cloudflare:workers";
import { connectionLaunch } from "./connection-launch.ts";
import { z } from "zod";
import { approvals } from "./approval.ts";
import { authentication, revoke } from "./auth.ts";
import { caller, callerId, type Environment, type Properties } from "./context.ts";
import { initialize } from "./database.ts";
import { authorizationPage, connectionPage } from "./page.ts";
import { projectFile } from "./project.ts";

const linkedAccount = z.object({
  id: z.string(),
  accountId: z.string(),
  providerName: z.string().nullable(),
});

const redirect = (location: string, cookies: string[] = []) => {
  const headers = new Headers({
    location,
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  });

  for (const cookie of cookies) headers.append("set-cookie", cookie);

  return new Response(null, { status: 303, headers });
};

export const accountConnection = (environment: Environment, properties: Properties) => {
  const context = async () => {
    const identity = caller.parse(properties.caller);
    await initialize(environment.DB);

    return { identity, id: await callerId(identity) };
  };

  const account = async (id: string) => {
    const row = await environment.DB.prepare(
      'SELECT account.id, accountId, providerName FROM account JOIN "user" ON "user".id = account.userId WHERE userId = ? AND providerId = ?',
    )
      .bind(id, "hubspot")
      .first();

    return row ? linkedAccount.parse(row) : null;
  };

  // The organization's HubSpot app, from the app's secrets.
  const configuration = async () => {
    const read = async (name: string) => {
      try {
        return await environment.WIDEFLEET_SECRETS.get(name);
      } catch (error) {
        if (!(error instanceof Error) || !error.message.endsWith("App secret is not configured"))
          throw error;

        return "";
      }
    };

    const credentials = {
      clientId: await read("HUBSPOT_CLIENT_ID"),
      clientSecret: await read("HUBSPOT_CLIENT_SECRET"),
    };

    const missing = [
      ...(credentials.clientId ? [] : ["HUBSPOT_CLIENT_ID"]),
      ...(credentials.clientSecret ? [] : ["HUBSPOT_CLIENT_SECRET"]),
    ];

    if (missing.length)
      return {
        status: "setup_required",
        missing,
        connectUrl: environment.WIDEFLEET_ORIGIN,
      } as const;

    return { status: "configured", credentials } as const;
  };

  const token = async () => {
    if (!caller.safeParse(properties.caller).success)
      return { status: "authentication_required" } as const;
    const { identity, id } = await context();
    const config = await configuration();

    if (config.status !== "configured") return config;
    const linked = await account(id);

    if (!linked)
      return { status: "connection_required", connectUrl: environment.WIDEFLEET_ORIGIN } as const;
    const auth = authentication(environment, identity, id, config.credentials);

    // Refreshing spends the stored refresh token before the new tokens are saved. When the
    // caller disconnects, Cloudflare ends this call at once, so the refresh keeps running until
    // the rotated tokens are stored; otherwise the connection is left with a spent token.
    const refresh = auth.api.getAccessToken({
      body: { userId: id, accountId: linked.id },
      asResponse: true,
    });

    waitUntil(refresh);
    const response = await refresh;

    if (!response.ok) {
      const error = z.object({ code: z.string() }).parse(await response.json());

      // Better Auth hides upstream refresh details. An outage must not delete
      // the connection or be reported as proof that consent was revoked.
      if (error.code === "FAILED_TO_GET_ACCESS_TOKEN") return { status: "refresh_failed" } as const;
      throw new Error("Could not load the account connection");
    }

    const connected = {
      status: "connected",
      accessToken: z.object({ accessToken: z.string().min(1) }).parse(await response.json())
        .accessToken,
    } as const;

    return connected;
  };

  // Starts provider authorization from the connector's page or from a
  // single-use launch ticket, which returns to the completion URL afterwards.
  const start = async (request: Request, completionUrl?: string) => {
    const { identity, id } = await context();
    const config = await configuration();

    if (config.status !== "configured")
      // Its page tells an administrator what to set up.
      return redirect("/");
    const auth = authentication(environment, identity, id, config.credentials);

    const established = await auth.api.establishSession({
      headers: request.headers,
      asResponse: true,
    });

    if (!established.ok) throw new Error("Could not establish the account-linking session");
    const cookies = established.headers.getSetCookie();

    const headers = new Headers({
      origin: environment.WIDEFLEET_ORIGIN,
      cookie: cookies.map((cookie) => cookie.split(";")[0]).join("; "),
    });

    const linked = await auth.api.linkSocialAccount({
      headers,
      body: {
        provider: "hubspot",
        callbackURL: completionUrl ?? `${environment.WIDEFLEET_ORIGIN}/`,
        errorCallbackURL: completionUrl
          ? `${completionUrl}&error=connection`
          : `${environment.WIDEFLEET_ORIGIN}/?error=connection`,
        disableRedirect: true,
      },
      asResponse: true,
    });

    if (!linked.ok)
      return redirect(
        completionUrl ? `${completionUrl}&error=connection` : "/?error=connection",
        cookies,
      );
    const destination = z.object({ url: z.url() }).parse(await linked.json()).url;

    return authorizationPage(destination, [...cookies, ...linked.headers.getSetCookie()]);
  };

  // Revokes the saved refresh token, so HubSpot ends the person's grant too.
  const revokeSaved = async (id: string) => {
    const config = await configuration();

    const saved = await environment.DB.prepare(
      "SELECT refreshToken FROM account WHERE userId = ? AND providerId = ?",
    )
      .bind(id, "hubspot")
      .first<string | null>("refreshToken");

    if (config.status !== "configured" || !saved) return;

    try {
      await revoke(
        config.credentials,
        new TextDecoder().decode(await environment.WIDEFLEET_KEYS.decrypt("tokens", saved)),
      );
    } catch {
      // An outage or a grant HubSpot already ended must not prevent disconnecting.
    }
  };

  const disconnect = async () => {
    const { id } = await context();
    await revokeSaved(id);
    await environment.DB.batch([
      environment.DB.prepare("DELETE FROM account WHERE userId = ? AND providerId = ?").bind(
        id,
        "hubspot",
      ),
      environment.DB.prepare("DELETE FROM session WHERE userId = ?").bind(id),
    ]);

    return { disconnected: true } as const;
  };

  return {
    disconnect,
    prepare: async (input: { completionUrl: string }) => {
      const { id } = await context();

      return connectionLaunch(environment.DB, id, environment.WIDEFLEET_ORIGIN).prepare(input);
    },
    personalStatus: async () => {
      const { id } = await context();
      const config = await configuration();
      const linked = await account(id);

      return {
        setup: config.status === "configured" ? "ready" : "required",
        connection: linked ? "connected" : "disconnected",
        account: linked
          ? { id: linked.accountId, label: linked.providerName ?? linked.accountId }
          : null,
      } as const;
    },
    status: async () => {
      if (!caller.safeParse(properties.caller).success)
        return { status: "authentication_required" } as const;
      const { id } = await context();
      const config = await configuration();

      if (config.status !== "configured") return config;
      const linked = await account(id);

      if (!linked)
        return { status: "connection_required", connectUrl: environment.WIDEFLEET_ORIGIN } as const;

      return {
        status: "connected",
        accountId: linked.accountId,
        connectUrl: environment.WIDEFLEET_ORIGIN,
      } as const;
    },
    /** Sends one request to HubSpot's API with the user's token. */
    send: async (url: string, init: RequestInit) => {
      const result = await token();

      if (result.status !== "connected") return result;
      const headers = new Headers(init.headers);
      headers.set("authorization", `Bearer ${result.accessToken}`);

      const response = await fetch(url, { ...init, headers, redirect: "manual" });

      return { status: "connected", response } as const;
    },
    fetch: async (request: Request) => {
      if (!caller.safeParse(properties.caller).success) return new Response(null, { status: 401 });
      const { identity, id } = await context();
      const url = new URL(request.url);

      if (url.origin !== environment.WIDEFLEET_ORIGIN) return new Response(null, { status: 400 });

      if (
        request.method === "GET" &&
        ["/connect/start", "/connect/complete"].includes(url.pathname)
      ) {
        const launch = connectionLaunch(environment.DB, id, url.origin);
        const ticket = url.searchParams.get("ticket") ?? "";

        if (url.pathname === "/connect/start") {
          const completionUrl = await launch.start(ticket);

          if (!completionUrl)
            return new Response(
              "This connection link expired or was already used. Go back and open it again.",
              {
                status: 410,
                headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
              },
            );

          return start(request, completionUrl);
        }

        const completionUrl = await launch.complete(ticket);

        if (!completionUrl)
          return new Response(
            "This connection has already completed or expired. Go back to check your connection.",
            {
              status: 410,
              headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
            },
          );
        const destination = new URL(completionUrl);

        if (url.searchParams.has("error"))
          destination.searchParams.set("connectionError", "failed");

        return redirect(destination.href);
      }

      // The HubSpot project files the setup steps download.
      const file = request.method === "GET" ? projectFile(url.pathname, url.origin) : null;

      if (file) return file;

      if (url.pathname === "/" && request.method === "GET") {
        const linked = await account(id);
        const config = await configuration();

        return connectionPage(
          linked?.providerName ?? linked?.accountId ?? null,
          config.status === "setup_required" ? config.missing : [],
          url.searchParams.has("error"),
          await approvals(environment.DB, id).level(),
        );
      }

      if (["/connect", "/disconnect"].includes(url.pathname) && request.method === "POST") {
        if (request.headers.get("origin") !== url.origin)
          return new Response("Invalid origin", { status: 403 });

        if (url.pathname === "/disconnect") {
          await disconnect();

          return redirect("/");
        }

        return start(request);
      }

      if (url.pathname === "/auth/callback/hubspot" && request.method === "GET") {
        const config = await configuration();

        if (config.status !== "configured") return redirect("/");

        const auth = authentication(environment, identity, id, config.credentials);

        const session = await auth.api.getSession({ headers: request.headers });

        if (session?.user.id !== id)
          return new Response(
            "The user who started this connection is no longer signed in. Start again.",
            { status: 403 },
          );

        return auth.handler(request);
      }

      // Token/session endpoints, including the internal bootstrap, stay private.
      return new Response(null, { status: 404 });
    },
  };
};

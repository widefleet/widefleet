import { z } from "zod";
import { type ApprovalLevel, approvals } from "./approval.ts";
import { connectionLaunch } from "./connection-launch.ts";
import { caller, callerId, type Environment, type Properties } from "./context.ts";
import { initialize } from "./database.ts";
import { connectionPage, returnPage, type SaveError, type SavedTokenState } from "./page.ts";
import { base } from "./schema.ts";

// sevdesk asks integrations to name themselves in the User-Agent header.
const userAgent = "Widefleet sevdesk app";

// A cheap request every API token may make, which checks the token.
const checkUrl = new URL("Tools/bookkeepingSystemVersion", base).href;

const savedToken = z.object({
  apiToken: z.string(),
  rejected: z.number().transform((value) => value !== 0),
  savedAt: z.number(),
});

const apiToken = z.string().trim().min(1).max(4096);

// Two UUIDs, as connectionLaunch issues them.
const ticket = z.string().regex(/^[\da-f-]{72}$/);

const saveError = z.enum(["rejected", "unavailable"]);

// A request that reaches sevdesk, or null when sevdesk cannot be reached.
const reach = (url: string, init: RequestInit) => fetch(url, init).catch(() => null);

/** Sends a request to sevdesk with an API token, which sevdesk reads from the Authorization header. */
const request = (url: string, init: RequestInit, token: string) => {
  const headers = new Headers(init.headers);
  headers.set("authorization", token);
  headers.set("user-agent", userAgent);

  return fetch(url, { ...init, headers, redirect: "manual" });
};

const redirect = (location: string) =>
  new Response(null, {
    status: 303,
    headers: { location, "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });

const gone = (text: string) =>
  new Response(text, {
    status: 410,
    headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });

/**
 * The current user's connection: the sevdesk API token they saved, encrypted
 * with the app's keys. sevdesk's tokens do not expire; a token stops working
 * when its user generates a new one or is deleted.
 */
export const tokenConnection = (environment: Environment, properties: Properties) => {
  const database = environment.DB;
  const connectUrl = environment.WIDEFLEET_ORIGIN;

  const context = async () => {
    const identity = caller.parse(properties.caller);
    await initialize(database);

    return { identity, id: await callerId(identity) };
  };

  const saved = async (id: string) => {
    const row = await database
      .prepare("SELECT apiToken, rejected, savedAt FROM api_token WHERE userId = ?")
      .bind(id)
      .first();

    return row ? savedToken.parse(row) : null;
  };

  const encrypt = (value: string) => environment.WIDEFLEET_KEYS.encrypt("tokens", value);

  const decrypt = async (value: string) =>
    new TextDecoder().decode(await environment.WIDEFLEET_KEYS.decrypt("tokens", value));

  // Saves a token once sevdesk accepts it.
  const save = async (id: string, token: string): Promise<SaveError | null> => {
    const response = await reach(checkUrl, {
      headers: { accept: "application/json", authorization: token, "user-agent": userAgent },
    });

    if (!response) return "unavailable";
    await response.body?.cancel();

    if (!response.ok) return [401, 403].includes(response.status) ? "rejected" : "unavailable";

    await database
      .prepare(
        `INSERT INTO api_token (userId, apiToken, rejected, savedAt) VALUES (?, ?, 0, ?)
         ON CONFLICT (userId) DO UPDATE SET apiToken = excluded.apiToken, rejected = 0,
           savedAt = excluded.savedAt`,
      )
      .bind(id, await encrypt(token), Date.now())
      .run();

    return null;
  };

  const disconnect = async () => {
    const { id } = await context();
    await database.prepare("DELETE FROM api_token WHERE userId = ?").bind(id).run();

    return { disconnected: true } as const;
  };

  const state = (token: Awaited<ReturnType<typeof saved>>): SavedTokenState =>
    !token
      ? { status: "none" }
      : token.rejected
        ? { status: "rejected", savedAt: token.savedAt }
        : { status: "connected", savedAt: token.savedAt };

  const level = async (id: string): Promise<ApprovalLevel> => approvals(database, id).level();

  return {
    disconnect,
    prepare: async (input: { completionUrl: string }) => {
      const { id } = await context();

      return connectionLaunch(database, id, connectUrl).prepare(input);
    },
    personalStatus: async () => {
      const { id } = await context();
      const token = state(await saved(id));

      return {
        setup: "ready",
        connection: token.status === "connected" ? "connected" : "disconnected",
        account: null,
      } as const;
    },
    status: async () => {
      if (!caller.safeParse(properties.caller).success)
        return { status: "authentication_required" } as const;
      const { id } = await context();
      const token = state(await saved(id));

      if (token.status === "none") return { status: "connection_required", connectUrl } as const;

      if (token.status === "rejected") return { status: "reconnect_required", connectUrl } as const;

      return { status: "connected", connectUrl } as const;
    },
    /**
     * Sends one request to sevdesk with the user's token. A token sevdesk
     * refuses is marked, so the user is asked to save a new one.
     */
    send: async (url: string, init: RequestInit) => {
      if (!caller.safeParse(properties.caller).success)
        return { status: "authentication_required" } as const;
      const { id } = await context();
      const token = await saved(id);

      if (!token) return { status: "connection_required", connectUrl } as const;

      if (token.rejected) return { status: "reconnect_required", connectUrl } as const;

      const response = await request(url, init, await decrypt(token.apiToken));

      if (response.status === 401) {
        await response.body?.cancel();
        // Only this token: the user may have saved another meanwhile.
        await database
          .prepare("UPDATE api_token SET rejected = 1 WHERE userId = ? AND apiToken = ?")
          .bind(id, token.apiToken)
          .run();

        return { status: "reconnect_required", connectUrl } as const;
      }

      return { status: "connected", response } as const;
    },
    fetch: async (request: Request) => {
      if (!caller.safeParse(properties.caller).success) return new Response(null, { status: 401 });
      const { id } = await context();
      const url = new URL(request.url);

      if (url.origin !== environment.WIDEFLEET_ORIGIN) return new Response(null, { status: 400 });
      const launch = connectionLaunch(database, id, url.origin);

      // A connection started from Widefleet asks for the token on this page and
      // returns to Widefleet once it is saved.
      if (request.method === "GET" && url.pathname === "/connect/start") {
        const completion = await launch.start(url.searchParams.get("ticket") ?? "");

        if (!completion)
          return gone(
            "This connection link expired or was already used. Go back and open it again.",
          );

        const returning = new URL(completion).searchParams.get("ticket") ?? "";

        return redirect(`/?${new URLSearchParams({ ticket: returning }).toString()}`);
      }

      if (request.method === "GET" && url.pathname === "/connect/complete") {
        const completionUrl = await launch.complete(url.searchParams.get("ticket") ?? "");

        if (!completionUrl)
          return gone(
            "This connection has already completed or expired. Go back to check your connection.",
          );
        const destination = new URL(completionUrl);

        // The person left without saving a token.
        if (url.searchParams.has("error"))
          destination.searchParams.set("connectionError", "failed");

        return redirect(destination.href);
      }

      if (request.method === "GET" && url.pathname === "/") {
        const returning = ticket.safeParse(url.searchParams.get("ticket"));
        const error = saveError.safeParse(url.searchParams.get("error"));

        return connectionPage(
          state(await saved(id)),
          await level(id),
          returning.success ? returning.data : null,
          error.success ? error.data : null,
        );
      }

      if (request.method === "POST" && ["/connect", "/disconnect"].includes(url.pathname)) {
        if (request.headers.get("origin") !== url.origin)
          return new Response("Invalid origin", { status: 403 });

        if (url.pathname === "/disconnect") {
          await disconnect();

          return redirect("/");
        }

        const form = await request.formData();
        const token = apiToken.safeParse(form.get("token"));
        const returning = ticket.safeParse(form.get("ticket"));
        const error = token.success ? await save(id, token.data) : "rejected";

        // The page asks again, still on the way back to the calling page.
        if (error) {
          const query = new URLSearchParams({ error });

          if (returning.success) query.set("ticket", returning.data);

          return redirect(`/?${query.toString()}`);
        }

        if (!returning.success) return redirect("/");

        // The app allows forms to send only to itself, and Chromium applies that
        // to the redirects after a form too. The form ends on this app's page,
        // which then navigates back to Widefleet.
        return returnPage(`/connect/complete?ticket=${returning.data}`);
      }

      return new Response(null, { status: 404 });
    },
  };
};

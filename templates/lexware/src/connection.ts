import { z } from "zod";
import { approvals } from "./approval.ts";
import { connectionLaunch } from "./connection-launch.ts";
import { caller, callerId, type Environment, type Properties } from "./context.ts";
import { initialize } from "./database.ts";
import { connectionPage, returnPage, type KeyState, type SaveError } from "./page.ts";
import { base } from "./schema.ts";

// The profile names the organization a key belongs to.
const profileUrl = new URL("v1/profile", base).href;

const savedKey = z.object({
  apiKey: z.string(),
  organizationId: z.string().nullable(),
  companyName: z.string().nullable(),
  savedAt: z.number(),
});

const profile = z.object({
  organizationId: z.string().optional(),
  companyName: z.string().optional(),
});

const apiKey = z.string().trim().min(1).max(4096);

// Two UUIDs, as connectionLaunch issues them.
const ticket = z.string().regex(/^[\da-f-]{72}$/);

const saveError = z.enum(["rejected", "unavailable"]);

// A request that reaches Lexware, or null when Lexware cannot be reached.
const reach = (url: string, init: RequestInit) => fetch(url, init).catch(() => null);

/**
 * Reads the profile with a key. Lexware rejects keys that were revoked or have
 * expired with 401. A key whose scopes leave out the profile still works for
 * the scopes it has, so it is kept without the organization's name.
 */
const check = async (key: string) => {
  const response = await reach(profileUrl, {
    headers: { accept: "application/json", authorization: `Bearer ${key}` },
  });

  if (!response) return { status: "unavailable" } as const;

  if (response.status === 401) {
    await response.body?.cancel();

    return { status: "rejected" } as const;
  }

  if (response.status === 403) {
    await response.body?.cancel();

    return { status: "accepted", organizationId: null, companyName: null } as const;
  }

  if (!response.ok) {
    await response.body?.cancel();

    return { status: "unavailable" } as const;
  }

  const read = profile.safeParse(await response.json().catch(() => null));

  if (!read.success) return { status: "unavailable" } as const;

  return {
    status: "accepted",
    organizationId: read.data.organizationId ?? null,
    companyName: read.data.companyName ?? null,
  } as const;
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

/** The current user's connection: the Public API key they saved, encrypted with the app's keys. */
export const keyConnection = (environment: Environment, properties: Properties) => {
  const database = environment.DB;
  const connectUrl = environment.WIDEFLEET_ORIGIN;

  const context = async () => {
    const identity = caller.parse(properties.caller);
    await initialize(database);

    return { identity, id: await callerId(identity) };
  };

  const saved = async (id: string) => {
    const row = await database
      .prepare("SELECT apiKey, organizationId, companyName, savedAt FROM api_key WHERE userId = ?")
      .bind(id)
      .first();

    return row ? savedKey.parse(row) : null;
  };

  const encrypt = (value: string) => environment.WIDEFLEET_KEYS.encrypt("tokens", value);

  const decrypt = async (value: string) =>
    new TextDecoder().decode(await environment.WIDEFLEET_KEYS.decrypt("tokens", value));

  // Saves a key once Lexware accepts it.
  const save = async (id: string, key: string): Promise<SaveError | null> => {
    const checked = await check(key);

    if (checked.status !== "accepted") return checked.status;

    await database
      .prepare(
        `INSERT INTO api_key (userId, apiKey, organizationId, companyName, savedAt) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (userId) DO UPDATE SET apiKey = excluded.apiKey, organizationId = excluded.organizationId,
           companyName = excluded.companyName, savedAt = excluded.savedAt`,
      )
      .bind(id, await encrypt(key), checked.organizationId, checked.companyName, Date.now())
      .run();

    return null;
  };

  const disconnect = async () => {
    const { id } = await context();
    await database.prepare("DELETE FROM api_key WHERE userId = ?").bind(id).run();

    return { disconnected: true } as const;
  };

  // The page checks a saved key with Lexware, so it shows a key that stopped
  // working. Lexware may also answer 401 while it is briefly unavailable, so
  // calls never discard a key on their own.
  const state = async (key: Awaited<ReturnType<typeof saved>>): Promise<KeyState> => {
    if (!key) return { status: "none" };
    const checked = await check(await decrypt(key.apiKey));

    return {
      status: checked.status === "rejected" ? "rejected" : "connected",
      companyName: key.companyName,
      savedAt: key.savedAt,
    };
  };

  return {
    disconnect,
    prepare: async (input: { completionUrl: string }) => {
      const { id } = await context();

      return connectionLaunch(database, id, connectUrl).prepare(input);
    },
    personalStatus: async () => {
      const { id } = await context();
      const key = await saved(id);

      return {
        setup: "ready",
        connection: key ? "connected" : "disconnected",
        account:
          key?.organizationId && key.companyName
            ? { id: key.organizationId, label: key.companyName }
            : null,
      } as const;
    },
    status: async () => {
      if (!caller.safeParse(properties.caller).success)
        return { status: "authentication_required" } as const;
      const { id } = await context();
      const key = await saved(id);

      if (!key) return { status: "connection_required", connectUrl } as const;

      return { status: "connected", organization: key.companyName, connectUrl } as const;
    },
    /** Sends one request to Lexware with the user's key. */
    send: async (url: string, init: RequestInit) => {
      if (!caller.safeParse(properties.caller).success)
        return { status: "authentication_required" } as const;
      const { id } = await context();
      const key = await saved(id);

      if (!key) return { status: "connection_required", connectUrl } as const;
      const headers = new Headers(init.headers);
      headers.set("authorization", `Bearer ${await decrypt(key.apiKey)}`);

      return {
        status: "connected",
        response: await fetch(url, { ...init, headers, redirect: "manual" }),
      } as const;
    },
    fetch: async (request: Request) => {
      if (!caller.safeParse(properties.caller).success) return new Response(null, { status: 401 });
      const { id } = await context();
      const url = new URL(request.url);

      if (url.origin !== environment.WIDEFLEET_ORIGIN) return new Response(null, { status: 400 });
      const launch = connectionLaunch(database, id, url.origin);

      // A connection started from Widefleet asks for the key on this page and
      // returns to Widefleet once it is saved.
      if (request.method === "GET" && url.pathname === "/connect/start") {
        const completion = await launch.start(url.searchParams.get("ticket") ?? "");

        if (!completion)
          return gone(
            "This connection link expired or was already used. Return to Widefleet and try again.",
          );

        const returning = new URL(completion).searchParams.get("ticket") ?? "";

        return redirect(`/?${new URLSearchParams({ ticket: returning }).toString()}`);
      }

      if (request.method === "GET" && url.pathname === "/connect/complete") {
        const completionUrl = await launch.complete(url.searchParams.get("ticket") ?? "");

        if (!completionUrl)
          return gone(
            "This connection has already completed or expired. Return to Widefleet to check your connection.",
          );

        return redirect(completionUrl);
      }

      if (request.method === "GET" && url.pathname === "/") {
        const returning = ticket.safeParse(url.searchParams.get("ticket"));
        const error = saveError.safeParse(url.searchParams.get("error"));

        return connectionPage(
          await state(await saved(id)),
          returning.success ? returning.data : null,
          error.success ? error.data : null,
          await approvals(database, id).level(),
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
        const key = apiKey.safeParse(form.get("key"));
        const returning = ticket.safeParse(form.get("ticket"));
        const error = key.success ? await save(id, key.data) : "rejected";

        // The page asks again, still on the way back to Widefleet.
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

import { build } from "esbuild";
import { Miniflare, type MiniflareOptions } from "miniflare";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { provider } from "./provider.ts";

describe("Splitwise personal account app", () => {
  const origin = "https://splitwise.example.test:25453";
  let runtime: Miniflare;
  let upstream: ReturnType<typeof provider>;
  let script: string;
  beforeAll(async () => {
    const result = await build({
      entryPoints: [fileURLToPath(new URL("./worker.ts", import.meta.url).href)],
      bundle: true,
      write: false,
      format: "esm",
      platform: "browser",
      target: "es2022",
      external: ["cloudflare:*", "node:*"],
    });

    script = z.string().parse(result.outputFiles[0]?.text);
  });

  const configuration = (configured = true) =>
    ({
      telemetry: { enabled: false },
      workers: [
        {
          config: {
            name: "account-test",
            compatibilityDate: "2026-10-01",
            compatibilityFlags: ["nodejs_compat"],
            manifest: {
              mainModule: "worker.js",
              modules: { "worker.js": { type: "esm", contents: script } },
            },
            env: {
              DB: { type: "d1", id: "accounts" },
              WIDEFLEET_ORIGIN: { type: "json", value: origin },
              SPLITWISE_CLIENT_ID: {
                type: "json",
                value: configured ? "test-splitwise-client" : "",
              },
              SPLITWISE_CLIENT_SECRET: {
                type: "json",
                value: configured ? "test-splitwise-secret" : "",
              },
            },
          },
          dev: { outboundService: { type: "fetcher", handler: upstream.fetch } },
        },
      ],
    }) satisfies MiniflareOptions;

  beforeEach(async () => {
    upstream = provider();
    runtime = new Miniflare(configuration());
    await runtime.ready;
  });
  afterEach(async () => {
    await runtime?.dispose();
  });

  const browser = (subject: string) => {
    const cookies = new Map<string, string>();
    const identity = { subject, issuer: "https://identity.example.test", answer: "" };

    return {
      identity,
      request: async (path: string, method = "GET", requestOrigin = origin, body?: string) => {
        const response = await runtime.dispatchFetch(new URL(path, origin).href, {
          method,
          redirect: "manual",
          body: body ?? null,
          headers: {
            origin: requestOrigin,
            cookie: [...cookies.values()].join("; "),
            "test-subject": identity.subject,
            "test-issuer": identity.issuer,
            "test-answer": identity.answer,
          },
        });

        for (const cookie of response.headers.getSetCookie()) {
          const value = cookie.split(";")[0] ?? "";
          cookies.set(value.split("=")[0] ?? "", value);
        }

        return response;
      },
    };
  };

  const start = async (client: ReturnType<typeof browser>) => {
    const response = await client.request("/connect", "POST");
    const text = await response.text();
    expect(response.status, text).toBe(200);
    const destination = z.string().parse(/<a href="([^"]+)">/.exec(text)?.[1]);

    return destination.replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
  };

  const connect = async (client: ReturnType<typeof browser>, user: string) => {
    const response = await client.request(upstream.authorize(await start(client), user));
    expect(response.headers.get("location"), await response.text()).toBe(`${origin}/`);
  };

  it("shows the Splitwise app to register before setup without attempting OAuth", async () => {
    await runtime.setOptions(configuration(false));
    const alice = browser("alice");
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "setup_required",
      missing: ["SPLITWISE_CLIENT_ID", "SPLITWISE_CLIENT_SECRET"],
    });
    const page = await (await alice.request("/")).text();
    expect(page).toContain(`${origin}/auth/callback/splitwise`);
    expect((await alice.request("/connect", "POST")).headers.get("location")).toBe("/");
  });

  it("connects people with the organization's app and isolates users and identity issuers", async () => {
    const alice = browser("alice");
    const bob = browser("bob");
    expect(await (await alice.request("/rpc/expenses")).json()).toMatchObject({
      status: "connection_required",
    });
    await connect(alice, "10129");
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "connected",
      accountId: "10129",
    });
    expect(await (await alice.request("/rpc/personal/status")).json()).toEqual({
      setup: "ready",
      connection: "connected",
      account: { id: "10129", label: "person10129@example.test" },
    });
    upstream.calls.length = 0;
    expect(await (await alice.request("/rpc/expenses")).json()).toEqual({
      status: "connected",
      data: { expenses: [{ id: 51023, group_id: 1234, description: "Groceries", cost: "25.00" }] },
    });
    expect(upstream.calls).toEqual([
      {
        method: "GET",
        url: "https://secure.splitwise.com/api/v3.0/get_expenses?group_id=1234&dated_after=2026-11-01T00%3A00%3A00Z&offset=0",
      },
    ]);
    expect(await (await alice.request("/rpc/user")).json()).toMatchObject({
      status: "connected",
      data: { user: { id: 10129, default_currency: "EUR" } },
    });
    expect(await (await bob.request("/rpc/status")).json()).toMatchObject({
      status: "connection_required",
    });
    alice.identity.issuer = "https://other-identity.example.test";
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "connection_required",
    });
    const db = await runtime.getD1Database("DB");

    const saved = z
      .object({ accessToken: z.string(), refreshToken: z.string().nullable() })
      .parse(await db.prepare("SELECT accessToken, refreshToken FROM account").first());

    // Encrypted through the app key binding, not with an app-held secret.
    expect(saved.accessToken).toMatch(/^v1\./);
    expect(saved.refreshToken).toBeNull();
    expect(JSON.stringify(saved)).not.toContain("synthetic-");
  });

  it("adds expenses at once and asks before deleting, as the approval level says", async () => {
    const alice = browser("alice");
    await connect(alice, "10129");
    upstream.calls.length = 0;

    // New entries are added without asking by default, sent as Splitwise's JSON.
    expect(await (await alice.request("/rpc/create")).json()).toEqual({
      status: "connected",
      data: {
        expenses: [
          { id: 51024, group_id: 1234, cost: "25.00", description: "Einkauf für die WG 🛒" },
        ],
        errors: {},
      },
    });
    expect(upstream.calls).toEqual([
      {
        method: "POST",
        url: "https://secure.splitwise.com/api/v3.0/create_expense",
        body: {
          type: "application/json",
          json: {
            group_id: 1234,
            split_equally: true,
            cost: "25.00",
            description: "Einkauf für die WG 🛒",
          },
        },
      },
    ]);
    upstream.calls.length = 0;

    expect(await (await alice.request("/rpc/delete")).json()).toEqual({
      resultType: "input_required",
      inputRequests: {
        approve: {
          message: `Run the Splitwise change "deleteExpense"? It deletes or replaces data.\n\nInput:\n${JSON.stringify({ id: 51023 }, null, 2)}`,
          requestedSchema: { type: "object", properties: {} },
        },
      },
    });
    alice.identity.answer = "decline";
    expect(await (await alice.request("/rpc/delete")).json()).toEqual({ status: "declined" });
    expect(upstream.calls).toEqual([]);

    alice.identity.answer = "accept";
    expect(await (await alice.request("/rpc/delete")).json()).toEqual({
      status: "connected",
      data: { success: true },
    });
    expect(upstream.calls).toEqual([
      { method: "POST", url: "https://secure.splitwise.com/api/v3.0/delete_expense/51023" },
    ]);

    // Asking for every change takes effect at once.
    expect(await (await alice.request("/rpc/set-level?level=all_changes")).json()).toEqual({
      status: "updated",
      level: "all_changes",
    });
    alice.identity.answer = "";
    expect(await (await alice.request("/rpc/create")).json()).toMatchObject({
      resultType: "input_required",
    });

    // With approvals off, nothing asks.
    const bob = browser("bob");
    await connect(bob, "10130");
    bob.identity.answer = "accept";
    expect(await (await bob.request("/rpc/set-level?level=none")).json()).toEqual({
      status: "updated",
      level: "none",
    });
    bob.identity.answer = "";
    expect(await (await bob.request("/rpc/delete")).json()).toEqual({
      status: "connected",
      data: { success: true },
    });
  });

  it("lets users choose their approval level on the app's page", async () => {
    const alice = browser("alice");
    await connect(alice, "10129");
    const page = await (await alice.request("/")).text();
    expect(page).toContain("<strong>person10129@example.test</strong>");
    expect(page).toContain('value="all_changes"');
    expect(page).toContain('value="updates_and_deletions" checked');

    const save = (level: string, requestOrigin = origin) =>
      runtime.dispatchFetch(`${origin}/approval-level`, {
        method: "POST",
        body: new URLSearchParams({ level }).toString(),
        headers: {
          origin: requestOrigin,
          "content-type": "application/x-www-form-urlencoded",
          "test-subject": "alice",
        },
      });

    expect((await save("none", "https://other.example.test")).status).toBe(403);
    expect((await save("sometimes")).status).toBe(400);
    expect(await (await save("none")).json()).toEqual({ level: "none" });
    expect(await (await alice.request("/rpc/level")).json()).toMatchObject({ level: "none" });
  });

  // Widefleet's My connections page opens a single-use launch link, and the
  // connection returns to Widefleet through a single-use completion link.
  it("connects from Widefleet's launch link and returns there, also when cancelled", async () => {
    const alice = browser("alice");
    const completionUrl = "https://widefleet.example.test/connections?completed=splitwise";

    const prepare = async () =>
      z
        .object({ url: z.url(), expiresAt: z.iso.datetime() })
        .parse(
          await (
            await alice.request(
              "/rpc/personal/prepare",
              "POST",
              origin,
              JSON.stringify({ completionUrl }),
            )
          ).json(),
        );

    const open = async (url: string) => {
      const opened = await alice.request(url);
      const html = await opened.text();
      expect(opened.status, html).toBe(200);

      return z
        .string()
        .parse(/<a href="([^"]+)">/.exec(html)?.[1])
        .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
    };

    expect(await (await alice.request("/rpc/personal/status")).json()).toEqual({
      setup: "ready",
      connection: "disconnected",
      account: null,
    });
    const launch = await prepare();
    expect(Date.parse(launch.expiresAt)).toBeGreaterThan(Date.now());
    // Launch links belong to the user who prepared them and work once.
    expect((await browser("bob").request(launch.url)).status).toBe(410);
    const destination = await open(launch.url);
    expect((await alice.request(launch.url)).status).toBe(410);

    const returned = z
      .string()
      .parse(
        (await alice.request(upstream.authorize(destination, "10129"))).headers.get("location"),
      );

    expect(new URL(returned).pathname).toBe("/connect/complete");
    expect((await browser("bob").request(returned)).status).toBe(410);
    const completed = await alice.request(returned);
    expect(completed.status).toBe(303);
    expect(completed.headers.get("location")).toBe(completionUrl);
    expect((await alice.request(returned)).status).toBe(410);
    expect(await (await alice.request("/rpc/personal/status")).json()).toMatchObject({
      connection: "connected",
      account: { id: "10129" },
    });
    expect(await (await alice.request("/rpc/personal/disconnect", "POST")).json()).toEqual({
      disconnected: true,
    });

    // An expired launch link no longer opens.
    const expired = await prepare();
    const db = await runtime.getD1Database("DB");
    await db
      .prepare("UPDATE verification SET expiresAt = ? WHERE identifier LIKE 'widefleet:launch:%'")
      .bind(new Date(Date.now() - 1).toISOString())
      .run();
    expect((await alice.request(expired.url)).status).toBe(410);

    // A cancelled authorization returns to Widefleet with the error.
    const cancelled = new URL(await open((await prepare()).url));
    const denied = new URL(z.string().parse(cancelled.searchParams.get("redirect_uri")));
    denied.searchParams.set("state", z.string().parse(cancelled.searchParams.get("state")));
    denied.searchParams.set("error", "access_denied");
    const relay = z.string().parse((await alice.request(denied.href)).headers.get("location"));
    expect(new URL(relay).pathname).toBe("/connect/complete");
    expect((await alice.request(relay)).headers.get("location")).toBe(
      `${completionUrl}&connectionError=failed`,
    );
    expect(await (await alice.request("/rpc/personal/status")).json()).toMatchObject({
      connection: "disconnected",
    });
  });

  it("rejects changed callback identities, replay, cross-origin forms and public token endpoints", async () => {
    const alice = browser("alice");
    expect((await alice.request("/connect", "POST", "null")).status).toBe(403);
    const callback = upstream.authorize(await start(alice), "10129");
    expect((await browser("alice").request(callback)).status).toBe(403);
    alice.identity.subject = "bob";
    expect((await alice.request(callback)).status).toBe(403);
    alice.identity.subject = "alice";
    expect((await alice.request(callback)).headers.get("location")).toBe(`${origin}/`);
    expect((await alice.request(callback)).headers.get("location")).not.toBe(`${origin}/`);

    // Switching accounts needs a disconnect first.
    const other = upstream.authorize(await start(alice), "999");
    expect((await alice.request(other)).headers.get("location")).toContain("error=");
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      accountId: "10129",
    });

    for (const path of [
      "get-access-token",
      "refresh-token",
      "widefleet-session",
      "link-social",
      "sign-in/social",
    ])
      expect((await alice.request(`/auth/${path}`, "POST")).status).toBe(404);
    expect(
      (await runtime.dispatchFetch(origin, { headers: { "x-auth-request-user": "alice" } })).status,
    ).toBe(401);
  });

  it("keeps tokens Splitwise does not expire, asks to reconnect once revoked and disconnects only the current user", async () => {
    const alice = browser("alice");
    const bob = browser("bob");
    await connect(alice, "10129");
    await connect(bob, "10130");
    expect(await (await alice.request("/rpc/user")).json()).toMatchObject({
      status: "connected",
    });

    // Removing the app in Splitwise ends the token; the person connects again.
    upstream.revoke("10129");
    expect(await (await alice.request("/rpc/user")).json()).toMatchObject({
      status: "reconnect_required",
    });
    await connect(alice, "10129");
    expect(await (await alice.request("/rpc/user")).json()).toMatchObject({
      status: "connected",
    });

    const pending = upstream.authorize(await start(alice), "10129");
    expect((await alice.request("/disconnect", "POST")).status).toBe(303);
    expect((await alice.request(pending)).status).toBe(403);
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "connection_required",
    });
    expect(await (await bob.request("/rpc/status")).json()).toMatchObject({
      status: "connected",
    });
  });

  it("reports Splitwise's errors, also those it answers with HTTP 200, rate limits and revoked tokens", async () => {
    const alice = browser("alice");
    await connect(alice, "10129");
    alice.identity.answer = "accept";
    upstream.state.answer = {
      status: 404,
      body: { errors: { base: ["Invalid API Request: record not found"] } },
      headers: {},
    };
    expect(await (await alice.request("/rpc/delete")).json()).toEqual({
      status: "splitwise_error",
      error: { status: 404, body: { errors: { base: ["Invalid API Request: record not found"] } } },
    });
    // A change Splitwise refused, answered with HTTP 200.
    upstream.state.answer = {
      status: 200,
      body: { expenses: [], errors: { base: ["You cannot add an expense to this group."] } },
      headers: {},
    };
    expect(await (await alice.request("/rpc/create")).json()).toEqual({
      status: "splitwise_error",
      error: {
        status: 200,
        body: { expenses: [], errors: { base: ["You cannot add an expense to this group."] } },
      },
    });
    upstream.state.answer = {
      status: 200,
      body: { success: false, errors: ["This expense was already deleted."] },
      headers: {},
    };
    expect(await (await alice.request("/rpc/delete")).json()).toEqual({
      status: "splitwise_error",
      error: {
        status: 200,
        body: { success: false, errors: ["This expense was already deleted."] },
      },
    });
    upstream.state.answer = { status: 400, body: null, headers: {} };
    expect(await (await alice.request("/rpc/expenses")).json()).toEqual({
      status: "splitwise_error",
      error: { status: 400, body: null },
    });
    upstream.state.answer = { status: 429, body: null, headers: { "retry-after": "60" } };
    expect(await (await alice.request("/rpc/expenses")).json()).toEqual({
      status: "rate_limited",
      retryAfter: "60",
    });
    // Larger responses are not read.
    upstream.state.answer = {
      status: 200,
      body: { expenses: [{ id: 1, details: "x".repeat(9 * 1024 * 1024) }] },
      headers: {},
    };
    expect(await (await alice.request("/rpc/expenses")).json()).toEqual({
      status: "too_large",
      maximumBytes: 8 * 1024 * 1024,
    });
    upstream.state.answer = { status: 500, body: null, headers: {} };
    expect((await alice.request("/rpc/expenses")).status).toBe(500);
    // Requests that do not match the operation never reach Splitwise.
    upstream.calls.length = 0;
    expect((await alice.request("/rpc/invalid")).status).toBe(500);
    expect(upstream.calls).toEqual([]);
    upstream.state.answer = { status: 401, body: null, headers: {} };
    expect(await (await alice.request("/rpc/expenses")).json()).toMatchObject({
      status: "reconnect_required",
    });
  });
});

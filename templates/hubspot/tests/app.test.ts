import { build } from "esbuild";
import { Miniflare, type MiniflareOptions } from "miniflare";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { provider } from "./provider.ts";

describe("HubSpot personal account app", () => {
  const origin = "https://hubspot.example.test:25453";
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
              HUBSPOT_CLIENT_ID: { type: "json", value: configured ? "test-hubspot-client" : "" },
              HUBSPOT_CLIENT_SECRET: {
                type: "json",
                value: configured ? "test-hubspot-secret" : "",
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

  it("guides setup with the HubSpot project files before anyone can connect", async () => {
    await runtime.setOptions(configuration(false));
    const alice = browser("alice");
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "setup_required",
      missing: ["HUBSPOT_CLIENT_ID", "HUBSPOT_CLIENT_SECRET"],
    });
    const page = await (await alice.request("/")).text();
    expect(page).toContain('<a href="/setup/app-hsmeta.json" download>');
    expect(page).toContain("<code>HUBSPOT_CLIENT_ID</code> and <code>HUBSPOT_CLIENT_SECRET</code>");
    expect(await (await alice.request("/setup/hsproject.json")).json()).toEqual({
      name: "widefleet-hubspot",
      srcDir: "src",
      platformVersion: "2026.09",
    });
    const file = await alice.request("/setup/app-hsmeta.json");
    expect(file.headers.get("content-disposition")).toBe('attachment; filename="app-hsmeta.json"');
    const app = await file.json();
    // Every scope the methods need is optional; HubSpot grants each person theirs.
    expect(
      z
        .object({ config: z.object({ auth: z.object({ optionalScopes: z.array(z.string()) }) }) })
        .parse(app).config.auth.optionalScopes,
    ).toEqual(expect.arrayContaining(["crm.objects.contacts.write", "workflows.read"]));
    expect(app).toMatchObject({
      uid: "widefleet_hubspot",
      type: "app",
      config: {
        distribution: "private",
        isUserLevel: true,
        auth: {
          type: "oauth",
          redirectUrls: [`${origin}/auth/callback/hubspot`],
          requiredScopes: ["oauth"],
        },
        permittedUrls: { fetch: [], iframe: [], img: [] },
      },
    });
    expect((await alice.request("/connect", "POST")).headers.get("location")).toBe("/");

    // A link from an app leads to this page, which tells an administrator what to set up.
    const launch = z
      .object({ url: z.url() })
      .parse(
        await (
          await alice.request(
            "/rpc/personal/prepare",
            "POST",
            origin,
            JSON.stringify({ completionUrl: "https://orders.example.test/deals" }),
          )
        ).json(),
      ).url;

    expect((await alice.request(launch)).headers.get("location")).toBe("/");
  });

  it("connects HubSpot users with the organization's app and isolates users and identity issuers", async () => {
    const alice = browser("alice");
    const bob = browser("bob");
    expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
      status: "connection_required",
    });
    // The authorization asks for `oauth` and offers the methods' scopes as optional.
    const destination = new URL(await start(alice));
    expect(destination.searchParams.get("code_challenge_method")).toBe("S256");
    expect(
      (await alice.request(upstream.authorize(destination.href, "101"))).headers.get("location"),
    ).toBe(`${origin}/`);
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "connected",
      accountId: "123456:101",
    });
    expect(await (await alice.request("/rpc/personal/status")).json()).toEqual({
      setup: "ready",
      connection: "connected",
      account: { id: "123456:101", label: "user101@example.com · example-123456.com" },
    });
    expect(await (await alice.request("/rpc/list")).json()).toEqual({
      status: "connected",
      data: {
        results: [
          {
            id: "10101",
            properties: { firstname: "Ada", email: "ada@example.com" },
            createdAt: "2026-11-01T10:00:00.000Z",
            updatedAt: "2026-11-02T10:00:00.000Z",
            archived: false,
          },
        ],
        paging: {
          next: { after: "2", link: "https://api.hubapi.com/crm/objects/2026-09/contacts?after=2" },
        },
      },
    });
    expect(upstream.calls.map((call) => call.url)).toEqual([
      "https://api.hubapi.com/crm/objects/2026-09/contacts?after=1&limit=5&properties=firstname&properties=email",
    ]);
    // Searches send their filters as JSON, with non-ASCII text intact.
    expect(await (await alice.request("/rpc/search")).json()).toMatchObject({
      status: "connected",
      data: { total: 1, results: [{ id: "501", properties: { firstname: "Zoë" } }] },
    });
    expect(upstream.calls.at(-1)).toMatchObject({
      method: "POST",
      url: "https://api.hubapi.com/crm/objects/2026-09/contacts/search",
      type: "application/json",
      body: JSON.stringify({
        filterGroups: [{ filters: [{ propertyName: "firstname", operator: "EQ", value: "Zoë" }] }],
        properties: ["firstname"],
        sorts: ["-createdate"],
        limit: 10,
        after: "0",
      }),
    });
    // Deals go by their object type ID, as HubSpot's description names them, and
    // the Object methods take any type, such as a custom object's.
    expect(await (await alice.request("/rpc/deal")).json()).toMatchObject({
      status: "connected",
      data: { id: "701" },
    });
    expect(upstream.calls.at(-1)?.url).toBe("https://api.hubapi.com/crm/objects/2026-09/0-3/701");
    expect(await (await alice.request("/rpc/object")).json()).toMatchObject({
      status: "connected",
      data: { id: "801" },
    });
    expect(upstream.calls.at(-1)?.url).toBe(
      "https://api.hubapi.com/crm/objects/2026-09/2-12345/801?properties=name",
    );
    expect(await (await bob.request("/rpc/status")).json()).toMatchObject({
      status: "connection_required",
    });
    alice.identity.issuer = "https://other-identity.example.test";
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "connection_required",
    });
    const db = await runtime.getD1Database("DB");

    const saved = z
      .object({ accessToken: z.string(), refreshToken: z.string(), scope: z.string() })
      .parse(await db.prepare("SELECT accessToken, refreshToken, scope FROM account").first());

    // Encrypted through the app key binding, not with an app-held secret.
    expect(saved.accessToken).toMatch(/^v1\./);
    expect(JSON.stringify(saved)).not.toContain("synthetic-");
    // The scopes HubSpot granted, from introspection.
    expect(saved.scope).toBe("oauth,crm.objects.contacts.read,crm.objects.contacts.write");
  });

  it("asks before changes as each user's approval level says and runs them only after approval", async () => {
    const alice = browser("alice");
    await connect(alice, "101");
    upstream.calls.length = 0;

    // By default, new records are created at once; changes and archiving ask first.
    expect(await (await alice.request("/rpc/create")).json()).toMatchObject({
      status: "connected",
      data: { id: "601" },
    });
    expect(upstream.calls[0]).toMatchObject({
      method: "POST",
      url: "https://api.hubapi.com/crm/objects/2026-09/contacts",
      type: "application/json",
      body: JSON.stringify({
        properties: { firstname: "Grace", lastname: "Ünal 🚀" },
        associations: [],
      }),
    });
    expect(await (await alice.request("/rpc/update")).json()).toEqual({
      resultType: "input_required",
      inputRequests: {
        approve: {
          message: `Run the HubSpot change "updateContact"? It changes existing data.\n\nInput:\n${JSON.stringify(
            { contactId: "601", body: { properties: { firstname: "Grace Hopper" } } },
            null,
            2,
          )}`,
          requestedSchema: { type: "object", properties: {} },
        },
      },
    });
    expect(await (await alice.request("/rpc/archive")).json()).toMatchObject({
      resultType: "input_required",
    });
    expect(upstream.calls).toHaveLength(1);

    alice.identity.answer = "decline";
    expect(await (await alice.request("/rpc/update")).json()).toEqual({ status: "declined" });
    expect(upstream.calls).toHaveLength(1);

    alice.identity.answer = "accept";
    expect(await (await alice.request("/rpc/update")).json()).toMatchObject({
      status: "connected",
      data: { properties: { firstname: "Grace Hopper" } },
    });
    expect(upstream.calls.at(-1)).toMatchObject({
      method: "PATCH",
      url: "https://api.hubapi.com/crm/objects/2026-09/contacts/601",
      body: JSON.stringify({ properties: { firstname: "Grace Hopper" } }),
    });
    // Archiving answers no content.
    expect(await (await alice.request("/rpc/archive")).json()).toEqual({
      status: "connected",
      data: null,
    });

    // Asking more takes effect at once.
    alice.identity.answer = "";
    expect(await (await alice.request("/rpc/set-level?level=all_changes")).json()).toEqual({
      status: "updated",
      level: "all_changes",
    });
    expect(await (await alice.request("/rpc/create")).json()).toMatchObject({
      resultType: "input_required",
    });

    // Asking less asks the user to confirm; then nothing asks.
    expect(await (await alice.request("/rpc/set-level?level=none")).json()).toMatchObject({
      resultType: "input_required",
    });
    alice.identity.answer = "accept";
    expect(await (await alice.request("/rpc/set-level?level=none")).json()).toEqual({
      status: "updated",
      level: "none",
    });
    alice.identity.answer = "";
    expect(await (await alice.request("/rpc/archive")).json()).toMatchObject({
      status: "connected",
    });

    // Each user has their own level.
    const bob = browser("bob");
    await connect(bob, "102");
    expect(await (await bob.request("/rpc/update")).json()).toMatchObject({
      resultType: "input_required",
    });
  });

  it("lets users choose their approval level on the app's page", async () => {
    const alice = browser("alice");
    await connect(alice, "101");
    const page = await (await alice.request("/")).text();
    expect(page).toContain("<strong>user101@example.com · example-123456.com</strong>");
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
    const completionUrl = "https://widefleet.example.test/connections?completed=hubspot";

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
      .parse((await alice.request(upstream.authorize(destination, "101"))).headers.get("location"));

    expect(new URL(returned).pathname).toBe("/connect/complete");
    expect((await browser("bob").request(returned)).status).toBe(410);
    const completed = await alice.request(returned);
    expect(completed.status).toBe(303);
    expect(completed.headers.get("location")).toBe(completionUrl);
    expect((await alice.request(returned)).status).toBe(410);
    expect(await (await alice.request("/rpc/personal/status")).json()).toMatchObject({
      connection: "connected",
      account: { id: "123456:101" },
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
    const callback = upstream.authorize(await start(alice), "101");
    expect((await browser("alice").request(callback)).status).toBe(403);
    alice.identity.subject = "bob";
    expect((await alice.request(callback)).status).toBe(403);
    alice.identity.subject = "alice";
    expect((await alice.request(callback)).headers.get("location")).toBe(`${origin}/`);
    expect((await alice.request(callback)).headers.get("location")).not.toBe(`${origin}/`);

    // Switching HubSpot users needs a disconnect first.
    const other = upstream.authorize(await start(alice), "999");
    expect((await alice.request(other)).headers.get("location")).toContain("error=");
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      accountId: "123456:101",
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

  it("refreshes tokens, preserves accounts on outages and revokes only the current user's grant", async () => {
    const alice = browser("alice");
    const bob = browser("bob");
    await connect(alice, "101");
    await connect(bob, "102");
    const db = await runtime.getD1Database("DB");

    const expire = async () => {
      await db
        .prepare("UPDATE account SET accessTokenExpiresAt = ?")
        .bind(Date.now() - 60000)
        .run();
    };

    for (const refreshes of [1, 2]) {
      await expire();
      expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
        status: "connected",
      });
      expect(upstream.state.refreshes).toBe(refreshes);
    }

    await expire();
    upstream.state.unavailable = true;
    expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
      status: "refresh_failed",
    });
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "connected",
    });
    upstream.state.unavailable = false;
    const pending = upstream.authorize(await start(alice), "101");
    expect((await alice.request("/disconnect", "POST")).status).toBe(303);
    // Disconnecting revokes the refresh token at HubSpot.
    expect(upstream.revoked).toHaveLength(1);
    expect((await alice.request(pending)).status).toBe(403);
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "connection_required",
    });
    expect(await (await bob.request("/rpc/list")).json()).toMatchObject({
      status: "connected",
    });

    // A grant HubSpot already ended does not keep anyone from disconnecting.
    upstream.endGrant("102");
    expect((await bob.request("/disconnect", "POST")).status).toBe(303);
    expect(upstream.revoked).toHaveLength(1);
    expect(await (await bob.request("/rpc/status")).json()).toMatchObject({
      status: "connection_required",
    });
  });

  it("reports HubSpot's errors, rate limits and revoked tokens", async () => {
    const alice = browser("alice");
    await connect(alice, "101");
    upstream.state.answer = {
      status: 403,
      body: {
        status: "error",
        message: "This app hasn't been granted all required scopes to make this call.",
        correlationId: "2a1d6b8e-0000-4000-8000-000000000002",
        category: "MISSING_SCOPES",
        errors: [
          {
            message: "One or more of the following scopes are required.",
            context: { requiredGranularScopes: ["crm.objects.deals.read"] },
          },
        ],
        links: { "scopes-documentation": "https://developers.hubspot.com/scopes" },
      },
      headers: {},
    };
    expect(await (await alice.request("/rpc/deal")).json()).toEqual({
      status: "hubspot_error",
      error: {
        message: "This app hasn't been granted all required scopes to make this call.",
        correlationId: "2a1d6b8e-0000-4000-8000-000000000002",
        category: "MISSING_SCOPES",
        errors: [
          {
            message: "One or more of the following scopes are required.",
            context: { requiredGranularScopes: ["crm.objects.deals.read"] },
          },
        ],
        status: 403,
      },
    });
    upstream.state.answer = {
      status: 429,
      body: {
        status: "error",
        message: "You have reached your ten_secondly_rolling limit.",
        errorType: "RATE_LIMIT",
        correlationId: "2a1d6b8e-0000-4000-8000-000000000003",
        policyName: "TEN_SECONDLY_ROLLING",
      },
      headers: { "x-hubspot-ratelimit-interval-milliseconds": "10000" },
    };
    expect(await (await alice.request("/rpc/list")).json()).toEqual({
      status: "rate_limited",
      retryAfter: null,
      policyName: "TEN_SECONDLY_ROLLING",
    });
    // HubSpot's error fields are each optional.
    upstream.state.answer = {
      status: 403,
      body: { status: "error", category: "MISSING_SCOPES", correlationId: "c-4" },
      headers: {},
    };
    expect(await (await alice.request("/rpc/deal")).json()).toEqual({
      status: "hubspot_error",
      error: { category: "MISSING_SCOPES", correlationId: "c-4", status: 403 },
    });
    // A record that does not exist is answered with an HTML page.
    upstream.state.answer = {
      status: 404,
      text: "<html><body><h2>HTTP ERROR 404</h2><p>Resource not found</p></body></html>",
      headers: { "content-type": "text/html;charset=utf-8" },
    };
    expect(await (await alice.request("/rpc/deal")).json()).toEqual({
      status: "hubspot_error",
      error: { status: 404 },
    });
    // Larger responses are not read.
    upstream.state.answer = {
      status: 200,
      body: { results: [{ id: "1", properties: { notes: "x".repeat(9 * 1024 * 1024) } }] },
      headers: {},
    };
    expect(await (await alice.request("/rpc/list")).json()).toEqual({
      status: "too_large",
      maximumBytes: 8 * 1024 * 1024,
    });
    upstream.state.answer = { status: 502, body: null, headers: {} };
    expect((await alice.request("/rpc/list")).status).toBe(500);
    // Requests that do not match the operation never reach HubSpot.
    upstream.calls.length = 0;
    expect((await alice.request("/rpc/invalid")).status).toBe(500);
    expect(upstream.calls).toEqual([]);
    upstream.state.answer = {
      status: 401,
      body: {
        status: "error",
        message: "Authentication credentials not found.",
        category: "INVALID_AUTHENTICATION",
      },
      headers: {},
    };
    expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
      status: "reconnect_required",
    });
  });
});

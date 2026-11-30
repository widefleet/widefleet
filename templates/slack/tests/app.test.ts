import { build } from "esbuild";
import { Miniflare, type MiniflareOptions } from "miniflare";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { provider } from "./provider.ts";

describe("Slack personal account app", () => {
  const origin = "https://slack.example.test:25453";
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
              SLACK_CLIENT_ID: { type: "json", value: configured ? "1111.2222" : "" },
              SLACK_CLIENT_SECRET: { type: "json", value: configured ? "test-secret" : "" },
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

  it("shows the Slack app to create before setup without attempting OAuth", async () => {
    await runtime.setOptions(configuration(false));
    const alice = browser("alice");
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "setup_required",
      missing: ["SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET"],
    });
    const page = await (await alice.request("/")).text();
    expect(page).toContain(`${origin}/auth/callback/slack`);
    expect((await alice.request("/connect", "POST")).headers.get("location")).toBe("/");
  });

  it("connects people with the organization's Slack app and isolates users and identity issuers", async () => {
    const alice = browser("alice");
    const bob = browser("bob");
    expect(await (await alice.request("/rpc/history")).json()).toMatchObject({
      status: "connection_required",
    });
    const destination = new URL(await start(alice));
    // Slack's user flow, with every user scope the methods need, without PKCE.
    expect(destination.searchParams.has("code_challenge")).toBe(false);
    expect(destination.searchParams.get("scope")?.split(",")).toEqual(
      expect.arrayContaining(["chat:write", "channels:history", "search:read", "users:read.email"]),
    );
    await connect(alice, "U0ALICE01");
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "connected",
      accountId: "T0SYNTH01:U0ALICE01",
    });
    expect(await (await alice.request("/rpc/personal/status")).json()).toEqual({
      setup: "ready",
      connection: "connected",
      account: { id: "T0SYNTH01:U0ALICE01", label: "u0alice01@example.test (Synthetic Ünïcode)" },
    });
    upstream.calls.length = 0;
    expect(await (await alice.request("/rpc/history")).json()).toMatchObject({
      status: "connected",
      data: {
        ok: true,
        messages: [{ text: "Grüße 👋", user: "U0ALICE01" }],
        response_metadata: { next_cursor: "bmV4dA==" },
      },
    });
    // Methods Slack serves with GET take their arguments in the query.
    expect(upstream.calls).toEqual([
      {
        method: "GET",
        url: "https://slack.com/api/conversations.history?channel=C0SYNTH01&limit=1",
        type: null,
        body: "",
      },
    ]);
    // A later page continues at the earlier answer's cursor.
    expect(await (await alice.request("/rpc/history?cursor=bmV4dA==")).json()).toMatchObject({
      status: "connected",
      data: { messages: [{ text: "älter" }], has_more: false },
    });
    await expect(alice.request("/rpc/invalid")).resolves.toHaveProperty("status", 500);
    expect(upstream.calls).toHaveLength(2);
    expect(await (await bob.request("/rpc/status")).json()).toMatchObject({
      status: "connection_required",
    });
    alice.identity.issuer = "https://other-identity.example.test";
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "connection_required",
    });
    const db = await runtime.getD1Database("DB");

    const saved = z
      .object({ accessToken: z.string() })
      .parse(await db.prepare("SELECT accessToken FROM account").first());

    // Encrypted through the app key binding, not with an app-held secret.
    expect(saved.accessToken).toMatch(/^v1\./);
    expect(saved.accessToken).not.toContain("xoxp-");
  });

  it("asks before sending messages and invitations, sends JSON and returns Slack's errors", async () => {
    const alice = browser("alice");
    await connect(alice, "U0ALICE01");
    upstream.calls.length = 0;

    expect(await (await alice.request("/rpc/post")).json()).toEqual({
      resultType: "input_required",
      inputRequests: {
        approve: {
          message: `Run the Slack change "chatPostMessage"? It sends something to other people.\n\nInput:\n${JSON.stringify(
            { body: { channel: "C0SYNTH01", text: "Grüße 👋" } },
            null,
            2,
          )}`,
          requestedSchema: { type: "object", properties: {} },
        },
      },
    });
    alice.identity.answer = "decline";
    expect(await (await alice.request("/rpc/post")).json()).toEqual({ status: "declined" });
    expect(await (await alice.request("/rpc/invite")).json()).toEqual({ status: "declined" });
    expect(upstream.calls).toEqual([]);

    alice.identity.answer = "accept";
    expect(await (await alice.request("/rpc/post")).json()).toMatchObject({
      status: "connected",
      data: { ok: true, channel: "C0SYNTH01", ts: "3.000003" },
    });
    expect(upstream.calls).toEqual([
      {
        method: "POST",
        url: "https://slack.com/api/chat.postMessage",
        type: "application/json",
        body: JSON.stringify({ channel: "C0SYNTH01", text: "Grüße 👋" }),
      },
    ]);
    // Slack answers its errors with HTTP 200 and `ok: false`.
    expect(await (await alice.request("/rpc/post?channel=C0MISSING")).json()).toEqual({
      status: "slack_error",
      error: { error: "channel_not_found", details: {} },
    });
  });

  it("maps revoked tokens, missing scopes, rate limits and outages", async () => {
    const alice = browser("alice");
    await connect(alice, "U0ALICE01");

    const answers = [
      [
        { status: 200, body: { ok: false, error: "token_revoked" }, headers: {} },
        { status: "reconnect_required" },
      ],
      [
        {
          status: 200,
          body: { ok: false, error: "missing_scope", needed: "pins:read", provided: "chat:write" },
          headers: {},
        },
        { status: "permission_required", missing: ["pins:read"] },
      ],
      [
        {
          status: 429,
          body: { ok: false, error: "ratelimited" },
          headers: { "retry-after": "30" },
        },
        { status: "rate_limited", retryAfter: "30" },
      ],
      [
        {
          status: 200,
          body: {
            ok: false,
            error: "invalid_arguments",
            response_metadata: { messages: ["[ERROR] missing required field: channel"] },
          },
          headers: {},
        },
        {
          status: "slack_error",
          error: {
            error: "invalid_arguments",
            details: {
              response_metadata: { messages: ["[ERROR] missing required field: channel"] },
            },
          },
        },
      ],
    ] as const;

    for (const [answer, result] of answers) {
      upstream.state.answer = answer;
      expect(await (await alice.request("/rpc/identity")).json()).toMatchObject(result);
    }

    // An answer without Slack's `ok` is an outage, not an answer about the call.
    upstream.state.answer = { status: 503, body: null, headers: {} };
    expect((await alice.request("/rpc/identity")).status).toBe(500);
  });

  it("uploads and downloads file bytes only on Slack's file host", async () => {
    const alice = browser("alice");
    await connect(alice, "U0ALICE01");
    upstream.calls.length = 0;

    // A form-only method sends its arguments as a form.
    const started = z
      .object({ status: z.literal("connected"), data: z.object({ upload_url: z.url() }) })
      .parse(await (await alice.request("/rpc/upload-url")).json());

    expect(upstream.calls[0]).toMatchObject({
      method: "POST",
      url: "https://slack.com/api/files.getUploadURLExternal",
      type: "application/x-www-form-urlencoded;charset=UTF-8",
      body: "filename=bericht-%C3%BC.png&length=6",
    });
    expect(
      await (
        await alice.request(`/rpc/upload?url=${encodeURIComponent(started.data.upload_url)}`)
      ).json(),
    ).toEqual({ status: "connected", data: { uploaded: true } });
    expect(upstream.uploads.get("/upload/v1/synthetic-6")).toEqual({
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]),
      type: "image/png",
    });

    for (const url of [
      "https://evil.example.test/upload/v1/x",
      "http://files.slack.com/upload/v1/x",
      "https://files.slack.com/files-pri/T0/x",
    ])
      expect((await alice.request(`/rpc/upload?url=${encodeURIComponent(url)}`)).status).toBe(500);

    // Content for an upload Slack issued to someone else asks like a message.
    expect(
      await (
        await alice.request(
          `/rpc/upload?url=${encodeURIComponent("https://files.slack.com/upload/v1/foreign")}`,
        )
      ).json(),
    ).toMatchObject({ resultType: "input_required" });
    expect(upstream.uploads.has("/upload/v1/foreign")).toBe(false);

    // Completing shares the file into a channel, which asks first.
    expect(await (await alice.request("/rpc/complete")).json()).toMatchObject({
      resultType: "input_required",
    });
    alice.identity.answer = "accept";
    expect(await (await alice.request("/rpc/complete")).json()).toMatchObject({
      status: "connected",
      data: { files: [{ id: "F0SYNTH01" }] },
    });

    const file = "https://files.slack.com/files-pri/T0SYNTH01-F0SYNTH01/bericht.png";
    upstream.calls.length = 0;
    expect(
      await (await alice.request(`/rpc/download?url=${encodeURIComponent(file)}`)).json(),
    ).toEqual({
      status: "connected",
      data: { contentType: "image/png", base64: "iVBORwD/" },
    });
    expect(upstream.calls).toMatchObject([{ method: "GET", url: file }]);

    for (const url of [
      "https://slack.com/api/auth.test",
      "https://files.slack.com.evil.test/files-pri/x",
    ])
      expect((await alice.request(`/rpc/download?url=${encodeURIComponent(url)}`)).status).toBe(
        500,
      );
  });

  it("lets users choose their approval level on the app's page", async () => {
    const alice = browser("alice");
    await connect(alice, "U0ALICE01");
    const page = await (await alice.request("/")).text();
    expect(page).toContain("<strong>u0alice01@example.test (Synthetic Ünïcode)</strong>");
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
    // With approvals off, sending runs at once.
    expect(await (await alice.request("/rpc/post")).json()).toMatchObject({ status: "connected" });
  });

  it("asks people who granted fewer scopes to reconnect", async () => {
    upstream.state.scope = "chat:write,channels:history";
    const alice = browser("alice");
    await connect(alice, "U0ALICE01");
    upstream.calls.length = 0;

    // The answer names the scopes the grant lacks.
    for (const path of ["/rpc/history", "/rpc/status", "/rpc/post"]) {
      const { missing } = z
        .object({ status: z.literal("permission_required"), missing: z.array(z.string()) })
        .parse(await (await alice.request(path)).json());

      expect(missing).toEqual(expect.arrayContaining(["pins:read", "search:read"]));
      expect(missing).not.toContain("chat:write");
    }

    expect(upstream.calls).toEqual([]);
    upstream.state.scope = "";
    await connect(alice, "U0ALICE01");
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "connected",
    });
  });

  // Widefleet's My connections page opens a single-use launch link, and the
  // connection returns to Widefleet through a single-use completion link.
  it("connects from Widefleet's launch link and returns there, also when cancelled", async () => {
    const alice = browser("alice");
    const completionUrl = "https://widefleet.example.test/connections?completed=slack";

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
        (await alice.request(upstream.authorize(destination, "U0ALICE01"))).headers.get("location"),
      );

    expect(new URL(returned).pathname).toBe("/connect/complete");
    expect((await browser("bob").request(returned)).status).toBe(410);
    const completed = await alice.request(returned);
    expect(completed.status).toBe(303);
    expect(completed.headers.get("location")).toBe(completionUrl);
    expect((await alice.request(returned)).status).toBe(410);
    expect(await (await alice.request("/rpc/personal/status")).json()).toMatchObject({
      connection: "connected",
      account: { id: "T0SYNTH01:U0ALICE01" },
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
    const callback = upstream.authorize(await start(alice), "U0ALICE01");
    expect((await browser("alice").request(callback)).status).toBe(403);
    alice.identity.subject = "bob";
    expect((await alice.request(callback)).status).toBe(403);
    alice.identity.subject = "alice";
    expect((await alice.request(callback)).headers.get("location")).toBe(`${origin}/`);
    expect((await alice.request(callback)).headers.get("location")).not.toBe(`${origin}/`);

    // Switching members needs a disconnect first.
    const other = upstream.authorize(await start(alice), "U0OTHER99");
    expect((await alice.request(other)).headers.get("location")).toContain("error=");
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      accountId: "T0SYNTH01:U0ALICE01",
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

  it("revokes the token at Slack and disconnects only the current user", async () => {
    const alice = browser("alice");
    const bob = browser("bob");
    await connect(alice, "U0ALICE01");
    await connect(bob, "U0BOB0001");
    expect(await (await alice.request("/rpc/personal/disconnect", "POST")).json()).toEqual({
      disconnected: true,
    });
    expect(upstream.state.revoked).toBe(1);
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "connection_required",
    });
    expect(await (await bob.request("/rpc/identity")).json()).toMatchObject({
      status: "connected",
      data: { user_id: "U0BOB0001" },
    });
    // Disconnecting again, or after Slack revoked the token, still succeeds.
    upstream.state.answer = {
      status: 200,
      body: { ok: false, error: "invalid_auth" },
      headers: {},
    };
    expect((await bob.request("/disconnect", "POST")).status).toBe(303);
    expect(await (await bob.request("/rpc/status")).json()).toMatchObject({
      status: "connection_required",
    });
  });
});

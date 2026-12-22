import { build } from "esbuild";
import { Headers, Miniflare, type MiniflareOptions } from "miniflare";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { invoiceFile, provider } from "./provider.ts";

describe("Lexware app", () => {
  const origin = "https://lexware.example.test:25453";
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

  const configuration = () =>
    ({
      telemetry: { enabled: false },
      workers: [
        {
          config: {
            name: "lexware-test",
            compatibilityDate: "2026-10-01",
            compatibilityFlags: ["nodejs_compat"],
            manifest: {
              mainModule: "worker.js",
              modules: { "worker.js": { type: "esm", contents: script } },
            },
            env: {
              DB: { type: "d1", id: "accounts" },
              WIDEFLEET_ORIGIN: { type: "json", value: origin },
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
    const identity = { subject, issuer: "https://identity.example.test", answer: "" };

    const send = (path: string, method: string, body: string | null, type: string | null) => {
      const headers = new Headers({
        origin,
        "test-subject": identity.subject,
        "test-issuer": identity.issuer,
      });

      if (identity.answer) headers.set("test-answer", identity.answer);

      if (type) headers.set("content-type", type);

      return runtime.dispatchFetch(new URL(path, origin).href, {
        method,
        redirect: "manual",
        headers,
        body,
      });
    };

    return {
      identity,
      request: (path: string, method = "GET") => send(path, method, null, null),
      json: async (path: string) => (await send(path, "GET", null, null)).json(),
      post: (path: string, form: Record<string, string>) =>
        send(
          path,
          "POST",
          new URLSearchParams(form).toString(),
          "application/x-www-form-urlencoded",
        ),
      prepare: async (completionUrl: string) =>
        z
          .object({ url: z.url(), expiresAt: z.iso.datetime() })
          .parse(
            await (
              await send(
                "/rpc/personal/prepare",
                "POST",
                JSON.stringify({ completionUrl }),
                "application/json",
              )
            ).json(),
          ),
    };
  };

  const connect = async (client: ReturnType<typeof browser>, key: string) => {
    const response = await client.post("/connect", { key });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/");
  };

  const database = () => runtime.getD1Database("DB");

  const sent = () => upstream.calls.map(({ method, url }) => `${method} ${url}`);

  it("connects with the user's own Public API key and reads typed data", async () => {
    const alice = browser("alice");
    expect(await alice.json("/rpc/contacts")).toEqual({
      status: "connection_required",
      connectUrl: origin,
    });
    expect(await alice.json("/rpc/personal/status")).toEqual({
      setup: "ready",
      connection: "disconnected",
      account: null,
    });
    const empty = await (await alice.request("/")).text();
    expect(empty).toContain('name="key" type="password"');
    expect(empty).toContain("https://app.lexware.de/addons/public-api");
    expect(empty).not.toContain('name="level"');

    const key = upstream.createKey("Müller & Söhne GmbH");
    await connect(alice, key);
    expect(await alice.json("/rpc/status")).toEqual({
      status: "connected",
      organization: "Müller & Söhne GmbH",
      connectUrl: origin,
    });
    expect(await alice.json("/rpc/personal/status")).toMatchObject({
      setup: "ready",
      connection: "connected",
      account: { label: "Müller & Söhne GmbH" },
    });
    expect(await alice.json("/rpc/contacts")).toMatchObject({
      status: "connected",
      data: { content: [{ company: { name: "Müller & Söhne GmbH" } }], totalPages: 1 },
    });
    expect(await alice.json("/rpc/voucherlist")).toMatchObject({
      status: "connected",
      data: { content: [{ voucherNumber: "RE1012", openAmount: 74.8 }] },
    });
    expect(sent()).toEqual([
      "GET https://api.lexware.io/v1/profile",
      "GET https://api.lexware.io/v1/contacts?name=M%C3%BCller&customer=true&page=0",
      "GET https://api.lexware.io/v1/voucherlist?voucherType=invoice&voucherStatus=open%2Coverdue&size=50",
    ]);
    // Every JSON request asks for JSON, as Lexware's reference sends it.
    expect(upstream.calls.every(({ accept }) => accept === "application/json")).toBe(true);

    // Each user and identity issuer has their own connection.
    expect(await browser("bob").json("/rpc/status")).toMatchObject({
      status: "connection_required",
    });
    alice.identity.issuer = "https://other-identity.example.test";
    expect(await alice.json("/rpc/status")).toMatchObject({ status: "connection_required" });
    alice.identity.issuer = "https://identity.example.test";

    // The key is encrypted through the app key binding and never shown again.
    const saved = z
      .object({ apiKey: z.string() })
      .parse(await (await database()).prepare("SELECT apiKey FROM api_key").first());

    expect(saved.apiKey).toMatch(/^v1\./);
    expect(saved.apiKey).not.toContain("synthetic-");
    const page = await (await alice.request("/")).text();
    expect(page).toContain("<strong>Müller &#38; Söhne GmbH</strong>");
    expect(page).toContain('value="updates_and_deletions" checked');
    expect(page).not.toContain(key);
  });

  it("asks before changes as each user's approval level says and runs them only after approval", async () => {
    const alice = browser("alice");
    await connect(alice, upstream.createKey("Müller & Söhne GmbH"));
    upstream.calls.length = 0;

    // By default, a draft invoice is created at once with its exact JSON.
    expect(await alice.json("/rpc/invoice?name=Bäckerei Grün ✓")).toMatchObject({
      status: "connected",
      data: { id: "66196c43-baf3-4335-bfee-d610367059db", version: 1 },
    });
    expect(upstream.calls[0]).toMatchObject({
      method: "POST",
      url: "https://api.lexware.io/v1/invoices",
    });
    expect(JSON.parse(upstream.calls[0]?.body ?? "")).toMatchObject({
      address: { name: "Bäckerei Grün ✓", countryCode: "DE" },
      lineItems: [{ name: "Beratung für Grünflächen ✓", unitPrice: { netAmount: 95.5 } }],
    });

    // A finalized invoice enters the books, and a deletion removes data: both ask first.
    const question = z
      .object({
        resultType: z.literal("input_required"),
        inputRequests: z.object({ approve: z.object({ message: z.string() }) }),
      })
      .parse(await alice.json("/rpc/invoice?finalize"));

    expect(question.inputRequests.approve.message).toContain(
      'Run the Lexware change "createInvoice"? It creates data.',
    );
    expect(question.inputRequests.approve.message).toContain('"finalize": true');

    // Lexware reads a finalize parameter of any value, so any value but false asks.
    expect(await alice.json("/rpc/invoice?finalize=text")).toMatchObject({
      resultType: "input_required",
    });

    // A receipt attached to an existing voucher changes it.
    expect(await alice.json("/rpc/upload-voucher")).toMatchObject({
      resultType: "input_required",
    });
    expect(await alice.json("/rpc/delete-article")).toEqual({
      resultType: "input_required",
      inputRequests: {
        approve: {
          message: `Run the Lexware change "deleteArticle"? It deletes or replaces data.\n\nInput:\n${JSON.stringify({ id: "eb46d328-e1dc-11ee-8444-2fadfc15a567" }, null, 2)}`,
          requestedSchema: { type: "object", properties: {} },
        },
      },
    });
    expect(upstream.calls).toHaveLength(1);

    alice.identity.answer = "decline";
    expect(await alice.json("/rpc/delete-article")).toEqual({ status: "declined" });
    expect(upstream.calls).toHaveLength(1);

    alice.identity.answer = "accept";
    expect(await alice.json("/rpc/delete-article")).toEqual({ status: "connected", data: null });
    expect(await alice.json("/rpc/invoice?finalize")).toMatchObject({ status: "connected" });
    expect(sent().slice(1)).toEqual([
      "DELETE https://api.lexware.io/v1/articles/eb46d328-e1dc-11ee-8444-2fadfc15a567",
      "POST https://api.lexware.io/v1/invoices?finalize=true",
    ]);

    // Asking more takes effect at once; then a draft asks too.
    alice.identity.answer = "";
    expect(await alice.json("/rpc/set-level?level=all_changes")).toEqual({
      status: "updated",
      level: "all_changes",
    });
    expect(await alice.json("/rpc/invoice")).toMatchObject({ resultType: "input_required" });

    // Asking less asks to confirm; without questions, finalizing runs at once.
    expect(await alice.json("/rpc/set-level?level=none")).toMatchObject({
      resultType: "input_required",
    });
    alice.identity.answer = "accept";
    expect(await alice.json("/rpc/set-level?level=none")).toEqual({
      status: "updated",
      level: "none",
    });
    alice.identity.answer = "";
    expect(await alice.json("/rpc/invoice?finalize")).toMatchObject({ status: "connected" });

    // Each user has their own level.
    const bob = browser("bob");
    await connect(bob, upstream.createKey("Bob KG"));
    expect(await bob.json("/rpc/invoice")).toMatchObject({ status: "connected" });
    expect(await bob.json("/rpc/delete-article")).toMatchObject({ resultType: "input_required" });
  });

  it("downloads files in the media type asked for and uploads binary files", async () => {
    const alice = browser("alice");
    await connect(alice, upstream.createKey("Müller & Söhne GmbH"));
    upstream.calls.length = 0;

    expect(await alice.json("/rpc/download")).toEqual({
      status: "connected",
      data: { contentType: "application/pdf", base64: btoa(String.fromCharCode(...invoiceFile)) },
    });
    expect(await alice.json("/rpc/download?accept=application/xml")).toEqual({
      status: "connected",
      data: {
        contentType: "application/xml",
        text: '<?xml version="1.0"?><Invoice>Müller ✓</Invoice>',
      },
    });
    expect(upstream.calls.map(({ accept }) => accept)).toEqual([null, "application/xml"]);

    const bytes = [0x25, 0x50, 0x44, 0x46, 0, 255, 128, 0xc3, 0x28];
    expect(
      await alice.json(
        `/rpc/upload?base64=${encodeURIComponent(btoa(String.fromCharCode(...bytes)))}`,
      ),
    ).toEqual({
      status: "connected",
      data: {
        id: "8118c402-1c70-4da1-a9f1-a22f480cc623",
        voucherId: "1deeb1c1-47d6-43f9-9512-c18dd37826fe",
      },
    });
    expect(upstream.uploads).toEqual([{ type: "application/pdf", bytes, uploadType: "voucher" }]);
  });

  it("lets users choose their approval level on the app's page", async () => {
    const alice = browser("alice");
    await connect(alice, upstream.createKey("Müller & Söhne GmbH"));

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
    expect(await alice.json("/rpc/level")).toEqual({ status: "signed_in", level: "none" });
    expect(await (await alice.request("/")).text()).toContain('value="none" checked');
  });

  it("asks only users who can run the change", async () => {
    expect(await browser("alice").json("/rpc/delete-article")).toEqual({
      status: "connection_required",
      connectUrl: origin,
    });
    expect(upstream.calls).toEqual([]);
    expect(await (await runtime.dispatchFetch(`${origin}/rpc/level`)).json()).toEqual({
      status: "authentication_required",
    });
  });

  it("shows a key Lexware no longer accepts and keeps keys without the profile scope", async () => {
    const alice = browser("alice");
    const key = upstream.createKey("Müller & Söhne GmbH");
    await connect(alice, key);
    upstream.revokeKey(key);

    expect(await alice.json("/rpc/contacts")).toEqual({
      status: "reconnect_required",
      connectUrl: origin,
    });
    expect(await (await alice.request("/")).text()).toContain("Lexware no longer accepts the key");

    // A key may leave out the profile; it is saved and works for its other scopes.
    upstream.state.profileStatus = 403;
    await connect(alice, upstream.createKey("Ohne Profil AG"));
    expect(await alice.json("/rpc/status")).toEqual({
      status: "connected",
      organization: null,
      connectUrl: origin,
    });
    expect(await alice.json("/rpc/personal/status")).toMatchObject({
      connection: "connected",
      account: null,
    });
    expect(await alice.json("/rpc/contacts")).toMatchObject({ status: "connected" });
    expect(await (await alice.request("/")).text()).toContain(
      "<strong>Lexware organization</strong>",
    );
  });

  it("refuses keys Lexware does not accept, foreign forms and anonymous callers", async () => {
    const alice = browser("alice");
    const refused = await alice.post("/connect", { key: "synthetic-unknown-key" });
    expect(refused.headers.get("location")).toBe("/?error=rejected");
    expect((await alice.post("/connect", { key: " " })).headers.get("location")).toBe(
      "/?error=rejected",
    );
    expect(await (await alice.request("/?error=rejected")).text()).toContain(
      "Lexware did not accept this key",
    );

    upstream.state.profileStatus = 503;
    expect(
      (await alice.post("/connect", { key: upstream.createKey("Müller") })).headers.get("location"),
    ).toBe("/?error=unavailable");
    upstream.state.profileStatus = null;

    const foreign = await runtime.dispatchFetch(`${origin}/connect`, {
      method: "POST",
      body: new URLSearchParams({ key: upstream.createKey("Müller") }).toString(),
      headers: {
        origin: "https://other.example.test",
        "content-type": "application/x-www-form-urlencoded",
        "test-subject": "alice",
      },
    });

    expect(foreign.status).toBe(403);
    expect(
      await (await database()).prepare("SELECT COUNT(*) AS count FROM api_key").first("count"),
    ).toBe(0);
    expect(await alice.json("/rpc/status")).toMatchObject({ status: "connection_required" });

    expect((await runtime.dispatchFetch(origin)).status).toBe(401);
    expect(await (await runtime.dispatchFetch(`${origin}/rpc/contacts`)).json()).toEqual({
      status: "authentication_required",
    });
    expect((await alice.request("/auth/callback/lexware")).status).toBe(404);
  });

  it("connects from Widefleet's connections page and returns there", async () => {
    const alice = browser("alice");
    const completionUrl = "https://widefleet.example.test/connections?app=lexware";
    const launch = await alice.prepare(completionUrl);
    expect(launch.url).toMatch(new RegExp(`^${origin}/connect/start\\?ticket=`));

    // Another user cannot use the link.
    expect((await browser("bob").request(launch.url)).status).toBe(410);

    const started = await alice.request(launch.url);
    expect(started.status).toBe(303);
    const asking = z.string().parse(started.headers.get("location"));
    const ticket = z.string().parse(new URL(asking, origin).searchParams.get("ticket"));
    expect(await (await alice.request(asking)).text()).toContain(
      `<input type="hidden" name="ticket" value="${ticket}">`,
    );
    expect((await alice.request(launch.url)).status).toBe(410);

    // A refused key asks again, still on the way back.
    const refused = await alice.post("/connect", { key: "synthetic-unknown-key", ticket });
    expect(refused.headers.get("location")).toBe(`/?error=rejected&ticket=${ticket}`);

    // A Lexware outage while checking the key asks again too.
    upstream.state.offline = true;
    const unreachable = await alice.post("/connect", { key: upstream.createKey("Müller"), ticket });
    expect(unreachable.headers.get("location")).toBe(`/?error=unavailable&ticket=${ticket}`);
    upstream.state.offline = false;

    // The form ends on the app's own page, as its form-action policy requires,
    // which then navigates back to Widefleet.
    const saved = await alice.post("/connect", { key: upstream.createKey("Müller"), ticket });
    expect(saved.status).toBe(200);
    expect(saved.headers.get("location")).toBeNull();
    const back = `/connect/complete?ticket=${ticket}`;
    expect(await saved.text()).toContain(
      `<meta http-equiv="refresh" content="0;url=${back}"><p>Your Lexware organization is connected. <a href="${back}">`,
    );
    const completed = await alice.request(`/connect/complete?ticket=${ticket}`);
    expect(completed.headers.get("location")).toBe(completionUrl);
    expect((await alice.request(`/connect/complete?ticket=${ticket}`)).status).toBe(410);
    expect(await alice.json("/rpc/personal/status")).toMatchObject({ connection: "connected" });
  });

  it("disconnects only the current user", async () => {
    const alice = browser("alice");
    const bob = browser("bob");
    await connect(alice, upstream.createKey("Alice GmbH"));
    await connect(bob, upstream.createKey("Bob KG"));

    expect(await alice.json("/rpc/personal/disconnect")).toEqual({ disconnected: true });
    expect(await alice.json("/rpc/contacts")).toMatchObject({ status: "connection_required" });
    expect(await bob.json("/rpc/contacts")).toMatchObject({ status: "connected" });

    expect((await bob.request("/disconnect", "POST")).headers.get("location")).toBe("/");
    expect(await bob.json("/rpc/status")).toMatchObject({ status: "connection_required" });
    expect(
      await (await database()).prepare("SELECT COUNT(*) AS count FROM api_key").first("count"),
    ).toBe(0);
  });

  it("reports Lexware's errors, missing scopes, throttling and large results", async () => {
    const alice = browser("alice");
    await connect(alice, upstream.createKey("Müller & Söhne GmbH"));

    const legacy = {
      IssueList: [
        {
          i18nKey: "missing_entity",
          source: "company.name",
          type: "validation_failure",
          additionalData: null,
          args: null,
        },
      ],
    };

    upstream.state.answer = { status: 406, body: legacy, headers: {} };
    expect(await alice.json("/rpc/contacts")).toEqual({
      status: "lexware_error",
      error: { status: 406, body: legacy },
    });
    upstream.state.answer = {
      status: 409,
      body: { status: 409, error: "Conflict", message: "Veraltete Version ✗" },
      headers: {},
    };
    expect(await alice.json("/rpc/voucherlist")).toEqual({
      status: "lexware_error",
      error: {
        status: 409,
        body: { status: 409, error: "Conflict", message: "Veraltete Version ✗" },
      },
    });
    upstream.state.answer = {
      status: 504,
      body: { message: "Endpoint request timed out" },
      headers: {},
    };
    expect(await alice.json("/rpc/contacts")).toEqual({
      status: "lexware_error",
      error: { status: 504, body: { message: "Endpoint request timed out" } },
    });
    upstream.state.answer = { status: 403, body: { message: "Forbidden" }, headers: {} };
    expect(await alice.json("/rpc/contacts")).toEqual({
      status: "permission_required",
      connectUrl: origin,
    });
    upstream.state.answer = { status: 429, body: null, headers: { "retry-after": "1" } };
    expect(await alice.json("/rpc/contacts")).toEqual({ status: "rate_limited", retryAfter: "1" });
    // Larger responses are not read.
    upstream.state.answer = {
      status: 200,
      body: { content: [{ note: "x".repeat(9 * 1024 * 1024) }] },
      headers: {},
    };
    expect(await alice.json("/rpc/contacts")).toEqual({
      status: "too_large",
      maximumBytes: 8 * 1024 * 1024,
    });
    // Requests that do not match the operation never reach Lexware.
    upstream.calls.length = 0;
    expect((await alice.request("/rpc/invalid")).status).toBe(500);
    expect(upstream.calls).toEqual([]);
  });
});

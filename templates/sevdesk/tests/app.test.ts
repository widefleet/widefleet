import { build } from "esbuild";
import { Headers, Miniflare, type MiniflareOptions } from "miniflare";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { receipt } from "./fixtures.ts";
import { provider } from "./provider.ts";

describe("sevdesk app", () => {
  const origin = "https://sevdesk.example.test:25453";
  const api = "https://my.sevdesk.de/api/v1";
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
            name: "sevdesk-test",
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

  const connect = async (client: ReturnType<typeof browser>, token: string) => {
    const response = await client.post("/connect", { token });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/");
  };

  const database = () => runtime.getD1Database("DB");

  it("connects with the user's own API token and reads typed data", async () => {
    const alice = browser("alice");
    expect(await alice.json("/rpc/invoices")).toEqual({
      status: "connection_required",
      connectUrl: origin,
    });
    expect(await alice.json("/rpc/personal/status")).toEqual({
      setup: "ready",
      connection: "disconnected",
      account: null,
    });
    const empty = await (await alice.request("/")).text();
    expect(empty).toContain('name="token" type="password"');
    expect(empty).not.toContain('name="level"');

    const token = upstream.createToken("alice");
    await connect(alice, token);
    expect(await alice.json("/rpc/status")).toEqual({ status: "connected", connectUrl: origin });
    expect(await alice.json("/rpc/personal/status")).toEqual({
      setup: "ready",
      connection: "connected",
      account: null,
    });
    expect(await alice.json("/rpc/invoices")).toEqual({
      status: "connected",
      data: {
        objects: [
          {
            id: "101",
            objectName: "Invoice",
            invoiceNumber: "RE-1001",
            status: "200",
            sumGross: "119.00",
            contact: { id: "12", objectName: "Contact", name: "alice's Bäckerei" },
          },
        ],
        total: "1",
      },
    });
    expect(await alice.json("/rpc/next-number")).toEqual({
      status: "connected",
      data: { objects: { nextSequence: "RE-1002" } },
    });

    // Filters from sevdesk's reference text: related objects by ID and model,
    // tags as indexed parameters, nested resources joined with commas.
    const query = new URLSearchParams({
      status: "200",
      "contact[id]": "12",
      "contact[objectName]": "Contact",
      limit: "50",
      countAll: "true",
      embed: "contact,tags",
      "tags[0][id]": "5",
      "tags[0][objectName]": "Tag",
      fulltextSearch: "Bäckerei & Café",
    });

    const sent = new URL(z.string().parse(upstream.calls[1]?.url));

    expect(`${sent.origin}${sent.pathname}`).toBe(`${api}/Invoice`);
    expect([...sent.searchParams.keys()]).toHaveLength([...query.keys()].length);
    expect(Object.fromEntries(sent.searchParams)).toEqual(Object.fromEntries(query));
    expect(upstream.calls.map(({ method, url }) => `${method} ${url.split("?")[0]}`)).toEqual([
      `GET ${api}/Tools/bookkeepingSystemVersion`,
      `GET ${api}/Invoice`,
      `GET ${api}/SevSequence/Factory/getByType`,
    ]);

    // sevdesk reads the token itself from the Authorization header, and asks
    // integrations to name themselves.
    for (const call of upstream.calls) {
      expect(call.authorization).toBe(token);
      expect(call.userAgent).toBe("Widefleet sevdesk app");
    }

    // Each user and identity issuer has their own connection.
    expect(await browser("bob").json("/rpc/status")).toMatchObject({
      status: "connection_required",
    });
    alice.identity.issuer = "https://other-identity.example.test";
    expect(await alice.json("/rpc/status")).toMatchObject({ status: "connection_required" });
    alice.identity.issuer = "https://identity.example.test";

    // The token is encrypted through the app key binding and never shown again.
    const saved = z
      .string()
      .parse(await (await database()).prepare("SELECT apiToken FROM api_token").first("apiToken"));

    expect(saved).toMatch(/^v1\./);
    expect(saved).not.toContain(token);
    const page = await (await alice.request("/")).text();
    expect(page).toContain("<strong>sevdesk account</strong>");
    expect(page).toContain('value="updates_and_deletions" checked');
    expect(page).not.toContain(token);
  });

  it("asks before changes as each user's approval level says and runs them only after approval", async () => {
    const alice = browser("alice");
    await connect(alice, upstream.createToken("alice"));
    upstream.calls.length = 0;

    // By default, creating runs at once; deleting asks first.
    expect(await alice.json("/rpc/create-contact")).toMatchObject({
      status: "connected",
      data: { objects: { id: "13", name: "Müller & Söhne GmbH" } },
    });
    expect(upstream.calls[0]).toMatchObject({
      method: "POST",
      url: `${api}/Contact`,
      type: "application/json",
      body: JSON.stringify({
        name: "Müller & Söhne GmbH",
        status: 100,
        category: { id: 3, objectName: "Category" },
      }),
    });
    expect(await alice.json("/rpc/delete-contact")).toEqual({
      resultType: "input_required",
      inputRequests: {
        approve: {
          message: `Run the sevdesk change "deleteContact"? It deletes or replaces data.\n\nInput:\n${JSON.stringify({ contactId: 12 }, null, 2)}`,
          requestedSchema: { type: "object", properties: {} },
        },
      },
    });
    // Reading a PDF can mark the document as sent, so it asks like a change.
    expect(await alice.json("/rpc/pdf")).toMatchObject({ resultType: "input_required" });
    expect(upstream.calls).toHaveLength(1);

    alice.identity.answer = "decline";
    expect(await alice.json("/rpc/delete-contact")).toEqual({ status: "declined" });
    expect(upstream.calls).toHaveLength(1);

    alice.identity.answer = "accept";
    expect(await alice.json("/rpc/delete-contact")).toEqual({
      status: "connected",
      data: { objects: [null] },
    });
    expect(await alice.json("/rpc/pdf")).toEqual({
      status: "connected",
      data: {
        objects: {
          filename: "RE-1001.pdf",
          mimeType: "application/pdf",
          base64encoded: true,
          content: "JVBERi0=",
        },
      },
    });
    expect(upstream.calls.slice(1).map(({ method, url }) => `${method} ${url}`)).toEqual([
      `DELETE ${api}/Contact/12`,
      `GET ${api}/Invoice/101/getPdf?preventSendBy=true`,
    ]);

    // Asking more takes effect at once; then creating asks too.
    alice.identity.answer = "";
    expect(await alice.json("/rpc/set-level?level=all_changes")).toEqual({
      status: "updated",
      level: "all_changes",
    });
    expect(await alice.json("/rpc/create-contact")).toMatchObject({
      resultType: "input_required",
    });
    // Asking less asks the user to confirm.
    expect(await alice.json("/rpc/set-level?level=none")).toMatchObject({
      resultType: "input_required",
    });
    alice.identity.answer = "accept";
    expect(await alice.json("/rpc/set-level?level=none")).toEqual({
      status: "updated",
      level: "none",
    });
    alice.identity.answer = "";
    expect(await alice.json("/rpc/delete-contact")).toMatchObject({ status: "connected" });

    // Each user has their own level.
    const bob = browser("bob");
    await connect(bob, upstream.createToken("bob"));
    expect(await bob.json("/rpc/create-contact")).toMatchObject({ status: "connected" });
    expect(await bob.json("/rpc/delete-contact")).toMatchObject({ resultType: "input_required" });
  });

  it("uploads a receipt's bytes and attaches it to a voucher", async () => {
    const alice = browser("alice");
    await connect(alice, upstream.createToken("alice"));
    alice.identity.answer = "accept";

    expect(await alice.json("/rpc/upload")).toMatchObject({
      status: "connected",
      data: { objects: { filename: "f019bec36c65f5a0e7d2c63cc33f0681.png" } },
    });
    expect(upstream.uploads).toEqual([{ name: "file", type: "image/png", bytes: [...receipt] }]);
    expect(upstream.calls.at(-1)?.type).toMatch(/^multipart\/form-data; boundary=/);

    expect(await alice.json("/rpc/save-voucher")).toEqual({
      status: "connected",
      data: { objects: { voucher: { id: "301", objectName: "Voucher" }, voucherPos: [] } },
    });
    const saved = z.string().parse(upstream.calls.at(-1)?.body);
    expect(JSON.parse(saved)).toMatchObject({
      voucher: { supplierName: "Bäckerei Kühne", description: "Brötchen für das Team ☕" },
      filename: "f019bec36c65f5a0e7d2c63cc33f0681.png",
    });
  });

  it("sends an export's query as sevdesk reads it", async () => {
    const alice = browser("alice");
    await connect(alice, upstream.createToken("alice"));

    expect(await alice.json("/rpc/export")).toEqual({
      status: "connected",
      data: {
        objects: {
          filename: "Rechnungen.csv",
          mimetype: "text/csv",
          base64Encoded: true,
          content: "UmU=",
        },
      },
    });
    const sent = new URL(z.string().parse(upstream.calls.at(-1)?.url));
    expect(`${sent.origin}${sent.pathname}`).toBe(`${api}/Export/invoiceCsv`);
    expect([...sent.searchParams]).toEqual([
      ["sevQuery[modelName]", "Invoice"],
      ["sevQuery[objectName]", "SevQuery"],
      ["sevQuery[filter][invoiceType][]", "RE"],
      ["sevQuery[filter][invoiceType][]", "SR"],
      ["sevQuery[filter][startDate]", "2026-11-01T00:00:00+01:00"],
      ["sevQuery[filter][contact][id]", "12"],
      ["sevQuery[filter][contact][objectName]", "Contact"],
    ]);
  });

  it("asks for a new token once sevdesk no longer accepts the saved one", async () => {
    const alice = browser("alice");
    const token = upstream.createToken("alice");
    await connect(alice, token);
    upstream.revokeToken(token);

    expect(await alice.json("/rpc/invoices")).toEqual({
      status: "reconnect_required",
      connectUrl: origin,
    });
    expect(await alice.json("/rpc/status")).toEqual({
      status: "reconnect_required",
      connectUrl: origin,
    });
    expect(await alice.json("/rpc/personal/status")).toMatchObject({ connection: "disconnected" });
    expect(await (await alice.request("/")).text()).toContain(
      "sevdesk no longer accepts the token",
    );
    // A refused token is not sent again.
    const sent = upstream.calls.length;
    expect(await alice.json("/rpc/invoices")).toMatchObject({ status: "reconnect_required" });
    expect(upstream.calls).toHaveLength(sent);

    await connect(alice, upstream.createToken("alice"));
    expect(await alice.json("/rpc/invoices")).toMatchObject({ status: "connected" });
  });

  it("refuses tokens sevdesk does not accept, foreign forms and anonymous callers", async () => {
    const alice = browser("alice");
    const refused = await alice.post("/connect", { token: "0123456789abcdef0123456789abcdef" });
    expect(refused.headers.get("location")).toBe("/?error=rejected");
    expect((await alice.post("/connect", { token: " " })).headers.get("location")).toBe(
      "/?error=rejected",
    );
    expect(await (await alice.request("/?error=rejected")).text()).toContain(
      "sevdesk did not accept this API token",
    );

    upstream.state.offline = true;
    expect(
      (await alice.post("/connect", { token: upstream.createToken("alice") })).headers.get(
        "location",
      ),
    ).toBe("/?error=unavailable");
    upstream.state.offline = false;

    const foreign = await runtime.dispatchFetch(`${origin}/connect`, {
      method: "POST",
      body: new URLSearchParams({ token: upstream.createToken("alice") }).toString(),
      headers: {
        origin: "https://other.example.test",
        "content-type": "application/x-www-form-urlencoded",
        "test-subject": "alice",
      },
    });

    expect(foreign.status).toBe(403);
    expect(
      await (await database()).prepare("SELECT COUNT(*) AS count FROM api_token").first("count"),
    ).toBe(0);
    expect(await alice.json("/rpc/status")).toMatchObject({ status: "connection_required" });

    expect((await runtime.dispatchFetch(origin)).status).toBe(401);
    expect(await (await runtime.dispatchFetch(`${origin}/rpc/invoices`)).json()).toEqual({
      status: "authentication_required",
    });
    expect(await (await runtime.dispatchFetch(`${origin}/rpc/level`)).json()).toEqual({
      status: "authentication_required",
    });
    // Changes ask only users who can run them.
    expect(await alice.json("/rpc/delete-contact")).toMatchObject({
      status: "connection_required",
    });
  });

  it("connects from Widefleet's connections page and returns there", async () => {
    const alice = browser("alice");
    const completionUrl = "https://widefleet.example.test/connections?app=sevdesk";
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

    // A refused token asks again, still on the way back.
    const refused = await alice.post("/connect", { token: "unknown", ticket });
    expect(refused.headers.get("location")).toBe(`/?error=rejected&ticket=${ticket}`);
    expect(await (await alice.request(`/?error=rejected&ticket=${ticket}`)).text()).toContain(
      `<a href="/connect/complete?ticket=${ticket}&amp;error=cancelled">Cancel and go back</a>`,
    );

    // The form ends on the app's own page, as its form-action policy requires,
    // which then navigates back to the calling page.
    const saved = await alice.post("/connect", { token: upstream.createToken("alice"), ticket });
    expect(saved.status).toBe(200);
    const back = `/connect/complete?ticket=${ticket}`;
    expect(await saved.text()).toContain(
      `<meta http-equiv="refresh" content="0;url=${back}"><p>Your sevdesk account is connected. <a href="${back}">`,
    );
    const completed = await alice.request(back);
    expect(completed.headers.get("location")).toBe(completionUrl);
    expect((await alice.request(back)).status).toBe(410);
    expect(await alice.json("/rpc/personal/status")).toMatchObject({ connection: "connected" });

    // Leaving without a token returns with the reason.
    const again = await alice.request((await alice.prepare(completionUrl)).url);

    const returning = z
      .string()
      .parse(
        new URL(z.string().parse(again.headers.get("location")), origin).searchParams.get("ticket"),
      );

    const cancelled = await alice.request(`/connect/complete?ticket=${returning}&error=cancelled`);
    expect(cancelled.headers.get("location")).toBe(`${completionUrl}&connectionError=failed`);
  });

  it("disconnects only the current user", async () => {
    const alice = browser("alice");
    const bob = browser("bob");
    await connect(alice, upstream.createToken("alice"));
    await connect(bob, upstream.createToken("bob"));

    expect(await alice.json("/rpc/personal/disconnect")).toEqual({ disconnected: true });
    expect(await alice.json("/rpc/invoices")).toMatchObject({ status: "connection_required" });
    expect(await bob.json("/rpc/invoices")).toMatchObject({ status: "connected" });

    expect((await bob.request("/disconnect", "POST")).headers.get("location")).toBe("/");
    expect(await bob.json("/rpc/status")).toMatchObject({ status: "connection_required" });
  });

  it("lets users choose their approval level on the app's page", async () => {
    const alice = browser("alice");
    await connect(alice, upstream.createToken("alice"));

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

  it("reports sevdesk's errors, throttling and large results", async () => {
    const alice = browser("alice");
    await connect(alice, upstream.createToken("alice"));
    upstream.state.answer = {
      status: 422,
      body: { objects: null, error: { message: "Steuersatz 16 ist nicht erlaubt", code: null } },
      headers: {},
    };
    expect(await alice.json("/rpc/invoices")).toEqual({
      status: "sevdesk_error",
      error: {
        status: 422,
        message: "Steuersatz 16 ist nicht erlaubt",
        body: { objects: null, error: { message: "Steuersatz 16 ist nicht erlaubt", code: null } },
      },
    });
    upstream.state.answer = { status: 500, body: null, headers: {} };
    expect(await alice.json("/rpc/invoices")).toEqual({
      status: "sevdesk_error",
      error: { status: 500, message: null, body: null },
    });
    upstream.state.answer = { status: 429, body: null, headers: { "retry-after": "30" } };
    expect(await alice.json("/rpc/invoices")).toEqual({
      status: "rate_limited",
      retryAfter: "30",
    });
    // Larger responses are not read.
    upstream.state.answer = {
      status: 200,
      body: { objects: [{ description: "x".repeat(9 * 1024 * 1024) }] },
      headers: {},
    };
    expect(await alice.json("/rpc/invoices")).toEqual({
      status: "too_large",
      maximumBytes: 8 * 1024 * 1024,
    });
    // Requests that do not match the operation never reach sevdesk.
    upstream.calls.length = 0;
    expect((await alice.request("/rpc/invalid")).status).toBe(500);
    expect(upstream.calls).toEqual([]);
  });
});

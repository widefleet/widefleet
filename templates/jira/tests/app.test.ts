import { build } from "esbuild";
import { Miniflare, type MiniflareOptions } from "miniflare";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { cloudId, error, provider } from "./provider.ts";

describe("Jira personal account app", () => {
  const origin = "https://jira.example.test:25453";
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
              JIRA_CLIENT_ID: {
                type: "json",
                value: configured ? "test-jira-client" : "",
              },
              JIRA_CLIENT_SECRET: {
                type: "json",
                value: configured ? "test-jira-secret" : "",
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
      request: async (path: string, method = "GET", requestOrigin = origin) => {
        const response = await runtime.dispatchFetch(new URL(path, origin).href, {
          method,
          redirect: "manual",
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

    const address = destination.replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCharCode(Number(code)),
    );

    return address;
  };

  const connect = async (client: ReturnType<typeof browser>, user: string) => {
    const response = await client.request(upstream.authorize(await start(client), user));
    expect(response.headers.get("location"), await response.text()).toBe(`${origin}/`);
  };

  it("shows missing settings before setup without attempting OAuth", async () => {
    await runtime.setOptions(configuration(false));
    const alice = browser("alice");
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "setup_required",
      missing: ["JIRA_CLIENT_ID", "JIRA_CLIENT_SECRET"],
    });
    const page = await (await alice.request("/")).text();
    expect(page).toContain("/auth/callback/atlassian");
    expect((await alice.request("/connect", "POST")).headers.get("location")).toBe("/");
  });

  it("lists the connected sites and sends typed requests through Atlassian's gateway, isolating users and identity issuers", async () => {
    const alice = browser("alice");
    const bob = browser("bob");
    expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
      status: "connection_required",
    });
    await connect(alice, "account-101");
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "connected",
      accountId: "account-101",
    });
    // The page names the person who connected.
    expect(await (await alice.request("/")).text()).toContain("account-101@example.test");
    expect(await (await alice.request("/rpc/sites")).json()).toMatchObject({
      status: "connected",
      data: [{ id: cloudId, name: "Synthetic Jira", url: "https://synthetic.atlassian.net" }],
    });
    expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
      status: "connected",
      data: {
        issues: [{ key: "WF-1", fields: { summary: "Angebot für account-101 prüfen" } }],
        isLast: true,
      },
    });
    const query = new URLSearchParams({ jql: "assignee = currentUser() ORDER BY updated DESC" });
    query.append("maxResults", "50");
    query.append("fields", "summary");
    query.append("fields", "status");
    expect(upstream.calls).toEqual([
      {
        method: "GET",
        url: `https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3/search/jql?${query.toString()}`,
        body: null,
        type: null,
        token: upstream.calls[0]?.token,
      },
    ]);
    expect(upstream.calls[0]?.token).toMatch(/^synthetic-access-/);

    // Jira Software's lists join their values with commas.
    expect(await (await alice.request("/rpc/boards")).json()).toMatchObject({
      status: "connected",
      data: { values: [{ id: 1, type: "scrum" }] },
    });
    expect(upstream.calls.at(-1)?.url).toBe(
      `https://api.atlassian.com/ex/jira/${cloudId}/rest/agile/1.0/board?type=scrum%2Ckanban`,
    );

    // So do the field names Jira Software describes as a list of objects.
    expect(await (await alice.request("/rpc/agile-issue")).json()).toMatchObject({
      status: "connected",
      data: { key: "WF-1", fields: { summary: "Sprint für Jürgen planen" } },
    });
    expect(upstream.calls.at(-1)?.url).toBe(
      `https://api.atlassian.com/ex/jira/${cloudId}/rest/agile/1.0/issue/WF-1?fields=summary%2Csprint`,
    );

    // A site the connection does not reach answers Atlassian's gateway error.
    expect(await (await alice.request("/rpc/list?cloudId=other-site")).json()).toEqual({
      status: "jira_error",
      error: { status: 404, body: { code: 404, message: "Site not found or app not installed" } },
    });

    for (const id of ["..", "."])
      expect((await alice.request(`/rpc/list?cloudId=${id}`)).status).toBe(500);

    expect(await (await bob.request("/rpc/status")).json()).toMatchObject({
      status: "connection_required",
    });
    alice.identity.issuer = "https://other-identity.example.test";
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "connection_required",
    });
    const db = await runtime.getD1Database("DB");

    const saved = z
      .object({ accessToken: z.string(), refreshToken: z.string() })
      .parse(await db.prepare("SELECT accessToken, refreshToken FROM account").first());

    // Encrypted through the app key binding, not with an app-held secret.
    expect(saved.accessToken).toMatch(/^v1\./);
    expect(JSON.stringify(saved)).not.toContain("synthetic-");
  });

  it("refreshes an expired access token and keeps the rotated refresh token", async () => {
    const alice = browser("alice");
    await connect(alice, "account-101");
    const db = await runtime.getD1Database("DB");

    const expire = () =>
      db
        .prepare("UPDATE account SET accessTokenExpiresAt = ?")
        .bind(Date.now() - 1000)
        .run();

    await expire();
    expect(await (await alice.request("/rpc/list")).json()).toMatchObject({ status: "connected" });
    // The next refresh uses the refresh token Atlassian rotated in; the old one is disabled.
    await expire();
    expect(await (await alice.request("/rpc/list")).json()).toMatchObject({ status: "connected" });
    expect(upstream.refreshes).toHaveLength(2);
    expect(upstream.refreshes[1]).not.toBe(upstream.refreshes[0]);
    expect(upstream.calls.map(({ token }) => token).at(-1)).not.toBe(upstream.calls[0]?.token);
  });

  it("asks before changes as each user's approval level says and runs them only after approval", async () => {
    const alice = browser("alice");
    await connect(alice, "account-101");
    upstream.calls.length = 0;

    // By default, creating runs at once; deleting and notifying ask first.
    expect(await (await alice.request("/rpc/create?summary=Café prüfen ✓")).json()).toMatchObject({
      status: "connected",
      data: { key: "WF-2" },
    });
    expect(upstream.calls[0]).toMatchObject({
      method: "POST",
      url: `https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3/issue`,
      body: JSON.stringify({
        fields: {
          project: { key: "WF" },
          issuetype: { name: "Task" },
          summary: "Café prüfen ✓",
        },
      }),
      type: "application/json",
    });
    expect(await (await alice.request("/rpc/delete")).json()).toEqual({
      resultType: "input_required",
      inputRequests: {
        approve: {
          message: `Run the Jira change "deleteIssue"? It deletes or replaces data.\n\nInput:\n${JSON.stringify({ cloudId, issueIdOrKey: "WF-1" }, null, 2)}`,
          requestedSchema: { type: "object", properties: {} },
        },
      },
    });
    expect(await (await alice.request("/rpc/notify")).json()).toMatchObject({
      resultType: "input_required",
    });
    expect(upstream.calls).toHaveLength(1);

    alice.identity.answer = "decline";
    expect(await (await alice.request("/rpc/delete")).json()).toEqual({ status: "declined" });
    expect(upstream.calls).toHaveLength(1);

    alice.identity.answer = "accept";
    expect(await (await alice.request("/rpc/delete")).json()).toEqual({
      status: "connected",
      data: null,
    });
    expect(await (await alice.request("/rpc/notify")).json()).toEqual({
      status: "connected",
      data: null,
    });
    expect(upstream.calls.slice(1).map(({ method, url }) => `${method} ${url}`)).toEqual([
      `DELETE https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3/issue/WF-1`,
      `POST https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3/issue/WF-1/notify`,
    ]);

    // Asking more takes effect at once; then creating asks too.
    alice.identity.answer = "";
    expect(await (await alice.request("/rpc/set-level?level=all_changes")).json()).toEqual({
      status: "updated",
      level: "all_changes",
    });
    expect(await (await alice.request("/rpc/create")).json()).toMatchObject({
      resultType: "input_required",
    });

    // Each user has their own level.
    const bob = browser("bob");
    await connect(bob, "account-102");
    expect(await (await bob.request("/rpc/create")).json()).toMatchObject({ status: "connected" });
  });

  it("uploads attachments as files under their names with Jira's XSRF header and downloads their content", async () => {
    const alice = browser("alice");
    await connect(alice, "account-101");
    const bytes = [0, 255, 128, 10, 13, 0x7f, 0xc3, 0x28];

    expect(
      await (
        await alice.request(
          `/rpc/attach?base64=${encodeURIComponent(btoa(String.fromCharCode(...bytes)))}`,
        )
      ).json(),
    ).toMatchObject({ status: "connected", data: [{ id: "10100" }, { id: "10101" }] });
    expect(upstream.uploads).toEqual([
      {
        name: "Grüße an Jürgen.txt",
        type: "text/plain",
        bytes: [...new TextEncoder().encode("Grüße ✓")],
      },
      // A file without a name goes under the form's default.
      { name: "file", type: "application/octet-stream", bytes },
    ]);

    expect(await (await alice.request("/rpc/download?redirect=false")).json()).toEqual({
      status: "connected",
      data: {
        contentType: "application/octet-stream",
        base64: btoa(String.fromCharCode(0, 255, 128, 10, 0xc3, 0x28)),
      },
    });
    expect(await (await alice.request("/rpc/download")).json()).toEqual({
      status: "connected",
      data: { downloadUrl: "https://api.media.atlassian.com/file/synthetic/binary" },
    });
  });

  it("answers an operation that starts a task with the task and its address", async () => {
    const alice = browser("alice");
    await connect(alice, "account-101");
    alice.identity.answer = "accept";
    expect(await (await alice.request("/rpc/delete-project")).json()).toMatchObject({
      status: "connected",
      data: { id: "10010", status: "ENQUEUED" },
      headers: { Location: `https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3/task/10010` },
    });
  });

  it("lets users choose their approval level on the app's page", async () => {
    const alice = browser("alice");
    await connect(alice, "account-101");
    const page = await (await alice.request("/")).text();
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
    expect(await (await alice.request("/")).text()).toContain('value="none" checked');
  });

  it("asks only users who can run the change", async () => {
    expect(await (await browser("alice").request("/rpc/delete")).json()).toMatchObject({
      status: "connection_required",
    });
    expect(await (await runtime.dispatchFetch(`${origin}/rpc/level`)).json()).toEqual({
      status: "authentication_required",
    });
  });

  it("rejects changed callback identities, replay, cross-origin forms and public token endpoints", async () => {
    const alice = browser("alice");
    expect((await alice.request("/connect", "POST", "null")).status).toBe(403);
    const callback = upstream.authorize(await start(alice), "account-101");
    expect((await browser("alice").request(callback)).status).toBe(403);
    alice.identity.subject = "bob";
    expect((await alice.request(callback)).status).toBe(403);
    alice.identity.subject = "alice";
    expect((await alice.request(callback)).headers.get("location")).toBe(`${origin}/`);
    expect((await alice.request(callback)).headers.get("location")).not.toBe(`${origin}/`);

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

  it("keeps a connection to one Atlassian account, reconnects it and disconnects only the current user", async () => {
    const alice = browser("alice");
    const bob = browser("bob");
    await connect(alice, "account-101");
    await connect(bob, "account-102");

    // Connecting again, such as to add a site, keeps the same Atlassian account.
    await connect(alice, "account-101");
    expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
      status: "connected",
    });
    const switched = await alice.request(upstream.authorize(await start(alice), "account-103"));
    expect(switched.headers.get("location")).toContain("error=");
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      accountId: "account-101",
    });

    const pending = upstream.authorize(await start(alice), "account-101");
    expect((await alice.request("/disconnect", "POST")).status).toBe(303);
    expect((await alice.request(pending)).status).toBe(403);
    expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
      status: "connection_required",
    });
    expect(await (await bob.request("/rpc/status")).json()).toMatchObject({
      status: "connected",
    });
  });

  it("reports Jira's errors, the gateway's, rate limits and revoked tokens", async () => {
    const alice = browser("alice");
    await connect(alice, "account-101");
    upstream.state.answer = error(400, ["Fehler in der JQL-Abfrage: ‚status‘ erwartet."], {
      jql: "ungültig",
    });
    expect(await (await alice.request("/rpc/list")).json()).toEqual({
      status: "jira_error",
      error: {
        status: 400,
        body: {
          errorMessages: ["Fehler in der JQL-Abfrage: ‚status‘ erwartet."],
          errors: { jql: "ungültig" },
        },
      },
    });

    // Bulk operations list their errors.
    upstream.state.answer = {
      status: 400,
      body: { errors: [{ message: "Einige Vorgänge in issueIdsOrKeys sind ungültig" }] },
      headers: {},
    };
    expect(await (await alice.request("/rpc/list")).json()).toEqual({
      status: "jira_error",
      error: {
        status: 400,
        body: { errors: [{ message: "Einige Vorgänge in issueIdsOrKeys sind ungültig" }] },
      },
    });
    upstream.state.answer = { status: 403, body: { code: 403, message: "Forbidden" }, headers: {} };
    expect(await (await alice.request("/rpc/list")).json()).toEqual({
      status: "jira_error",
      error: { status: 403, body: { code: 403, message: "Forbidden" } },
    });
    upstream.state.answer = { status: 429, body: null, headers: { "retry-after": "20" } };
    expect(await (await alice.request("/rpc/list")).json()).toEqual({
      status: "rate_limited",
      retryAfter: "20",
    });

    // Larger responses are not read.
    upstream.state.answer = {
      status: 200,
      body: { issues: [{ id: "x".repeat(9 * 1024 * 1024) }] },
      headers: {},
    };
    expect(await (await alice.request("/rpc/list")).json()).toEqual({
      status: "too_large",
      maximumBytes: 8 * 1024 * 1024,
    });
    upstream.state.answer = { status: 502, body: null, headers: {} };
    expect((await alice.request("/rpc/list")).status).toBe(500);
    // Requests that do not match the operation never reach Jira.
    upstream.calls.length = 0;
    expect((await alice.request("/rpc/invalid")).status).toBe(500);
    expect(upstream.calls).toEqual([]);
    upstream.state.answer = {
      status: 401,
      body: { code: 401, message: "Unauthorized" },
      headers: {},
    };
    expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
      status: "reconnect_required",
    });
  });
});

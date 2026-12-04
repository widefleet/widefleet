import { build } from "esbuild";
import { Miniflare, type MiniflareOptions } from "miniflare";
import { fileURLToPath } from "node:url";
import { publishedApp } from "@platform/contracts";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { oauthProvider } from "../fixtures/oauth-provider.ts";
import { testKeyring } from "../fixtures/keyring.ts";
import { jiraScopes } from "../../../templates/jira/src/oauth.ts";

const appId = "00000000-0000-4000-8000-000000000001";

const root = new URL("../../../", import.meta.url);

const compile = async (file: string) => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(file, root).href)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    external: ["cloudflare:*", "node:*"],
  });

  return z.string().parse(result.outputFiles[0]?.text);
};

// The operator clients a hosted installation configures for the templates. The
// Gmail template needs restricted Google scopes and uses the administrator's own
// OAuth client only.
const clients = {
  github: {
    provider: "github",
    scopes: ["read:user", "user:email", "repo", "workflow", "project", "read:org", "user"],
    hosts: ["https://api.github.com"],
  },
  microsoft: {
    provider: "microsoft",
    scopes: [
      "openid",
      "profile",
      "email",
      "offline_access",
      "User.Read",
      "Files.ReadWrite.All",
      "Mail.ReadWrite",
      "Mail.Send",
      "Calendars.ReadWrite",
      "Contacts.ReadWrite",
      "MailboxSettings.ReadWrite",
      "Chat.ReadWrite",
      "ChatMessage.Send",
      "Team.ReadBasic.All",
      "Channel.ReadBasic.All",
      "ChannelMessage.Read.All",
      "ChannelMessage.Send",
      "Sites.ReadWrite.All",
      "Sites.Manage.All",
    ],
    hosts: ["https://graph.microsoft.com"],
    issuer: "https://login.microsoftonline.com/{tenantid}/v2.0",
  },
  linear: {
    provider: "linear",
    scopes: ["read", "write"],
    hosts: ["https://api.linear.app"],
    revocationUrl: "https://api.linear.app/oauth/revoke",
  },
  notion: {
    provider: "notion",
    scopes: [],
    hosts: ["https://api.notion.com"],
    revocationUrl: "https://api.notion.com/v1/oauth/revoke",
    revocationEndpointAuthMethod: "client_secret_basic",
  },
  // Atlassian shows its consent screen, where the person picks a site, only
  // with `prompt=consent`, and offers apps no revocation endpoint.
  atlassian: {
    provider: "atlassian",
    scopes: [...jiraScopes],
    hosts: ["https://api.atlassian.com"],
    options: { prompt: "consent", disableDefaultScope: true },
  },
};

// Origins the synthetic providers serve, as an app's network policy allows them.
const origins = [
  "https://github.com",
  "https://api.github.com",
  "https://login.microsoftonline.com",
  "https://graph.microsoft.com",
  "https://api.linear.app",
  "https://api.notion.com",
  "https://auth.atlassian.com",
  "https://api.atlassian.com",
];

for (const [template, kind, prefix] of [
  ["github", "github", "GITHUB"],
  ["onedrive", "microsoft", "MICROSOFT"],
  ["outlook", "microsoft", "MICROSOFT"],
  ["excel", "microsoft", "MICROSOFT"],
  ["teams", "microsoft", "MICROSOFT"],
  ["sharepoint", "microsoft", "MICROSOFT"],
  ["linear", "linear", "LINEAR"],
  ["notion", "notion", "NOTION"],
  ["jira", "atlassian", "JIRA"],
] as const)
  describe(`${template} managed OAuth`, () => {
    const origin = `https://${template}.example.test:25453`;
    // Managed clients with an RFC 7009 endpoint revoke grants on disconnect.
    const revokes = "revocationUrl" in clients[kind];
    let runtime: Miniflare;
    let upstream: ReturnType<typeof oauthProvider>;
    let script: string;
    let relayScript: string;
    beforeAll(async () => {
      [script, relayScript] = await Promise.all([
        compile(`templates/${template}/tests/worker.ts`),
        compile("packages/app-runtime/fixtures/oauth.ts"),
      ]);
    });

    const configuration = (custom: "none" | "complete" | "partial" = "none", managed = true) =>
      ({
        telemetry: { enabled: false },
        workers: [
          {
            config: {
              name: "template",
              compatibilityDate: "2026-10-01",
              compatibilityFlags: ["nodejs_compat"],
              manifest: {
                mainModule: "worker.js",
                modules: { "worker.js": { type: "esm", contents: script } },
              },
              env: {
                TEST_OAUTH: { type: "worker", worker: "relay", exportName: "TestOAuth" },
                DB: { type: "d1", id: "accounts" },
                WIDEFLEET_ORIGIN: { type: "json", value: origin },
                [`${prefix}_CLIENT_ID`]: {
                  type: "json",
                  value: custom === "none" ? "" : `test-${kind}-client`,
                },
                [`${prefix}_CLIENT_SECRET`]: {
                  type: "json",
                  value: custom === "complete" ? `test-${kind}-secret` : "",
                },
              },
            },
            dev: { outboundService: { type: "worker", worker: "relay", exportName: "TestEgress" } },
          },
          {
            config: {
              name: "relay",
              compatibilityDate: "2026-10-01",
              compatibilityFlags: ["nodejs_compat"],
              manifest: {
                mainModule: "worker.js",
                modules: { "worker.js": { type: "esm", contents: relayScript } },
              },
              env: {
                TEST_ORIGIN: { type: "json", value: origin },
                TEST_ORIGINS: { type: "json", value: JSON.stringify(origins) },
                WIDEFLEET_PACKAGES: { type: "r2", name: "catalog" },
                WIDEFLEET_CONTROL_TOKEN: {
                  type: "json",
                  value: "synthetic-control-token-for-local-tests",
                },
                WIDEFLEET_SECRETS_KEYS: { type: "json", value: testKeyring() },
                WIDEFLEET_OAUTH: {
                  type: "json",
                  value: managed
                    ? JSON.stringify({
                        origin: "https://oauth.example.test:25453",
                        clients: {
                          [kind]: {
                            ...clients[kind],
                            clientId: `test-${kind}-client`,
                            clientSecret: `test-${kind}-secret`,
                          },
                        },
                      })
                    : "",
                },
              },
            },
            dev: { outboundService: { type: "fetcher", handler: upstream.fetch } },
          },
        ],
      }) satisfies MiniflareOptions;

    beforeEach(async () => {
      upstream = oauthProvider(kind);
      runtime = new Miniflare(configuration());
      await runtime.ready;
      const bucket = await runtime.getR2Bucket("WIDEFLEET_PACKAGES", "relay");
      await bucket.put(
        `hosts/${template}.example.test.json`,
        JSON.stringify(
          publishedApp.parse({
            id: appId,
            appId,
            deploymentId: appId,
            version: appId,
            hostname: `${template}.example.test`,
            origin,
            organizationId: "test-org",
            metadata: {
              main_module: "app.js",
              compatibility_date: "2026-10-01",
              assets: { upload_session: appId },
            },
            manifest: {},
            modules: [{ name: "app.js", type: "esm", sha256: "a".repeat(64), size: 1 }],
            nativeBindings: {},
            network: { revision: 1, policy: { backend: [], browser: [] } },
          }),
        ),
      );
    });
    afterEach(async () => {
      await runtime?.dispose();
    });

    const browser = (subject: string) => {
      const cookies = new Map<string, string>();
      const identity = { subject, issuer: "https://identity.example.test" };

      return {
        identity,
        async request(path: string, method = "GET", body?: string) {
          const url = new URL(path, origin);

          const worker = await runtime.getWorker(
            url.origin === "https://oauth.example.test:25453" ? "relay" : "template",
          );

          const response = await (url.origin === origin
            ? runtime.dispatchFetch(url.href, {
                method,
                body: body ?? null,
                redirect: "manual",
                headers: {
                  origin,
                  cookie: [...cookies.values()].join("; "),
                  "test-subject": identity.subject,
                  "test-issuer": identity.issuer,
                },
              })
            : worker.fetch(url.href, {
                method,
                body: body ?? null,
                redirect: "manual",
                headers: {
                  "test-subject": identity.subject,
                  "test-issuer": identity.issuer,
                },
              }));

          if (url.origin === origin)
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

      return destination.replace(/&#(\d+);/g, (_, code: string) =>
        String.fromCharCode(Number(code)),
      );
    };

    const connect = async (client: ReturnType<typeof browser>, user: string) => {
      const destination = await start(client);
      let response = await client.request(upstream.authorize(destination, user));
      const location = response.headers.get("location");

      if (location?.includes("managed_state=")) response = await client.request(location);
      expect(response.headers.get("location"), await response.text()).toBe(`${origin}/`);
    };

    const expire = async () => {
      const db = await runtime.getD1Database("DB", "template");
      await db
        .prepare("UPDATE account SET accessTokenExpiresAt = ?")
        .bind(Date.now() - 60000)
        .run();
    };

    it.each(["none", "complete"] as const)(
      "starts personal authorization directly and returns to Widefleet (%s credentials)",
      async (custom) => {
        await runtime.setOptions(configuration(custom));
        const alice = browser("alice");
        const completionUrl = "https://widefleet.example.test/connections?completed=example";
        expect(await (await alice.request("/rpc/personal/status")).json()).toEqual({
          setup: "ready",
          connection: "disconnected",
          account: null,
        });

        const prepared = await alice.request(
          "/rpc/personal/prepare",
          "POST",
          JSON.stringify({ completionUrl }),
        );

        const launch = z
          .object({ url: z.url(), expiresAt: z.iso.datetime() })
          .parse(await prepared.json());

        expect(Date.parse(launch.expiresAt)).toBeGreaterThan(Date.now());
        expect((await browser("bob").request(launch.url)).status).toBe(410);
        const opening = await alice.request(launch.url);
        const html = await opening.text();
        expect(opening.status, html).toBe(200);

        const destination = z
          .string()
          .parse(/<a href="([^"]+)">/.exec(html)?.[1])
          .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));

        expect(new URL(destination).searchParams.get("redirect_uri")).toBe(
          custom === "complete"
            ? `${origin}/auth/callback/${kind}`
            : `https://oauth.example.test:25453/oauth/callback/${kind}`,
        );
        expect((await alice.request(launch.url)).status).toBe(410);
        let callback = await alice.request(upstream.authorize(destination, "101"));
        const relay = callback.headers.get("location");

        if (relay?.includes("managed_state=")) callback = await alice.request(relay);
        const returned = z.string().parse(callback.headers.get("location"));
        expect(new URL(returned).pathname).toBe("/connect/complete");
        expect((await browser("bob").request(returned)).status).toBe(410);
        const returnedResponse = await alice.request(returned);
        expect(returnedResponse.status, await returnedResponse.text()).toBe(303);
        expect(returnedResponse.headers.get("location")).toBe(completionUrl);
        expect((await alice.request(returned)).status).toBe(410);
        expect(await (await alice.request("/rpc/personal/status")).json()).toMatchObject({
          setup: "ready",
          connection: "connected",
          account: { id: "101" },
        });
        await runtime.setOptions(configuration("partial"));
        expect(await (await alice.request("/rpc/personal/status")).json()).toMatchObject({
          setup: "required",
          connection: "connected",
          account: { id: "101" },
        });
        await browser("bob").request("/rpc/personal/disconnect", "POST");
        expect(await (await alice.request("/rpc/personal/status")).json()).toMatchObject({
          connection: "connected",
        });
        await alice.request("/rpc/personal/disconnect", "POST");
        expect(await (await alice.request("/rpc/personal/status")).json()).toMatchObject({
          connection: "disconnected",
          account: null,
        });
        // The entrypoint shares the page's disconnection, including revocation.
        expect(upstream.state.revocations).toBe(revokes && custom === "none" ? 1 : 0);
      },
    );

    it("rejects expired launch tickets and returns cancelled authorization to the original context", async () => {
      const alice = browser("alice");
      const completionUrl = "https://widefleet.example.test/connections?completed=example";

      const prepare = async () =>
        z
          .object({ url: z.url() })
          .parse(
            await (
              await alice.request(
                "/rpc/personal/prepare",
                "POST",
                JSON.stringify({ completionUrl }),
              )
            ).json(),
          ).url;

      const expired = await prepare();
      const db = await runtime.getD1Database("DB", "template");
      await db
        .prepare("UPDATE verification SET expiresAt = ? WHERE identifier LIKE 'widefleet:launch:%'")
        .bind(new Date(Date.now() - 1).toISOString())
        .run();
      expect((await alice.request(expired)).status).toBe(410);
      const opened = await alice.request(await prepare());
      const html = await opened.text();

      const destination = new URL(
        z
          .string()
          .parse(/<a href="([^"]+)">/.exec(html)?.[1])
          .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code))),
      );

      const denied = new URL(z.string().parse(destination.searchParams.get("redirect_uri")));
      denied.searchParams.set("state", z.string().parse(destination.searchParams.get("state")));
      denied.searchParams.set("error", "access_denied");
      let response = await alice.request(denied.href);

      for (let redirects = 0; redirects < 4; redirects++) {
        const location = response.headers.get("location");

        if (!location || location.startsWith("https://widefleet.example.test/")) break;
        response = await alice.request(location);
      }

      expect(response.headers.get("location")).toBe(`${completionUrl}&connectionError=failed`);
      expect(await (await alice.request("/rpc/personal/status")).json()).toMatchObject({
        connection: "disconnected",
      });
    });

    it("uses the fixed callback, stores encrypted tokens locally and refreshes through the trusted binding", async () => {
      const alice = browser("alice");
      const destination = new URL(await start(alice));
      expect(destination.searchParams.get("redirect_uri")).toBe(
        `https://oauth.example.test:25453/oauth/callback/${kind}`,
      );
      const relay = await alice.request(upstream.authorize(destination.href, "101"));
      expect(relay.status).toBe(303);
      const returned = z.string().parse(relay.headers.get("location"));
      expect((await browser("alice").request(returned)).status).toBe(403);
      alice.identity.subject = "bob";
      expect((await alice.request(returned)).status).toBe(403);
      alice.identity.subject = "alice";
      expect((await alice.request(returned)).headers.get("location")).toBe(`${origin}/`);
      expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
        status: "connected",
      });
      const db = await runtime.getD1Database("DB", "template");

      const saved = z
        .object({ accessToken: z.string(), refreshToken: z.string() })
        .parse(await db.prepare("SELECT accessToken, refreshToken FROM account").first());

      expect(JSON.stringify(saved)).not.toContain("synthetic-");

      for (let i = 0; i < 2; i++) {
        await expire();
        expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
          status: "connected",
        });
      }

      expect(upstream.state.refreshes).toBe(2);
      expect(await (await browser("bob").request("/rpc/list")).json()).toMatchObject({
        status: "connection_required",
      });
      expect((await alice.request(returned)).headers.get("location")).not.toBe(`${origin}/`);
      await expire();
      upstream.state.unavailable = true;
      expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
        status: "refresh_failed",
      });
      expect(await db.prepare("SELECT COUNT(*) AS count FROM account").first("count")).toBe(1);
      upstream.state.unavailable = false;
      expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
        status: "connected",
      });
      await alice.request("/disconnect", "POST");
      expect(await db.prepare("SELECT COUNT(*) AS count FROM account").first("count")).toBe(0);
      // Disconnecting revokes the grant where the provider supports RFC 7009.
      expect(upstream.state.revocations).toBe(revokes ? 1 : 0);
    });
    it("keeps custom credentials preferred and switches registrations after disconnecting", async () => {
      await runtime.setOptions(configuration("complete"));
      const alice = browser("alice");
      expect(new URL(await start(alice)).searchParams.get("redirect_uri")).toBe(
        `${origin}/auth/callback/${kind}`,
      );
      await connect(alice, "101");
      await alice.request("/disconnect", "POST");
      await runtime.setOptions(configuration());
      expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
        status: "connection_required",
      });
      await connect(alice, "101");
      expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
        status: "connected",
      });
      await alice.request("/disconnect", "POST");
      await runtime.setOptions(configuration("complete"));
      await connect(alice, "101");
      expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
        status: "connected",
      });
      await runtime.setOptions(configuration("partial"));
      expect(await (await alice.request("/rpc/status")).json()).toMatchObject({
        status: "setup_required",
        missing: [`${prefix}_CLIENT_SECRET`],
      });
    });
    it("rejects missing or forged caller proofs and callbacks to deleted apps", async () => {
      const relay = await runtime.getWorker("relay");

      for (const proof of ["", "forged.proof"])
        expect(
          (
            await relay.fetch("https://oauth.example.test:25453/binding", {
              method: "POST",
              headers: { "test-proof": proof },
              body: JSON.stringify({ action: "configuration", client: kind }),
            })
          ).status,
        ).toBe(403);
      const alice = browser("alice");
      const callback = upstream.authorize(await start(alice), "101");
      const bucket = await runtime.getR2Bucket("WIDEFLEET_PACKAGES", "relay");
      await bucket.put(
        `hosts/${template}.example.test.json`,
        JSON.stringify({ deleted: true, appId }),
      );
      expect((await alice.request(callback)).status).toBe(400);
      expect(upstream.state.exchanges).toBe(0);
    });

    if (kind === "github")
      it("supports GitHub OAuth registrations without expiring tokens", async () => {
        await runtime.setOptions(configuration("complete"));
        const alice = browser("alice");
        await connect(alice, "101");
        await expire();
        await alice.request("/disconnect", "POST");
        await runtime.setOptions(configuration());
        upstream.state.expiring = false;
        await connect(alice, "101");
        expect(await (await alice.request("/rpc/list")).json()).toMatchObject({
          status: "connected",
        });
        expect(upstream.state.refreshes).toBe(0);
      });
  });

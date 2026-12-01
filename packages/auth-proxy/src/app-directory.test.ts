import { afterEach, describe, expect, it, vi } from "vitest";
import { signAppDirectory, verifyAppDirectory } from "./app-directory.ts";
import { signMcpManagement } from "./mcp-management.ts";
import { authControlPath } from "./publication.ts";
import { createAuthHandler } from "./worker.ts";

const key = "local-app-directory-key-never-deploy";

const app = { organizationId: "widefleet", appId: "0b0ad1a7-5b4f-4f0e-9a43-7d3ac1b6ad1e" };

describe("app directory statements", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("name the app and its organization for one minute", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    const statement = await signAppDirectory(key, app);

    expect(await verifyAppDirectory(key, statement)).toEqual({
      ...app,
      purpose: "widefleet-app-directory/v1",
      expiresAt: 1_800_000_060_000,
    });

    vi.setSystemTime(1_800_000_060_000);
    expect(await verifyAppDirectory(key, statement)).toBeNull();
  });

  it("rejects other statements and other keys", async () => {
    const management = await signMcpManagement(
      key,
      { organizationId: "widefleet", issuer: "https://login.example.test", subject: "person" },
      Date.now() + 60_000,
    );

    expect(await verifyAppDirectory(key, management)).toBeNull();
    expect(
      await verifyAppDirectory(
        "another-local-key-that-is-long-enough",
        await signAppDirectory(key, app),
      ),
    ).toBeNull();
  });

  it("are verified only through the authorized control channel", async () => {
    const environment = {
      WIDEFLEET_CONTROL_TOKEN: key,
      get AUTH_CONFIG(): never {
        throw new Error("Verification must not read KV");
      },
      get USER_PICTURES(): never {
        throw new Error("Verification must not read KV");
      },
    };

    const handler = createAuthHandler(environment, async () => new Response("App"));

    const verify = (statement: string, authorization = `Bearer ${key}`) =>
      handler.fetch(
        new Request(`https://auth.apps.example.test${authControlPath}/apps/directory`, {
          method: "POST",
          headers: { authorization },
          body: JSON.stringify({ statement }),
        }),
      );

    const verified = await verify(await signAppDirectory(key, app));

    expect(verified.status).toBe(200);
    expect(verified.headers.get("cache-control")).toBe("no-store");
    expect(await verified.json()).toMatchObject({ directory: app });
    expect(await (await verify("not-a-statement")).json()).toEqual({ directory: null });
    expect((await verify(await signAppDirectory(key, app), "Bearer wrong")).status).toBe(403);
  });
});

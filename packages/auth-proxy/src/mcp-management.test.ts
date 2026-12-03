import { afterEach, describe, expect, it, vi } from "vitest";
import { signMcpCliLogin } from "./mcp-cli-login.ts";
import { mcpManagementAnswer, signMcpManagement, verifyMcpManagement } from "./mcp-management.ts";
import { authControlPath } from "./publication.ts";
import { createAuthHandler } from "./worker.ts";

const key = "local-mcp-management-key-never-deploy";

const caller = {
  organizationId: "widefleet",
  issuer: "https://login.example.test/tenant/v2.0",
  subject: "synthetic-subject",
};

describe("MCP management statements", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("lasts one minute, never past the MCP authorization", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    const statement = await signMcpManagement(key, caller, 1_800_000_300_000);

    expect(await verifyMcpManagement(key, statement)).toEqual({
      ...caller,
      purpose: "widefleet-mcp-management/v1",
      expiresAt: 1_800_000_060_000,
      answered: null,
    });

    const short = await signMcpManagement(key, caller, 1_800_000_010_000);
    vi.setSystemTime(1_800_000_010_000);
    expect(await verifyMcpManagement(key, short)).toBeNull();
    expect(await verifyMcpManagement(key, statement)).not.toBeNull();
  });

  it("carries the call the person answered", async () => {
    const answered = await mcpManagementAnswer("removeApp", '{"input":{}}');
    const statement = await signMcpManagement(key, caller, Date.now() + 300_000, answered);

    expect(await verifyMcpManagement(key, statement)).toMatchObject({ answered });
    expect(await mcpManagementAnswer("removeApp", '{"input":{"x":1}}')).not.toBe(answered);
    expect(await mcpManagementAnswer("rollback", '{"input":{}}')).not.toBe(answered);
  });

  it("rejects CLI login codes and other keys", async () => {
    const statement = await signMcpManagement(key, caller, Date.now() + 300_000);

    expect(
      await verifyMcpManagement(
        key,
        await signMcpCliLogin(key, { ...caller, email: "person@example.test", name: "Person" }),
      ),
    ).toBeNull();
    expect(
      await verifyMcpManagement("another-local-key-that-is-long-enough", statement),
    ).toBeNull();
  });

  it("verifies statements only through the authorized control channel", async () => {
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
        new Request(`https://auth.apps.example.test${authControlPath}/mcp/management`, {
          method: "POST",
          headers: { authorization },
          body: JSON.stringify({ statement }),
        }),
      );

    const statement = await signMcpManagement(key, caller, Date.now() + 300_000);
    const verified = await verify(statement);

    expect(verified.status).toBe(200);
    expect(verified.headers.get("cache-control")).toBe("no-store");
    expect(await verified.json()).toMatchObject({ management: caller });
    expect(await (await verify("not-a-statement")).json()).toEqual({ management: null });
    expect((await verify(statement, "Bearer wrong")).status).toBe(403);
  });
});

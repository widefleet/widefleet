import { serviceDocumentation } from "@platform/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createApi } from "../src/lib/server/api.ts";
import { member } from "../src/lib/server/auth-schema.ts";
import { createRuntime } from "../src/lib/server/runtime-services.ts";
import { createStorage } from "../src/lib/server/storage.ts";
import { createTestEnvironment } from "./environment.ts";
import { memoryStorage } from "./memory-storage.fixture.ts";

const origin = "https://platform.example.test";

describe("Widefleet management through MCP", () => {
  let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
  let api: ReturnType<typeof createApi>;
  let issuer: string;
  const ownerObject = crypto.randomUUID();
  const memberObject = crypto.randomUUID();
  let memberId: string;

  beforeAll(async () => {
    // Operator trust makes the fixture's Entra company SSO the organization's identity provider.
    environment = await createTestEnvironment(origin, "entra", { trustProvider: true });
    const tenantId = environment.environment.ENTRA_TENANT_ID;
    issuer = `${new URL(environment.environment.ENTRA_AUTHORITY).origin}/${tenantId}/v2.0`;

    const runtime = await createRuntime({
      configuration: environment.configuration,
      database: environment.database,
      settings: environment.settings,
      storage: createStorage(environment.configuration, memoryStorage()),
      reporting: environment.reporting,
      encryption: environment.encryption,
    })();

    api = createApi(runtime);

    await environment.linkMicrosoftUser(environment.ownerId, ownerObject);
    await environment.database.db
      .update(member)
      .set({ role: "owner" })
      .where(eq(member.userId, environment.ownerId));

    const person = environment.users.createUser({ email: "member@example.test" });
    await environment.users.saveUser(person);
    await environment.linkMicrosoftUser(person.id, memberObject);

    const [record] = await environment.database.db
      .select({ id: member.id })
      .from(member)
      .where(eq(member.userId, person.id));

    memberId = z.string().parse(record?.id);
  });

  afterAll(async () => {
    await environment?.close();
  });

  const statement = (subject: string, organizationId = "widefleet") =>
    environment.authControl.signManagement({ organizationId, issuer, subject });

  const management = async (
    bearer: string,
    method?: string,
    input?: z.infer<ReturnType<typeof z.json>>,
  ) =>
    api(
      new Request(`${origin}/api/v1/mcp${method ? `/${method}` : ""}`, {
        method: method ? "POST" : "GET",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        ...(method && { body: JSON.stringify(input === undefined ? {} : { input }) }),
      }),
    );

  it("documents the management methods as a service", async () => {
    const response = await management(await statement(memberObject));
    expect(response.status, await response.clone().text()).toBe(200);
    const documentation = serviceDocumentation.parse(await response.json());
    const [entrypoint] = documentation.entrypoints;

    expect(entrypoint?.name).toBe("default");
    expect(entrypoint?.methods.map((method) => method.name)).toEqual(
      expect.arrayContaining(["apps", "history", "events", "logs", "setAccess", "rollback"]),
    );

    const install = entrypoint?.methods.find((method) => method.name === "installTemplate");
    expect(install?.signatures[0]?.parameters[0]?.type).toContain("templateId");
    expect(install?.signatures[0]?.parameters[0]?.type).not.toContain("secrets");

    // A list of a union is one list of either variant.
    const workflows = entrypoint?.methods.find((method) => method.name === "workflows");
    expect(workflows?.signatures[0]?.returns.type).toMatch(/^\(\{.*\}\)\[\]$/su);
  });

  it("calls routes as the person behind the MCP authorization", async () => {
    const apps = await management(await statement(memberObject), "apps");
    expect(apps.status, await apps.clone().text()).toBe(200);
    expect(await apps.json()).toEqual([]);

    const members = await management(await statement(ownerObject), "members", {});
    expect(members.status, await members.clone().text()).toBe(200);
    expect(JSON.stringify(await members.json())).toContain("member@example.test");
  });

  it("applies the person's role, including organization changes made through Better Auth", async () => {
    const denied = await management(await statement(memberObject), "setRole", {
      memberId,
      role: "admin",
    });

    expect(denied.status, await denied.clone().text()).toBe(403);

    const changed = await management(await statement(ownerObject), "setRole", {
      memberId,
      role: "admin",
    });

    expect(changed.status, await changed.clone().text()).toBe(200);

    const [record] = await environment.database.db
      .select({ role: member.role })
      .from(member)
      .where(eq(member.id, memberId));

    expect(record?.role).toBe("admin");
  });

  it("rejects statements it cannot verify or map to a member", async () => {
    const valid = await statement(memberObject);
    const signature = valid.lastIndexOf(".") + 1;
    // The signature's first character carries six signature bits; its last may carry padding.
    const forged = `${valid.slice(0, signature)}${valid[signature] === "A" ? "B" : "A"}${valid.slice(signature + 1)}`;

    expect((await management(forged, "apps")).status).toBe(401);
    expect((await management("not-a-statement", "apps")).status).toBe(401);
    expect((await management(await statement(crypto.randomUUID()), "apps")).status).toBe(403);

    // An organization the person does not belong to.
    expect((await management(await statement(memberObject, "another"), "apps")).status).toBe(403);
  });

  it("refuses secret values and unknown methods", async () => {
    const secrets = await management(await statement(ownerObject), "installTemplate", {
      templateId: "linear",
      secrets: { LINEAR_TOKEN: "value" },
    });

    expect(secrets.status).toBe(400);
    expect(await secrets.json()).toMatchObject({ message: "secrets cannot be sent through MCP" });
    expect((await management(await statement(ownerObject), "removeApp", {})).status).toBe(404);
  });

  it("explains invalid input", async () => {
    const response = await management(await statement(memberObject), "history", {});

    expect(response.status).toBe(400);
    expect(z.object({ message: z.string() }).parse(await response.json()).message).toContain(
      "appId",
    );
  });
});

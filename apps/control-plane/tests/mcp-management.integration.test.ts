import { mcpManagementAnswer } from "@platform/auth-proxy/mcp-management";
import * as contract from "@platform/contracts";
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
  let runtime: Awaited<ReturnType<ReturnType<typeof createRuntime>>>;
  let issuer: string;
  const ownerObject = crypto.randomUUID();
  const memberObject = crypto.randomUUID();
  let memberId: string;

  beforeAll(async () => {
    // Operator trust makes the fixture's Entra company SSO the organization's identity provider.
    environment = await createTestEnvironment(origin, "entra", { trustProvider: true });
    const tenantId = environment.environment.ENTRA_TENANT_ID;
    issuer = `${new URL(environment.environment.ENTRA_AUTHORITY).origin}/${tenantId}/v2.0`;

    runtime = await createRuntime({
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

  const statement = (
    subject: string,
    organizationId = "widefleet",
    answered: string | null = null,
  ) =>
    environment.authControl.signManagement(
      { organizationId, issuer, subject },
      Date.now() + 300_000,
      answered,
    );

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

  // A retry with the person's answer, as the MCP server sends it after checking the answer.
  const answered = async (
    subject: string,
    method: string,
    input: z.infer<ReturnType<typeof z.json>>,
    action: "accept" | "decline",
    signed = method,
  ) => {
    const body = JSON.stringify({
      input,
      answers: { confirm: action === "accept" ? { action, content: {} } : { action } },
    });

    return api(
      new Request(`${origin}/api/v1/mcp/${method}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${await statement(subject, "widefleet", await mcpManagementAnswer(signed, body))}`,
          "content-type": "application/json",
        },
        body,
      }),
    );
  };

  const question = z.object({
    resultType: z.literal("input_required"),
    inputRequests: z.object({ confirm: z.object({ message: z.string() }) }),
  });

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

    const names = entrypoint?.methods.map((method) => method.name) ?? [];
    expect(names).toEqual(
      expect.arrayContaining(["removeApp", "removeMember", "settings", "build"]),
    );

    // Deploying own code and full settings stay with the CLI.
    expect(names).toContain("changeNetwork");

    for (const name of ["createApp", "agents", "disableAgent", "updateSettings", "startUpload"])
      expect(names).not.toContain(name);

    const remove = entrypoint?.methods.find((method) => method.name === "removeApp");
    expect(remove?.remarks).toContain("confirm");
    expect(entrypoint?.methods.find((method) => method.name === "apps")?.remarks).toBe("");

    const workflows = entrypoint?.methods.find((method) => method.name === "workflows");
    const definitions = workflows?.signatures[0]?.returns.type;

    expect(definitions).toMatch(/^\{.*type: "workflow";.*\}\[\]$/su);
    expect(definitions).not.toContain("plain_text");
    // Workflow nodes remain a typed union in the generated MCP signature.
    expect(definitions).toMatch(/graph\?: \(\{.*\} \| \{.*\}\)\[\];/su);
  });

  it("calls routes as the person behind the MCP authorization", async () => {
    const apps = await management(await statement(memberObject), "apps");
    expect(apps.status, await apps.clone().text()).toBe(200);
    expect(await apps.json()).toEqual([]);

    const members = await management(await statement(ownerObject), "members", {});
    expect(members.status, await members.clone().text()).toBe(200);
    expect(JSON.stringify(await members.json())).toContain("member@example.test");

    // Reads without input, as the CLI runs them.
    for (const method of [
      "whoami",
      "account",
      "settings",
      "myConnections",
      "myAssistants",
      "runtime",
      "reporting",
      "catalog",
    ]) {
      const response = await management(await statement(ownerObject), method);
      expect(response.status, `${method}: ${await response.clone().text()}`).toBe(200);
    }

    // Nothing is connected, so a disconnect reports that instead of succeeding.
    const disconnected = await answered(
      ownerObject,
      "disconnectMyAssistant",
      { id: "-b3dEf6hIj9lMn0p" },
      "accept",
    );

    expect(disconnected.status, await disconnected.clone().text()).toBe(404);
  });

  it("calls directory searches without an argument, as apps do", async () => {
    for (const method of ["searchPeople", "searchGroups"]) {
      const response = await management(await statement(ownerObject), method);

      // The organization signs in with Entra but has not connected the directory, so the
      // search reaches the directory instead of failing on the omitted argument.
      expect(response.status, `${method}: ${await response.clone().text()}`).toBe(503);
    }
  });

  it("applies the person's role, including organization changes made through Better Auth", async () => {
    const change = { memberId, role: "admin" };
    const denied = await answered(memberObject, "setRole", change, "accept");

    expect(denied.status, await denied.clone().text()).toBe(403);

    const changed = await answered(ownerObject, "setRole", change, "accept");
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
    expect((await management(await statement(ownerObject), "createApp", {})).status).toBe(404);
  });

  it("asks the person before changes that need confirmation and runs them only once they accept", async () => {
    const change = { memberId, role: "member" };
    const asked = await management(await statement(ownerObject), "setRole", change);

    expect(asked.status, await asked.clone().text()).toBe(200);
    const { inputRequests } = question.parse(await asked.json());
    expect(inputRequests.confirm.message).toContain("Change this member's organization role.");
    expect(inputRequests.confirm.message).toContain(`memberId: "${memberId}"`);

    const role = async () =>
      (
        await environment.database.db
          .select({ role: member.role })
          .from(member)
          .where(eq(member.id, memberId))
      )[0]?.role;

    expect(await role()).toBe("admin");

    // Answers the MCP server did not tie to this call ask again.
    question.parse(
      await (await answered(ownerObject, "setRole", change, "accept", "removeMember")).json(),
    );

    const declined = await answered(ownerObject, "setRole", change, "decline");
    expect(declined.status).toBe(409);
    expect(await role()).toBe("admin");

    const accepted = await answered(ownerObject, "setRole", change, "accept");
    expect(accepted.status, await accepted.clone().text()).toBe(200);
    expect(await role()).toBe("member");
  });

  it("changes network access only in calls the person confirmed", async () => {
    const credential = await runtime.mcpManagement.credential(await statement(ownerObject));

    if (credential === "invalid" || credential === "unknown") throw new Error(credential);

    const acting = (confirmed: boolean) =>
      credential.headers(confirmed).then((headers) => new Request(origin, { headers }));

    // Only a confirmed call carries the network scope an explicit CLI login asks for.
    expect(
      (await runtime.identity.authenticate(await acting(false), "network:manage")).isOk(),
    ).toBe(false);
    expect((await runtime.identity.authenticate(await acting(true), "network:manage")).isOk()).toBe(
      true,
    );

    const owner = (
      await runtime.identity.authenticate(await acting(false), "platform:write")
    ).unwrap();

    const app = (
      await runtime.apps.create(
        owner,
        contract.createAppInput.parse({ slug: "network-fixture", displayName: "Network fixture" }),
      )
    ).unwrap();

    const change = {
      appId: app.id,
      target: "backend",
      action: "allow",
      origins: ["https://api.example.test"],
    };

    const asked = await management(await statement(ownerObject), "changeNetwork", change);
    const { message } = question.parse(await asked.json()).inputRequests.confirm;
    expect(message).toContain("Let this app reach these origins.");
    expect(message).toContain("App: Network fixture");
    expect(message).toContain('origins: ["https://api.example.test"]');

    const allowed = await answered(ownerObject, "changeNetwork", change, "accept");
    expect(allowed.status, await allowed.clone().text()).toBe(200);

    expect(await allowed.json()).toMatchObject({
      state: "saved",
      policy: { backend: ["https://api.example.test"] },
    });
  });

  it("explains invalid input", async () => {
    const response = await management(await statement(memberObject), "history", {});
    expect((await management(await statement(ownerObject), "removeApp", {})).status).toBe(400);

    // A question shows the whole change, so one too long to show is refused.
    const groups = Array.from({ length: 100 }, (_, index) => `${index}`.padEnd(200, "g"));

    const long = await management(await statement(ownerObject), "setAccess", {
      appId: crypto.randomUUID(),
      groups,
      revision: 0,
    });

    expect(long.status, await long.clone().text()).toBe(400);
    expect(z.object({ message: z.string() }).parse(await long.json()).message).toContain(
      "too long",
    );

    expect(response.status).toBe(400);
    expect(z.object({ message: z.string() }).parse(await response.json()).message).toContain(
      "appId",
    );

    // An invalid network change says what is wrong, not that the network scope is missing.
    const origin = await management(await statement(ownerObject), "changeNetwork", {
      appId: crypto.randomUUID(),
      target: "backend",
      action: "allow",
      origins: ["https://api.example.test\u200b"],
    });

    expect(origin.status, await origin.clone().text()).toBe(400);
    expect(z.object({ message: z.string() }).parse(await origin.json()).message).toContain(
      "origins.0",
    );

    // A host is valid input: clients that rewrite URLs in tool arguments leave hosts intact.
    const host = await management(await statement(ownerObject), "changeNetwork", {
      appId: crypto.randomUUID(),
      target: "backend",
      action: "allow",
      origins: ["api.example.test"],
    });

    expect(host.status, await host.clone().text()).toBe(200);
    expect(await host.json()).toMatchObject({ resultType: "input_required" });
  });
});

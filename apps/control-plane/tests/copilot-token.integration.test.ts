import { SignJWT, exportJWK, generateKeyPair, type CryptoKey } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { copilotTokenStore } from "../src/lib/server/copilot-token.ts";
import { createIdentityService } from "../src/lib/server/identity.ts";
import { createTestEnvironment } from "./environment.ts";

const origin = "https://platform.example.test";

describe("Copilot connector tokens", () => {
  let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
  let identity: ReturnType<typeof createIdentityService>;
  let signingKey: CryptoKey;
  let tenantId: string;
  let authority: string;
  let clientId: string;
  const objectId = crypto.randomUUID();
  let userId: string;
  let keysAvailable = false;

  beforeAll(async () => {
    // Operator trust makes the fixture's Entra company SSO the organization's identity provider.
    environment = await createTestEnvironment(origin, "entra", { trustProvider: true });
    tenantId = environment.environment.ENTRA_TENANT_ID;
    authority = environment.environment.ENTRA_AUTHORITY;
    clientId = environment.environment.ENTRA_CLIENT_ID;

    const keys = await generateKeyPair("RS256", { extractable: true });
    signingKey = keys.privateKey;
    const publicKey = { ...(await exportJWK(keys.publicKey)), kid: "copilot", alg: "RS256" };
    const keySet = `${authority}/${tenantId}/discovery/v2.0/keys`;
    const original = globalThis.fetch;

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      String(input instanceof Request ? input.url : input) === keySet
        ? Promise.resolve(
            keysAvailable
              ? Response.json({ keys: [publicKey] })
              : new Response("Service Unavailable", { status: 503 }),
          )
        : original(input, init),
    );

    identity = createIdentityService(
      environment.auth,
      environment.database.db,
      environment.configuration,
      undefined,
      undefined,
      environment.encryption,
      environment.settings,
    );

    const user = environment.users.createUser({ email: "copilot@example.test" });
    await environment.users.saveUser(user);
    await environment.linkMicrosoftUser(user.id, objectId);
    userId = user.id;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await environment?.close();
  });

  interface Claims {
    ver?: string;
    tid?: string;
    oid?: string;
    scp?: string | undefined;
    azp?: string;
    roles?: string[];
  }

  const token = (claims: Claims = {}, audience = clientId) =>
    new SignJWT({
      ver: "2.0",
      tid: tenantId,
      oid: objectId,
      scp: "access_as_user",
      azp: copilotTokenStore,
      ...claims,
    })
      .setProtectedHeader({ alg: "RS256", kid: "copilot" })
      .setIssuer(`${authority}/${tenantId}/v2.0`)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(signingKey);

  const request = (bearer: string, organization: string | null = "widefleet") => {
    const headers = new Headers({ authorization: `Bearer ${bearer}` });

    if (organization) headers.set("x-widefleet-organization", organization);

    return new Request(`${origin}/api/v1/apps`, { headers });
  };

  // Runs first: jose fetches the key set on first use.
  it("reports an unavailable key set as an outage, not an invalid token", async () => {
    const result = await identity.authenticate(request(await token()), "platform:read");

    expect(result.isErr() && result.error).toMatchObject({ _tag: "DatabaseUnavailable" });
    keysAvailable = true;
  });

  it("signs in the company account linked to the token's object ID", async () => {
    const result = await identity.authenticate(request(await token()), "platform:write");

    expect(result.isOk(), JSON.stringify(result)).toBe(true);
    expect(result.unwrap()).toMatchObject({
      id: userId,
      application: { organizationId: "widefleet" },
    });

    const signIn = await identity.authenticateUser(request(await token()), "platform:read");

    expect(signIn.unwrap()).toEqual({
      userId,
      identityOrganizationId: "widefleet",
      recovery: false,
    });
  });

  it.each([
    ["another client of the registration", { azp: crypto.randomUUID() }],
    ["an app-only token", { scp: undefined, roles: ["Data.Read"] }],
    ["another tenant", { tid: crypto.randomUUID() }],
    ["an unlinked object ID", { oid: crypto.randomUUID() }],
    ["a version 1 token", { ver: "1.0" }],
  ])("rejects %s", async (_, claims) => {
    const result = await identity.authenticate(request(await token(claims)), "platform:read");

    expect(result.isErr() && result.error).toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("rejects tokens for another registration", async () => {
    const result = await identity.authenticate(
      request(await token({}, crypto.randomUUID())),
      "platform:read",
    );

    expect(result.isErr() && result.error).toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("rejects tokens signed by another key", async () => {
    const other = await generateKeyPair("RS256");

    const forged = await new SignJWT({
      ver: "2.0",
      tid: tenantId,
      oid: objectId,
      scp: "access_as_user",
      azp: copilotTokenStore,
    })
      .setProtectedHeader({ alg: "RS256", kid: "copilot" })
      .setIssuer(`${authority}/${tenantId}/v2.0`)
      .setAudience(clientId)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(other.privateKey);

    const result = await identity.authenticate(request(forged), "platform:read");

    expect(result.isErr() && result.error).toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("rejects organizations the installation does not admit", async () => {
    keysAvailable = true;

    const closed = createIdentityService(
      environment.auth,
      environment.database.db,
      environment.configuration,
      { filterOrganizations: async () => [] },
      undefined,
      environment.encryption,
      environment.settings,
    );

    const result = await closed.authenticateUser(request(await token()), "platform:read");

    expect(result.isErr() && result.error).toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("requires the organization header", async () => {
    const result = await identity.authenticate(request(await token(), null), "platform:read");

    expect(result.isErr() && result.error).toMatchObject({ code: "ORGANIZATION_REQUIRED" });
  });

  it("never manages network access", async () => {
    const result = await identity.authenticate(request(await token()), "network:manage");

    expect(result.isErr() && result.error).toMatchObject({ code: "FORBIDDEN" });
  });
});

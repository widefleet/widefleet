import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnvironment, organizationCredential } from "./environment.ts";
import { passkey } from "../src/lib/server/auth-schema.ts";
import { createRecoverySession } from "../src/lib/server/recovery.ts";

describe("Managing personal passkeys", () => {
  let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
  beforeAll(async () => {
    environment = await createTestEnvironment();
  });
  afterAll(async () => {
    await environment.close();
  });

  const registration = (headers: Headers) =>
    environment.auth.handler(
      new Request(
        environment.configuration.PLATFORM_URL + "/api/auth/passkey/generate-register-options",
        { headers },
      ),
    );

  it("requires a personal sign-in and pins user verification to the portal", async () => {
    expect((await registration(new Headers())).status).toBe(401);
    const { headers } = await environment.users.login({ userId: environment.ownerId });
    const options = await registration(headers);
    expect(await options.json()).toMatchObject({
      rp: { id: "localhost" },
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
  });

  it("allows only the owner to remove a passkey, even the last one", async () => {
    const { users, ownerId, auth, database } = environment;
    const other = users.createUser({ name: "Other", email: "other@example.test" });
    await users.saveUser(other);
    await database.db.insert(passkey).values({
      id: "only-key",
      userId: ownerId,
      credentialID: "credential",
      publicKey: "test",
      counter: 0,
      deviceType: "singleDevice",
      backedUp: false,
    });

    const owner = await users.login({ userId: ownerId });
    const stranger = await users.login({ userId: other.id });

    const remove = (headers: Headers) =>
      auth.api.deletePasskey({ headers, body: { id: "only-key" } });

    await expect(remove(stranger.headers)).rejects.toMatchObject({ status: "UNAUTHORIZED" });
    expect(await auth.api.listPasskeys({ headers: owner.headers })).toHaveLength(1);
    await expect(remove(owner.headers)).resolves.toEqual({ status: true });
    expect(await auth.api.listPasskeys({ headers: owner.headers })).toHaveLength(0);
  });

  it("blocks passkey management during company sign-in and recovery with SSO configured", async () => {
    const { headers } = await organizationCredential(environment, {
      id: environment.ownerId,
      application: { organizationId: "widefleet" },
    });

    const recovery = await createRecoverySession(
      environment.auth,
      environment.database.db,
      environment.owner.email,
    );

    for (const credential of [headers, recovery]) {
      expect((await registration(credential)).status).toBe(403);
      await expect(environment.auth.api.listPasskeys({ headers: credential })).rejects.toThrow(
        "Use a personal sign-in",
      );
    }
  });
});

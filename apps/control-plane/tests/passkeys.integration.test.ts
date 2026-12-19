import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnvironment, organizationCredential } from "./environment.ts";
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
  it("keeps recovery and company credentials out of personal sign-in", async () => {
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

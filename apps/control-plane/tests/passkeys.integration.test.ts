import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnvironment, organizationCredential } from "./environment.ts";
import { createAuthentication } from "../src/lib/server/auth.ts";
import { eq } from "drizzle-orm";
import { account, passkey, user } from "../src/lib/server/auth-schema.ts";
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

  const addKeys = (ids: string[], rpId = "localhost") =>
    environment.database.db.insert(passkey).values(
      ids.map((id) => ({
        id,
        userId: environment.ownerId,
        rpId,
        credentialID: id,
        publicKey: "test",
        counter: 0,
        deviceType: "singleDevice",
        backedUp: false,
      })),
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

  it("only counts passkeys registered for the current portal after a hostname change", async () => {
    const { ownerId, users, auth } = environment;
    const { headers } = await users.login({ userId: ownerId });
    await addKeys(["old"], "old.example.test");
    await addKeys(["current"]);
    const remove = (id: string) => auth.api.deletePasskey({ headers, body: { id } });

    await expect(remove("current")).rejects.toMatchObject({ body: { code: "LAST_PASSKEY" } });
    await expect(remove("old")).resolves.toEqual({ status: true });
    await environment.database.db.delete(passkey).where(eq(passkey.id, "current"));
  });

  it("keeps one personal sign-in method even when two passkeys are removed together", async () => {
    const { ownerId, users, database, auth } = environment;
    const { headers } = await users.login({ userId: ownerId });
    const ids = ["first", "second"];
    await addKeys(ids);
    const remove = (id: string) => auth.api.deletePasskey({ headers, body: { id } });
    await expect(remove("not-mine")).rejects.toMatchObject({ body: { code: "PASSKEY_NOT_FOUND" } });
    const results = await Promise.allSettled(ids.map(remove));
    expect(results).toContainEqual({ status: "fulfilled", value: { status: true } });
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { body: { code: "LAST_PASSKEY" } },
    });
    const keys = await auth.api.listPasskeys({ headers });
    expect(keys).toHaveLength(1);
    const id = keys[0]?.id;

    if (!id) throw new Error("Missing remaining passkey");

    await database.db.insert(account).values({
      id: "linked",
      userId: ownerId,
      providerId: "widefleet-google",
      accountId: "test",
    });
    await expect(remove(id)).rejects.toMatchObject({ body: { code: "LAST_PASSKEY" } });

    const linked = createAuthentication(
      {
        ...environment.configuration,
        GOOGLE_CLIENT_ID: "test",
        GOOGLE_CLIENT_SECRET: "test",
      },
      database.db,
    );

    await expect(linked.api.deletePasskey({ headers, body: { id } })).resolves.toEqual({
      status: true,
    });
    expect(await auth.api.listPasskeys({ headers })).toHaveLength(0);
  });

  it("accepts verified email delivery as a replacement, but not a setup address alone", async () => {
    const { ownerId, users, database, configuration } = environment;

    const auth = createAuthentication(configuration, database.db, {
      sendEmail: async () => {
        throw new Error("Removing a passkey must not send email");
      },
    });

    const id = "email-test";
    await addKeys([id]);

    const remove = async () => {
      const { headers } = await users.login({ userId: ownerId });

      return auth.api.deletePasskey({ headers, body: { id } });
    };

    await expect(remove()).rejects.toMatchObject({ body: { code: "LAST_PASSKEY" } });
    await database.db.update(user).set({ emailVerified: true }).where(eq(user.id, ownerId));
    await expect(remove()).resolves.toEqual({ status: true });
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

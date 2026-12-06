import { expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestEnvironment } from "./environment.ts";
import { oauthClient, oauthRefreshToken, user } from "../src/lib/server/auth-schema.ts";
import { hasConnectedAssistant } from "../src/lib/server/assistant-connection.ts";

it("counts an assistant's sign-in, but not an app sign-in or a revoked one", async () => {
  const environment = await createTestEnvironment();

  try {
    const { db } = environment.database;
    const userId = crypto.randomUUID();
    await db
      .insert(user)
      .values({ id: userId, name: "Builder", email: "builder@example.test", emailVerified: true });
    await db.insert(oauthClient).values(
      ["apps-example", "assistant-fixture"].map((clientId) => ({
        id: crypto.randomUUID(),
        clientId,
        redirectUris: [],
      })),
    );

    const signIn = (clientId: string) =>
      db.insert(oauthRefreshToken).values({
        id: crypto.randomUUID(),
        token: crypto.randomUUID(),
        clientId,
        userId,
        scopes: ["openid"],
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
      });

    await signIn("apps-example");
    expect(await hasConnectedAssistant(db, userId)).toBe(false);

    await signIn("assistant-fixture");
    expect(await hasConnectedAssistant(db, userId)).toBe(true);

    await db
      .update(oauthRefreshToken)
      .set({ revoked: new Date() })
      .where(eq(oauthRefreshToken.clientId, "assistant-fixture"));
    expect(await hasConnectedAssistant(db, userId)).toBe(false);
  } finally {
    await environment.close();
  }
});

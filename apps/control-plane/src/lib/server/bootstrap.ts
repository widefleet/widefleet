import { z } from "zod";
import { bootstrapConfiguration } from "@platform/contracts";
import type { Authentication } from "./auth.ts";
import type { createSettingsService } from "./settings.ts";
import { installationOrganizationId } from "../organization.ts";
import { and, eq } from "drizzle-orm";
import type { Database } from "./database.ts";
import { readInstallation, installationId } from "./installation-store.ts";
import { createRecoverySession } from "./recovery.ts";
import { installation } from "./schema.ts";
import { verification } from "./auth-schema.ts";

export const installationBootstrap = bootstrapConfiguration.extend({
  ownerPasskeyHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

export const initializeBootstrap = async (
  settings: ReturnType<typeof createSettingsService>,
  auth: Authentication,
  database: Database,
  input: z.infer<typeof installationBootstrap>,
) => {
  const state = await readInstallation(database);

  if (state.ownerId && !state.bootstrapPending) return;

  if (!state.ownerId) await settings.createOwner(input.owner, true);

  if (input.settings) {
    // A bootstrap file is an operator credential; use the existing short-lived
    // operator session without passwords, email delivery, or marking email verified.
    const headers = await createRecoverySession(auth, database, input.owner.email);

    try {
      const result = await settings.initialize(input.settings, installationOrganizationId, {
        auth,
        headers,
      });

      if (result.error) throw new Error(result.error);
    } finally {
      await auth.api.signOut({ headers });
    }
  } else {
    const result = await settings.publish();

    if (result.error) throw new Error(result.error);
  }

  await database.transaction(async (tx) => {
    const [completed] = await tx
      .update(installation)
      .set({ bootstrapPending: false })
      .where(and(eq(installation.id, installationId), eq(installation.bootstrapPending, true)))
      .returning({ ownerId: installation.ownerId });

    if (completed?.ownerId && input.ownerPasskeyHash) {
      await tx.insert(verification).values({
        id: crypto.randomUUID(),
        identifier: "owner-passkey:" + input.ownerPasskeyHash,
        value: completed.ownerId,
        // Better Auth requires an expiry date even for links valid until first use.
        expiresAt: new Date("9999-12-31T23:59:59Z"),
      });
    }
  });
};

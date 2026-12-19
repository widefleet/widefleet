import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { DatabaseExecutor } from "./database.ts";
import { agents } from "./schema.ts";

const agentTokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export const activeRuntime = async (database: DatabaseExecutor, token: string) => {
  const [record] = await database
    .select({ id: agents.id, organizationId: agents.organizationId })
    .from(agents)
    .where(and(eq(agents.tokenHash, agentTokenHash(token)), eq(agents.enabled, true)));

  return record;
};

// Only a new credential rotates the runtime. Replaying a retired one on
// restart must neither reactivate it nor retire its replacement.
export const registerRuntime = async (
  database: DatabaseExecutor,
  organizationId: string,
  token: string,
) => {
  const tokenHash = agentTokenHash(token);

  const [existing] = await database
    .select({ id: agents.id, organizationId: agents.organizationId })
    .from(agents)
    .where(eq(agents.tokenHash, tokenHash));

  if (existing) {
    if (existing.organizationId !== organizationId)
      throw new Error("Runtime credential belongs to another organization");

    return { id: existing.id };
  }

  await database
    .update(agents)
    .set({ enabled: false })
    .where(and(eq(agents.organizationId, organizationId), eq(agents.enabled, true)));

  const [record] = await database
    .insert(agents)
    .values({ id: crypto.randomUUID(), name: "App runtime", organizationId, tokenHash })
    .returning({ id: agents.id });

  if (!record) throw new Error("Runtime registration returned no row");

  return record;
};

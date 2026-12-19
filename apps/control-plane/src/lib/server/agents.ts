import { createHash } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import type { DatabaseExecutor } from "./database.ts";
import { agents } from "./schema.ts";

export const agentTokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

// Keep old rows for receipts and leases. Only the installed runtime can claim new work.
export const registerRuntime = async (
  database: DatabaseExecutor,
  organizationId: string,
  token: string,
) => {
  const tokenHash = agentTokenHash(token);
  await database
    .update(agents)
    .set({ enabled: false })
    .where(
      and(
        eq(agents.organizationId, organizationId),
        eq(agents.enabled, true),
        ne(agents.tokenHash, tokenHash),
      ),
    );

  const [record] = await database
    .insert(agents)
    .values({ id: crypto.randomUUID(), name: "App runtime", organizationId, tokenHash })
    .onConflictDoUpdate({
      target: agents.tokenHash,
      set: { enabled: true },
      setWhere: eq(agents.organizationId, organizationId),
    })
    .returning({ id: agents.id });

  if (!record) throw new Error("Runtime credential belongs to another organization");

  return record;
};

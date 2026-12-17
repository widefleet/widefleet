import * as contract from "@platform/contracts";
import { Result } from "better-result";
import { and, eq } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import type { z } from "zod";
import type { Database, DatabaseExecutor } from "./database.ts";
import { InvalidOperation } from "./errors.ts";
import type { Principal } from "./identity.ts";
import { agents } from "./schema.ts";
import { readOnly, transact } from "./transactions.ts";
import { lockOrganizationRuntime } from "./organization-runtime.ts";

const presentAgent = (record: typeof agents.$inferSelect) =>
  contract.agent.parse({
    id: record.id,
    name: record.name,
    enabled: record.enabled,
    lastSeenAt: record.lastSeenAt?.toISOString() ?? null,
  });

export const agentTokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export const registerAgent = async (
  database: DatabaseExecutor,
  organizationId: string,
  name: string,
  token: string,
) => {
  const [record] = await database
    .insert(agents)
    .values({ id: crypto.randomUUID(), name, organizationId, tokenHash: agentTokenHash(token) })
    .returning();

  if (!record) throw new Error("Agent insert returned no row");

  return record;
};

export const createAgentService = (database: Database) => ({
  list: (principal: Principal) =>
    readOnly(database, async (transaction) => {
      if (!principal.creator)
        return Result.err(
          new InvalidOperation({
            code: "FORBIDDEN",
            message: "App creator permission is required",
          }),
        );

      return Result.ok(
        (
          await transaction
            .select()
            .from(agents)
            .where(eq(agents.organizationId, principal.application.organizationId))
            .orderBy(agents.name)
        ).map(presentAgent),
      );
    }),
  create: (principal: Principal, input: z.infer<typeof contract.createAgentInput>) =>
    transact(database, async (transaction) => {
      if (!principal.admin)
        return Result.err(
          new InvalidOperation({
            code: "FORBIDDEN",
            message: "Administrator permission is required",
          }),
        );

      const execution = await lockOrganizationRuntime(
        transaction,
        principal.application.organizationId,
      );

      if (execution.executor !== "agent")
        throw new InvalidOperation({
          code: "CONFLICT",
          message: "Cloudflare executes this installation's jobs without an agent",
        });

      const token = `agent_${randomBytes(32).toString("base64url")}`;

      const record = await registerAgent(transaction, execution.organizationId, input.name, token);

      return Result.ok({ agent: presentAgent(record), token });
    }),
  disable: (principal: Principal, agentId: string) =>
    transact(database, async (transaction) => {
      if (!principal.admin)
        return Result.err(
          new InvalidOperation({
            code: "FORBIDDEN",
            message: "Administrator permission is required",
          }),
        );

      const [record] = await transaction
        .update(agents)
        .set({ enabled: false })
        .where(
          and(
            eq(agents.id, agentId),
            eq(agents.organizationId, principal.application.organizationId),
          ),
        )
        .returning();

      if (!record)
        return Result.err(new InvalidOperation({ code: "NOT_FOUND", message: "Agent not found" }));

      return Result.ok(presentAgent(record));
    }),
});

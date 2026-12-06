import { and, eq, gt, isNull, notLike } from "drizzle-orm";
import { oauthAccessToken, oauthRefreshToken } from "./auth-schema.ts";
import type { DatabaseExecutor } from "./database.ts";

// An AI assistant or the CLI holds a live token for the person. Signed access tokens are not
// stored, so their refresh tokens count too. Published apps and MCP connectors sign people in
// through the organization's `apps-` client or company sign-in, so they are not seen here.
export const hasConnectedAssistant = async (database: DatabaseExecutor, userId: string) => {
  const found = await Promise.all(
    [oauthRefreshToken, oauthAccessToken].map((table) =>
      database
        .select({ id: table.id })
        .from(table)
        .where(
          and(
            eq(table.userId, userId),
            isNull(table.revoked),
            gt(table.expiresAt, new Date()),
            notLike(table.clientId, "apps-%"),
          ),
        )
        .limit(1),
    ),
  );

  return found.some((rows) => rows.length > 0);
};

import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { apps } from "./schema.ts";
import { InvalidOperation } from "./errors.ts";
import type { Configuration } from "./config.ts";
import type { DatabaseExecutor } from "./database.ts";
import type { Transaction } from "./transactions.ts";

export const requireAvailableHostname = async (
  transaction: Transaction,
  hostname: string,
  configuration: Pick<Configuration, "APP_DOMAIN" | "PLATFORM_URL">,
) => {
  if (!z.hostname().safeParse(hostname).success || !URL.canParse(`https://${hostname}`))
    throw new InvalidOperation({
      code: "BAD_REQUEST",
      message: "The hostname is invalid or exceeds DNS length limits",
    });

  const domain = configuration.APP_DOMAIN;

  if (
    [new URL(configuration.PLATFORM_URL).hostname, `auth.${domain}`, `mcp.${domain}`].includes(
      hostname,
    )
  )
    throw new InvalidOperation({
      code: "CONFLICT",
      message: "This hostname is reserved for a platform service",
    });

  // The organization lock alone cannot serialize equal hostnames in different organizations.
  await transaction.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["hostname", hostname])}, 0))`,
  );

  await requireUnusedHostname(transaction, hostname);
};

export const requireUnusedHostname = async (database: DatabaseExecutor, hostname: string) => {
  const [app] = await database
    .select({ id: apps.id })
    .from(apps)
    .where(and(eq(apps.hostname, hostname), isNull(apps.removedAt)))
    .limit(1);

  if (app)
    throw new InvalidOperation({
      code: "CONFLICT",
      message: "This hostname is already used by an app",
    });
};

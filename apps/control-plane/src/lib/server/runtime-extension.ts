import type { BetterAuthPlugin, Session } from "better-auth";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Observation } from "./observation.ts";
import type { z } from "zod";
import type { OrganizationAccess } from "./application-context.ts";
import type { Configuration } from "./config.ts";
import type { Database, DatabaseExecutor } from "./database.ts";
import type { InvalidOperation } from "./errors.ts";
import type { SendEmail } from "./email.ts";
import type { SourceBackend } from "./source-backend.ts";
import type { CreateOrganization } from "./onboarding.ts";

export interface AuthenticationExtension {
  plugins: BetterAuthPlugin[];
  schema?: Record<string, PgTable>;
  // Applies to browser sessions, bearer credentials and OAuth token issuance.
  allowUser?: (userId: string) => Promise<boolean>;
  /**
   * The company SSO provider that a session the extension's own routes create
   * stands for, such as an operator acting as a person. The session then counts as
   * that provider's sign-in, with its organization as the authority.
   */
  sessionProvider?: (session: Session, path: string | undefined) => Promise<string | undefined>;
}

/**
 * How much container time server builds may use. Without a policy, every build
 * may run for the CI's longest build time.
 */
export interface BuildPolicy {
  /**
   * Admits a new build in the transaction that records it, and returns the
   * seconds of container time it may use, or why it cannot start.
   */
  admit: (
    transaction: DatabaseExecutor,
    build: { id: string; organizationId: string; appId: string },
  ) => Promise<number | InvalidOperation>;
  /**
   * Records the container time a finished build used, in the transaction that
   * finishes it. Unknown time (null) counts as all the time it was admitted with.
   */
  settle: (
    executor: DatabaseExecutor,
    build: { id: string; seconds: number | null },
  ) => Promise<void>;
}

export interface RuntimeExtension {
  source?: SourceBackend;
  buildPolicy?: BuildPolicy;
  authentication?: AuthenticationExtension;
  organizationAccess?: OrganizationAccess;
  sendEmail?: SendEmail;
  createOrganization?: CreateOrganization;
  scheduled?: (
    event: { scheduledTime: number; cron: string },
    binding: <Value>(name: string, schema: z.ZodType<Value>) => Value,
  ) => Promise<void>;
}

export interface RuntimeExtensionContext {
  database: Database;
  configuration: Configuration;
  observation?: Observation;
  binding?: <Value>(name: string, schema: z.ZodType<Value>) => Value;
}

// Installations can replace this module when building, while the default build
// remains self-contained. Admission can only narrow verified memberships.
export const createRuntimeExtension = (_context: RuntimeExtensionContext): RuntimeExtension => ({});

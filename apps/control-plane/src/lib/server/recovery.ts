import { makeSignature } from "better-auth/crypto";
import { and, eq, inArray } from "drizzle-orm";
import { installationOrganizationId } from "../organization.ts";
import type { Authentication } from "./auth.ts";
import type { Configuration } from "./config.ts";
import type { Database, DatabaseExecutor } from "./database.ts";
import { readSsoProvider } from "./sso-settings.ts";
import { member, user } from "./auth-schema.ts";
import { availableSocialProviders } from "./social-sign-in.ts";

// Keep recovery limited to settings when another sign-in method is configured.
export const canRecoverPasskey = async (
  database: DatabaseExecutor,
  configuration: Configuration,
  emailSignIn: boolean,
) => {
  if (
    configuration.ARTIFACT_STORAGE_PROVIDER === "r2" ||
    emailSignIn ||
    availableSocialProviders(configuration).length
  )
    return false;

  return !(await readSsoProvider(database, installationOrganizationId));
};

export const createRecoverySession = async (
  auth: Authentication,
  database: Database,
  email: string,
) => {
  const [owner] = await database
    .select({ id: user.id })
    .from(user)
    .innerJoin(member, eq(member.userId, user.id))
    .where(
      and(
        eq(user.email, email.toLowerCase()),
        eq(member.organizationId, installationOrganizationId),
        inArray(member.role, ["owner", "admin"]),
      ),
    );

  if (!owner) throw new Error("An existing platform administrator email is required");
  const context = await auth.$context;

  const session = await context.internalAdapter.createSession(
    owner.id,
    true,
    {
      recovery: true,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    },
    true,
  );

  if (!session) throw new Error("The recovery session could not be created");
  const signature = await makeSignature(session.token, context.secret);

  const headers = new Headers({
    cookie: `${context.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${signature}`)}`,
  });

  return headers;
};

export const createRecoveryLink = async (
  auth: Authentication,
  database: Database,
  configuration: Configuration,
  email: string,
) => {
  const headers = await createRecoverySession(auth, database, email);
  const { token } = await auth.api.generateOneTimeToken({ headers });

  return `${configuration.PLATFORM_URL}/recover#token=${encodeURIComponent(token)}`;
};

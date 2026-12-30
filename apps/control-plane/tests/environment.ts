import { createUserConnections } from "../src/lib/server/user-connections.ts";
import { createAppAdmission } from "../src/lib/server/app-admission.ts";
import { createAppUserIdentity } from "../src/lib/server/app-user-identity.ts";
import { createDirectory } from "../src/lib/server/directory.ts";
import { createMemberDirectory } from "../src/lib/server/member-directory.ts";
import { createAppSource } from "../src/lib/server/app-source.ts";
import { organizationSettings } from "../src/lib/server/schema.ts";
import { createAuthenticationAdmission } from "../src/lib/server/auth-admission.ts";
import { discoverPlatform } from "../src/lib/server/platform-discovery.ts";
import { createCliLogin } from "../src/lib/server/cli-login.ts";
import { createDirectoryConnection } from "../src/lib/server/directory-connection.ts";
import { createOnboardingService } from "../src/lib/server/onboarding.ts";
import { createDomainAccess } from "../src/lib/server/domain-access.ts";
import { createInvitationService } from "../src/lib/server/members.ts";
import { createAuthControl } from "./auth-control.ts";
import { keySet, keyVersion } from "./keyring.fixture.ts";
import { installationKeys } from "../src/lib/server/installation-files.ts";
import { createAppSignIn } from "../src/lib/server/app-sign-in-node.ts";
import { createReporting } from "../src/lib/server/reporting.ts";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { testUtils } from "better-auth/plugins";
import { createEmulator } from "emulate";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { createSettingsService } from "../src/lib/server/settings.ts";
import {
  createInstallationOwner,
  initializeInstallation,
} from "../src/lib/server/installation-store.ts";
import { createAuthentication, registerCli } from "../src/lib/server/auth.ts";
import { configurationSchema } from "../src/lib/server/config.ts";
import { createDatabase, type DatabaseExecutor } from "../src/lib/server/database.ts";
import { account, member, session, ssoProvider } from "../src/lib/server/auth-schema.ts";
import { enrollCompanyUser, initializeOrganization } from "../src/lib/server/organization.ts";
import { companyAccountProvider, companyIdentity } from "../src/lib/server/company-identity.ts";

export const createTestEnvironment = async (
  platformUrl = "http://localhost:25430",
  provider: "entra" | "oidc" = "entra",
  ssoPolicy: { trustProvider: boolean; allowEmailAccountLinking?: boolean } = {
    trustProvider: false,
  },
) => {
  const name = `test_${crypto.randomUUID().replaceAll("-", "")}`;
  const tenantId = "00000000-0000-4000-8000-000000000001";
  const clientId = "00000000-0000-4000-8000-000000000002";
  const clientSecret = "local-tests-only";

  const replacementClient = {
    tenantId: "00000000-0000-4000-8000-000000000099",
    clientId: "00000000-0000-4000-8000-000000000098",
    clientSecret,
  };

  const oidcIssuer = `http://localhost:25439/${tenantId}/v2.0`;

  const providerId =
    provider === "entra"
      ? "microsoft"
      : companyAccountProvider(
          companyIdentity.parse({
            provider: { type: "oidc", issuer: oidcIssuer, label: "Company SSO" },
            management: { clientId, clientSecret },
          }),
        );

  const emulator = await createEmulator({
    service: "microsoft",
    port: provider === "oidc" ? 25439 : 0,
    seed: {
      microsoft: {
        users: [
          { email: "sso@example.test", name: "SSO Test User", tenant_id: tenantId },
          {
            email: "foreign@example.test",
            name: "Foreign Tenant User",
            tenant_id: replacementClient.tenantId,
          },
        ],
        oauth_clients: [
          {
            client_id: replacementClient.clientId,
            client_secret: replacementClient.clientSecret,
            name: "Replacement tenant fixture",
            tenant_id: replacementClient.tenantId,
            redirect_uris: [`${platformUrl}/api/auth/sso/callback/microsoft`],
          },
          {
            client_id: clientId,
            client_secret: clientSecret,
            name: "Management fixture",
            tenant_id: tenantId,
            redirect_uris: [
              `${platformUrl}/api/auth/sso/callback/${providerId}`,
              `${platformUrl}/api/auth/sso/callback/company-widefleet`,
              "https://auth.apps.localhost/oauth2/widefleet/callback",
            ],
          },
        ],
      },
    },
  });

  const admin = new pg.Pool({
    connectionString: "postgres://platform_test:local-test-only@127.0.0.1:25432/platform_test",
  });

  // The identifier contains only a fixed prefix and hexadecimal UUID characters.
  await admin.query(`CREATE DATABASE "${name}"`);

  const directory = await mkdtemp(join(tmpdir(), "widefleet-test-"));
  const authControl = await createAuthControl(join(directory, "auth"));
  const ownerSubject = "00000000-0000-4000-8000-000000000003";

  const environment = {
    PLATFORM_SSO_TRUST_PROVIDER: String(ssoPolicy.trustProvider),
    PLATFORM_SSO_ALLOW_EMAIL_ACCOUNT_LINKING: String(ssoPolicy.allowEmailAccountLinking ?? false),
    PLATFORM_USAGE_REPORTING: "false",
    PLATFORM_CRASH_REPORTING: "false",
    PLATFORM_STATE_DIRECTORY: directory,
    PLATFORM_RUNTIME_DIRECTORY: join(directory, "auth"),
    PLATFORM_APP_RUNTIME_URL: authControl.url,
    // Synthetic key material, shared with Cloudflare bindings and the built server.
    PLATFORM_ENCRYPTION_KEYS: keySet(
      keyVersion("test", "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"),
    ),
    DATABASE_URL: `postgres://platform_test:local-test-only@127.0.0.1:25432/${name}`,
    PLATFORM_URL: platformUrl,
    APP_DOMAIN: "apps.localhost",
    S3_ENDPOINT: "http://localhost:25400",
    S3_BUCKET: "artifacts",
    S3_ACCESS_KEY_ID: "local-tests",
    S3_SECRET_ACCESS_KEY: "local-tests-only",
    BETTER_AUTH_SECRET: "local-integration-test-secret-never-deploy",
    ENTRA_AUTHORITY: emulator.url,
    ENTRA_TENANT_ID: tenantId,
    ENTRA_CLIENT_ID: clientId,
    ENTRA_CLIENT_SECRET: clientSecret,
    ADMIN_ENTRA_OBJECT_IDS: "00000000-0000-4000-8000-000000000003",
    ...(provider === "oidc"
      ? {
          SSO_PROVIDER: "oidc",
          OIDC_ISSUER: oidcIssuer,
          OIDC_LABEL: "Company SSO",
          OIDC_CLIENT_ID: clientId,
          OIDC_CLIENT_SECRET: clientSecret,
          ADMIN_OIDC_SUBJECTS: "initial-owner",
        }
      : { SSO_PROVIDER: "entra" }),
  };

  const identity = companyIdentity.parse({
    provider:
      provider === "entra"
        ? { type: "entra", tenantId, authority: emulator.url, label: "Microsoft" }
        : { type: "oidc", issuer: oidcIssuer, label: "Company SSO" },
    management: { clientId, clientSecret },
  });

  const configuration = {
    ...configurationSchema.parse(environment),
    IDENTITY: identity,
    BETTER_AUTH_SECRET: environment.BETTER_AUTH_SECRET,
  };

  if (configuration.ARTIFACT_STORAGE_PROVIDER !== "s3")
    throw new Error("Expected the S3 test fixture");
  const database = createDatabase(configuration);

  await migrate(database.db, {
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
  });

  await initializeOrganization(database.db);
  await initializeInstallation(database.db);

  const keys = await installationKeys(configuration);
  const { encryption } = keys;

  const settings = createSettingsService(configuration, database.db, encryption, (organizationId) =>
    createAppSignIn(configuration, keys.cookie, organizationId),
  );

  const auth = createAuthentication(configuration, database.db, {
    cliLoginSettings: settings,
    encryption,
  });

  const owner = await createInstallationOwner(database.db, {
    name: "Setup Owner",
    email: "owner@example.test",
  });

  await registerCli(database.db, configuration, encryption);

  // The exported fixture factory accepts Better Auth's general plugin context.
  const fixtureAuth = betterAuth<BetterAuthOptions>(auth.options);
  const helpers = testUtils().init(await fixtureAuth.$context).context.test;

  const credential = await helpers.login({ userId: owner.id });
  await settings.initialize(
    {
      externallyManaged: false,
      directory: null,
      sso: {
        appIdentityType: provider,
        providerId,
        domain: "example.test",
        issuer: provider === "entra" ? `${emulator.url}/${tenantId}/v2.0` : oidcIssuer,
        oidcConfig: {
          clientId,
          clientSecret,
          pkce: true,
          scopes: ["openid", "profile", "email"],
          mapping: { name: "name", email: "email", extraFields: { groups: "groups" } },
        },
      },
    },
    "widefleet",
    { auth, headers: credential.headers },
  );

  // The shared fixture models an installed company; setup tests clear this policy.
  await database.db.update(organizationSettings).set({ ssoRequired: true });

  return {
    userConnections: createUserConnections(
      database.db,
      configuration,
      createAppUserIdentity(database.db, configuration, settings),
    ),
    source: createAppSource(database.db),
    configuration,
    application: {
      organizationId: "widefleet",
      admin: false,
    },
    authControl,
    invitations: createInvitationService(database.db, configuration),
    emailSignIn: false,
    publicSignup: false,
    onboarding: createOnboardingService(database.db, settings),
    domainAccess: createDomainAccess(
      database.db,
      { filterOrganizations: async () => ["widefleet"] },
      false,
    ),
    signInProvider: createAuthenticationAdmission(database.db, undefined, false, configuration)
      .signInProvider,
    discoverPlatform,
    cliLogin: createCliLogin(database.db, configuration),
    directoryConnection: createDirectoryConnection(
      configuration,
      database.db,
      encryption,
      async (organizationId) => {
        await settings.publish(organizationId);
      },
    ),
    admission: createAppAdmission(
      createAppUserIdentity(database.db, configuration, settings),
      createDirectory(
        async (organizationId) => (await settings.resolve(organizationId)).identity,
        createMemberDirectory(database.db),
      ),
    ),
    reporting: createReporting(configuration, database.db),
    replacementClient,
    settings,
    encryption,
    owner,
    ownerId: owner.id,
    ownerSubject,
    environment,
    database,
    auth,
    users: helpers,
    linkMicrosoftUser: async (userId: string, objectId: string = crypto.randomUUID()) => {
      await database.db.insert(account).values({
        id: crypto.randomUUID(),
        providerId: "microsoft",
        accountId: objectId,
        userId,
      });
      await enrollCompanyUser(database.db, userId);

      if (objectId === ownerSubject)
        await database.db.update(member).set({ role: "owner" }).where(eq(member.userId, userId));
    },
    close: async () => {
      await emulator.close();
      await authControl.close();
      await database.close();
      await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
      await admin.end();
      await rm(directory, { recursive: true, force: true });
    },
  };
};

// Synthetic scoped credential for service tests; real SSO callbacks are covered
// by organization-sso.integration.test.ts and the browser setup flow.
export const organizationCredential = async (
  environment: Awaited<ReturnType<typeof createTestEnvironment>>,
  principal: { id: string; application: { organizationId: string } },
) => {
  const auth = createAuthentication(environment.configuration, environment.database.db, {
    organizationAccess: {
      filterOrganizations: async (organizations) => organizations.map(({ id }) => id),
    },
  });

  const { headers } = await environment.users.login({ userId: principal.id });
  const current = await auth.api.getSession({ headers });

  if (!current) throw new Error("Missing fixture session");
  await environment.database.db
    .update(session)
    .set({ identityOrganizationId: principal.application.organizationId })
    .where(eq(session.id, current.session.id));

  return { auth, headers };
};

// Activating required SSO needs the administrator's account linked to the provider,
// as a completed company sign-in would leave it.
export const linkCompanyAccount = async (
  database: DatabaseExecutor,
  userId: string,
  organizationId = "widefleet",
) => {
  const [provider] = await database
    .select({ providerId: ssoProvider.providerId })
    .from(ssoProvider)
    .where(eq(ssoProvider.organizationId, organizationId));

  if (!provider) throw new Error("The organization has no company SSO provider");
  await database.insert(account).values({
    id: crypto.randomUUID(),
    accountId: `${userId}-company`,
    providerId: provider.providerId,
    userId,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
};

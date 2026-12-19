import { companySsoAvailable, operatorTrustedSso } from "./sso-policy.ts";
import type { AuthenticationExtension } from "./runtime-extension.ts";
import { observe, type Observation } from "./observation.ts";
import { runExtensionEffect } from "../extension-effects.ts";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { DEVICE_CODE_GRANT_TYPE } from "@better-auth/oauth-provider";
import { APIError, createAuthMiddleware } from "better-auth/api";
import type { JSONWebKeySet } from "jose";
import { installationOrganizationId } from "../organization.ts";
import { betterAuth } from "better-auth";
import type { sveltekitCookies } from "better-auth/svelte-kit";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { and, eq, inArray, sql } from "drizzle-orm";
import { parseCompanyDomains } from "@platform/contracts";
import {
  apiResource,
  authenticationOptions,
  cliClientId,
  cliResourcePolicy,
  cliScopes,
  companySsoRequired,
  lastLoginCookie,
} from "./auth-options.ts";
import { availableSocialProviders } from "./social-sign-in.ts";
import * as authSchema from "./auth-schema.ts";
import type { Configuration } from "./config.ts";
import type { Database, DatabaseExecutor } from "./database.ts";
import { readSsoConfiguration } from "./sso-settings.ts";
import { saveUserPicture } from "./user-pictures.ts";
import { createAuthenticationAdmission } from "./auth-admission.ts";
import type { OrganizationAccess } from "./application-context.ts";
import { companySsoOrigins, companySsoPlugin } from "./company-sso.ts";
import { pluginAuthentication, managedPluginPaths } from "./plugin-authentication.ts";
import { cliLoginPlugin, createCliLogin } from "./cli-login.ts";
import { configuredSecretEncryption, type SecretEncryption } from "./secret-encryption.ts";
import { createMcpCliLogin, mcpCliLoginPlugin, type CliLoginSettings } from "./mcp-cli-login.ts";

export const companyLoginRevision = (
  connection: Awaited<ReturnType<typeof readSsoConfiguration>>,
) =>
  connection
    ? createHash("sha256")
        .update(
          JSON.stringify({
            providerId: connection.providerId,
            issuer: connection.issuer,
            oidcConfig: connection.oidcConfig,
          }),
        )
        .digest("hex")
    : "";

export const createAuthentication = (
  configuration: Configuration,
  database: DatabaseExecutor,
  options: Parameters<typeof authenticationOptions>[1] & {
    organizationAccess?: OrganizationAccess;
    authentication?: AuthenticationExtension;
    observation?: Observation;
    // The analytics IDs of the person's app identities, linked to their account on sign-in.
    appIdentityLinks?: (userId: string) => Promise<string[]>;
    reportException?: (error: Error) => void;
    encryption?: SecretEncryption;
    cookies?: ReturnType<typeof sveltekitCookies>;
    cliLoginSettings?: CliLoginSettings;
  } = {},
) => {
  const admission = createAuthenticationAdmission(
    database,
    options.organizationAccess,
    options.publicSignup,
    configuration,
  );

  const allowEmail = options.allowEmail ?? admission.allowEmail;

  const settings = authenticationOptions(configuration, {
    ...admission,
    savePicture: (userId, picture) => saveUserPicture(database, userId, picture),
    ...options,
    allowEmail,
    allowUser: options.authentication?.allowUser,
    removePasskey: async (userId, id) => {
      const { passkey, account } = authSchema;
      await database.transaction(async (tx) => {
        // Serialize concurrent removals so they cannot each count the other key.
        const keys = await tx
          .select({ id: passkey.id, rpId: passkey.rpId })
          .from(passkey)
          .where(eq(passkey.userId, userId))
          .orderBy(passkey.id)
          .for("update");

        const target = keys.find((key) => key.id === id);

        if (!target)
          throw new APIError("NOT_FOUND", {
            code: "PASSKEY_NOT_FOUND",
            message: "Passkey not found",
          });

        const rpId = new URL(configuration.PLATFORM_URL).hostname;

        if (target.rpId === rpId && !keys.some((key) => key.id !== id && key.rpId === rpId)) {
          const providers = availableSocialProviders(configuration).map(
            (provider) => "widefleet-" + provider,
          );

          const [linked] = await tx
            .select({ id: account.id })
            .from(account)
            .where(and(eq(account.userId, userId), inArray(account.providerId, providers)))
            .limit(1);

          if (!linked)
            throw new APIError("CONFLICT", {
              code: "LAST_PASSKEY",
              message: "Add another passkey before removing your only personal sign-in method.",
            });
        }

        await tx.delete(passkey).where(and(eq(passkey.userId, userId), eq(passkey.id, id)));
      });
    },
    tokenClaims: async (input) => {
      if (
        options.authentication?.allowUser &&
        (!input.user || !(await options.authentication.allowUser(input.user.id)))
      )
        throw new APIError("FORBIDDEN", { message: "This account is unavailable" });

      return (options.tokenClaims ?? admission.tokenClaims)(input);
    },
  });

  // Installations pass their service; the fallback reads only the configuration.
  const encryption = options.encryption ?? configuredSecretEncryption(configuration);

  let readKeys: () => Promise<JSONWebKeySet> = async () => {
    throw new Error("Authentication is initializing");
  };

  const authorizePlugin = pluginAuthentication(
    database,
    configuration,
    encryption,
    () => readKeys(),
    options.organizationAccess,
    options.authentication?.allowUser,
  );

  const reportException = (error: Error) =>
    runExtensionEffect(() =>
      options.reportException
        ? options.reportException(error)
        : options.observation?.exception?.(error),
    );

  const auth = betterAuth({
    ...settings,
    onAPIError: {
      errorURL: `${configuration.PLATFORM_URL}/sign-in`,
      onError: (error, context) => {
        if (error instanceof Error && (!(error instanceof APIError) || error.statusCode >= 500)) {
          context.logger.error("Authentication failed", error);
          reportException(error);
        }
      },
    },
    hooks: {
      ...settings.hooks,
      after: createAuthMiddleware(async (context) => {
        const result = context.context.returned;

        // Adding a passkey normally keeps the current session, so lastLoginMethod skips it.
        if (context.path === "/passkey/verify-registration" && !(result instanceof APIError))
          context.setCookie(lastLoginCookie.cookieName, "passkey", {
            ...context.context.authCookies.sessionToken.attributes,
            httpOnly: false,
            maxAge: lastLoginCookie.maxAge,
          });

        // Direct auth.api calls throw to the page/API handler instead.
        if (context.request && result instanceof APIError && result.statusCode >= 500)
          reportException(result);
      }),
    },
    disabledPaths: [...settings.disabledPaths, ...managedPluginPaths],
    trustedOrigins: (request) =>
      companySsoOrigins(database, configuration.PLATFORM_URL, encryption, request, configuration),
    plugins: [
      ...(options.authentication?.plugins ?? []),
      ...settings.plugins,
      cliLoginPlugin(createCliLogin(database, configuration)),
      ...(options.cliLoginSettings
        ? [
            mcpCliLoginPlugin(
              createMcpCliLogin(
                database,
                configuration,
                options.cliLoginSettings,
                options.organizationAccess,
              ),
            ),
          ]
        : []),
      companySsoPlugin(database, encryption, options.organizationAccess, configuration),
      {
        id: "management-credentials",
        // These library endpoints are invoked by the shared services. Exposing
        // them directly would skip the shared UI/API entrypoints.
        onRequest: async (request) => {
          const path = new URL(request.url).pathname;

          if (
            path.startsWith("/api/auth/organization/") ||
            (path.startsWith("/api/auth/sso/") && !path.startsWith("/api/auth/sso/callback/"))
          )
            return { response: new Response("Not Found", { status: 404 }) };

          return undefined;
        },
        hooks: {
          before: [
            {
              matcher: (context) => managedPluginPaths.includes(context.path ?? ""),
              handler: authorizePlugin,
            },
          ],
        },
      },
      // Cookie propagation must run after every other authentication hook.
      ...(options.cookies ? [options.cookies] : []),
    ],
    database: drizzleAdapter(database, {
      provider: "pg",
      schema: { ...authSchema, ...options.authentication?.schema },
      transaction: true,
    }),
    databaseHooks: {
      user: {
        create: {
          after: async (record) => {
            observe(options.observation, {
              event: "user_created",
              id: record.id,
              userId: record.id,
              person: { name: record.name, email: record.email },
            });
          },
        },
      },
      session: {
        update: {
          before: async (record, context) => {
            const current = context?.context.session?.session;

            // Keep recovery's original deadline while normal sessions renew.
            return {
              data:
                current?.["recovery"] === true && record.expiresAt
                  ? { ...record, expiresAt: current.expiresAt }
                  : record,
            };
          },
        },
        create: {
          after: async (record) => {
            observe(options.observation, {
              event: "user_signed_in",
              id: record.id,
              userId: record.userId,
            });

            const { appIdentityLinks } = options;

            if (!appIdentityLinks) return;

            // Awaited so the links are captured before the request's analytics drain.
            try {
              await options.observation?.alias?.(record.userId, () =>
                appIdentityLinks(record.userId),
              );
            } catch {
              // Analytics must not fail sign-in.
            }
          },
          before: async (record, context) => {
            if (
              options.authentication?.allowUser &&
              !(await options.authentication.allowUser(record.userId))
            )
              throw new APIError("FORBIDDEN", { message: "This account is unavailable" });

            const callback = context?.path.startsWith("/sso/callback/") === true;

            const providerId = callback
              ? context?.params?.["providerId"]
              : await options.authentication?.sessionProvider?.(record, context?.path);

            const [provider] = providerId
              ? await database
                  .select()
                  .from(authSchema.ssoProvider)
                  .where(eq(authSchema.ssoProvider.providerId, providerId))
              : [];

            if (providerId && !companySsoAvailable(configuration, provider))
              throw new APIError("FORBIDDEN", { message: "Company SSO is not verified" });
            let revision = "";

            // Only the provider's own sign-in proves its configuration and the address.
            if (provider && context && callback) {
              const subject = await context.context.internalAdapter.findUserById(record.userId);

              // Domain ownership proves matching addresses, not external guests' email.
              if (
                subject &&
                provider.domainVerified &&
                !operatorTrustedSso(configuration, provider.organizationId) &&
                !subject.emailVerified &&
                parseCompanyDomains(provider.domain).includes(
                  subject.email.toLowerCase().split("@")[1] ?? "",
                )
              )
                await context.context.internalAdapter.updateUser(record.userId, {
                  emailVerified: true,
                });

              revision = companyLoginRevision(
                await readSsoConfiguration(database, encryption, provider.organizationId),
              );
            }

            const identityOrganizationId =
              provider?.organizationId ??
              (record["recovery"] === true ? installationOrganizationId : null);

            if (identityOrganizationId === null) {
              const [subject] = await database
                .select({ email: authSchema.user.email })
                .from(authSchema.user)
                .where(eq(authSchema.user.id, record.userId));

              // Every personal sign-in method ends here, including ones without a check
              // of their own. Recovery and other organizations' SSO stay available.
              const email = subject?.email.toLowerCase();
              const company = email ? await admission.domainSsoProvider(email) : null;

              if (company) throw companySsoRequired(company.providerId);

              if (
                context?.path === "/passkey/verify-authentication" &&
                (!email || !(await allowEmail(email)))
              )
                throw new APIError("FORBIDDEN", { message: "This account is unavailable" });
            }

            return {
              data: { ...record, identityOrganizationId, companyConfiguration: revision },
            };
          },
        },
      },
    },
  });

  readKeys = () => auth.api.getJwks();

  return auth;
};

export type Authentication = ReturnType<typeof createAuthentication>;

export const registerCli = async (
  database: Database,
  configuration: Configuration,
  encryption: SecretEncryption,
) =>
  database.transaction(async (transaction) => {
    await transaction.execute(sql`select pg_advisory_xact_lock(1740031201)`);

    const auth = createAuthentication(configuration, transaction, {
      initializeResources: true,
      encryption,
    });

    await auth.$context;

    const policy = cliResourcePolicy(configuration);

    const [resource] = await transaction
      .select()
      .from(authSchema.oauthResource)
      .where(eq(authSchema.oauthResource.identifier, policy.identifier));

    // Plugin initialization can defer seeding. Verify persisted policy before
    // committing the client registration or reporting successful initialization.
    if (
      !resource ||
      resource.name !== policy.identifier ||
      resource.accessTokenTtl !== policy.accessTokenTtl ||
      !isDeepStrictEqual(resource.allowedScopes, policy.allowedScopes) ||
      resource.refreshTokenTtl !== null ||
      resource.signingAlgorithm !== null ||
      resource.signingKeyId !== null ||
      resource.customClaims !== null ||
      resource.dpopBoundAccessTokensRequired !== false ||
      resource.disabled !== false
    )
      throw new Error("CLI resource policy was not initialized; retry installation initialization");

    const [client] = await transaction
      .select({ id: authSchema.oauthClient.id })
      .from(authSchema.oauthClient)
      .where(eq(authSchema.oauthClient.clientId, cliClientId));

    if (!client) {
      // Installation-owned public client: no user session or client secret exists at bootstrap.
      await transaction.insert(authSchema.oauthClient).values({
        id: crypto.randomUUID(),
        clientId: cliClientId,
        name: "Widefleet CLI",
        applicationType: "native",
        tokenEndpointAuthMethod: "none",
        grantTypes: [DEVICE_CODE_GRANT_TYPE, "refresh_token"],
        scopes: cliScopes,
        redirectUris: [],
        responseTypes: [],
        skipConsent: false,
        disabled: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    } else {
      await transaction
        .update(authSchema.oauthClient)
        .set({ name: "Widefleet CLI", scopes: cliScopes, updatedAt: new Date() })
        .where(eq(authSchema.oauthClient.clientId, cliClientId));
    }

    await transaction
      .insert(authSchema.oauthClientResource)
      .values({
        id: crypto.randomUUID(),
        clientId: cliClientId,
        resourceId: apiResource(configuration),
        createdAt: new Date(),
      })
      .onConflictDoNothing();
  });

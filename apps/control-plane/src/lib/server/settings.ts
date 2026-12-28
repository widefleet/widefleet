import { companySsoAvailable, operatorTrustedSso, ssoPolicy } from "./sso-policy.ts";
import {
  type activationStatus,
  installationSettings,
  parseCompanyDomains,
  settingsInput,
  settingsUpdate,
  setupOwner,
} from "@platform/contracts";
import { and, eq, isNotNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { OrganizationCredential } from "./organization-operations.ts";
import { appCallbackUrl, type AppSignIn, type McpPerson } from "./app-sign-in.ts";
import { companyIdentity, googleDirectoryGrant } from "./company-identity.ts";
import type { Configuration } from "./config.ts";
import type { Database, DatabaseExecutor } from "./database.ts";
import type { Principal } from "./identity.ts";
import { InvalidOperation } from "./errors.ts";
import type { SecretEncryption } from "./secret-encryption.ts";
import { installationOrganizationId } from "../organization.ts";
import { readOrganizationSettings, createInstallationOwner } from "./installation-store.ts";
import { account, oauthClient, organization, passkey } from "./auth-schema.ts";
import {
  readSsoConfiguration,
  readSsoProvider,
  ssoRuntimeIdentity,
  saveSsoProvider,
} from "./sso-settings.ts";
import {
  changeSsoDomains,
  checkSsoDomainChange,
  readSsoDomains,
  verifySsoDomains,
} from "./sso-domains.ts";
import { appLoginClientId, readAppLogin, registerAppLogin } from "./app-login-client.ts";
import { organizationSettings } from "./schema.ts";
import type { Observation } from "./observation.ts";

/** Where Google returns an administrator who connected the directory. */
export const directoryCallbackUrl = (configuration: Pick<Configuration, "PLATFORM_URL">) =>
  `${configuration.PLATFORM_URL}/directory/google`;

export const configuredAppSignInOrganizations = (database: Database) =>
  database
    .select({ organizationId: organizationSettings.organizationId })
    .from(organizationSettings)
    .where(
      or(
        isNotNull(organizationSettings.appClientSecret),
        eq(organizationSettings.ssoRequired, true),
      ),
    );

const requireAdmin = (principal: Principal, organizationId: string) => {
  if (!principal.application.admin || principal.application.organizationId !== organizationId)
    throw new InvalidOperation({
      code: "FORBIDDEN",
      message: "Organization administrator access is required",
    });
};

const createOrganizationSettingsService = (
  configuration: Configuration,
  database: Database,
  encryption: SecretEncryption,
  appSignIn: AppSignIn | null,
  organizationId: string,
  emailSignIn: boolean,
) => {
  const { domainVerificationRequired } = ssoPolicy(configuration, organizationId);

  const lockSettings = async (transaction: DatabaseExecutor) => {
    await transaction
      .insert(organizationSettings)
      .values({
        organizationId,
        settings: installationSettings.parse({}),
      })
      .onConflictDoNothing();
    await transaction
      .select({ organizationId: organizationSettings.organizationId })
      .from(organizationSettings)
      .where(eq(organizationSettings.organizationId, organizationId))
      .for("update");
  };

  const requireEditable = async (browser: boolean) => {
    if (browser && (await readOrganizationSettings(database, organizationId)).externallyManaged)
      throw new InvalidOperation({
        code: "FORBIDDEN",
        message:
          "Configuration is externally managed. Turn off external management to edit it in the UI.",
      });
  };

  const readCurrent = async (transaction: DatabaseExecutor) => {
    const [stored] = await transaction
      .select({
        settings: organizationSettings.settings,
        directorySecret: organizationSettings.directorySecret,
        directoryGrant: organizationSettings.directoryGrant,
      })
      .from(organizationSettings)
      .where(eq(organizationSettings.organizationId, organizationId));

    const state = { settings: installationSettings.parse(stored?.settings ?? {}) };

    const grant = stored?.directoryGrant
      ? googleDirectoryGrant.parse(
          JSON.parse(
            await encryption.decrypt(
              { kind: "directory-grant", organizationId },
              stored.directoryGrant,
            ),
          ),
        )
      : null;

    const errors: string[] = [];
    const sso = await readSsoConfiguration(transaction, encryption, organizationId);

    let identity: z.infer<typeof companyIdentity> | null = null;

    try {
      if (sso && companySsoAvailable(configuration, sso) && sso.required) {
        identity = ssoRuntimeIdentity(sso);

        if (identity.provider.type === "entra")
          identity.embeddingOrigins = state.settings.embeddingOrigins;

        if (state.settings.directory)
          identity.directory = {
            fields: state.settings.directoryFields,
            clientId: state.settings.directory.clientId,
            clientSecret: await encryption.decrypt(
              { kind: "directory-client-secret", organizationId },
              stored?.directorySecret ?? "",
            ),
            grant,
          };
      }
    } catch (cause) {
      errors.push(
        cause instanceof InvalidOperation ? cause.message : "Company sign-in could not be prepared",
      );
    }

    const domains = await readSsoDomains(transaction, organizationId);

    return { state, identity, sso, domains, errors, directoryAccount: grant?.account ?? null };
  };

  const resolve = () =>
    database.transaction(readCurrent, {
      isolationLevel: "repeatable read",
      accessMode: "read only",
    });

  const prepareView = async (publish = false) => {
    const resolved = await database.transaction(
      async (transaction) => {
        // Keep publication ordered across hosted requests and self-hosted processes.
        // Ordinary readers use MVCC and do not wait for this writer's row lock.
        if (publish) await lockSettings(transaction);
        const current = await readCurrent(transaction);

        let identity = current.identity;

        // Preserve the existing fallback policy if a required provider loses trust.
        if (!identity && !current.errors.length && (!current.sso?.required || emailSignIn)) {
          if (publish)
            await registerAppLogin(transaction, configuration, encryption, organizationId);
          identity = await readAppLogin(transaction, configuration, encryption, organizationId);
        } else if (publish) {
          await transaction
            .update(oauthClient)
            .set({ disabled: true })
            .where(eq(oauthClient.clientId, appLoginClientId(organizationId)));
        }

        let expectedRevision = "";

        if (appSignIn) {
          try {
            if (identity) {
              identity.allowBrowserWorkers = current.state.settings.allowBrowserWorkers;
              const secret = identity.management.clientSecret;

              const [company] = await transaction
                .select({ name: organization.name, slug: organization.slug })
                .from(organization)
                .where(eq(organization.id, organizationId));

              // Only a company provider's admitted domains identify its users.
              const emailDomains = current.identity
                ? current.domains
                    .filter(
                      (entry) =>
                        entry.verified || operatorTrustedSso(configuration, organizationId),
                    )
                    .map((entry) => entry.domain)
                : [];

              // A connection whose secret cannot be read is not published as disconnected;
              // apps keep the directory they have.
              if (current.state.settings.directory && current.identity && !identity.directory)
                throw new Error("The directory connection could not be read");

              // Apps read Widefleet's members, or the connected directory themselves.
              const directory = !current.identity
                ? { source: "members" as const }
                : identity.provider.type === "entra" && identity.directory
                  ? {
                      source: "entra" as const,
                      clientId: identity.directory.clientId,
                      clientSecret: identity.directory.clientSecret,
                      fields: identity.directory.fields,
                    }
                  : identity.provider.type === "google" && identity.directory?.grant
                    ? {
                        source: "google" as const,
                        clientId: identity.directory.clientId,
                        clientSecret: identity.directory.clientSecret,
                        refreshToken: identity.directory.grant.refreshToken,
                        account: identity.directory.grant.account,
                        customerId: identity.directory.grant.customerId,
                        fields: identity.directory.fields,
                      }
                    : undefined;

              expectedRevision = await appSignIn.revision(
                identity,
                secret,
                company,
                emailDomains,
                directory,
              );

              if (publish)
                await appSignIn.publish(identity, secret, company, emailDomains, directory);
            } else if (publish) {
              // With no admitted provider or fallback, remove any earlier grant.
              // Skipping publication would leave app sign-in using stale trust.
              await appSignIn.revoke();
            }
          } catch (cause) {
            current.errors.push(
              cause instanceof InvalidOperation
                ? cause.message
                : "App sign-in could not be prepared",
            );
          }
        }

        return { ...current, revision: expectedRevision };
      },
      {
        isolationLevel: publish ? "read committed" : "repeatable read",
        accessMode: publish ? "read write" : "read only",
      },
    );

    const connection = resolved.sso;

    const sso = connection
      ? {
          providerId: connection.providerId,
          appIdentityType: connection.appIdentityType,
          issuer: connection.issuer,
          // Providers created outside Widefleet's settings have no domain list.
          domain: resolved.domains.length
            ? resolved.domains.map((entry) => entry.domain).join(",")
            : connection.domain,
          domainVerified: connection.domainVerified,
          oidcConfig: {
            clientId: connection.oidcConfig.clientId,
            pkce: connection.oidcConfig.pkce,
            scopes: connection.oidcConfig.scopes,
            mapping: connection.oidcConfig.mapping,
          },
        }
      : null;

    return {
      settings: resolved.state.settings,
      ssoDomains: resolved.domains,
      sso,
      ssoRequired: Boolean(
        connection && companySsoAvailable(configuration, connection) && connection.required,
      ),
      domainSsoRequired: Boolean(
        connection?.domainVerified && connection.required && connection.domainSsoRequired,
      ),
      ssoPolicy: ssoPolicy(configuration, organizationId),
      managementCallbackUrl: sso
        ? `${configuration.PLATFORM_URL}/api/auth/sso/callback/${sso.providerId}`
        : null,
      appCallbackUrl: appSignIn?.callbackUrl ?? appCallbackUrl(configuration, organizationId),
      directoryCallbackUrl: directoryCallbackUrl(configuration),
      directoryAccount: resolved.directoryAccount,
      error: resolved.errors.length ? resolved.errors.join(". ") : null,
      resolved,
    };
  };

  // The sign-in service confirms whether it applies the saved configuration. Asking it is a
  // separate request, so pages can show the settings before the answer arrives.
  const activationOf = async (
    resolved: Awaited<ReturnType<typeof prepareView>>["resolved"],
  ): Promise<z.infer<typeof activationStatus>> => {
    const current =
      appSignIn && resolved.revision
        ? await appSignIn.status(resolved.revision)
        : {
            revision: "",
            state: "waiting" as const,
            message:
              resolved.sso && !companySsoAvailable(configuration, resolved.sso)
                ? "Verify the company domain before publishing its app sign-in configuration."
                : "App sign-in has no publishable configuration.",
          };

    return resolved.revision && current.revision !== resolved.revision
      ? {
          revision: resolved.revision,
          state: "applying" as const,
          message: "The sign-in service is applying the configuration",
        }
      : current;
  };

  const overview = async (publish = false) => {
    const { resolved, ...view } = await prepareView(publish);

    return { view, resolved };
  };

  const inspect = async (publish = false) => {
    const { view, resolved } = await overview(publish);

    return { ...view, activation: await activationOf(resolved) };
  };

  const parseInput = (input: z.infer<typeof settingsInput>) => {
    const next = settingsInput.parse(input);

    if (
      next.sso?.appIdentityType === "entra" &&
      !z.uuid().safeParse(new URL(next.sso.issuer).pathname.match(/^\/([^/]+)\/v2\.0\/?$/)?.[1])
        .success
    )
      throw new InvalidOperation({
        code: "BAD_REQUEST",
        message: "Entra app claims require a tenant-specific Entra issuer",
      });

    return next;
  };

  const prepare = async (input: z.infer<typeof settingsInput>, userId?: string) => {
    const next = parseInput(input);

    if (!emailSignIn && !next.sso && (await readSsoProvider(database, organizationId))) {
      const [key] = userId
        ? await database
            .select({ id: passkey.id })
            .from(passkey)
            .where(eq(passkey.userId, userId))
            .limit(1)
        : [];

      if (!key)
        throw new InvalidOperation({
          code: "BAD_REQUEST",
          message:
            "Register a passkey on your account or enable sign-in codes before removing company SSO.",
        });
    }

    if (next.directory && !next.directory.clientSecret) {
      const [saved] = await database
        .select({ secret: organizationSettings.directorySecret })
        .from(organizationSettings)
        .where(eq(organizationSettings.organizationId, organizationId));

      if (!saved?.secret)
        throw new InvalidOperation({
          code: "BAD_REQUEST",
          message: "Enter the directory client secret",
        });
    }

    if (next.sso?.appIdentityType === "google" && next.sso.issuer !== "https://accounts.google.com")
      throw new InvalidOperation({
        code: "BAD_REQUEST",
        message: "Use https://accounts.google.com as the Google Workspace issuer",
      });

    const domains =
      next.sso?.domain === undefined
        ? (await readSsoDomains(database, organizationId)).map((entry) => entry.domain)
        : parseCompanyDomains(next.sso.domain);

    if (
      next.sso &&
      !domains.length &&
      (domainVerificationRequired || next.sso.appIdentityType === "google")
    )
      throw new InvalidOperation({
        code: "BAD_REQUEST",
        message: "Enter a company email domain",
      });

    // Rejects an invalid domain list before the connection itself is saved.
    if (next.sso?.domain !== undefined)
      await checkSsoDomainChange(
        database,
        organizationId,
        { replace: domains },
        next.sso.appIdentityType,
        domainVerificationRequired,
      );

    if (
      next.directory &&
      next.sso?.appIdentityType !== "entra" &&
      next.sso?.appIdentityType !== "google"
    )
      throw new InvalidOperation({
        code: "BAD_REQUEST",
        message: "The directory requires Microsoft Entra or Google Workspace app identity",
      });

    // Google signs people in with offline access each time, and keeps only so many of an
    // account's refresh tokens per client, so a shared client would end the directory's access.
    if (
      next.directory &&
      next.sso?.appIdentityType === "google" &&
      next.directory.clientId === next.sso.oidcConfig.clientId
    )
      throw new InvalidOperation({
        code: "BAD_REQUEST",
        message: "Use a separate OAuth client for the Google Workspace directory",
      });

    const fields =
      next.directoryFields ??
      (await readOrganizationSettings(database, organizationId)).directoryFields;

    // Graph selects a property and reads at most one value inside it.
    if (
      next.directory &&
      next.sso?.appIdentityType === "entra" &&
      fields.some(({ source }) => source.split(".").length > 2)
    )
      throw new InvalidOperation({
        code: "BAD_REQUEST",
        message: "A Microsoft Graph person field names a property and at most one value inside it",
      });

    const embedding =
      next.embeddingOrigins ??
      (await readOrganizationSettings(database, organizationId)).embeddingOrigins;

    if (embedding.length && next.sso?.appIdentityType !== "entra")
      throw new InvalidOperation({
        code: "BAD_REQUEST",
        message: "Embedding apps requires Microsoft Entra app identity",
      });

    return appSignIn
      ? appSignIn.plan(null)
      : {
          restartRequired: false,
          message:
            "Management sign-in will be updated. App sign-in is not connected to this installation.",
        };
  };

  const save = async (
    input: z.infer<typeof settingsInput>,
    credential?: OrganizationCredential,
  ) => {
    const next = parseInput(input);

    if (credential)
      await saveSsoProvider(
        database,
        organizationId,
        next.sso,
        credential,
        domainVerificationRequired,
      );
    else if (next.sso)
      throw new InvalidOperation({
        code: "FORBIDDEN",
        message: "Sign in before configuring the SSO provider",
      });
    await database.transaction(async (transaction) => {
      await lockSettings(transaction);

      const [current] = await transaction
        .select({
          directorySecret: organizationSettings.directorySecret,
          directoryGrant: organizationSettings.directoryGrant,
          settings: organizationSettings.settings,
        })
        .from(organizationSettings)
        .where(eq(organizationSettings.organizationId, organizationId));

      const directorySecret = !next.directory
        ? null
        : next.directory.clientSecret
          ? await encryption.encrypt(
              { kind: "directory-client-secret", organizationId },
              next.directory.clientSecret,
            )
          : current?.directorySecret;

      if (next.directory && !directorySecret)
        throw new InvalidOperation({
          code: "BAD_REQUEST",
          message: "Enter the directory client secret",
        });
      const directory = next.directory ? { clientId: next.directory.clientId } : null;

      // Google grants access to one client; another client or provider needs a new grant.
      const directoryGrant =
        next.sso?.appIdentityType === "google" &&
        directory?.clientId ===
          installationSettings.parse(current?.settings ?? {}).directory?.clientId
          ? (current?.directoryGrant ?? null)
          : null;

      await transaction
        .update(organizationSettings)
        .set({
          directorySecret: directorySecret ?? null,
          directoryGrant,
          ssoRequired: next.sso ? undefined : false,
          domainSsoRequired: next.sso ? undefined : false,
          settings: installationSettings.parse({
            directory,
            externallyManaged: next.externallyManaged,
            allowBrowserWorkers:
              next.allowBrowserWorkers ??
              installationSettings.parse(current?.settings ?? {}).allowBrowserWorkers,
            embeddingOrigins:
              next.embeddingOrigins ??
              installationSettings.parse(current?.settings ?? {}).embeddingOrigins,
            directoryFields:
              next.directoryFields ??
              installationSettings.parse(current?.settings ?? {}).directoryFields,
          }),
        })
        .where(eq(organizationSettings.organizationId, organizationId));
    });

    return inspect(true);
  };

  return {
    resolve,
    inspect,
    initialize: async (
      input: z.infer<typeof settingsInput>,
      credential?: OrganizationCredential,
    ) => {
      await prepare(input);

      return save(input, credential);
    },
    read: async (principal: Principal) => {
      requireAdmin(principal, organizationId);

      return inspect();
    },
    // The settings without their activation status, which needs the sign-in service.
    overview: async (principal: Principal) => {
      requireAdmin(principal, organizationId);

      return (await overview()).view;
    },
    activation: async (principal: Principal) => {
      requireAdmin(principal, organizationId);

      return activationOf((await overview()).resolved);
    },
    plan: async (principal: Principal, input: z.infer<typeof settingsInput>) => {
      requireAdmin(principal, organizationId);

      return prepare(input, principal.id);
    },
    update: async (
      principal: Principal,
      input: z.infer<typeof settingsUpdate>,
      browser: boolean,
      credential: OrganizationCredential,
    ) => {
      requireAdmin(principal, organizationId);
      await requireEditable(browser);
      const { acknowledgeRestart, ...next } = settingsUpdate.parse(input);
      const plan = await prepare(next, principal.id);

      if (plan.restartRequired && !acknowledgeRestart)
        throw new InvalidOperation({ code: "CONFLICT", message: plan.message });

      return save(next, credential);
    },
    setBrowserWorkers: async (principal: Principal, enabled: boolean, browser: boolean) => {
      requireAdmin(principal, organizationId);
      await database.transaction(async (transaction) => {
        await lockSettings(transaction);

        if (
          browser &&
          (await readOrganizationSettings(transaction, organizationId)).externallyManaged
        )
          throw new InvalidOperation({
            code: "FORBIDDEN",
            message: "Configuration is externally managed.",
          });
        await transaction
          .update(organizationSettings)
          .set({
            settings: sql`jsonb_set(${organizationSettings.settings}, '{allowBrowserWorkers}', to_jsonb(${enabled}::boolean))`,
          })
          .where(eq(organizationSettings.organizationId, organizationId));
      });

      return inspect(true);
    },
    setExternalManagement: async (principal: Principal, enabled: boolean) => {
      requireAdmin(principal, organizationId);
      await database.transaction(async (transaction) => {
        await lockSettings(transaction);
        await transaction
          .update(organizationSettings)
          .set({
            settings: sql`jsonb_set(${organizationSettings.settings}, '{externallyManaged}', to_jsonb(${enabled}::boolean))`,
          })
          .where(eq(organizationSettings.organizationId, organizationId));
      });

      return inspect();
    },
    domainVerification: async (principal: Principal) => {
      requireAdmin(principal, organizationId);

      const records = (await readSsoDomains(database, organizationId)).flatMap((entry) =>
        entry.record ? [{ domain: entry.domain, ...entry.record }] : [],
      );

      const [first] = records;

      if (!first)
        throw new InvalidOperation({
          code: "CONFLICT",
          message: "Every company email domain is verified",
        });

      return { name: first.name, type: first.type, value: first.value, records };
    },
    addDomain: async (principal: Principal, domain: string, browser: boolean) => {
      requireAdmin(principal, organizationId);
      await requireEditable(browser);
      await database.transaction(async (transaction) => {
        await lockSettings(transaction);

        if (
          (await readSsoDomains(transaction, organizationId)).some(
            (entry) => entry.domain === domain,
          )
        )
          throw new InvalidOperation({
            code: "CONFLICT",
            message: `${domain} is already a company email domain`,
          });
        await changeSsoDomains(
          transaction,
          organizationId,
          { add: [domain] },
          domainVerificationRequired,
        );
      });

      // Operator-trusted SSO admits a new domain without DNS proof, so publish it now.
      return inspect((await readSsoProvider(database, organizationId))?.required === true);
    },
    removeDomain: async (principal: Principal, domain: string, browser: boolean) => {
      requireAdmin(principal, organizationId);
      await requireEditable(browser);

      await database.transaction(async (transaction) => {
        await lockSettings(transaction);

        if (
          !(await readSsoDomains(transaction, organizationId)).some(
            (entry) => entry.domain === domain,
          )
        )
          throw new InvalidOperation({
            code: "NOT_FOUND",
            message: `${domain} is not a company email domain`,
          });
        await changeSsoDomains(
          transaction,
          organizationId,
          { remove: [domain] },
          domainVerificationRequired,
        );
      });

      // A removed domain must stop leading MCP sign-in to this organization.
      return inspect((await readSsoProvider(database, organizationId))?.required === true);
    },
    verifyDomain: async (principal: Principal, domain?: string) => {
      requireAdmin(principal, organizationId);
      const result = await verifySsoDomains(database, organizationId, domain);

      if (result.verified.length && (await readSsoProvider(database, organizationId))?.required)
        await inspect(true);

      if (result.missing.length)
        throw new InvalidOperation({
          code: "BAD_REQUEST",
          message: `No matching TXT record was found for ${result.missing.join(", ")}. DNS changes can take a while to appear; try again later.`,
        });

      return { success: true };
    },
    activateSso: async (principal: Principal) => {
      requireAdmin(principal, organizationId);
      await database.transaction(async (transaction) => {
        await lockSettings(transaction);
        const provider = await readSsoConfiguration(transaction, encryption, organizationId);

        if (!provider || !companySsoAvailable(configuration, provider))
          throw new InvalidOperation({
            code: "CONFLICT",
            message: "Verify the company domain before activating SSO",
          });

        // Required SSO denies email sessions, so an administrator whose account is not
        // linked to the provider would lose access to this organization.
        const [linked] = await transaction
          .select({ id: account.id })
          .from(account)
          .where(and(eq(account.userId, principal.id), eq(account.providerId, provider.providerId)))
          .limit(1);

        if (!linked)
          throw new InvalidOperation({
            code: "CONFLICT",
            message: "Sign in with company SSO once to link your account before activating it",
          });
        await transaction
          .update(organizationSettings)
          .set({ ssoRequired: true, domainSsoRequired: true })
          .where(eq(organizationSettings.organizationId, organizationId));
      });

      return inspect(true);
    },
    setDomainSso: async (principal: Principal, enabled: boolean, browser: boolean) => {
      requireAdmin(principal, organizationId);
      await requireEditable(browser);
      await database.transaction(async (transaction) => {
        await lockSettings(transaction);
        const provider = await readSsoProvider(transaction, organizationId);

        // Without DNS proof the organization does not own the addresses it would claim.
        if (enabled && !(provider?.required && provider.domainVerified))
          throw new InvalidOperation({
            code: "CONFLICT",
            message: "Activate company SSO with a verified domain first",
          });
        await transaction
          .update(organizationSettings)
          .set({ domainSsoRequired: enabled })
          .where(eq(organizationSettings.organizationId, organizationId));
      });

      return inspect();
    },
  };
};

export const createSettingsService = (
  configuration: Configuration,
  database: Database,
  encryption: SecretEncryption,
  appSignIn: (organizationId: string) => AppSignIn | null,
  emailSignIn = false,
  observation?: Observation,
) => {
  const signInEnabled = emailSignIn || configuration.LOGIN_CODE_DELIVERY === "console";

  const scoped = (organizationId: string) =>
    createOrganizationSettingsService(
      configuration,
      database,
      encryption,
      appSignIn(organizationId),
      organizationId,
      signInEnabled,
    );

  const installed = scoped(installationOrganizationId);

  return {
    resolve: (organizationId = installationOrganizationId) => scoped(organizationId).resolve(),
    // The edge holds the key that signs MCP CLI login codes; a hosted control plane does not.
    verifyCliLogin: async (organizationId: string, code: string) =>
      (await appSignIn(organizationId)?.verifyCliLogin(code)) ?? null,
    verifyManagement: async (organizationId: string, statement: string) =>
      (await appSignIn(organizationId)?.verifyManagement(statement)) ?? null,
    // The edge also holds the key with which the runtime signs app directory requests.
    verifyDirectory: async (organizationId: string, statement: string) =>
      (await appSignIn(organizationId)?.verifyDirectory(statement)) ?? null,
    // The runtime keeps MCP grants, so it lists and revokes a person's connections.
    mcpConnections: async (organizationId: string, person: McpPerson) =>
      (await appSignIn(organizationId)?.mcpConnections(person)) ?? [],
    disconnectMcp: async (organizationId: string, person: McpPerson, id: string) =>
      (await appSignIn(organizationId)?.disconnectMcp(person, id)) ?? false,

    inspect: installed.inspect,
    createOwner: async (input: z.infer<typeof setupOwner>, bootstrapPending = false) => {
      if (!bootstrapPending && (configuration.ARTIFACT_STORAGE_PROVIDER === "r2" || !signInEnabled))
        throw new InvalidOperation({
          code: "FORBIDDEN",
          message:
            configuration.ARTIFACT_STORAGE_PROVIDER === "r2"
              ? "Use the initialization command to create the hosted administrator"
              : "Configure email delivery or LOGIN_CODE_DELIVERY=console before interactive setup",
        });
      const owner = await createInstallationOwner(database, input, bootstrapPending, observation);

      // Setup turns on app sign-in for the installation and reports whether that worked.
      const activation = signInEnabled ? (await installed.inspect(true)).activation : null;

      return { owner, activation };
    },
    publish: (organizationId = installationOrganizationId) => scoped(organizationId).inspect(true),
    republish: async () => {
      for (const { organizationId } of await configuredAppSignInOrganizations(database)) {
        const result = await scoped(organizationId).inspect(true);

        if (result.error) throw new Error(result.error);
      }
    },
    initialize: (
      input: z.infer<typeof settingsInput>,
      organizationId = installationOrganizationId,
      credential?: OrganizationCredential,
    ) => scoped(organizationId).initialize(input, credential),
    read: (principal: Principal) => scoped(principal.application.organizationId).read(principal),
    overview: (principal: Principal) =>
      scoped(principal.application.organizationId).overview(principal),
    activation: (principal: Principal) =>
      scoped(principal.application.organizationId).activation(principal),
    plan: (principal: Principal, input: z.infer<typeof settingsInput>) =>
      scoped(principal.application.organizationId).plan(principal, input),
    update: (
      principal: Principal,
      input: z.infer<typeof settingsUpdate>,
      browser: boolean,
      credential: OrganizationCredential,
    ) => scoped(principal.application.organizationId).update(principal, input, browser, credential),
    setBrowserWorkers: (principal: Principal, enabled: boolean, browser: boolean) =>
      scoped(principal.application.organizationId).setBrowserWorkers(principal, enabled, browser),
    setExternalManagement: (principal: Principal, enabled: boolean) =>
      scoped(principal.application.organizationId).setExternalManagement(principal, enabled),
    domainVerification: (principal: Principal) =>
      scoped(principal.application.organizationId).domainVerification(principal),
    addDomain: (principal: Principal, domain: string, browser: boolean) =>
      scoped(principal.application.organizationId).addDomain(principal, domain, browser),
    removeDomain: (principal: Principal, domain: string, browser: boolean) =>
      scoped(principal.application.organizationId).removeDomain(principal, domain, browser),
    verifyDomain: (principal: Principal, domain?: string) =>
      scoped(principal.application.organizationId).verifyDomain(principal, domain),
    activateSso: (principal: Principal) =>
      scoped(principal.application.organizationId).activateSso(principal),
    setDomainSso: (principal: Principal, enabled: boolean, browser: boolean) =>
      scoped(principal.application.organizationId).setDomainSso(principal, enabled, browser),
  };
};

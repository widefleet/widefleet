import { installationSettings } from "@platform/contracts";
import {
  checkGoogleGroups,
  DirectoryError,
  exchangeGoogleCode,
  googleAccount,
  googleAuthorization,
} from "@platform/directory";
import { and, eq, sql } from "drizzle-orm";
import { base64url, decodeJwt } from "jose";
import { z } from "zod";
import type { Configuration } from "./config.ts";
import type { Database } from "./database.ts";
import { InvalidOperation } from "./errors.ts";
import type { Principal } from "./identity.ts";
import { organizationSettings } from "./schema.ts";
import type { SecretEncryption } from "./secret-encryption.ts";
import { readSsoConfiguration } from "./sso-settings.ts";

/** Where Google returns an administrator who connected the directory. */
export const directoryCallbackUrl = (configuration: Pick<Configuration, "PLATFORM_URL">) =>
  `${configuration.PLATFORM_URL}/directory/google`;

// Long enough to sign in and allow access at Google.
const stateLifetime = 10 * 60_000;

const pendingConnection = z.strictObject({
  userId: z.string().min(1),
  clientId: z.string().min(1),
  verifier: z.string().min(43),
  expiresAt: z.number().int(),
});

const connectionState = z.string().regex(/^[a-zA-Z0-9_-]{1,128}\..+$/);

const idTokenClaims = z.object({
  sub: z.string().min(1),
  email: z.email(),
  hd: z.string().optional(),
});

const requireAdmin = (principal: Principal, organizationId: string) => {
  if (!principal.application.admin || principal.application.organizationId !== organizationId)
    throw new InvalidOperation({
      code: "FORBIDDEN",
      message: "Organization administrator access is required",
    });
};

const failed = (cause: unknown): never => {
  if (cause instanceof DirectoryError)
    throw new InvalidOperation({ code: "BAD_REQUEST", message: cause.message });
  throw cause;
};

/**
 * Connects a Google Workspace directory: an administrator allows the organization's directory
 * client to read users and groups, and the directory keeps that access.
 */
export const createDirectoryConnection = (
  configuration: Pick<Configuration, "PLATFORM_URL">,
  database: Database,
  encryption: SecretEncryption,
  /** Publishes the organization's sign-in configuration, which carries the directory to apps. */
  publish: (organizationId: string) => Promise<void>,
  request: typeof fetch = fetch,
) => {
  const redirectUri = directoryCallbackUrl(configuration);

  const client = async (organizationId: string) => {
    const sso = await readSsoConfiguration(database, encryption, organizationId);

    const [stored] = await database
      .select({
        settings: organizationSettings.settings,
        secret: organizationSettings.directorySecret,
      })
      .from(organizationSettings)
      .where(eq(organizationSettings.organizationId, organizationId));

    const directory = installationSettings.parse(stored?.settings ?? {}).directory;

    if (sso?.appIdentityType !== "google" || !directory || !stored?.secret)
      throw new InvalidOperation({
        code: "CONFLICT",
        message: "Save a Google Workspace directory client in the company sign-in settings first",
      });

    return {
      domain: sso.domain ?? "",
      clientId: directory.clientId,
      clientSecret: await encryption.decrypt(
        { kind: "directory-client-secret", organizationId },
        stored.secret,
      ),
    };
  };

  return {
    /** Where the administrator allows access; Google then returns them to the callback. */
    start: async (principal: Principal) => {
      const { organizationId } = principal.application;
      requireAdmin(principal, organizationId);
      const { clientId, domain } = await client(organizationId);

      const verifier = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));

      const challenge = base64url.encode(
        new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
      );

      // The state names the organization and seals who started the connection, so only they can
      // complete it, and only once Google returns them within the lifetime.
      const sealed = await encryption.encrypt(
        { kind: "directory-connection", organizationId },
        JSON.stringify(
          pendingConnection.parse({
            userId: principal.id,
            clientId,
            verifier,
            expiresAt: Date.now() + stateLifetime,
          }),
        ),
      );

      return {
        url: googleAuthorization({
          clientId,
          redirectUri,
          domain,
          state: `${organizationId}.${sealed}`,
          challenge,
        }),
      };
    },
    /** The organization a returned state belongs to, read before its administrator is checked. */
    organizationOf: (state: string) => {
      const parsed = connectionState.safeParse(state);

      return parsed.success ? (parsed.data.split(".", 1)[0] ?? null) : null;
    },
    /** Keeps the access Google returned for the administrator who started the connection. */
    complete: async (principal: Principal, input: { state: string; code: string }) => {
      const { organizationId } = principal.application;
      requireAdmin(principal, organizationId);

      const prefix = `${organizationId}.`;

      const pending = input.state.startsWith(prefix)
        ? await encryption
            .decrypt(
              { kind: "directory-connection", organizationId },
              input.state.slice(prefix.length),
            )
            .then((value) => pendingConnection.safeParse(JSON.parse(value)).data)
            .catch(() => undefined)
        : undefined;

      if (!pending || pending.userId !== principal.id || pending.expiresAt < Date.now())
        throw new InvalidOperation({
          code: "BAD_REQUEST",
          message: "The connection request expired. Connect the directory again.",
        });

      const { domain, ...credentials } = await client(organizationId);

      // Access Google granted to one client cannot serve another one saved since.
      if (credentials.clientId !== pending.clientId)
        throw new InvalidOperation({
          code: "CONFLICT",
          message: "The directory client changed. Connect the directory again.",
        });

      const tokens = await exchangeGoogleCode(request, credentials, {
        code: input.code,
        verifier: pending.verifier,
        redirectUri,
      }).catch(failed);

      // The ID token comes straight from Google's token endpoint, so its claims need no signature check.
      const claims = idTokenClaims.parse(decodeJwt(tokens.id_token));

      if (claims.hd !== domain)
        throw new InvalidOperation({
          code: "BAD_REQUEST",
          message: `Connect with an administrator account of ${domain}.`,
        });

      const customerId = await googleAccount(request, tokens.access_token, claims).catch(failed);

      await checkGoogleGroups(request, tokens.access_token, {
        customerId,
        email: claims.email,
      }).catch(failed);

      const grant = await encryption.encrypt(
        { kind: "directory-grant", organizationId },
        JSON.stringify({
          refreshToken: tokens.refresh_token,
          account: claims.email,
          customerId,
          domain,
        }),
      );

      // A save during the visit to Google may have replaced the client; its grant stays cleared.
      const [stored] = await database
        .update(organizationSettings)
        .set({ directoryGrant: grant })
        .where(
          and(
            eq(organizationSettings.organizationId, organizationId),
            sql`${organizationSettings.settings} -> 'directory' ->> 'clientId' = ${pending.clientId}`,
          ),
        )
        .returning({ organizationId: organizationSettings.organizationId });

      if (!stored)
        throw new InvalidOperation({
          code: "CONFLICT",
          message: "The directory client changed. Connect the directory again.",
        });

      // Apps read the directory with the access the publication carries.
      await publish(organizationId);

      return { account: claims.email };
    },
  };
};

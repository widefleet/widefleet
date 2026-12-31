import { OAuthAuthorizationServer, OAuthError } from "@cloudflare/workers-oauth-provider";
import { companyCredential, companyOAuth } from "@platform/auth-proxy/company-oauth";
import { sessionVersion } from "@platform/auth-proxy/configuration";
import { issuer } from "@platform/auth-proxy/identity";
import { decodeMcpLogin, mcpLoginKey } from "@platform/auth-proxy/mcp-login";
import { mcpClaims, mcpScopes, organizationIdentifier } from "@platform/contracts";
import { base64url } from "jose";
import { z } from "zod";
import type { ParentEnvironment } from "./types.ts";
import {
  findMcpOrganization,
  findResourceOrganization,
  mcpResourceSlug,
  readMcpConfiguration,
} from "./mcp-organization.ts";
import { mcpGrantMarks, mcpOAuthStorage } from "./mcp-grants.ts";
import { appUserAnalytics } from "./app-user-analytics.ts";

export const mcpGrant = z.object({
  organizationId: organizationIdentifier,
  provider: z.enum(["google", "microsoft"]).optional(),
  credential: companyCredential,
});

// Scopes the library's grant owner to the company, including for providers that issue the
// same subject in more than one customer organization.
export const mcpGrantOwner = (organizationId: string, subject: string) =>
  base64url.encode(new TextEncoder().encode(JSON.stringify([organizationId, subject])));

export const mcpAccess = mcpClaims.shape.mcp.extend({
  version: z.string(),
  expiresAt: z.number(),
  provider: mcpGrant.shape.provider,
  // The company email, for the CLI and browser logins; apps receive the identity without it.
  email: z.email().nullable(),
});

export const readMcpLogin = async (environment: ParentEnvironment) => {
  const value = await environment.AUTH_CONFIG.get(mcpLoginKey);
  const location = readMcpConfiguration(environment);

  if (!value || !location) throw new Error("MCP sign-in is not configured");
  const configuration = await decodeMcpLogin(environment.WIDEFLEET_CONTROL_TOKEN, value);

  if (configuration.origin !== location.issuer)
    throw new Error("MCP sign-in belongs to another installation");

  return configuration;
};

export const readMcpOrganization = async (
  environment: ParentEnvironment,
  organizationId: string,
) => {
  const configuration = await findMcpOrganization(environment, organizationId);

  if (!configuration)
    throw new OAuthError("invalid_grant", {
      description: "Company authorization is no longer valid",
    });

  return configuration;
};

export const readMcpCompanyConfiguration = async (
  environment: ParentEnvironment,
  organizationId: string,
  provider?: "google" | "microsoft",
) => {
  // Earlier releases completed some grants through Widefleet-owned Google and
  // Microsoft registrations. Only the organization's registration is trusted now.
  if (provider)
    throw new OAuthError("invalid_grant", { description: "Company sign-in has changed" });

  return readMcpOrganization(environment, organizationId);
};

// Every MCP access token is bounded by the company authorization it carries.
const accessTokenTTL = 300;

// The library's default, named so a disconnect outlives every refresh token issued before it.
const refreshTokenTTL = 30 * 24 * 60 * 60;

// Grant marks outlive the grant by a day, for a refresh still in flight when one is written.
const markTTL = refreshTokenTTL + 24 * 60 * 60;

// A refresh that read the grant before a disconnect writes it and a new token back afterwards,
// so a disconnected grant stays refused by this marker instead of by its deleted records.
export const revokeMcpGrant = async (
  environment: ParentEnvironment,
  owner: string,
  grantId: string,
) => {
  await mcpGrantMarks(environment).put(owner, grantId, "revoked", "", markTTL);

  // The marker already ends access; records left behind expire with their grant.
  try {
    await mcpAuthorizationServer(environment).oauth.revokeGrant(grantId, owner);
  } catch (cause) {
    console.warn("Disconnected MCP grant records could not be deleted", cause);
  }
};

const grantSource = z.object({ version: z.string(), issuer: z.string() });

/**
 * The company sign-in a grant was last verified under. Grant props are encrypted with its tokens,
 * so each token request records it; older grants appear once their assistant refreshes.
 */
export const mcpGrantSource = async (
  environment: ParentEnvironment,
  owner: string,
  grantId: string,
) => {
  const stored = await mcpGrantMarks(environment).get(owner, grantId, "source");

  return stored === null ? null : grantSource.parse(JSON.parse(stored));
};

/** Records the company sign-in a grant was verified under, so it can be listed and revoked. */
export const recordMcpGrantSource = async (
  environment: ParentEnvironment,
  owner: string,
  grantId: string,
  source: z.infer<typeof grantSource>,
) => {
  const recorded = await mcpGrantSource(environment, owner, grantId);

  if (recorded?.version !== source.version || recorded.issuer !== source.issuer)
    await mcpGrantMarks(environment).put(owner, grantId, "source", JSON.stringify(source), markTTL);
};

export const mcpGrantRevoked = async (
  environment: ParentEnvironment,
  owner: string,
  grantId: string,
) => (await mcpGrantMarks(environment).get(owner, grantId, "revoked")) !== null;

export const mcpAuthorizationServer = (environment: ParentEnvironment) => {
  const location = readMcpConfiguration(environment);

  if (!location) throw new Error("MCP is not configured");

  // The OAuth library owns client:, grant:, token: and transaction keys. App
  // configuration uses organizations/ and apps/ in the same installed KV store.
  const storage = { OAUTH_KV: mcpOAuthStorage(environment) };

  const server = new OAuthAuthorizationServer({
    issuer: location.issuer,
    resources: [location.resource],
    // Each organization's own address is a resource too. Its tokens are issued only to the
    // organization it names; the token callback checks that on every grant.
    acceptsResource: (resource) => mcpResourceSlug(location, resource) !== null,
    defaultResource: location.resource,
    legacyGrantResource: location.resource,
    scopesSupported: mcpScopes,
    clientRegistrationEndpoint: "/oauth/register",
    // Clients that publish an HTTPS client ID (Claude Code, Claude) sign in without registering,
    // and the document at that URL supplies their name and optional logo.
    clientIdMetadataDocumentEnabled: true,
    allowTokenExchangeGrant: false,
    accessTokenTTL,
    refreshTokenTTL,
    tokenExchangeCallback: async ({ props, grantType, resource, userId, grantId }) => {
      if (await mcpGrantRevoked(environment, userId, grantId))
        throw new OAuthError("invalid_grant", { description: "This connection was disconnected" });
      const grant = mcpGrant.parse(props);
      const bound = await findResourceOrganization(environment, resource);

      if (bound !== undefined && bound?.organizationId !== grant.organizationId)
        throw new OAuthError("invalid_grant", {
          description: "This connection belongs to another organization",
        });

      const configuration = await readMcpCompanyConfiguration(
        environment,
        grant.organizationId,
        grant.provider,
      );

      if (grant.credential.version !== (await sessionVersion(configuration)))
        throw new OAuthError("invalid_grant", {
          description: "Company authorization is no longer valid",
        });
      let credential = grant.credential;
      let renewed = false;

      // Renew at the provider only when the verified authorization can no longer
      // cover a full access token. Clients that refresh early receive a token from
      // the authorization they already have.
      if (
        grantType === "refresh_token" &&
        credential.authorization.expiresAt - Date.now() < accessTokenTTL * 1000
      ) {
        const renewal = await (await companyOAuth(configuration)).renew(credential);

        if (renewal.status === "unavailable")
          throw new OAuthError("temporarily_unavailable", {
            description: "Company sign-in is temporarily unavailable",
            statusCode: 503,
            retryProps: renewal.credential
              ? { ...grant, credential: renewal.credential }
              : undefined,
          });

        if (renewal.status !== "renewed")
          throw new OAuthError("invalid_grant", {
            description:
              renewal.status === "denied"
                ? "Company access was denied"
                : "Company authorization is no longer valid",
          });
        credential = renewal.credential;
        renewed = true;
      }

      const ttl = Math.min(
        accessTokenTTL,
        Math.floor((credential.authorization.expiresAt - Date.now()) / 1000),
      );

      // KV expiration has a 60-second minimum. Never extend the verified identity
      // to satisfy it. Only a provider authorization that is already this short
      // when verified reaches this point.
      if (ttl < 60)
        throw new OAuthError("invalid_grant", {
          description: "Company authorization is no longer valid",
        });
      const identity = credential.authorization.identity;

      await recordMcpGrantSource(environment, userId, grantId, {
        version: credential.version,
        issuer: issuer(configuration.provider),
      });

      // Like app sessions, only a sign-in or a renewal at the provider proves the
      // identity again; tokens from an existing authorization are not activity.
      if (renewed || grantType !== "refresh_token")
        appUserAnalytics(environment)?.({
          trigger: renewed ? "mcp_renewal" : "mcp_sign_in",
          organizationId: grant.organizationId,
          issuer: issuer(configuration.provider),
          identity,
        });

      const result = {
        newProps: { ...grant, credential },
        accessTokenProps: mcpAccess.parse({
          organizationId: grant.organizationId,
          provider: grant.provider,
          identity: {
            issuer: issuer(configuration.provider),
            subject: identity.id,
            name: identity.name,
            groups: identity.groups,
          },
          version: credential.version,
          expiresAt: credential.authorization.expiresAt,
          email: identity.email,
        }),
        accessTokenTTL: ttl,
      };

      return credential.refreshToken ? result : { ...result, refreshTokenTTL: 0 };
    },
  });

  return { server, storage, oauth: server.getOAuthApi(storage), ...location };
};

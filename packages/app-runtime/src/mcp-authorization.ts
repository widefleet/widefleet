import { authRoute, authRouteKey } from "@platform/auth-proxy/publication";
import { sessionVersion } from "@platform/auth-proxy/configuration";
import { mcpClaims } from "@platform/contracts";
import type { z } from "zod";
import type { ParentEnvironment } from "./types.ts";
import { entraClaims, isEntraToken } from "./mcp-entra.ts";
import { findMcpOrganization } from "./mcp-organization.ts";
import {
  mcpAccess,
  mcpAuthorizationServer,
  mcpGrantRevoked,
  readMcpCompanyConfiguration,
} from "./mcp-oauth.ts";

/** Verifies a Widefleet MCP token issued for the MCP resource that receives it. */
export const verifyMcpToken = async (
  environment: ParentEnvironment,
  token: string,
  resource: string,
) => (await verifyMcpAccess(environment, token, resource)).claims;

/** The verified token's claims with the company email and authorization it was issued for. */
export const verifyMcpAccess = async (
  environment: ParentEnvironment,
  token: string,
  resource: string,
) => {
  const { server, storage } = mcpAuthorizationServer(environment);
  const verified = await server.validateToken<unknown>(resource, token, storage);

  if (!verified || !verified.scope.includes("mcp:services")) throw new Error("Invalid MCP token");

  // Tokens read `{owner}:{grantId}:{secret}`.
  if (await mcpGrantRevoked(environment, verified.userId, token.split(":")[1] ?? ""))
    throw new Error("Invalid MCP token");
  const access = mcpAccess.parse(verified.props);

  const configuration = await readMcpCompanyConfiguration(
    environment,
    access.organizationId,
    access.provider,
  );

  if (access.version !== (await sessionVersion(configuration)) || access.expiresAt <= Date.now())
    throw new Error("Company authorization expired");

  const claims = mcpClaims.parse({
    sub: verified.userId,
    scope: verified.scope.join(" "),
    exp: Math.min(verified.expiresAt, Math.floor(access.expiresAt / 1000)),
    mcp: {
      organizationId: access.organizationId,
      identity: access.identity,
    },
  });

  // The company authorization behind the token, for sessions that end with it.
  return {
    claims,
    email: access.email,
    authorization: { version: access.version, expiresAt: access.expiresAt },
    configuration,
  };
};

/**
 * Verifies the request's credential for the MCP tools: a Widefleet MCP token, or an Entra token
 * with the organization in `X-Widefleet-Organization`. Widefleet tokens are checked again on
 * every use so a changed company policy applies at once; an Entra token is checked once per
 * request, since each check exchanges it with Microsoft.
 */
export const mcpCredential = (environment: ParentEnvironment, request: Request, resource: string) =>
  mcpCredentialFor(
    environment,
    request.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1] ?? "",
    request.headers.get("x-widefleet-organization"),
    resource,
  );

/** The same credential from its parts, for a run that outlives the request. */
export const mcpCredentialFor = (
  environment: ParentEnvironment,
  token: string,
  organizationId: string | null,
  // The MCP resource the request addressed; Widefleet tokens serve only the one they name.
  resource: string,
  // Claims a request already verified. A company token is exchanged once per request.
  claims?: z.infer<typeof mcpClaims>,
) => {
  if (!organizationId || !isEntraToken(token))
    return {
      token,
      organizationId,
      resource,
      verify: () => verifyMcpToken(environment, token, resource),
    };

  const verified = claims
    ? Promise.resolve(claims)
    : findMcpOrganization(environment, organizationId).then((configuration) => {
        if (!configuration) throw new Error("Organization unavailable");

        return entraClaims(configuration, token);
      });

  // A run can outlive the token it started with; every use checks that it is still valid.
  const verify = async () => {
    const current = await verified;

    if (current.exp * 1000 <= Date.now()) throw new Error("The Microsoft sign-in expired");

    return current;
  };

  return { token, organizationId, resource, verify };
};

export type McpCredential = ReturnType<typeof mcpCredentialFor>;

export const serviceRoute = async (environment: ParentEnvironment, hostname: string) => {
  const stored = await environment.AUTH_CONFIG.get(authRouteKey(hostname));

  return stored ? authRoute.parse(JSON.parse(stored)) : null;
};

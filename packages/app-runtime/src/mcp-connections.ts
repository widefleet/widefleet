import { authControlPath } from "@platform/auth-proxy/publication";
import { sessionVersion } from "@platform/auth-proxy/configuration";
import {
  assistantConnection,
  assistantConnectionInput,
  organizationIdentifier,
} from "@platform/contracts";
import type { GrantSummary } from "@cloudflare/workers-oauth-provider";
import { z } from "zod";
import { installedMcpOrganization, readMcpConfiguration } from "./mcp-organization.ts";
import { mcpOAuthStorage } from "./mcp-grants.ts";
import {
  mcpAuthorizationServer,
  mcpGrantOwner,
  mcpGrantRevoked,
  mcpGrantSource,
  revokeMcpGrant,
} from "./mcp-oauth.ts";
import type { ParentEnvironment } from "./types.ts";

export const mcpConnectionsPath = `${authControlPath}/mcp/connections`;

// The control plane resolved the subject under this issuer; another provider's subject is
// someone else, even while this runtime still has the previous sign-in installed.
const person = z.strictObject({
  organizationId: organizationIdentifier,
  subject: z.string().min(1),
  issuer: z.string().min(1),
});

/**
 * The MCP clients a person connected in an organization, which the control plane lists and
 * disconnects for them. Grants are kept here, so the control plane asks instead of copying them.
 */
export const manageMcpConnections = async (request: Request, environment: ParentEnvironment) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const path = new URL(request.url).pathname;
  const disconnect = path === `${mcpConnectionsPath}/disconnect`;

  if (path !== mcpConnectionsPath && !disconnect) return new Response(null, { status: 404 });

  // A runtime without an MCP address has no MCP connections.
  if (!readMcpConfiguration(environment))
    return Response.json(disconnect ? { disconnected: false } : { connections: [] });
  const { oauth } = mcpAuthorizationServer(environment);
  const input = person.extend(assistantConnectionInput.partial().shape).parse(await request.json());
  const owner = mcpGrantOwner(input.organizationId, input.subject);
  // A suspended organization's people still see and disconnect their assistants.
  const configuration = await installedMcpOrganization(environment, input.organizationId);
  const version = configuration ? await sessionVersion(configuration) : undefined;

  // Grants from a replaced company sign-in no longer work, and their subject may name someone else.
  const current = async (grantId: string) => {
    const source = await mcpGrantSource(environment, owner, grantId);

    return (
      version !== undefined &&
      source?.version === version &&
      source.issuer === input.issuer &&
      !(await mcpGrantRevoked(environment, owner, grantId))
    );
  };

  if (disconnect) {
    const id = assistantConnectionInput.shape.id.parse(input.id);

    // The grant is looked up under this person's owner key, so only their own can be revoked.
    const connected =
      (await mcpOAuthStorage(environment).get(`grant:${owner}:${id}`)) !== null &&
      (await current(id));

    if (connected) await revokeMcpGrant(environment, owner, id);

    return Response.json({ disconnected: connected });
  }

  const grants: GrantSummary[] = [];
  let cursor: string | undefined;

  do {
    const page = await oauth.listUserGrants(owner, cursor === undefined ? {} : { cursor });
    grants.push(...page.items);
    cursor = page.cursor;
  } while (cursor);

  const connections = await Promise.all(
    grants.map(async (grant) =>
      (grant.expiresAt === undefined || grant.expiresAt * 1000 > Date.now()) &&
      (await current(grant.id))
        ? [
            assistantConnection.parse({
              id: grant.id,
              client: (await oauth.lookupClient(grant.clientId))?.clientName ?? null,
              connectedAt: new Date(grant.createdAt * 1000).toISOString(),
            }),
          ]
        : [],
    ),
  );

  return Response.json(
    { connections: connections.flat() },
    { headers: { "cache-control": "no-store" } },
  );
};

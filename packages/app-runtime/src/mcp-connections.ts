import { authControlPath } from "@platform/auth-proxy/publication";
import { sessionVersion } from "@platform/auth-proxy/configuration";
import { assistantConnection, organizationIdentifier } from "@platform/contracts";
import type { GrantSummary } from "@cloudflare/workers-oauth-provider";
import { z } from "zod";
import { findMcpOrganization } from "./mcp-organization.ts";
import {
  mcpAuthorizationServer,
  mcpGrantOwner,
  mcpGrantRevoked,
  revokeMcpGrant,
} from "./mcp-oauth.ts";
import type { ParentEnvironment } from "./types.ts";

const grantVersion = z.object({ version: z.string().optional() });

export const mcpConnectionsPath = `${authControlPath}/mcp/connections`;

const person = z.strictObject({
  organizationId: organizationIdentifier,
  subject: z.string().min(1),
});

/**
 * The MCP clients a person connected in an organization, which the control plane lists and
 * disconnects for them. Grants are kept here, so the control plane asks instead of copying them.
 */
export const manageMcpConnections = async (request: Request, environment: ParentEnvironment) => {
  const { oauth } = mcpAuthorizationServer(environment);

  if (request.method !== "POST") return new Response(null, { status: 405 });
  const path = new URL(request.url).pathname;

  if (path === mcpConnectionsPath) {
    const input = person.parse(await request.json());
    const owner = mcpGrantOwner(input.organizationId, input.subject);
    const configuration = await findMcpOrganization(environment, input.organizationId);
    const version = configuration ? await sessionVersion(configuration) : undefined;
    const grants: GrantSummary[] = [];
    let cursor: string | undefined;

    do {
      const page = await oauth.listUserGrants(owner, cursor === undefined ? {} : { cursor });
      grants.push(...page.items);
      cursor = page.cursor;
    } while (cursor);

    const connections = await Promise.all(
      grants.map(async (grant) =>
        version !== undefined &&
        (grant.expiresAt === undefined || grant.expiresAt * 1000 > Date.now()) &&
        // Grants from a replaced company sign-in no longer work, and their subject may now name
        // someone else. Grants from before the version was recorded are still listed.
        (grantVersion.parse(grant.metadata).version ?? version) === version &&
        !(await mcpGrantRevoked(environment, owner, grant.id))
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
  }

  if (path === `${mcpConnectionsPath}/disconnect`) {
    const input = person.extend({ id: z.string().min(1) }).parse(await request.json());
    // The grant is looked up under this person's owner key, so only their own can be revoked.
    await revokeMcpGrant(environment, mcpGrantOwner(input.organizationId, input.subject), input.id);

    return new Response(null, { status: 204 });
  }

  return new Response(null, { status: 404 });
};

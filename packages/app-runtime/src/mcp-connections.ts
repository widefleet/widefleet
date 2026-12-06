import { authControlPath } from "@platform/auth-proxy/publication";
import { mcpConnection } from "@platform/auth-proxy/mcp-connections";
import { organizationIdentifier } from "@platform/contracts";
import type { GrantSummary } from "@cloudflare/workers-oauth-provider";
import { z } from "zod";
import { mcpAuthorizationServer, mcpGrantOwner } from "./mcp-oauth.ts";
import type { ParentEnvironment } from "./types.ts";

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
    const grants: GrantSummary[] = [];
    let cursor: string | undefined;

    do {
      const page = await oauth.listUserGrants(owner, cursor === undefined ? {} : { cursor });
      grants.push(...page.items);
      cursor = page.cursor;
    } while (cursor);

    const connections = await Promise.all(
      grants.map(async (grant) =>
        mcpConnection.parse({
          id: grant.id,
          client: (await oauth.lookupClient(grant.clientId))?.clientName ?? null,
          connectedAt: grant.createdAt * 1000,
        }),
      ),
    );

    return Response.json({ connections }, { headers: { "cache-control": "no-store" } });
  }

  if (path === `${mcpConnectionsPath}/disconnect`) {
    const input = person.extend({ id: z.string().min(1) }).parse(await request.json());
    // The grant is looked up under this person's owner key, so only their own can be revoked.
    await oauth.revokeGrant(input.id, mcpGrantOwner(input.organizationId, input.subject));

    return new Response(null, { status: 204 });
  }

  return new Response(null, { status: 404 });
};

import { organizationIdentifier } from "@platform/contracts";
import { z } from "zod";
import { signMcpStatement, verifyMcpStatement } from "./mcp-cli-login.ts";

// Long enough for one management call, which the MCP server signs right before it.
const lifetime = 60_000;

/**
 * Says that the MCP server's current authorization belongs to this person in this
 * organization. The control plane acts as the matching account, and asks the edge to verify it.
 */
export const mcpManagement = z.strictObject({
  purpose: z.literal("widefleet-mcp-management/v1"),
  organizationId: organizationIdentifier,
  issuer: z.url(),
  subject: z.string().min(1),
  expiresAt: z.number().int(),
});

export const signMcpManagement = (
  secret: string,
  caller: Pick<z.infer<typeof mcpManagement>, "organizationId" | "issuer" | "subject">,
  // The MCP authorization's own expiry; a statement never outlives it.
  authorizedUntil: number,
) =>
  signMcpStatement(
    secret,
    mcpManagement.parse({
      purpose: "widefleet-mcp-management/v1",
      ...caller,
      expiresAt: Math.min(Date.now() + lifetime, authorizedUntil),
    }),
  );

export const verifyMcpManagement = (secret: string, value: string) =>
  verifyMcpStatement(secret, value, mcpManagement);

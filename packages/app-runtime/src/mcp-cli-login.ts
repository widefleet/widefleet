import { mcpCliLoginLifetime, signMcpCliLogin } from "@platform/auth-proxy/mcp-cli-login";
import type { ParentEnvironment } from "./types.ts";
import { verifyMcpAccess } from "./mcp-authorization.ts";
import { readMcpLogin } from "./mcp-oauth.ts";

export const createMcpCliLogin = async (
  environment: ParentEnvironment,
  token: string,
  resource: string,
) => {
  // Recheck the company authorization: a long MCP session must not mint codes after revocation.
  const { claims, email } = await verifyMcpAccess(environment, token, resource);

  if (!email)
    throw new Error(
      "This connection's token predates the CLI login. Run cli_login again in a few minutes.",
    );
  const { platformUrl } = await readMcpLogin(environment);

  // Management keys company accounts by the app identity's subject.
  const code = await signMcpCliLogin(environment.WIDEFLEET_CONTROL_TOKEN, {
    organizationId: claims.mcp.organizationId,
    issuer: claims.mcp.identity.issuer,
    subject: claims.mcp.identity.subject,
    email,
    name: claims.mcp.identity.name,
  });

  return {
    command: `widefleet login --url ${platformUrl} --code ${code}`,
    expiresInSeconds: mcpCliLoginLifetime / 1000,
    note: "Run the command once before it expires. The code works only once; call cli_login again for a new one.",
  };
};

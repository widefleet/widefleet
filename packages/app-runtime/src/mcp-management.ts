import { mcpManagementAnswer, signMcpManagement } from "@platform/auth-proxy/mcp-management";
import { type InputResponse, type mcpClaims, serviceDocumentation } from "@platform/contracts";
import { z } from "zod";
import { readMcpLogin } from "./mcp-oauth.ts";
import type { ParentEnvironment } from "./types.ts";

// The control plane serves management as one more service, at its own hostname,
// with the methods of the CLI that work without a shell.
const managementError = z.object({ message: z.string() });

/** The control plane's hostname and URL, under which MCP clients find management. */
export const managementService = async (environment: ParentEnvironment) => {
  const { platformUrl } = await readMcpLogin(environment);

  return { hostname: new URL(platformUrl).hostname, platformUrl };
};

const request = async (
  environment: ParentEnvironment,
  claims: z.infer<typeof mcpClaims>,
  path: string,
  body?: string,
  answered: string | null = null,
) => {
  const { platformUrl } = await managementService(environment);

  const statement = await signMcpManagement(
    environment.WIDEFLEET_CONTROL_TOKEN,
    {
      organizationId: claims.mcp.organizationId,
      issuer: claims.mcp.identity.issuer,
      subject: claims.mcp.identity.subject,
    },
    claims.exp * 1000,
    answered,
  );

  const headers = new Headers({ authorization: `Bearer ${statement}` });

  if (body !== undefined) headers.set("content-type", "application/json");

  const response = await fetch(`${platformUrl}/api/v1/mcp${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body ?? null,
    // As long as the CLI waits for a template install, the slowest method.
    signal: AbortSignal.timeout(600_000),
  });

  if (!response.ok) {
    const failure = managementError.safeParse(await response.json().catch(() => null));

    throw new Error(
      failure.data?.message ?? `Widefleet management returned HTTP ${response.status}`,
    );
  }

  return z.json().parse(await response.json());
};

/** The management methods; fails for people without a Widefleet account in the organization. */
export const readManagementDocumentation = async (
  environment: ParentEnvironment,
  claims: z.infer<typeof mcpClaims>,
) => serviceDocumentation.parse(await request(environment, claims, ""));

/**
 * Calls a management method. `answers` are the person's checked answers to the question the
 * same call returned; the statement then names this exact call as answered.
 */
export const callManagement = async (
  environment: ParentEnvironment,
  claims: z.infer<typeof mcpClaims>,
  method: string,
  args: z.infer<ReturnType<typeof z.json>>[],
  answers?: Record<string, InputResponse>,
) => {
  if (args.length > 1) throw new Error("Management methods take one input object");

  const body = JSON.stringify(
    answers === undefined ? { input: args[0] } : { input: args[0], answers },
  );

  return request(
    environment,
    claims,
    `/${encodeURIComponent(method)}`,
    body,
    answers === undefined ? null : await mcpManagementAnswer(method, body),
  );
};

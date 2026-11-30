import { readAuthConfiguration } from "@platform/auth-proxy/worker";
import type { ParentEnvironment } from "./types.ts";
import { readOrganizationAvailability } from "./availability.ts";

export const readMcpConfiguration = (environment: ParentEnvironment) => {
  if (!environment.WIDEFLEET_MCP_ORIGIN) return null;
  const url = new URL(environment.WIDEFLEET_MCP_ORIGIN);

  if (
    url.protocol !== "https:" ||
    url.href !== `${url.origin}/` ||
    !url.hostname.startsWith("mcp.")
  )
    throw new Error("MCP requires its configured HTTPS origin");

  return { issuer: url.origin, resource: `${url.origin}/mcp` };
};

export const findMcpOrganization = async (
  environment: ParentEnvironment,
  organizationId: string,
) => {
  const installed = await readAuthConfiguration(environment, organizationId);
  const location = readMcpConfiguration(environment);

  if (!installed || !location) return null;
  const origin = new URL(installed.configuration.redirectUrl);
  origin.hostname = `mcp.${installed.configuration.domain}`;

  if (origin.origin !== location.issuer) return null;
  const availability = await readOrganizationAvailability(environment, organizationId);

  if (availability === null) throw new Error("Organization availability could not be read");

  return availability.blocked ? null : installed.configuration;
};

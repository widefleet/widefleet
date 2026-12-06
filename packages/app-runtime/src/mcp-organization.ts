import { readAuthConfiguration } from "@platform/auth-proxy/worker";
import { mcpSlugKey } from "@platform/auth-proxy/mcp-login";
import { mcpHostnames, organizationSlug } from "@platform/contracts";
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

  // Each further hostname serves `/mcp` as one organization's address, under its own name.
  const hostnames = new Map(
    Object.entries(mcpHostnames.parse(JSON.parse(environment.WIDEFLEET_MCP_HOSTNAMES ?? "{}"))).map(
      ([hostname, slug]) => [`https://${hostname}`, slug],
    ),
  );

  return { issuer: url.origin, resource: `${url.origin}/mcp`, hostnames };
};

type McpLocation = NonNullable<ReturnType<typeof readMcpConfiguration>>;

/**
 * The slug an organization's own MCP address names, such as `acme` for `/mcp/acme`, or null
 * for the installation's shared address and anything else. Signing in through an
 * organization's address skips choosing the organization, and its tokens serve only there.
 */
export const mcpResourceSlug = (location: McpLocation, resource: string) => {
  // Only the exact address the hostname's metadata names; the token's audience keeps this value.
  const origin = URL.parse(resource)?.origin;

  const named =
    origin && resource === `${origin}/mcp` && origin !== location.issuer
      ? location.hostnames.get(origin)
      : undefined;

  if (named) return named;

  if (!resource.startsWith(`${location.resource}/`)) return null;
  const slug = organizationSlug.safeParse(resource.slice(location.resource.length + 1));

  return slug.success ? slug.data : null;
};

/** The MCP resource a request's path addresses, with the metadata path that describes it. */
export const mcpResourcePath = (location: McpLocation, url: URL) => {
  if (url.origin !== location.issuer && !location.hostnames.has(url.origin)) return null;
  const metadataPrefix = "/.well-known/oauth-protected-resource";
  const metadata = url.pathname.startsWith(`${metadataPrefix}/`);
  const resource = `${url.origin}${metadata ? url.pathname.slice(metadataPrefix.length) : url.pathname}`;

  if (resource !== location.resource && mcpResourceSlug(location, resource) === null) return null;

  return { resource, metadata };
};

/** The organization's sign-in this runtime's MCP serves, whether or not it may run now. */
export const installedMcpOrganization = async (
  environment: ParentEnvironment,
  organizationId: string,
) => {
  const installed = await readAuthConfiguration(environment, organizationId);
  const location = readMcpConfiguration(environment);

  if (!installed || !location) return null;
  const origin = new URL(installed.configuration.redirectUrl);
  origin.hostname = `mcp.${installed.configuration.domain}`;

  return origin.origin === location.issuer ? installed.configuration : null;
};

export const findMcpOrganization = async (
  environment: ParentEnvironment,
  organizationId: string,
) => {
  const installed = await installedMcpOrganization(environment, organizationId);

  if (!installed) return null;
  const availability = await readOrganizationAvailability(environment, organizationId);

  if (availability === null) throw new Error("Organization availability could not be read");

  return availability.blocked ? null : installed;
};

/**
 * The organization an MCP resource belongs to: undefined for the shared address, null when
 * no available organization has the slug it names.
 */
export const findResourceOrganization = async (
  environment: ParentEnvironment,
  resource: string,
) => {
  const location = readMcpConfiguration(environment);
  const slug = location ? mcpResourceSlug(location, resource) : null;

  if (slug === null) return undefined;
  const organizationId = await environment.AUTH_CONFIG.get(mcpSlugKey(slug));
  const current = organizationId ? await findMcpOrganization(environment, organizationId) : null;

  // The index can lag a deleted organization whose slug another one took.
  return current?.organizationSlug === slug ? { ...current, organizationSlug: slug } : null;
};

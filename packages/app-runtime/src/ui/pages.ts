export type McpPage =
  | {
      kind: "connect";
      handle: string;
      authorize: string;
      clientName: string;
      redirectHost: string;
      redirectIsLoopback: boolean;
      clientLogo: string | undefined;
      /** The host a Client ID Metadata Document client's metadata was fetched from. */
      clientHost: string | undefined;
      accounts: { organizationId: string; organizationName: string; name: string }[];
      organizations: { id: string; name: string }[];
    }
  | {
      // Connecting through an organization's own MCP address, which names the organization.
      kind: "organization";
      handle: string;
      clientName: string;
      redirectHost: string;
      redirectIsLoopback: boolean;
      clientLogo: string | undefined;
      /** The host a Client ID Metadata Document client's metadata was fetched from. */
      clientHost: string | undefined;
      organizationName: string;
      providerLabel: string;
    }
  | { kind: "unavailable"; handle: string; authorize: string; email: string }
  | { kind: "error"; message: string };

/**
 * The client's self-declared `logo_uri`, if a browser should load it from this page.
 * Only https, and never an IP literal or single-label name, so the page can't make the
 * visitor's browser probe their own network.
 */
// shortcut: no DNS lookup, so a public name pointing at a private address still passes; browsers' Private Network Access blocks most of those.
export const usableLogo = (uri: string | undefined) => {
  if (!uri?.startsWith("https://") || uri.length > 2048) return undefined;
  // A trailing dot names the same host: "printer.local." is "printer.local".
  const hostname = new URL(uri).hostname.replace(/\.$/, "");

  const internal =
    !hostname.includes(".") ||
    hostname.startsWith("[") ||
    /^[\d.]+$/.test(hostname) ||
    /(^|\.)(local|localhost|internal|lan|home\.arpa)$/.test(hostname);

  return internal ? undefined : uri;
};

/**
 * The client's own logo, or else the touch icon of the host its metadata document came from,
 * as PostHog does. Only that fallback is tied to the host; an explicit logo_uri can point anywhere.
 */
export const clientLogo = (logoUri: string | undefined, clientHost: string | undefined) =>
  usableLogo(logoUri) ??
  (clientHost ? usableLogo(`https://${clientHost}/apple-touch-icon.png`) : undefined);

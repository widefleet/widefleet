import { organizationIdentifier } from "@platform/contracts";
import { z } from "zod";
import { cookiePrefix } from "./authentication.ts";
import { sessionVersion, type AuthConfiguration } from "./configuration.ts";
import { proxyIdentity } from "./identity.ts";
import { signMcpStatement, verifyMcpStatement } from "./mcp-cli-login.ts";
import { openSession, sealSession, type SessionCookie } from "./session-cookie.ts";

// An agent signs a browser it controls in to one app as the person it acts for. Widefleet
// MCP verifies the person and their access and records a pending login; the link it returns
// opens the app's host once, which exchanges the login for a session on that host only.

export const browserLoginPath = "/oauth2/browser-login";

/** Long enough to open the link in a browser, short enough that a copied link is useless. */
export const browserLoginLifetime = 120_000;

// The link carries the login's ID signed with the key the MCP server shares with the edge, so
// only issued, unexpired links reach the store that holds the login.
const browserLoginCode = z.strictObject({
  purpose: z.literal("widefleet-browser-login/v1"),
  id: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  organizationId: organizationIdentifier,
  expiresAt: z.number().int(),
});

export const signBrowserLogin = (secret: string, id: string, organizationId: string) =>
  signMcpStatement(
    secret,
    browserLoginCode.parse({
      purpose: "widefleet-browser-login/v1",
      id,
      organizationId,
      expiresAt: Date.now() + browserLoginLifetime,
    }),
  );

export const verifyBrowserLogin = (secret: string, code: string) =>
  verifyMcpStatement(secret, code, browserLoginCode);

export const browserLogin = z.strictObject({
  organizationId: organizationIdentifier,
  hostname: z.string().min(1),
  // Where the browser continues on the app's host: a path with its query and fragment.
  path: z.string().startsWith("/"),
  identity: proxyIdentity,
  // The sign-in configuration the identity was verified with.
  version: z.string(),
  // When the person's company authorization expires; the session ends with it.
  expiresAt: z.number().int(),
});

export type BrowserLogin = z.infer<typeof browserLogin>;

// Host-only, so the session reaches no other app of the organization. Sibling hosts
// cannot set `__Host-` cookies, and the proxy strips company cookies before the app.
const browserCookie = (configuration: AuthConfiguration, origin: string): SessionCookie => ({
  name: `__Host-${cookiePrefix(configuration)}.browser_session`,
  purpose: "widefleet browser login session",
  issuer: origin,
  audience: configuration.organizationId,
  attributes: (maxAge) => `Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Lax`,
});

/** The browser session's cookies for a login redeemed on `url`'s host, or null if it does not apply there. */
export const signInBrowser = async (
  configuration: AuthConfiguration,
  login: BrowserLogin,
  url: URL,
  headers: Headers,
) => {
  if (
    login.organizationId !== configuration.organizationId ||
    login.hostname !== url.hostname ||
    login.expiresAt <= Date.now() ||
    login.version !== (await sessionVersion(configuration))
  )
    return null;
  // Appended rather than resolved: a path such as `//reports` stays a path on this host.
  const target = new URL(`${url.origin}${login.path}`);

  if (target.origin !== url.origin) return null;

  return {
    target,
    cookies: await sealSession(
      configuration,
      browserCookie(configuration, url.origin),
      login.identity,
      login.expiresAt,
      headers,
    ),
  };
};

export const browserIdentity = (configuration: AuthConfiguration, url: URL, headers: Headers) =>
  openSession(configuration, browserCookie(configuration, url.origin), headers);

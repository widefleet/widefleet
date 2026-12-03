import {
  browserLoginLifetime,
  browserLoginPath,
  signBrowserLogin,
} from "@platform/auth-proxy/browser-login";
import { proxyIdentity } from "@platform/auth-proxy/identity";
import { hasAppAccess } from "@platform/contracts";
import { base64url } from "jose";
import { recordBrowserLogin } from "./browser-logins.ts";
import { serviceRoute, verifyMcpAccess } from "./mcp-authorization.ts";
import type { ParentEnvironment } from "./types.ts";

// Signs a browser the agent controls in to one app as the person the MCP connection
// belongs to, with the identity and groups their company sign-in verified.
export const createMcpBrowserLogin = async (
  environment: ParentEnvironment,
  token: string,
  resource: string,
  address: string,
) => {
  // Recheck the company authorization: a long MCP session must not sign in browsers after revocation.
  const { claims, email, authorization, configuration } = await verifyMcpAccess(
    environment,
    token,
    resource,
  );

  if (!email)
    throw new Error(
      "This connection's token predates the browser login. Call browser_login again in a few minutes.",
    );
  const url = new URL(address);

  // Apps answer on the port of the organization's sign-in; a link elsewhere would reach another service.
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port !== new URL(configuration.redirectUrl).port
  )
    throw new Error("Pass the app's HTTPS address, such as https://notes.apps.example.com/.");
  const route = await serviceRoute(environment, url.hostname);

  if (!route || route.organizationId !== claims.mcp.organizationId)
    throw new Error("No app of your organization serves this address.");

  if (!hasAppAccess(route.access.groups, claims.mcp.identity.groups))
    throw new Error("You do not have access to this app.");
  const id = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));

  await recordBrowserLogin(environment, id, {
    organizationId: route.organizationId,
    hostname: url.hostname,
    path: `${url.pathname}${url.search}${url.hash}`,
    identity: proxyIdentity.parse({
      id: claims.mcp.identity.subject,
      name: claims.mcp.identity.name,
      email,
      groups: claims.mcp.identity.groups,
    }),
    version: authorization.version,
    expiresAt: authorization.expiresAt,
  });

  const link = new URL(browserLoginPath, url.origin);

  link.searchParams.set(
    "code",
    await signBrowserLogin(environment.WIDEFLEET_CONTROL_TOKEN, id, route.organizationId),
  );

  return {
    url: link.href,
    expiresInSeconds: browserLoginLifetime / 1000,
    note: "Open the link once in the browser that should sign in. It signs that browser in to this app only, as you, until your company sign-in expires. Then the app shows its sign-in page; call browser_login again for a new link.",
  };
};

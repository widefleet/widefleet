import { entraIdentity } from "@platform/auth-proxy/embedded";
import { issuer } from "@platform/auth-proxy/identity";
import { mcpClaims } from "@platform/contracts";
import { base64url, decodeJwt } from "jose";
import { z } from "zod";
import type { AuthConfiguration } from "@platform/auth-proxy/configuration";

// Microsoft 365 Copilot keeps the tokens of connectors that use Entra SSO in this first-party
// client. Other clients of the same registration, such as Teams tabs, sign in to apps instead.
const copilotTokenStore = "ab3be6b7-f5df-413d-ac2d-abf1e3fd9c0b";

// Like a company MCP sign-in, an app holds a proof of the caller for at most five minutes.
const callerProofSeconds = 300;

// Widefleet's own tokens carry no Entra tenant or object ID.
const entraSubject = z.object({ tid: z.string(), oid: z.string() });

export const isEntraToken = (token: string) => {
  try {
    return entraSubject.safeParse(decodeJwt(token)).success;
  } catch {
    return false;
  }
};

// A Microsoft 365 Copilot connector that signs in with the organization's company sign-in
// client forwards the person's Entra token and names the organization. The token proves the
// same company identity an app sign-in would, so apps see one caller either way.
export const entraClaims = async (configuration: AuthConfiguration, token: string) => {
  const organizationId = configuration.organizationId;

  // The signature is checked below; a token from another client is rejected before the exchange.
  if (!z.object({ azp: z.literal(copilotTokenStore) }).safeParse(decodeJwt(token)).success)
    throw new Error("Only Microsoft 365 Copilot connector tokens are accepted");

  const { identity, expiresAt } = await entraIdentity(configuration, token, null);

  return mcpClaims.parse({
    // The same grant owner a company MCP sign-in has.
    sub: base64url.encode(new TextEncoder().encode(JSON.stringify([organizationId, identity.id]))),
    scope: "mcp:services",
    exp: Math.min(Math.floor(expiresAt / 1000), Math.floor(Date.now() / 1000) + callerProofSeconds),
    mcp: {
      organizationId,
      identity: {
        issuer: issuer(configuration.provider),
        subject: identity.id,
        name: identity.name,
        groups: identity.groups,
      },
    },
  });
};

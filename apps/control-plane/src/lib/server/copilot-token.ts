import { and, eq } from "drizzle-orm";
import { createRemoteJWKSet, decodeJwt, errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import { providerIssuer } from "./company-identity.ts";
import { account } from "./auth-schema.ts";
import type { CliLoginSettings } from "./mcp-cli-login.ts";
import type { DatabaseExecutor } from "./database.ts";

// Microsoft 365 Copilot keeps the tokens of connectors and agents that use Entra SSO in this
// first-party client. Other clients of the same registration, such as Teams tabs, get no
// management access.
export const copilotTokenStore = "ab3be6b7-f5df-413d-ac2d-abf1e3fd9c0b";

const keySets = new Map<string, JWTVerifyGetKey>();

// jose caches keys and refreshes them on an unknown key ID; only configured tenants are fetched.
const signingKeys = (url: string) => {
  let keys = keySets.get(url);

  if (!keys) {
    keys = createRemoteJWKSet(new URL(url), { timeoutDuration: 10_000 });
    keySets.set(url, keys);
  }

  return keys;
};

const copilotClaims = z.object({
  ver: z.literal("2.0"),
  tid: z.uuid(),
  oid: z.uuid(),
  // Delegated tokens carry scopes; app-only tokens carry roles instead.
  scp: z.string().min(1),
  azp: z.literal(copilotTokenStore),
  idtyp: z.literal("user").optional(),
});

// Widefleet's own tokens carry no Entra tenant or object ID.
const entraSubject = z.object({ tid: z.string(), oid: z.string() });

/** Whether a bearer is an Entra access token rather than one Widefleet issued. */
export const isEntraToken = (token: string) => {
  try {
    return entraSubject.safeParse(decodeJwt(token)).success;
  } catch {
    return false;
  }
};

export class CopilotTokenUnavailable extends Error {}

/**
 * The user a Copilot connector signs in with the organization's company SSO registration.
 * The token must be issued to that registration in the organization's tenant, delegated, and
 * held by Copilot's token store. Only an account already linked through company SSO matches;
 * membership and roles are checked by the caller like any other sign-in.
 */
export const copilotTokenUser = async (
  database: DatabaseExecutor,
  settings: Pick<CliLoginSettings, "resolve">,
  organizationId: string,
  token: string,
) => {
  const { identity, sso } = await settings.resolve(organizationId);

  if (!identity || !sso || identity.provider.type !== "entra") return null;
  const { provider } = identity;
  let claims: z.infer<typeof copilotClaims>;

  try {
    const { payload } = await jwtVerify(
      token,
      signingKeys(`${provider.authority}/${provider.tenantId}/discovery/v2.0/keys`),
      {
        algorithms: ["RS256"],
        issuer: providerIssuer(provider),
        audience: identity.management.clientId,
        requiredClaims: ["exp", "iat"],
      },
    );

    claims = copilotClaims.parse(payload);
  } catch (cause) {
    // An unreachable or unreadable key set is an outage; jose reports a failed key set
    // response with its generic error code. Any other failure rejects the token.
    if (
      cause instanceof errors.JWKSTimeout ||
      cause instanceof errors.JWKSInvalid ||
      (cause instanceof errors.JOSEError && cause.code === "ERR_JOSE_GENERIC") ||
      (!(cause instanceof errors.JOSEError) && !(cause instanceof z.ZodError))
    )
      throw new CopilotTokenUnavailable("Microsoft's signing keys are unavailable", { cause });

    return null;
  }

  if (claims.tid !== provider.tenantId) return null;

  // Company SSO keys Entra accounts by the tenant's object ID.
  const users = await database
    .select({ userId: account.userId })
    .from(account)
    .where(and(eq(account.providerId, sso.providerId), eq(account.accountId, claims.oid)));

  return users.length === 1 ? (users[0]?.userId ?? null) : null;
};

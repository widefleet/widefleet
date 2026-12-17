import { oauthProviderResourceClient } from "@better-auth/oauth-provider/resource-client";
import { z } from "zod";
import { apiResource } from "./auth-options.ts";
import { readAuthenticationReference } from "./authentication-context.ts";
import type { Configuration } from "./config.ts";

const claims = z.object({
  sub: z.string().min(1),
  scope: z.string(),
  reference_id: z.string(),
  exp: z.number(),
  iat: z.number(),
  jti: z.string().optional(),
});

/**
 * Verifies the API's access tokens with the authorization server's own verifier, which
 * reads this installation's signing keys in-process. A token bound to a DPoP key is
 * rejected here, since a bearer request carries no proof of that key.
 */
export const accessTokenVerifier = (
  auth: NonNullable<Parameters<typeof oauthProviderResourceClient>[0]>,
  configuration: Configuration,
) => {
  const resource = oauthProviderResourceClient(auth).getActions();

  return async (token: string) => {
    const payload = await resource.verifyBearerToken(token, {
      verifyOptions: {
        issuer: `${configuration.PLATFORM_URL}/api/auth`,
        audience: apiResource(configuration),
        algorithms: ["EdDSA"],
        requiredClaims: ["exp", "iat", "sub", "scope"],
      },
    });

    const verified = claims.parse(payload);

    const authority = readAuthenticationReference(verified.sub, verified.reference_id);

    if (!authority) throw new Error("Invalid sign-in context; sign in again");

    return { ...verified, authority };
  };
};

export type VerifiedAccessToken = Awaited<ReturnType<ReturnType<typeof accessTokenVerifier>>>;

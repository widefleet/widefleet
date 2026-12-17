import { oauthProviderResourceClient } from "@better-auth/oauth-provider/resource-client";
import { isAPIError } from "better-auth/api";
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

/** The token itself is unusable; failures to read the signing keys are thrown as they are. */
export class InvalidAccessToken extends Error {}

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
    const payload = await resource
      .verifyBearerToken(token, {
        verifyOptions: {
          issuer: `${configuration.PLATFORM_URL}/api/auth`,
          audience: apiResource(configuration),
          algorithms: ["EdDSA"],
          requiredClaims: ["exp", "iat", "sub", "scope"],
        },
      })
      .catch((cause: unknown) => {
        if (isAPIError(cause) && cause.status === "UNAUTHORIZED")
          throw new InvalidAccessToken(cause.message, { cause });
        throw cause;
      });

    const verified = claims.safeParse(payload);

    if (!verified.success) throw new InvalidAccessToken("Invalid access token claims");

    const authority = readAuthenticationReference(verified.data.sub, verified.data.reference_id);

    if (!authority) throw new InvalidAccessToken("Invalid sign-in context; sign in again");

    return { ...verified.data, authority };
  };
};

export type VerifiedAccessToken = Awaited<ReturnType<ReturnType<typeof accessTokenVerifier>>>;

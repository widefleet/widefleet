import { googleGroupsScope } from "@platform/contracts";
import type { BetterAuthOptions } from "better-auth";
import { betterAuth } from "better-auth/minimal";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { z } from "zod";
import { sessionVersion, type AuthConfiguration } from "./configuration.ts";
import { providerPicture, type PictureStore } from "./picture.ts";
import { issuer, providerIdentity, proxyIdentity } from "./identity.ts";
import { authorization } from "./company-authorization.ts";
import { sessionRenewal } from "./renewal.ts";

export const cookiePrefix = (configuration: AuthConfiguration) =>
  `platform_sso_${configuration.organizationId}`;

export const companyCookie = (name: string) =>
  name.replace(/^(?:__Secure-|__Host-)/, "").startsWith("platform_sso_");

const authenticationOptions = async (configuration: AuthConfiguration) =>
  ({
    appName: "Widefleet Auth Proxy",
    baseURL: new URL(configuration.redirectUrl).origin,
    basePath: `/oauth2/${configuration.organizationId}`,
    secret: configuration.cookieSecret,
    trustedOrigins: [
      new URL(configuration.redirectUrl).origin,
      `https://*.${configuration.domain}${new URL(configuration.redirectUrl).port ? `:${new URL(configuration.redirectUrl).port}` : ""}`,
    ],
    account: {
      storeStateStrategy: "cookie",
      storeAccountCookie: true,
      accountLinking: { enabled: false },
    },
    session: {
      disableSessionRefresh: true,
      cookieCache: {
        enabled: true,
        strategy: "jwe",
        maxAge: 60 * 60 * 24 * 7,
        refreshCache: false,
        version: await sessionVersion(configuration),
      },
    },
    user: {
      additionalFields: {
        appAuthorization: { type: "json", required: false, input: false },
      },
    },
    advanced: {
      cookiePrefix: cookiePrefix(configuration),
      // Explicit prefixes let the OAuth state use __Host-; Better Auth otherwise
      // prepends __Secure- to every cookie name. All cookies remain Secure.
      useSecureCookies: false,
      defaultCookieAttributes: { secure: true },
      crossSubDomainCookies: { enabled: false },
      disableCSRFCheck: false,
      disableOriginCheck: false,
      cookies: {
        // Login state belongs to the auth host, while sessions are shared by apps.
        oauth_state: {
          name: `__Host-${cookiePrefix(configuration)}.oauth_state`,
          attributes: { maxAge: 300 },
        },
        session_token: {
          name: `__Secure-${cookiePrefix(configuration)}.session_token`,
          attributes: { domain: configuration.domain },
        },
        session_data: {
          name: `__Secure-${cookiePrefix(configuration)}.session_data`,
          attributes: { domain: configuration.domain },
        },
        account_data: {
          name: `__Secure-${cookiePrefix(configuration)}.account_data`,
          attributes: { domain: configuration.domain },
        },
      },
    },
  }) satisfies BetterAuthOptions;

export const createAuthentication = async (
  configuration: AuthConfiguration,
  login: boolean,
  onVerified?: (value: z.infer<typeof authorization>) => void,
  pictures?: PictureStore,
) => {
  const options = await authenticationOptions(configuration);
  // Google's refresh-token requirements also apply to generic OIDC connections.
  const google = issuer(configuration.provider) === "https://accounts.google.com";
  let verified: z.infer<typeof authorization> | undefined;

  // A new instance per request keeps Better Auth's temporary in-memory records
  // out of subsequent logins. Session checks do not initialize OIDC discovery.
  return betterAuth({
    ...options,
    plugins: [
      sessionRenewal(() => verified),
      ...(login
        ? [
            genericOAuth({
              config: [
                {
                  providerId: "company",
                  clientId: configuration.clientId,
                  clientSecret: configuration.clientSecret,
                  discoveryUrl: `${issuer(configuration.provider)}/.well-known/openid-configuration`,
                  // Only Widefleet needs the form-origin check; Entra rejects Origin
                  // on confidential-client token requests.
                  authorizationHeaders:
                    configuration.provider.type === "oidc" &&
                    configuration.provider.sendTokenRequestOrigin
                      ? { origin: new URL(issuer(configuration.provider)).origin }
                      : undefined,
                  requireIdTokenVerification: true,
                  redirectURI: configuration.redirectUrl,
                  disableProviderLogout: true,
                  accessType: google ? "offline" : undefined,
                  prompt: google ? "consent" : undefined,
                  authorizationUrlParams:
                    configuration.provider.type === "google"
                      ? // Google's account chooser narrows to one domain, or to any Workspace.
                        {
                          hd:
                            (configuration.emailDomains?.length === 1 &&
                              configuration.emailDomains[0]) ||
                            "*",
                        }
                      : undefined,
                  scopes: [
                    ...new Set([
                      "openid",
                      "profile",
                      "email",
                      ...(google ? [] : ["offline_access"]),
                      ...(configuration.scopes ?? []).filter(
                        (scope) => !google || scope !== "offline_access",
                      ),
                      ...(configuration.provider.type === "entra" ? ["User.Read"] : []),
                    ]),
                  ],
                  getUserInfo: async (tokens) => {
                    if (!tokens.idToken) return null;

                    const result = await providerIdentity(
                      configuration.provider,
                      tokens.idToken,
                      tokens.accessToken,
                      configuration.organizationId,
                      configuration.emailDomains ?? [],
                      Boolean(configuration.scopes?.includes(googleGroupsScope)) &&
                        // OAuth omits scope when the granted scopes equal those requested.
                        (!tokens.scopes?.length || tokens.scopes.includes(googleGroupsScope)),
                    );

                    const expiresAt = Math.min(
                      z.number().parse(result.claims.exp) * 1000,
                      tokens.accessTokenExpiresAt?.getTime() ?? Infinity,
                    );

                    // A missing picture never blocks sign-in or renewal.
                    const picture = await pictures
                      ?.refresh(result.identity.id, () =>
                        providerPicture(configuration.provider, result.claims, tokens.accessToken),
                      )
                      .catch(() => undefined);

                    verified = authorization.parse({
                      identity: picture ? { ...result.identity, picture } : result.identity,
                      subject: result.claims.sub,
                      nonce: result.claims["nonce"],
                      expiresAt,
                    });
                    onVerified?.(verified);

                    return {
                      ...result.claims,
                      name: result.identity.name,
                      email: result.identity.email,
                      emailVerified: true,
                    };
                  },
                  accountSubject: () => proxyIdentity.parse(verified?.identity).id,
                },
              ],
            }),
          ]
        : []),
    ],
    databaseHooks: {
      account: {
        create: {
          // The verified identity is in the session. Neither large provider JWT
          // is needed after login; only the refresh credential must persist.
          before: (account) =>
            Promise.resolve({ data: { ...account, accessToken: null, idToken: null } }),
        },
      },
      user: {
        create: {
          before: (user) =>
            Promise.resolve({ data: { ...user, appAuthorization: authorization.parse(verified) } }),
        },
      },
    },
  });
};

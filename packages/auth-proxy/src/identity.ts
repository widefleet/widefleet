import { accessContext, appAccessGroup, companyProvider } from "@platform/contracts";
import { APIError } from "better-auth/api";
import { decodeJwt } from "jose";
import { z } from "zod";
import { googleGroups } from "./google-groups.ts";

const claim = z
  .string()
  .max(4096)
  .refine((value) =>
    Array.from(value).every((character) => {
      const code = character.charCodeAt(0);

      return code >= 32 && code !== 127;
    }),
  );

// Preserve the provider's exact group IDs; trimming a claim could turn one
// group into a different group that is allowed to access an app.
const groups = z.array(
  z
    .string()
    .refine((value) => value === value.trim())
    .pipe(appAccessGroup),
);

export const proxyIdentity = accessContext.extend({
  id: claim.min(1).refine((value) => value === value.trim()),
  name: claim,
  email: z.email().nullable(),
  // The version of the person's picture copy, when their sign-in reported one.
  picture: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .optional(),
  groups,
});

export const issuer = (provider: z.infer<typeof companyProvider>) =>
  provider.type === "entra"
    ? `${provider.authority}/${provider.tenantId}/v2.0`
    : provider.issuer.replace(/\/$/, "");

export const graphGroups = async (accessToken: string) => {
  const collected = new Set<string>();
  const visited = new Set<string>();
  let next: string | undefined = "https://graph.microsoft.com/v1.0/me/transitiveMemberOf";

  while (next) {
    const url = new URL(next);

    // Never forward the access token to a claim-supplied endpoint or an arbitrary
    // pagination URL. Entra overage claims only signal that Graph is needed.
    if (
      url.origin !== "https://graph.microsoft.com" ||
      url.pathname !== "/v1.0/me/transitiveMemberOf" ||
      url.username ||
      url.password ||
      url.hash ||
      visited.has(url.href) ||
      visited.size >= 100
    )
      throw new Error("Invalid group pagination");

    visited.add(url.href);

    const response = await fetch(url, {
      headers: { authorization: `Bearer ${accessToken}` },
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok)
      throw new APIError(
        "SERVICE_UNAVAILABLE",
        { message: "Unable to resolve company groups" },
        response.status === 429
          ? { "Retry-After": response.headers.get("retry-after") ?? "1" }
          : undefined,
      );

    const page = z
      .object({
        value: z.array(z.object({ id: z.uuid() })),
        "@odata.nextLink": z.url().optional(),
      })
      .parse(await response.json());

    for (const group of page.value) collected.add(group.id);
    next = page["@odata.nextLink"];
  }

  return [...collected];
};

export const providerIdentity = async (
  provider: z.infer<typeof companyProvider>,
  idToken: string,
  accessToken: string | undefined,
  organizationId: string,
  /** The company email domains the organization admits. */
  emailDomains: readonly string[],
  lookupGoogleGroups = false,
) => {
  // Called only by Better Auth's getUserInfo, after its signature, issuer,
  // audience and nonce verification. This maps already verified claims.
  const claims = decodeJwt(idToken);

  // Better Auth checks the exact published issuer. This additional comparison
  // tolerates a trailing slash in the saved OIDC URL without changing that check.
  const tokenIssuer = provider.type === "oidc" ? claims.iss?.replace(/\/$/, "") : claims.iss;

  if (tokenIssuer !== issuer(provider)) throw new Error("The company identity is not trusted");

  // Only Widefleet issues app tokens bound to a specific organization. Its
  // subject identifies the member even before they confirm their address.
  const organizationClaim = provider.type === "oidc" && provider.organizationClaim;

  if (organizationClaim && claims[organizationClaim] !== organizationId)
    throw new Error("The identity belongs to a different organization");

  if (!organizationClaim && claims["email_verified"] === false)
    throw new APIError("UNAUTHORIZED", { message: "The company identity is not trusted" });

  // Google names the managing Workspace's primary domain in `hd`, also for an address on one
  // of its secondary domains. Both domains must be company domains of the organization.
  const address = z.email().safeParse(claims["email"]).data?.toLowerCase();

  if (
    provider.type === "google" &&
    (!emailDomains.some((domain) => domain === claims["hd"]) ||
      claims["email_verified"] !== true ||
      !emailDomains.includes(address?.slice(address.lastIndexOf("@") + 1) ?? ""))
  )
    throw new APIError("UNAUTHORIZED", {
      message: "The identity is not a verified Workspace account in this domain",
    });

  const subject =
    provider.type === "entra"
      ? z.object({ oid: z.uuid(), tid: z.literal(provider.tenantId) }).parse(claims).oid
      : z.string().min(1).parse(claims.sub);

  const groupClaim = provider.type === "oidc" ? provider.groupsClaim : "groups";

  if (
    (provider.type === "entra" || (provider.type === "google" && lookupGoogleGroups)) &&
    !accessToken
  )
    throw new Error("Company group lookup requires an access token");

  const membership =
    provider.type === "entra" && accessToken
      ? await graphGroups(accessToken)
      : provider.type === "google"
        ? lookupGoogleGroups && accessToken
          ? await googleGroups(accessToken, z.email().parse(claims["email"]))
          : []
        : groups.parse(claims[groupClaim] ?? []);

  const email = z.email().parse(claims[provider.type === "oidc" ? provider.emailClaim : "email"]);

  const identity = proxyIdentity.parse({
    id: subject,
    name: claims[provider.type === "oidc" ? provider.nameClaim : "name"] ?? "",
    email: organizationClaim && claims["email_verified"] !== true ? null : email,
    groups: membership,
  });

  return { claims, identity, email };
};

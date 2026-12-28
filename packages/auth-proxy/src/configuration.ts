import {
  companyDomain,
  companyProvider,
  directoryFields,
  embeddingOrigins,
  googleGroupsScope,
  maxCompanyDomains,
  organizationIdentifier,
  organizationSlug,
} from "@platform/contracts";
import { base64url } from "jose";
import { z } from "zod";

const hostname = z.string().regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/);

/**
 * Where apps' WIDEFLEET_DIRECTORY reads people and groups: Widefleet's members and teams when
 * apps sign in through Widefleet, or the connected Entra or Google Workspace directory, which
 * the runtime asks itself. Omitted while apps cannot list them.
 */
export const directorySource = z.discriminatedUnion("source", [
  z.strictObject({ source: z.literal("members") }),
  z.strictObject({
    source: z.literal("entra"),
    clientId: z.string().min(1).max(512),
    clientSecret: z.string().min(1).max(16_384),
    fields: directoryFields,
  }),
  // A Google Workspace directory reads with the access an administrator granted its client.
  z.strictObject({
    source: z.literal("google"),
    clientId: z.string().min(1).max(512),
    clientSecret: z.string().min(1).max(16_384),
    refreshToken: z.string().min(1).max(4096),
    account: z.string().min(1).max(320),
    customerId: z.string().min(1).max(64),
    fields: directoryFields,
  }),
]);

export const authConfiguration = z
  .strictObject({
    organizationId: organizationIdentifier,
    organizationName: z.string().min(1).max(256).optional(),
    // Names the organization's own MCP address. Publications by earlier releases lack it
    // until the control plane publishes them again.
    organizationSlug: organizationSlug.optional(),
    provider: companyProvider,
    scopes: z.array(z.string()).optional(),
    clientId: z.string().min(1).max(512),
    clientSecret: z.string().min(1).max(16_384),
    cookieSecret: z
      .string()
      .refine(
        (value) =>
          /^[A-Za-z0-9_-]{43}$/.test(value) && base64url.encode(base64url.decode(value)) === value,
        "Use a base64url-encoded 32-byte cookie key",
      ),
    domain: hostname,
    redirectUrl: z.url(),
    // Company email domains the organization's SSO admits, for MCP organization discovery.
    emailDomains: z.array(companyDomain).max(maxCompanyDomains).optional(),
    // Omitted unless configured, so existing publications keep their revision.
    allowBrowserWorkers: z.boolean().optional(),
    embeddingOrigins: embeddingOrigins.min(1).optional(),
    // An intermediate frame published by the platform, never a portal wildcard.
    embeddedHomeOrigin: z
      .url({ protocol: /^https$/ })
      .refine((value) => new URL(value).origin === value && !value.includes("*"))
      .optional(),
    directory: directorySource.optional(),
  })
  .superRefine((configuration, context) => {
    if (configuration.directory?.source === "entra" && configuration.provider.type !== "entra")
      context.addIssue({
        code: "custom",
        path: ["directory"],
        message: "A Microsoft Graph directory requires Microsoft Entra app identity",
      });

    if (configuration.directory?.source === "google" && configuration.provider.type !== "google")
      context.addIssue({
        code: "custom",
        path: ["directory"],
        message: "A Google Workspace directory requires Google Workspace app identity",
      });

    if (configuration.embeddingOrigins && configuration.provider.type !== "entra")
      context.addIssue({
        code: "custom",
        path: ["embeddingOrigins"],
        message: "Embedded sign-in requires Microsoft Entra app identity",
      });

    if (!z.url().safeParse(configuration.redirectUrl).success) return;
    const url = new URL(configuration.redirectUrl);

    if (
      url.protocol !== "https:" ||
      url.hostname !== `auth.${configuration.domain}` ||
      url.pathname !== `/oauth2/${configuration.organizationId}/callback` ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      context.addIssue({
        code: "custom",
        path: ["redirectUrl"],
        message:
          "Use the organization's HTTPS callback at auth.APP_DOMAIN/oauth2/ORGANIZATION/callback",
      });
  });

export type AuthConfiguration = z.infer<typeof authConfiguration>;

// The browser checks every ancestor of both the sign-in page and the app.
export const frameOrigins = ({ embeddingOrigins, embeddedHomeOrigin }: AuthConfiguration) => {
  if (!embeddingOrigins?.length) return [];

  return embeddedHomeOrigin && !embeddingOrigins.includes(embeddedHomeOrigin)
    ? [...embeddingOrigins, embeddedHomeOrigin]
    : embeddingOrigins;
};

export const sessionVersion = async (configuration: AuthConfiguration) => {
  // Changing the identity source must invalidate identities issued by the old
  // provider. Rotating only its client secret does not change existing users.
  const source = JSON.stringify({
    sessionFormat: 2,
    organizationId: configuration.organizationId,
    provider: configuration.provider,
    clientId: configuration.clientId,
    redirectUrl: configuration.redirectUrl,
    domain: configuration.domain,
    googleGroups:
      configuration.provider.type === "google"
        ? (configuration.scopes?.includes(googleGroupsScope) ?? false)
        : undefined,
  });

  return base64url.encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source))),
  );
};

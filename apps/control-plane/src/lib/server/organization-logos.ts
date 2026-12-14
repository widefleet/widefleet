import { pictureFormat, pictureVersion } from "@platform/auth-proxy/picture";
import { Result } from "better-result";
import { eq } from "drizzle-orm";
import { organization } from "./auth-schema.ts";
import type { Database } from "./database.ts";
import { DatabaseUnavailable, InvalidOperation, StorageUnavailable } from "./errors.ts";
import type { Principal } from "./identity.ts";
import type { ArtifactStorage } from "./storage.ts";
import {
  maxOrganizationLogoBytes,
  organizationLogo,
  organizationLogoPath,
} from "../organization-logo.ts";

const logoPrefix = (organizationId: string) => `organizations/${organizationId}/logo/`;

const failure = (cause: unknown) =>
  cause instanceof InvalidOperation || cause instanceof StorageUnavailable
    ? cause
    : new DatabaseUnavailable({ message: "Could not change the organization logo", cause });

/**
 * Sets or removes the organization's logo. Like profile pictures, logos are PNG, JPEG, GIF or
 * WebP; the bytes decide the type, so SVG and other scriptable formats never get stored.
 */
export const setOrganizationLogo = (
  database: Database,
  storage: ArtifactStorage,
  principal: Principal,
  bytes: Uint8Array<ArrayBuffer> | null,
) =>
  Result.tryPromise({
    try: async () => {
      if (!principal.application.admin)
        throw new InvalidOperation({
          code: "FORBIDDEN",
          message: "Only organization owners and admins can change the logo.",
        });
      const organizationId = principal.application.organizationId;
      const contentType = bytes && pictureFormat(bytes);

      if (bytes && (bytes.byteLength > maxOrganizationLogoBytes || !contentType))
        throw new InvalidOperation({
          code: "BAD_REQUEST",
          message: "Choose a PNG, JPEG, GIF or WebP image.",
        });

      const version = bytes && contentType ? await pictureVersion({ bytes, contentType }) : null;
      const key = version && `${logoPrefix(organizationId)}${version}`;
      const logo = version ? organizationLogoPath(organizationId, version) : null;

      // Changes of one organization's logo take turns, so each knows the copy it replaces.
      const previous = await database.transaction(async (transaction) => {
        const [current] = await transaction
          .select({ logo: organization.logo })
          .from(organization)
          .where(eq(organization.id, organizationId))
          .for("update");

        if (bytes && contentType && key) {
          const stored = await storage.put(key, bytes, contentType);

          if (stored.isErr()) throw stored.error;
        }

        await transaction
          .update(organization)
          .set({ logo })
          .where(eq(organization.id, organizationId));

        return current?.logo ? logoVersion(current.logo) : null;
      });

      // The replaced copy goes once no committed row names it anymore. The change is saved either
      // way, and a copy left behind is never served.
      if (previous && previous !== version)
        await storage.remove([`${logoPrefix(organizationId)}${previous}`]);

      return { logo };
    },
    catch: failure,
  });

/** The version a stored logo path names, or null for anything Widefleet did not store. */
export const logoVersion = (logo: string) =>
  organizationLogo.safeParse(logo).success
    ? new URL(logo, "http://logo").searchParams.get("v")
    : null;

/** The stored copy of an organization's logo in one version. */
export const readOrganizationLogo = (
  storage: ArtifactStorage,
  organizationId: string,
  version: string,
) =>
  storage.get(`${logoPrefix(organizationId)}${version}`).then((stored) =>
    stored.map((bytes) => {
      const contentType = pictureFormat(bytes);

      return contentType ? { bytes, contentType } : null;
    }),
  );

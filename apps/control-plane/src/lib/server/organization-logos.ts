import { pictureFormat, pictureVersion } from "@platform/auth-proxy/picture";
import {
  maxOrganizationLogoBytes,
  organizationLogo,
  organizationLogoPath,
} from "@platform/contracts";
import { Result } from "better-result";
import { eq } from "drizzle-orm";
import { organization } from "./auth-schema.ts";
import type { Database } from "./database.ts";
import { DatabaseUnavailable, InvalidOperation, StorageUnavailable } from "./errors.ts";
import type { Principal } from "./identity.ts";
import type { ArtifactStorage } from "./storage.ts";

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

      // Changes of one organization's logo take turns, so the stored copy and its row agree.
      return database.transaction(async (transaction) => {
        await transaction
          .select({ id: organization.id })
          .from(organization)
          .where(eq(organization.id, organizationId))
          .for("update");

        if (bytes && contentType && key) {
          const stored = await storage.put(key, bytes, contentType);

          if (stored.isErr()) throw stored.error;
        }

        const logo = version ? organizationLogoPath(organizationId, version) : null;
        await transaction
          .update(organization)
          .set({ logo })
          .where(eq(organization.id, organizationId));
        const removed = await storage.removeOthers(logoPrefix(organizationId), key);

        if (removed.isErr()) throw removed.error;

        return { logo };
      });
    },
    catch: failure,
  });

/** The logo of an organization the viewer belongs to, in the version its address names. */
export const readOrganizationLogo = (
  database: Database,
  storage: ArtifactStorage,
  viewer: { organizations: { id: string }[] },
  organizationId: string,
) =>
  Result.tryPromise({
    try: async () => {
      if (!viewer.organizations.some((entry) => entry.id === organizationId)) return null;

      const [record] = await database
        .select({ logo: organization.logo })
        .from(organization)
        .where(eq(organization.id, organizationId));

      const logo = organizationLogo.safeParse(record?.logo);

      if (!logo.success) return null;
      const version = new URL(logo.data, "http://logo").searchParams.get("v") ?? "";
      const stored = await storage.get(`${logoPrefix(organizationId)}${version}`);

      if (stored.isErr()) throw stored.error;
      const contentType = pictureFormat(stored.value);

      return contentType ? { bytes: stored.value, contentType, version } : null;
    },
    catch: (cause) =>
      cause instanceof StorageUnavailable
        ? cause
        : new DatabaseUnavailable({ message: "Could not read the organization logo", cause }),
  });

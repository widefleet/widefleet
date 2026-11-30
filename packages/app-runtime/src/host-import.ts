import { publishedHost } from "@platform/contracts";
import { z } from "zod";
import {
  hostPublication,
  hostRecord,
  type HostPublication,
  type HostRecord,
} from "./host-protocol.ts";

// Moves a hostname's `hosts/` record from before the host authority into it.
// An authority imports before its first lookup or commit until it holds a
// record. A lookup of a hostname without a `hosts/` record leaves nothing
// behind, so requests for arbitrary hostnames store nothing. A commit claims
// the absent key first, so an earlier control plane's first publication
// cannot land unseen afterwards. Remove this module once every hostname has
// been imported.

// What the marker keeps: the hostname's publication, so an interrupted import
// resumes from it. It never keeps the published body, which removal deletes.
const legacyRecord = z.strictObject({ publication: hostPublication.nullable() });

// Neither earlier control planes nor earlier runtimes can parse the marker, so
// their conditional writes fail and they stop serving the hostname.
const marker = z.strictObject({ hostAuthority: legacyRecord });

const fenced = (text: string) => {
  const moved = marker.safeParse(JSON.parse(text));

  return moved.success ? moved.data.hostAuthority : null;
};

// The publication of an earlier `hosts/` record. Its version snapshot was
// written with the same body, so a missing snapshot is restored from it first.
const legacyPublication = async (
  bucket: R2Bucket,
  hostname: string,
  object: R2ObjectBody,
  text: string,
): Promise<HostPublication> => {
  const entry = publishedHost.parse(JSON.parse(text));

  const deploymentSequence = z.coerce
    .number()
    .int()
    .nonnegative()
    .parse(object.customMetadata?.["widefleet_deployment_sequence"] ?? 0);

  if ("deleted" in entry) return { state: "removed", appId: entry.appId, deploymentSequence };

  if (entry.hostname !== hostname) throw new Error("The host record names another hostname");
  const version = `versions/${entry.appId}/${entry.version}.json`;

  if (!(await bucket.head(version)))
    await bucket.put(version, text, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "application/json" },
    });

  return { state: "serving", appId: entry.appId, version: entry.version, deploymentSequence };
};

const fence = async (bucket: R2Bucket, hostname: string, claimAbsent: boolean) => {
  const key = `hosts/${hostname}.json`;

  for (;;) {
    const object = await bucket.get(key);

    if (!object) {
      if (!claimAbsent) return null;

      const claimed = await bucket.put(
        key,
        JSON.stringify({ hostAuthority: { publication: null } }),
        {
          onlyIf: { etagDoesNotMatch: "*" },
          httpMetadata: { contentType: "application/json" },
        },
      );

      // An earlier first publication created the record meanwhile; import it instead.
      if (claimed) return null;
      continue;
    }

    const text = await object.text();
    const imported = fenced(text);

    if (imported) return imported.publication;
    const publication = await legacyPublication(bucket, hostname, object, text);

    const written = await bucket.put(key, JSON.stringify({ hostAuthority: { publication } }), {
      onlyIf: { etagMatches: object.etag },
      httpMetadata: { contentType: "application/json" },
    });

    // An earlier writer replaced the record meanwhile; import its write instead.
    if (written) return publication;
  }
};

export const importLegacyHost = async (
  bucket: R2Bucket,
  hostname: string,
  claimAbsent: boolean,
): Promise<HostRecord | null> => {
  const publication = await fence(bucket, hostname, claimAbsent);

  return publication && hostRecord.parse({ ...publication, generation: 1 });
};

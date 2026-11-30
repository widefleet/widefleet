import { publishedHost } from "@platform/contracts";
import { z } from "zod";
import { hostRecord, type HostRecord } from "./host-protocol.ts";

// Reads a hostname's `hosts/` record from before the host authority, which
// takes it over on its first lookup or commit. A hostname without one leaves
// nothing behind, so requests for arbitrary hostnames store nothing. Remove
// this module once every hostname has been imported.
export const importLegacyHost = async (
  bucket: R2Bucket,
  hostname: string,
): Promise<HostRecord | null> => {
  const object = await bucket.get(`hosts/${hostname}.json`);

  if (!object) return null;
  const entry = publishedHost.parse(await object.json());

  const deploymentSequence = z.coerce
    .number()
    .int()
    .nonnegative()
    .parse(object.customMetadata?.["widefleet_deployment_sequence"] ?? 0);

  if ("deleted" in entry)
    return hostRecord.parse({
      state: "removed",
      appId: entry.appId,
      deploymentSequence,
      generation: 1,
    });

  if (entry.hostname !== hostname) throw new Error("The host record names another hostname");

  return hostRecord.parse({
    state: "serving",
    appId: entry.appId,
    version: entry.version,
    deploymentSequence,
    generation: 1,
  });
};

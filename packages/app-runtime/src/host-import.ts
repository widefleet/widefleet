import { publishedApp, publishedHost } from "@platform/contracts";
import { z } from "zod";
import { hostRecord, type HostRecord } from "./host-protocol.ts";

// The previous control plane still speaks in generations, while R2 guards writes by ETag.
export const storedHost = async (bucket: R2Bucket, hostname: string) => {
  const object = await bucket.get(`hosts/${hostname}.json`);

  if (!object) return { record: null, etag: null };
  const entry = publishedHost.parse(await object.json());

  const fields = {
    appId: entry.appId,
    deploymentSequence: z.coerce
      .number()
      .int()
      .nonnegative()
      .parse(object.customMetadata?.["widefleet_deployment_sequence"] ?? 0),
    generation: z.coerce
      .number()
      .int()
      .positive()
      .parse(object.customMetadata?.["widefleet_host_generation"] ?? 1),
  };

  if (!("deleted" in entry) && entry.hostname !== hostname)
    throw new Error("The host record names another hostname");

  const record = hostRecord.parse(
    "deleted" in entry
      ? { ...fields, state: "removed" }
      : { ...fields, state: "serving", version: entry.version },
  );

  return { record, etag: object.etag };
};

const snapshot = async (bucket: R2Bucket, hostname: string, record: HostRecord) => {
  if (record.state === "removed") return JSON.stringify({ deleted: true, appId: record.appId });

  const object = await bucket.get(`versions/${record.appId}/${record.version}.json`);

  if (!object) throw new Error("The published version is missing");
  const body = await object.text();
  const app = publishedApp.parse(JSON.parse(body));

  if (app.appId !== record.appId || app.version !== record.version || app.hostname !== hostname)
    throw new Error("The published version does not belong to this hostname");

  return body;
};

export const storeHost = async (
  bucket: R2Bucket,
  hostname: string,
  record: HostRecord,
  etag: string | null,
) => {
  const key = `hosts/${hostname}.json`;
  const body = await snapshot(bucket, hostname, record);

  const written = await bucket.put(key, body, {
    onlyIf: etag === null ? { etagDoesNotMatch: "*" } : { etagMatches: etag },
    httpMetadata: { contentType: "application/json" },
    customMetadata: {
      widefleet_deployment_sequence: String(record.deploymentSequence),
      widefleet_host_generation: String(record.generation),
    },
  });

  if (!written) throw new Error("The publication changed during the transfer");

  const stored = await bucket.get(key);

  if (
    !stored ||
    (await stored.text()) !== body ||
    stored.customMetadata?.["widefleet_deployment_sequence"] !==
      String(record.deploymentSequence) ||
    stored.customMetadata?.["widefleet_host_generation"] !== String(record.generation)
  )
    throw new Error("Could not verify the transferred publication");

  return { record, etag: stored.etag };
};

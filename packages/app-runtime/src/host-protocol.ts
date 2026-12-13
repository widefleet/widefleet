import { z } from "zod";

/** The app runtime's management path that reads and commits host publications. */
export const hostManagementPath = "/.well-known/widefleet/hosts";

const identifier = z.uuid();

export const hostname = z.string().regex(/^[a-z0-9.-]+$/);

// Durable Object location hints. Only the first `get()` of an object applies one.
export const hostLocation = z.enum([
  "wnam",
  "enam",
  "sam",
  "weur",
  "eeur",
  "apac",
  "apac-ne",
  "apac-se",
  "oc",
  "afr",
  "me",
]);

const serving = {
  state: z.literal("serving"),
  appId: identifier,
  version: identifier,
  deploymentSequence: z.number().int().nonnegative(),
};

const removed = {
  state: z.literal("removed"),
  appId: identifier,
  deploymentSequence: z.number().int().nonnegative(),
};

/**
 * What a hostname serves: an immutable app version, or a removal that keeps
 * its owner so a delayed publication of the removed app cannot land later.
 * The deployment sequence orders deployments of the same app.
 */
export const hostPublication = z.discriminatedUnion("state", [
  z.strictObject(serving),
  z.strictObject(removed),
]);

// Each commit increments the generation. A hostname without a record is at generation 0.
const generation = z.number().int().positive();

/** A committed publication. */
export const hostRecord = z.discriminatedUnion("state", [
  z.strictObject({ ...serving, generation }),
  z.strictObject({ ...removed, generation }),
]);

// Direct R2 writes must also invalidate the previous control plane's expected generation.
export const nextHostGeneration = (current: { customMetadata?: Record<string, string> } | null) =>
  String(
    current
      ? generation.parse(Number(current.customMetadata?.["widefleet_host_generation"] ?? 1)) + 1
      : 1,
  );

export type HostPublication = z.infer<typeof hostPublication>;

export type HostRecord = z.infer<typeof hostRecord>;

export const samePublication = (record: HostPublication | null, publication: HostPublication) =>
  record !== null &&
  record.state === publication.state &&
  record.appId === publication.appId &&
  record.deploymentSequence === publication.deploymentSequence &&
  (record.state !== "serving" ||
    (publication.state === "serving" && record.version === publication.version));

export const hostRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("read"), hostname }),
  z.strictObject({ action: z.literal("transfer"), hostname }),
  z.strictObject({
    action: z.literal("commit"),
    hostname,
    // The generation the caller read. A commit applies only if it is still current.
    expected: z.number().int().nonnegative(),
    publication: hostPublication,
  }),
]);

export type HostRequest = z.input<typeof hostRequest>;

export const hostReadResponse = z.strictObject({ record: hostRecord.nullable() });

export const hostCommitResponse = z.discriminatedUnion("committed", [
  z.strictObject({ committed: z.literal(true), record: hostRecord }),
  // Nothing changed; `record` is what the hostname serves instead.
  z.strictObject({ committed: z.literal(false), record: hostRecord.nullable() }),
]);

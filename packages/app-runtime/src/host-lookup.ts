import { publishedApp, publishedHost } from "@platform/contracts";
import { inJurisdiction } from "@platform/contracts/jurisdiction";
import { hostLocation, type HostRecord } from "./host-protocol.ts";
import type { ParentEnvironment, PublishedApp } from "./types.ts";

/**
 * The publication of a hostname could not be read. Callers report it as
 * unavailable, never as an unpublished app, and never fall back to an earlier
 * result.
 */
export class HostUnavailable extends Error {
  constructor(options?: ErrorOptions) {
    super("The app's publication could not be read", options);
  }
}

export type HostEnvironment = Pick<
  ParentEnvironment,
  "WIDEFLEET_PACKAGES" | "WIDEFLEET_HOSTS" | "WIDEFLEET_HOST_LOCATION" | "WIDEFLEET_JURISDICTION"
>;

// Every caller passes the same hint, so a lookup that reaches a hostname
// before its first activation places the object where activation would.
// A jurisdiction bounds the placement itself, so only a configured hint applies there.
export const authority = (
  namespace: NonNullable<HostEnvironment["WIDEFLEET_HOSTS"]>,
  environment: HostEnvironment,
  hostname: string,
) => {
  const locationHint =
    hostLocation.optional().parse(environment.WIDEFLEET_HOST_LOCATION) ??
    (environment.WIDEFLEET_JURISDICTION ? undefined : "weur");

  return inJurisdiction(namespace, environment.WIDEFLEET_JURISDICTION).getByName(
    hostname,
    locationHint ? { locationHint } : {},
  );
};

const versionKey = (appId: string, version: string) => `versions/${appId}/${version}.json`;

// Parsed snapshots of immutable versions, most recently used last. A version
// never changes after activation, so only the authority's answer needs a
// round trip on each request. A manifest may list thousands of paths, so the
// cache is bounded by the snapshots' stored size, not only by their number.
// Only finished reads are kept: a pending read belongs to the request that
// started it and may never settle once that request ends.
const snapshotLimit = 128;

const snapshotBytes = 8 * 1024 * 1024;

type Snapshot = { app: PublishedApp; size: number };

const snapshots = new Map<string, Snapshot>();

const evict = () => {
  let size = 0;

  for (const entry of snapshots.values()) size += entry.size;

  for (const [key, entry] of snapshots) {
    if (snapshots.size <= snapshotLimit && size <= snapshotBytes) break;
    snapshots.delete(key);
    size -= entry.size;
  }
};

const readSnapshot = async (environment: HostEnvironment, appId: string, version: string) => {
  const object = await environment.WIDEFLEET_PACKAGES.get(versionKey(appId, version));

  // The authority names only versions that passed readiness.
  if (!object) throw new Error("The published version is missing");

  return { app: publishedApp.parse(await object.json()), size: object.size };
};

const snapshot = async (
  environment: HostEnvironment,
  hostname: string,
  record: Extract<HostRecord, { state: "serving" }>,
) => {
  const key = `${record.appId}/${record.version}`;
  let entry = snapshots.get(key);

  if (entry) snapshots.delete(key);
  else entry = await readSnapshot(environment, record.appId, record.version);

  snapshots.set(key, entry);
  evict();

  const { app } = entry;

  if (app.appId !== record.appId || app.version !== record.version || app.hostname !== hostname)
    throw new Error("The published version does not belong to this hostname");

  return app;
};

// Installations without the authority keep each hostname's publication in one
// `hosts/` record, which the agent replaces with each activation.
const storedHost = async (environment: HostEnvironment, hostname: string) => {
  const object = await environment.WIDEFLEET_PACKAGES.get(`hosts/${hostname}.json`);

  if (!object) return null;
  const entry = publishedHost.parse(await object.json());

  return "deleted" in entry ? null : entry;
};

const lookup = async <T>(
  environment: HostEnvironment,
  hostname: string,
  hosted: (record: Extract<HostRecord, { state: "serving" }>) => T | Promise<T>,
  stored: (app: PublishedApp) => T,
) => {
  try {
    const namespace = environment.WIDEFLEET_HOSTS;

    if (namespace) {
      const record = await authority(namespace, environment, hostname).lookup(hostname);

      return record?.state === "serving" ? await hosted(record) : null;
    }

    const app = await storedHost(environment, hostname);

    return app ? stored(app) : null;
  } catch (cause) {
    throw new HostUnavailable({ cause });
  }
};

/**
 * The app version serving a hostname, or null when the hostname was never
 * published or its app was removed.
 */
export const lookupServingApp = (environment: HostEnvironment, hostname: string) =>
  lookup(
    environment,
    hostname,
    (record) => snapshot(environment, hostname, record),
    (app) => app,
  );

/** The ID of the app serving a hostname, without reading its version. */
export const servingAppId = (environment: HostEnvironment, hostname: string) =>
  lookup(
    environment,
    hostname,
    (record) => record.appId,
    (app) => app.appId,
  );

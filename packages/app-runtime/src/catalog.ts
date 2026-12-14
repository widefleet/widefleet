import { appSkills, publishedHost, serviceDocumentation } from "@platform/contracts";
import type { ParentEnvironment, PublishedApp } from "./types.ts";
import { reportRuntimeException } from "./runtime-errors.ts";
import { recentReads } from "./recent-reads.ts";
import type { WorkerIdentity } from "./runtime-extension.ts";

export const readApp = async (
  environment: ParentEnvironment,
  key: string,
  identity: Partial<Pick<WorkerIdentity, "appId" | "organizationId">> = {},
) => {
  try {
    const object = await environment.WIDEFLEET_PACKAGES.get(key);

    if (!object) return null;
    const entry = publishedHost.parse(await object.json());

    if ("deleted" in entry) return null;

    if (key.startsWith("hosts/") && key !== `hosts/${entry.hostname}.json`)
      throw new Error("The publication does not belong to this hostname");

    return entry;
  } catch (cause) {
    reportRuntimeException(cause, environment, { operation: "read_app", ...identity });
    throw cause;
  }
};

// Follow-up HTTP requests can reuse a completed read in the same isolate.
// Concurrent misses still read independently. Count from the start of the read
// so a slow response cannot extend the window for an old publication.
const servingFor = 1_000;

const recentlyServed = recentReads<PublishedApp | null>(servingFor);

/** The app a hostname serves to HTTP requests, at most one second old. */
export const readServingApp = (
  environment: ParentEnvironment,
  hostname: string,
  identity: Partial<Pick<WorkerIdentity, "appId" | "organizationId">> = {},
) => recentlyServed(hostname, () => readApp(environment, `hosts/${hostname}.json`, identity));

export const appKey = (app: PublishedApp) => app.version;

// Select documentation by the serving artifact, so failed deployments and rollbacks
// cannot expose another version's signatures.
export const readServiceDocumentation = async (
  environment: ParentEnvironment,
  app: PublishedApp,
) => {
  const object = await environment.WIDEFLEET_PACKAGES.get(
    `apps/${app.appId}/service-documentation/${app.id}.json`,
  );

  if (!object) return null;
  // Documentation of an earlier format counts as none until the app is deployed again.
  const documentation = serviceDocumentation.safeParse(await object.json());

  return documentation.success ? documentation.data : null;
};

// Skills belong to the serving artifact as well. An artifact without skills has no object.
export const readAppSkills = async (environment: ParentEnvironment, app: PublishedApp) => {
  const object = await environment.WIDEFLEET_PACKAGES.get(
    `apps/${app.appId}/skills/${app.id}.json`,
  );

  if (!object) return null;
  const skills = appSkills.safeParse(await object.json());

  return skills.success ? skills.data : null;
};

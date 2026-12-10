import { appSkills, publishedApp, serviceDocumentation } from "@platform/contracts";
import type { ParentEnvironment, PublishedApp } from "./types.ts";
import { reportRuntimeException } from "./runtime-errors.ts";
import type { WorkerIdentity } from "./runtime-extension.ts";

// Reads an immutable `versions/` snapshot. Hostnames resolve through hosts.ts.
export const readApp = async (
  environment: ParentEnvironment,
  key: string,
  identity: Partial<Pick<WorkerIdentity, "appId" | "organizationId">> = {},
) => {
  try {
    const object = await environment.WIDEFLEET_PACKAGES.get(key);

    return object ? publishedApp.parse(await object.json()) : null;
  } catch (cause) {
    reportRuntimeException(cause, environment, { operation: "read_app", ...identity });
    throw cause;
  }
};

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

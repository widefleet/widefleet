import { readApp } from "./catalog.ts";
import { servingApp } from "./hosts.ts";
import type { ParentEnvironment } from "./types.ts";
import type { Start } from "./workflow-protocol.ts";

export const workflowApp = async (start: Start, environment: ParentEnvironment) => {
  const current = await servingApp(environment, start.hostname, {
    appId: start.appId,
  });

  const pinned = await readApp(environment, `versions/${start.appId}/${start.version}.json`, {
    appId: start.appId,
  });

  if (!current || current.appId !== start.appId || !pinned || pinned.appId !== start.appId)
    throw new Error("Workflow app is no longer published");

  return {
    ...pinned,
    network: current.network,
    secretRevision: current.secretRevision ?? 0,
    telemetry: current.telemetry,
    capabilities: Object.fromEntries(
      Object.entries(pinned.capabilities).filter(([name, grant]) => {
        const active = current.capabilities[name];

        return (
          active?.organizationId === grant.organizationId &&
          active.app === grant.app &&
          active.entrypoint === grant.entrypoint
        );
      }),
    ),
  };
};

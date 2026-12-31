import { serviceBindings } from "./worker.ts";
import { readApp } from "./catalog.ts";
import { callerProps, signAppCaller } from "./app-caller.ts";
import type { ParentEnvironment, PublishedApp } from "./types.ts";
import type { Start } from "./workflow-protocol.ts";

export const workflowApp = async (start: Start, environment: ParentEnvironment) => {
  const current = await readApp(environment, `hosts/${start.hostname}.json`, {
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

// Steps act for the person whose call created the instance, like that call did, until their
// day ends; their calls then run without a person. `caller` stays the same, so replaying
// earlier steps takes the same path. Other instances, like other background work, have
// no person or calling app.
export const workflowProps = async (
  start: Start,
  app: PublishedApp,
  environment: ParentEnvironment,
  context: ExecutionContext,
) => {
  const { starter } = start;
  const services = serviceBindings(app, context, 0);

  if (!starter) return { caller: null, callerApp: null, services };

  if (starter.expiresAt <= Date.now())
    return { caller: callerProps(starter.caller), callerApp: null, services };

  return {
    caller: callerProps(starter.caller),
    callerApp: null,
    services,
    callerProof: await signAppCaller(
      environment.WIDEFLEET_CONTROL_TOKEN,
      app.appId,
      starter.organizationId,
      starter.caller,
      starter.expiresAt,
      { workflow: true },
    ),
  };
};

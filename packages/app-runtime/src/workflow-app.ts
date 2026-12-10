import { authRoute, authRouteKey } from "@platform/auth-proxy/publication";
import { readApp } from "./catalog.ts";
import { servingApp } from "./hosts.ts";
import { callerProps, signAppCaller } from "./app-caller.ts";
import type { ParentEnvironment, PublishedApp } from "./types.ts";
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

// The organization the app's sign-in admits people for, which their delegations name.
export const appOrganization = async (
  environment: ParentEnvironment,
  hostname: string,
  appId: string,
) => {
  const value = await environment.AUTH_CONFIG.get(authRouteKey(hostname));

  if (value === null) return undefined;
  const route = authRoute.parse(JSON.parse(value));

  return route.appId === appId ? route.organizationId : undefined;
};

// Steps act for the person whose call created the instance, like that call did, until their
// day ends; their calls then run without a person. `caller` stays the same, so replaying
// earlier steps takes the same path. Other instances, like other background work, have
// no person or calling app.
export const workflowProps = async (
  start: Start,
  app: PublishedApp,
  environment: ParentEnvironment,
) => {
  const { starter } = start;

  if (!starter) return { caller: null, callerApp: null };

  const organizationId =
    starter.expiresAt > Date.now()
      ? await appOrganization(environment, start.hostname, app.appId)
      : undefined;

  if (organizationId === undefined) return { caller: callerProps(starter.caller), callerApp: null };

  return {
    caller: callerProps(starter.caller),
    callerApp: null,
    callerProof: await signAppCaller(
      environment.WIDEFLEET_CONTROL_TOKEN,
      app.appId,
      organizationId,
      starter.caller,
      starter.expiresAt,
      { workflow: true },
    ),
  };
};

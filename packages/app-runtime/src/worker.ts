import { accountConnectionPath, nodeCompatibility } from "@platform/contracts";
import { workerBindings, workerSource, workerTails } from "./worker-definition.ts";
import type { ParentEnvironment, PublishedApp } from "./types.ts";

// The loader runs the factory only when it has no Worker for the name, so app
// code is read from storage only then. Concurrent requests for a cold version
// share one factory run. A binding belongs to the request that created it, and
// the factory runs in the request that calls get(), so it creates the bindings.
// The loader also keeps a failed load under its name, so after a failure the
// version loads again under a new name.
const names = new Map<string, string>();

// An app called through connected apps runs as its own Worker for each call depth, so its
// bindings pass the depth on to the apps it calls.
export const appWorker = (
  app: PublishedApp,
  environment: ParentEnvironment,
  context: ExecutionContext,
  depth = 0,
) => {
  const key = depth ? `${app.version}~${depth}` : app.version;
  const name = names.get(key) ?? key;

  return environment.WIDEFLEET_LOADER.get(name, async () => {
    try {
      return {
        ...(await appSource(app, environment)),
        ...appBindings(app, environment, context, depth),
      };
    } catch (error) {
      if ((names.get(key) ?? key) === name) names.set(key, `${key}~${crypto.randomUUID()}`);

      throw error;
    }
  });
};

export const workerCode = async (
  app: PublishedApp,
  environment: ParentEnvironment,
  context: ExecutionContext,
  workflow?: string,
  workflowSource = WIDEFLEET_WORKFLOW_SOURCE,
) => {
  const bindings = appBindings(app, environment, context);

  return { ...(await appSource(app, environment, workflow, workflowSource)), ...bindings };
};

const definition = (app: PublishedApp) => ({
  scope: `apps/${app.appId}`,
  identity: {
    organizationId: app.organizationId,
    appId: app.appId,
    deploymentId: app.deploymentId,
    buildId: app.metadata.debug?.build_id ?? null,
  },
  metadata: app.metadata,
  modules: app.modules,
  nativeBindings: app.nativeBindings,
  capabilities: Object.keys(app.capabilities),
});

// The bindings, outbound gateway and tails of an app's Worker, created in the
// current request.
const appBindings = (
  app: PublishedApp,
  environment: ParentEnvironment,
  context: ExecutionContext,
  depth = 0,
) => {
  const input = definition(app);
  const bindings = new Map(Object.entries(workerBindings(input, environment, context)));

  if (app.organizationId) {
    bindings.set(
      "WIDEFLEET_IDENTITY",
      context.exports.WorkloadIdentity({
        props: { appId: app.appId, organizationId: app.organizationId, hostname: app.hostname },
      }),
    );
    bindings.set(
      "WIDEFLEET_DIRECTORY",
      context.exports.AppDirectory({
        props: { appId: app.appId, organizationId: app.organizationId, hostname: app.hostname },
      }),
    );
  }

  bindings.set("WIDEFLEET_DEPLOYMENT_ID", app.deploymentId);
  bindings.set("WIDEFLEET_ORIGIN", app.origin ?? `https://${app.hostname}`);

  if (app.organizationId && environment.WIDEFLEET_OAUTH)
    bindings.set(
      "WIDEFLEET_OAUTH_SERVICE",
      context.exports.AppOAuth({
        props: {
          appId: app.appId,
          organizationId: app.organizationId,
          origin: app.origin ?? `https://${app.hostname}`,
        },
      }),
    );
  bindings.set(
    "WIDEFLEET_KEYS",
    context.exports.AppKeys({ props: { appId: app.appId, hostname: app.hostname } }),
  );
  bindings.set(
    "WIDEFLEET_SECRETS",
    context.exports.AppSecrets({ props: { appId: app.appId, revision: app.secretRevision ?? 0 } }),
  );
  bindings.set(
    app.metadata.assets.binding,
    context.exports.Assets({ props: { version: `versions/${app.appId}/${app.version}.json` } }),
  );

  for (const binding of app.metadata.bindings)
    if (binding.type === "workflow")
      bindings.set(
        `WIDEFLEET_WORKFLOW_${binding.name}`,
        context.exports.WorkflowBinding({
          props: { appId: app.appId, hostname: app.hostname, workflow: binding.workflow_name },
        }),
      );

  for (const [name, grant] of Object.entries(app.capabilities)) {
    const sourceOrigin = app.origin ?? `https://${app.hostname}`;
    const props = { ...grant, sourceAppId: app.appId, sourceOrigin, depth };

    // A connector links the app's person here to connect their own account and come back.
    const connectUrl = new URL(`${accountConnectionPath}${name}`, sourceOrigin).href;

    bindings.set(
      `WIDEFLEET_SERVICE_${name}`,
      context.exports.AppService({
        props: app.metadata.web === false ? props : { ...props, connectUrl },
      }),
    );
  }

  return {
    env: Object.fromEntries(bindings),
    globalOutbound: context.exports.Gateway({
      props: { origins: app.network.policy.backend, appId: app.appId },
    }),
    tails: workerTails(environment, context, input.identity, app.telemetry),
  };
};

// The modules and compatibility settings of an app's Worker, which no request owns.
const appSource = async (
  app: PublishedApp,
  environment: ParentEnvironment,
  workflow?: string,
  workflowSource = WIDEFLEET_WORKFLOW_SOURCE,
) => {
  const worker = await workerSource(definition(app), environment);
  const modules = new Map(Object.entries(worker.modules));

  // celld 0.6.2 registers the first builtin import surface it encounters.
  // Import the full namespace before linking app and platform sibling modules.
  modules.set(
    "__widefleet_bootstrap.js",
    `import * as WIDEFLEET_WORKERS from 'cloudflare:workers'; import {callerEntrypoint as WIDEFLEET_CALLER, namedEntrypoint as WIDEFLEET_NAMED} from './__widefleet_bindings.js'; import WIDEFLEET_APP from './__widefleet_app.js'; import * as WIDEFLEET_EXPORTS from ${JSON.stringify(`./${app.metadata.main_module}`)}; export default WIDEFLEET_CALLER(WIDEFLEET_APP); export {Events} from './__widefleet_events.js';
${(app.metadata.entrypoints ?? [])
  .filter((name) => name !== "default")
  .map(
    (name, index) =>
      `const WIDEFLEET_SERVICE_${index} = WIDEFLEET_NAMED(WIDEFLEET_EXPORTS, ${JSON.stringify(name)}); export {WIDEFLEET_SERVICE_${index} as ${name}};`,
  )
  .join("\n")}`,
  );
  modules.set(
    "__widefleet_app.js",
    `import * as app from ${JSON.stringify(`./${app.metadata.main_module}`)}; export default app.default ?? {fetch(){return new Response(null,{status:404});}};`,
  );
  modules.set("__widefleet_events.js", WIDEFLEET_EVENTS_SOURCE);

  if (workflow) {
    const declaration = app.metadata.bindings.find(
      (binding) => binding.type === "workflow" && binding.workflow_name === workflow,
    );

    if (declaration?.type !== "workflow")
      throw new Error("Workflow is not declared in the pinned app version");
    modules.set(
      "__widefleet_workflow.js",
      `export {${declaration.class_name} as default} from ${JSON.stringify(`./${app.metadata.main_module}`)};`,
    );
    modules.set("__widefleet_workflow_runner.js", workflowSource);
    modules.set(
      "__widefleet_bootstrap.js",
      "import * as workers from 'cloudflare:workers'; import './__widefleet_bindings.js'; export {WorkflowRunner} from './__widefleet_workflow_runner.js';",
    );
  }

  return {
    ...worker,
    compatibilityFlags:
      workflow && !nodeCompatibility(app.metadata)
        ? [...new Set([...app.metadata.compatibility_flags, "nodejs_als"])]
        : worker.compatibilityFlags,
    mainModule: "__widefleet_bootstrap.js",
    modules: Object.fromEntries(modules),
  };
};

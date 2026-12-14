import {
  nodeCompatibility,
  type storedModule,
  type workerConfiguration,
} from "@platform/contracts";
import type { z } from "zod";
import type { ParentEnvironment } from "./types.ts";
import { dynamicStorage } from "./native-binding.ts";
import { loadModules } from "./worker-modules.ts";
import { runtimeExtension } from "#runtime-extension";
import type { WorkerIdentity } from "./runtime-extension.ts";
import { reportRuntimeException } from "./runtime-errors.ts";

type Definition = {
  scope: string;
  identity: WorkerIdentity;
  metadata: z.infer<typeof workerConfiguration>;
  modules: z.infer<typeof storedModule>[];
  nativeBindings: Record<string, string>;
  capabilities?: string[];
};

/** A Worker's code and bindings, for a Worker loaded in the current request. */
export const workerDefinition = async (
  input: Definition,
  environment: ParentEnvironment,
  context: Pick<ExecutionContext, "exports">,
) => {
  const env = workerBindings(input, environment, context);

  return { ...(await workerSource(input, environment)), env };
};

/** A Worker's code, which does not depend on a request and can be kept between requests. */
export const workerSource = async (input: Definition, environment: ParentEnvironment) => {
  try {
    return await prepareWorkerSource(input, environment);
  } catch (cause) {
    reportRuntimeException(cause, environment, { operation: "prepare_worker", ...input.identity });
    throw cause;
  }
};

/**
 * A Worker's resource bindings. Each binding is a stub that belongs to the request that creates
 * it, so every request that may load the Worker creates its own.
 */
export const workerBindings = (
  input: Definition,
  environment: ParentEnvironment,
  context: Pick<ExecutionContext, "exports">,
) => {
  try {
    return prepareWorkerBindings(input, environment, context);
  } catch (cause) {
    reportRuntimeException(cause, environment, { operation: "prepare_worker", ...input.identity });
    throw cause;
  }
};

const prepareWorkerBindings = (
  input: Definition,
  environment: ParentEnvironment,
  context: Pick<ExecutionContext, "exports">,
) => {
  const bindings = new Map<string, string | Fetcher>();

  for (const binding of input.metadata.bindings) {
    if (binding.type === "workflow") continue;

    if (binding.type === "plain_text") {
      bindings.set(binding.name, binding.text);
      continue;
    }

    const name = input.nativeBindings[binding.name];

    if (!name || (!environment[name] && !dynamicStorage(environment, name, binding.type)))
      throw new Error("Worker resource is not installed");
    const options = { props: { name } };

    switch (binding.type) {
      case "d1":
        bindings.set(
          `WIDEFLEET_D1_${binding.name}`,
          context.exports.Database({
            props: { name, binding: binding.name, identity: input.identity },
          }),
        );
        break;
      case "r2_bucket":
        bindings.set(
          `WIDEFLEET_R2_${binding.name}`,
          context.exports.Objects({
            props: { name, binding: binding.name, identity: input.identity },
          }),
        );
        break;
      case "kv_namespace":
        bindings.set(
          `WIDEFLEET_KV_${binding.name}`,
          context.exports.KeyValue({
            props: { name, binding: binding.name, identity: input.identity },
          }),
        );
        break;
      case "queue":
        bindings.set(`WIDEFLEET_QUEUE_${binding.name}`, context.exports.Producer(options));
        break;
    }
  }

  return Object.fromEntries(bindings);
};

const prepareWorkerSource = async (input: Definition, environment: ParentEnvironment) => {
  const modules = await loadModules(environment, input.scope, input.modules);
  modules.set(
    "__widefleet_bindings.js",
    `const WIDEFLEET_CONFIGURATION = ${JSON.stringify({ metadata: input.metadata, capabilities: input.capabilities ?? [] })};\n${WIDEFLEET_BINDINGS_SOURCE}`,
  );

  return {
    compatibilityDate: input.metadata.compatibility_date,
    compatibilityFlags: nodeCompatibility(input.metadata)
      ? input.metadata.compatibility_flags
      : [...new Set([...input.metadata.compatibility_flags, "nodejs_als"])],
    modules: Object.fromEntries(modules),
  };
};

export const workerTails = (
  environment: ParentEnvironment,
  context: Pick<ExecutionContext, "exports">,
  identity: WorkerIdentity,
  destination: { url: string; token: string } | null,
) => {
  const tails =
    environment["WIDEFLEET_LOGS"] === "cloudflare"
      ? [context.exports.CloudflareTelemetry({ props: identity })]
      : destination
        ? [context.exports.Telemetry({ props: { ...destination, ...identity } })]
        : [];

  if (runtimeExtension.tail) tails.push(context.exports.RuntimeObserver({ props: identity }));

  return tails;
};

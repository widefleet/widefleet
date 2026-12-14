import type { NativeBindings, ParentEnvironment } from "./types.ts";

// Only self-hosted runtimes supply this binding. The physical ID comes
// from the agent's immutable snapshot, never from an app's storage request.
export const dynamicStorage = (
  environment: ParentEnvironment,
  name: string,
  kind: keyof NativeBindings,
) => kind !== "queue" && /^B_r[0-9a-f]{40}$/.test(name) && environment.WIDEFLEET_STORAGE;

export const nativeBinding = <K extends keyof NativeBindings>(
  environment: ParentEnvironment,
  name: string,
  kind: K,
) => {
  const storage = dynamicStorage(environment, name, kind);

  if (storage) return storage(kind, name.slice(2));

  if (!environment[name]) throw new Error(`Missing native ${kind} binding`);

  // SAFETY: Only the trusted loader selects a native name in immutable loopback props.
  return environment[name] as NativeBindings[K];
};

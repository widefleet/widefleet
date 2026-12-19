import { runtimeVersion } from "@platform/contracts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { readConfiguration, type Configuration } from "./config.ts";
import { runtimeCredential } from "./installation-files.ts";
import { createExecutorChannel } from "./executor-channel.ts";

const controlKey = async (configuration: Configuration) =>
  z
    .string()
    .min(32)
    .parse(
      (
        await readFile(join(configuration.PLATFORM_RUNTIME_DIRECTORY, "control-token"), "utf8")
      ).trim(),
    );

export let executor: ReturnType<typeof createExecutorChannel> | undefined;

// Standalone installation tools and local development can target an explicit runtime.
export const openExecutorChannel = async () => {
  if (!process.env["PLATFORM_APP_RUNTIME_URL"])
    executor = createExecutorChannel(await runtimeCredential(readConfiguration()));
};

export const runtimeManagementRequest = async (
  configuration: Configuration,
  path: string,
  method: string,
  body?: string | null,
  signal?: AbortSignal,
) => {
  if (executor) return executor.dispatch(path, method, body, signal);
  const key = await controlKey(configuration);

  const options: RequestInit = {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    redirect: "error",
    signal: signal ?? AbortSignal.timeout(15_000),
  };

  if (body !== undefined) options.body = body;

  return fetch(new URL(path, configuration.PLATFORM_APP_RUNTIME_URL), options);
};

export const runtimeVersions = async (configuration: Configuration) => {
  if (executor) return executor.versions();

  const response = await runtimeManagementRequest(
    configuration,
    "/.well-known/widefleet/runtime",
    "GET",
  ).catch(() => null);

  if (!response?.ok) return [];

  return [z.object({ runtimeVersion }).parse(await response.json()).runtimeVersion];
};

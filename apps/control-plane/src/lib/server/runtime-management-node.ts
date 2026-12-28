import { runtimeVersion } from "@platform/contracts";
import { join } from "node:path";
import { z } from "zod";
import type { Configuration } from "./config.ts";
import { readOptionalFile } from "./installation-files.ts";
import { activeRuntime } from "./agents.ts";
import { installationOrganizationId } from "../organization.ts";
import type { Database } from "./database.ts";
import { createExecutorChannel } from "./executor-channel.ts";

const controlKey = async (configuration: Configuration) => {
  const key = await readOptionalFile(
    join(configuration.PLATFORM_RUNTIME_DIRECTORY, "control-token"),
  );

  if (!key)
    throw new Error(
      "Direct management requires a shared control-token file. For automatic connections, unset PLATFORM_APP_RUNTIME_URL and set PLATFORM_CONTROL_PLANE_URL on the runtime.",
    );

  return z.string().min(32).parse(key.trim());
};

export let executor: ReturnType<typeof createExecutorChannel> | undefined;

export const openExecutorChannel = async (configuration: Configuration, database: Database) => {
  if (process.env["PLATFORM_APP_RUNTIME_URL"]) {
    await controlKey(configuration);

    return;
  }

  executor = createExecutorChannel(async (token) => {
    const runtime = await activeRuntime(database, token);

    return runtime?.organizationId === installationOrganizationId;
  });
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

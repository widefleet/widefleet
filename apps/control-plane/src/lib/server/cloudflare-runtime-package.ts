import * as contract from "@platform/contracts";
import { recipientKey } from "@platform/contracts/keyring";
import { z } from "zod";
import type { CloudflareBindings } from "./cloudflare-config.ts";
import { InvalidOperation } from "./errors.ts";
import { verifyModules } from "./package-storage.ts";

export const validateCloudflareRuntime = (release: z.infer<typeof contract.runtimeRelease>) => {
  contract.runtimeRelease.parse(release);
  verifyModules(release);

  // Protocol 2 follows R2 publications. A code-only rollback must never
  // reactivate the archived Durable Object records after the transfer.
  if (release.cloudflare !== 2 || release.workflows !== 1)
    throw new InvalidOperation({
      code: "BAD_REQUEST",
      message: "This release does not support Cloudflare runtime protocol 2",
    });
};

export const cloudflareRuntimeUpload = (release: z.infer<typeof contract.runtimeRelease>) => {
  validateCloudflareRuntime(release);
  const body = new FormData();
  body.set("metadata", JSON.stringify({ main_module: release.main }));

  for (const module of release.modules)
    body.set(
      module.name,
      new Blob([module.source], { type: "application/javascript+module" }),
      module.name,
    );

  return body;
};

const readCloudflareRuntime = async (bindings: Pick<CloudflareBindings, "APP_RUNTIME">) => {
  if (!bindings.APP_RUNTIME) throw new Error("App runtime is not configured");

  const response = await bindings.APP_RUNTIME.fetch(
    "https://runtime.internal/.well-known/widefleet/runtime",
    {
      redirect: "manual",
    },
  );

  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Runtime version check failed (HTTP ${response.status})`);
  }

  return response.text();
};

export const readCloudflareRuntimeVersion = async (
  bindings: Pick<CloudflareBindings, "APP_RUNTIME">,
) =>
  z
    .object({ runtimeVersion: contract.runtimeVersion })
    .parse(JSON.parse(await readCloudflareRuntime(bindings))).runtimeVersion;

/** The release and the active runtime key version of the runtime Worker that answers. */
export const readCloudflareRuntimeStatus = async (
  bindings: Pick<CloudflareBindings, "APP_RUNTIME">,
) =>
  z
    .object({ runtimeVersion: contract.runtimeVersion, keyVersion: z.string() })
    .parse(JSON.parse(await readCloudflareRuntime(bindings)));

/** The public key the runtime Worker published for app secret values, or `null` for an earlier one. */
export const readCloudflareAppSecretKey = async (
  bindings: Pick<CloudflareBindings, "APP_RUNTIME">,
) =>
  z
    .object({ appSecretKey: recipientKey.optional() })
    .parse(JSON.parse(await readCloudflareRuntime(bindings))).appSecretKey ?? null;

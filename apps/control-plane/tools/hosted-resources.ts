import type { z } from "zod";
import {
  CloudflareApiError,
  createCloudflareProvisioner,
} from "../src/lib/server/cloudflare-provisioning.ts";
import { hostedResourceNames, type hostedInstallation } from "./hosted-configuration.ts";

// Cloudflare fixes a resource's jurisdiction when it creates it. An installation whose
// resources exist elsewhere would start over with empty ones, so a deployment checks
// this before it changes anything.
export const checkHostedJurisdiction = async (
  installation: z.infer<typeof hostedInstallation>,
  cloudflare: ReturnType<typeof createCloudflareProvisioner>,
) => {
  const deployed = await cloudflare.readNamespace(hostedResourceNames(installation).auth);

  if (deployed && deployed.jurisdiction !== installation.jurisdiction)
    throw new Error(
      `The installation's resources are ${deployed.jurisdiction ? `in the ${deployed.jurisdiction} jurisdiction` : "not in a jurisdiction"}. Choose its jurisdiction before the first deployment.`,
    );
};

export const provisionHostedResources = async (
  installation: z.infer<typeof hostedInstallation>,
  cloudflare: ReturnType<typeof createCloudflareProvisioner>,
  wrangler: (args: string[]) => Promise<void>,
) => {
  const names = hostedResourceNames(installation);
  const restricted = installation.jurisdiction ? ["--jurisdiction", installation.jurisdiction] : [];

  try {
    await cloudflare.call("get R2 bucket", () =>
      cloudflare.client.r2.buckets.get(names.artifacts, cloudflare.buckets),
    );
  } catch (error) {
    if (!(error instanceof CloudflareApiError) || error.status !== 404) throw error;
    await wrangler([
      "r2",
      "bucket",
      "create",
      names.artifacts,
      ...(installation.storageLocation ? ["--location", installation.storageLocation] : restricted),
    ]);
  }

  const namespace = async (name: string) => {
    const existing = await cloudflare.findNamespace(name);

    if (existing) return existing;
    await wrangler(["kv", "namespace", "create", name, ...restricted, "--no-update-config"]);

    return cloudflare.findNamespace(name);
  };

  const auth = await namespace(names.auth);
  const pictures = await namespace(names.pictures);

  // Preserve the existing Hyperdrive's credentials and TLS configuration.
  // Custom verify modes require an uploaded CA; setup only manages caching.
  await wrangler(["hyperdrive", "update", installation.hyperdriveId, "--caching-disabled"]);

  if (!auth) throw new Error("The created Auth KV namespace could not be found");

  if (!pictures) throw new Error("The created user picture KV namespace could not be found");

  return { auth, pictures };
};

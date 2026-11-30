import { WorkerEntrypoint } from "cloudflare:workers";
import { appSecretPreparation, appSecretName } from "@platform/contracts";
import { z } from "zod";
import { encryptSecrets, decryptSecrets } from "./secrets.ts";
import type { ParentEnvironment } from "./types.ts";

const secretKey = (identity: { appId: string; revision: number }) =>
  `app-secrets/${identity.appId}/${identity.revision}.json`;

const snapshot = z.object({ ciphertext: z.string() });

// The control plane reads a revision together with its values, so a retried deployment sends
// the same values again. A used revision with other values comes only from a control plane that
// lost its revision counter, for example after a database restore. Its values are current, but an
// isolate that read the revision before keeps the earlier values while it stays warm.
export const prepareAppSecrets = async (request: Request, environment: ParentEnvironment) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const input = appSecretPreparation.parse(await request.json());
  const path = secretKey(input);
  const ciphertext = await encryptSecrets(environment, "app-secrets", path, input.values);
  await environment.WIDEFLEET_PACKAGES.put(path, JSON.stringify({ ciphertext }));

  return Response.json({ result: { revision: input.revision } });
};

// Opened values of recently read revisions, most recently used last. A
// revision is replaced only after a lost revision counter, so a warm isolate
// reads each one once. Only
// finished reads are kept: a pending read belongs to the request that started
// it and may never settle once that request ends.
const cacheLimit = 64;

const revisions = new Map<string, z.infer<typeof appSecretPreparation>["values"]>();

const revisionValues = async (environment: ParentEnvironment, path: string) => {
  const cached = revisions.get(path);

  if (cached) {
    revisions.delete(path);
    revisions.set(path, cached);

    return cached;
  }

  const stored = await environment.WIDEFLEET_PACKAGES.get(path);

  // A missing revision may still be prepared, so it is not kept.
  if (!stored) return null;

  const values = await decryptSecrets(
    environment,
    "app-secrets",
    path,
    snapshot.parse(await stored.json()).ciphertext,
  );

  revisions.set(path, values);

  for (const key of revisions.keys()) {
    if (revisions.size <= cacheLimit) break;
    revisions.delete(key);
  }

  return values;
};

export class AppSecrets extends WorkerEntrypoint<
  ParentEnvironment,
  { appId: string; revision: number }
> {
  async get(name: string) {
    appSecretName.parse(name);

    // Revision 0 is an app without secrets; it is never prepared.
    const values =
      this.ctx.props.revision > 0
        ? await revisionValues(this.env, secretKey(this.ctx.props))
        : null;

    if (!values || !Object.hasOwn(values, name)) throw new Error("App secret is not configured");

    return values[name];
  }
}

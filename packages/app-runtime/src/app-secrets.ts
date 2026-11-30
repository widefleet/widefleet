import { WorkerEntrypoint } from "cloudflare:workers";
import { appSecretPreparation, appSecretName } from "@platform/contracts";
import { z } from "zod";
import { encryptSecrets, decryptSecrets } from "./secrets.ts";
import type { ParentEnvironment } from "./types.ts";

const secretKey = (identity: { appId: string; revision: number }) =>
  `app-secrets/${identity.appId}/${identity.revision}.json`;

const snapshot = z.object({ ciphertext: z.string() });

type Values = z.infer<typeof appSecretPreparation>["values"];

const read = async (environment: ParentEnvironment, path: string) => {
  const stored = await environment.WIDEFLEET_PACKAGES.get(path);

  if (!stored) return null;
  const { ciphertext } = snapshot.parse(await stored.json());

  return {
    size: stored.size,
    values: await decryptSecrets(environment, "app-secrets", path, ciphertext),
  };
};

const sameValues = (left: Values, right: Values) => {
  const names = Object.keys(left);

  return (
    names.length === Object.keys(right).length &&
    names.every((name) => Object.hasOwn(right, name) && left[name] === right[name])
  );
};

// A revision holds one set of values for good, so every isolate may keep the
// values it read. The control plane reads a revision together with its values,
// so a retried deployment sends the same values again. Other values under a
// used revision come only from a control plane that lost its revision counter,
// for example after a database restore; they are refused, because isolates
// that read the revision before would keep its earlier values.
export const prepareAppSecrets = async (request: Request, environment: ParentEnvironment) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const input = appSecretPreparation.parse(await request.json());
  const path = secretKey(input);

  for (;;) {
    const existing = await read(environment, path);

    if (existing) {
      if (sameValues(existing.values, input.values))
        return Response.json({ result: { revision: input.revision } });

      return Response.json(
        { error: { message: "This secret revision already holds other values" } },
        { status: 409 },
      );
    }

    const ciphertext = await encryptSecrets(environment, "app-secrets", path, input.values);

    // A concurrent preparation of the same revision may win; compare with its values instead.
    const written = await environment.WIDEFLEET_PACKAGES.put(path, JSON.stringify({ ciphertext }), {
      onlyIf: { etagDoesNotMatch: "*" },
    });

    if (written) return Response.json({ result: { revision: input.revision } });
  }
};

// Decrypted values of recently read revisions, most recently used last. The
// parent isolate holds the keyring that opens every revision anyway, so keeping
// opened values adds no exposure. Bounded by count and by stored size.
const cacheLimit = 256;

const cacheBytes = 4 * 1024 * 1024;

type Entry = { values: Promise<Values | null>; size: number };

const revisions = new Map<string, Entry>();

const evict = () => {
  let size = 0;

  for (const entry of revisions.values()) size += entry.size;

  for (const [path, entry] of revisions) {
    if (revisions.size <= cacheLimit && size <= cacheBytes) break;
    revisions.delete(path);
    size -= entry.size;
  }
};

const revisionValues = async (environment: ParentEnvironment, path: string) => {
  let entry = revisions.get(path);

  if (entry) revisions.delete(path);
  else {
    const created: Entry = {
      size: 0,
      values: read(environment, path).then((stored) => {
        if (!stored) return null;
        created.size = stored.size;
        evict();

        return stored.values;
      }),
    };

    // A revision that is missing may still be prepared, so only values stay.
    created.values.then(
      (values) => {
        if (!values && revisions.get(path) === created) revisions.delete(path);
      },
      () => {
        if (revisions.get(path) === created) revisions.delete(path);
      },
    );
    entry = created;
  }

  revisions.set(path, entry);
  evict();

  return entry.values;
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

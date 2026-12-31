import { WorkerEntrypoint } from "cloudflare:workers";
import {
  appSecretChange,
  appSecretChangeResult,
  appSecretContext,
  appSecretName,
  appSecretPreparation,
  appSecretValue,
} from "@platform/contracts";
import { z } from "zod";
import { encryptSecrets, decryptSecrets, receiveText } from "./secrets.ts";
import type { ParentEnvironment } from "./types.ts";

const secretKey = (identity: { appId: string; revision: number }) =>
  `app-secrets/${identity.appId}/${identity.revision}.json`;

const snapshot = z.object({ ciphertext: z.string() });

type Identity = { appId: string; revision: number };

type Values = z.infer<typeof appSecretPreparation>["values"];

const writeSnapshot = async (
  environment: ParentEnvironment,
  identity: Identity,
  values: Values,
) => {
  const path = secretKey(identity);
  const ciphertext = await encryptSecrets(environment, "app-secrets", path, values);
  await environment.WIDEFLEET_PACKAGES.put(path, JSON.stringify({ ciphertext }));
};

/** The stored values of a revision, or `null` when the runtime holds none. */
const readSnapshot = async (environment: ParentEnvironment, identity: Identity) => {
  const path = secretKey(identity);
  const stored = await environment.WIDEFLEET_PACKAGES.get(path);

  if (!stored) return null;

  return decryptSecrets(
    environment,
    "app-secrets",
    path,
    snapshot.parse(await stored.json()).ciphertext,
  );
};

// The control plane reads a revision together with its values, so a retried deployment sends
// the same values again. A used revision with other values comes only from a control plane that
// lost its revision counter, for example after a database restore. Its values are current, but an
// isolate that read the revision before keeps the earlier values while it stays warm.
export const prepareAppSecrets = async (request: Request, environment: ParentEnvironment) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const input = appSecretPreparation.parse(await request.json());
  await writeSnapshot(environment, input, input.values);

  return Response.json({ result: { revision: input.revision } });
};

// A change names the values to carry over from the base revision and brings the others sealed to
// the runtime's public key, so whoever stores and forwards a change cannot read any value. The
// earlier values exist nowhere else: a change that keeps a name the runtime does not hold is
// refused. Delivering a change again writes the same values.
export const changeAppSecrets = async (request: Request, environment: ParentEnvironment) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });

  try {
    const input = appSecretChange.parse(await request.json());

    const base =
      input.keep.length > 0
        ? await readSnapshot(environment, { appId: input.appId, revision: input.base })
        : {};

    const values = new Map<string, string>();

    for (const name of input.keep) {
      const value = base && Object.hasOwn(base, name) ? base[name] : undefined;

      if (value === undefined)
        return Response.json(
          { error: `The runtime does not hold the app secret ${name} of the base revision` },
          { status: 409 },
        );

      values.set(name, value);
    }

    for (const [name, sealed] of Object.entries(input.set))
      values.set(
        name,
        appSecretValue.parse(
          await receiveText(
            environment,
            "app-secret-delivery",
            appSecretContext(input.appId, name),
            sealed,
          ),
        ),
      );

    await writeSnapshot(environment, input, Object.fromEntries(values));

    return Response.json({
      result: appSecretChangeResult.parse({
        revision: input.revision,
        names: [...values.keys()].sort(),
      }),
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    );
  }
};

// The opened values of each app's latest read revision. A revision is replaced
// only after a lost revision counter, so a warm isolate reads each one once,
// and a new revision takes the place of the app's earlier one. Only finished
// reads are kept: a pending read belongs to the request that started it and
// may never settle once that request ends.
const opened = new Map<string, { revision: number; values: Values }>();

const revisionValues = async (environment: ParentEnvironment, identity: Identity) => {
  const cached = opened.get(identity.appId);

  if (cached?.revision === identity.revision) return cached.values;
  const values = await readSnapshot(environment, identity);

  // A missing revision may still be prepared, so it is not kept.
  if (!values) return null;

  opened.set(identity.appId, { revision: identity.revision, values });

  return values;
};

export class AppSecrets extends WorkerEntrypoint<ParentEnvironment, Identity> {
  async get(name: string) {
    appSecretName.parse(name);

    // Revision 0 is an app without secrets; it is never prepared.
    const values =
      this.ctx.props.revision > 0 ? await revisionValues(this.env, this.ctx.props) : null;

    const value = values && Object.hasOwn(values, name) ? values[name] : undefined;

    if (value === undefined) throw new Error("App secret is not configured");

    return value;
  }
}

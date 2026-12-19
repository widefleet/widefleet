import * as contract from "@platform/contracts";
import {
  recipientKey,
  sealFor,
  sealedContext,
  sealedForRecipient,
  sealedKeyId,
  type RecipientKey,
} from "@platform/contracts/keyring";
import { Result } from "better-result";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { managedApp, readableApp, enqueueDeployment, presentDeployment } from "./apps.ts";
import type { Database, DatabaseExecutor } from "./database.ts";
import type { HostedExecution } from "./deployment-execution.ts";
import type { Principal } from "./identity.ts";
import {
  apps,
  artifacts,
  cloudflareOperations,
  deployments,
  organizationRuntimes,
} from "./schema.ts";
import type { SecretEncryption } from "./secret-encryption.ts";
import { InvalidOperation } from "./errors.ts";
import { requireAgentExecution } from "./organization-runtime.ts";
import { readOnly, transact, type Transaction } from "./transactions.ts";

// What the control plane stores of each secret. `null` is a value that only
// the runtime holds, as part of the applied revision. A string is a value the
// runtime has not confirmed yet: sealed by the client to the runtime's public
// key, which the control plane cannot open, or, where the runtime had
// published no key when the value was saved, encrypted with the
// installation's keyring. A deployment delivers the strings and drops them
// once the runtime holds them; see appSecretDelivery and confirmAppSecrets.
export const storedAppSecrets = z.record(contract.appSecretName, z.string().min(1).nullable());

const encoder = new TextEncoder();

type AppIdentity = Pick<typeof apps.$inferSelect, "id" | "organizationId">;

const secretContext = (app: AppIdentity, name: string) =>
  ({ kind: "app-secret", organizationId: app.organizationId, appId: app.id, name }) as const;

/** The key an organization's agent reported for its runtime, or `null` before it did. */
export const reportedSecretKey = async (executor: DatabaseExecutor, organizationId: string) => {
  const [execution] = await executor
    .select({ appSecretKey: organizationRuntimes.appSecretKey })
    .from(organizationRuntimes)
    .where(eq(organizationRuntimes.organizationId, organizationId));

  return execution?.appSecretKey ? recipientKey.parse(execution.appSecretKey) : null;
};

/**
 * Accepts a value the client sent unsealed, which the control plane reads and
 * encrypts. Only a runtime that published no key needs that: once it has one,
 * every client seals to it, and a value sent unsealed is refused so that none
 * reaches the control plane through an older client.
 */
const acceptValue = (
  encryption: SecretEncryption,
  key: RecipientKey | null,
  app: AppIdentity,
  name: string,
  value: string,
) => {
  if (key)
    throw new InvalidOperation({
      code: "BAD_REQUEST",
      message:
        "The secret's value was sent unencrypted. Update the Widefleet CLI, which encrypts it for the app runtime before sending. API clients seal the value to the runtime's sealing key.",
    });

  return encryption.encrypt(secretContext(app, name), value);
};

/**
 * What a deployment sends the runtime so that it holds the app's current
 * secrets. A runtime that published a key receives a change that it alone can
 * open: the names it already holds to keep, and the values it does not hold
 * yet, with those the control plane encrypted itself sealed to that key on
 * the way. An earlier runtime receives the values, which the control plane can
 * only provide while it encrypted every one of them itself.
 */
export const appSecretDelivery = async (
  encryption: SecretEncryption,
  app: AppIdentity &
    Pick<typeof apps.$inferSelect, "secrets" | "secretRevision" | "appliedSecretRevision">,
  key: RecipientKey | null,
) => {
  const secrets = Object.entries(storedAppSecrets.parse(app.secrets));

  const pending = secrets.flatMap(([name, value]) =>
    value === null ? [] : [[name, value] as const],
  );

  // Revision 0 is an app without secrets, which the runtime never stores.
  if (app.secretRevision === 0)
    return {
      kind: "values",
      preparation: contract.appSecretPreparation.parse({ appId: app.id, revision: 0, values: {} }),
    } as const;

  // Without pending values this change only confirms that the runtime still
  // holds every name, which no other copy could replace.
  if (key)
    return {
      kind: "change",
      change: contract.appSecretChange.parse({
        appId: app.id,
        base: Math.min(app.appliedSecretRevision ?? 0, app.secretRevision),
        revision: app.secretRevision,
        keep: secrets.flatMap(([name, value]) => (value === null ? [name] : [])).sort(),
        set: Object.fromEntries(
          await Promise.all(
            pending.map(
              async ([name, value]) =>
                [
                  name,
                  sealedForRecipient(value)
                    ? value
                    : await sealFor(
                        key,
                        contract.appSecretContext(app.id, name),
                        encoder.encode(await encryption.decrypt(secretContext(app, name), value)),
                      ),
                ] as const,
            ),
          ),
        ),
      }),
    } as const;

  const unreadable = secrets
    .filter(([, value]) => value === null || sealedForRecipient(value))
    .map(([name]) => name)
    .sort();

  if (unreadable.length > 0)
    throw new InvalidOperation({
      code: "CONFLICT",
      message: `Only a runtime that accepts sealed app secrets can keep or open ${unreadable.join(", ")}. Update the agent and the app runtime, or set these secrets again.`,
    });

  return {
    kind: "values",
    preparation: contract.appSecretPreparation.parse({
      appId: app.id,
      revision: app.secretRevision,
      values: Object.fromEntries(
        await Promise.all(
          pending.map(
            async ([name, value]) =>
              [name, await encryption.decrypt(secretContext(app, name), value)] as const,
          ),
        ),
      ),
    }),
  } as const;
};

/**
 * Records that the runtime holds a delivered revision. After a change, the
 * runtime's copy is the only one: the control plane drops every value of the
 * revision and keeps the names. A secret saved since the delivery changed the
 * revision, so its value stays until a later delivery.
 */
export const confirmAppSecrets = async (
  transaction: Transaction,
  appId: string,
  revision: number,
  delivered: "change" | "values",
) => {
  await transaction.update(apps).set({ appliedSecretRevision: revision }).where(eq(apps.id, appId));

  if (delivered === "change")
    await transaction
      .update(apps)
      .set({
        secrets: sql`(select coalesce(jsonb_object_agg(name, 'null'::jsonb), '{}'::jsonb) from jsonb_object_keys(${apps.secrets}) as name)`,
      })
      .where(and(eq(apps.id, appId), eq(apps.secretRevision, revision)));
};

/**
 * Accepts a value the client sealed itself. The control plane cannot read it
 * and checks what the sealed value states: that it was sealed to the runtime's
 * current key for this secret of this app.
 */
const acceptSealed = (key: RecipientKey | null, app: AppIdentity, name: string, sealed: string) => {
  if (!key)
    throw new InvalidOperation({
      code: "BAD_REQUEST",
      message: "The app runtime accepts no sealed values. Send the value instead.",
    });

  if (
    !sealedForRecipient(sealed) ||
    sealedContext(sealed) !== contract.appSecretContext(app.id, name)
  )
    throw new InvalidOperation({
      code: "BAD_REQUEST",
      message: "The sealed value was not sealed for this secret",
    });

  if (sealedKeyId(sealed) !== key.kid)
    throw new InvalidOperation({
      code: "CONFLICT",
      message: "The app runtime's key changed. Read the app's secrets and seal the value again.",
    });

  return sealed;
};

const status = async (
  transaction: DatabaseExecutor,
  app: typeof apps.$inferSelect,
  sealingKey: RecipientKey | null,
) => {
  const [deployment] = app.secretDeploymentId
    ? await transaction.select().from(deployments).where(eq(deployments.id, app.secretDeploymentId))
    : [];

  // The latest accepted code, which secret changes redeploy. Cloudflare accepts
  // deployments in its own order, which can differ from their request times.
  const [latest] = await transaction
    .select({ metadata: artifacts.metadata })
    .from(deployments)
    .innerJoin(artifacts, eq(artifacts.id, deployments.artifactId))
    .leftJoin(cloudflareOperations, eq(cloudflareOperations.id, deployments.id))
    .where(eq(deployments.appId, app.id))
    .orderBy(
      sql`${cloudflareOperations.sequence} desc nulls last`,
      desc(deployments.createdAt),
      desc(deployments.id),
    )
    .limit(1);

  return contract.appSecretStatus.parse({
    names: Object.keys(storedAppSecrets.parse(app.secrets)).sort(),
    required: latest ? (contract.workerMetadata.parse(latest.metadata).required_secrets ?? []) : [],
    revision: app.secretRevision,
    appliedRevision: app.appliedSecretRevision,
    deployment: deployment ? presentDeployment(deployment) : null,
    sealingKey,
  });
};

/**
 * Saves sealed secret changes, `null` deleting one, on an app whose row the
 * transaction locks. Secret edits and a template's first deployment save them
 * alike.
 */
export const saveAppSecrets = async (
  transaction: Transaction,
  app: typeof apps.$inferSelect,
  changes: Readonly<Record<string, string | null>>,
  { hosted, variables }: { hosted: boolean; variables: number },
) => {
  if (!hosted) await requireAgentExecution(transaction, app.organizationId, "App secrets");

  if (app.state === "deleting")
    throw new InvalidOperation({ code: "CONFLICT", message: "App is being deleted" });
  const secrets = new Map(Object.entries(storedAppSecrets.parse(app.secrets)));

  for (const [name, value] of Object.entries(changes))
    if (value === null) secrets.delete(name);
    else secrets.set(name, value);

  if (secrets.size + variables > contract.appEnvironmentMaxBindings)
    throw new InvalidOperation({
      code: "BAD_REQUEST",
      message: "App variables and secrets exceed the binding limit",
    });

  const [updated] = await transaction
    .update(apps)
    .set({ secrets: Object.fromEntries(secrets), secretRevision: app.secretRevision + 1 })
    .where(eq(apps.id, app.id))
    .returning();

  if (!updated) throw new Error("App secret update returned no row");

  return updated;
};

export const createAppSecrets = (
  database: Database,
  encryption: SecretEncryption,
  execution?: HostedExecution,
) => {
  /** The key of the runtime that serves the organization's apps, or `null` when it published none. */
  const runtimeKey = async (executor: DatabaseExecutor, organizationId: string) => {
    if (!execution) return reportedSecretKey(executor, organizationId);
    const key = await execution.appSecretKey();

    if (key.isErr()) throw key.error;

    return key.value;
  };

  return {
    /** The key to which the organization's clients seal, or `null` while its runtime published none. */
    sealingKey: (principal: Principal) =>
      readOnly(database, async (executor) =>
        Result.ok(await runtimeKey(executor, principal.application.organizationId)),
      ),
    /** The secrets a template install provides for its app, as saveAppSecrets takes them. */
    install: (
      app: AppIdentity,
      provided: Pick<z.infer<typeof contract.templateInstallInput>, "secrets" | "sealedSecrets">,
    ) =>
      readOnly(database, async (executor) => {
        const key = await runtimeKey(executor, app.organizationId);

        return Result.ok(
          Object.fromEntries([
            ...(await Promise.all(
              Object.entries(provided.secrets).map(
                async ([name, value]) =>
                  [name, await acceptValue(encryption, key, app, name, value)] as const,
              ),
            )),
            ...Object.entries(provided.sealedSecrets).map(
              ([name, sealed]) => [name, acceptSealed(key, app, name, sealed)] as const,
            ),
          ]),
        );
      }),
    read: (principal: Principal, appId: string) =>
      readOnly(database, async (transaction) => {
        const access = await readableApp(transaction, principal, appId);

        if (access.isErr()) return access;

        // Reading the names must not depend on the runtime. Saving a value without
        // the key then fails when the runtime's key still cannot be read.
        const key = await runtimeKey(transaction, access.value.organizationId).catch(() => null);

        return Result.ok(await status(transaction, access.value, key));
      }),
    /** Saves a value, one the client sealed to the runtime's key, or with `null` deletes the secret. */
    set: async (
      principal: Principal,
      appId: string,
      name: string,
      update: z.infer<typeof contract.appSecretUpdate> | null,
    ) => {
      contract.appSecretName.parse(name);

      if (update !== null) contract.appSecretUpdate.parse(update);
      const requestId = crypto.randomUUID();

      const prepared = await transact(database, async (transaction) => {
        const access = await managedApp(transaction, principal, appId);

        if (access.isErr()) return access;
        const app = access.value;

        // A secret edit must not roll a pending code deployment back to the last
        // serving artifact. Follow the latest accepted code selection.
        const [active] = await transaction
          .select({ artifactId: deployments.artifactId })
          .from(deployments)
          .where(eq(deployments.appId, appId))
          .orderBy(desc(deployments.createdAt), desc(deployments.id))
          .limit(1);

        const [artifact] = active
          ? await transaction.select().from(artifacts).where(eq(artifacts.id, active.artifactId))
          : [];

        const variables = artifact
          ? contract.workerMetadata
              .parse(artifact.metadata)
              .bindings.filter((binding) => binding.type === "plain_text").length
          : 0;

        const key = await runtimeKey(transaction, app.organizationId);

        const updated = await saveAppSecrets(
          transaction,
          app,
          {
            [name]:
              update === null
                ? null
                : update.sealed === undefined
                  ? await acceptValue(encryption, key, app, name, update.value ?? "")
                  : acceptSealed(key, app, name, update.sealed),
          },
          { hosted: Boolean(execution), variables },
        );

        const deployment = active
          ? (
              await enqueueDeployment(transaction, updated, active.artifactId, requestId, {
                hosted: Boolean(execution),
                secretChange: true,
              })
            ).unwrap()
          : null;

        if (deployment)
          await transaction
            .update(apps)
            .set({ secretDeploymentId: deployment.id })
            .where(eq(apps.id, appId));

        return Result.ok({ ...(await status(transaction, updated, key)), deployment });
      });

      if (prepared.isErr() || !execution || !prepared.value.deployment) return prepared;

      const deployed = await execution.deploy(
        prepared.value.deployment,
        requestId,
        false,
        undefined,
        {
          refreshSecrets: true,
        },
      );

      if (deployed.isErr()) return Result.err(deployed.error);

      return Result.ok({ ...prepared.value, deployment: deployed.value });
    },
  };
};

import * as contract from "@platform/contracts";
import { Result } from "better-result";
import { and, eq, gt, sql } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { checkCapabilityNames } from "./capability-changes.ts";
import { saveAppSecrets } from "./app-secrets.ts";
import { appUrl, enqueueDeployment, managedApp } from "./apps.ts";
import { hashAsset } from "./asset-hash.ts";
import type { Configuration } from "./config.ts";
import type { Database } from "./database.ts";
import { InvalidOperation } from "./errors.ts";
import type { Principal } from "./identity.ts";
import type { HostedExecution } from "./deployment-execution.ts";
import { artifacts, deployments, uploadSessions } from "./schema.ts";
import { sourceOperation, type SourceBackend } from "./source-backend.ts";
import type { ArtifactStorage } from "./storage.ts";
import { transact, type Transaction } from "./transactions.ts";
import { encodeDocumentation, storeDocumentation } from "./artifact-documentation.ts";
import { encodeSkills, matchStoredSkills, storeSkills } from "./artifact-skills.ts";
import { checkAppSkills } from "@platform/app-runtime/skills";
import { prepareModules, storeModules, type WorkerModule } from "./worker-modules.ts";

const getSession = async (
  transaction: Transaction,
  principal: Principal,
  appId: string,
  sessionId: string,
) => {
  const [session] = await transaction
    .select()
    .from(uploadSessions)
    .where(
      and(
        eq(uploadSessions.id, sessionId),
        eq(uploadSessions.appId, appId),
        eq(uploadSessions.userId, principal.id),
        gt(uploadSessions.expiresAt, new Date()),
      ),
    );

  if (!session)
    return Result.err(
      new InvalidOperation({ code: "NOT_FOUND", message: "Upload session not found or expired" }),
    );

  return Result.ok({ ...session, manifest: contract.assetManifest.parse(session.manifest) });
};

/** The conflict of a first deployment to an app that was deployed meanwhile. */
export const appAlreadyDeployed = "The app already has a deployment";

export const createUploadService = (
  database: Database,
  storage: ArtifactStorage,
  configuration: Configuration,
  execution?: Pick<HostedExecution, "deploy">,
  source?: SourceBackend,
) => ({
  start: (principal: Principal, appId: string, manifest: z.infer<typeof contract.assetManifest>) =>
    transact(database, (transaction) =>
      Result.gen(async function* () {
        const record = yield* Result.await(managedApp(transaction, principal, appId));

        if (record.state === "deleting")
          return yield* new InvalidOperation({ code: "CONFLICT", message: "App is being deleted" });

        const inventory = yield* Result.await(storage.assetInventory(appId));
        const missing = new Set<string>();

        for (const entry of Object.values(manifest)) {
          if (inventory.get(entry.hash) !== entry.size) missing.add(entry.hash);
        }

        const id = crypto.randomUUID();
        const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
        await transaction
          .insert(uploadSessions)
          .values({ id, appId, userId: principal.id, manifest, expiresAt });

        return Result.ok({
          id,
          expiresAt: expiresAt.toISOString(),
          missing: [...missing],
          url: appUrl(record.hostname, configuration.APP_HTTPS_PORT),
        });
      }),
    ),
  putAsset: (
    principal: Principal,
    appId: string,
    sessionId: string,
    hash: string,
    bytes: Uint8Array,
  ) =>
    transact(database, (transaction) =>
      Result.gen(async function* () {
        const record = yield* Result.await(managedApp(transaction, principal, appId));

        if (record.state === "deleting")
          return yield* new InvalidOperation({ code: "CONFLICT", message: "App is being deleted" });

        const session = yield* Result.await(getSession(transaction, principal, appId, sessionId));

        const references = Object.entries(session.manifest).filter(
          ([, entry]) => entry.hash === hash,
        );

        if (references.length === 0)
          return yield* new InvalidOperation({
            code: "BAD_REQUEST",
            message: "Asset is not part of this upload manifest",
          });

        for (const [path, entry] of references) {
          if (entry.size !== bytes.byteLength || hashAsset(path, bytes) !== hash) {
            return yield* new InvalidOperation({
              code: "BAD_REQUEST",
              message: "Asset bytes do not match the manifest hash and size",
            });
          }
        }

        yield* Result.await(
          storage.put(`apps/${appId}/assets/${hash}`, bytes, "application/octet-stream"),
        );

        return Result.ok({ uploaded: true });
      }),
    ),
  publish: async (
    principal: Principal,
    appId: string,
    metadata: z.infer<typeof contract.workerMetadata>,
    documentation: z.infer<typeof contract.serviceDocumentation> | null,
    skills: Record<string, string> | null,
    modules: WorkerModule[],
    requestId: string,
    options: {
      firstDeployment?: boolean;
      /** Encrypted secrets saved before this deployment, as a template install provides them. */
      secrets?: Readonly<Record<string, string>>;
    } = {},
  ) => {
    // Skills explain an app's API, so an app without service entrypoints publishes none.
    const published =
      skills &&
      metadata.entrypoints?.some((entrypoint) => entrypoint !== contract.userConnectionEntrypoint)
        ? skills
        : null;

    // Checked before the app is locked: skills reach agents only as published, so
    // an invalid skill fails the deployment with the reason.
    const checked = published
      ? await Result.tryPromise({
          try: () => checkAppSkills(published),
          catch: (cause) =>
            new InvalidOperation({
              code: "BAD_REQUEST",
              message: cause instanceof Error ? cause.message : "Invalid skills",
            }),
        })
      : Result.ok(null);

    if (checked.isErr()) return checked;
    const encodedSkills = checked.value && encodeSkills(checked.value);

    const prepared = await transact(database, (transaction) =>
      Result.gen(async function* () {
        const locked = yield* Result.await(managedApp(transaction, principal, appId));

        if (locked.state === "deleting")
          return yield* new InvalidOperation({ code: "CONFLICT", message: "App is being deleted" });

        // managedApp holds the app's row lock until the deployment is queued, so
        // no other publish can deploy the app between this check and the queue.
        if (options.firstDeployment) {
          const [deployed] = await transaction
            .select({ id: deployments.id })
            .from(deployments)
            .where(eq(deployments.appId, appId))
            .limit(1);

          if (deployed)
            return yield* new InvalidOperation({ code: "CONFLICT", message: appAlreadyDeployed });
        }

        const variables = metadata.bindings.filter((binding) => binding.type === "plain_text");

        // A template install saves its secrets here, under the app lock. Cloudflare
        // accepts the deployment later, so another deployment prepared meanwhile can
        // still be accepted first and reject the install, while the app keeps the
        // install's secrets. Whoever can deploy to the app can read them anyway.
        const record = options.secrets
          ? await saveAppSecrets(transaction, locked, options.secrets, {
              hosted: Boolean(execution),
              variables: variables.length,
            })
          : locked;

        if (
          metadata.source &&
          contract.sourceRevision.parse(metadata.source).branch !==
            (record.parentId ? record.sourceBranch : "main")
        )
          return yield* new InvalidOperation({
            code: "BAD_REQUEST",
            message: "The deployment source branch does not match this app",
          });

        if (
          metadata.source &&
          (!source ||
            !(await sourceOperation(() =>
              source.hasCommit(
                record.parentId ?? record.id,
                contract.sourceRevision.parse(metadata.source).commit,
              ),
            )))
        )
          return yield* new InvalidOperation({
            code: "BAD_REQUEST",
            message: "The deployment source commit is not stored in this app's repository",
          });
        checkCapabilityNames(metadata, contract.capabilityGrants.parse(record.capabilities));

        if (
          Object.keys(z.record(z.string(), z.string()).parse(record.secrets)).length +
            variables.length >
          contract.appEnvironmentMaxBindings
        )
          return yield* new InvalidOperation({
            code: "BAD_REQUEST",
            message: "App variables and secrets exceed the binding limit",
          });

        const session = yield* Result.await(
          getSession(transaction, principal, appId, metadata.assets.upload_session),
        );

        const inventory = yield* Result.await(storage.assetInventory(appId));

        for (const entry of Object.values(session.manifest)) {
          if (inventory.get(entry.hash) !== entry.size)
            return yield* new InvalidOperation({
              code: "CONFLICT",
              message: "Upload all missing assets before publishing the worker",
            });
        }

        const storedModules = yield* prepareModules(metadata.main_module, modules, metadata.debug);
        const documented = documentation?.entrypoints.map((entry) => entry.name) ?? [];

        if (
          new Set(documented).size !== documented.length ||
          documented.some((name) => !metadata.entrypoints?.includes(name))
        )
          return yield* new InvalidOperation({
            code: "BAD_REQUEST",
            message: "Documentation must reference unique published entrypoints",
          });

        // Stored once with the short names every reader shows and accepts.
        const encoded = documentation
          ? encodeDocumentation(contract.shortenTypeNames(documentation))
          : null;

        const artifactId = session.id;

        if (metadata.debug) {
          // managedApp holds this app's row lock until commit, serializing the
          // build identity check and artifact insertion across concurrent publishes.
          const [sameBuild] = await transaction
            .select({ modules: artifacts.modules, metadata: artifacts.metadata })
            .from(artifacts)
            .where(
              and(
                eq(artifacts.appId, appId),
                sql`${artifacts.metadata}->'debug'->>'build_id' = ${metadata.debug.build_id}`,
              ),
            )
            .limit(1);

          if (
            sameBuild &&
            (!isDeepStrictEqual(sameBuild.modules, storedModules) ||
              !isDeepStrictEqual(
                contract.workerMetadata.parse(sameBuild.metadata).debug,
                metadata.debug,
              ))
          )
            return yield* new InvalidOperation({
              code: "CONFLICT",
              message:
                "This build version already refers to different code or source maps; rebuild with a new version",
            });
        }

        const [request] = await transaction
          .select({ artifactId: deployments.artifactId })
          .from(deployments)
          .where(and(eq(deployments.appId, appId), eq(deployments.requestId, requestId)));

        if (request && request.artifactId !== artifactId)
          return yield* new InvalidOperation({
            code: "CONFLICT",
            message: "The request ID already refers to another artifact",
          });

        const [existing] = await transaction
          .select()
          .from(artifacts)
          .where(eq(artifacts.id, artifactId));

        if (existing) {
          if (
            !isDeepStrictEqual(existing.metadata, metadata) ||
            !isDeepStrictEqual(existing.documentation, encoded?.summary ?? null) ||
            !isDeepStrictEqual(existing.modules, storedModules)
          ) {
            return yield* new InvalidOperation({
              code: "CONFLICT",
              message: "This upload session already contains a different worker",
            });
          }

          yield* Result.await(matchStoredSkills(storage, appId, artifactId, encodedSkills));

          return enqueueDeployment(transaction, record, artifactId, requestId, {
            hosted: Boolean(execution),
          });
        }

        yield* Result.await(storeModules(storage, `apps/${appId}`, modules));

        yield* Result.await(storeDocumentation(storage, appId, artifactId, encoded));

        yield* Result.await(storeSkills(storage, appId, artifactId, encodedSkills));

        await transaction.insert(artifacts).values({
          id: artifactId,
          appId,
          metadata,
          manifest: session.manifest,
          modules: storedModules,
          documentation: encoded?.summary ?? null,
        });

        return enqueueDeployment(transaction, record, artifactId, requestId, {
          hosted: Boolean(execution),
        });
      }),
    );

    if (prepared.isErr() || !execution) return prepared;

    return execution.deploy(prepared.value, requestId, false, principal, {
      ...(options.firstDeployment && { firstDeployment: true }),
    });
  },
});

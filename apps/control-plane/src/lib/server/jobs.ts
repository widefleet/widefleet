import { appUrl } from "./apps.ts";
import { finishAppRemoval } from "./app-removal.ts";
import { storedAppSecrets } from "./app-secrets.ts";
import * as contract from "@platform/contracts";
import { Result } from "better-result";
import { and, eq, gt, inArray, lt, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Database } from "./database.ts";
import { enqueueAppRemoval } from "./apps.ts";
import { InvalidOperation, StorageUnavailable } from "./errors.ts";
import {
  agents,
  apps,
  artifacts,
  deploymentEvents,
  deployments,
  organizationRuntimes,
  jobReceipts,
  jobs,
} from "./schema.ts";
import {
  ensureOrganizationRuntime,
  loadRuntime,
  runtimeReference,
  type BundledRuntime,
} from "./runtime-releases.ts";
import type { SecretEncryption } from "./secret-encryption.ts";
import { lockOrganizationRuntime } from "./organization-runtime.ts";
import { readDocumentation } from "./artifact-documentation.ts";
import { readSkills } from "./artifact-skills.ts";
import type { ArtifactStorage } from "./storage.ts";
import type { SourceBackend } from "./source-backend.ts";
import { transact, type Transaction } from "./transactions.ts";

const leasedJob = async (
  transaction: Transaction,
  agentId: string,
  jobId: string,
  leaseToken: string,
) => {
  const [record] = await transaction
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.id, jobId),
        eq(jobs.agentId, agentId),
        eq(jobs.leaseToken, leaseToken),
        eq(jobs.state, "running"),
        gt(jobs.leaseUntil, sql`now()`),
      ),
    )
    .for("update");

  if (!record)
    return Result.err(
      new InvalidOperation({ code: "CONFLICT", message: "This job lease is no longer active" }),
    );

  return Result.ok(record);
};

export const createJobService = (
  database: Database,
  storage: ArtifactStorage,
  encryption: SecretEncryption,
  report: (event: z.infer<typeof contract.reportingOperation>) => void = () => {},
  appHttpsPort = 443,
  source?: SourceBackend,
  bundledRuntime?: BundledRuntime,
) => ({
  authenticate: (token: string) =>
    transact(database, async (transaction) => {
      const [agent] = await transaction
        .select({ id: agents.id })
        .from(agents)
        .where(
          and(
            eq(agents.tokenHash, createHash("sha256").update(token).digest("hex")),
            eq(agents.enabled, true),
          ),
        );

      if (!agent)
        return Result.err(
          new InvalidOperation({
            code: "FORBIDDEN",
            message: "Invalid or disabled agent credentials",
          }),
        );

      return Result.ok(agent);
    }),
  // The app access rule version the agent publishes: 1 for groups, 2 for groups and people.
  claim: (agentId: string, accessRules = 0) =>
    transact(database, async (transaction) => {
      const [agent] = await transaction
        .select()
        .from(agents)
        .where(and(eq(agents.id, agentId), eq(agents.enabled, true)));

      if (!agent) throw new InvalidOperation({ code: "FORBIDDEN", message: "Agent is disabled" });
      const execution = await lockOrganizationRuntime(transaction, agent.organizationId);

      if (execution.executor === "cloudflare")
        throw new InvalidOperation({
          code: "CONFLICT",
          message: "Cloudflare execution does not accept agent job claims",
        });
      const earlier = alias(jobs, "earlier_job");

      const [candidate] = await transaction
        .select({ job: jobs, hostname: apps.hostname, artifactId: deployments.artifactId })
        .from(jobs)
        .leftJoin(apps, eq(jobs.appId, apps.id))
        .leftJoin(deployments, eq(jobs.deploymentId, deployments.id))
        .where(
          and(
            eq(jobs.organizationId, agent.organizationId),
            or(
              eq(jobs.state, "queued"),
              and(eq(jobs.state, "running"), lt(jobs.leaseUntil, sql`now()`)),
            ),
            notExists(
              transaction
                .select({ id: earlier.id })
                .from(earlier)
                .where(
                  and(
                    eq(earlier.organizationId, jobs.organizationId),
                    lt(earlier.sequence, jobs.sequence),
                    inArray(earlier.state, ["queued", "running"]),
                  ),
                ),
            ),
          ),
        )
        .orderBy(jobs.sequence)
        .limit(1)
        .for("update", { of: jobs, skipLocked: true });

      await transaction
        .update(agents)
        .set({ lastSeenAt: new Date() })
        .where(eq(agents.id, agentId));

      if (!candidate) return Result.ok(null);

      const [app] = candidate.job.appId
        ? await transaction
            .select()
            .from(apps)
            .where(eq(apps.id, candidate.job.appId))
            .for("update")
        : [];

      if (app && app.accessRevision > 0 && accessRules < 1 && candidate.job.kind !== "delete")
        return Result.err(
          new InvalidOperation({
            code: "CONFLICT",
            message: "Upgrade the agent to support app access rules before claiming this job",
          }),
        );

      // An agent that reads only groups would publish a rule naming people as open to everyone.
      if (
        app &&
        contract.appAccessPeople.parse(app.accessPeople).length &&
        accessRules < 2 &&
        candidate.job.kind !== "delete"
      )
        return Result.err(
          new InvalidOperation({
            code: "CONFLICT",
            message:
              "Upgrade the agent to support people in app access rules before claiming this job",
          }),
        );

      let deploymentId = candidate.job.deploymentId;
      let artifactId = candidate.artifactId;

      if (candidate.job.kind === "configure") {
        deploymentId = app?.activeDeploymentId ?? null;

        const [active] = deploymentId
          ? await transaction
              .select({ artifactId: deployments.artifactId })
              .from(deployments)
              .where(eq(deployments.id, deploymentId))
          : [];

        artifactId = active?.artifactId ?? null;
      }

      const access = app
        ? contract.publishedAppAccess({
            revision: app.accessRevision,
            groups: contract.appAccessGroups.parse(app.accessGroups),
            people: contract.appAccessPeople.parse(app.accessPeople),
          })
        : null;

      const network = app
        ? contract.networkSnapshot.parse({
            revision: app.networkRevision,
            policy: app.networkPolicy,
          })
        : null;

      const capabilities = app
        ? contract.capabilitySnapshot.parse({
            revision: app.capabilityRevision,
            grants: app.capabilities,
          })
        : null;

      const selectedRuntime =
        candidate.job.kind === "runtime"
          ? runtimeReference.parse(candidate.job.runtime)
          : execution.appliedRuntime
            ? runtimeReference.parse(execution.appliedRuntime)
            : await ensureOrganizationRuntime(
                transaction,
                storage,
                execution.organizationId,
                bundledRuntime,
              );

      const [claimed] = await transaction
        .update(jobs)
        .set({
          state: "running",
          agentId,
          runtime: selectedRuntime,
          deploymentId,
          access,
          network,
          capabilities,
          // Only the revision: packages reads the values from the app and
          // replaces it with the revision it delivers.
          appSecrets: app ? { appId: app.id, revision: app.secretRevision } : null,
          attempt: sql`${jobs.attempt} + 1`,
          leaseToken: crypto.randomUUID(),
          leaseUntil: sql`now() + interval '90 seconds'`,
        })
        .where(eq(jobs.id, candidate.job.id))
        .returning();

      if (!claimed) throw new Error("Job claim returned no row");

      if (claimed.deploymentId && claimed.kind === "deploy") {
        await transaction
          .update(deployments)
          .set({ status: "running" })
          .where(eq(deployments.id, claimed.deploymentId));
        await transaction.insert(deploymentEvents).values({
          deploymentId: claimed.deploymentId,
          level: "info",
          message: `Agent started attempt ${claimed.attempt}`,
        });
      }

      return Result.ok(
        contract.job.parse({
          id: claimed.id,
          organizationId: claimed.organizationId,
          kind: claimed.kind,
          migration: claimed.migration,
          workflow: claimed.workflow,
          appId: claimed.appId,
          hostname: candidate.hostname,
          origin: candidate.hostname
            ? new URL(appUrl(candidate.hostname, appHttpsPort)).origin
            : null,
          displayName: app?.displayName ?? null,
          deploymentId: claimed.deploymentId,
          artifactId,
          access,
          network,
          capabilities,
          attempt: claimed.attempt,
          leaseToken: claimed.leaseToken,
          leaseUntil: claimed.leaseUntil?.toISOString(),
        }),
      );
    }),
  heartbeat: (agentId: string, jobId: string, update: z.infer<typeof contract.jobUpdate>) =>
    transact(database, async (transaction) => {
      const lease = await leasedJob(transaction, agentId, jobId, update.leaseToken);

      if (lease.isErr()) return lease;

      const [record] = await transaction
        .update(jobs)
        .set({ leaseUntil: sql`now() + interval '90 seconds'` })
        .where(eq(jobs.id, jobId))
        .returning({ leaseUntil: jobs.leaseUntil });

      if (!record?.leaseUntil) throw new Error("Lease update returned no expiry");

      return Result.ok({ leaseUntil: record.leaseUntil.toISOString() });
    }),
  log: (agentId: string, jobId: string, update: z.infer<typeof contract.jobUpdate>) =>
    transact(database, async (transaction) => {
      const lease = await leasedJob(transaction, agentId, jobId, update.leaseToken);

      if (lease.isErr()) return lease;

      if (lease.value.deploymentId && lease.value.kind === "deploy")
        await transaction.insert(deploymentEvents).values({
          deploymentId: lease.value.deploymentId,
          level: "info",
          message: update.message,
        });

      return Result.ok({ recorded: true });
    }),
  packages: (agentId: string, jobId: string, leaseToken: string) =>
    transact(database, async (transaction) => {
      const lease = await leasedJob(transaction, agentId, jobId, leaseToken);

      if (lease.isErr()) return lease;

      const runtime = await loadRuntime(storage, runtimeReference.parse(lease.value.runtime));

      // Deliver the secrets the app has now, not those it had at claim, and
      // record their revision for completion to apply. The job row never
      // holds the values.
      const [app] = lease.value.appId
        ? await transaction
            .select({ id: apps.id, secrets: apps.secrets, secretRevision: apps.secretRevision })
            .from(apps)
            .where(eq(apps.id, lease.value.appId))
        : [];

      const secretSnapshot = app
        ? {
            appId: app.id,
            revision: app.secretRevision,
            values: storedAppSecrets.parse(app.secrets),
          }
        : null;

      if (secretSnapshot)
        await transaction
          .update(jobs)
          .set({ appSecrets: { appId: secretSnapshot.appId, revision: secretSnapshot.revision } })
          .where(eq(jobs.id, jobId));

      const appSecrets = secretSnapshot
        ? {
            ...secretSnapshot,
            values: Object.fromEntries(
              await Promise.all(
                Object.entries(secretSnapshot.values).map(
                  async ([name, ciphertext]) =>
                    [
                      name,
                      await encryption.decrypt(
                        {
                          kind: "app-secret",
                          organizationId: lease.value.organizationId,
                          appId: secretSnapshot.appId,
                          name,
                        },
                        ciphertext,
                      ),
                    ] as const,
                ),
              ),
            ),
          }
        : undefined;

      const [artifact] = lease.value.deploymentId
        ? await transaction
            .select({
              id: artifacts.id,
              appId: artifacts.appId,
              documentation: artifacts.documentation,
            })
            .from(deployments)
            .innerJoin(artifacts, eq(deployments.artifactId, artifacts.id))
            .where(eq(deployments.id, lease.value.deploymentId))
        : [];

      const documentation = artifact?.documentation
        ? (await readDocumentation(storage, artifact.appId, artifact.id)).unwrap()
        : null;

      const skills = artifact
        ? (await readSkills(storage, artifact.appId, artifact.id)).unwrap()
        : null;

      return Result.ok({
        ...runtime,
        appSecrets,
        serviceDocumentation:
          artifact && documentation ? { artifactId: artifact.id, documentation } : undefined,
        appSkills: artifact && skills ? { artifactId: artifact.id, skills } : undefined,
      });
    }),
  artifact: (agentId: string, jobId: string, leaseToken: string) =>
    transact(database, async (transaction) => {
      const lease = await leasedJob(transaction, agentId, jobId, leaseToken);

      if (lease.isErr()) return lease;

      if (!lease.value.deploymentId)
        return Result.err(
          new InvalidOperation({ code: "NOT_FOUND", message: "This job has no artifact" }),
        );

      const [record] = await transaction
        .select({ artifact: artifacts })
        .from(deployments)
        .innerJoin(artifacts, eq(deployments.artifactId, artifacts.id))
        .where(eq(deployments.id, lease.value.deploymentId));

      if (!record)
        return Result.err(
          new InvalidOperation({ code: "NOT_FOUND", message: "Artifact not found" }),
        );

      return Result.ok(
        contract.artifact.parse({
          id: record.artifact.id,
          appId: record.artifact.appId,
          metadata: contract.executionWorkerMetadata(
            contract.workerMetadata.parse(record.artifact.metadata),
          ),
          manifest: record.artifact.manifest,
          modules: record.artifact.modules,
        }),
      );
    }),
  module: (agentId: string, jobId: string, leaseToken: string, hash: string) =>
    transact(database, async (transaction) => {
      const lease = await leasedJob(transaction, agentId, jobId, leaseToken);

      if (lease.isErr()) return lease;

      if (!lease.value.deploymentId)
        return Result.err(
          new InvalidOperation({ code: "NOT_FOUND", message: "This job has no artifact" }),
        );

      const [record] = await transaction
        .select({ artifact: artifacts })
        .from(deployments)
        .innerJoin(artifacts, eq(deployments.artifactId, artifacts.id))
        .where(eq(deployments.id, lease.value.deploymentId));

      if (!record)
        return Result.err(
          new InvalidOperation({ code: "NOT_FOUND", message: "Artifact not found" }),
        );
      const scope = `apps/${record.artifact.appId}`;
      const modules = contract.artifact.shape.modules.parse(record.artifact.modules);

      if (!modules.some((module) => module.sha256 === hash))
        return Result.err(
          new InvalidOperation({ code: "NOT_FOUND", message: "Module is not part of this job" }),
        );
      const stored = await storage.get(`${scope}/modules/${hash}`);

      if (stored.isErr()) throw stored.error;

      return Result.ok(stored.value);
    }),
  migrationArtifact: (agentId: string, jobId: string, leaseToken: string, checksum: string) =>
    transact(database, async (transaction) => {
      const lease = await leasedJob(transaction, agentId, jobId, leaseToken);

      if (lease.isErr()) return lease;

      if (lease.value.kind !== "migrations" || !lease.value.appId)
        return Result.err(
          new InvalidOperation({
            code: "NOT_FOUND",
            message: "This job has no migration artifact",
          }),
        );

      const reference = contract.migrationArtifact.parse(lease.value.migration);

      if (reference.sha256 !== checksum)
        return Result.err(
          new InvalidOperation({ code: "NOT_FOUND", message: "Migration artifact not found" }),
        );

      const stored = await storage.get(`apps/${lease.value.appId}/migrations/${checksum}`);

      if (stored.isErr()) throw stored.error;

      return Result.ok(stored.value);
    }),
  complete: async (agentId: string, jobId: string, result: z.infer<typeof contract.jobResult>) => {
    let event: z.infer<typeof contract.reportingOperation> | undefined;

    const completed = await transact(database, (transaction) =>
      Result.gen(async function* () {
        const [receipt] = await transaction
          .select()
          .from(jobReceipts)
          .where(
            and(
              eq(jobReceipts.jobId, jobId),
              eq(jobReceipts.agentId, agentId),
              eq(jobReceipts.leaseToken, result.leaseToken),
            ),
          );

        if (receipt) return Result.ok({ accepted: true });

        const lease = yield* Result.await(
          leasedJob(transaction, agentId, jobId, result.leaseToken),
        );

        event = {
          operation:
            lease.kind === "runtime"
              ? lease.rollback
                ? "runtime_rollback"
                : "runtime_update"
              : lease.kind === "deploy" && lease.rollback
                ? "rollback"
                : lease.kind,
          outcome: result.outcome,
          elapsed_ms: Math.max(0, Date.now() - lease.createdAt.getTime()),
          attempt: lease.attempt,
        };

        if (lease.kind === "runtime" || lease.kind === "migrations" || lease.kind === "workflows") {
          if (
            lease.kind === "workflows" &&
            result.outcome === "succeeded" &&
            result.workflow === undefined
          )
            return yield* new InvalidOperation({
              code: "BAD_REQUEST",
              message: "Workflow completion requires a result",
            });

          if (lease.kind === "migrations" && result.outcome === "succeeded" && !result.migrations)
            return yield* new InvalidOperation({
              code: "BAD_REQUEST",
              message: "Migration completion requires a file status result",
            });

          if (
            result.outcome === "succeeded" &&
            lease.kind !== "migrations" &&
            lease.kind !== "workflows"
          ) {
            await transaction
              .update(organizationRuntimes)
              .set({ appliedRuntime: lease.runtime })
              .where(eq(organizationRuntimes.organizationId, lease.organizationId));
          }

          await transaction
            .update(jobs)
            .set({ state: result.outcome, finishedAt: new Date(), result })
            .where(eq(jobs.id, jobId));
          await transaction
            .insert(jobReceipts)
            .values({ jobId, agentId, leaseToken: result.leaseToken })
            .onConflictDoUpdate({
              target: jobReceipts.jobId,
              set: { agentId, leaseToken: result.leaseToken },
            });

          return Result.ok({ accepted: true });
        }

        if (!lease.appId)
          return yield* new InvalidOperation({
            code: "CONFLICT",
            message: "App job has no application",
          });

        const [app] = await transaction
          .select()
          .from(apps)
          .where(eq(apps.id, lease.appId))
          .for("update");

        if (!app)
          return yield* new InvalidOperation({
            code: "NOT_FOUND",
            message: "App no longer exists",
          });

        if (lease.kind === "delete" && result.outcome === "succeeded") {
          // Also cover deletion jobs queued before descendant cleanup was introduced.
          await enqueueAppRemoval(transaction, app);
          yield* Result.await(storage.removeApp(app.id));
          await transaction
            .insert(jobReceipts)
            .values({ jobId, agentId, leaseToken: result.leaseToken })
            .onConflictDoUpdate({
              target: jobReceipts.jobId,
              set: { agentId, leaseToken: result.leaseToken },
            });

          try {
            await finishAppRemoval(transaction, app, source);
          } catch (cause) {
            if (cause instanceof StorageUnavailable) return yield* cause;
            throw cause;
          }

          return Result.ok({ accepted: true });
        }

        if (lease.deploymentId && lease.kind === "deploy") {
          await transaction
            .update(deployments)
            .set({ status: result.outcome, finishedAt: new Date(), message: result.message })
            .where(eq(deployments.id, lease.deploymentId));
          await transaction.insert(deploymentEvents).values({
            deploymentId: lease.deploymentId,
            level: result.outcome === "succeeded" ? "info" : "error",
            message: result.message,
          });

          if (result.outcome === "succeeded") {
            const [published] = await transaction
              .select({ metadata: artifacts.metadata })
              .from(deployments)
              .innerJoin(artifacts, eq(artifacts.id, deployments.artifactId))
              .where(eq(deployments.id, lease.deploymentId));

            if (!published) throw new Error("Published app artifact is missing");
            await transaction
              .update(organizationRuntimes)
              .set({ appliedRuntime: lease.runtime })
              .where(eq(organizationRuntimes.organizationId, lease.organizationId));
            await transaction
              .update(apps)
              .set({
                activeDeploymentId: lease.deploymentId,
                webEnabled: contract.workerMetadata.parse(published.metadata).web !== false,
                state: app.state === "deleting" ? "deleting" : "active",
              })
              .where(eq(apps.id, app.id));
          }
        }

        if (lease.kind !== "delete") {
          const network = contract.networkSnapshot.parse(lease.network);

          if (result.outcome === "succeeded" && lease.deploymentId)
            await transaction
              .update(apps)
              .set({ appliedNetworkRevision: network.revision })
              .where(eq(apps.id, app.id));

          if (network.revision === app.networkRevision)
            await transaction
              .update(apps)
              .set({
                networkError:
                  result.outcome === "failed" && app.appliedNetworkRevision !== network.revision
                    ? result.message
                    : null,
              })
              .where(eq(apps.id, app.id));
        }

        if (lease.kind !== "delete" && lease.access) {
          const snapshot = contract.appAccessSnapshot.parse(lease.access);

          if (result.outcome === "succeeded" && lease.deploymentId) {
            if (snapshot.revision > 0 && result.accessRevision !== snapshot.revision)
              return yield* new InvalidOperation({
                code: "CONFLICT",
                message: "The agent must confirm the active access revision",
              });
            await transaction
              .update(apps)
              .set({ appliedAccessRevision: snapshot.revision })
              .where(eq(apps.id, app.id));
          }

          if (snapshot.revision === app.accessRevision)
            await transaction
              .update(apps)
              .set({
                accessError:
                  result.outcome === "failed" && app.appliedAccessRevision !== snapshot.revision
                    ? result.message
                    : null,
              })
              .where(eq(apps.id, app.id));
        }

        if (
          lease.kind !== "delete" &&
          lease.appSecrets &&
          result.outcome === "succeeded" &&
          lease.deploymentId
        ) {
          const secrets = z.object({ revision: z.number() }).parse(lease.appSecrets);
          await transaction
            .update(apps)
            .set({ appliedSecretRevision: secrets.revision })
            .where(eq(apps.id, app.id));
        }

        if (lease.kind !== "delete" && lease.capabilities) {
          const snapshot = contract.capabilitySnapshot.parse(lease.capabilities);

          if (result.outcome === "succeeded" && lease.deploymentId)
            await transaction
              .update(apps)
              .set({ appliedCapabilityRevision: snapshot.revision, appliedCapabilities: snapshot })
              .where(eq(apps.id, app.id));

          if (snapshot.revision === app.capabilityRevision)
            await transaction
              .update(apps)
              .set({
                capabilityError:
                  result.outcome === "failed" && app.appliedCapabilityRevision !== snapshot.revision
                    ? result.message
                    : null,
              })
              .where(eq(apps.id, app.id));
        }

        // A failed teardown remains retryable without reopening the app for writes.
        const state =
          lease.kind === "delete" && result.outcome === "failed" ? "queued" : result.outcome;

        await transaction
          .update(jobs)
          .set({ state, finishedAt: state === "queued" ? null : new Date(), result })
          .where(eq(jobs.id, jobId));
        await transaction
          .insert(jobReceipts)
          .values({ jobId, agentId, leaseToken: result.leaseToken })
          .onConflictDoUpdate({
            target: jobReceipts.jobId,
            set: { agentId, leaseToken: result.leaseToken },
          });

        return Result.ok({ accepted: true });
      }),
    );

    if (completed.isOk() && event) report(event);

    return completed;
  },
});

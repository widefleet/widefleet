import { readOnly, transact } from "./transactions.ts";
import * as contract from "@platform/contracts";
import { APIError } from "better-auth/api";
import { Result } from "better-result";
import { and, desc, eq, isNull, sql, ne, or } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import type { z } from "zod";
import { readableApp } from "./apps.ts";
import { bindingState, applyCapabilityChange } from "./capability-changes.ts";
import { catalogEntrypoints } from "./app-services.ts";
import { apps, artifacts, deployments, jobs } from "./schema.ts";
import type { Database } from "./database.ts";
import type { HostedExecution } from "./deployment-execution.ts";
import type { AppAdmission } from "./app-admission.ts";
import type { Principal } from "./identity.ts";
import { readDocumentation } from "./artifact-documentation.ts";
import { readSkills } from "./artifact-skills.ts";
import { InvalidOperation } from "./errors.ts";
import type { ArtifactStorage } from "./storage.ts";

// The active deployment of an app API in the principal's organization, with its documentation.
const activeService = (
  database: Database,
  storage: ArtifactStorage,
  principal: Principal,
  service: string,
) =>
  Result.gen(async function* () {
    const described = yield* Result.await(
      readOnly(database, async (transaction) => {
        const byId = contract.identifier.safeParse(service).success
          ? eq(apps.id, service)
          : undefined;

        const [record] = await transaction
          .select({
            app: apps,
            metadata: artifacts.metadata,
            documentation: artifacts.documentation,
            artifactId: artifacts.id,
            deploymentId: deployments.id,
          })
          .from(apps)
          .innerJoin(
            deployments,
            and(eq(deployments.id, apps.activeDeploymentId), eq(deployments.appId, apps.id)),
          )
          .innerJoin(artifacts, eq(artifacts.id, deployments.artifactId))
          .where(
            and(
              eq(apps.organizationId, principal.application.organizationId),
              isNull(apps.removedAt),
              ne(apps.state, "deleting"),
              or(byId, eq(apps.slug, service)),
            ),
          )
          .orderBy(desc(byId ?? apps.slug))
          .limit(1);

        if (!record)
          return Result.err(
            new InvalidOperation({ code: "NOT_FOUND", message: "App service not found" }),
          );
        const metadata = contract.workerMetadata.parse(record.metadata);

        return Result.ok({
          appId: record.app.id,
          slug: record.app.slug,
          displayName: record.app.displayName,
          deploymentId: record.deploymentId,
          // Only Widefleet calls the personal connection entrypoint, so apps never see it.
          entrypoints: (metadata.entrypoints ?? []).filter(
            (entrypoint) => entrypoint !== contract.userConnectionEntrypoint,
          ),
          artifactId: record.artifactId,
          documented: record.documentation !== null,
          // Skills reach only people who may use the app. The control plane cannot
          // evaluate the app's access groups, so it shows skills to those who manage it.
          managed: (await readableApp(transaction, principal, record.app.id)).isOk(),
        });
      }),
    );

    const { artifactId, documented, managed, ...description } = described;

    // Read outside the transaction: the artifact, its documentation and its skills never change.
    const documentation = documented
      ? yield* Result.await(readDocumentation(storage, description.appId, artifactId))
      : null;

    const published = managed
      ? yield* Result.await(readSkills(storage, description.appId, artifactId))
      : null;

    return Result.ok({ ...description, documentation, skills: serviceSkills(published) });
  });

// Each skill with its own files, by path inside its folder.
const serviceSkills = (published: z.infer<typeof contract.appSkills> | null) =>
  (published?.skills ?? []).map((skill) => ({
    ...skill,
    files: Object.fromEntries(
      Object.entries(published?.files ?? {}).flatMap(([path, content]) =>
        path.startsWith(`${skill.name}/`) ? [[path.slice(skill.name.length + 1), content]] : [],
      ),
    ),
  }));

/**
 * Only someone who may open an app may build on it. The app they connect then decides what its
 * own users see, so the provider's rule is not checked again for each of them.
 */
const checkProviderAccess = (
  database: Database,
  admission: AppAdmission,
  principal: Principal,
  appId: string,
  name: string,
  grant: z.infer<typeof contract.capabilityGrant>,
) =>
  Result.gen(async function* () {
    const provider = yield* Result.await(
      readOnly(database, async (transaction) => {
        // Someone who cannot manage the calling app learns nothing about its connections.
        const consumer = await readableApp(transaction, principal, appId);

        if (consumer.isErr()) return consumer;
        const saved = contract.capabilityGrants.parse(consumer.value.capabilities)[name];

        // Retrying the activation of a saved connection gives no new access.
        if (isDeepStrictEqual(saved, grant)) return Result.ok(null);

        const [record] = await transaction
          .select({
            displayName: apps.displayName,
            groups: apps.accessGroups,
            people: apps.accessPeople,
          })
          .from(apps)
          .where(
            and(
              eq(apps.id, grant.app),
              eq(apps.organizationId, principal.application.organizationId),
              isNull(apps.removedAt),
            ),
          );

        return Result.ok(record ?? null);
      }),
    );

    // The change itself reports a missing API.
    if (!provider) return Result.ok();

    const access = {
      groups: contract.appAccessGroups.parse(provider.groups),
      people: contract.appAccessPeople.parse(provider.people),
    };

    if (contract.admitsEveryone(access)) return Result.ok();

    const admitted = yield* Result.await(
      Result.tryPromise({
        try: () => admission(principal, [access]),
        catch: (cause) => {
          if (cause instanceof APIError) return cause;
          throw cause;
        },
      }),
    );

    if (admitted?.admits(access)) return Result.ok();

    if (admitted?.unavailable) return yield* admitted.unavailable;

    return yield* new InvalidOperation({
      code: "FORBIDDEN",
      message: `You need access to ${provider.displayName} to connect an app to it. Ask its owner or an administrator to add you under App access.`,
    });
  });

export const createConnectionService = (
  database: Database,
  storage: ArtifactStorage,
  admission: AppAdmission,
  execution?: Pick<HostedExecution, "connections">,
) => ({
  /** An app API's complete documentation, for its reference page. */
  reference: (principal: Principal, service: string) =>
    Result.gen(async function* () {
      const active = yield* Result.await(activeService(database, storage, principal, service));

      return Result.ok(contract.serviceReference.parse(active));
    }),
  /** TypeScript declarations for a caller's binding to an app API's entrypoint. */
  types: (
    principal: Principal,
    service: string,
    binding: { entrypoint: string; binding: string },
  ) =>
    Result.gen(async function* () {
      const {
        documentation,
        skills: _skills,
        ...description
      } = yield* Result.await(activeService(database, storage, principal, service));

      if (!documentation)
        return yield* new InvalidOperation({
          code: "NOT_FOUND",
          message: `${description.slug} has no API documentation; redeploy it to publish its types`,
        });

      const { declarations, failure } = contract.serviceBindingTypes(documentation, {
        app: description.slug,
        ...binding,
      });

      if (failure)
        return yield* new InvalidOperation({
          code: failure.reason === "entrypoint" ? "NOT_FOUND" : "BAD_REQUEST",
          message: failure.message,
        });

      return Result.ok(
        contract.serviceBindingTypesResult.parse({ ...description, ...binding, declarations }),
      );
    }),
  /** An app API's methods, with the documentation of the selected methods and types. */
  describe: (
    principal: Principal,
    service: string,
    selection: { entrypoint: string; methods: string[]; types: string[] } = {
      entrypoint: "default",
      methods: [],
      types: [],
    },
  ) =>
    Result.gen(async function* () {
      const { documentation, skills, ...description } = yield* Result.await(
        activeService(database, storage, principal, service),
      );

      const requested = selection.methods.length > 0 || selection.types.length > 0;

      const selected =
        documentation && requested
          ? contract.selectServiceMethods(documentation, selection.entrypoint, selection)
          : null;

      if (requested && !selected?.selection) {
        // Without documentation, every requested name is unknown.
        const unknown = selected?.unknown ?? {
          entrypoint: false,
          methods: selection.methods,
          types: selection.types,
        };

        return yield* new InvalidOperation({
          code: "NOT_FOUND",
          message: unknown.entrypoint
            ? `${selection.entrypoint} is not a documented entrypoint`
            : `${selection.entrypoint} has no documented ${[
                ...unknown.methods.map((method) => `method ${method}`),
                ...unknown.types.map((type) => `type ${type}`),
              ].join(", ")}`,
        });
      }

      return Result.ok(
        contract.serviceDescription.parse({
          ...description,
          documented: documentation !== null,
          methods: documentation ? contract.listServiceMethods(documentation) : [],
          documentation: selected?.selection ?? null,
          ...(skills.length && { skills }),
        }),
      );
    }),
  services: (principal: Principal) =>
    readOnly(database, async (transaction) => {
      const records = await transaction
        .select()
        .from(apps)
        .where(
          and(
            eq(apps.organizationId, principal.application.organizationId),
            isNull(apps.removedAt),
          ),
        )
        .orderBy(apps.slug);

      const entries = await Promise.all(
        records.map(async (app) => ({
          appId: app.id,
          slug: app.slug,
          displayName: app.displayName,
          entrypoints: await catalogEntrypoints(transaction, app),
        })),
      );

      return Result.ok(entries.filter((entry) => entry.entrypoints.length > 0));
    }),
  connections: (principal: Principal, appId: string) =>
    readOnly(database, async (transaction) => {
      const access = await readableApp(transaction, principal, appId);

      if (access.isErr()) return access;
      const app = access.value;

      const [deployed] = app.activeDeploymentId
        ? await transaction
            .select({ metadata: artifacts.metadata })
            .from(deployments)
            .innerJoin(artifacts, eq(artifacts.id, deployments.artifactId))
            .where(and(eq(deployments.appId, app.id), eq(deployments.id, app.activeDeploymentId)))
        : [];

      const metadata = deployed ? contract.workerMetadata.parse(deployed.metadata) : null;

      const resources =
        metadata?.bindings.flatMap<z.infer<typeof contract.appResource>>((binding) => {
          switch (binding.type) {
            case "plain_text":
              return [];
            case "d1":
              return [
                {
                  binding: binding.name,
                  type: binding.type,
                  target: binding.database_name,
                  databaseId: binding.database_id ?? binding.database_name,
                },
              ];
            case "r2_bucket":
              return [{ binding: binding.name, type: binding.type, target: binding.bucket_name }];
            case "kv_namespace":
              return [{ binding: binding.name, type: binding.type, target: binding.id }];
            case "workflow":
              return [{ binding: binding.name, type: binding.type, target: binding.workflow_name }];
          }
        }) ?? [];

      const desired = bindingState(app);
      let active = app.activeDeploymentId ? null : contract.capabilityGrants.parse({});

      if (app.activeDeploymentId && app.appliedCapabilityRevision === app.capabilityRevision) {
        active = desired.grants;
      } else if (app.activeDeploymentId && app.appliedCapabilities) {
        active = contract.capabilitySnapshot.parse(app.appliedCapabilities).grants;
      } else if (app.activeDeploymentId && app.appliedCapabilityRevision !== null) {
        // Successful job snapshots retain the serving grants after a pending or failed edit.
        const [applied] = await transaction
          .select({ capabilities: jobs.capabilities })
          .from(jobs)
          .where(
            and(
              eq(jobs.appId, app.id),
              eq(jobs.deploymentId, app.activeDeploymentId),
              eq(jobs.state, "succeeded"),
              sql`${jobs.capabilities}->>'revision' = ${String(app.appliedCapabilityRevision)}`,
            ),
          )
          .orderBy(desc(jobs.sequence))
          .limit(1);

        if (applied) active = contract.capabilitySnapshot.parse(applied.capabilities).grants;
      }

      return Result.ok(
        contract.appConnections.parse({
          deploymentId: app.activeDeploymentId,
          resources: metadata
            ? [...resources, { binding: metadata.assets.binding, type: "assets", target: app.slug }]
            : resources,
          connections: desired,
          activeConnections: active,
        }),
      );
    }),
  bindings: (principal: Principal, appId: string) =>
    readOnly(database, async (transaction) => {
      const access = await readableApp(transaction, principal, appId);

      if (access.isErr()) return access;

      return Result.ok(bindingState(access.value));
    }),
  bind: (
    principal: Principal,
    appId: string,
    name: string,
    grant: z.infer<typeof contract.capabilityGrant> | null,
  ) =>
    Result.gen(async function* () {
      if (grant)
        yield* Result.await(
          checkProviderAccess(database, admission, principal, appId, name, grant),
        );

      const state = yield* Result.await(
        execution
          ? execution.connections.bind(principal, appId, name, grant)
          : transact(database, (transaction) =>
              applyCapabilityChange(transaction, principal, appId, name, grant, true),
            ),
      );

      return Result.ok(state);
    }),
});

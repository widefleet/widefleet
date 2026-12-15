import { requireAvailableHostname } from "./hostnames.ts";
import { checkServiceConsumers } from "./app-services.ts";
import { findAppScreenshot, screenshotNumbers } from "./app-screenshots.ts";
import * as contract from "@platform/contracts";
import { Result } from "better-result";
import {
  and,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  ne,
  not,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { z } from "zod";
import type { Configuration } from "./config.ts";
import type { Database, DatabaseExecutor } from "./database.ts";
import { member, user } from "./auth-schema.ts";
import { findMembers } from "./member-directory.ts";
import { InvalidOperation } from "./errors.ts";
import type { Principal } from "./identity.ts";
import { observe, type Observation } from "./observation.ts";
import {
  appGrants,
  apps,
  artifacts,
  deploymentEvents,
  deployments,
  jobs,
  organizationRuntimes,
} from "./schema.ts";
import { readOnly, transact, type Transaction } from "./transactions.ts";
import { lockOrganizationRuntime, requireAgentExecution } from "./organization-runtime.ts";
import { operationId, type HostedExecution } from "./deployment-execution.ts";

export const appVisibility = (
  database: Database | Transaction,
  principal: Pick<Principal, "id" | "application">,
) =>
  and(
    isNull(apps.removedAt),
    eq(apps.organizationId, principal.application.organizationId),
    principal.application.admin
      ? sql`true`
      : or(
          eq(apps.ownerId, principal.id),
          exists(
            database
              .select({ id: appGrants.appId })
              .from(appGrants)
              .where(and(eq(appGrants.appId, apps.id), eq(appGrants.userId, principal.id))),
          ),
        ),
  );

// The apps people open in the organization: running, with a web address, and not previews.
const live = (principal: Pick<Principal, "application">) =>
  and(
    isNull(apps.removedAt),
    eq(apps.organizationId, principal.application.organizationId),
    eq(apps.webEnabled, true),
    isNull(apps.parentId),
    eq(apps.state, "active"),
    isNotNull(apps.activeDeploymentId),
  );

// Published apps are candidates for the catalog before checking the caller’s access.
const published = (principal: Pick<Principal, "application">) =>
  and(live(principal), eq(apps.catalogListed, true));

// The apps whose APIs an app's active deployment may call.
const usedApps = (record: { activeDeploymentId: string | null; appliedCapabilities: unknown }) =>
  record.activeDeploymentId && record.appliedCapabilities
    ? [
        ...new Set(
          Object.values(contract.capabilitySnapshot.parse(record.appliedCapabilities).grants).map(
            (grant) => grant.app,
          ),
        ),
      ]
    : [];

// An app is a connector when its active deployment offers personal connections. Members reach
// them through the app's web address, so a service-only app is none.
const connector = sql<boolean>`coalesce(${apps.webEnabled} and (${artifacts.metadata}->'entrypoints' ? 'UserConnection'), false)`;

// What the catalog says about an app; it is joined with the app's active deployment.
const catalogColumns = {
  id: apps.id,
  displayName: apps.displayName,
  description: apps.description,
  hostname: apps.hostname,
  activeDeploymentId: apps.activeDeploymentId,
  appliedCapabilities: apps.appliedCapabilities,
  connector,
};

const presentCatalogEntry = (
  {
    appliedCapabilities,
    ...record
  }: Pick<
    typeof apps.$inferSelect,
    "id" | "displayName" | "description" | "hostname" | "activeDeploymentId" | "appliedCapabilities"
  > & { connector: boolean },
  configuration: Configuration,
) => ({
  ...record,
  url: appUrl(record.hostname, configuration.APP_HTTPS_PORT),
  uses: usedApps({ ...record, appliedCapabilities }),
});

export const managedApp = async (
  transaction: Transaction,
  principal: Pick<Principal, "id" | "application">,
  appId: string,
) => {
  const [record] = await transaction
    .select()
    .from(apps)
    .where(and(eq(apps.id, appId), appVisibility(transaction, principal)))
    .for("update");

  if (!record)
    return Result.err(new InvalidOperation({ code: "NOT_FOUND", message: "App not found" }));

  return Result.ok(record);
};

// Reads see the app without locking its row, so they need no transaction.
export const readableApp = async (
  executor: DatabaseExecutor,
  principal: Pick<Principal, "id" | "application">,
  appId: string,
) => {
  const [record] = await executor
    .select()
    .from(apps)
    .where(and(eq(apps.id, appId), appVisibility(executor, principal)));

  if (!record)
    return Result.err(new InvalidOperation({ code: "NOT_FOUND", message: "App not found" }));

  return Result.ok(record);
};

// The caller holds the root app lock. All tree mutations lock descendants from parent
// to child, including access inheritance and removal of a legacy preview subtree.
export const lockAppDescendants = async (
  transaction: Transaction,
  root: Pick<typeof apps.$inferSelect, "id" | "organizationId">,
) => {
  let parents = [root.id];
  const descendants = [];

  while (parents.length > 0) {
    const level = await transaction
      .select()
      .from(apps)
      .where(and(inArray(apps.parentId, parents), isNull(apps.removedAt)))
      .orderBy(apps.id)
      .for("update");

    if (level.some((app) => app.organizationId !== root.organizationId))
      throw new InvalidOperation({
        code: "CONFLICT",
        message: "App previews belong to another organization",
      });
    descendants.push(...level);
    parents = level.map((app) => app.id);
  }

  return descendants;
};

export const enqueueAppRemoval = async (
  transaction: Transaction,
  record: typeof apps.$inferSelect,
) => {
  const descendants = await lockAppDescendants(transaction, record);
  const pending = [record, ...descendants].filter((app) => app.state !== "deleting");

  if (pending.length === 0) return;

  for (const app of pending) await checkServiceConsumers(transaction, app, []);

  await transaction
    .update(apps)
    .set({ state: "deleting" })
    .where(
      inArray(
        apps.id,
        pending.map((app) => app.id),
      ),
    );
  // Existing work finishes first; descendants are torn down before their parents per organization.
  await transaction.insert(jobs).values(
    pending.toReversed().map((app) => ({
      id: crypto.randomUUID(),
      appId: app.id,
      organizationId: app.organizationId,
      kind: "delete" as const,
    })),
  );
};

export const appUrl = (hostname: string, port: number) => {
  const url = new URL(`https://${hostname}`);
  url.port = String(port);

  return url.href;
};

export const presentApp = (record: typeof apps.$inferSelect, configuration: Configuration) =>
  contract.app.parse({
    id: record.id,
    slug: record.slug,
    displayName: record.displayName,
    description: record.description,
    about: record.about,
    catalogListed: record.catalogListed,
    web: record.webEnabled,
    parentId: record.parentId,
    organizationId: record.organizationId,
    hostname: record.hostname,
    url: appUrl(record.hostname, configuration.APP_HTTPS_PORT),
    state: record.state,
    activeDeploymentId: record.activeDeploymentId,
    createdAt: record.createdAt.toISOString(),
  });

const presentAppSource = (
  app: Pick<typeof apps.$inferSelect, "parentId" | "sourceBranch">,
  deployed: z.infer<typeof contract.sourceRevision> | null,
  supported: boolean,
) =>
  contract.appSourceSummary.parse({
    supported,
    branch: app.parentId ? app.sourceBranch : "main",
    deployed,
  });

export const presentDeployment = (record: typeof deployments.$inferSelect) =>
  contract.deployment.parse({
    id: record.id,
    appId: record.appId,
    artifactId: record.artifactId,
    status: record.status,
    createdAt: record.createdAt.toISOString(),
    finishedAt: record.finishedAt?.toISOString() ?? null,
    message: record.message,
  });

export const missingRequiredSecrets = (names: readonly string[]) =>
  `The following required secrets have not been set: ${names.join(", ")}. Set them on the app's Secrets page or with widefleet secret put NAME, then try again.`;

export const enqueueDeployment = async (
  transaction: Transaction,
  record: typeof apps.$inferSelect,
  artifactId: string,
  requestId: string,
  {
    rollback = false,
    hosted = false,
    secretChange = false,
  }: {
    rollback?: boolean;
    hosted?: boolean;
    /**
     * Redeploys the selected code with changed secrets. As on Cloudflare,
     * deleting a secret that the code requires is allowed.
     */
    secretChange?: boolean;
  } = {},
) => {
  const [existing] = await transaction
    .select()
    .from(deployments)
    .where(and(eq(deployments.appId, record.id), eq(deployments.requestId, requestId)));

  if (existing) {
    if (existing.artifactId !== artifactId)
      return Result.err(
        new InvalidOperation({
          code: "CONFLICT",
          message: "The request ID already refers to another artifact",
        }),
      );

    return Result.ok(presentDeployment(existing));
  }

  const [artifact] = await transaction
    .select({ metadata: artifacts.metadata })
    .from(artifacts)
    .where(and(eq(artifacts.id, artifactId), eq(artifacts.appId, record.id)));

  if (!artifact)
    throw new InvalidOperation({ code: "NOT_FOUND", message: "App artifact not found" });
  const metadata = contract.workerMetadata.parse(artifact.metadata);

  if (!hosted && metadata.crons.length)
    return Result.err(
      new InvalidOperation({
        code: "BAD_REQUEST",
        message:
          "Self-hosted apps use Workflow schedules. Replace triggers.crons with workflows[].schedules.",
      }),
    );

  await checkServiceConsumers(transaction, record, metadata.entrypoints ?? []);

  // As `wrangler deploy`, every deployment and rollback of a version needs the
  // secrets it requires.
  const stored = z.record(z.string(), z.unknown()).parse(record.secrets);

  const missing = secretChange
    ? []
    : (metadata.required_secrets ?? []).filter((name) => !Object.hasOwn(stored, name));

  if (missing.length > 0)
    return Result.err(
      new InvalidOperation({ code: "BAD_REQUEST", message: missingRequiredSecrets(missing) }),
    );

  const deploymentId = hosted ? operationId(record.id, requestId) : crypto.randomUUID();

  if (hosted)
    return Result.ok(
      contract.deployment.parse({
        id: deploymentId,
        appId: record.id,
        artifactId,
        status: "queued",
        createdAt: new Date().toISOString(),
        finishedAt: null,
        message: null,
      }),
    );

  const [deployment] = await transaction
    .insert(deployments)
    .values({ id: deploymentId, appId: record.id, artifactId, requestId })
    .returning();

  if (!deployment) throw new Error("Deployment insert returned no row");

  await transaction.insert(jobs).values({
    id: crypto.randomUUID(),
    appId: record.id,
    organizationId: record.organizationId,
    deploymentId,
    kind: "deploy",
    rollback,
  });
  await transaction
    .insert(deploymentEvents)
    .values({ deploymentId, level: "info", message: "Deployment queued" });

  return Result.ok(presentDeployment(deployment));
};

const provisionApp = async (
  database: Database,
  configuration: Configuration,
  principal: Principal,
  input: z.infer<typeof contract.createAppInput>,
  mode: "create" | "resolve",
  observation?: Observation,
) => {
  let created = false;

  const result = await transact(database, async (transaction) => {
    await transaction.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([principal.application.organizationId, input.slug])}, 0))`,
    );

    const [duplicate] = await transaction
      .select({ id: apps.id })
      .from(apps)
      .where(
        and(
          isNull(apps.removedAt),
          eq(apps.organizationId, principal.application.organizationId),
          eq(apps.slug, input.slug),
        ),
      );

    if (!principal.creator && (mode === "create" || !duplicate))
      return Result.err(
        new InvalidOperation({
          code: "FORBIDDEN",
          message: "App creator permission is required",
        }),
      );

    if (duplicate) {
      if (mode === "create")
        return Result.err(
          new InvalidOperation({ code: "CONFLICT", message: "This app name is already in use" }),
        );
      const existing = await managedApp(transaction, principal, duplicate.id);

      if (existing.isErr()) return existing;

      if (existing.value.state === "deleting")
        return Result.err(
          new InvalidOperation({ code: "CONFLICT", message: "The app is being deleted" }),
        );

      return Result.ok(presentApp(existing.value, configuration));
    }

    const execution = await lockOrganizationRuntime(
      transaction,
      principal.application.organizationId,
    );

    const hostnameFor = (slug: string) =>
      contract.workerHostname(slug, execution.appHostnameSuffix, configuration.APP_DOMAIN);

    let hostname = hostnameFor(input.slug);
    let accessGroups: string[] = [];
    let accessPeople: z.infer<typeof contract.appAccessPeople> = [];
    let accessRevision = 0;

    const previewName =
      input.previewBranch === undefined
        ? input.previewName
        : await contract.previewNameFromBranch(input.previewBranch);

    if (input.previewName !== undefined && input.previewName !== previewName)
      return Result.err(
        new InvalidOperation({
          code: "BAD_REQUEST",
          message: "A Git preview's name must be derived from its branch",
        }),
      );

    if (previewName !== undefined && input.parentId === null)
      return Result.err(
        new InvalidOperation({
          code: "BAD_REQUEST",
          message: "A named preview requires a parent app",
        }),
      );

    if (input.parentId !== null) {
      const parent = await managedApp(transaction, principal, input.parentId);

      if (parent.isErr()) return parent;

      if (parent.value.state === "deleting")
        return Result.err(
          new InvalidOperation({ code: "CONFLICT", message: "The parent app is being deleted" }),
        );

      if (parent.value.parentId !== null)
        return Result.err(
          new InvalidOperation({
            code: "BAD_REQUEST",
            message: "Choose an original app as the preview parent",
          }),
        );
      accessGroups = contract.appAccessGroups.parse(parent.value.accessGroups);
      accessPeople = contract.appAccessPeople.parse(parent.value.accessPeople);
      accessRevision = parent.value.accessRevision;

      if (input.previewBranch === "main")
        return Result.err(
          new InvalidOperation({
            code: "BAD_REQUEST",
            message: "A preview must use a different source branch from the main app",
          }),
        );

      if (previewName !== undefined) {
        if (
          parent.value.parentId !== null ||
          parent.value.hostname !== hostnameFor(parent.value.slug)
        )
          return Result.err(
            new InvalidOperation({
              code: "BAD_REQUEST",
              message: "Choose an original app as the preview parent",
            }),
          );

        // A suffixed execution shares one wildcard domain for apps and named previews.
        hostname = `${previewName}${execution.appHostnameSuffix === null ? "." : "-"}${parent.value.hostname}`;
      }
    }

    await requireAvailableHostname(transaction, hostname, configuration.APP_DOMAIN);

    const [record] = await transaction
      .insert(apps)
      .values({
        id: crypto.randomUUID(),
        slug: input.slug,
        displayName: input.displayName,
        parentId: input.parentId,
        sourceBranch: input.previewBranch ?? null,
        accessGroups,
        accessPeople,
        accessRevision,
        organizationId: execution.organizationId,
        ownerId: principal.id,
        hostname,
      })
      .onConflictDoNothing()
      .returning();

    if (!record)
      return Result.err(
        new InvalidOperation({
          code: "CONFLICT",
          message: "This app name or preview hostname is already in use",
        }),
      );

    created = true;

    return Result.ok(presentApp(record, configuration));
  });

  if (created && result.isOk())
    observe(observation, {
      event: "app_created",
      id: result.value.id,
      userId: principal.id,
      organizationId: principal.application.organizationId,
      properties: { app_id: result.value.id, preview: input.parentId !== null },
    });

  return result;
};

export type CatalogCaller = Parameters<typeof contract.hasAppAccess>[1];

// A management role never stands in for the person who will open the app.
const catalogAllows = (
  record: Pick<typeof apps.$inferSelect, "accessGroups" | "accessPeople">,
  caller: CatalogCaller | null,
) => {
  const groups = contract.appAccessGroups.parse(record.accessGroups);
  const people = contract.appAccessPeople.parse(record.accessPeople);

  return caller
    ? contract.hasAppAccess({ groups, people }, caller)
    : !groups.length && !people.length;
};

export const createAppService = (
  database: Database,
  configuration: Configuration,
  execution?: HostedExecution,
  observation?: Observation,
  sourceSupported = false,
) => ({
  catalog: (
    principal: Principal,
    resolveCaller?: () => Promise<CatalogCaller | null>,
    appId?: string,
  ) =>
    readOnly(database, async (transaction) => {
      const records = await transaction
        .select({
          ...catalogColumns,
          accessGroups: apps.accessGroups,
          accessPeople: apps.accessPeople,
        })
        .from(apps)
        .leftJoin(deployments, eq(deployments.id, apps.activeDeploymentId))
        .leftJoin(artifacts, eq(artifacts.id, deployments.artifactId))
        .where(and(published(principal), appId ? eq(apps.id, appId) : undefined))
        .orderBy(apps.displayName, apps.id);

      const caller =
        resolveCaller && records.some((record) => !catalogAllows(record, null))
          ? await resolveCaller()
          : null;

      return Result.ok(
        records.flatMap(({ accessGroups, accessPeople, ...record }) =>
          catalogAllows({ accessGroups, accessPeople }, caller)
            ? [presentCatalogEntry(record, configuration)]
            : [],
        ),
      );
    }),
  /**
   * The running apps the caller owns, newest first, whether the catalog lists them or not.
   * Home shows unlisted apps to their owner so they can publish them from the card.
   * Connectors have their place on My connections instead.
   */
  ownedLiveApps: (principal: Principal) =>
    readOnly(database, async (transaction) => {
      const records = await transaction
        .select({ ...catalogColumns, catalogListed: apps.catalogListed })
        .from(apps)
        .leftJoin(deployments, eq(deployments.id, apps.activeDeploymentId))
        .leftJoin(artifacts, eq(artifacts.id, deployments.artifactId))
        .where(and(live(principal), eq(apps.ownerId, principal.id), not(connector)))
        .orderBy(desc(apps.createdAt), apps.id);

      return Result.ok(
        records.map(({ catalogListed, ...record }) => ({
          ...presentCatalogEntry(record, configuration),
          catalogListed,
        })),
      );
    }),
  /** An app's page for the people who use it. Those who manage the app see it before it is published. */
  listing: (principal: Principal, appId: string) =>
    readOnly(database, async (transaction) => {
      const [record] = await transaction
        .select({
          id: apps.id,
          displayName: apps.displayName,
          description: apps.description,
          about: apps.about,
          hostname: apps.hostname,
          activeDeploymentId: apps.activeDeploymentId,
          appliedCapabilities: apps.appliedCapabilities,
          owner: user.name,
          manifest: artifacts.manifest,
          connector,
        })
        .from(apps)
        .leftJoin(user, eq(user.id, apps.ownerId))
        .leftJoin(deployments, eq(deployments.id, apps.activeDeploymentId))
        // Screenshots are served for the apps whose icon is, so the page names no others.
        .leftJoin(
          artifacts,
          and(
            eq(artifacts.id, deployments.artifactId),
            eq(apps.webEnabled, true),
            eq(apps.state, "active"),
          ),
        )
        .where(
          and(eq(apps.id, appId), or(published(principal), appVisibility(transaction, principal))),
        );

      if (!record)
        return Result.err(new InvalidOperation({ code: "NOT_FOUND", message: "App not found" }));

      const { appliedCapabilities, manifest, ...listing } = record;

      const assets = contract.assetManifest.parse(manifest ?? {});

      return Result.ok({
        ...listing,
        url: appUrl(record.hostname, configuration.APP_HTTPS_PORT),
        screenshots: screenshotNumbers.filter((number) => findAppScreenshot(assets, number)),
        uses: usedApps({ ...listing, appliedCapabilities }),
      });
    }),
  rename: (principal: Principal, appId: string, displayName: string) =>
    transact(database, async (transaction) => {
      const access = await managedApp(transaction, principal, appId);

      if (access.isErr()) return access;
      await transaction.update(apps).set({ displayName }).where(eq(apps.id, appId));

      return Result.ok({ displayName });
    }),
  setDescription: (principal: Principal, appId: string, text: string) =>
    transact(database, async (transaction) => {
      const access = await managedApp(transaction, principal, appId);

      if (access.isErr()) return access;
      const description = text || null;
      await transaction.update(apps).set({ description }).where(eq(apps.id, appId));

      return Result.ok({ description });
    }),
  setAbout: (principal: Principal, appId: string, text: string) =>
    transact(database, async (transaction) => {
      const access = await managedApp(transaction, principal, appId);

      if (access.isErr()) return access;
      const about = text || null;
      await transaction.update(apps).set({ about }).where(eq(apps.id, appId));

      return Result.ok({ about });
    }),
  setCatalogListing: (principal: Principal, appId: string, listed: boolean) =>
    transact(database, async (transaction) => {
      const access = await managedApp(transaction, principal, appId);

      if (access.isErr()) return access;
      const record = access.value;

      if (!principal.application.admin && record.ownerId !== principal.id)
        return Result.err(
          new InvalidOperation({
            code: "FORBIDDEN",
            message: "Only owners and admins can change whether an app shows on Home.",
          }),
        );

      if (
        listed &&
        (record.parentId !== null || record.state !== "active" || !record.activeDeploymentId)
      )
        return Result.err(
          new InvalidOperation({
            code: "CONFLICT",
            message: "Only active apps that are not previews can show on Home.",
          }),
        );

      await transaction.update(apps).set({ catalogListed: listed }).where(eq(apps.id, appId));

      return Result.ok({ listed });
    }),
  list: (principal: Principal) =>
    readOnly(database, async (transaction) => {
      const records = await transaction
        .select({ app: apps, metadata: artifacts.metadata, connector })
        .from(apps)
        .leftJoin(deployments, eq(deployments.id, apps.activeDeploymentId))
        .leftJoin(artifacts, eq(artifacts.id, deployments.artifactId))
        .where(appVisibility(transaction, principal))
        .orderBy(apps.slug);

      return Result.ok(
        records.map(({ app, metadata, connector }) => ({
          ...presentApp(app, configuration),
          connector,
          source: presentAppSource(
            app,
            metadata ? (contract.workerMetadata.parse(metadata).source ?? null) : null,
            sourceSupported,
          ),
        })),
      );
    }),
  get: (principal: Principal, appId: string) =>
    readOnly(database, async (transaction) => {
      const record = await readableApp(transaction, principal, appId);

      if (record.isErr()) return record;

      const [active] = record.value.activeDeploymentId
        ? await transaction
            .select({ metadata: artifacts.metadata })
            .from(deployments)
            .innerJoin(artifacts, eq(artifacts.id, deployments.artifactId))
            .where(eq(deployments.id, record.value.activeDeploymentId))
        : [];

      return Result.ok({
        ...presentApp(record.value, configuration),
        source: presentAppSource(
          record.value,
          active ? (contract.workerMetadata.parse(active.metadata).source ?? null) : null,
          sourceSupported,
        ),
      });
    }),
  /**
   * Records the template an install deployed, once that deployment was
   * accepted. Only the app's first deployment installs a template, so an app
   * someone else deployed meanwhile is not marked. The template describes the
   * app unless someone already did; the result is the description it then has.
   */
  recordTemplateInstall: (
    appId: string,
    deploymentId: string,
    template: { id: string; commit: string; description?: string | undefined },
  ) =>
    transact(database, async (transaction) => {
      const [recorded] = await transaction
        .update(apps)
        .set({
          templateId: template.id,
          templateCommit: template.commit,
          description: sql`coalesce(${apps.description}, ${template.description ?? null})`,
        })
        .where(
          and(
            eq(apps.id, appId),
            isNull(apps.templateId),
            notExists(
              transaction
                .select({ id: deployments.id })
                .from(deployments)
                .where(and(eq(deployments.appId, appId), ne(deployments.id, deploymentId))),
            ),
          ),
        )
        .returning({ description: apps.description });

      return Result.ok(recorded);
    }),
  /** The newest app the caller manages per catalog template it was installed from. */
  templateInstalls: (principal: Principal) =>
    transact(database, async (transaction) => {
      const records = await transaction
        .select({ id: apps.id, hostname: apps.hostname, templateId: apps.templateId })
        .from(apps)
        .where(and(appVisibility(transaction, principal), isNotNull(apps.templateId)))
        .orderBy(desc(apps.createdAt));

      const installed = new Map<string, { id: string; hostname: string }>();

      for (const { templateId, ...app } of records)
        if (templateId && !installed.has(templateId)) installed.set(templateId, app);

      return Result.ok(installed);
    }),
  /** The host name a new original app of this name gets in the caller's organization. */
  newAppHostname: (principal: Principal, slug: string) =>
    readOnly(database, async (transaction) => {
      const [execution] = await transaction
        .select({ appHostnameSuffix: organizationRuntimes.appHostnameSuffix })
        .from(organizationRuntimes)
        .where(eq(organizationRuntimes.organizationId, principal.application.organizationId));

      if (!execution)
        return Result.err(
          new InvalidOperation({ code: "NOT_FOUND", message: "Organization runtime not found" }),
        );

      return Result.ok(
        contract.workerHostname(slug, execution.appHostnameSuffix, configuration.APP_DOMAIN),
      );
    }),
  /**
   * The organization's app of this name, visible to the caller or not, and
   * whether it was ever deployed.
   */
  named: (principal: Principal, slug: string) =>
    transact(database, async (transaction) => {
      const [existing] = await transaction
        .select({
          id: apps.id,
          parentId: apps.parentId,
          visible: sql<boolean>`${appVisibility(transaction, principal)}`,
        })
        .from(apps)
        .where(
          and(
            isNull(apps.removedAt),
            eq(apps.organizationId, principal.application.organizationId),
            eq(apps.slug, slug),
          ),
        )
        .limit(1);

      if (!existing) return Result.ok(null);

      const [deployment] = await transaction
        .select({ id: deployments.id })
        .from(deployments)
        .where(eq(deployments.appId, existing.id))
        .limit(1);

      return Result.ok({
        id: existing.id,
        deployed: deployment !== undefined,
        preview: existing.parentId !== null,
        /** Whether the caller sees the app; details of other apps stay private. */
        visible: existing.visible,
      });
    }),
  create: (principal: Principal, input: z.infer<typeof contract.createAppInput>) =>
    provisionApp(database, configuration, principal, input, "create", observation),
  resolve: (principal: Principal, slug: string) =>
    provisionApp(
      database,
      configuration,
      principal,
      { slug, displayName: slug, parentId: null },
      "resolve",
      observation,
    ),
  history: async (principal: Principal, appId: string) => {
    const history = await readOnly(database, async (transaction) => {
      const access = await readableApp(transaction, principal, appId);

      if (access.isErr()) return access;

      const records = await transaction
        .select()
        .from(deployments)
        .where(eq(deployments.appId, appId))
        .orderBy(desc(deployments.createdAt))
        .limit(100);

      return Result.ok(records.map(presentDeployment));
    });

    if (history.isErr() || !execution) return history;

    return execution.history(history.value);
  },
  events: (principal: Principal, appId: string, deploymentId: string) =>
    transact(database, async (transaction) => {
      const access = await managedApp(transaction, principal, appId);

      if (access.isErr()) return access;

      const [deployment] = await transaction
        .select({ id: deployments.id })
        .from(deployments)
        .where(and(eq(deployments.id, deploymentId), eq(deployments.appId, appId)));

      if (!deployment)
        return Result.err(
          new InvalidOperation({ code: "NOT_FOUND", message: "Deployment not found" }),
        );

      const records = await transaction
        .select()
        .from(deploymentEvents)
        .where(eq(deploymentEvents.deploymentId, deploymentId))
        .orderBy(deploymentEvents.id)
        .limit(500);

      return Result.ok(
        records.map((record) =>
          contract.deploymentEvent.parse({ ...record, createdAt: record.createdAt.toISOString() }),
        ),
      );
    }),
  rollback: async (principal: Principal, appId: string, artifactId: string, requestId: string) => {
    const prepared = await transact(database, async (transaction) => {
      const access = await managedApp(transaction, principal, appId);

      if (access.isErr()) return access;

      if (access.value.state === "deleting")
        return Result.err(
          new InvalidOperation({ code: "CONFLICT", message: "App is being deleted" }),
        );

      const [artifact] = await transaction
        .select({ id: artifacts.id })
        .from(artifacts)
        .where(and(eq(artifacts.id, artifactId), eq(artifacts.appId, appId)));

      if (!artifact)
        return Result.err(
          new InvalidOperation({ code: "NOT_FOUND", message: "Artifact not found in this app" }),
        );

      return enqueueDeployment(transaction, access.value, artifactId, requestId, {
        rollback: true,
        hosted: Boolean(execution),
      });
    });

    if (prepared.isErr() || !execution) return prepared;

    return execution.deploy(prepared.value, requestId, true, principal);
  },
  remove: (principal: Principal, appId: string) => {
    if (execution) return execution.remove(principal, appId);

    return transact(database, async (transaction) => {
      const access = await managedApp(transaction, principal, appId);

      if (access.isErr()) return access;

      await requireAgentExecution(transaction, access.value.organizationId, "App removal");
      await enqueueAppRemoval(transaction, access.value);

      return Result.ok({ accepted: true });
    });
  },
  access: (principal: Principal, appId: string, search: string) =>
    readOnly(database, async (transaction) => {
      const access = await readableApp(transaction, principal, appId);

      if (access.isErr()) return access;

      const canManage = principal.application.admin || access.value.ownerId === principal.id;

      const [owner] = await transaction
        .select({ name: user.name, email: user.email })
        .from(user)
        .where(eq(user.id, access.value.ownerId));

      const grants = await transaction
        .select({ userId: user.id, name: user.name, email: user.email })
        .from(appGrants)
        .innerJoin(user, eq(user.id, appGrants.userId))
        .where(eq(appGrants.appId, appId));

      const candidates =
        canManage && search
          ? await findMembers(transaction, principal.application.organizationId, search)
          : [];

      return Result.ok({
        canManage,
        owner: owner ?? null,
        grants,
        candidates: candidates
          .slice(0, 50)
          .filter(
            (person) =>
              person.userId !== access.value.ownerId &&
              !grants.some((grant) => grant.userId === person.userId),
          ),
        hasMore: candidates.length > 50,
      });
    }),
  grant: (principal: Principal, appId: string, userId: string) =>
    transact(database, async (transaction) => {
      const access = await managedApp(transaction, principal, appId);

      if (access.isErr()) return access;

      if (!principal.application.admin && access.value.ownerId !== principal.id)
        return Result.err(
          new InvalidOperation({
            code: "FORBIDDEN",
            message: "Only the owner or an administrator can change app permissions",
          }),
        );

      const [person] = await transaction
        .select({ id: user.id })
        .from(user)
        .innerJoin(
          member,
          and(
            eq(member.userId, user.id),
            eq(member.organizationId, principal.application.organizationId),
          ),
        )
        .where(eq(user.id, userId));

      if (!person)
        return Result.err(
          new InvalidOperation({
            code: "NOT_FOUND",
            message: "An active company user is required",
          }),
        );

      await transaction.insert(appGrants).values({ appId, userId }).onConflictDoNothing();

      return Result.ok({ granted: true });
    }),
  revoke: (principal: Principal, appId: string, userId: string) =>
    transact(database, async (transaction) => {
      const access = await managedApp(transaction, principal, appId);

      if (access.isErr()) return access;

      if (!principal.application.admin && access.value.ownerId !== principal.id)
        return Result.err(
          new InvalidOperation({
            code: "FORBIDDEN",
            message: "Only the owner or an administrator can change app permissions",
          }),
        );

      await transaction
        .delete(appGrants)
        .where(and(eq(appGrants.appId, appId), eq(appGrants.userId, userId)));

      return Result.ok({ revoked: true });
    }),
});

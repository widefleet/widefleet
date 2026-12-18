import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organization, ssoProvider, user } from "./auth-schema.ts";

export const organizationRuntimes = pgTable(
  "organization_runtime",
  {
    organizationId: text("organization_id")
      .primaryKey()
      .references(() => organization.id),
    appHostnameSuffix: text("app_hostname_suffix").unique(),
    executor: text({ enum: ["agent", "cloudflare"] })
      .notNull()
      .default("agent"),
    runtime: jsonb(),
    appliedRuntime: jsonb("applied_runtime"),
    runtimeJobId: uuid("runtime_job_id"),
    // The public key that app secret values are sealed to, once the organization's agent
    // reported it for its runtime. A Cloudflare installation asks its runtime instead.
    appSecretKey: jsonb("app_secret_key"),
    httpBlocked: boolean("http_blocked").notNull().default(false),
  },
  (table) => [
    check("organization_runtime_executor_check", sql`${table.executor} IN ('agent', 'cloudflare')`),
    check(
      "organization_runtime_hostname_suffix_check",
      sql`${table.appHostnameSuffix} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(${table.appHostnameSuffix}) <= 61`,
    ),
  ],
);

export const runtimeReleases = pgTable("runtime_release", {
  version: text().primaryKey(),
  checksum: text().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const cloudflareSubscriptionUpdates = pgTable("cloudflare_subscription_updates", {
  scope: text().primaryKey(),
  pending: jsonb(),
});

export const cloudflareRuntimeBindings = pgTable("cloudflare_runtime_bindings", {
  scope: text().primaryKey(),
  pending: jsonb(),
});

export const agents = pgTable("agent", {
  id: uuid().primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id),
  name: text().notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  enabled: boolean().notNull().default(true),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const apps = pgTable(
  "app",
  {
    id: uuid().primaryKey(),
    slug: text().notNull(),
    displayName: text("display_name").notNull(),
    description: text(),
    about: text(),
    catalogListed: boolean("catalog_listed").notNull().default(false),
    parentId: uuid("parent_id"),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id),
    ownerId: text("owner_id").notNull(),
    hostname: text().notNull(),
    state: text({ enum: ["created", "active", "deleting"] })
      .notNull()
      .default("created"),
    activeDeploymentId: uuid("active_deployment_id"),
    sourceBranch: text("source_branch"),
    // The catalog template the app was installed from, and its commit.
    templateId: text("template_id"),
    templateCommit: text("template_commit"),
    webEnabled: boolean("web_enabled").notNull().default(true),
    secrets: jsonb().notNull().default({}),
    secretRevision: integer("secret_revision").notNull().default(0),
    appliedSecretRevision: integer("applied_secret_revision"),
    secretDeploymentId: uuid("secret_deployment_id"),
    accessGroups: jsonb("access_groups").notNull().default([]),
    accessPeople: jsonb("access_people").notNull().default([]),
    accessRevision: integer("access_revision").notNull().default(0),
    appliedAccessRevision: integer("applied_access_revision"),
    accessError: text("access_error"),
    networkPolicy: jsonb("network_policy").notNull().default({ backend: [], browser: [] }),
    networkRevision: integer("network_revision").notNull().default(0),
    appliedNetworkRevision: integer("applied_network_revision"),
    networkError: text("network_error"),
    capabilities: jsonb().notNull().default({}),
    capabilityRevision: integer("capability_revision").notNull().default(0),
    appliedCapabilities: jsonb("applied_capabilities"),
    appliedCapabilityRevision: integer("applied_capability_revision"),
    capabilityError: text("capability_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    index("app_parent_idx").on(table.parentId),
    uniqueIndex("app_organization_slug_unique")
      .on(table.organizationId, table.slug)
      .where(sql`${table.removedAt} IS NULL`),
    uniqueIndex("app_hostname_unique")
      .on(table.hostname)
      .where(sql`${table.removedAt} IS NULL`),
  ],
);

const bytes = customType<{ data: Uint8Array<ArrayBuffer>; driverData: Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (value) => new Uint8Array(value),
  toDriver: (value) => Buffer.from(value),
});

// Each user's copy of their sign-in provider's picture. It stays out of the `user` row,
// which Better Auth reads on every session lookup.
export const userPictures = pgTable("user_picture", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  contentType: text("content_type").notNull(),
  bytes: bytes("bytes").notNull(),
  version: text("version").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
});

export const appGrants = pgTable(
  "app_grant",
  {
    appId: uuid("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.appId, table.userId] })],
);

export const uploadSessions = pgTable(
  "upload_session",
  {
    id: uuid().primaryKey(),
    appId: uuid("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    manifest: jsonb().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("upload_session_app_idx").on(table.appId)],
);

export const artifacts = pgTable("artifact", {
  id: uuid().primaryKey(),
  appId: uuid("app_id")
    .notNull()
    .references(() => apps.id, { onDelete: "cascade" }),
  metadata: jsonb().notNull(),
  manifest: jsonb().notNull(),
  modules: jsonb().notNull(),
  // A summary of the API documentation kept in artifact storage, or null without any.
  documentation: jsonb(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const deployments = pgTable(
  "deployment",
  {
    id: uuid().primaryKey(),
    appId: uuid("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    artifactId: uuid("artifact_id")
      .notNull()
      .references(() => artifacts.id),
    status: text({ enum: ["queued", "running", "succeeded", "failed"] })
      .notNull()
      .default("queued"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    message: text(),
    requestId: text("request_id").notNull(),
  },
  (table) => [uniqueIndex("deployment_request_idx").on(table.appId, table.requestId)],
);

export const jobs = pgTable(
  "job",
  {
    id: uuid().primaryKey(),
    sequence: bigint({ mode: "number" }).generatedAlwaysAsIdentity().unique(),
    appId: uuid("app_id").references(() => apps.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id),
    agentId: uuid("agent_id").references(() => agents.id),
    deploymentId: uuid("deployment_id").references(() => deployments.id),
    kind: text({
      enum: ["deploy", "runtime", "delete", "configure", "migrations", "workflows"],
    }).notNull(),
    migration: jsonb(),
    workflow: jsonb(),
    rollback: boolean().notNull().default(false),
    access: jsonb(),
    network: jsonb(),
    capabilities: jsonb(),
    appSecrets: jsonb("app_secrets"),
    runtime: jsonb(),
    state: text({ enum: ["queued", "running", "succeeded", "failed"] })
      .notNull()
      .default("queued"),
    attempt: integer().notNull().default(0),
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    result: jsonb(),
  },
  (table) => [
    index("job_organization_state_idx").on(table.organizationId, table.state, table.sequence),
    index("job_app_capability_snapshot_idx").on(
      table.appId,
      table.deploymentId,
      table.state,
      sql`(${table.capabilities}->>'revision')`,
      table.sequence.desc(),
    ),
  ],
);

// A projection of accepted Cloudflare operations. Workflows own scheduling and retries;
// this history is never scanned or claimed to start work.
export const cloudflareOperations = pgTable(
  "cloudflare_operation",
  {
    id: uuid().primaryKey(),
    appId: uuid("app_id").references(() => apps.id, { onDelete: "cascade" }),
    organizationId: text("organization_id").references(() => organization.id, {
      onDelete: "cascade",
    }),
    sequence: bigint({ mode: "number" }).generatedAlwaysAsIdentity().unique(),
    command: jsonb().notNull(),
    targets: jsonb().notNull(),
    result: jsonb().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    error: text(),
  },
  (table) => [
    check(
      "cloudflare_operation_scope_check",
      sql`num_nonnulls(${table.appId}, ${table.organizationId}) = 1`,
    ),
  ],
);

// A build of an app commit on the server; the actor that started it publishes its deployment.
export const appBuilds = pgTable(
  "app_build",
  {
    id: uuid().primaryKey(),
    appId: uuid("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    actor: jsonb().notNull(),
    commit: text().notNull(),
    branch: text().notNull(),
    directory: text().notNull(),
    status: text({ enum: ["queued", "running", "succeeded", "failed"] })
      .notNull()
      .default("queued"),
    deploymentId: uuid("deployment_id").references(() => deployments.id, { onDelete: "set null" }),
    message: text(),
    log: text().notNull().default(""),
    /** How the starter signed in: the organization whose company SSO or recovery authenticated it. */
    identityOrganizationId: text("identity_organization_id"),
    recovery: boolean().notNull().default(false),
    /** Whether the starter's credential has platform:read, which the build then has too. */
    reads: boolean().notNull().default(false),
    /** When the build stops, however often it runs; its token ends then too. */
    deadline: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [index("app_build_app_idx").on(table.appId, table.createdAt)],
);

export const deploymentEvents = pgTable("deployment_event", {
  id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  deploymentId: uuid("deployment_id")
    .notNull()
    .references(() => deployments.id, { onDelete: "cascade" }),
  level: text({ enum: ["info", "error"] }).notNull(),
  message: text().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const jobReceipts = pgTable("job_receipt", {
  jobId: uuid("job_id").primaryKey(),
  agentId: uuid("agent_id")
    .notNull()
    .references(() => agents.id),
  leaseToken: uuid("lease_token").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const installation = pgTable("installation", {
  id: text().primaryKey(),
  reportingId: uuid("reporting_id").notNull().defaultRandom(),
  reportingRevision: integer("reporting_revision").notNull().default(0),
  usageReporting: boolean("usage_reporting").notNull().default(true),
  crashReporting: boolean("crash_reporting").notNull().default(true),
  ownerId: text("owner_id").references(() => user.id),
  bootstrapPending: boolean("bootstrap_pending").notNull().default(false),
});

export const organizationSettings = pgTable("organization_settings", {
  organizationId: text("organization_id")
    .primaryKey()
    .references(() => organization.id),
  settings: jsonb().notNull(),
  appClientSecret: text("app_client_secret"),
  directorySecret: text("directory_secret"),
  // The Google Workspace account access an administrator granted the directory client.
  directoryGrant: text("directory_grant"),
  ssoRequired: boolean("sso_required").notNull().default(false),
  joinDomains: jsonb("join_domains").notNull().default([]),
  restrictOrganizationCreation: boolean("restrict_organization_creation").notNull().default(false),
  // Addresses on the verified domains sign in only through this organization's SSO.
  domainSsoRequired: boolean("domain_sso_required").notNull().default(false),
});

// Each company email domain is proven separately. Verified domains are mirrored into
// sso_provider.domain, which Better Auth reads for its own SSO decisions.
export const ssoDomains = pgTable(
  "sso_domain",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => ssoProvider.organizationId, { onDelete: "cascade" }),
    domain: text("domain").notNull(),
    verificationToken: text("verification_token").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.domain] })],
);

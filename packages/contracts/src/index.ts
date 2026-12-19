export { appEventConfiguration } from "./app-events.ts";

export { workerHostname } from "./hostnames.ts";

export * from "./source.ts";

export { shortenTypeNames } from "./service-type-names.ts";

export { serviceBindingTypes } from "./service-binding-types.ts";

export * from "./app-skills.ts";

import { z } from "zod";
import { recipientKey } from "./recipient-key.ts";
import { appSourceSummary, gitBranch, sourceRevision } from "./source.ts";
import { appSkills, appSkillSummary } from "./app-skills.ts";

import {
  appRpcMethod,
  serviceDescriptionMaxMethods,
  serviceDescriptionMaxTypes,
  serviceDocumentation,
  serviceMethodSelection,
  serviceMethodSummary,
  serviceTypeName,
} from "./service-documentation.ts";

export * from "./mcp.ts";

export * from "./assistant-connections.ts";

export * from "./user-connections.ts";

import { organizationIdentifier } from "./organizations.ts";
import { appAccessSnapshot } from "./app-access.ts";
import { networkDeclaration, networkPolicy, networkSnapshot } from "./network.ts";
import { migrationEntry } from "./migrations.ts";
import { workflowName, workflowRequest, workflowSchedules } from "./workflows.ts";
import { templatePath } from "./templates.ts";

export * from "./migrations.ts";

export * from "./workflows.ts";

export * from "./cron.ts";

export * from "./network.ts";

export * from "./app-access.ts";

export * from "./directory.ts";

export * from "./organizations.ts";

export * from "./members.ts";

export * from "./reporting.ts";

export * from "./templates.ts";

export * from "./service-input.ts";

export const protocolVersion = 1;

export const identifier = z.uuid();

export const appSlug = z
  .string()
  .min(1)
  .max(48)
  .regex(/^[a-z](?:[a-z0-9-]*[a-z0-9])?$/);

export const appNameLength = 120;

/** The name people see. An app's slug and address do not follow it. */
export const appDisplayName = z.string().trim().min(1).max(appNameLength);

/** PNG icons an app can ship; installed apps and home screens use them. */
export const appPngIcons = [
  "/apple-touch-icon.png",
  "/favicon.png",
  "/icon-192.png",
  "/icon-512.png",
] as const;

/**
 * Icons rendered from `/favicon.svg` (at most 256 KiB) for an app that ships no PNG
 * icon, as crates/platform-app-icons renders them. iOS requests the first at the
 * root and shows transparency as black, so it is opaque.
 */
export const generatedAppIcons = [
  { path: "/apple-touch-icon.png", size: 180, opaque: true },
  { path: "/icon-192.png", size: 192, opaque: false },
  { path: "/icon-512.png", size: 512, opaque: false },
] as const;

export const appIconSource = { path: "/favicon.svg", maxBytes: 256 * 1024 } as const;

export const wantsGeneratedIcons = (has: (path: string) => boolean) =>
  has(appIconSource.path) && !appPngIcons.some(has);

/** One sentence that tells people what an app is for. An empty text removes it. */
export const appDescriptionLength = 200;

export const appDescription = z.string().trim().max(appDescriptionLength);

/** A few sentences and points that tell people more about an app. An empty text removes it. */
export const appAboutLength = 2000;

export const appAbout = z.string().trim().max(appAboutLength);

export const createAppInput = z.strictObject({
  slug: appSlug.refine(
    (value) => !["auth", "mcp"].includes(value),
    "The auth and mcp hostnames are reserved for platform services",
  ),
  displayName: appDisplayName,
  parentId: identifier.nullable().default(null),
  previewBranch: gitBranch.optional(),
  previewName: z
    .string()
    .min(1)
    .max(48)
    .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/)
    .optional(),
});

export const app = z.strictObject({
  source: appSourceSummary.optional(),
  id: identifier,
  slug: appSlug,
  displayName: z.string(),
  description: z.string().nullable().default(null),
  about: z.string().nullable().default(null),
  catalogListed: z.boolean(),
  web: z.boolean().default(true),
  parentId: identifier.nullable(),
  organizationId: organizationIdentifier,
  hostname: z.string(),
  url: z.url(),
  createdAt: z.iso.datetime(),
  state: z.enum(["created", "active", "deleting"]),
  activeDeploymentId: identifier.nullable(),
});

/** An app in the list of apps a member manages. */
export const appListEntry = app.extend({ connector: z.boolean() });

export const deployment = z.strictObject({
  id: identifier,
  appId: identifier,
  artifactId: identifier,
  status: z.enum(["queued", "running", "succeeded", "failed"]),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  message: z.string().nullable(),
});

/**
 * A build of a commit from the app's Widefleet Git repository on the server,
 * as `widefleet deploy` builds on a computer. A succeeded build has published
 * its deployment, whose own status reports the rollout.
 */
export const appBuild = z.strictObject({
  id: identifier,
  appId: identifier,
  source: sourceRevision,
  status: z.enum(["queued", "running", "succeeded", "failed"]),
  deploymentId: identifier.nullable(),
  message: z.string().nullable(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});

/** A build with the output of its install and build commands. */
export const appBuildDetails = appBuild.extend({ log: z.string() });

export const appBuildInput = z.strictObject({
  /** The project directory inside the repository; that of the active deployment by default. */
  directory: sourceRevision.shape.directory.optional(),
});

/**
 * A package from the npm registry, optionally with a version, range or tag, as
 * `pnpm add` takes it. Protocols, URLs and paths are not packages of the registry.
 */
export const registryPackage = z
  .string()
  .max(256)
  .regex(
    /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*(?:@[a-zA-Z0-9.^~<>=|*+ -]+)?$/,
    "Name a package of the npm registry, optionally with @version",
  );

/** The largest dependency files, in characters. */
export const dependencyFileLimits = {
  "package.json": 1024 * 1024,
  "pnpm-lock.yaml": 8 * 1024 * 1024,
  "pnpm-workspace.yaml": 1024 * 1024,
} as const;

/** The files pnpm resolves a project's dependencies from. */
export const dependencyFiles = z.strictObject({
  "package.json": z.string().min(1).max(dependencyFileLimits["package.json"]),
  "pnpm-lock.yaml": z.string().min(1).max(dependencyFileLimits["pnpm-lock.yaml"]),
  "pnpm-workspace.yaml": z.string().max(dependencyFileLimits["pnpm-workspace.yaml"]).optional(),
});

/** Packages to add to a project, with the project's dependency files. */
export const appDependenciesInput = z.strictObject({
  files: dependencyFiles,
  packages: z.array(registryPackage).min(1).max(20),
});

/**
 * The project's dependency files with the added packages, and pnpm's output. The
 * workspace settings return when the project has them: with a catalog mode, pnpm
 * records the added versions there.
 */
export const appDependencies = z.strictObject({ files: dependencyFiles, log: z.string() });

export const deploymentEvent = z.strictObject({
  id: z.number().int(),
  deploymentId: identifier,
  createdAt: z.iso.datetime(),
  level: z.enum(["info", "error"]),
  message: z.string(),
});

export const appPath = z.strictObject({ appId: identifier });

export const sourceDeployTargetInput = z.union([appPath, z.strictObject({ slug: appSlug })]);

export const catalogEntry = app
  .pick({
    id: true,
    displayName: true,
    description: true,
    hostname: true,
    url: true,
    activeDeploymentId: true,
  })
  .extend({
    /** Whether the app connects people's own accounts with another system. */
    connector: z.boolean(),
    /** The apps whose APIs the active deployment may call. */
    uses: z.array(identifier),
  });

/** The place of a screenshot among an app's static assets, such as `/screenshots/1.png`. */
export const screenshotNumber = z.number().int().min(1).max(10);

/** An app's page for the people who use it. */
export const catalogApp = catalogEntry.extend({
  about: z.string().nullable(),
  /** The screenshots the active deployment carries. */
  screenshots: z.array(screenshotNumber),
  /** The name of the person who owns the app. */
  owner: z.string().nullable(),
});

export const catalogListing = z.strictObject({ listed: z.boolean() });

export const catalogListingInput = appPath.extend(catalogListing.shape);

export const appDescriptionChange = z.strictObject({ description: appDescription });

export const appDescriptionInput = appPath.extend(appDescriptionChange.shape);

export const appAboutChange = z.strictObject({ about: appAbout });

export const appAboutInput = appPath.extend(appAboutChange.shape);

export const appNameChange = z.strictObject({ displayName: appDisplayName });

export const appNameInput = appPath.extend(appNameChange.shape);

export const deploymentPath = z.strictObject({ deploymentId: identifier });

export const assetHash = z.string().regex(/^[a-f0-9]{32}$/);

export const checksum = z.string().regex(/^[a-f0-9]{64}$/);

export const assetPath = z
  .string()
  .min(2)
  .max(1024)
  .refine((value) => {
    for (const character of value) {
      if (character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) return false;
    }

    return (
      value.startsWith("/") &&
      !value.includes("\\") &&
      value
        .slice(1)
        .split("/")
        .every((segment) => segment.length > 0 && segment !== "." && segment !== "..")
    );
  }, "Expected an absolute asset path without traversal or control characters");

export const assetEntry = z.strictObject({
  hash: assetHash,
  size: z
    .number()
    .int()
    .min(0)
    .max(25 * 1024 * 1024),
});

export const assetManifest = z.record(assetPath, assetEntry).superRefine((manifest, context) => {
  const entries = Object.entries(manifest);

  if (entries.length > 10_000) {
    context.addIssue({ code: "custom", message: "At most 10,000 assets are allowed" });
  }

  const sizes = new Map<string, number>();

  for (const [, entry] of entries) {
    const existing = sizes.get(entry.hash);

    if (existing !== undefined && existing !== entry.size) {
      context.addIssue({ code: "custom", message: "An asset hash has conflicting sizes" });
    }

    sizes.set(entry.hash, entry.size);
  }

  if ([...sizes.values()].reduce((total, size) => total + size, 0) > 250 * 1024 * 1024) {
    context.addIssue({ code: "custom", message: "Assets exceed the 250 MiB deployment limit" });
  }
});

export const createUploadInput = z.strictObject({ manifest: assetManifest });

export const uploadSession = z.strictObject({
  id: identifier,
  url: z.url(),
  expiresAt: z.iso.datetime(),
  missing: z.array(assetHash),
});

export const bindingName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/);

export const appEnvironmentMaxBindings = 128;

export const appSecretName = bindingName.refine(
  (name) => !name.startsWith("WIDEFLEET_") && name !== "__proto__",
  "Reserved app secret name",
);

/** The secrets a deployment needs, from Wrangler's `secrets.required`. */
export const requiredSecrets = z
  .array(appSecretName)
  .max(appEnvironmentMaxBindings)
  .refine((names) => new Set(names).size === names.length, "Required secrets must be unique");

export const workerBinding = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("workflow"),
    name: bindingName,
    workflow_name: workflowName,
    class_name: bindingName,
    schedules: workflowSchedules.optional(),
  }),
  z.strictObject({
    type: z.literal("plain_text"),
    name: bindingName,
    text: z.string().max(16_384),
  }),
  z.strictObject({
    type: z.literal("d1"),
    name: bindingName,
    database_name: z.string().min(1).max(128),
    database_id: z.string().min(1).max(128).optional(),
  }),
  z.strictObject({
    type: z.literal("r2_bucket"),
    name: bindingName,
    bucket_name: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/),
  }),
  z.strictObject({
    type: z.literal("kv_namespace"),
    name: bindingName,
    id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  }),
]);

export const moduleName = z
  .string()
  .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/)
  .refine((name) => !name.startsWith("__widefleet_"), "Platform module names are reserved");

export const debugMetadata = z.strictObject({
  build_id: z.string().min(1).max(128),
  source_maps: z
    .record(z.union([moduleName, assetPath]), moduleName)
    .refine((maps) => Object.keys(maps).length <= 500, "Too many source maps"),
});

/**
 * Whether a Worker runs with Node.js compatibility. As in Cloudflare Workers, the
 * `nodejs_compat` flag enables it, and compatibility dates from 2026-08-04 enable it
 * by default: https://developers.cloudflare.com/workers/configuration/compatibility-flags/#nodejs-compatibility-flag
 */
export const nodeCompatibility = (worker: {
  compatibility_date: string;
  compatibility_flags: readonly string[];
}) =>
  worker.compatibility_flags.includes("nodejs_compat") || worker.compatibility_date >= "2026-08-04";

export const workerConfiguration = z.strictObject({
  main_module: moduleName,
  compatibility_date: z.iso.date(),
  compatibility_flags: z
    .array(z.enum(["nodejs_als", "nodejs_compat"]))
    .max(2)
    .refine((flags) => new Set(flags).size === flags.length, "Compatibility flags must be unique")
    .default([]),
  bindings: z.array(workerBinding).max(32).default([]),
  debug: debugMetadata.optional(),
});

export {
  appRpcMethod,
  listServiceMethods,
  selectServiceMethods,
  serviceDescriptionBudget,
  serviceDescriptionMaxMethods,
  serviceDescriptionMaxTypes,
  serviceMethodSelection,
  serviceTypeName,
  serviceMethodSummary,
  summaryLine,
  serviceDocumentation,
  serviceDocumentationMaxBytes,
  serviceDocumentationPart,
  serviceDocumentationMaxSignatures,
} from "./service-documentation.ts";

export const workerMetadata = workerConfiguration
  .extend({
    source: sourceRevision.optional(),
    web: z.boolean().optional(),
    // Origins the app declares in widefleet.jsonc; see networkDeclaration.
    network: networkDeclaration.optional(),
    entrypoints: z
      .array(bindingName)
      .max(32)
      .refine(
        (names) =>
          new Set(names).size === names.length &&
          names.every(
            (name) =>
              !name.startsWith("WIDEFLEET_") && !["Events", "WorkflowRunner"].includes(name),
          ),
        "Service entrypoints must be unique and cannot use platform names",
      )
      .optional(),
    crons: z.array(z.string().min(1)).default([]),
    // Older clients and stored snapshots include this field even when no queue is configured.
    queue_consumers: z.tuple([]).default([]),
    required_secrets: requiredSecrets.optional(),
    assets: z.strictObject({ upload_session: identifier, binding: bindingName.default("ASSETS") }),
  })
  .superRefine((metadata, context) => {
    const workflows = metadata.bindings
      .filter((binding) => binding.type === "workflow")
      .map((binding) => binding.workflow_name);

    if (new Set(workflows).size !== workflows.length)
      context.addIssue({ code: "custom", message: "Workflow names must be unique within an app" });
    const names = [metadata.assets.binding, ...metadata.bindings.map((binding) => binding.name)];

    if (new Set(names).size !== names.length) {
      context.addIssue({ code: "custom", message: "Binding names must be unique" });
    }

    if (metadata.required_secrets?.some((name) => names.includes(name)))
      context.addIssue({
        code: "custom",
        message: "Required secrets cannot use the name of a binding or variable",
      });

    if (names.some((name) => name.startsWith("WIDEFLEET_"))) {
      context.addIssue({
        code: "custom",
        message: "WIDEFLEET_ bindings are reserved for the platform",
      });
    }
  });

// Existing runtimes validate metadata strictly. Retain source provenance in the
// control plane.
export function executionWorkerMetadata(value: z.infer<typeof workerMetadata>) {
  const metadata = { ...value };
  delete metadata.source;
  // Declared origins are a control-plane request; runtimes enforce the granted
  // policy and reject metadata fields they do not know.
  delete metadata.network;
  // The control plane checks required secrets before it accepts a deployment.
  delete metadata.required_secrets;

  return metadata;
}

export const storedModule = z.strictObject({
  name: moduleName,
  type: z.enum(["esm", "wasm", "text", "data", "sourcemap"]),
  sha256: checksum,
  size: z
    .number()
    .int()
    .min(0)
    .max(20 * 1024 * 1024),
});

export const artifact = z.strictObject({
  id: identifier,
  appId: identifier,
  metadata: workerMetadata,
  manifest: assetManifest,
  modules: z.array(storedModule).min(1).max(532),
});

// The release is independent of the agent executable. Protocol changes, rather
// than JavaScript changes, determine whether an installer update is necessary.
export const runtimeRelease = z
  .strictObject({
    protocol: z.literal(3),
    auth: z.literal(1),
    // Build metadata names one of several builds of a product version, for example
    // each hosted deployment. Published releases carry the plain product version.
    version: z
      .string()
      .max(64)
      .regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/),
    // Previously published loaders retain their original release metadata.
    celld: z.enum(["0.6.2", "0.6.3-widefleet.1", "0.6.3-widefleet.2"]).optional(),
    workerd: z.literal("2026-12-10").optional(),
    workflows: z.literal(1).optional(),
    cloudflare: z.literal([1, 2]).optional(),
    // The runtime accepts service-index refreshes from publishers.
    search: z.literal(1).optional(),
    // The runtime starts Workflow schedules once a publisher reports an activation.
    schedules: z.literal(1).optional(),
    main: z.literal("loader.js"),
    modules: z
      .array(
        z.strictObject({
          name: moduleName,
          source: z.string(),
          sha256: checksum,
        }),
      )
      .min(1),
  })
  .refine(
    (release) => Boolean(release.celld) !== Boolean(release.workerd),
    "Expected one runtime engine",
  );

export { appCaller, appUserDistinctId } from "./app-caller.ts";

const appSecretMaxBytes = 5_000;

const appSecretSizeMessage = "Secret value must contain at most 5 KB (5000 UTF-8 bytes)";

export const appSecretValue = z
  .string()
  .min(1)
  .max(appSecretMaxBytes, appSecretSizeMessage)
  .refine(
    (value) => new TextEncoder().encode(value).byteLength <= appSecretMaxBytes,
    appSecretSizeMessage,
  );

export const appSecretPreparation = z.strictObject({
  appId: identifier,
  revision: z.number().int().nonnegative(),
  values: z.record(appSecretName, appSecretValue),
});

/** A value sealed to a runtime's app secret key. The largest value stays below 8 KB sealed. */
export const sealedAppSecret = z.string().min(1).max(10_000);

/**
 * A new value for an app secret, which the client sealed to the `sealingKey`
 * of the app's secret status for `appSecretContext`, so the control plane
 * never reads it. Only while that key is `null` is the value itself accepted.
 */
export const appSecretUpdate = z
  .strictObject({ value: appSecretValue.optional(), sealed: sealedAppSecret.optional() })
  .refine(
    (update) => (update.value === undefined) !== (update.sealed === undefined),
    "Send either the value or a sealed value",
  );

/** What a value sealed for an app's secret names, so it opens for no other app or secret. */
export const appSecretContext = (appId: string, name: string) => JSON.stringify([appId, name]);

/**
 * The secrets of a new revision, whose values only the runtime can open. The
 * runtime takes the values of the names in `keep` from the revision it holds
 * as `base` and opens those in `set`, each sealed to its app secret key for
 * `appSecretContext`. Names in neither are not part of the revision. The
 * sender therefore needs no values, only the names the runtime already holds.
 * A change of a revision to itself that keeps every name confirms that the
 * runtime still holds them.
 */
export const appSecretChange = z
  .strictObject({
    appId: identifier,
    base: z.number().int().nonnegative(),
    revision: z.number().int().positive(),
    keep: z.array(appSecretName),
    set: z.record(appSecretName, sealedAppSecret),
  })
  .refine((change) => change.revision >= change.base, "The revision cannot precede its base")
  .refine(
    (change) => change.keep.every((name) => !Object.hasOwn(change.set, name)),
    "A secret is either kept or set",
  );

/** The secrets an app has after a change, as the runtime confirms them. */
export const appSecretChangeResult = z.strictObject({
  revision: z.number().int().positive(),
  names: z.array(appSecretName),
});

export const appSecretStatus = z.strictObject({
  names: z.array(appSecretName),
  /** The secrets the latest deployment's version requires, set or not. */
  required: z.array(appSecretName),
  revision: z.number().int().nonnegative(),
  appliedRevision: z.number().int().nonnegative().nullable(),
  deployment: deployment.nullable(),
  /**
   * The key of the app's runtime, to which clients seal a value before they
   * send it. `null` while the runtime has published none; only then does the
   * control plane accept the values themselves, which it encrypts.
   */
  sealingKey: recipientKey.nullable().default(null),
});

export const templateInstallInput = templatePath.extend({
  /** The new app's name; the template ID by default. */
  name: appSlug.optional(),
  /**
   * Values of the secrets the template requires, saved before its first
   * deployment. Accepted only while the template's `sealingKey` is `null`.
   */
  secrets: z.record(appSecretName, appSecretValue).default({}),
  /**
   * The same values, each sealed to the template's `sealingKey` for
   * `appSecretContext`. A sealed value names its app, so the app exists
   * before the install: create it, seal the values for its ID and install
   * under its name.
   */
  sealedSecrets: z.record(appSecretName, sealedAppSecret).default({}),
});

export const templateInstall = z.strictObject({
  app,
  deployment,
  /**
   * The app's saved source: the template's project as the first commit of
   * the app's repository, which the deployment runs. Null where the
   * installation does not store source code.
   */
  source: sourceRevision.nullable(),
  /** Build notes, such as dependencies whose types could not be installed. */
  warnings: z.array(z.string()),
  /** Origins the template declares that the app is not allowed to reach yet. */
  requestedNetwork: networkPolicy.optional(),
});

export const serviceCatalogEntry = z.strictObject({
  appId: identifier,
  slug: appSlug,
  displayName: z.string(),
  entrypoints: z.array(bindingName),
});

/** An app API's complete documentation, as its reference page presents it. */
/** A skill of an app's active deployment with its files, by path inside the skill's folder. */
export const serviceSkill = appSkillSummary.extend({
  files: z.record(z.string(), z.string()),
});

export const serviceReference = serviceCatalogEntry.extend({
  deploymentId: identifier,
  documentation: serviceDocumentation.nullable(),
  skills: z.array(serviceSkill),
});

/**
 * An app API's methods, and the documentation of the methods a caller selects
 * with their types. Large APIs stay readable without loading the whole document.
 */
export const serviceDescription = serviceCatalogEntry.extend({
  deploymentId: identifier,
  documented: z.boolean(),
  methods: z.array(serviceMethodSummary),
  documentation: serviceMethodSelection.nullable(),
  // What agents read about using the methods together; absent when there are none.
  skills: z.array(serviceSkill).optional(),
});

export const servicePath = z.strictObject({ service: z.string().min(1).max(128) });

export const serviceDescriptionQuery = servicePath.extend({
  entrypoint: bindingName.default("default"),
  // Repeated as `methods[]=` and `types[]=`; type names can contain commas.
  methods: z.array(appRpcMethod).max(serviceDescriptionMaxMethods).default([]),
  types: z.array(serviceTypeName).max(serviceDescriptionMaxTypes).default([]),
});

export const serviceBindingTypesQuery = servicePath.extend({
  entrypoint: bindingName.default("default"),
  // The binding's name in the caller's environment, which names the generated interface.
  binding: bindingName,
});

/** TypeScript declarations for a caller's binding, generated from an app API's documentation. */
export const serviceBindingTypesResult = serviceCatalogEntry.extend({
  deploymentId: identifier,
  entrypoint: bindingName,
  binding: bindingName,
  declarations: z.string(),
});

export const capabilityGrant = z.strictObject({
  app: identifier,
  entrypoint: bindingName.default("default"),
});

export const capabilityGrants = z.record(bindingName, capabilityGrant);

export const publishedCapability = capabilityGrant.extend({
  organizationId: organizationIdentifier,
  hostname: z.string().regex(/^[a-z0-9.-]+$/),
});

export const capabilitySnapshot = z.strictObject({
  revision: z.number().int().nonnegative(),
  grants: capabilityGrants,
});

export const capabilityState = capabilitySnapshot.extend({
  appliedRevision: z.number().int().nonnegative().nullable(),
  state: z.enum(["saved", "pending", "active", "failed"]),
  error: z.string().nullable(),
});

export const appResource = z.strictObject({
  binding: bindingName,
  type: z.enum(["d1", "r2_bucket", "kv_namespace", "workflow", "assets"]),
  target: z.string(),
  databaseId: z.string().optional(),
});

export const appConnections = z.strictObject({
  deploymentId: identifier.nullable(),
  resources: z.array(appResource),
  connections: capabilityState,
  activeConnections: capabilityGrants.nullable(),
});

export const capabilityPath = appPath.extend({
  binding: bindingName.refine(
    (name) => !name.startsWith("WIDEFLEET_"),
    "Platform bindings are reserved",
  ),
});

export const runtimePackages = z.strictObject({
  /** The app's secret values, for a runtime that accepts no sealed changes. */
  appSecrets: appSecretPreparation.optional(),
  /** The app's secrets for a runtime that published its app secret key. */
  appSecretChange: appSecretChange.optional(),
  serviceDocumentation: z
    .strictObject({
      artifactId: identifier,
      documentation: serviceDocumentation,
    })
    .optional(),
  appSkills: z.strictObject({ artifactId: identifier, skills: appSkills }).optional(),
});

export const runtimeVersion = runtimeRelease.shape.version;

export const runtimeStatus = z.strictObject({
  desiredVersion: runtimeVersion.nullable(),
  jobId: z.uuid().nullable(),
  activeVersion: runtimeVersion.nullable(),
  state: z.enum(["pending", "queued", "running", "succeeded", "failed"]),
  message: z.string().nullable(),
  versions: z.array(runtimeVersion),
});

export const runtimeUpdate = z.strictObject({ version: runtimeVersion });

/** One page of rewriting runtime storage under the active key version. */
export const runtimeRekeyInput = z.strictObject({
  /** Where the previous page ended; omitted to start a pass. */
  cursor: z.string().min(1).max(2048).optional(),
});

const objectCount = z.number().int().nonnegative();

export const runtimeRekeyPage = z.strictObject({
  /** Objects already sealed under the active key version. */
  current: objectCount,
  /** Objects this page sealed again under the active key version. */
  rewritten: objectCount,
  /** Objects no key version of the runtime keyring opens. */
  unreadable: objectCount,
  /** Objects that changed again while this page rewrote them. */
  conflicts: objectCount,
  /** Where the next page starts, or `null` once the pass is complete. */
  cursor: z.string().min(1).max(2048).nullable(),
});

export const publishedApp = artifact.extend({
  origin: z.url().optional(),
  // Installed apps show this name.
  displayName: appDisplayName.optional(),
  secretRevision: z.number().int().nonnegative().optional(),
  organizationId: organizationIdentifier.optional(),
  network: networkSnapshot,
  capabilities: z.record(bindingName, publishedCapability).default({}),
  capabilityRevision: z.number().int().nonnegative().default(0),
  version: identifier,
  deploymentId: identifier,
  hostname: z.string().regex(/^[a-z0-9.-]+$/),
  nativeBindings: z.record(bindingName, bindingName),
  telemetry: z.strictObject({ url: z.url(), token: z.string() }).nullable().default(null),
});

export const deletedApp = z.strictObject({ deleted: z.literal(true), appId: identifier });

export const publishedHost = z.union([publishedApp, deletedApp]);

export const organizationHttpAvailability = z.strictObject({ blocked: z.boolean() });

export const organizationHttpAvailabilityKey = (organizationId: string) =>
  `organizations/${organizationIdentifier.parse(organizationId)}/http-availability`;

export const agent = z.strictObject({
  id: identifier,
  name: z.string(),
  enabled: z.boolean(),
  lastSeenAt: z.iso.datetime().nullable(),
});

export const createAgentInput = z.strictObject({ name: z.string().trim().min(1).max(120) });

export const migrationArtifact = z.strictObject({
  sha256: checksum,
  // JSON escaping can expand SQL to six bytes per source byte.
  size: z
    .number()
    .int()
    .positive()
    .max(64 * 1024 * 1024),
});

export const job = z.strictObject({
  id: identifier,
  organizationId: organizationIdentifier,
  kind: z.enum(["deploy", "runtime", "delete", "configure", "migrations", "workflows"]),
  workflow: workflowRequest.nullable().default(null),
  migration: migrationArtifact.nullable().default(null),
  access: appAccessSnapshot.nullable(),
  network: networkSnapshot.nullable(),
  capabilities: capabilitySnapshot.nullable().default(null),
  appId: identifier.nullable(),
  hostname: z.string().nullable(),
  origin: z.url().nullable().default(null),
  displayName: appDisplayName.nullable().default(null),
  deploymentId: identifier.nullable(),
  artifactId: identifier.nullable(),
  attempt: z.number().int().positive(),
  leaseToken: identifier,
  leaseUntil: z.iso.datetime(),
});

export const jobUpdate = z.strictObject({
  leaseToken: identifier,
  message: z.string().min(1).max(4096),
});

export const jobResult = jobUpdate.extend({
  outcome: z.enum(["succeeded", "failed"]),
  accessRevision: z.number().int().nonnegative().optional(),
  migrations: z.array(migrationEntry).max(1000).optional(),
  workflow: z.json().optional(),
});

export const rollbackInput = z.strictObject({ artifactId: identifier });

export const accessContext = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  email: z.string().nullable(),
  groups: z.array(z.string()),
});

export const logLevel = z.enum(["debug", "info", "warn", "error"]);

export const logSource = z.enum(["server", "browser", "runtime"]);

export const logTimestamp = z.iso
  .datetime({ offset: true })
  .refine(
    (value) => (/\.(\d+)/.exec(value)?.[1]?.length ?? 0) <= 9,
    "Use at most nanosecond precision",
  );

export const logTime = z.union([logTimestamp, z.string().regex(/^[1-9][0-9]{0,5}[smhd]$/)]);

export const logQuery = appPath.extend({
  since: logTime.default("1h"),
  until: logTimestamp.optional(),
  level: logLevel.optional(),
  source: logSource.optional(),
  deploymentId: identifier.optional(),
  requestId: z.string().min(1).max(128).optional(),
  traceId: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .optional(),
  query: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  // An ingestion watermark, independent of when the application emitted a log.
  receivedAfter: z
    .string()
    .regex(/^[0-9]{1,20}$/)
    .optional(),
  cursor: z.string().min(1).max(4096).optional(),
});

export const stackFrame = z.strictObject({
  generatedFile: z.string(),
  generatedLine: z.number().int(),
  generatedColumn: z.number().int(),
  file: z.string().nullable(),
  line: z.number().int().nullable(),
  column: z.number().int().nullable(),
  name: z.string().nullable(),
});

export const runtimeLog = z.strictObject({
  id: z.string(),
  timestamp: z.string(),
  receivedAt: z.string(),
  level: logLevel,
  source: logSource,
  kind: z.enum(["log", "request", "error", "span_error"]),
  message: z.string(),
  stack: z.string().nullable(),
  frames: z.array(stackFrame),
  buildId: z.string().nullable(),
  deploymentId: identifier.nullable(),
  requestId: z.string().nullable(),
  traceId: z.string().nullable(),
  spanId: z.string().nullable(),
  route: z.string().nullable(),
  status: z.number().int().nullable(),
  body: z.string(),
});

export const logPage = z.strictObject({
  entries: z.array(runtimeLog),
  nextCursor: z.string().nullable(),
  receivedThrough: z.string(),
  since: z.string(),
});

export const telemetryCredentials = z.strictObject({ token: z.string().min(1) }).nullable();

export * from "./settings.ts";

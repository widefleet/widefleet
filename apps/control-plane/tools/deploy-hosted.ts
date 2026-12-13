import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { Result } from "better-result";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { bootstrapConfiguration, runtimeRelease } from "@platform/contracts";
import { getPlatformProxy } from "wrangler";
import { z } from "zod";
import { parseKeyring } from "@platform/contracts/keyring";
import { managedOAuthConfiguration } from "@platform/app-runtime/oauth";
import { createProductAnalytics } from "../src/lib/server/analytics.ts";
import { cloudflareConfigurationSchema } from "../src/lib/server/cloudflare-config.ts";
import { socialSignInConfiguration } from "../src/lib/server/social-sign-in.ts";
import { createCloudflareProvisioner } from "../src/lib/server/cloudflare-provisioning.ts";
import {
  readCloudflareRuntimeStatus,
  validateCloudflareRuntime,
} from "../src/lib/server/cloudflare-runtime-package.ts";
import { createDatabase } from "../src/lib/server/database.ts";
import { initializeCloudflareRuntime } from "../src/lib/server/organization-runtime.ts";
import { initializeInstallation, readInstallation } from "../src/lib/server/installation-store.ts";
import { StorageUnavailable } from "../src/lib/server/errors.ts";
import { rekeyRuntime, runtimeRekeyPath } from "../src/lib/server/runtime-rekey.ts";
import {
  hostedConfigurations,
  hostedResourceIds,
  hostedResourceNames,
  readHostedInstallation,
} from "./hosted-configuration.ts";
import { checkHostedJurisdiction, provisionHostedResources } from "./hosted-resources.ts";
import {
  initializeCloudflareInstallation,
  type InitializationPlatform,
} from "./cloudflare-initialization.ts";
import { apps } from "../src/lib/server/schema.ts";
import { transferHosts } from "./transfer-hosts.ts";
import { deployHostedRuntime, waitForRuntime } from "./hosted-runtime.ts";

const execute = promisify(execFile);

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    "runtime-config": { type: "string" },
    "control-config": { type: "string" },
    "control-secrets": { type: "string" },
  },
});

if (positionals.length !== 1)
  throw new Error(
    "Usage: node tools/deploy-hosted.ts <installation.json> [--runtime-config <file.json>] [--control-config <file.json>] [--control-secrets <file.json>]",
  );

const installation = await readHostedInstallation(z.string().parse(positionals[0]));

const names = hostedResourceNames(installation);

const socialCredentials = socialSignInConfiguration.parse(process.env);

const managedOAuth = process.env["WIDEFLEET_OAUTH"]
  ? managedOAuthConfiguration.parse(JSON.parse(process.env["WIDEFLEET_OAUTH"]))
  : null;

if (managedOAuth) {
  const url = new URL(managedOAuth.origin);
  const suffix = `.${installation.appDomain}`;
  const label = url.hostname.slice(0, -suffix.length);

  if (!url.hostname.endsWith(suffix) || !/^[a-z0-9-]+$/.test(label) || url.port)
    throw new Error("Managed OAuth origin must be a single subdomain of the runtime app domain");
}

const secrets = z
  .object({
    CLOUDFLARE_ACCOUNT_ID: hostedResourceIds.shape.account,
    CLOUDFLARE_API_TOKEN: z.string().min(1),
    WIDEFLEET_PROVISIONING_TOKEN: z.string().min(1),
    DATABASE_URL: z
      .url()
      .refine((value) => ["postgres:", "postgresql:"].includes(new URL(value).protocol)),
    BETTER_AUTH_SECRET: z.string().min(32),
    // Validated with the rest of the configuration below, before any change.
    BETTER_AUTH_SECRETS: z.string().min(1),
    PLATFORM_ENCRYPTION_KEYS: z.string().min(1),
    WIDEFLEET_CONTROL_TOKEN: z.string().min(32),
    WIDEFLEET_SECRETS_KEYS: z.string().min(1),
    APP_COOKIE_SECRET: z.string().min(32),
    PLATFORM_BOOTSTRAP: z
      .string()
      .optional()
      .transform((value) => value || undefined),
  })
  .parse(process.env);

// Validated with the rest of the configuration, before any change.
const [runtimeKey] = parseKeyring(secrets.WIDEFLEET_SECRETS_KEYS, "WIDEFLEET_SECRETS_KEYS");

// A trusted installation may supply additional Wrangler configuration.
const runtimeOverrides = z
  .record(z.string(), z.json())
  .parse(
    values["runtime-config"]
      ? JSON.parse(await readFile(resolve(values["runtime-config"]), "utf8"))
      : {},
  );

const controlOverrides = z
  .record(z.string(), z.json())
  .parse(
    values["control-config"]
      ? JSON.parse(await readFile(resolve(values["control-config"]), "utf8"))
      : {},
  );

// Deploy extension bindings with the Worker version that consumes them.
// Shared credentials remain owned by the installation's standard secret schema.
const controlSecretOverrides = z
  .record(z.string().regex(/^[A-Z][A-Z0-9_]*$/), z.string().min(1))
  .parse(
    values["control-secrets"]
      ? JSON.parse(await readFile(resolve(values["control-secrets"]), "utf8"))
      : {},
  );

for (const name of Object.keys(controlSecretOverrides))
  if (name in secrets || name in socialSignInConfiguration.shape)
    throw new Error(`Additional control-plane secrets cannot replace ${name}`);

const bootstrap = secrets.PLATFORM_BOOTSTRAP
  ? bootstrapConfiguration.parse(JSON.parse(secrets.PLATFORM_BOOTSTRAP))
  : undefined;

const configuration = cloudflareConfigurationSchema.parse({
  ...secrets,
  ...socialCredentials,
  PLATFORM_URL: installation.platformUrl,
  APP_DOMAIN: installation.appDomain,
  LOGIN_CODE_DELIVERY: process.env["LOGIN_CODE_DELIVERY"],
  PLATFORM_USAGE_REPORTING: "false",
  PLATFORM_CRASH_REPORTING: "false",
});

const { default: bundled } = await import("@platform/app-runtime/release", {
  with: { type: "json" },
});

const release = runtimeRelease.parse(bundled);

validateCloudflareRuntime(release);

const builderBuild = new URL("../../../packages/app-builder/dist/", import.meta.url);

for (const file of ["builder.js", "esbuild.wasm", "service-docs.wasm", "app-icons.wasm"])
  if (!existsSync(new URL(file, builderBuild)))
    throw new Error(
      "Build the app builder first: cargo build --profile wasm -p platform-service-docs-wasm -p platform-app-icons-wasm --target wasm32-wasip1, then pnpm --filter @platform/app-builder build",
    );

if (!existsSync(new URL("../../../packages/app-ci/dist/cli/widefleet", import.meta.url)))
  throw new Error(
    "Prepare the app CI's Widefleet CLI first: pnpm --filter @platform/app-ci build --binary target/release/widefleet, with a CLI built for Debian bookworm on linux/amd64",
  );

const controlDirectory = fileURLToPath(new URL("../", import.meta.url));

const generatedDirectory = resolve(controlDirectory, ".wrangler/hosted");

await mkdir(generatedDirectory, { recursive: true, mode: 0o700 });

const directory = await mkdtemp(resolve(generatedDirectory, `${installation.name}-`));

const database = createDatabase(configuration);

const cloudflare = createCloudflareProvisioner({
  accountId: secrets.CLOUDFLARE_ACCOUNT_ID,
  token: secrets.CLOUDFLARE_API_TOKEN,
  runtimeName: names.runtime,
  jurisdiction: installation.jurisdiction,
});

const childEnvironment = {
  ...process.env,
  CLOUDFLARE_API_TOKEN: secrets.CLOUDFLARE_API_TOKEN,
  CI: "true",
  WRANGLER_SEND_METRICS: "false",
};

const password = decodeURIComponent(new URL(secrets.DATABASE_URL).password);

const sensitive = [
  ...Object.values(secrets),
  // Each version alone, since the list also contains BETTER_AUTH_SECRET.
  ...(configuration.BETTER_AUTH_SECRETS ?? []).map(({ value }) => value),
  ...Object.values(socialCredentials),
  ...Object.values(controlSecretOverrides),
  password,
].flatMap((value) => (value ? [value, JSON.stringify(value).slice(1, -1)] : []));

const redact = (output: string) => {
  for (const value of sensitive) output = output.replaceAll(value, "[REDACTED]");

  return output;
};

const run = async (
  command: string,
  args: string[],
  environment: NodeJS.ProcessEnv = childEnvironment,
) => {
  const result = await Result.tryPromise(() =>
    execute(command, args, {
      cwd: controlDirectory,
      env: environment,
      maxBuffer: 16 * 1024 * 1024,
    }),
  );

  if (result.isErr()) {
    const output = z
      .object({ stdout: z.string(), stderr: z.string() })
      .safeParse(result.error.cause);

    if (output.success) console.error(redact(`${output.data.stdout}\n${output.data.stderr}`));
    // execFile's error message includes argv, which may contain sensitive values.
    throw new Error(`${command} failed; see the sanitized command output above`);
  }

  console.info(redact(result.value.stdout));

  if (result.value.stderr) console.error(redact(result.value.stderr));
};

const write = async (name: string, contents: string) => {
  const path = resolve(directory, name);
  await writeFile(path, contents, { mode: 0o600 });

  return path;
};

// The runtime check and the installation settings share one connection to the
// deployed Workers, because each remote session takes a while to establish.
let proxy: Awaited<ReturnType<typeof getPlatformProxy<InitializationPlatform>>> | undefined;

try {
  console.info(`Preparing Hosted installation ${installation.name}`);
  await checkHostedJurisdiction(installation, cloudflare);
  await migrate(database.db, { migrationsFolder: resolve(controlDirectory, "migrations") });
  const initialized = await initializeCloudflareRuntime(database.db);

  if (initialized.isErr()) throw initialized.error;
  await initializeInstallation(database.db);

  if (!(await readInstallation(database.db)).ownerId && !bootstrap)
    throw new Error("PLATFORM_BOOTSTRAP must provide the first Hosted administrator");

  // Provisioning commands only need the account, not a Worker's template config.
  const accountConfig = await write(
    "account.json",
    JSON.stringify({ account_id: secrets.CLOUDFLARE_ACCOUNT_ID }),
  );

  const wrangler = (args: string[]) =>
    run("pnpm", ["exec", "wrangler", ...args, "--config", accountConfig]);

  const ids = hostedResourceIds.parse({
    account: secrets.CLOUDFLARE_ACCOUNT_ID,
    ...(await provisionHostedResources(installation, cloudflare, wrangler)),
  });

  const configs = await hostedConfigurations(
    installation,
    ids,
    configuration.LOGIN_CODE_DELIVERY,
    runtimeOverrides,
    controlOverrides,
  );

  const runtimeConfig = await write("runtime.json", JSON.stringify(configs.runtime));
  const controlConfig = await write("control-plane.json", JSON.stringify(configs.controlPlane));

  const initializeConfig = await write(
    "initialize.json",
    JSON.stringify({
      ...configs.initialize,
      vars: configs.controlPlane.vars,
    }),
  );

  const platform = async () =>
    (proxy ??= await getPlatformProxy<InitializationPlatform>({
      configPath: initializeConfig,
      persist: false,
    })).env;

  const runtimeSecrets = await write(
    "runtime-secrets.json",
    JSON.stringify({
      WIDEFLEET_CONTROL_TOKEN: secrets.WIDEFLEET_CONTROL_TOKEN,
      WIDEFLEET_SECRETS_KEYS: secrets.WIDEFLEET_SECRETS_KEYS,
      // Empty explicitly disables the provider configuration on a subsequent deployment.
      WIDEFLEET_OAUTH: managedOAuth ? JSON.stringify(managedOAuth) : "",
    }),
  );

  const controlSecrets = await write(
    "control-secrets.json",
    JSON.stringify({
      ...controlSecretOverrides,
      ...socialCredentials,
      BETTER_AUTH_SECRET: secrets.BETTER_AUTH_SECRET,
      BETTER_AUTH_SECRETS: secrets.BETTER_AUTH_SECRETS,
      PLATFORM_ENCRYPTION_KEYS: secrets.PLATFORM_ENCRYPTION_KEYS,
      APP_COOKIE_SECRET: secrets.APP_COOKIE_SECRET,
      CLOUDFLARE_API_TOKEN: secrets.WIDEFLEET_PROVISIONING_TOKEN,
    }),
  );

  await deployHostedRuntime(
    database.db,
    cloudflare,
    {
      put: (key, bytes, contentType) =>
        Result.tryPromise({
          try: async () => {
            const path = resolve(directory, "release.json");
            await writeFile(path, bytes, { mode: 0o600 });
            await wrangler([
              "r2",
              "object",
              "put",
              `${names.artifacts}/${key}`,
              "--file",
              path,
              "--content-type",
              contentType,
              ...(installation.jurisdiction ? ["--jurisdiction", installation.jurisdiction] : []),
              "--remote",
            ]);
          },
          catch: (cause) =>
            new StorageUnavailable({ message: "Could not save the Runtime release", cause }),
        }),
    },
    release,
    async (confirmedBindingTag) => {
      await run("pnpm", [
        "exec",
        "wrangler",
        "deploy",
        "--config",
        runtimeConfig,
        "--secrets-file",
        runtimeSecrets,
        ...(confirmedBindingTag ? ["--tag", confirmedBindingTag] : []),
      ]);

      // A new keyring can keep the release, so its active key marks the new version too.
      await waitForRuntime(async () => {
        const runtime = await readCloudflareRuntimeStatus(await platform());

        return runtime.runtimeVersion === release.version && runtime.keyVersion === runtimeKey.id;
      });
    },
  );

  // The new runtime accepts writes from the previous control plane and transfers
  // new publications itself. Only switch writers after every prior host is in R2.
  const management = (await platform()).APP_RUNTIME;

  if (!management) throw new Error("App runtime is not configured");

  const transferPublications = async () => {
    const hosts = await database.db
      .select({
        hostname: apps.hostname,
        id: apps.id,
        state: apps.state,
        removedAt: apps.removedAt,
        activeDeploymentId: apps.activeDeploymentId,
      })
      .from(apps);

    const counts = await transferHosts(management, hosts);
    console.info(
      `Verified ${counts.total} hostnames in R2: ${counts.serving} serving, ${counts.removed} removed`,
    );
  };

  await transferPublications();

  const bootstrapFile = bootstrap
    ? await write("bootstrap.json", JSON.stringify(bootstrap))
    : undefined;

  const initializationEnvironment = {
    ...childEnvironment,
    PLATFORM_URL: installation.platformUrl,
    APP_DOMAIN: installation.appDomain,
    LOGIN_CODE_DELIVERY: configs.controlPlane.vars.LOGIN_CODE_DELIVERY,
    PLATFORM_USAGE_REPORTING: "false",
    PLATFORM_CRASH_REPORTING: "false",
  };

  const initializationConfiguration =
    cloudflareConfigurationSchema.parse(initializationEnvironment);

  const observation = createProductAnalytics(initializationConfiguration);

  try {
    await initializeCloudflareInstallation({
      configuration: initializationConfiguration,
      database: database.db,
      observation,
      environment: initializationEnvironment,
      configPath: initializeConfig,
      secretsPath: controlSecrets,
      bootstrapFile,
      platform,
    });
  } catch (cause) {
    console.error(redact(cause instanceof Error ? (cause.stack ?? cause.message) : String(cause)));
    throw new Error("Hosted installation initialization failed; see the sanitized output above");
  } finally {
    await observation.close();
  }

  // The control plane binds the builder Workers and the CI, so they deploy first.
  // They are independent of each other; wait for all before reporting a failure,
  // because cleanup removes the configuration files a running deployment still reads.
  const builders = await Promise.allSettled(
    (
      [
        ["builder.json", configs.builder],
        ["documenter.json", configs.documenter],
        ["ci.json", configs.ci],
      ] as const
    ).map(async ([file, config]) =>
      run("pnpm", [
        "exec",
        "wrangler",
        "deploy",
        "--config",
        await write(file, JSON.stringify(config)),
      ]),
    ),
  );

  for (const builder of builders) if (builder.status === "rejected") throw builder.reason;

  await run("pnpm", [
    "exec",
    "wrangler",
    "deploy",
    "--config",
    controlConfig,
    "--secrets-file",
    controlSecrets,
  ]);
  // Include hosts created during the rollout. A later release may remove the
  // compatibility entrypoint only after both the transfer and writer switch succeeded.
  await transferPublications();
  await wrangler([
    "r2",
    "object",
    "put",
    `${names.artifacts}/migrations/hosts-r2.json`,
    "--file",
    await write("hosts-r2.json", JSON.stringify({ runtime: release.version })),
    ...(installation.jurisdiction ? ["--jurisdiction", installation.jurisdiction] : []),
    "--remote",
  ]);

  console.info(`Hosted installation deployed: ${installation.platformUrl}`);

  // Seals values under earlier key versions again under the active one. It runs
  // last, so runtime instances with the earlier keyring have stopped writing.
  const runtime = (await platform()).APP_RUNTIME;

  if (!runtime) throw new Error("App runtime is not configured");

  const storage = await rekeyRuntime((body) =>
    runtime.fetch(`https://runtime.internal${runtimeRekeyPath}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    }),
  );

  console.info(
    `Runtime storage: ${storage.current} current, ${storage.rewritten} rewritten, ${storage.unreadable} unreadable, ${storage.conflicts} conflicts`,
  );

  if (storage.unreadable > 0 || storage.conflicts > 0) {
    console.error(
      "Some runtime values are unreadable or changed during the rewrite. Keep earlier key versions and deploy again.",
    );
    process.exitCode = 1;
  }
} finally {
  try {
    await proxy?.dispose();
  } finally {
    await database.close();
    await rm(directory, { recursive: true, force: true });
  }
}

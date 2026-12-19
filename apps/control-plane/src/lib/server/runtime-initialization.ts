import { executor } from "./runtime-management-node.ts";
import { createProductAnalytics } from "./analytics.ts";
import { createRuntimeExtension } from "#runtime-extension";
import type { RuntimeExtension, RuntimeExtensionContext } from "./runtime-extension.ts";
import { createAppSignIn } from "./app-sign-in-node.ts";
import { bootstrapConfiguration } from "@platform/contracts";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { resolve } from "node:path";
import { initializeBootstrap } from "./bootstrap.ts";
import { createAuthentication, registerCli } from "./auth.ts";
import { readConfiguration, type Configuration } from "./config.ts";
import { createNodeDatabase } from "./database-node.ts";
import { requireUnusedHostname } from "./hostnames.ts";
import { platformHostname } from "../../../tools/edge-configuration.ts";
import { initializeEdge } from "./edge.ts";
import { installationKeys, runtimeCredential, readOptionalFile } from "./installation-files.ts";
import { initializeInstallation, readInstallation } from "./installation-store.ts";
import { initializeOrganization } from "./organization.ts";
import { createSettingsService } from "./settings.ts";
import { lockOrganizationRuntime } from "./organization-runtime.ts";
import { installationOrganizationId } from "../organization.ts";
import { registerRuntime } from "./agents.ts";

const readBootstrap = async (configuration: Configuration) => {
  if (!configuration.PLATFORM_BOOTSTRAP_FILE) return null;
  const source = await readOptionalFile(configuration.PLATFORM_BOOTSTRAP_FILE);

  if (source === null) throw new Error("The configured bootstrap file could not be read");

  return bootstrapConfiguration.parse(JSON.parse(source));
};

export const prepareInstallation = async (
  input = readConfiguration(),
  migrationsFolder = resolve("migrations"),
) => {
  const hostname = platformHostname(input);
  const keys = await installationKeys(input);
  const configuration = { ...input, BETTER_AUTH_SECRET: keys.authentication };
  const database = await createNodeDatabase(configuration);

  try {
    await migrate(database.db, { migrationsFolder });

    if (hostname.endsWith(`.${configuration.APP_DOMAIN}`))
      await requireUnusedHostname(database.db, hostname);

    await initializeEdge(configuration);
    await initializeOrganization(database.db);

    const token = await runtimeCredential(configuration);
    await database.db.transaction(async (transaction) => {
      await initializeInstallation(transaction);
      const runtime = await lockOrganizationRuntime(transaction, installationOrganizationId);

      if (runtime.executor === "agent")
        await registerRuntime(transaction, runtime.organizationId, token);
    });

    return { keys, configuration, database };
  } catch (cause) {
    await database.close();
    throw cause;
  }
};

export const initializeRuntime = async (
  input = readConfiguration(),
  migrationsFolder = resolve("migrations"),
  createExtension?: Parameters<typeof initializePreparedRuntime>[1],
) => initializePreparedRuntime(await prepareInstallation(input, migrationsFolder), createExtension);

export const initializePreparedRuntime = async (
  { keys, configuration, database }: Awaited<ReturnType<typeof prepareInstallation>>,
  createExtension: (
    context: RuntimeExtensionContext,
  ) => RuntimeExtension | Promise<RuntimeExtension> = createRuntimeExtension,
) => {
  const observation = createProductAnalytics(configuration);
  database.db.$client.on("error", (error) => observation.exception(error));

  try {
    const extension = await createExtension({
      database: database.db,
      configuration,
      observation,
      binding: (name, schema) => schema.parse(process.env[name]),
    });

    const settings = createSettingsService(
      configuration,
      database.db,
      keys.encryption,
      (organizationId) => createAppSignIn(configuration, keys.cookie, organizationId),
      Boolean(extension.sendEmail),
      observation,
    );

    const state = await readInstallation(database.db);

    if (!state.ownerId || state.bootstrapPending) {
      const bootstrap = await readBootstrap(configuration);

      if (state.bootstrapPending && !bootstrap)
        throw new Error("Restore PLATFORM_BOOTSTRAP_FILE to finish the interrupted initialization");

      if (bootstrap) {
        await initializeBootstrap(
          settings,
          createAuthentication(configuration, database.db, { encryption: keys.encryption }),
          database.db,
          bootstrap,
        );
      }
    } else {
      // A returning executor needs the current settings. Do not hold a settings
      // transaction or block control-plane startup while it is offline.
      const republish = async () => {
        await settings.republish().catch((cause: unknown) => {
          console.error("App sign-in configuration could not be republished", cause);
        });
      };

      if (executor) void executor.ready.then(republish);
      else await republish();
    }

    await registerCli(database.db, configuration, keys.encryption);

    return {
      configuration,
      database,
      settings,
      encryption: keys.encryption,
      extension,
      observation,
    };
  } catch (cause) {
    await observation.close();
    await database.close();
    throw cause;
  }
};

import { executor } from "./runtime-management-node.ts";
import { createProductAnalytics } from "./analytics.ts";
import { createRuntimeExtension } from "#runtime-extension";
import type { RuntimeExtension, RuntimeExtensionContext } from "./runtime-extension.ts";
import { organizationIdentifier } from "@platform/contracts";
import { createAppSignIn } from "./app-sign-in-node.ts";
import { bootstrapConfiguration } from "@platform/contracts";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { join, resolve } from "node:path";
import { initializeBootstrap } from "./bootstrap.ts";
import { createAuthentication, registerCli } from "./auth.ts";
import { readConfiguration, type Configuration } from "./config.ts";
import { createNodeDatabase } from "./database-node.ts";
import { requireUnusedHostname } from "./hostnames.ts";
import { platformHostname } from "../../../tools/edge-configuration.ts";
import { initializeEdge } from "./edge.ts";
import {
  installationKeys,
  persistentKey,
  readOptionalFile,
  writePrivateFile,
} from "./installation-files.ts";
import { initializeInstallation, readInstallation } from "./installation-store.ts";
import { initializeOrganization } from "./organization.ts";
import { createSettingsService } from "./settings.ts";
import { installationRuntime } from "./organization-runtime.ts";
import { registerAgent } from "./agents.ts";
import { z } from "zod";

const readBootstrap = async (configuration: Configuration) => {
  if (!configuration.PLATFORM_BOOTSTRAP_FILE) return null;
  const source = await readOptionalFile(configuration.PLATFORM_BOOTSTRAP_FILE);

  if (source === null) throw new Error("The configured bootstrap file could not be read");

  return bootstrapConfiguration.parse(JSON.parse(source));
};

export const prepareInstallation = async (
  input = readConfiguration(),
  migrationsFolder = resolve("migrations"),
  initialAgent?: { token: string | undefined },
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

    const execution = await database.db.transaction(async (transaction) => {
      const created = await initializeInstallation(transaction);
      const runtime = await installationRuntime(transaction);

      if (created && runtime.executor === "agent" && initialAgent) {
        const { token } = initialAgent;

        if (!token) throw new Error("Missing PLATFORM_AGENT_TOKEN for initial registration");

        if (!/^agent_[A-Za-z0-9_-]{43,}$/.test(token))
          throw new Error(
            "PLATFORM_AGENT_TOKEN must start with agent_ followed by at least 43 URL-safe characters",
          );

        await registerAgent(transaction, runtime.organizationId, "App runtime", token);
      }

      return runtime;
    });

    const path = join(configuration.PLATFORM_RUNTIME_DIRECTORY, "installation.json");
    const existing = await readOptionalFile(path);

    const controlToken = await persistentKey(
      configuration.PLATFORM_RUNTIME_DIRECTORY,
      "control-token",
    );

    if (existing !== null) {
      const installed = z
        .object({ organizationId: organizationIdentifier, controlToken: z.string() })
        .parse(JSON.parse(existing));

      if (
        installed.organizationId !== execution.organizationId ||
        installed.controlToken !== controlToken
      )
        throw new Error("Runtime configuration belongs to a different installation");
    } else {
      await writePrivateFile(
        path,
        JSON.stringify({ organizationId: execution.organizationId, controlToken }),
      );
    }

    return { keys, configuration, database };
  } catch (cause) {
    await database.close();
    throw cause;
  }
};

export const initializeRuntime = async (
  input = readConfiguration(),
  migrationsFolder = resolve("migrations"),
  createExtension: (
    context: RuntimeExtensionContext,
  ) => RuntimeExtension | Promise<RuntimeExtension> = createRuntimeExtension,
) => {
  const { keys, configuration, database } = await prepareInstallation(input, migrationsFolder);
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

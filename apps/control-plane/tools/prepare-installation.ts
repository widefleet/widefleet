import { fileURLToPath } from "node:url";
import { readConfiguration } from "../src/lib/server/config.ts";
import { prepareInstallation } from "../src/lib/server/runtime-initialization.ts";

const token = process.env["PLATFORM_AGENT_TOKEN"];

const installation = await prepareInstallation(
  readConfiguration(),
  fileURLToPath(new URL("../migrations", import.meta.url)),
  token || process.argv.includes("--require-agent") ? { token } : undefined,
);

await installation.database.close();

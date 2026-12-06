import { getRequestEvent, query } from "$app/server";
import { error } from "@sveltejs/kit";
import { getRuntime } from "#server/runtime";
import { platformServiceOrigin } from "#server/app-sign-in";
import { hasConnectedAssistant } from "#server/assistant-connection";

// The CLI signs in to this platform when no other one is configured.
// Keep in sync with `CLOUD` in crates/platform-cli/src/auth/login.rs.
const cliDefaultPlatform = "https://app.widefleet.com";

// The MCP server the Widefleet plugin connects. Keep in sync with plugins/widefleet/.mcp.json.
const pluginMcpUrl = "https://mcp.widefleet.app/mcp";

// What an AI assistant needs to connect to this installation.
export const getAssistantSetup = query(async () => {
  const { user } = getRequestEvent().locals;

  if (!user) error(401, "Sign in to continue");
  const { configuration, database } = await getRuntime();
  const mcpUrl = `${platformServiceOrigin(configuration, "mcp")}/mcp`;

  return {
    mcpUrl,
    platformUrl: configuration.PLATFORM_URL,
    cliLogin:
      configuration.PLATFORM_URL === cliDefaultPlatform
        ? "widefleet login"
        : `widefleet login --url ${configuration.PLATFORM_URL}`,
    // The plugin also brings the widefleet skill, but only reaches the installation it names.
    plugin: mcpUrl === pluginMcpUrl,
    // Hosted assistants such as claude.ai connect from their own servers, which cannot reach it.
    local: /(?:^|\.)localhost$/.test(configuration.APP_DOMAIN),
    connected: await hasConnectedAssistant(database.db, user.id),
  };
});

import { authConfiguration } from "@platform/auth-proxy";
import { authConfigurationKey, configurationRevision } from "@platform/auth-proxy/publication";
import { mcpLoginConfiguration } from "@platform/auth-proxy/mcp-login";
import { mcpCliLogin } from "@platform/auth-proxy/mcp-cli-login";
import { mcpManagement } from "@platform/auth-proxy/mcp-management";
import { appDirectory } from "@platform/auth-proxy/app-directory";
import { z } from "zod";
import { activationStatus, assistantConnection } from "@platform/contracts";
import type { AppSignIn } from "./app-sign-in.ts";
import { appCallbackUrl, platformServiceOrigin } from "./app-sign-in.ts";
import type { Configuration } from "./config.ts";
import { installationOrganizationId } from "../organization.ts";

export const createInstalledAppSignIn = (
  configuration: Configuration,
  cookieSecret: string | undefined,
  request: (
    path: string,
    method: "GET" | "PUT" | "POST" | "DELETE",
    body?: string,
  ) => Promise<{ text(): Promise<string> }>,
  propagation: "immediate" | "eventual",
  organizationId = installationOrganizationId,
): AppSignIn => {
  const prepare = (
    identity: Parameters<AppSignIn["publish"]>[0],
    clientSecret: string,
    organization?: Parameters<AppSignIn["publish"]>[2],
    emailDomains: string[] = [],
    directory?: Parameters<AppSignIn["publish"]>[4],
  ) =>
    authConfiguration.parse({
      organizationId,
      organizationName: organization?.name,
      organizationSlug: organization?.slug,
      provider: identity.provider,
      scopes: identity.scopes,
      clientId: identity.management.clientId,
      clientSecret,
      cookieSecret,
      domain: configuration.APP_DOMAIN,
      redirectUrl: appCallbackUrl(configuration, organizationId),
      emailDomains: emailDomains.length ? emailDomains : undefined,
      allowBrowserWorkers: identity.allowBrowserWorkers || undefined,
      embeddingOrigins: identity.embeddingOrigins.length ? identity.embeddingOrigins : undefined,
      embeddedHomeOrigin:
        identity.embeddingOrigins.length && configuration.PLATFORM_URL.startsWith("https://")
          ? new URL(configuration.PLATFORM_URL).origin
          : undefined,
      directory,
    });

  return {
    callbackUrl: appCallbackUrl(configuration, organizationId),
    revoke: async () => {
      await request(`/${authConfigurationKey(organizationId)}`, "DELETE");
    },
    revision: (identity, clientSecret, organization, emailDomains, directory) =>
      configurationRevision(prepare(identity, clientSecret, organization, emailDomains, directory)),
    publish: async (identity, clientSecret, organization, emailDomains, directory) => {
      const input = prepare(identity, clientSecret, organization, emailDomains, directory);
      const expectedRevision = await configurationRevision(input);

      const login = mcpLoginConfiguration.parse({
        origin: platformServiceOrigin(configuration, "mcp"),
        platformUrl: configuration.PLATFORM_URL,
      });

      await request("/mcp/login", "PUT", JSON.stringify(login));
      await request(`/${authConfigurationKey(organizationId)}`, "PUT", JSON.stringify(input));

      return expectedRevision;
    },
    status: async (expectedRevision) => {
      try {
        const current = activationStatus.parse(
          JSON.parse(
            await (await request(`/${authConfigurationKey(organizationId)}`, "GET")).text(),
          ),
        );

        if (
          propagation === "immediate" &&
          expectedRevision &&
          current.revision !== expectedRevision
        )
          return {
            revision: expectedRevision,
            state: "failed",
            message: "The saved sign-in configuration is not installed. Save the settings again.",
          };

        return current;
      } catch {
        return {
          revision: expectedRevision,
          state: "failed",
          message: "The auth proxy is unavailable. Check the service and save the settings again.",
        };
      }
    },
    plan: () =>
      Promise.resolve({
        restartRequired: false,
        message:
          "The auth proxy applies this configuration without restarting. " +
          (propagation === "eventual" ? "KV propagation can take 60 seconds or longer. " : "") +
          "Changing the identity provider or app client requires signing in again.",
      }),
    verifyCliLogin: async (code) =>
      z
        .object({ login: mcpCliLogin.nullable() })
        .parse(
          JSON.parse(
            await (await request("/mcp/cli-login", "POST", JSON.stringify({ code }))).text(),
          ),
        ).login,
    verifyManagement: async (statement) =>
      z
        .object({ management: mcpManagement.nullable() })
        .parse(
          JSON.parse(
            await (await request("/mcp/management", "POST", JSON.stringify({ statement }))).text(),
          ),
        ).management,
    verifyDirectory: async (statement) =>
      z
        .object({ directory: appDirectory.nullable() })
        .parse(
          JSON.parse(
            await (await request("/apps/directory", "POST", JSON.stringify({ statement }))).text(),
          ),
        ).directory,
    mcpConnections: async (person) =>
      z
        .object({ connections: z.array(assistantConnection) })
        .parse(
          JSON.parse(
            await (
              await request(
                "/mcp/connections",
                "POST",
                JSON.stringify({ organizationId, ...person }),
              )
            ).text(),
          ),
        ).connections,
    disconnectMcp: async (person, id) =>
      z
        .object({ disconnected: z.boolean() })
        .parse(
          JSON.parse(
            await (
              await request(
                "/mcp/connections/disconnect",
                "POST",
                JSON.stringify({ organizationId, ...person, id }),
              )
            ).text(),
          ),
        ).disconnected,
  };
};

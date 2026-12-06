import type { Configuration } from "./config.ts";
import type { activationStatus, assistantConnection, settingsPlan } from "@platform/contracts";
import type { companyIdentity } from "./company-identity.ts";
import type { mcpCliLogin } from "@platform/auth-proxy/mcp-cli-login";
import type { mcpManagement } from "@platform/auth-proxy/mcp-management";
import type { appDirectory } from "@platform/auth-proxy/app-directory";
import type { directorySource } from "@platform/auth-proxy";
import type { z } from "zod";
import { installationOrganizationId } from "../organization.ts";

/** A person as MCP sign-in identifies them: the issuer and its subject. */
export type McpPerson = { issuer: string; subject: string };

export interface AppSignIn {
  callbackUrl: string;
  revoke(): Promise<void>;
  publish(
    identity: z.infer<typeof companyIdentity>,
    clientSecret: string,
    organization?: { name: string; slug: string },
    emailDomains?: string[],
    directory?: z.infer<typeof directorySource>,
  ): Promise<string>;
  revision(
    identity: z.infer<typeof companyIdentity>,
    clientSecret: string,
    organization?: { name: string; slug: string },
    emailDomains?: string[],
    directory?: z.infer<typeof directorySource>,
  ): Promise<string>;
  status(expectedRevision: string): Promise<z.infer<typeof activationStatus>>;
  plan(identity: z.infer<typeof companyIdentity> | null): Promise<z.infer<typeof settingsPlan>>;
  verifyCliLogin(code: string): Promise<z.infer<typeof mcpCliLogin> | null>;
  verifyManagement(statement: string): Promise<z.infer<typeof mcpManagement> | null>;
  verifyDirectory(statement: string): Promise<z.infer<typeof appDirectory> | null>;
  mcpConnections(person: McpPerson): Promise<z.infer<typeof assistantConnection>[]>;
  /** False when the person has no such connection. */
  disconnectMcp(person: McpPerson, id: string): Promise<boolean>;
}

// The data plane serves sign-in and MCP on reserved hostnames of the app domain.
export const platformServiceOrigin = (configuration: Configuration, service: "auth" | "mcp") =>
  `https://${service}.${configuration.APP_DOMAIN}${configuration.APP_HTTPS_PORT === 443 ? "" : `:${configuration.APP_HTTPS_PORT}`}`;

export const appCallbackUrl = (
  configuration: Configuration,
  organizationId = installationOrganizationId,
) => `${platformServiceOrigin(configuration, "auth")}/oauth2/${organizationId}/callback`;

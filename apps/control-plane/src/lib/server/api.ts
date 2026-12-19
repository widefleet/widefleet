import { APIError } from "better-auth/api";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { OpenAPIGenerator } from "@orpc/openapi";
import { ORPCError, ValidationError, call, onError, os } from "@orpc/server";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import * as contract from "@platform/contracts";
import { recipientKey } from "@platform/contracts/keyring";
import type { Result } from "better-result";
import { z } from "zod";
import type { Runtime } from "./runtime.ts";
import type { Principal } from "./identity.ts";
import { parseWorkerUpload, readBody } from "./upload-body.ts";
import { binaryPaths, binarySchemas } from "./openapi-binary.ts";
import { DirectoryUnavailable } from "./directory.ts";
import { InvalidOperation, TelemetryNotConfigured, TelemetryUnavailable } from "./errors.ts";
import { readInstallation } from "./installation-store.ts";
import { templateCatalog, readTemplate, readTemplateIcon } from "./app-templates.ts";
import { iconCache, iconResponse, missingIconResponse, readAppIcon } from "./app-icons.ts";
import { findAppScreenshot } from "./app-screenshots.ts";

import { changeMemberRole, listMembers, removeMember } from "./members.ts";
import {
  disconnectAssistant,
  readAssistantConnections,
  readCompanyAccount,
} from "./settings-account.ts";
import { mcpManagementAnswer } from "@platform/auth-proxy/mcp-management";
import { mcpStatementOrganization } from "@platform/auth-proxy/mcp-cli-login";
import { mcpDocumentation, mcpProcedures, type McpMeta } from "./mcp-service.ts";

// The inputs that decide which MCP calls the person confirms first.
const accessRule = z.object({
  groups: z.array(z.string()),
  people: z.array(z.unknown()).optional(),
});

const workflowAction = z.object({ request: z.object({ action: z.string() }) });

const networkAction = z.object({ action: z.string() });

// Where and why input is invalid, in the words MCP clients show the person.
const explainIssues = (
  issues: readonly {
    message: string;
    path?: readonly (PropertyKey | { key: PropertyKey })[] | undefined;
  }[],
) =>
  issues
    .map(
      (issue) =>
        `${
          issue.path
            ?.map((segment) => String(segment instanceof Object ? segment.key : segment))
            .join(".") || "input"
        }: ${issue.message}`,
    )
    .join("; ");

const apiOperation = async <T>(operation: () => Promise<T>) => {
  try {
    return await operation();
  } catch (cause) {
    if (cause instanceof InvalidOperation)
      throw new ORPCError(cause.code, { message: cause.message });

    if (cause instanceof APIError)
      throw new ORPCError("AUTH_OPERATION_FAILED", {
        status: cause.statusCode,
        message: cause.message,
        cause,
      });
    throw cause;
  }
};

const unwrap = <T, E extends { message: string }>(result: Result<T, E>) => {
  if (result.isOk()) return result.value;
  const error = result.error;

  if (error instanceof APIError)
    throw new ORPCError("AUTH_OPERATION_FAILED", {
      status: error.statusCode,
      message: error.message,
      cause: error,
    });

  if (error instanceof DirectoryUnavailable)
    throw new ORPCError("SERVICE_UNAVAILABLE", { message: error.message, cause: error });

  if (error instanceof TelemetryNotConfigured)
    throw new ORPCError("TELEMETRY_NOT_CONFIGURED", { status: 503, message: error.message });

  if ("code" in error) {
    if (error.code === "ORGANIZATION_REQUIRED" || error.code === "SSO_REQUIRED")
      throw new ORPCError(error.code, { status: 403, message: error.message });

    const code = z
      .enum(["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND", "CONFLICT", "BAD_REQUEST"])
      .safeParse(error.code);

    if (code.success) throw new ORPCError(code.data, { message: error.message });
  }

  console.error("API operation failed", error);

  if (error instanceof TelemetryUnavailable)
    throw new ORPCError("TELEMETRY_UNAVAILABLE", {
      status: 503,
      message: error.message,
      cause: error,
    });

  throw new ORPCError("SERVICE_UNAVAILABLE", {
    message: "A required service is unavailable",
    cause: error,
  });
};

const idempotencyKey = (request: Request) => {
  const parsed = z.uuid().safeParse(request.headers.get("idempotency-key"));

  if (!parsed.success)
    throw new ORPCError("BAD_REQUEST", { message: "A UUID Idempotency-Key header is required" });

  return parsed.data;
};

export const createApi = (runtime: Runtime) => {
  const principals = new WeakMap<Request, Principal>();

  const reportException = (error: Error, request: Request) => {
    const principal = principals.get(request);
    runtime.reporting.exception(error, principal ? `user:${principal.id}` : undefined, {
      $groups: principal ? { organization: principal.application.organizationId } : undefined,
    });
  };

  const base = os
    .$context<{ request: Request }>()
    .$meta<McpMeta>({})
    .use(async ({ context, next }) => {
      try {
        return await next();
      } catch (cause) {
        if (
          cause instanceof Error &&
          (!(cause instanceof ORPCError) ||
            (cause.status >= 500 && cause.code !== "TELEMETRY_NOT_CONFIGURED"))
        )
          reportException(cause.cause instanceof Error ? cause.cause : cause, context.request);
        throw cause;
      }
    });

  // A build acts only on its app. Input fields can name an app as the path does,
  // so the check reads the app of the decoded input.
  const confine = (principal: { buildAppId?: string }, appId: string | undefined) => {
    if (principal.buildAppId !== undefined && appId !== principal.buildAppId)
      throw new ORPCError("FORBIDDEN", { message: "Builds act only on their app" });
  };

  const inputApp = z.object({ appId: z.string() });

  const authenticateWrite = async (request: Request, appId?: string, builds = false) => {
    const principal = unwrap(
      await runtime.identity.authenticate(request, "platform:write", builds),
    );

    confine(principal, appId);
    principals.set(request, principal);
    runtime.reporting.active(principal.id);

    return principal;
  };

  const authenticated = (scope: "platform:read" | "platform:write", builds: boolean) =>
    base.use(async ({ context, next }, input) => {
      const appId = inputApp.safeParse(input).data?.appId;
      const principal = unwrap(await runtime.identity.authenticate(context.request, scope, builds));

      confine(principal, appId);
      principals.set(context.request, principal);
      runtime.reporting.active(principal.id);

      return next({ context: { principal } });
    });

  const read = authenticated("platform:read", false);

  const write = authenticated("platform:write", false);

  // The requests of `widefleet deploy`, which server builds also make for their app.
  const deployRead = authenticated("platform:read", true);

  const deployWrite = authenticated("platform:write", true);

  // Installation-wide endpoints only need a signed-in person, so browsers can call them
  // without naming an organization.
  const signedInRead = base.use(async ({ context, next }) => {
    unwrap(await runtime.identity.authenticateUser(context.request, "platform:read"));

    return next();
  });

  const signedInWrite = base.use(async ({ context, next }) => {
    const verified = unwrap(
      await runtime.identity.authenticateUser(context.request, "platform:write"),
    );

    runtime.reporting.active(verified.userId);

    return next();
  });

  const agent = base.use(async ({ context, next }) => {
    const authorization = context.request.headers.get("authorization") ?? "";

    if (!authorization.startsWith("Bearer agent_"))
      throw new ORPCError("UNAUTHORIZED", { message: "Agent credentials are required" });

    return next({
      context: { agent: unwrap(await runtime.jobs.authenticate(authorization.slice(7))) },
    });
  });

  const manageNetwork = base.use(async ({ context, next }) => {
    const principal = unwrap(
      await runtime.identity.authenticate(context.request, "network:manage"),
    );

    principals.set(context.request, principal);

    runtime.reporting.active(principal.id);

    return next({ context: { principal } });
  });

  const leaseInput = z.object({ jobId: contract.identifier, leaseToken: contract.identifier });
  const appAndDeployment = contract.appPath.extend({ deploymentId: contract.identifier });

  const router = {
    account: read
      .route({ method: "GET", path: "/account" })
      .meta({
        mcp: {
          name: "account",
          summary: "Show your company account link and the browser page for managing it.",
        },
      })
      .output(contract.companyAccount)
      .handler(async ({ context }) =>
        readCompanyAccount(
          runtime,
          context.principal,
          (await runtime.auth.api.getSession({ headers: context.request.headers }))?.session ??
            null,
        ),
      ),
    organizations: base
      .route({ method: "GET", path: "/organizations" })
      .output(z.array(contract.organizationChoice))
      .handler(async ({ context }) =>
        unwrap(await runtime.identity.organizations(context.request)),
      ),
    createOrganization: base
      .route({ method: "POST", path: "/organizations" })
      .input(contract.organizationCreation)
      .output(contract.onboardingOrganization)
      .handler(async ({ context, input }) =>
        apiOperation(async () =>
          runtime.onboarding.create(
            unwrap(await runtime.identity.authenticateUser(context.request, "platform:write")),
            input,
          ),
        ),
      ),
    joinableOrganizations: base
      .route({ method: "GET", path: "/organizations/joinable" })
      .output(z.array(contract.joinableOrganization))
      .handler(async ({ context }) =>
        apiOperation(async () =>
          runtime.domainAccess.joinable(
            unwrap(await runtime.identity.authenticateUser(context.request, "platform:read")),
          ),
        ),
      ),
    joinOrganization: base
      .route({ method: "POST", path: "/organizations/{organizationId}/join" })
      .input(contract.organizationSelection)
      .output(contract.organizationSelection)
      .handler(async ({ context, input }) =>
        apiOperation(async () => {
          const joined = await runtime.domainAccess.join(
            unwrap(await runtime.identity.authenticateUser(context.request, "platform:write")),
            input.organizationId,
          );

          return { organizationId: joined.organizationId };
        }),
      ),
    members: read
      .route({ method: "GET", path: "/members" })
      .meta({
        mcp: { name: "members", summary: "List the organization's members and their roles." },
      })
      .input(
        contract.memberQuery.extend({
          page: z.coerce.number().pipe(contract.memberQuery.shape.page.removeDefault()).default(1),
        }),
      )
      .output(contract.memberPage)
      .handler(({ context, input }) =>
        apiOperation(async () =>
          unwrap(
            await listMembers(runtime.database.db, context.principal, input.search, input.page),
          ),
        ),
      ),
    changeMember: write
      .route({ method: "PATCH", path: "/members/{memberId}" })
      .meta({
        mcp: {
          name: "setRole",
          summary: "Change a member's role.",
          confirm: () => "Change this member's organization role.",
        },
      })
      .input(contract.memberRoleInput)
      .output(z.object({ changed: z.boolean() }))
      .handler(async ({ context, input }) =>
        unwrap(
          await changeMemberRole(context.principal, input, {
            auth: runtime.auth,
            headers: context.request.headers,
          }),
        ),
      ),
    removeMember: write
      .route({ method: "DELETE", path: "/members/{memberId}" })
      .meta({
        mcp: {
          name: "removeMember",
          summary: "Remove a member from the organization.",
          confirm: () => "Remove this member from the organization.",
        },
      })
      .input(contract.memberPath)
      .output(z.object({ changed: z.boolean() }))
      .handler(async ({ context, input }) =>
        unwrap(
          await removeMember(context.principal, input.memberId, {
            auth: runtime.auth,
            headers: context.request.headers,
          }),
        ),
      ),
    invitations: read
      .route({ method: "GET", path: "/invitations" })
      .meta({
        mcp: {
          name: "invitations",
          summary: "List the organization's invitations with their status.",
        },
      })
      .output(z.array(contract.invitationEntry))
      .handler(({ context }) => apiOperation(() => runtime.invitations.list(context.principal))),
    invite: write
      .route({ method: "POST", path: "/invitations" })
      .meta({
        mcp: {
          name: "invite",
          summary: "Invite a person to the organization by email.",
          confirm: () => "Invite this person to the organization with this role.",
        },
      })
      .input(contract.invitationInput)
      .output(contract.invitationEntry)
      .handler(({ context, input }) =>
        apiOperation(() =>
          runtime.invitations.invite(context.principal, input, {
            auth: runtime.auth,
            headers: context.request.headers,
          }),
        ),
      ),
    cancelInvitation: write
      .route({ method: "DELETE", path: "/invitations/{invitationId}" })
      .meta({
        mcp: {
          name: "cancelInvitation",
          summary: "Cancel a pending invitation.",
          confirm: () => "Cancel this invitation.",
        },
      })
      .input(contract.invitationPath)
      .output(z.object({ canceled: z.boolean() }))
      .handler(({ context, input }) =>
        apiOperation(() =>
          runtime.invitations.cancel(context.principal, input.invitationId, {
            auth: runtime.auth,
            headers: context.request.headers,
          }),
        ),
      ),
    invitation: base
      .route({ method: "GET", path: "/invitations/{invitationId}" })
      .input(contract.invitationPath)
      .output(contract.invitationDetails)
      .handler(({ context, input }) =>
        apiOperation(async () => {
          const person = unwrap(
            await runtime.identity.authenticateUser(context.request, "platform:read"),
          );

          return runtime.invitations.read(person, input.invitationId);
        }),
      ),
    acceptInvitation: base
      .route({ method: "POST", path: "/invitations/{invitationId}/accept" })
      .input(contract.invitationAcceptance)
      .output(contract.organizationSelection)
      .handler(({ context, input }) =>
        apiOperation(() =>
          runtime.invitations.accept(input.invitationId, {
            auth: runtime.auth,
            headers: context.request.headers,
          }),
        ),
      ),
    reporting: read
      .route({ method: "GET", path: "/reporting" })
      .meta({
        mcp: {
          name: "reporting",
          summary: "Read the installation's usage and crash reporting to Widefleet.",
        },
      })
      .output(contract.reportingStatus)
      .handler(({ context }) => apiOperation(() => runtime.reporting.read(context.principal))),
    reportingStatus: signedInRead
      .route({ method: "GET", path: "/reporting/status" })
      .output(contract.reportingPreferences)
      .handler(async () => (await runtime.reporting.status()).effective),
    reportingPreview: read
      .route({ method: "GET", path: "/reporting/preview" })
      .meta({
        mcp: {
          name: "reportingPreview",
          summary: "Show an example of what the installation reports to Widefleet.",
        },
      })
      .output(z.json())
      .handler(({ context }) => apiOperation(() => runtime.reporting.preview(context.principal))),
    updateReporting: write
      .route({ method: "PUT", path: "/reporting" })
      .meta({
        mcp: {
          name: "setReporting",
          summary: "Turn the installation's usage and crash reporting to Widefleet on or off.",
          confirm: () => "Change what this installation reports to Widefleet.",
        },
      })
      .input(contract.reportingPreferences)
      .output(contract.reportingStatus)
      .handler(({ context, input }) =>
        apiOperation(() => runtime.reporting.update(context.principal, input)),
      ),
    browserError: signedInWrite
      .route({ method: "POST", path: "/reporting/errors" })
      .input(contract.browserReporting)
      .output(z.object({ accepted: z.boolean() }))
      .handler(({ input }) => {
        runtime.reporting.browser(input);

        return { accepted: true };
      }),
    agentReportingStatus: agent
      .route({ method: "GET", path: "/agent/reporting" })
      .output(contract.reportingPreferences)
      .handler(async () => (await runtime.reporting.status()).effective),
    agentReporting: agent
      .route({ method: "POST", path: "/agent/reporting" })
      .input(contract.agentReporting)
      .output(z.object({ accepted: z.boolean() }))
      .handler(({ input }) => {
        runtime.reporting.agent(input);

        return { accepted: true };
      }),
    appSecrets: read
      .route({ method: "GET", path: "/apps/{appId}/secrets" })
      .meta({
        mcp: {
          name: "secrets",
          summary:
            "List the names of an app's secrets and which ones it requires. Values are never returned.",
        },
      })
      .input(contract.appPath)
      .output(contract.appSecretStatus)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.appSecrets.read(context.principal, input.appId)),
      ),
    appSecretPut: write
      .route({ method: "PUT", path: "/apps/{appId}/secrets/{secret}" })
      .input(
        contract.appPath.extend({ secret: contract.appSecretName }).and(contract.appSecretUpdate),
      )
      .output(contract.appSecretStatus)
      .handler(async ({ context, input }) => {
        const { appId, secret, ...update } = input;

        return unwrap(await runtime.appSecrets.set(context.principal, appId, secret, update));
      }),
    appSecretDelete: write
      .route({ method: "DELETE", path: "/apps/{appId}/secrets/{secret}" })
      .meta({
        mcp: {
          name: "deleteSecret",
          summary: "Delete an app secret.",
          confirm: () => "Delete this secret. The app can no longer read it.",
        },
      })
      .input(contract.appPath.extend({ secret: contract.appSecretName }))
      .output(contract.appSecretStatus)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.appSecrets.set(context.principal, input.appId, input.secret, null)),
      ),
    serviceCatalog: read
      .route({ method: "GET", path: "/app-services" })
      .output(z.array(contract.serviceCatalogEntry))
      .handler(async ({ context }) =>
        unwrap(await runtime.connections.services(context.principal)),
      ),
    serviceDescription: read
      .route({ method: "GET", path: "/app-services/{service}" })
      .input(contract.serviceDescriptionQuery)
      .output(contract.serviceDescription)
      .handler(async ({ context, input }) =>
        unwrap(
          await runtime.connections.describe(context.principal, input.service, {
            entrypoint: input.entrypoint,
            methods: input.methods,
            types: input.types,
          }),
        ),
      ),
    serviceBindingTypes: read
      .route({ method: "GET", path: "/app-services/{service}/types" })
      .input(contract.serviceBindingTypesQuery)
      .output(contract.serviceBindingTypesResult)
      .handler(async ({ context, input }) =>
        unwrap(
          await runtime.connections.types(context.principal, input.service, {
            entrypoint: input.entrypoint,
            binding: input.binding,
          }),
        ),
      ),
    appConnections: read
      .route({ method: "GET", path: "/apps/{appId}/connections" })
      .meta({ mcp: { name: "connections", summary: "Read the app services an app connects to." } })
      .input(contract.appPath)
      .output(contract.appConnections)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.connections.connections(context.principal, input.appId)),
      ),
    appBindings: read
      .route({ method: "GET", path: "/apps/{appId}/bindings" })
      .meta({
        mcp: { name: "bindings", summary: "Read an app's bindings to other apps' services." },
      })
      .input(contract.appPath)
      .output(contract.capabilityState)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.connections.bindings(context.principal, input.appId)),
      ),
    appBind: write
      .route({ method: "PUT", path: "/apps/{appId}/bindings/{binding}" })
      .meta({
        mcp: {
          name: "bind",
          summary: "Bind one of an app's bindings to another app's service.",
          confirm: () => "Let this app call the other app's service through this binding.",
        },
      })
      .input(contract.capabilityPath.extend(contract.capabilityGrant.shape))
      .output(contract.capabilityState)
      .handler(async ({ context, input }) =>
        unwrap(
          await runtime.connections.bind(
            context.principal,
            input.appId,
            input.binding,
            contract.capabilityGrant.parse({
              app: input.app,
              entrypoint: input.entrypoint,
            }),
          ),
        ),
      ),
    appUnbind: write
      .route({ method: "DELETE", path: "/apps/{appId}/bindings/{binding}" })
      .meta({
        mcp: {
          name: "unbind",
          summary: "Remove the service from one of an app's bindings.",
          confirm: () => "Remove the service from this binding. The app can no longer call it.",
        },
      })
      .input(contract.capabilityPath)
      .output(contract.capabilityState)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.connections.bind(context.principal, input.appId, input.binding, null)),
      ),
    workflowDefinitions: read
      .route({ method: "GET", path: "/apps/{appId}/workflows" })
      .meta({ mcp: { name: "workflows", summary: "List an app's workflows." } })
      .input(contract.appPath)
      .output(z.array(contract.workerBinding))
      .handler(async ({ context, input }) =>
        unwrap(await runtime.workflows.definitions(context.principal, input.appId)),
      ),
    queryWorkflow: read
      .route({ method: "POST", path: "/apps/{appId}/workflows/query" })
      .meta({
        mcp: {
          name: "queryWorkflows",
          summary:
            "List an app's Workflow instances or read one's status. Returns an operation; read its result with workflowOperation.",
        },
      })
      .input(contract.appPath.extend({ request: contract.workflowQuery }))
      .output(contract.workflowOperation)
      .handler(async ({ context, input }) =>
        unwrap(
          await runtime.workflows.create(
            context.principal,
            input.appId,
            idempotencyKey(context.request),
            input.request,
          ),
        ),
      ),
    manageWorkflow: write
      .route({ method: "POST", path: "/apps/{appId}/workflows" })
      .meta({
        mcp: {
          name: "manageWorkflows",
          summary:
            "Create, pause, resume, restart, terminate or delete an app's Workflow instances, or send them an event. Terminating and deleting ask the person first. Returns an operation; read its result with workflowOperation.",
          confirm: (input) => {
            const action = workflowAction.safeParse(input).data?.request.action;

            if (action === "terminate") return "Stop this Workflow instance for good.";

            return action === "delete" ? "Delete this Workflow instance." : null;
          },
        },
      })
      .input(contract.appPath.extend({ request: contract.workflowRequest }))
      .output(contract.workflowOperation)
      .handler(async ({ context, input }) =>
        unwrap(
          await runtime.workflows.create(
            context.principal,
            input.appId,
            idempotencyKey(context.request),
            input.request,
          ),
        ),
      ),
    workflowOperation: read
      .route({ method: "GET", path: "/apps/{appId}/workflows/operations/{jobId}" })
      .meta({
        mcp: {
          name: "workflowOperation",
          summary: "Read a Workflow operation and its result.",
        },
      })
      .input(contract.appPath.extend({ jobId: contract.identifier }))
      .output(contract.workflowOperation)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.workflows.read(context.principal, input.appId, input.jobId)),
      ),
    createMigration: write
      .route({ method: "POST", path: "/apps/{appId}/migrations" })
      .input(contract.migrationRequest.safeExtend(contract.appPath.shape))
      .output(contract.migrationOperation)
      .handler(async ({ context, input }) => {
        const { appId, ...migration } = input;

        return unwrap(
          await runtime.migrations.create(
            context.principal,
            appId,
            idempotencyKey(context.request),
            migration,
          ),
        );
      }),
    migration: read
      .route({ method: "GET", path: "/apps/{appId}/migrations/{jobId}" })
      .input(contract.appPath.extend({ jobId: contract.identifier }))
      .output(contract.migrationOperation)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.migrations.read(context.principal, input.appId, input.jobId)),
      ),
    network: deployRead
      .route({ method: "GET", path: "/apps/{appId}/network" })
      .meta({
        mcp: {
          name: "network",
          summary:
            "Show the origins an app may reach from its backend and browser code, the ones its deployment requests, and whether the policy is active.",
        },
      })
      .input(contract.appPath)
      .output(contract.networkState)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.network.read(context.principal, input.appId)),
      ),
    changeNetwork: manageNetwork
      .route({ method: "PATCH", path: "/apps/{appId}/network" })
      .meta({
        mcp: {
          name: "changeNetwork",
          network: true,
          summary:
            "Allow or remove the HTTPS origins an app's backend or browser code may reach, named by host such as api.example.com.",
          confirm: (input) =>
            networkAction.safeParse(input).data?.action === "deny"
              ? "Stop this app from reaching these origins."
              : "Let this app reach these origins.",
        },
      })
      .input(contract.appPath.extend(contract.networkChange.shape))
      .output(contract.networkState)
      .handler(async ({ context, input }) => {
        const { appId, ...change } = input;

        return unwrap(await runtime.network.change(context.principal, appId, change));
      }),
    setupStatus: base
      .route({ method: "GET", path: "/setup" })
      .output(z.object({ required: z.boolean() }))
      .handler(async () => ({ required: !(await readInstallation(runtime.database.db)).ownerId })),
    setupOwner: base
      .route({ method: "POST", path: "/setup" })
      .input(contract.setupOwner)
      .output(z.object({ id: z.string(), name: z.string(), email: z.string() }))
      .handler(async ({ context, input }) => {
        const origin = context.request.headers.get("origin");

        if (origin !== runtime.configuration.PLATFORM_URL)
          throw new ORPCError("FORBIDDEN", { message: "A same-origin setup request is required" });

        return apiOperation(async () => (await runtime.settings.createOwner(input)).owner);
      }),
    getSettings: read
      .route({ method: "GET", path: "/settings" })
      .meta({
        mcp: {
          name: "settings",
          summary:
            "Read the organization's configuration and activation status. Secret values are never returned.",
        },
      })
      .output(contract.settingsView)
      .handler(({ context }) => apiOperation(() => runtime.settings.read(context.principal))),
    planSettings: write
      .route({ method: "POST", path: "/settings/plan" })
      .input(contract.settingsInput)
      .output(contract.settingsPlan)
      .handler(({ context, input }) =>
        apiOperation(() => runtime.settings.plan(context.principal, input)),
      ),
    updateSettings: write
      .route({ method: "PUT", path: "/settings" })
      .input(contract.settingsUpdate)
      .output(contract.settingsView)
      .handler(({ context, input }) =>
        apiOperation(() =>
          runtime.settings.update(
            context.principal,
            input,
            !context.request.headers.has("authorization"),
            { auth: runtime.auth, headers: context.request.headers },
          ),
        ),
      ),
    connectDirectory: write
      .route({ method: "POST", path: "/settings/directory/connect" })
      .output(contract.directoryConnectionStart)
      .handler(({ context }) =>
        apiOperation(() => runtime.directoryConnection.start(context.principal)),
      ),
    externalManagement: write
      .route({ method: "PUT", path: "/settings/external-management" })
      .meta({
        mcp: {
          name: "setExternalManagement",
          summary: "Make the organization's settings read-only in the browser, or editable again.",
          confirm: () => "Change whether the organization's settings can be edited in the browser.",
        },
      })
      .input(z.object({ enabled: z.boolean() }))
      .output(contract.settingsView)
      .handler(({ context, input }) =>
        apiOperation(() =>
          runtime.settings.setExternalManagement(context.principal, input.enabled),
        ),
      ),
    browserWorkers: write
      .route({ method: "PUT", path: "/settings/browser-workers" })
      .meta({
        mcp: {
          name: "setBrowserWorkers",
          summary: "Allow or forbid hosted apps to register same-origin browser workers.",
          confirm: () => "Change whether hosted apps may register browser workers.",
        },
      })
      .input(z.object({ enabled: z.boolean() }))
      .output(contract.settingsView)
      .handler(({ context, input }) =>
        apiOperation(() =>
          runtime.settings.setBrowserWorkers(
            context.principal,
            input.enabled,
            !context.request.headers.has("authorization"),
          ),
        ),
      ),
    domainSso: write
      .route({ method: "PUT", path: "/settings/domain-sso" })
      .meta({
        mcp: {
          name: "setDomainSso",
          summary:
            "Require company SSO for every sign-in with an address on the verified domains, or stop requiring it.",
          confirm: () =>
            "Change whether sign-ins with an address on the verified domains must use company SSO.",
        },
      })
      .input(z.object({ enabled: z.boolean() }))
      .output(contract.settingsView)
      .handler(({ context, input }) =>
        apiOperation(() =>
          runtime.settings.setDomainSso(
            context.principal,
            input.enabled,
            !context.request.headers.has("authorization"),
          ),
        ),
      ),
    domainVerification: write
      .route({ method: "POST", path: "/settings/domain-verification" })
      .meta({
        mcp: {
          name: "domainVerification",
          summary: "Request the DNS TXT record that verifies a company domain.",
        },
      })
      .output(contract.domainVerification)
      .handler(({ context }) =>
        apiOperation(() => runtime.settings.domainVerification(context.principal)),
      ),
    addDomain: write
      .route({ method: "POST", path: "/settings/domains" })
      .meta({
        mcp: {
          name: "addDomain",
          summary: "Add a company domain to company SSO.",
          confirm: () => "Add this domain to the organization's company SSO.",
        },
      })
      .input(contract.ssoDomainInput)
      .output(contract.settingsView)
      .handler(({ context, input }) =>
        apiOperation(() =>
          runtime.settings.addDomain(
            context.principal,
            input.domain,
            !context.request.headers.has("authorization"),
          ),
        ),
      ),
    removeDomain: write
      .route({ method: "DELETE", path: "/settings/domains/{domain}" })
      .meta({
        mcp: {
          name: "removeDomain",
          summary: "Remove a company domain from company SSO.",
          confirm: () => "Remove this domain from the organization's company SSO.",
        },
      })
      .input(contract.ssoDomainInput)
      .output(contract.settingsView)
      .handler(({ context, input }) =>
        apiOperation(() =>
          runtime.settings.removeDomain(
            context.principal,
            input.domain,
            !context.request.headers.has("authorization"),
          ),
        ),
      ),
    verifyDomain: write
      .route({ method: "POST", path: "/settings/verify-domain" })
      .meta({
        mcp: {
          name: "verifyDomain",
          summary:
            "Check a company domain's published TXT record. Once it verifies, company SSO covers the domain.",
          confirm: () =>
            "Verify this domain, or every pending domain when none is named. Company SSO then covers verified domains, and when the organization requires company SSO for its domains, people with these addresses must sign in through it.",
        },
      })
      .input(contract.ssoDomainInput.partial().optional())
      .output(z.object({ success: z.boolean() }))
      .handler(({ context, input }) =>
        apiOperation(() => runtime.settings.verifyDomain(context.principal, input?.domain)),
      ),
    activateSso: write
      .route({ method: "POST", path: "/settings/activate-sso" })
      .meta({
        mcp: {
          name: "activateSso",
          summary: "Require company SSO for this organization after domain verification.",
          confirm: () =>
            "Require company SSO for every sign-in to this organization and for every sign-in with an address on its verified domains.",
        },
      })
      .output(contract.settingsView)
      .handler(({ context }) =>
        apiOperation(() => runtime.settings.activateSso(context.principal)),
      ),
    domainAccess: read
      .route({ method: "GET", path: "/settings/domain-access" })
      .meta({
        mcp: {
          name: "domainAccess",
          summary:
            "Show which email domains can join without an invitation and whether new organizations on the company domains are reserved for this organization's owners and admins.",
        },
      })
      .output(contract.domainAccess)
      .handler(({ context }) => apiOperation(() => runtime.domainAccess.read(context.principal))),
    addJoinDomain: write
      .route({ method: "POST", path: "/settings/join-domains" })
      .meta({
        mcp: {
          name: "addJoinDomain",
          summary: "Let verified addresses on a domain join the organization as members.",
          confirm: () =>
            "Let everyone with a verified address on this domain join the organization as a member.",
        },
      })
      .input(contract.joinDomainInput)
      .output(contract.domainAccess)
      .handler(({ context, input }) =>
        apiOperation(() => runtime.domainAccess.addJoinDomain(context.principal, input.domain)),
      ),
    removeJoinDomain: write
      .route({ method: "DELETE", path: "/settings/join-domains/{domain}" })
      .meta({
        mcp: {
          name: "removeJoinDomain",
          summary: "Stop letting a domain join. Members who already joined stay.",
          confirm: () =>
            "Stop letting this domain join the organization. Members who already joined stay.",
        },
      })
      .input(contract.joinDomainInput)
      .output(contract.domainAccess)
      .handler(({ context, input }) =>
        apiOperation(() => runtime.domainAccess.removeJoinDomain(context.principal, input.domain)),
      ),
    restrictOrganizationCreation: write
      .route({ method: "PUT", path: "/settings/organization-creation" })
      .meta({
        mcp: {
          name: "restrictOrganizationCreation",
          summary:
            "Reserve new organizations on the verified company domains for this organization's owners and admins, or lift that.",
          confirm: () => "Change who may create new organizations on the verified company domains.",
        },
      })
      .input(contract.organizationCreationRestriction)
      .output(contract.domainAccess)
      .handler(({ context, input }) =>
        apiOperation(() =>
          runtime.domainAccess.restrictOrganizationCreation(context.principal, input.restricted),
        ),
      ),
    searchPeople: read
      .route({ method: "GET", path: "/people" })
      .meta({
        mcp: {
          name: "searchPeople",
          summary:
            "List or search the organization's people exactly as apps receive them through WIDEFLEET_DIRECTORY.",
        },
      })
      .input(contract.peopleSearch)
      .output(contract.peopleSearchResult)
      .handler(async ({ context, input }) =>
        unwrap(
          await runtime.directory.people.search(
            unwrap(runtime.directory.organizationFor(context.principal)),
            input,
          ),
        ),
      ),
    getPeople: read
      .route({ method: "POST", path: "/people/lookup" })
      .meta({
        mcp: {
          name: "getPeople",
          summary: "Read the organization's people by the IDs apps store for them.",
        },
      })
      .input(contract.peopleLookup)
      .output(contract.peopleLookupResult)
      .handler(async ({ context, input }) =>
        unwrap(
          await runtime.directory.people.lookup(
            unwrap(runtime.directory.organizationFor(context.principal)),
            input,
          ),
        ),
      ),
    searchGroups: read
      .route({ method: "GET", path: "/groups" })
      .meta({
        mcp: {
          name: "searchGroups",
          summary:
            "List or search the organization's groups exactly as apps receive them. App access and app code name groups by these IDs.",
        },
      })
      .input(contract.groupSearch)
      .output(contract.groupSearchResult)
      .handler(async ({ context, input }) =>
        unwrap(
          await runtime.directory.groups.search(
            unwrap(runtime.directory.organizationFor(context.principal)),
            input,
          ),
        ),
      ),
    getGroups: read
      .route({ method: "POST", path: "/groups/lookup" })
      .meta({
        mcp: {
          name: "getGroups",
          summary: "Read the organization's groups by the IDs apps store for them.",
        },
      })
      .input(contract.groupLookup)
      .output(contract.groupLookupResult)
      .handler(async ({ context, input }) =>
        unwrap(
          await runtime.directory.groups.lookup(
            unwrap(runtime.directory.organizationFor(context.principal)),
            input,
          ),
        ),
      ),
    getGroupMembers: read
      .route({ method: "POST", path: "/groups/members" })
      .meta({
        mcp: {
          name: "getGroupMembers",
          summary:
            "List the people in one of the organization's groups, as apps receive the group in its members' groups.",
        },
      })
      .input(contract.groupMembers)
      .output(contract.peopleSearchResult)
      .handler(async ({ context, input }) =>
        unwrap(
          await runtime.directory.groups.members(
            unwrap(runtime.directory.organizationFor(context.principal)),
            input,
          ),
        ),
      ),
    me: read
      .route({ method: "GET", path: "/me" })
      .meta({
        mcp: {
          name: "whoami",
          summary: "Show who you are signed in as, your organization and your role.",
        },
      })
      .output(contract.currentUser)
      .handler(({ context }) => context.principal),
    userConnections: read
      .route({ method: "GET", path: "/user-connections" })
      .meta({
        mcp: {
          name: "myConnections",
          summary: "List your own connector accounts and their status.",
        },
      })
      .output(z.array(contract.userConnectionEntry))
      .handler(({ context }) =>
        apiOperation(() => runtime.userConnections.list(context.principal)),
      ),
    prepareUserConnection: write
      .route({ method: "POST", path: "/user-connections/{appId}/connect" })
      .meta({
        mcp: {
          name: "connectMyAccount",
          summary:
            "Create a short-lived link that connects your own account to a connector. The person opens it in the browser.",
        },
      })
      .input(contract.userConnectionInput)
      .output(contract.userConnectionLaunch)
      .handler(({ context, input }) =>
        apiOperation(() => runtime.userConnections.prepare(context.principal, input.appId)),
      ),
    disconnectUserConnection: write
      .route({ method: "DELETE", path: "/user-connections/{appId}" })
      .meta({
        mcp: {
          name: "disconnectMyAccount",
          summary: "Disconnect your own account from a connector.",
          confirm: () =>
            "Disconnect your account from this connector. Apps can no longer act as you there.",
        },
      })
      .input(contract.userConnectionInput)
      .output(z.strictObject({ disconnected: z.literal(true) }))
      .handler(({ context, input }) =>
        apiOperation(() => runtime.userConnections.disconnect(context.principal, input.appId)),
      ),
    assistantConnections: read
      .route({ method: "GET", path: "/assistant-connections" })
      .meta({
        mcp: {
          name: "myAssistants",
          summary: "List the AI assistants you connected to this organization.",
        },
      })
      .output(z.array(contract.assistantConnection))
      .handler(({ context }) => readAssistantConnections(runtime, context.principal)),
    disconnectAssistantConnection: write
      .route({ method: "DELETE", path: "/assistant-connections/{id}" })
      .meta({
        mcp: {
          name: "disconnectMyAssistant",
          summary: "Revoke an AI assistant's MCP connection to this organization.",
          confirm: () => "Revoke this AI assistant's MCP connection to this organization.",
        },
      })
      .input(contract.assistantConnectionInput)
      .output(z.strictObject({ disconnected: z.literal(true) }))
      .handler(async ({ context, input }) => {
        await apiOperation(() => disconnectAssistant(runtime, context.principal, input.id));

        return { disconnected: true as const };
      }),
    catalog: read
      .route({ method: "GET", path: "/catalog" })
      .meta({
        mcp: { name: "catalog", summary: "List the apps published in the organization's catalog." },
      })
      .output(z.array(contract.catalogEntry))
      .handler(async ({ context }) => unwrap(await runtime.apps.catalog(context.principal))),
    catalogApp: read
      .route({ method: "GET", path: "/catalog/apps/{appId}" })
      .meta({
        mcp: {
          name: "catalogApp",
          summary: "Read a published app's page: what it is for, its owner and the apps it calls.",
        },
      })
      .input(contract.appPath)
      .output(contract.catalogApp)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.apps.listing(context.principal, input.appId)),
      ),
    listTemplates: read
      .route({ method: "GET", path: "/catalog/templates" })
      .meta({
        mcp: { name: "templates", summary: "Search the templates that can be installed as apps." },
      })
      .input(contract.templateSearch)
      .output(contract.appTemplateCatalog)
      .handler(async ({ context, input }) =>
        unwrap(
          await templateCatalog(
            context.principal,
            runtime.configuration,
            unwrap(await runtime.apps.templateInstalls(context.principal)),
            input.search,
          ),
        ),
      ),
    getTemplate: read
      .route({ method: "GET", path: "/catalog/templates/{templateId}" })
      .meta({
        mcp: { name: "template", summary: "Read a template's description and what it requires." },
      })
      .input(contract.templatePath)
      .output(contract.appTemplate)
      .handler(async ({ context, input }) =>
        unwrap(
          await readTemplate(
            context.principal,
            runtime.configuration,
            input.templateId,
            runtime.templates.available,
            unwrap(await runtime.apps.templateInstalls(context.principal)),
            unwrap(await runtime.templates.newApp(context.principal, input.templateId)),
            // The description stays readable while the runtime's key cannot be read.
            async () => (await runtime.appSecrets.sealingKey(context.principal)).unwrapOr(null),
          ),
        ),
      ),
    installTemplate: write
      .route({ method: "POST", path: "/catalog/templates/{templateId}/install" })
      .meta({
        mcp: {
          name: "installTemplate",
          summary:
            "Install a template as a new app. Its declared network origins stay requested until changeNetwork allows them. Templates that require secrets are installed in the Widefleet console or CLI.",
          omit: ["secrets", "sealedSecrets"],
        },
      })
      .input(contract.templateInstallInput)
      .output(contract.templateInstall)
      .handler(async ({ context, input }) => {
        // As `widefleet network allow`, granting the template's declared
        // origins requires the network:manage scope; without it they stay
        // requested.
        const manage = await runtime.identity.authenticate(context.request, "network:manage");

        return unwrap(
          await runtime.templates.install(
            context.principal,
            input,
            manage.isOk() ? { consentedNetwork: "declared" } : {},
          ),
        );
      }),
    setCatalogListing: write
      .route({ method: "PUT", path: "/apps/{appId}/catalog" })
      .meta({
        mcp: {
          name: "setListing",
          summary: "Publish an active app in the catalog or withdraw its listing.",
        },
      })
      .input(contract.catalogListingInput)
      .output(contract.catalogListing)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.apps.setCatalogListing(context.principal, input.appId, input.listed)),
      ),
    renameApp: write
      .route({ method: "PUT", path: "/apps/{appId}/name" })
      .meta({
        mcp: {
          name: "rename",
          summary: "Change the name people see. The app's address and the name in commands stay.",
        },
      })
      .input(contract.appNameInput)
      .output(contract.appNameChange)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.apps.rename(context.principal, input.appId, input.displayName)),
      ),
    setAppDescription: write
      .route({ method: "PUT", path: "/apps/{appId}/description" })
      .meta({
        mcp: {
          name: "setDescription",
          summary:
            "Set the sentence that tells people what an app is for; an empty text removes it.",
        },
      })
      .input(contract.appDescriptionInput)
      .output(contract.app.pick({ description: true }))
      .handler(async ({ context, input }) =>
        unwrap(
          await runtime.apps.setDescription(context.principal, input.appId, input.description),
        ),
      ),
    setAppAbout: write
      .route({ method: "PUT", path: "/apps/{appId}/about" })
      .meta({
        mcp: {
          name: "setAbout",
          summary: "Set the longer Markdown text on an app's page; an empty text removes it.",
        },
      })
      .input(contract.appAboutInput)
      .output(contract.app.pick({ about: true }))
      .handler(async ({ context, input }) =>
        unwrap(await runtime.apps.setAbout(context.principal, input.appId, input.about)),
      ),
    sourceDeployTarget: deployWrite
      // Deployment tokens need this read-only check without platform:read scope.
      .route({ method: "POST", path: "/apps/source-target" })
      .input(contract.sourceDeployTargetInput)
      .output(contract.sourceDeployTarget)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.source.deploymentTarget(context.principal, input)),
      ),
    appSource: read
      .route({ method: "GET", path: "/apps/{appId}/source" })
      .meta({
        mcp: {
          name: "source",
          summary:
            "Show an app's saved source: repository availability, branch head and deployed source.",
        },
      })
      .input(contract.appPath)
      .output(contract.appSource)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.source.read(context.principal, input.appId)),
      ),
    prepareSource: deployWrite
      .route({ method: "POST", path: "/apps/{appId}/source/prepare" })
      .input(contract.appPath.strict())
      .output(contract.sourcePreparation)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.source.prepare(context.principal, input.appId)),
      ),
    sourceReadCredential: read
      .route({ method: "POST", path: "/apps/{appId}/source/read-credential" })
      .input(contract.appPath)
      .output(contract.sourceCredential)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.source.credential(context.principal, input.appId, "read")),
      ),
    sourceWriteCredential: deployWrite
      .route({ method: "POST", path: "/apps/{appId}/source/write-credential" })
      .input(contract.appPath)
      .output(contract.sourceCredential)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.source.credential(context.principal, input.appId, "write")),
      ),
    listApps: read
      .route({ method: "GET", path: "/apps" })
      .meta({
        mcp: {
          name: "apps",
          summary: "List the apps you can see, with their IDs and latest deployments.",
        },
      })
      .output(z.array(contract.appListEntry))
      .handler(async ({ context }) => unwrap(await runtime.apps.list(context.principal))),
    createApp: write
      .route({ method: "POST", path: "/apps" })
      .input(contract.createAppInput)
      .output(contract.app)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.apps.create(context.principal, input)),
      ),
    getApp: read
      .route({ method: "GET", path: "/apps/{appId}" })
      .meta({
        mcp: {
          name: "app",
          summary: "Read an app.",
        },
      })
      .input(contract.appPath)
      .output(contract.app)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.apps.get(context.principal, input.appId)),
      ),
    resolveApp: write
      .route({ method: "PUT", path: "/apps/by-name/{slug}" })
      .input(contract.createAppInput.pick({ slug: true }))
      .output(contract.app)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.apps.resolve(context.principal, input.slug)),
      ),
    findApp: read
      .route({ method: "GET", path: "/apps/by-name/{slug}" })
      .meta({
        mcp: {
          name: "findApp",
          summary: "Find an app by the name used in commands.",
        },
      })
      .input(z.object({ slug: contract.appSlug }))
      .output(contract.appListEntry)
      .handler(async ({ context, input }) => {
        const apps = unwrap(await runtime.apps.list(context.principal));
        const app = apps.find((entry) => entry.slug === input.slug);

        if (!app) throw new ORPCError("NOT_FOUND", { message: "App not found" });

        return app;
      }),
    runtimeLogs: read
      .route({ method: "GET", path: "/apps/{appId}/logs" })
      .meta({ mcp: { name: "logs", summary: "Read an app's runtime logs." } })
      .errors({
        TELEMETRY_NOT_CONFIGURED: { status: 503 },
        TELEMETRY_UNAVAILABLE: { status: 503 },
      })
      .input(contract.logQuery)
      .output(contract.logPage)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.telemetry.query(context.principal, input)),
      ),
    removeApp: write
      .route({ method: "DELETE", path: "/apps/{appId}" })
      .meta({
        mcp: {
          name: "removeApp",
          summary: "Delete an app with all its previews and their published versions.",
          confirm: () =>
            "Delete this app, all its previews and their published versions permanently.",
        },
      })
      .input(contract.appPath)
      .output(z.object({ accepted: z.boolean() }))
      .handler(async ({ context, input }) =>
        unwrap(await runtime.apps.remove(context.principal, input.appId)),
      ),
    appAccess: read
      .route({ method: "GET", path: "/apps/{appId}/access" })
      .meta({ mcp: { name: "access", summary: "Read who may use an app." } })
      .input(contract.appPath)
      .output(contract.appAccessState)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.appAccess.read(context.principal, input.appId)),
      ),
    changeAppAccess: write
      .route({ method: "PATCH", path: "/apps/{appId}/access" })
      .meta({
        mcp: {
          name: "setAccess",
          summary:
            "Change who may use an app: members of its groups and the people it names by their ID from searchPeople. Leaving out people keeps the people it names. Without groups and people, everyone who signs in to the organization may use it.",
          confirm: (input) => {
            const rule = accessRule.safeParse(input).data;

            return rule?.groups.length === 0 && rule.people?.length === 0
              ? "Let everyone who signs in to the organization use this app."
              : rule?.groups.length === 0 && !rule.people
                ? "Remove every group from who may use this app. Unless it names people, everyone who signs in to the organization may then use it."
                : "Change who may use this app.";
          },
        },
      })
      .input(contract.appPath.extend(contract.appAccessChange.shape))
      .output(contract.appAccessState)
      .handler(async ({ context, input }) => {
        const { appId, ...change } = input;

        return unwrap(await runtime.appAccess.change(context.principal, appId, change));
      }),
    grant: write
      .route({ method: "PUT", path: "/apps/{appId}/creators/{userId}" })
      .meta({
        mcp: {
          name: "grant",
          summary: "Let a member change an app as one of its creators.",
          confirm: () => "Let this member change the app as one of its creators.",
        },
      })
      .input(contract.appPath.extend({ userId: z.string().min(1).max(128) }))
      .output(z.object({ granted: z.boolean() }))
      .handler(async ({ context, input }) =>
        unwrap(await runtime.apps.grant(context.principal, input.appId, input.userId)),
      ),
    history: read
      .route({ method: "GET", path: "/apps/{appId}/deployments" })
      .meta({ mcp: { name: "history", summary: "List an app's deployments, newest first." } })
      .input(contract.appPath)
      .output(z.array(contract.deployment))
      .handler(async ({ context, input }) =>
        unwrap(await runtime.apps.history(context.principal, input.appId)),
      ),
    revoke: write
      .route({ method: "DELETE", path: "/apps/{appId}/creators/{userId}" })
      .meta({
        mcp: {
          name: "revoke",
          summary: "Remove a member from an app's creators.",
          confirm: () => "Remove this member from the app's creators.",
        },
      })
      .input(contract.appPath.extend({ userId: z.string().min(1).max(128) }))
      .output(z.object({ revoked: z.boolean() }))
      .handler(async ({ context, input }) =>
        unwrap(await runtime.apps.revoke(context.principal, input.appId, input.userId)),
      ),
    events: read
      .route({ method: "GET", path: "/apps/{appId}/deployments/{deploymentId}/events" })
      .meta({
        mcp: {
          name: "events",
          summary: "Read a deployment's events, such as build steps, warnings and errors.",
        },
      })
      .input(appAndDeployment)
      .output(z.array(contract.deploymentEvent))
      .handler(async ({ context, input }) =>
        unwrap(await runtime.apps.events(context.principal, input.appId, input.deploymentId)),
      ),
    startBuild: write
      .route({ method: "POST", path: "/apps/{appId}/builds" })
      .meta({
        mcp: {
          name: "build",
          summary: "Build and deploy an app from its saved source.",
          confirm: () => "Build the app's saved source and make the result live.",
        },
      })
      .input(contract.appPath.extend(contract.appBuildInput.shape))
      .output(contract.appBuild)
      .handler(async ({ context, input }) => {
        const { appId, ...build } = input;

        // The build acts with the starter's sign-in and scopes, which builds cannot pass on.
        const signIn = unwrap(
          await runtime.identity.authenticateUser(context.request, "platform:write"),
        );

        const reads = (
          await runtime.identity.authenticateUser(context.request, "platform:read")
        ).isOk();

        return unwrap(
          await runtime.builds.start(context.principal, { ...signIn, reads }, appId, build),
        );
      }),
    addDependencies: write
      .route({ method: "POST", path: "/apps/{appId}/dependencies" })
      .meta({
        mcp: {
          name: "addDependencies",
          summary:
            "Add npm packages to an app project's package.json and pnpm lockfile, for editing a project without pnpm. Returns both files.",
        },
      })
      .input(contract.appPath.extend(contract.appDependenciesInput.shape))
      .output(contract.appDependencies)
      .handler(async ({ context, input }) => {
        const { appId, ...dependencies } = input;

        return unwrap(await runtime.builds.addDependencies(context.principal, appId, dependencies));
      }),
    builds: read
      .route({ method: "GET", path: "/apps/{appId}/builds" })
      .meta({
        mcp: {
          name: "builds",
          summary: "List an app's builds from saved source.",
        },
      })
      .input(contract.appPath)
      .output(z.array(contract.appBuild))
      .handler(async ({ context, input }) =>
        unwrap(await runtime.builds.list(context.principal, input.appId)),
      ),
    build: read
      .route({ method: "GET", path: "/apps/{appId}/builds/{buildId}" })
      .meta({
        mcp: {
          name: "buildDetails",
          summary: "Read a build from saved source and its log.",
        },
      })
      .input(contract.appPath.extend({ buildId: contract.identifier }))
      .output(contract.appBuildDetails)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.builds.read(context.principal, input.appId, input.buildId)),
      ),
    rollback: write
      .route({ method: "POST", path: "/apps/{appId}/rollback" })
      .meta({
        mcp: {
          name: "rollback",
          summary: "Roll an app back to the artifact of an earlier deployment.",
          confirm: () => "Make the artifact of this earlier deployment live again.",
        },
      })
      .input(contract.appPath.extend(contract.rollbackInput.shape))
      .output(contract.deployment)
      .handler(async ({ context, input }) =>
        unwrap(
          await runtime.apps.rollback(
            context.principal,
            input.appId,
            input.artifactId,
            idempotencyKey(context.request),
          ),
        ),
      ),
    listAgents: read
      .route({ method: "GET", path: "/agents" })
      .meta({
        mcp: {
          name: "agents",
          summary: "List the installation's deployment agents.",
        },
      })
      .output(z.array(contract.agent))
      .handler(async ({ context }) => unwrap(await runtime.agents.list(context.principal))),
    createAgent: write
      .route({ method: "POST", path: "/agents" })
      .input(contract.createAgentInput)
      .output(z.object({ agent: contract.agent, token: z.string() }))
      .handler(async ({ context, input }) =>
        unwrap(await runtime.agents.create(context.principal, input)),
      ),
    disableAgent: write
      .route({ method: "DELETE", path: "/agents/{agentId}" })
      .meta({
        mcp: {
          name: "disableAgent",
          summary: "Disable a deployment agent.",
          confirm: () => "Disable this deployment agent. It can no longer take deployment jobs.",
        },
      })
      .input(z.object({ agentId: contract.identifier }))
      .output(contract.agent)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.agents.disable(context.principal, input.agentId)),
      ),
    startUpload: deployWrite
      .route({ method: "POST", path: "/apps/{appId}/assets-upload-session" })
      .input(contract.appPath.extend(contract.createUploadInput.shape))
      .output(contract.uploadSession)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.uploads.start(context.principal, input.appId, input.manifest)),
      ),
    runtimeStatus: read
      .route({ method: "GET", path: "/runtime" })
      .meta({
        mcp: {
          name: "runtime",
          summary:
            "Show the selected and active app runtime versions and the latest update result.",
        },
      })
      .output(contract.runtimeStatus)
      .handler(async ({ context }) => unwrap(await runtime.releases.read(context.principal))),
    installRuntime: write
      .route({ method: "PUT", path: "/runtime" })
      .input(contract.runtimeRelease)
      .output(contract.runtimeStatus)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.releases.install(context.principal, input)),
      ),
    rollbackRuntime: write
      .route({ method: "POST", path: "/runtime/rollback" })
      .meta({
        mcp: {
          name: "rollbackRuntime",
          summary: "Activate a previously installed app runtime version.",
          confirm: () => "Switch every app to this installed runtime version.",
        },
      })
      .input(contract.runtimeUpdate)
      .output(contract.runtimeStatus)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.releases.rollback(context.principal, input)),
      ),
    runtimePackages: agent
      .route({ method: "GET", path: "/agent/jobs/{jobId}/packages" })
      .input(
        leaseInput.extend({
          // The public key the agent's runtime published for app secrets, as JSON.
          appSecretKey: z
            .string()
            .transform((value, context) => {
              let parsed;

              try {
                parsed = recipientKey.safeParse(JSON.parse(value));
              } catch {
                parsed = recipientKey.safeParse(null);
              }

              if (parsed.success) return parsed.data;
              context.addIssue({ code: "custom", message: "Invalid app secret key" });

              return z.NEVER;
            })
            .optional(),
        }),
      )
      .output(contract.runtimePackages)
      .handler(async ({ context, input }) =>
        unwrap(
          await runtime.jobs.packages(
            context.agent.id,
            input.jobId,
            input.leaseToken,
            input.appSecretKey,
          ),
        ),
      ),
    claimJob: agent
      .route({ method: "POST", path: "/agent/jobs/claim" })
      .input(
        z.object({ accessRules: z.union([z.literal(1), z.literal(2)]).optional() }).default({}),
      )
      .output(contract.job.nullable())
      .handler(async ({ context, input }) =>
        unwrap(await runtime.jobs.claim(context.agent.id, input.accessRules ?? 0)),
      ),
    heartbeat: agent
      .route({ method: "POST", path: "/agent/jobs/{jobId}/heartbeat" })
      .input(leaseInput.extend(contract.jobUpdate.shape))
      .output(z.object({ leaseUntil: z.iso.datetime() }))
      .handler(async ({ context, input }) =>
        unwrap(await runtime.jobs.heartbeat(context.agent.id, input.jobId, input)),
      ),
    log: agent
      .route({ method: "POST", path: "/agent/jobs/{jobId}/events" })
      .input(leaseInput.extend(contract.jobUpdate.shape))
      .output(z.object({ recorded: z.boolean() }))
      .handler(async ({ context, input }) =>
        unwrap(await runtime.jobs.log(context.agent.id, input.jobId, input)),
      ),
    complete: agent
      .route({ method: "POST", path: "/agent/jobs/{jobId}/complete" })
      .input(leaseInput.extend(contract.jobResult.shape))
      .output(z.object({ accepted: z.boolean() }))
      .handler(async ({ context, input }) => {
        const { jobId, ...result } = input;

        return unwrap(await runtime.jobs.complete(context.agent.id, jobId, result));
      }),
    artifact: agent
      .route({ method: "GET", path: "/agent/jobs/{jobId}/artifact" })
      .input(leaseInput)
      .output(contract.artifact)
      .handler(async ({ context, input }) =>
        unwrap(await runtime.jobs.artifact(context.agent.id, input.jobId, input.leaseToken)),
      ),
    telemetryCredentials: agent
      .route({ method: "GET", path: "/agent/jobs/{jobId}/telemetry" })
      .input(leaseInput)
      .output(contract.telemetryCredentials)
      .handler(async ({ context, input }) => {
        const artifact = unwrap(
          await runtime.jobs.artifact(context.agent.id, input.jobId, input.leaseToken),
        );

        return runtime.telemetry.credentials(artifact.appId);
      }),
  };

  // Domain checks also reject user input as BAD_REQUEST. A distinct code lets
  // clients tell requests that do not match the API contract apart from them.
  const handler = new OpenAPIHandler(router, {
    clientInterceptors: [
      onError((error) => {
        if (
          error instanceof ORPCError &&
          error.code === "BAD_REQUEST" &&
          error.cause instanceof ValidationError
        )
          throw new ORPCError("INVALID_REQUEST", {
            status: 400,
            message: error.message,
            cause: error.cause,
          });
      }),
    ],
  });

  const generator = new OpenAPIGenerator({ schemaConverters: [new ZodToJsonSchemaConverter()] });

  const procedures = mcpProcedures(router);
  let documentation: ReturnType<typeof mcpDocumentation> | undefined;

  // MCP clients call the marked routes as the person signed in to the MCP server.
  const mcp = async (request: Request, method: string | undefined) => {
    const statement = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    const credential = statement ? await runtime.mcpManagement.credential(statement) : "invalid";

    if (credential === "invalid")
      throw new ORPCError("UNAUTHORIZED", {
        message: "The MCP authorization is invalid or expired",
      });

    if (credential === "unknown")
      throw new ORPCError("FORBIDDEN", {
        message:
          "No Widefleet account matches this sign-in. Sign in to Widefleet in the browser once, then try again.",
      });

    if (method === undefined) {
      const acting = new Request(request.url, { headers: await credential.headers(false) });
      principals.set(acting, unwrap(await runtime.identity.authenticate(acting, "platform:read")));

      return Response.json((documentation ??= mcpDocumentation(procedures)));
    }

    const entry = procedures.get(method);

    if (!entry)
      throw new ORPCError("NOT_FOUND", { message: `Widefleet management has no method ${method}` });
    const body = new TextDecoder().decode(unwrap(await readBody(request, 1024 * 1024)));

    const { input: given, answers } = z
      .object({
        input: z.json().optional(),
        // The person's answers to the method's question, which the MCP server checked.
        answers: z.record(z.string(), contract.inputResponse).optional(),
      })
      .parse(JSON.parse(body));

    // An omitted argument is an empty one, as when an app calls searchPeople().
    const input = given === undefined && entry.inputSchema ? {} : given;

    const fields = z.record(z.string(), z.json()).safeParse(input).data ?? {};
    const omitted = entry.method.omit?.find((field) => Object.hasOwn(fields, field));

    if (omitted)
      throw new ORPCError("INVALID_REQUEST", {
        status: 400,
        message: `${omitted} cannot be sent through MCP`,
      });

    // Invalid input is explained before anything else runs: a route's own checks, such
    // as the network scope, would otherwise report a misleading reason.
    const parsed = entry.inputSchema?.safeParse(input);

    if (parsed && !parsed.success)
      throw new ORPCError("INVALID_REQUEST", {
        status: 400,
        message: explainIssues(parsed.error.issues),
      });

    const confirmation = entry.method.confirm?.(input ?? null) ?? null;

    // Only the MCP server signs statements, and it marks a call as answered only with
    // the person's answer to the question this call returned.
    if (confirmation !== null) {
      if (credential.answered !== (await mcpManagementAnswer(method, body))) {
        const appId = contract.identifier.safeParse(fields["appId"]).data;

        // A name helps the person decide; the call itself checks access to the app.
        const app = appId
          ? await call(
              router.getApp,
              { appId },
              {
                context: {
                  request: new Request(request.url, { headers: await credential.headers(false) }),
                },
              },
            ).catch(() => null)
          : null;

        const details = Object.entries(fields)
          .filter(([name]) => !app || name !== "appId")
          .map(([name, value]) => `${name}: ${JSON.stringify(value)}`);

        const message = [
          confirmation,
          ...(app ? [`App: ${app.displayName} (${app.hostname})`] : []),
          ...details,
        ].join("\n");

        // The person confirms everything that runs, so a question never drops part of it.
        if (message.length > 4096)
          throw new ORPCError("INVALID_REQUEST", {
            status: 400,
            message: "This change is too long to show for confirmation; make it with the CLI",
          });

        return Response.json({
          resultType: "input_required",
          inputRequests: { confirm: { message } },
        });
      }

      if (answers?.["confirm"]?.action !== "accept")
        throw new ORPCError("CONFLICT", {
          message: "The person did not confirm, so nothing was changed",
        });
    }

    const headers = await credential.headers(
      confirmation !== null && entry.method.network === true,
    );

    // A retried MCP call is a new request, as a repeated CLI command is.
    headers.set("idempotency-key", crypto.randomUUID());
    const acting = new Request(request.url, { method: "POST", headers });

    try {
      return Response.json(
        (await call(entry.procedure, input, { context: { request: acting } })) ?? null,
      );
    } catch (cause) {
      if (cause instanceof ORPCError && cause.cause instanceof ValidationError)
        throw new ORPCError("INVALID_REQUEST", {
          status: 400,
          message: explainIssues(cause.cause.issues),
          cause,
        });
      throw cause;
    }
  };

  // A published app's `WIDEFLEET_DIRECTORY` binding reads its organization's people and
  // groups. The runtime signs each request for the app; the edge verifies it.
  const appDirectory = async (
    request: Request,
    list: "people" | "groups",
    operation: "search" | "lookup" | "members",
  ) => {
    const statement = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    const organizationId = statement ? mcpStatementOrganization(statement) : null;

    const verified =
      statement && organizationId
        ? await runtime.settings.verifyDirectory(organizationId, statement)
        : null;

    if (!verified || !organizationId || verified.organizationId !== organizationId)
      throw new ORPCError("UNAUTHORIZED", {
        message: "The app's directory request is invalid or expired",
      });

    const body: unknown = JSON.parse(
      new TextDecoder().decode(unwrap(await readBody(request, 64 * 1024))),
    );

    const parse = <T extends z.ZodType>(schema: T) => {
      const input = schema.safeParse(body);

      if (!input.success)
        throw new ORPCError("INVALID_REQUEST", {
          status: 400,
          message: explainIssues(input.error.issues),
        });

      return input.data;
    };

    const { people, groups } = runtime.directory;

    if (list === "groups")
      return Response.json(
        operation === "members"
          ? unwrap(await groups.members(organizationId, parse(contract.groupMembers)))
          : operation === "lookup"
            ? unwrap(await groups.lookup(organizationId, parse(contract.groupLookup)))
            : unwrap(await groups.search(organizationId, parse(contract.groupSearch))),
      );

    return Response.json(
      operation === "lookup"
        ? unwrap(await people.lookup(organizationId, parse(contract.peopleLookup)))
        : unwrap(await people.search(organizationId, parse(contract.peopleSearch))),
    );
  };

  const dispatch = async (request: Request) => {
    const url = new URL(request.url);

    const directory =
      /^\/api\/v1\/directory\/(?:(people)(\/lookup)?|groups(\/lookup|\/members)?)$/.exec(
        url.pathname,
      );

    if (directory && request.method === "POST")
      return appDirectory(
        request,
        directory[1] ? "people" : "groups",
        directory[2] || directory[3] === "/lookup"
          ? "lookup"
          : directory[3] === "/members"
            ? "members"
            : "search",
      );

    const telemetry = /^\/api\/v1\/telemetry\/([^/]+)\/v1\/(logs|traces)$/.exec(url.pathname);

    if (telemetry && request.method === "POST")
      return runtime.telemetry.ingest(
        request,
        { appId: contract.identifier.parse(telemetry[1]) },
        z.enum(["logs", "traces"]).parse(telemetry[2]),
      );

    const management = /^\/api\/v1\/mcp(?:\/([A-Za-z_$][A-Za-z0-9_$]*))?$/.exec(url.pathname);

    if (management && request.method === (management[1] === undefined ? "GET" : "POST"))
      return mcp(request, management[1]);

    if (url.pathname === "/api/v1/openapi.json" && request.method === "GET") {
      principals.set(
        request,
        unwrap(await runtime.identity.authenticate(request, "platform:read")),
      );

      const document = await generator.generate(router, {
        info: { title: "App Platform API", version: "1.0.0" },
        servers: [{ url: `${runtime.configuration.PLATFORM_URL}/api/v1` }],
        security: [{ bearer: [] }],
        components: {
          securitySchemes: {
            bearer: {
              type: "http",
              scheme: "bearer",
              description:
                "CLI OAuth access token with platform:read, platform:write or network:manage scope. Network changes also require app ownership or administrator access. Agent endpoints require a separate agent token.",
            },
          },
        },
      });

      const paths = { ...document.paths };

      for (const [path, methods] of Object.entries(binaryPaths))
        paths[path] = { ...paths[path], ...methods };

      return Response.json({
        ...document,
        paths,
        components: {
          ...document.components,
          schemas: { ...document.components?.schemas, ...binarySchemas },
        },
      });
    }

    const icon = /^\/api\/v1\/apps\/([^/]+)\/icon$/.exec(url.pathname);

    if (icon && request.method === "GET") {
      const principal = unwrap(await runtime.identity.authenticate(request, "platform:read"));
      principals.set(request, principal);
      const appId = contract.identifier.parse(icon[1]);

      const result = unwrap(
        await readAppIcon(runtime.database.db, runtime.storage, principal, appId),
      );

      const cacheControl = iconCache(url.searchParams.get("deployment"), result.deploymentId);

      return result.icon
        ? iconResponse(result.icon, cacheControl)
        : missingIconResponse(cacheControl);
    }

    const screenshot = /^\/api\/v1\/apps\/([^/]+)\/screenshots\/([^/]+)$/.exec(url.pathname);

    if (screenshot && request.method === "GET") {
      const principal = unwrap(await runtime.identity.authenticate(request, "platform:read"));
      principals.set(request, principal);
      const appId = contract.identifier.parse(screenshot[1]);
      const number = contract.screenshotNumber.parse(Number(screenshot[2]));

      const result = unwrap(
        await readAppIcon(runtime.database.db, runtime.storage, principal, appId, (manifest) =>
          findAppScreenshot(manifest, number),
        ),
      );

      const cacheControl = iconCache(url.searchParams.get("deployment"), result.deploymentId);

      return result.icon
        ? iconResponse(result.icon, cacheControl)
        : missingIconResponse(cacheControl);
    }

    const templateIcon = /^\/api\/v1\/catalog\/templates\/([^/]+)\/icon$/.exec(url.pathname);

    if (templateIcon && request.method === "GET") {
      // The template catalog is the same for every organization.
      unwrap(await runtime.identity.authenticateUser(request, "platform:read"));
      const id = contract.templateId.parse(templateIcon[1]);

      // Templates change on GitHub without a version in the URL.
      return iconResponse(unwrap(await readTemplateIcon(id)), "private, max-age=3600");
    }

    const upload = /^\/api\/v1\/apps\/([^/]+)\/(worker|assets\/([^/]+)\/([^/]+))$/.exec(
      url.pathname,
    );

    if (upload && request.method === "PUT") {
      const appId = contract.identifier.parse(upload[1]);
      const principal = await authenticateWrite(request, appId, true);

      if (upload[2] === "worker") {
        const key = idempotencyKey(request);

        const { metadata, documentation, modules } = unwrap(
          await parseWorkerUpload(request, contract.workerMetadata),
        );

        return Response.json(
          unwrap(
            await runtime.uploads.publish(principal, appId, metadata, documentation, modules, key),
          ),
        );
      }

      const sessionId = contract.identifier.parse(upload[3]);
      const hash = contract.assetHash.parse(upload[4]);
      const bytes = unwrap(await readBody(request, 25 * 1024 * 1024));

      return Response.json(
        unwrap(await runtime.uploads.putAsset(principal, appId, sessionId, hash, bytes)),
      );
    }

    const download = /^\/api\/v1\/agent\/jobs\/([^/]+)\/(assets|modules|migrations)\/([^/]+)$/.exec(
      url.pathname,
    );

    if (download && request.method === "GET") {
      const credentials = request.headers.get("authorization") ?? "";

      if (!credentials.startsWith("Bearer agent_")) throw new ORPCError("UNAUTHORIZED");
      const agent = unwrap(await runtime.jobs.authenticate(credentials.slice(7)));
      const jobId = contract.identifier.parse(download[1]);
      const leaseToken = contract.identifier.parse(url.searchParams.get("leaseToken"));

      if (download[2] === "migrations") {
        const bytes = unwrap(
          await runtime.jobs.migrationArtifact(
            agent.id,
            jobId,
            leaseToken,
            contract.checksum.parse(download[3]),
          ),
        );

        return new Response(Buffer.from(bytes), {
          headers: { "content-type": "application/octet-stream", "cache-control": "no-store" },
        });
      }

      if (download[2] === "modules") {
        const bytes = unwrap(
          await runtime.jobs.module(
            agent.id,
            jobId,
            leaseToken,
            contract.checksum.parse(download[3]),
          ),
        );

        return new Response(Buffer.from(bytes), {
          headers: { "content-type": "application/octet-stream", "cache-control": "no-store" },
        });
      }

      const artifact = unwrap(await runtime.jobs.artifact(agent.id, jobId, leaseToken));

      const hash = contract.assetHash.parse(download[3]);
      const allowed = Object.values(artifact.manifest).some((entry) => entry.hash === hash);

      if (!allowed) throw new ORPCError("NOT_FOUND");

      const bytes = unwrap(
        await runtime.storage.get(`apps/${artifact.appId}/${download[2]}/${hash}`),
      );

      return new Response(Buffer.from(bytes), {
        headers: { "content-type": "application/octet-stream", "cache-control": "no-store" },
      });
    }

    if (
      request.method === "POST" &&
      ["/api/v1/reporting/errors", "/api/v1/agent/reporting"].includes(url.pathname)
    ) {
      const bytes = unwrap(await readBody(request, 16 * 1024));
      request = new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body: Buffer.from(bytes),
      });
    }

    const response = await handler.handle(request, { prefix: "/api/v1", context: { request } });

    return response.matched
      ? response.response
      : Response.json({ code: "ROUTE_NOT_FOUND", message: "Not found" }, { status: 404 });
  };

  return async (request: Request) => {
    try {
      const response = await dispatch(request);

      // Responses are private and uncached unless a route chose a policy, as icons do.
      if (!response.headers.has("cache-control")) response.headers.set("cache-control", "no-store");

      return response;
    } catch (cause) {
      if (cause instanceof ORPCError) {
        if (cause.status >= 500 && cause.code !== "TELEMETRY_NOT_CONFIGURED")
          reportException(cause.cause instanceof Error ? cause.cause : cause, request);

        return Response.json(
          { code: z.string().parse(cause.code), message: cause.message },
          { status: cause.status },
        );
      }

      if (cause instanceof z.ZodError)
        return Response.json(
          { code: "INVALID_REQUEST", message: "Invalid request parameters" },
          { status: 400 },
        );
      console.error("Request failed", cause);

      if (cause instanceof Error) reportException(cause, request);

      return Response.json(
        { code: "INTERNAL_SERVER_ERROR", message: "The request could not be completed" },
        { status: 500 },
      );
    }
  };
};

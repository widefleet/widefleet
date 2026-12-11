import { manageUserConnection } from "./user-connections.ts";
import {
  accountConnectionPath,
  appQuestionsPath,
  userConnectionControlPath,
} from "@platform/contracts";
import { connectAccount } from "./account-connection.ts";
import { workloadDiscovery } from "./workload-identity.ts";
import { mcpRequest } from "./mcp.ts";
import { mcpLoginRequest } from "./mcp-login.ts";

import { prepareAppSecrets } from "./app-secrets.ts";
import { rekeyRuntimeStorage } from "./rekey.ts";
import { runtimeKeyring } from "./secrets.ts";
import { oauthAppAvailable } from "./app-oauth.ts";
import { managedOAuth } from "./oauth.ts";

export { WorkloadIdentity } from "./workload-identity.ts";

export { AppDirectory } from "./app-directory.ts";

export { AppOAuth } from "./app-oauth.ts";

import { callerProps, signAppCaller } from "./app-caller.ts";
import { appUserAnalytics } from "./app-user-analytics.ts";
import { redeemBrowserLogin } from "./browser-logins.ts";
import type { appCaller } from "@platform/contracts";

export { AppKeys } from "./app-keys.ts";

export { AppSecrets } from "./app-secrets.ts";

export { AppService } from "./app-service.ts";

import { createAuthHandler, manageAuthConfiguration } from "@platform/auth-proxy";
import { authControlPath, authRoute, authRouteKey } from "@platform/auth-proxy/publication";
import { manageMcpConnections, mcpConnectionsPath } from "./mcp-connections.ts";
import { WorkerEntrypoint } from "cloudflare:workers";
import { appEventConfiguration } from "@platform/contracts";
import { publishedApp } from "@platform/contracts";
import { z } from "zod";
import { workflowJson } from "./workflow-json.ts";
import { workflowCatalog } from "./workflow-catalog.ts";
import { organizationIdentifier, workflowRequest } from "@platform/contracts";
import { appWorker, workerCode } from "./worker.ts";
import { browserPolicy } from "./csp.ts";
import { serveAsset } from "./assets.ts";
import { preparePage, publicPaths, servePublic } from "./web-app.ts";
import { connectPage, questionsDialogPath, questionsScriptPath } from "./app-questions.ts";
import { questionsDialog, questionsScript } from "#app-questions";
import { readApp } from "./catalog.ts";
import { manageHosts, servingApp } from "./hosts.ts";
import { HostUnavailable } from "./host-lookup.ts";
import { hostManagementPath } from "./host-protocol.ts";
import { refreshServiceIndex } from "./service-index.ts";
import type { WorkflowRunner } from "./workflow-runner.ts";
import type { Events } from "./events.ts";
import type { ParentEnvironment, PublishedApp, Json } from "./types.ts";
import { readOrganizationAvailability } from "./availability.ts";
import { executionOptions } from "./execution-limits.ts";

export { Database, KeyValue, Producer } from "./storage.ts";

export { Objects } from "./objects.ts";

export { Assets } from "./assets.ts";

export { Gateway } from "./egress.ts";

export { AppWorkflow, WorkflowSessions } from "./workflow-host.ts";

export { CloudflareAppWorkflow, CloudflareWorkflowCatalog } from "./workflow-cloudflare.ts";

export {
  WorkflowBinding,
  WorkflowCatalog as WidefleetWorkflowCatalog,
} from "./workflow-catalog.ts";

export { McpGrants } from "./mcp-grants.ts";

export { AppQuestions } from "./app-questions.ts";

export { McpQuestions, McpRun, McpRunner } from "./mcp-runs.ts";

export { BrowserLogins } from "./browser-logins.ts";

export { HostAuthority } from "./host-authority.ts";

export { Telemetry } from "./telemetry.ts";

export { CloudflareTelemetry } from "./telemetry-cloudflare.ts";

export { RuntimeObserver } from "./runtime-observer.ts";

const eventConfiguration = async (environment: ParentEnvironment) => {
  const configuration = z
    .union([appEventConfiguration, z.object({ source: z.literal("r2") })])
    .parse(JSON.parse(environment.WIDEFLEET_CONFIGURATION));

  if (!("source" in configuration)) return { events: configuration, concurrency: null };
  const object = await environment.WIDEFLEET_PACKAGES.get("events/configuration.json");

  return {
    events: object
      ? z.object({ configuration: appEventConfiguration }).parse(await object.json()).configuration
      : { crons: {}, queues: {} },
    concurrency: 4,
  };
};

const run = async <T>(
  app: PublishedApp,
  environment: ParentEnvironment,
  context: ExecutionContext,
  operation: (worker: WorkerStub) => Promise<T>,
) => {
  const worker = appWorker(app, environment, context);

  try {
    return await operation(worker);
  } catch (cause) {
    worker.dispose?.();
    throw cause;
  }
};

const managementRequest = (request: Request, environment: ParentEnvironment) => {
  const token = z.string().min(32).safeParse(environment.WIDEFLEET_CONTROL_TOKEN);

  return token.success && request.headers.get("authorization") === `Bearer ${token.data}`;
};

const organizationBlocked = async (environment: ParentEnvironment, app: PublishedApp) => {
  if (environment["WIDEFLEET_HTTP_AVAILABILITY"] !== "kv") return false;

  const value = await environment.AUTH_CONFIG.get(authRouteKey(app.hostname));

  if (value === null) throw new Error("The app's organization is not published");
  const route = authRoute.parse(JSON.parse(value));

  if (route.appId !== app.appId) throw new Error("App authorization is being updated");

  // Cron and public admission use the same organization suspension as HTTP admission.
  const availability = await readOrganizationAvailability(environment, route.organizationId);

  if (availability === null) throw new Error("App availability could not be read");

  return availability.blocked;
};

const dispatchApp = async (
  request: Request,
  environment: ParentEnvironment,
  context: ExecutionContext,
  authenticated: {
    appId: string;
    organizationId: string;
    caller: z.infer<typeof appCaller>;
    frameAncestors: string[];
    allowBrowserWorkers: boolean;
  } | null,
) => {
  const url = new URL(request.url);
  const candidate = request.headers.get("x-widefleet-candidate");

  const identity = authenticated
    ? { appId: authenticated.appId, organizationId: authenticated.organizationId }
    : {};

  let selected;

  // Readiness checks a candidate by its version before any hostname serves it.
  if (candidate) {
    const [appId, version] = z
      .tuple([publishedApp.shape.appId, publishedApp.shape.version])
      .parse(candidate.split("/"));

    selected = readApp(environment, `versions/${appId}/${version}.json`, identity);
  } else {
    if (!/^[a-z0-9.-]+$/.test(url.hostname)) return new Response(null, { status: 400 });
    selected = servingApp(environment, url.hostname, identity);
  }

  const [app, availability] = await Promise.all([
    selected,
    authenticated
      ? readOrganizationAvailability(environment, authenticated.organizationId)
      : { blocked: false },
  ]);

  if (!app) return new Response("App is not published", { status: 404 });

  if (
    authenticated !== null &&
    (authenticated.appId !== app.appId ||
      (app.organizationId !== undefined && authenticated.organizationId !== app.organizationId))
  )
    return new Response("App authorization is being updated", { status: 503 });

  if (url.pathname === "/.well-known/widefleet/ready") {
    try {
      await run(app, environment, context, (worker) =>
        worker
          .getEntrypoint<Events>(
            "Events",
            executionOptions(environment.WIDEFLEET_EXECUTION_LIMITS, "readiness"),
          )
          .ready(),
      );

      for (const binding of app.metadata.bindings) {
        if (binding.type !== "workflow") continue;

        const worker = environment.WIDEFLEET_LOADER.load(
          await workerCode(app, environment, context, binding.workflow_name),
        );

        try {
          await worker
            .getEntrypoint<WorkflowRunner>(
              "WorkflowRunner",
              executionOptions(environment.WIDEFLEET_EXECUTION_LIMITS, "readiness"),
            )
            .ready();
        } finally {
          worker.dispose?.();
        }
      }
    } catch (cause) {
      // The deployment shows this as its failure, so whoever deploys sees why the app did not
      // start, such as an error thrown while its modules load.
      return Response.json(
        { error: cause instanceof Error ? cause.message : String(cause) },
        { status: 422 },
      );
    }

    return Response.json({
      deploymentId: app.deploymentId,
      networkRevision: app.network.revision,
      capabilityRevision: app.capabilityRevision,
      version: app.version,
      runtimeVersion: WIDEFLEET_RUNTIME_VERSION,
      services: 1,
      schedules: 1,
    });
  }

  if (candidate) return new Response(null, { status: 403 });

  if (availability === null)
    return new Response("Application HTTP availability is temporarily unavailable", {
      status: 503,
      headers: { "cache-control": "no-store" },
    });

  if (availability.blocked)
    return new Response("Application HTTP access is suspended", {
      status: 429,
      headers: { "cache-control": "no-store" },
    });

  if (app.metadata.web === false) return new Response(null, { status: 404 });

  // Widefleet owns this path on every app host, before the app's assets and redirects.
  if (url.pathname.startsWith(accountConnectionPath))
    return authenticated
      ? connectAccount(
          request,
          environment,
          context,
          app,
          authenticated.caller,
          authenticated.frameAncestors,
        )
      : new Response(null, { status: 404 });

  // Questions from services the app calls as the person appear on the app's open pages.
  if (url.pathname === questionsScriptPath || url.pathname === questionsDialogPath) {
    // Signed-out pages have nobody to ask.
    if (!authenticated)
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });

    const headers = {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "private, no-cache",
      etag: `"${WIDEFLEET_RUNTIME_VERSION}"`,
      "x-content-type-options": "nosniff",
    };

    if (request.headers.get("if-none-match") === headers.etag)
      return new Response(null, { status: 304, headers });

    return new Response(url.pathname === questionsScriptPath ? questionsScript : questionsDialog, {
      headers,
    });
  }

  if (url.pathname === appQuestionsPath)
    return authenticated
      ? connectPage(request, environment, app.appId, authenticated.caller)
      : new Response(null, { status: 404 });

  if (request.method === "GET" || request.method === "HEAD") {
    const asset = await serveAsset(request, environment, app);

    if (asset.status !== 404)
      return browserPolicy(
        preparePage(app, asset),
        app.network.policy.browser,
        authenticated?.frameAncestors,
        authenticated?.allowBrowserWorkers,
      );
  }

  const proof = authenticated
    ? await signAppCaller(
        environment.WIDEFLEET_CONTROL_TOKEN,
        app.appId,
        authenticated.organizationId,
        authenticated.caller,
      )
    : undefined;

  // celld forwards incoming request cancellation only when the signal is
  // explicitly supplied to the subrequest.
  const response = await run(app, environment, context, (worker) =>
    worker
      .getEntrypoint(undefined, {
        ...executionOptions(environment.WIDEFLEET_EXECUTION_LIMITS, "http"),
        props: {
          caller: authenticated ? callerProps(authenticated.caller) : null,
          callerApp: null,
          callerProof: proof,
        },
      })
      .fetch(request, { signal: request.signal }),
  );

  return browserPolicy(
    preparePage(app, response),
    app.network.policy.browser,
    authenticated?.frameAncestors,
    authenticated?.allowBrowserWorkers,
  );
};

// An app's manifest and icons, without signing in.
const publicRequest = async (request: Request, environment: ParentEnvironment) => {
  const url = new URL(request.url);

  if (!/^[a-z0-9.-]+$/.test(url.hostname)) return new Response(null, { status: 400 });
  const app = await servingApp(environment, url.hostname);

  if (!app || app.metadata.web === false) return new Response(null, { status: 404 });

  if (await organizationBlocked(environment, app))
    return new Response("Application HTTP access is suspended", {
      status: 429,
      headers: { "cache-control": "no-store" },
    });

  return browserPolicy(
    await servePublic(request, environment, app, url.pathname),
    app.network.policy.browser,
  );
};

// An app whose publication cannot be read is unavailable, not unpublished.
const available = async (response: Promise<Response>) => {
  try {
    return await response;
  } catch (error) {
    if (!(error instanceof HostUnavailable)) throw error;

    return new Response("App availability could not be read", {
      status: 503,
      headers: { "cache-control": "no-store" },
    });
  }
};

const isManagementRequest = (request: Request) =>
  new URL(request.url).pathname.startsWith("/.well-known/widefleet/") ||
  request.headers.has("x-widefleet-candidate");

const manageRuntime = async (
  request: Request,
  environment: ParentEnvironment,
  context: ExecutionContext,
) => {
  const url = new URL(request.url);

  if (url.pathname === userConnectionControlPath)
    return manageUserConnection(request, environment, context);

  if (url.pathname === "/.well-known/widefleet/runtime") {
    return Response.json({
      runtimeVersion: WIDEFLEET_RUNTIME_VERSION,
      keyVersion: runtimeKeyring(environment).keyring[0].id,
    });
  }

  if (url.pathname === "/.well-known/widefleet/app-secrets")
    return prepareAppSecrets(request, environment);

  if (url.pathname === "/.well-known/widefleet/rekey")
    return rekeyRuntimeStorage(request, environment);

  if (url.pathname === hostManagementPath) return manageHosts(request, environment);

  if (url.pathname === "/.well-known/widefleet/workflows") {
    if (request.method !== "POST") return new Response(null, { status: 403 });

    try {
      const input = z
        .strictObject({
          appId: z.uuid(),
          hostname: z.string(),
          requestId: z.uuid(),
          request: z.union([
            workflowRequest,
            z.strictObject({ action: z.literal("purge") }),
            z.strictObject({ action: z.literal("schedule") }),
          ]),
        })
        .parse(await request.json());

      const catalog = workflowCatalog(environment, input.appId);

      const result =
        input.request.action === "purge"
          ? await catalog.purge()
          : input.request.action === "schedule"
            ? await catalog.schedule(input.appId, input.hostname)
            : await catalog.manage(
                { appId: input.appId, hostname: input.hostname, workflow: input.request.workflow },
                input.requestId,
                input.request,
              );

      return Response.json({ result: workflowJson(result) });
    } catch (error) {
      return Response.json(
        { error: error instanceof Error ? error.message : String(error) },
        { status: 400 },
      );
    }
  }

  if (url.pathname === "/.well-known/widefleet/service-index") {
    if (request.method !== "POST") return new Response(null, { status: 405 });

    try {
      const input = z
        .strictObject({ organizationId: organizationIdentifier, hostname: z.string() })
        .parse(await request.json());

      await refreshServiceIndex(environment, input.organizationId, input.hostname);

      return Response.json({ result: true });
    } catch (error) {
      return Response.json(
        { error: error instanceof Error ? error.message : String(error) },
        { status: 400 },
      );
    }
  }

  if (url.pathname === "/.well-known/widefleet/ready") {
    return dispatchApp(request, environment, context, null);
  }

  if (url.pathname.startsWith(mcpConnectionsPath))
    return manageMcpConnections(request, environment);

  if (url.pathname.startsWith(`${authControlPath}/`))
    return manageAuthConfiguration(request, environment);

  return new Response(null, { status: 404 });
};

export class RuntimeManagement extends WorkerEntrypoint<ParentEnvironment> {
  override fetch(request: Request) {
    return manageRuntime(request, this.env, this.ctx);
  }
}

export default {
  async fetch(request: Request, environment: ParentEnvironment, context: ExecutionContext) {
    const login = await mcpLoginRequest(request, environment, context);

    if (login) return login;
    const mcp = await mcpRequest(request, environment);

    if (mcp) return mcp;
    const discovery = await workloadDiscovery(request, environment);

    if (discovery) return discovery;

    const oauthResponse = await managedOAuth(environment).handle(request, (identity) =>
      oauthAppAvailable(environment, identity),
    );

    if (oauthResponse) return oauthResponse;

    if (isManagementRequest(request)) {
      // Only the private native listener accepts token-authenticated HTTP management.
      // Hosted management is available exclusively through RuntimeManagement.
      if (environment["WIDEFLEET_MANAGEMENT_HTTP"] !== "true")
        return new Response(null, { status: 404 });

      if (!managementRequest(request, environment)) return new Response(null, { status: 403 });

      return manageRuntime(request, environment, context);
    }

    if (request.method === "GET" && publicPaths.has(new URL(request.url).pathname))
      return available(publicRequest(request, environment));

    return createAuthHandler(
      environment,
      (authenticated, appId, organizationId, caller, frameAncestors, allowBrowserWorkers) =>
        available(
          dispatchApp(authenticated, environment, context, {
            appId,
            organizationId,
            caller,
            frameAncestors,
            allowBrowserWorkers,
          }),
        ),
      appUserAnalytics(environment),
      { redeem: (id) => redeemBrowserLogin(environment, id) },
    ).fetch(request);
  },
  async scheduled(
    controller: ScheduledController,
    environment: ParentEnvironment,
    context: ExecutionContext,
  ) {
    const configuration = await eventConfiguration(environment);
    const hosts = configuration.events.crons[controller.cron] ?? [];
    const concurrency = configuration.concurrency ?? Math.max(hosts.length, 1);

    let failed = false;

    // Workers allow four distinct in-flight Dynamic Workers per request.
    for (let offset = 0; offset < hosts.length; offset += concurrency) {
      const results = await Promise.allSettled(
        hosts.slice(offset, offset + concurrency).map(async (host) => {
          const app = await servingApp(environment, host);

          if (!app || !app.metadata.crons.includes(controller.cron)) return;

          if (await organizationBlocked(environment, app)) return;

          const result = await run(app, environment, context, (worker) =>
            worker
              .getEntrypoint<Events>(
                "Events",
                executionOptions(environment.WIDEFLEET_EXECUTION_LIMITS, "cron"),
              )
              .runScheduled({ cron: controller.cron, scheduledTime: controller.scheduledTime }),
          );

          if (result.error && !result.noRetry) throw new Error(result.error);
        }),
      );

      failed ||= results.some((result) => result.status === "rejected");
    }

    if (failed) throw new Error("App cron delivery failed");
  },

  async queue(
    batch: MessageBatch<Json | ArrayBuffer>,
    environment: ParentEnvironment,
    context: ExecutionContext,
  ) {
    const target = (await eventConfiguration(environment)).events.queues[batch.queue];

    if (!target) throw new Error("Queue has no application consumer");
    const app = await servingApp(environment, target.hostname);

    if (!app || !app.metadata.queue_consumers.some((consumer) => consumer.queue === target.queue))
      throw new Error("Queue consumer is not published");

    const result = await run(app, environment, context, (worker) =>
      worker.getEntrypoint<Events>("Events").runQueue({
        queue: target.queue,
        metadata: batch.metadata,
        messages: batch.messages.map((message) => ({
          id: message.id,
          body: message.body,
          timestamp: message.timestamp,
          attempts: message.attempts,
        })),
      }),
    );

    const messages = new Map(batch.messages.map((message) => [message.id, message]));

    for (const decision of result.decisions) {
      const message = messages.get(decision.id);

      if (decision.action === "ack") message?.ack();
      else message?.retry(decision.options);
    }

    if (result.error) throw new Error(result.error);
  },
};

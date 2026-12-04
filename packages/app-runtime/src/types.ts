import type { workerMetadata, publishedApp } from "@platform/contracts";
import type { z } from "zod";

export type Json = z.infer<ReturnType<typeof z.json>>;

export type Metadata = z.infer<typeof workerMetadata>;

export type PublishedApp = z.infer<typeof publishedApp>;

export type NativeBindings = {
  d1: D1Database;
  r2_bucket: R2Bucket;
  kv_namespace: KVNamespace;
  queue: Queue<Json | ArrayBuffer>;
};

export type ParentEnvironment = {
  AUTH_CONFIG: KVNamespace;
  USER_PICTURES: KVNamespace;
  WIDEFLEET_WORKFLOW_CATALOG: DurableObjectNamespace<
    import("./workflow-catalog.ts").WorkflowCatalog
  >;
  WIDEFLEET_WORKFLOWS: Workflow<import("./workflow-protocol.ts").Start>;
  WIDEFLEET_MCP_GRANTS?: DurableObjectNamespace<import("./mcp-grants.ts").McpGrants>;
  WIDEFLEET_APP_QUESTIONS: DurableObjectNamespace<import("./app-questions.ts").AppQuestions>;
  WIDEFLEET_MCP_RUNNERS: DurableObjectNamespace<import("./mcp-runs.ts").McpRunner>;
  WIDEFLEET_MCP_QUESTIONS: DurableObjectNamespace<import("./mcp-runs.ts").McpQuestions>;
  WIDEFLEET_BROWSER_LOGINS: DurableObjectNamespace<import("./browser-logins.ts").BrowserLogins>;
  // Hosted installations decide what serves each hostname in a Durable Object.
  // Without it, the runtime reads the `hosts/` records the agent publishes.
  WIDEFLEET_HOSTS?: DurableObjectNamespace<import("./host-authority.ts").HostAuthority>;
  WIDEFLEET_HOST_LOCATION?: string;
  // The jurisdiction of a Cloudflare installation, where its Durable Objects run.
  WIDEFLEET_JURISDICTION?: string;
  WIDEFLEET_LOADER: WorkerLoader;
  WIDEFLEET_PACKAGES: R2Bucket;
  WIDEFLEET_CONTROL_TOKEN: string;
  WIDEFLEET_SECRETS_KEYS: string;
  WIDEFLEET_CONFIGURATION: string;
  WIDEFLEET_EXECUTION_LIMITS?: string;
  WIDEFLEET_WORKLOAD_ISSUER?: string;
  WIDEFLEET_MCP_ORIGIN?: string;
  // JSON object of further MCP hostnames, each serving one organization's address by slug.
  WIDEFLEET_MCP_HOSTNAMES?: string;
  WIDEFLEET_OAUTH?: string;
  POSTHOG_PROJECT_TOKEN?: string;
  POSTHOG_SCOPE?: string;
  [name: string]:
    | undefined
    | NativeBindings[keyof NativeBindings]
    | string
    | Fetcher
    | WorkerLoader
    | Workflow<import("./workflow-protocol.ts").Start>
    | DurableObjectNamespace<import("./workflow-catalog.ts").WorkflowCatalog>
    | DurableObjectNamespace<import("./mcp-grants.ts").McpGrants>
    | DurableObjectNamespace<import("./app-questions.ts").AppQuestions>
    | DurableObjectNamespace<import("./mcp-runs.ts").McpRunner>
    | DurableObjectNamespace<import("./mcp-runs.ts").McpQuestions>
    | DurableObjectNamespace<import("./browser-logins.ts").BrowserLogins>
    | DurableObjectNamespace<import("./host-authority.ts").HostAuthority>;
};

export type BindingProperties = { name: string };

export type ScheduledInput = { cron: string; scheduledTime: number };

export type QueueInput = {
  queue: string;
  metadata: MessageBatch<Json>["metadata"];
  messages: { id: string; body: Json | ArrayBuffer; timestamp: Date; attempts: number }[];
};

export type Settlement = { id: string; action: "ack" | "retry"; options?: QueueRetryOptions };

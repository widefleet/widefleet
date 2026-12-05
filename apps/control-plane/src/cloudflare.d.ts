declare module "cloudflare:workers" {
  export const WorkflowEntrypoint: typeof import("@cloudflare/workers-types").CloudflareWorkersModule.WorkflowEntrypoint;
  export const DurableObject: typeof import("@cloudflare/workers-types").CloudflareWorkersModule.DurableObject;
  export const env: import("./lib/server/cloudflare-config.ts").CloudflareBindings;
  export const waitUntil: typeof import("@cloudflare/workers-types").CloudflareWorkersModule.waitUntil;
  export const tracing: typeof import("@cloudflare/workers-types").CloudflareWorkersModule.tracing;
}

declare module "cloudflare:workflows" {
  export class NonRetryableError extends Error {
    constructor(message: string, name?: string);
  }
}

declare const WIDEFLEET_BINDINGS_SOURCE: string;

declare const WIDEFLEET_EVENTS_SOURCE: string;

declare const WIDEFLEET_RUNTIME_VERSION: string;

// The skills the MCP server serves, by name.
declare const WIDEFLEET_SKILLS: Record<string, string>;

// celld exposes explicit isolate release; workerd manages that lifetime itself.
interface WorkerStub {
  dispose?(): void;
}

declare const WIDEFLEET_WORKFLOW_SOURCE: string;

declare const WIDEFLEET_CLOUDFLARE_WORKFLOW_SOURCE: string;

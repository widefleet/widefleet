using Workerd = import "/workerd/workerd.capnp";
const flow :Workerd.ServiceDesignator = (
 name = "workflows", entrypoint = "WorkflowBinding", props = (json = "{\"workflow\":\"widefleet-apps\"}"));
const config :Workerd.Config = (
 extensions = [(modules = [(name = "widefleet:storage", internal = true, esModule = embed "storage.js")])],
 services = [
 # The trusted parent contacts configured identity providers and approved
 # private origins. Each app has its own globalOutbound through Gateway.
 (name = "parent-network", network = (
   allow = ["public", "private"], deny = ["unix", "unix-abstract"],
   tlsOptions = (trustBrowserCas = true),
 )),
 (name = "widefleet", worker = (
  globalOutbound = "parent-network",
  modules = [(name = "loader.js", esModule = embed "loader.js")],
  compatibilityFlags = ["global_fetch_strictly_public"],
  compatibilityDate = "2026-10-01",
  bindings = [
   (name = "WIDEFLEET_LOADER", workerLoader = ()),
   (name = "WIDEFLEET_STORAGE", wrapped = (moduleName = "widefleet:storage", innerBindings = [
     (name = "db", service = "d1"),
     (name = "kv", service = "kv"),
     (name = "objects", r2Bucket = "r2"),
   ])),
   @bindings@
   (name = "WIDEFLEET_APP_QUESTIONS", durableObjectNamespace = "AppQuestions"),
   (name = "WIDEFLEET_MCP_RUNNERS", durableObjectNamespace = "McpRunner"),
   (name = "WIDEFLEET_MCP_QUESTIONS", durableObjectNamespace = "McpQuestions"),
   (name = "WIDEFLEET_BROWSER_LOGINS", durableObjectNamespace = "BrowserLogins"),
   (name = "WIDEFLEET_WORKFLOW_CATALOG", durableObjectNamespace = "WidefleetWorkflowCatalog"),
   (name = "WIDEFLEET_WORKFLOW_SESSIONS", service = (name = "widefleet", entrypoint = "WorkflowSessions")),
   (name = "WIDEFLEET_WORKFLOWS", wrapped = (moduleName = "cloudflare-internal:workflows-api", innerBindings = [(name = "fetcher", service = .flow)])),
  ],
  durableObjectStorage = (localDisk = "do-storage"),
  durableObjectNamespaces = [
   (className = "AppQuestions", uniqueKey = "questions", enableSql = true),
   (className = "McpRunner", uniqueKey = "runners", enableSql = true),
   (className = "McpQuestions", uniqueKey = "mcp-questions", enableSql = true),
   (className = "BrowserLogins", uniqueKey = "logins", enableSql = true),
   (className = "WidefleetWorkflowCatalog", uniqueKey = "catalog", enableSql = true),
  ],
  workflowsEngine = (actorClass = (name = "workflows", entrypoint = "Engine"), workflows = [(className = "AppWorkflow", name = "widefleet-apps", bindingService = .flow)]),
 )),
 (name = "workflows", worker = (
  modules = [(name = "workflows.js", bundled = "/workerd/workflows.js")],
  compatibilityDate = "2026-10-01",
  bindings = [(name = "workflow:widefleet-apps", durableObjectNamespace = (className = "miniflare-workflows-widefleet-apps", serviceName = "widefleet")),
              (name = "WORKFLOWS", json = "{\"widefleet-apps\":{}}")],
  durableObjectStorage = (localDisk = "do-storage"),
 )),
 (name = "d1", worker = (
  modules = [(name = "route-d1.js", esModule = embed "route-d1.js"), (name = "d1.js", bundled = "/workerd/d1.js")],
  compatibilityDate = "2026-10-01",
  bindings = [(name = "DATABASE", durableObjectNamespace = "D1Database")],
  durableObjectNamespaces = [(className = "D1Database", uniqueKey = "D1Database", enableSql = true)],
  durableObjectStorage = (localDisk = "do-storage"),
 )),
 (name = "paths", worker = (
  modules = [(name = "paths.js", esModule = embed "paths.js")], compatibilityDate = "2026-10-01",
  bindings = [(name = "RAW", service = "r2-blobs")],
 )),
 (name = "r2", worker = (
  modules = [(name = "route-r2.js", esModule = embed "route-r2.js"), (name = "r2.js", bundled = "/workerd/r2.js")], compatibilityDate = "2026-10-01",
  bindings = [(name = "BLOBS", service = "paths")],
 )),
 (name = "kv", worker = (
  modules = [(name = "route-kv.js", esModule = embed "route-kv.js"), (name = "kv.js", bundled = "/workerd/kv.js")], compatibilityDate = "2026-10-01",
  bindings = [(name = "SHARD", durableObjectNamespace = "KVNamespace"), (name = "BLOBS", service = "kv-blobs")],
  durableObjectNamespaces = [(className = "KVNamespace", uniqueKey = "KVNamespace", enableSql = true)],
  durableObjectStorage = (localDisk = "do-storage"),
 )),
 (name = "queues", worker = (
  modules = [(name = "queues.js", bundled = "/workerd/queues.js")], compatibilityDate = "2026-10-01", compatibilityFlags = ["service_binding_extra_handlers"],
  bindings = [(name = "SHARD", durableObjectNamespace = "QueueShard"), (name = "widefleet", service = "widefleet"),
    (name = "CONSUMERS", json = @consumers@)],
  durableObjectNamespaces = [(className = "QueueShard", uniqueKey = "QueueShard", enableSql = true)],
  durableObjectStorage = (localDisk = "do-storage"),
 )),
 (name = "cron", worker = (
  modules = [(name = "cron.js", bundled = "/workerd/cron.js")], compatibilityDate = "2026-10-01", compatibilityFlags = ["service_binding_extra_handlers"],
  bindings = [(name = "SCHEDULE", durableObjectNamespace = "Schedule"), (name = "widefleet", service = "widefleet"), (name = "CRONS", json = @crons@)],
  durableObjectNamespaces = [(className = "Schedule", uniqueKey = "Schedule", enableSql = true)],
  durableObjectStorage = (localDisk = "do-storage"),
 )),
 (name = "operator", worker = (
  modules = [(name = "operator.js", esModule = embed "operator.js")],
  compatibilityDate = "2026-10-01",
  bindings = [(name = "DATABASE", service = "d1"), @operator@],
 )),
 (name = "r2-blobs", bucket = (path = "r2")),
 (name = "kv-blobs", bucket = (path = "kv")),
 (name = "do-storage", disk = (writable = true, allowDotfiles = true)),
 ],
 sockets = [
  (name = "http", address = "0.0.0.0:8080", http = (forwardedProtoHeader = "X-Forwarded-Proto"), service = "widefleet"),
  (name = "operator", http = (), service = "operator"),
 ],
);

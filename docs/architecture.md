# Architecture

These boundaries matter when changing Widefleet across components. For installation and operation, use the [self-hosting guide](https://widefleet.com/docs/self-hosting/installation); for local verification, use [development and checks](development.md).

```mermaid
flowchart LR
    CLI["CLI and management UI"] --> CP["Control plane"]
    CP --> PG[("Management database")]
    CP --> ART[("Deployment artifacts")]
    AGENT["Deployment agent"] -->|"Poll jobs and report results"| CP
    AGENT -->|"Install and activate"| FLEET["celld fleet"]
    AGENT -->|"Persist routes"| PROXY["Traefik"]
    USER["App users"] --> PROXY
    PROXY -->|"Authenticate"| SSO["App SSO"]
    PROXY -->|"Serve app"| FLEET
    FLEET --> STATE[("Fleet storage and node state")]
```

## Serving apps independently of management

The control plane owns desired configuration and deployment jobs; serving apps use installed state. The agent polls over outgoing HTTPS, so management does not require inbound access to the company network. App requests and runtime restarts must work without the control plane, PostgreSQL or the agent. Proxy, app SSO, runtime and storage remain required.

Resources belong directly to their organization. Each organization has one execution configuration, using either a private celld runtime or Cloudflare; it cannot combine both. Agent replacement must reuse that organization's storage, persistent node state and routes. Neither an agent registration nor an individual node owns these resources. See [execution configuration](../apps/control-plane/src/lib/server/organization-runtime.ts) and [runtime storage](../crates/platform-agent/src/execution.rs).

Each agent-backed organization selects its own runtime release; the Node distribution installs its bundled release for the first app job. A Cloudflare installation has one runtime Worker for all organizations, so app operations record the installation organization's applied runtime and other organizations keep no runtime selection. The Cloudflare Worker therefore does not bundle a runtime release; a Hosted deployment installs it before apps deploy.

App SSO also preserves validated configuration for restart without management. Changes to identity setup must retain this separation; the [SSO restart tests](../apps/control-plane/tests/installation/sso-supervisor.test.ts) exercise it.

Apps run in separate V8 isolates with app-scoped resource bindings. The reference installation uses one managed node and shared storage credentials. Multiple managed nodes and automatic load balancing are not implemented.

## Shared authorization, separate identities

The UI's remote functions and the CLI's HTTP API call shared server operations directly. Resource authorization belongs in those operations so both interfaces apply the same policy. A protected page loader is not sufficient: remote functions are independently callable and must authenticate each request. See [remote request authentication](../apps/control-plane/src/lib/server/remote-support.ts) and [API wiring](../apps/control-plane/src/lib/server/api.ts).

Workspace pages name their organization in the URL, and their remote functions receive that organization as an argument. Tabs of one browser session can show different organizations, and queries are cached by their arguments, so neither may read the organization from the session. The session stores no organization at all: addresses without one, such as `/`, open the member's only organization or the chooser, which fills the choice into the destination's `[organization]` placeholder. API requests name their organization with `X-Widefleet-Organization`. Browsers cannot send that header for images, so workspace pages load app icons from their own address, `/<slug>/apps/<id>/icon`, which the request hook authorizes like the page. See [page authorization](../apps/control-plane/src/lib/server/page-auth.ts).

Management membership and app usage are separate. Signing into a published app must not enroll a management member; management access must not implicitly grant app usage. App access rules also apply to previews through their parent. Keep these boundaries when changing [membership](../apps/control-plane/src/lib/server/organization.ts) or [app access](../apps/control-plane/src/lib/server/app-access.ts); the public [app access reference](https://widefleet.com/docs/reference/app-access) owns the user-facing rules.

Traefik removes client-supplied identity headers and forwards only the identity established by app SSO. App code must not receive login tokens or SSO cookies. Per-app OAuth cookies remain host-scoped. The runtime signs the verified SSO caller for the invoking app, verifies its app and organization at each service boundary, then rebinds it to the target without extending its expiry. AsyncLocalStorage carries this proof per invocation; never store a caller in a worker-global variable or accept a caller object from RPC arguments. The [edge tests](../apps/control-plane/tests/edge/sso.test.ts) verify this boundary across proxy and runtime changes.

Embedded apps cannot use the provider's sign-in page, which refuses to render in frames, or the regular `SameSite=Lax` session. Their embedding page obtains a token from its host, such as Microsoft Teams, and posts it only to the auth host's sign-in page, never to the app frame. The token must be issued to the organization's app sign-in client, so it proves the same identity as a regular sign-in. The resulting session is a separate partitioned cookie: it exists only under the embedding top-level site, expires with the host token and holds no refresh credential, so access is checked again with each new host token. Frame ancestors come from the organization's settings, never from app code. See [embedded sign-in](../packages/auth-proxy/src/embedded.ts).

## Activation is serialized per organization

Apps share celld configuration, so jobs are serialized per organization, not per app or agent. Leases fence stale acknowledgments and retries retain their ordering. Changing [job scheduling](../apps/control-plane/src/lib/server/jobs.ts) requires preserving this constraint even when two jobs target different apps.

An accepted job records intent, not successful activation. The agent prepares and checks candidate snapshots before switching serving state. Runtime changes can affect every published app, including one whose activation has not yet been acknowledged to management. Keep the previous usable state available until those checks pass.

Activation spans object storage, the running node and routing files; it is not a database transaction. The [activation journal](../crates/platform-agent/src/execution.rs) must remain recoverable through agent or runtime interruption. [App access activation](../crates/platform-agent/src/access.rs) additionally probes the proxy before confirming that a rule revision is active. The [deployment suite](../apps/control-plane/tests/runtime/deployment.test.ts) exercises failure and restart recovery.

## Code versions do not own current policy or data

App snapshots are immutable so in-flight requests can finish against the version they started with. A code rollback does not restore database or file contents, or undo current network and app connection permissions. Keep those policies separate from the uploaded code when changing deployment selection.

Previews have independent app resources within the same organization. Long-running Workflows can retain older code and its resource bindings after a newer app version is published; retaining those bindings must not revive old event subscriptions. See [snapshot preparation](../crates/platform-agent/src/execution.rs) and the [Workflow adapter tests](../apps/control-plane/tests/runtime/workflow-adapter.test.ts).

Backend network enforcement lives in the trusted loader outside app code, while browser restrictions depend on response CSP. See [backend egress](../packages/app-runtime/src/egress.ts), [browser policy](../packages/app-runtime/src/csp.ts) and the public [network guide](https://widefleet.com/docs/guides/network).

## Each hosted hostname has one publication authority

Every app request, service call, event and Workflow start first asks which version serves the hostname. On Cloudflare, one [Durable Object per hostname](../packages/app-runtime/src/host-authority.ts) answers, and the control plane commits through the runtime's management entrypoint with the generation it read. celld installations keep the agent's `hosts/` records; both sit behind one [lookup](../packages/app-runtime/src/host-lookup.ts). On Cloudflare, an authority without a record [imports](../packages/app-runtime/src/host-import.ts) the hostname's earlier `hosts/` record once and never reads it again. A lookup of a hostname without one stores nothing.

Workflow schedules run on the alarm of the app's [Workflow catalog](../packages/app-runtime/src/workflow-catalog.ts), which reads them from the serving version. A publication does not reach the catalog by itself, so both publishers call the runtime's `schedule` action after every activation and repeat it until it succeeds: the control plane inside its retried activation step, the agent from its recovery journal. A publisher that skips this call leaves the previous schedule running.

The record keeps the deployment sequence and, after removal, its owner, so an older or delayed publication cannot replace newer code or revive a removed app. A lookup failure is an availability error, never an unpublished app. The runtime caches parsed `versions/` snapshots per isolate, so a snapshot must never change after activation: a change to published content needs a new version.

The JavaScript runtime and agent share the product version. Runtime activation can happen independently, but the package protocol and celld version must match the agent's supported contract. Contract changes require a matching agent release. Before upgrading celld, review the [native runtime pitfalls](runtime-implementation.md).

## MCP search reads a derived index

MCP `search` reads one [service index](../packages/app-runtime/src/service-index.ts) per organization instead of every route, publication and documentation object. Route keys are shared across organizations, so without the index each search would grow with the whole installation.

The index is derived state, never authorization. Every publisher must ask the runtime to refresh a host after its route and publication are committed, including after removal: the [Cloudflare deployment](../apps/control-plane/src/lib/server/cloudflare-deployment.ts), [Cloudflare removal](../apps/control-plane/src/lib/server/cloudflare-removal.ts) and the [agent](../crates/platform-agent/src/main.rs) do. A new write path that changes routes, access or service documentation needs the same refresh. Search rechecks the returned routes, and `describe` and `call` authorize independently, so a missed refresh can only hide a new service or keep stale text until the index is rebuilt.

## Open pages hear of changes

An open app page refreshes when its app changes, whichever client or Workflow made the change. [Database triggers](../apps/control-plane/migrations/0050_app_change_signals.sql) record the apps each write changes; every transaction reads them before it commits and [signals](../apps/control-plane/src/lib/server/app-changes.ts) the apps' pages after. A write outside a transaction signals nothing, so a write to app state that a page shows runs in one. The signal carries no data: pages read the new state through their own queries, which authorize each read and keep their optimistic updates.

On Cloudflare, each app's open pages wait on a [Durable Object](../apps/control-plane/src/change-topic.ts) through hibernating WebSockets; Hyperdrive offers no `LISTEN`. A Node installation runs one control-plane process, which signals its pages directly, so a write from another process, such as a test fixture, signals no page. A page whose signal is lost shows the change with its next one, when its tab returns, or when its stream reconnects within 15 minutes.

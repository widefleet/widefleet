# Architecture

These boundaries matter when changing Widefleet across components. For installation and operation, use the [self-hosting guide](https://widefleet.com/docs/self-hosting/installation); for local verification, use [development and checks](development.md).

```mermaid
flowchart LR
    CLI["CLI and management UI"] --> CP["Control plane"]
    CP --> PG[("Management database")]
    CP --> ART[("Deployment artifacts")]
    FLEET["App runtime replicas"] -->|"Claim jobs and report results"| CP
    USER["App users"] --> PROXY["Traefik or Kubernetes Ingress"]
    PROXY -->|"Serve app"| FLEET
    FLEET -->|"Authenticate"| SSO["App SSO"]
    FLEET --> STATE[("Published apps and shared app data")]
```

## Serving apps independently of management

A published app must survive a control plane restart. Keep the request path
independent of the deployment path. Runtime replicas initiate the connection
to management and claim deployment jobs. App requests go through the proxy
or ingress to a ready runtime. Compose runs one runtime container.

A replacement replica needs the organization's [shared storage](../crates/platform-agent/src/execution.rs)
and sign-in configuration. Company SSO can validate users directly with the
provider. Widefleet sign-in still needs management for new sessions and
membership checks. The [restart test](../apps/control-plane/tests/installation/auth-container.test.ts)
covers the provider path.

Keep runtime upgrades separate from app publication. During a rolling update,
two replicas can serve the same app with different loaders. Each uses the
loader from its own image. Writing a loader version into shared app state
would override the rollout. Cloudflare uses one runtime Worker across
organizations and tracks the installed package separately.

## Shared authorization, separate identities

The UI's remote functions and the CLI's HTTP API call shared server operations directly. Resource authorization belongs in those operations so both interfaces apply the same policy. A protected page loader is not sufficient: remote functions are independently callable and must authenticate each request. See [remote request authentication](../apps/control-plane/src/lib/server/remote-support.ts) and [API wiring](../apps/control-plane/src/lib/server/api.ts).

Workspace pages name their organization in the URL, and their remote functions receive that organization as an argument. Tabs of one browser session can show different organizations, and queries are cached by their arguments, so neither may read the organization from the session. The session stores no organization at all: addresses without one, such as `/`, open the member's only organization or the chooser, which fills the choice into the destination's `[organization]` placeholder. API requests name their organization with `X-Widefleet-Organization`. Browsers cannot send that header for images, so workspace pages load app icons from their own address, `/<slug>/apps/<id>/icon`, which the request hook authorizes like the page. See [page authorization](../apps/control-plane/src/lib/server/page-auth.ts).

Management membership and app usage are separate. Signing into a published app must not enroll a management member; management access must not implicitly grant app usage. App access rules also apply to previews through their parent. Keep these boundaries when changing [membership](../apps/control-plane/src/lib/server/organization.ts) or [app access](../apps/control-plane/src/lib/server/app-access.ts); the public [app access reference](https://widefleet.com/docs/reference/app-access) owns the user-facing rules.

Treat identity headers from the client as untrusted. Only forward the identity verified by app SSO, regardless of which proxy serves the request. App code must not receive login tokens or SSO cookies. Per-app OAuth cookies remain host-scoped. The runtime signs the verified SSO caller for the invoking app, verifies its app and organization at each service boundary, then rebinds it to the target without extending its expiry. AsyncLocalStorage carries this proof per invocation; never store a caller in a worker-global variable or accept a caller object from RPC arguments. The [edge tests](../apps/control-plane/tests/edge/sso.test.ts) verify this boundary across proxy and runtime changes.

Embedded apps cannot use the provider's sign-in page, which refuses to render in frames, or the regular `SameSite=Lax` session. Their embedding page obtains a token from its host, such as Microsoft Teams, and posts it only to the auth host's sign-in page, never to the app frame. The token must be issued to the organization's app sign-in client, so it proves the same identity as a regular sign-in. The resulting session is a separate partitioned cookie: it exists only under the embedding top-level site, expires with the host token and holds no refresh credential, so access is checked again with each new host token. Frame ancestors come from the organization's settings, never from app code. See [embedded sign-in](../packages/auth-proxy/src/embedded.ts).

## Activation is serialized per organization

Two jobs for different apps can still overwrite the same organization's
[activation journal](../crates/platform-agent/src/execution.rs). Keep
[job ordering](../apps/control-plane/src/lib/server/jobs.ts) per organization,
including retries. The lease prevents a late acknowledgment from a previous
attempt from completing the current job.

A replica can disappear between checking a new version, publishing it and
reporting success. Recovery must work on a different replica with only the
shared state. [App access changes](../crates/platform-agent/src/access.rs)
also require a check through the app URL before management reports the rule
as active. See the [deployment tests](../apps/control-plane/tests/runtime/deployment.test.ts).

## Code versions do not own current policy or data

App snapshots are immutable so in-flight requests can finish against the version they started with. A code rollback does not restore database or file contents, or undo current network and app connection permissions. Keep those policies separate from the uploaded code when changing deployment selection.

Previews have independent app resources within the same organization. Long-running Workflows can retain older code and its resource bindings after a newer app version is published. See [snapshot preparation](../crates/platform-agent/src/execution.rs) and the [Workflow adapter tests](../apps/control-plane/tests/runtime/workflow-adapter.test.ts).

Backend network enforcement lives in the trusted loader outside app code, while browser restrictions depend on response CSP. See [backend egress](../packages/app-runtime/src/egress.ts), [browser policy](../packages/app-runtime/src/csp.ts) and the public [network guide](https://widefleet.com/docs/guides/network).

## Workflow schedules follow the serving version

Workflow schedules run on the alarm of the app's [Workflow catalog](../packages/app-runtime/src/workflow-catalog.ts), which reads them from the serving version. A publication does not reach the catalog by itself, so both publishers call the runtime's `schedule` action after every activation and repeat it until it succeeds: the control plane inside its retried activation step, the self-hosted runtime from its recovery journal. A publisher that skips this call leaves the previous schedule running.

## MCP search reads a derived index

MCP `search` reads one [service index](../packages/app-runtime/src/service-index.ts) per organization instead of every route, publication and documentation object. Route keys are shared across organizations, so without the index each search would grow with the whole installation.

The index is derived state, never authorization. Every publisher must ask the runtime to refresh a host after its route and publication are committed, including after removal: the [Cloudflare deployment](../apps/control-plane/src/lib/server/cloudflare-deployment.ts), [Cloudflare removal](../apps/control-plane/src/lib/server/cloudflare-removal.ts) and the [runtime job handler](../crates/platform-agent/src/agent.rs) do. A new write path that changes routes, access or service documentation needs the same refresh. Search rechecks the returned routes, and `describe` and `call` authorize independently, so a missed refresh can only hide a new service or keep stale text until the index is rebuilt.

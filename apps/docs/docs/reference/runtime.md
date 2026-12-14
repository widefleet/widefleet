---
title: Application runtime
description: "How Widefleet runs each app as a separate worker: runtime versions, activation and recovery, D1, R2 and KV support, and the app APIs available today."
lastModified: 2026-12-14
---

The installation's workerd runtime runs apps and previews as separate Dynamic Workers. The installer manages one node. Apps and agents belong directly to an organization with one execution configuration. Registering, disabling or replacing an agent does not change that ownership. A replacement agent reuses the same Docker host, persistent node state, routing directory and runtime storage.

## Versions and updates

The app runtime shares the Widefleet version. `widefleet runtime update VERSION` downloads the runtime package from the matching `vVERSION` GitHub release, verifies its checksum and activates it through the management API. Use the Widefleet release version for `VERSION`; runtime activation remains independent of container updates.

```sh
widefleet login
widefleet runtime status
widefleet runtime update VERSION
widefleet runtime rollback PREVIOUS_VERSION
```

Use the normal login with administrator membership and `platform:read platform:write`. `status` reports the selected version, last acknowledged active version, latest update state and stored versions. Update and rollback wait for the executor's result; `--no-wait` returns after queueing. Failed activation returns a nonzero exit status. Rollback selects an already stored version without downloading it again. A newer submitted update stops an older CLI waiter with an explicit message.

The control plane keeps package bytes in Object Storage and only checksums/version references in PostgreSQL. Published versions are immutable. The installed package, app snapshots and native deployment are persisted in fleet storage. A runtime update has its own organization job and works before any app exists, installing only the requested release. Rollback requires a previously installed release. The first app deployment can initialize the runtime from the release bundled with the control-plane distribution; later control-plane upgrades do not silently change an organization's selected runtime.

If an update returns `409: Runtime versions are immutable`, the installation already stores different bytes under that version. This can happen when a source checkout builds a modified runtime without changing its version, including changes to bundled license notices. Use a matching published platform build or a newly versioned runtime release; do not overwrite stored packages or edit their checksums. `runtime rollback` selects the installation's existing package, not the download from GitHub.

The runtime image bundles workerd 1.20261210.1. Use matching control-plane, agent and CLI releases. The platform checks runtime compatibility before activation.

Runtime 0.2.1 forwards incoming HTTP request cancellation explicitly to the loaded app. If the client disconnects before response headers, the app's `request.signal` is aborted. App code must pass that signal to any downstream requests it wants to cancel, for example `env.SERVICE.fetch(url, { signal: request.signal })`. A timeout after a fetch has returned still needs explicit cancellation of the response body.

## Activation and recovery

App code is selected through immutable snapshots. The loader binds only the app's declared D1, R2, KV, asset and plain-text resources. Equal resource names in different apps resolve to different native resources. Previews belong to the same organization with their own app identity and data. Resources are created only when declared.

The workerd loader can activate new app code and D1, KV and R2 bindings without restarting the shared runtime. The agent checks each candidate before switching the app to its new snapshot. Updating the runtime itself can interrupt requests on the node.

Activation uses a persistent journal. Rejected runtime updates restore the last serving native deployment so a subsequent cold restart uses that version. If an executor is interrupted mid-activation, the next executor recovers the journal before doing new work. For an interrupted update, allow that recovery to complete before deliberately restarting the node. Successfully published apps and ordinary node restarts require neither management nor a running executor; the edge proxy, runtime storage and the configured identity provider remain operational dependencies.

For recurring work on self-hosted installations, use [Workflow schedules](/guides/workflows#run-a-workflow-on-a-schedule).

## Compatibility and current limits

See [runtime compatibility](/reference/runtime-compatibility) for the differences from older celld releases.

| Facility  | Behavior                                                                                                                                                        |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1        | Prepared statements, batch transactions, raw rows and sessions are forwarded. `dump()` is unavailable.                                                          |
| R2        | Bodies, metadata, conditions, ranges and multipart uploads are supported. Customer-provided encryption keys are unsupported.                                    |
| KV        | Text, JSON, bytes, metadata, bulk reads and listing are supported.                                                                                              |
| Telemetry | App HTTP tails provide console logs and exceptions. This channel excludes RPC calls and native distributed traces. See [telemetry](/self-hosting/runtime-logs). |
| Scaling   | One managed node initially; no automatic node provisioning or load balancing. A node failure affects all apps on it.                                            |

[App Workflows](/guides/workflows) require a compatible agent and runtime with Workflow support. Native Durable Object namespaces inside dynamic apps are not part of this app contract. [App services](/guides/app-services) use the same app runtime and resource declarations. The trusted loader enforces [backend network permissions and browser CSP](/guides/network).

## App removal

Deletion queues cleanup for the app and all its previews. Each cleanup removes the route, app references, deployment artifacts, snapshots and safely removable R2 objects; unrelated apps and the shared fleet remain running. D1 and KV data can remain in shared storage. Do not delete files from a running runtime. Provider snapshots/version history and telemetry retention have their own lifecycle.

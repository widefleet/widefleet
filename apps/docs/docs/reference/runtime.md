---
title: Application runtime
description: "How Widefleet runs each app as a separate worker: runtime versions, activation and recovery, D1, R2 and KV support, and the app APIs available today."
lastModified: 2026-12-15
---

Widefleet runs apps and previews as separate Dynamic Workers in workerd. Docker Compose runs one runtime container. Kubernetes can run multiple replicas. Each replica can serve apps and process deployment jobs.

## Versions and updates

Self-hosted installations get workerd and the app loader from the runtime image. Use the matching release images and CLI. Follow the [Compose upgrade instructions](/self-hosting/installation#versions-and-updates) or [Kubernetes rollout instructions](/self-hosting/kubernetes#scale-and-operate). Deploying an app leaves the runtime version unchanged.

Sign in as an administrator and check the versions reported by connected runtimes.

```sh
widefleet login
widefleet runtime status
```

During a rolling update you may see multiple versions. Check Kubernetes for rollout completion. If no version appears, check the runtime logs and the connection to the control plane.

On Cloudflare, administrators can still use `widefleet runtime update VERSION` to install a release package and `widefleet runtime rollback PREVIOUS_VERSION` to select a stored release. Self-hosted installations reject both requests.

The runtime forwards incoming HTTP request cancellation explicitly to the loaded app. If the client disconnects before response headers, the app's `request.signal` is aborted. App code must pass that signal to any downstream requests it wants to cancel, for example `env.SERVICE.fetch(url, { signal: request.signal })`. A timeout after a fetch has returned still needs explicit cancellation of the response body.

## Activation and recovery

App code is selected through immutable snapshots. The loader binds only the app's declared D1, R2, KV, asset and plain-text resources. Equal resource names in different apps resolve to different native resources. Previews belong to the same organization with their own app identity and data. Resources are created only when declared.

The workerd loader can activate new app code and D1, KV and R2 bindings without restarting the shared runtime. The runtime checks each candidate before switching the app to its new snapshot. Updating the runtime itself can interrupt requests on the node.

The runtime records a validated app in shared storage before publishing it. If publication stops midway, the next runtime handling a job can finish it and restore the app's schedules. Published apps can serve requests while management is unavailable as long as the proxy, runtime storage and configured identity provider remain available.

For recurring work on self-hosted installations, use [Workflow schedules](/guides/workflows#run-a-workflow-on-a-schedule).

## Compatibility and current limits

See [runtime compatibility](/reference/runtime-compatibility) for the differences from older celld releases.

| Facility  | Behavior                                                                                                                                                        |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1        | Prepared statements, batch transactions, raw rows and sessions are forwarded. `dump()` is unavailable.                                                          |
| R2        | Bodies, metadata, conditions, ranges and multipart uploads are supported. Customer-provided encryption keys are unsupported.                                    |
| KV        | Text, JSON, bytes, metadata, bulk reads and listing are supported.                                                                                              |
| Telemetry | App HTTP tails provide console logs and exceptions. This channel excludes RPC calls and native distributed traces. See [telemetry](/self-hosting/runtime-logs). |
| Scaling   | One runtime on Compose. Set `runtimeReplicas` on Kubernetes to distribute traffic across multiple pods.                                                         |

[App Workflows](/guides/workflows) run in the app runtime. Native Durable Object namespaces inside dynamic apps are not part of this app contract. [App services](/guides/app-services) use the same app runtime and resource declarations. The trusted loader enforces [backend network permissions and browser CSP](/guides/network).

## App removal

Deletion queues cleanup for the app and all its previews. Each cleanup removes the route, app references, deployment artifacts, snapshots and safely removable R2 objects; unrelated apps and the shared fleet remain running. D1 and KV data can remain in shared storage. Do not delete files from a running runtime. Provider snapshots/version history and telemetry retention have their own lifecycle.

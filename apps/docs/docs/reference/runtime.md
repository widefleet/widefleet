---
title: Application runtime
description: "How Widefleet runs each app as a separate worker: runtime versions, activation and recovery, D1, R2 and KV support, and the app APIs available today."
lastModified: 2026-12-28
---

Self-hosted Widefleet runs apps and previews as separate Workers on `workerd`.
The runtime image serves apps and processes deployments. [Kubernetes](/self-hosting/kubernetes#scale-and-operate)
can run multiple replicas that share the same [persistent storage](/self-hosting/storage).

## Versions and updates

Sign in as an installation administrator and check the runtime version.

```sh
widefleet login
widefleet runtime status
```

For self-hosted installations, the container image determines the runtime version.
Follow the upgrade instructions for [Docker Compose](/self-hosting/maintenance#update-widefleet),
[Helm](/self-hosting/kubernetes#upgrade-a-helm-installation) or
[your cloud installer](/self-hosting/cloud#availability-and-upgrades).
After the update, run `widefleet runtime status` again. The active version
appears when the connected replicas all report the same version.

Only installations using Cloudflare Workers support separate runtime package
updates. On those installations, `widefleet runtime update VERSION` activates
a release and `widefleet runtime rollback PREVIOUS_VERSION` restores a
previously installed package.

## Activation and recovery

Apps and previews have their own D1 databases, R2 buckets and KV namespaces.
[Rolling back an app](/guides/deployments#roll-back-code) restores its code
and keeps the current data. Use the [deployment history and events](/guides/deployments#inspect-a-failure)
to check activation.

## Compatibility and current limits

See [runtime compatibility](/reference/runtime-compatibility) for supported
bindings and entrypoints, [network permissions](/guides/network) for outbound
requests and [runtime logs](/self-hosting/runtime-logs) for log coverage.

## App removal

Deleting an app also schedules cleanup of all its previews. Deleting a
preview leaves its parent and other previews intact. The runtime removes
the app’s route, deployment versions, secrets and app-owned R2 objects.
Provider backups and object version history
follow your storage retention settings.

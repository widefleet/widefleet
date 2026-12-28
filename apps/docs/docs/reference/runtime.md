---
title: Application runtime
description: Check the runtime version, verify an app deployment and restore a previous version of an app.
lastModified: 2026-12-28
---

Widefleet runs your app as a Worker and gives it an HTTPS address. Each
[preview](/reference/previews) has its own address and data, so you can test
changes while your team keeps using the published app.

On a self-hosted installation, the runtime containers run your code with
[workerd](https://github.com/cloudflare/workerd). Replicas serve the same apps
and share persistent storage. Store data that needs to survive a restart in
[D1, R2 or KV bindings](/reference/configuration).

## Versions and updates

Sign in as an administrator and check the connected runtime.

```sh
widefleet login
widefleet runtime status
```

On a self-hosted installation, the active version appears when all connected
replicas use the same image. During a rolling update you may see multiple
versions. If none are connected, check the [runtime logs](/self-hosting/maintenance#check-service-logs).

Update the runtime with the rest of the installation. Follow the guide for
[Docker Compose](/self-hosting/maintenance#update-widefleet),
[Helm](/self-hosting/kubernetes#upgrade-a-helm-installation) or
[a cloud installer](/self-hosting/cloud#availability-and-upgrades).

For installations using Cloudflare Workers, administrators can select a release
with `widefleet runtime update VERSION` or return to a previously installed
version with `widefleet runtime rollback PREVIOUS_VERSION`. Check the active
version with `widefleet runtime status` after the change.

## Activation and recovery

Open the app URL and try the action you changed. If an update breaks a
workflow, [inspect the deployment history](/guides/deployments#inspect-a-failure)
to find the last working version. You can [restore its code](/guides/deployments#roll-back-code)
while keeping the current database, files and access rules.

## Compatibility and current limits

Check [runtime compatibility](/reference/runtime-compatibility) when bringing
an existing Worker or Node.js package to Widefleet. Use
[network permissions](/guides/network) to allow external requests and
[app services](/guides/app-services) to call another Widefleet app.

## App removal

Use `widefleet delete APP_UUID --yes` to remove an app and its previews.
To retire a single preview, use its own UUID. Check the ID with
`widefleet apps` and [back up](/self-hosting/maintenance#back-up-and-restore)
any data you need to keep before deleting the original app.

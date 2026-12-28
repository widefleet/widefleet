---
title: Application runtime
description: Check and update the version of the runtime that serves your apps, and remove apps and previews.
lastModified: 2026-12-28
---

Widefleet runs each app and [preview](/reference/previews) as its own Worker with an
HTTPS address. See [runtime compatibility](/reference/runtime-compatibility) before you
bring an existing Worker or Node.js package. On a self-hosted installation, you can
[add runtime replicas](/self-hosting/kubernetes#scale-and-operate) that serve the same
apps from shared [storage](/self-hosting/storage).

## Versions and updates

Sign in as an administrator and check the connected runtime.

```sh
widefleet login
widefleet runtime status
```

On a self-hosted installation, the active version appears once all replicas run the
same image. During a rolling update, you see each version. If the list is empty, check
the [runtime logs](/self-hosting/maintenance#check-service-logs).

Update the runtime with the rest of the installation. Follow the guide for
[Docker Compose](/self-hosting/maintenance#update-widefleet),
[Helm](/self-hosting/kubernetes#upgrade-a-helm-installation) or
[a cloud installer](/self-hosting/cloud#availability-and-upgrades).

For installations using Cloudflare Workers, administrators can select a release
with `widefleet runtime update VERSION` or return to a previously installed
version with `widefleet runtime rollback PREVIOUS_VERSION`. Check the active
version with `widefleet runtime status` after the change.

## App removal

Use `widefleet delete APP_UUID --yes` to remove an app and its previews.
To retire a single preview, use its own UUID. Check the ID with
`widefleet apps` and [back up](/self-hosting/maintenance#back-up-and-restore)
any data you need to keep before deleting the original app.

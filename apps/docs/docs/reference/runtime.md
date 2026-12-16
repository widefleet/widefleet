---
title: Application runtime
description: See how Widefleet activates a deployment, keeps app data separate and handles runtime updates.
lastModified: 2026-12-16
---

Each app and preview runs in its own Worker. For example, you can test changes
in a preview that uses the same `DB` binding name as the main app. The preview
has its own database, so your test writes stay in the preview.

## Activation and recovery

When you run `widefleet deploy`, Widefleet checks that the new version loads
with its configured resources and permissions before sending it traffic.
If a check fails, the current version keeps serving requests. Use
[deployment events](/guides/deployments#inspect-a-failure) to find the step that needs attention.

If a problem appears after activation, you can [roll back the code](/guides/deployments#roll-back-code).
For example, rolling back a purchase request form keeps requests submitted with
the new version. Check that the earlier code can read the current database
schema before you switch back.

On self-hosted installations, you can deploy code and add D1, KV or R2 bindings
without restarting the runtime. Replicas share the published version and its
data. If a pod stops after validation, another replica can finish publishing
the app and restore its [Workflow schedules](/guides/workflows#run-a-workflow-on-a-schedule).

Published apps serve requests directly through the runtime. During a control plane
restart, the runtime continues to serve published versions. See
[membership checks](/reference/app-access#when-membership-changes-take-effect)
for how sign-in works during maintenance.

## Versions and updates

Deploy apps and update the runtime independently. As an administrator, sign in
to your installation and check which runtime versions are connected.

```sh
widefleet login
widefleet runtime status
```

| Installation                                                      | How to update                                                                                                                            |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| [Docker Compose](/self-hosting/installation#versions-and-updates) | Replace the runtime container using the images from your release.                                                                        |
| [Kubernetes](/self-hosting/kubernetes#scale-and-operate)          | Apply the chart and image references with Helm. You may see two versions during a rolling update.                                        |
| Cloudflare                                                        | Run `widefleet runtime update VERSION` to install a package or `widefleet runtime rollback PREVIOUS_VERSION` to select a stored version. |

If no version appears, check the runtime logs and the connection to the control plane.

## App removal

Deleting an app also deletes its previews. Widefleet removes the routes, deployment
files and published versions, and cleans up the app's R2 objects. Other apps
keep running.

For data retention planning, account for D1 and KV data that can remain in
shared storage. Manage backups, object version history and log retention
separately. Keep the live storage files intact while the runtime is running.

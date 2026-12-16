---
title: Previews
description: Preview names, flags, isolation, DNS and cleanup.
lastModified: 2026-12-16
---

Run these commands from an existing app project:

```sh
# Preview changes on a work branch.
git switch -c review
widefleet preview

# Choose a name when source storage is disabled or unavailable.
widefleet preview --name review
```

For an app at `notes.apps.example.com`, the preview opens at `review-notes.apps.example.com`. Widefleet finds the original app using `name` in `wrangler.jsonc` and your selected platform URL. To preview a different registered app, pass `--app NAME_OR_UUID`.

The CLI builds locally, creates or updates the preview, waits for activation and prints the URL. If the build fails, fix the error and rerun `widefleet preview`. If a name is taken by another app, choose a different name.

## Names and repeated deployments

Explicit names contain 1–48 lowercase letters, digits or internal hyphens. Git branch names are converted to lowercase DNS labels; changed names receive a hash suffix so branches such as `feature/login` and `feature-login` remain distinct. Without source storage, a detached checkout or a project without Git needs an explicit `--name`.

Deploying to the same preview preserves its app ID, data and deployment history.

When Widefleet saves source code, each preview uses its own work branch in the
app's repository. The branch also determines the preview name; `--name` cannot
override it. Use a branch other than `main`, which belongs to the main app.

Switching branches selects that branch's preview. To update an existing preview
with `widefleet deploy PREVIEW_ID`, check out its branch first. For a CI checkout
without a local branch, pass `--source-branch BRANCH`.
See [source code](/guides/source-code) for saving and recovering preview code.

Manage access groups on the original app with `widefleet access set --group GROUP_ID`. Its previews inherit the rule and all later changes automatically. See [app access](/reference/app-access).

Previews start with their own empty D1, R2 and KV resources. Plain-text variables and resource declarations come from the project configuration being deployed. Configure network permissions and app connections separately for the preview's own app ID when needed.

## Organization addresses

If your organization has a hostname suffix such as `acme`, Widefleet includes it in app and preview URLs. Renaming the organization keeps those addresses stable.

| App                           | Preview named `review`               |
| ----------------------------- | ------------------------------------ |
| `notes.apps.example.com`      | `review-notes.apps.example.com`      |
| `notes-acme.apps.example.com` | `review-notes-acme.apps.example.com` |

Use the URL printed by the CLI. If the part before `.apps.example.com` exceeds 63 characters, choose a shorter preview name.

## Flags and cleanup

`--config PATH`, `--no-wait` and `--json` have the same meaning as with `widefleet deploy`. JSON output includes the preview's `appId`, deployment status and URL. Build and progress logs go to stderr. With `--no-wait`, the result reports the queued deployment; activation follows asynchronously.

```sh
widefleet preview --json
widefleet history PREVIEW_UUID
widefleet delete PREVIEW_UUID --yes
```

Deleting a preview keeps the main app and its other previews intact. Deleting the main app removes its previews too. See [app removal](/reference/runtime#app-removal) for data retention.

## DNS, HTTPS and upgrades

A single wildcard such as `*.apps.example.com` covers the app and its previews.

When moving an installation, keep DNS and certificate coverage for any existing nested addresses such as `review.notes.apps.example.com`. The [Cloudflare ACME overlay](/self-hosting/external-services#automatic-https-with-cloudflare) requests the extra wildcard automatically. For a supplied certificate, include `*.notes.apps.example.com`.

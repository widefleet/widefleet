---
title: Previews
description: Publish a test version of your app, check what it shares with the main app and remove it after review.
lastModified: 2026-12-16
---

A preview lets colleagues try changes at a separate URL. For example, a
`review` preview of `notes.apps.example.com` opens at `review-notes.apps.example.com`.
You can save test notes there without changing the main app's notes.

From an existing app project, switch to a work branch and publish it.

```sh
git switch -c review
widefleet preview
```

If you already have a work branch, run only `widefleet preview`. Open the URL
the CLI prints after activation. Run the command again on the same branch
to update the preview and keep its data.

## What the preview shares

| Setting                            | What to expect                                                                                                                         |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Who can open it                    | The [original app's access rules](/reference/app-access) apply to all its previews.                                                    |
| D1, R2 and KV                      | The first deployment starts with empty resources. Apply [migrations](/guides/migrations) to the preview's app ID if it needs a schema. |
| Plain-text variables and bindings  | The preview uses the configuration from your work branch.                                                                              |
| Network access and app connections | Configure these on the preview before testing integrations.                                                                            |

Check the preview ID before granting access to external systems. Separate
preview storage does not isolate writes to an external API you connect.

## Names and repeated deployments

Explicit names contain 1–48 lowercase letters, digits or internal hyphens. Git branch names are converted to lowercase DNS labels; changed names receive a hash suffix so branches such as `feature/login` and `feature-login` remain distinct. Without source storage, a detached checkout or a project without Git needs an explicit `--name`.

The project name in `wrangler.jsonc` selects the original app. To select a different
app, pass `--app NAME_OR_UUID`. If source storage is off, you can choose a name
with `widefleet preview --name review`.

When Widefleet saves source code, each preview uses its own work branch in the
app's repository. The branch also determines the preview name; `--name` cannot
override it. Use a branch other than `main`, which belongs to the main app.

Switching branches selects that branch's preview. To update an existing preview
with `widefleet deploy PREVIEW_ID`, check out its branch first. For a CI checkout
without a local branch, pass `--source-branch BRANCH`.
See [source code](/guides/source-code) for saving and recovering preview code.

## Organization addresses

If your organization has a hostname suffix such as `acme`, Widefleet includes it in app and preview URLs. Renaming the organization keeps those addresses stable.

| App                           | Preview named `review`               |
| ----------------------------- | ------------------------------------ |
| `notes.apps.example.com`      | `review-notes.apps.example.com`      |
| `notes-acme.apps.example.com` | `review-notes-acme.apps.example.com` |

Use the URL printed by the CLI. If the part before `.apps.example.com` exceeds 63 characters, choose a shorter preview name.

## Flags and cleanup

`--config PATH`, `--no-wait` and `--json` have the same meaning as with `widefleet deploy`. JSON output includes the preview's `appId`, deployment status and URL. Build and progress logs go to stderr. With `--no-wait`, the result reports the queued deployment; activation follows asynchronously.

Use the preview's `appId` from `widefleet preview --json`. Check the history
before removing it.

```sh
widefleet history PREVIEW_UUID
```

When the review is complete, verify the ID belongs to the preview and run
`widefleet delete PREVIEW_UUID --yes`. Its source branch stays in the app repository if you use source storage. Deleting a preview keeps the main app and its other
previews intact. Deleting the main app removes its previews too.

## DNS and HTTPS

The same wildcard, such as `*.apps.example.com`, covers the main app and its previews. Keep DNS and certificate coverage for any additional hostnames already in use.

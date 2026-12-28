---
title: App previews and test data
sidebar:
  label: Previews
description: Publish a test version of your app, check what it shares with the main app and remove it after review.
lastModified: 2026-12-28
---

A preview lets colleagues try changes at a separate URL. For example, a
`review` preview of `notes.apps.example.com` opens at `review-notes.apps.example.com`.

From an existing app project, create a branch and publish the preview.

```sh
git switch -c review
widefleet preview
```

If you already have a work branch, run only `widefleet preview`. Open the URL
the CLI prints after activation. Run the command again on the same branch
to update the preview and keep its data.

## What the preview shares

| Setting                            | What to expect                                                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Who can open it                    | The [original app's access rules](/reference/app-access) apply to all its previews.                                 |
| D1, R2 and KV                      | Each preview has its own data. Apply [migrations](/guides/migrations) to the preview's app ID if it needs a schema. |
| Plain-text variables and bindings  | The preview uses the configuration from your work branch.                                                           |
| Network access and app connections | Configure these on the preview before testing integrations.                                                         |

## Names and repeated deployments

Widefleet names the preview after your Git branch. Names such as `feature/login` are adapted for the URL and get a short suffix that keeps them unique. Your own names can have 1–48 lowercase letters, digits and hyphens between them.

The project name in `wrangler.jsonc` selects the original app. To select a different
app, pass `--app NAME_OR_UUID`. If source storage is off, you can choose a name
with `widefleet preview --name review`.

When Widefleet saves source code, each preview uses its own work branch in the
app's repository, and the branch determines the preview name. Use a branch other
than `main`, which belongs to the main app.

Switching branches selects that branch's preview. To update an existing preview
with `widefleet deploy PREVIEW_ID`, check out its branch first. For a CI checkout
without a local branch, pass `--source-branch BRANCH`.
See [source code](/guides/source-code) for saving and recovering preview code.

## Organization addresses

If your organization has a hostname suffix such as `acme`, Widefleet includes it in app
and preview URLs, for example `review-notes-acme.apps.example.com`. Renaming the
organization keeps those addresses stable.

Use the URL printed by the CLI. If the part before `.apps.example.com` exceeds 63 characters, choose a shorter preview name.

## Flags and cleanup

`--config PATH`, `--no-wait` and `--json` have the same meaning as with `widefleet deploy`. JSON output includes the preview's `appId`, deployment status and URL. Build and progress logs go to stderr. With `--no-wait`, the command returns as soon as the deployment is queued.

When the review is complete, run `widefleet delete PREVIEW_UUID --yes` with the
preview's `appId`. The main app, its other previews and the saved source branch stay
in place. Deleting the main app removes its previews too.

## DNS and HTTPS

One wildcard DNS record and certificate, such as `*.apps.example.com`, covers your apps and all their previews. The [Cloudflare overlay](/self-hosting/external-services#automatic-https-with-cloudflare) can request the certificate for you.

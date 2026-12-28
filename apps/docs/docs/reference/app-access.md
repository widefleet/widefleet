---
title: App access
description: Choose who can open an app and its previews, check what AI assistants can read and verify when membership changes take effect.
lastModified: 2026-12-28
---

**By default, everyone who can sign in to your organization can open a new app.**
To share an expenses app with Finance and one reviewer, the app owner or an
organization administrator selects both under **Access → App access → Allowed
people and groups** on the original app.

| Who you select    | Who can open the app and its previews              |
| ----------------- | -------------------------------------------------- |
| Individual people | Those people                                       |
| Groups            | Members of any selected group                      |
| People and groups | The named people and members of any selected group |
| Clear the list    | Everyone who can sign in to your organization      |

Sign-in is required for pages, files and service calls. Permission to manage
an app does not by itself let someone open it. Members can use
[company sign-in or a passkey](/guides/members#opening-published-apps).
Apps can identify a member by user ID and receive their email address once verified.

## What can an AI assistant read?

When you call a service through [MCP](/guides/mcp#use-app-services), Widefleet
checks your app access and tells the service who you are. **The app decides
which records you can read.** For example, two reviewers can open the same
expenses app and each see only the claims assigned to them.

To enforce that rule, [check the reviewer in the app](/guides/app-services#check-access-to-a-record)
for each request. Use the same check for the web page and the service method.
A service can also [ask you to confirm an action](/guides/app-services#ask-the-user-before-continuing)
before it approves a claim. Only you can answer that prompt.

## People

Search by name or email in the UI, or use `widefleet people search` with a
search term to find a person's ID. A personal grant identifies the account
at its sign-in provider. If you change providers, review the named people and
add their accounts at the new provider.

## Group IDs

A rule stores each group under the ID sign-in reports for it:

- **Microsoft Entra:** the group's object ID. Members of nested groups count.
- **Google Workspace:** the group's primary email address. Only direct members
  count, and they need permission to view the group's membership list. Update
  the rule if the address changes.
- **Other OpenID Connect providers:** the configured group claim value.

IDs containing commas or control characters are not supported.

## Previews

Change access on the original app. Existing and future previews inherit its
rules, even if a different person manages the preview. [Preview data and
network permissions](/reference/previews) are separate.

## CLI

Run `widefleet access` in the original app project to inspect the current
rule. From another directory, use `widefleet access show --app inventory`
with the app name or ID. Use `--config PATH` for a different project file.

**`set` replaces the full list of people and groups.** Include every entry
you want to keep. For example, to allow Finance and one reviewer, find the
IDs and substitute them below. Repeat either flag for additional entries.

```sh
widefleet groups search "Finance"
widefleet people search "reviewer@example.com"
```

```sh
widefleet access set --group GROUP_ID --person PERSON_ID
widefleet access
```

To open the app to everyone in the organization, use
`widefleet access set --all-authenticated` on its own. This still requires sign-in.

The CLI waits for activation on the app and its published previews. Use
`--no-wait` to return after saving and `widefleet access --json` to check each
address later. If someone else changed the rule, read it again before submitting
a replacement. The default CLI scopes are sufficient for owners and administrators.

## Activation and failures

Check the status on the original app and each preview. Use **Refresh status**
to see the latest result.

| Status                                        | What it means                                                   |
| --------------------------------------------- | --------------------------------------------------------------- |
| **Saved · applies from the first deployment** | Widefleet will apply these rules when you first deploy the app. |
| **Activation pending**                        | Widefleet is applying the rules to this address.                |
| **Active**                                    | The runtime has confirmed the rules for this address.           |

If activation fails, check the reported error and save the rules again.
Each preview updates independently. Code deployments and rollbacks keep the current
access rules.

## When membership changes take effect

An active app access rule applies to subsequent requests, including requests
from people already signed in. Established connections continue under their
earlier authorization.

Directory membership is checked on the first request after the access token
or ID token expires, whichever comes first. This happens during an active
app session.

| Sign-in method                | Membership checked                                                  | Check interval                                           |
| ----------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------- |
| Widefleet                     | Current organization membership                                     | First request after the five-minute access token expires |
| Microsoft Entra               | Current Graph memberships, including nested groups                  | First request after provider-token expiry                |
| Google Workspace              | Visible direct memberships, when group scope is enabled and granted | First request after provider-token expiry                |
| Other OpenID Connect provider | Groups in the newly verified ID token                               | First request after provider-token expiry                |

Company providers control their token lifetimes and how quickly directory
changes become visible. Allow for both when checking access removal. To verify
new sign-in behavior immediately, use a fresh browser profile.

If a required provider check fails temporarily, requests needing that check
receive `503`. The login is retained so the user can retry when the provider
recovers. A user outside the allowed people and groups receives `403`.
If the provider requires authentication again, browser requests return to
sign-in.

## API

Read `GET /api/v1/apps/{appId}/access` for the current rule, revision,
inheritance and activation status of each address. Reading requires
management access. An owner or administrator can send
`PATCH /api/v1/apps/{appId}/access` on the original app with the revision from
the read. For example, to replace both lists at revision 3, send this body
with the IDs from your directory.

```json
{ "groups": ["finance-group-id"], "people": [{ "subject": "reviewer-id" }], "revision": 3 }
```

Omitting `people` preserves the existing personal grants. An empty `people`
array clears them. Pass both lists empty to allow all authenticated users.
A concurrent edit returns `409`. Read the rule again and review the change
before retrying. Updates on a preview return `403`.

## Verify an access change

Wait for **Active** on the app and its previews. Use separate browser profiles
and test accounts to check both the app and its data.

1. Sign in as a member of Finance. Open the app and the preview.
2. Sign in as the individual reviewer. Both addresses should open even if the
   reviewer is outside Finance.
3. Sign in as someone outside both lists. Opening either URL should return
   `403`. If it opens, check for another allowed group, a personal grant or a
   [pending membership check](#when-membership-changes-take-effect).

For an app with private records, also [test the same record as two reviewers](/guides/app-services#check-access-to-a-record)
in the browser and through MCP.

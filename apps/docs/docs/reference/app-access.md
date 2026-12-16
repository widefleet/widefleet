---
title: App access
description: Control who can open an app and its previews, verify an access change and check when new memberships take effect.
lastModified: 2026-12-16
---

An app owner or organization administrator can choose **Access → App access**
on the original app. Under **Allowed people and groups**, add a person or
group to limit who can use the app.

| Who you select    | Who can use the app and its previews               |
| ----------------- | -------------------------------------------------- |
| Nobody            | Everyone who can sign in to your organization      |
| Individual people | Those people                                       |
| Groups            | Members of any selected group                      |
| People and groups | The named people and members of any selected group |

Sign-in is always required. The same rules protect app files and service
methods, including calls through [MCP](/guides/mcp). Permission to manage
an app does not give someone access to its data.

For example, a Finance group and an individual reviewer can open an expenses
app. The app still decides which expenses each person may approve.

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

If activation fails, check the reported error and save the rules again. Each
preview updates independently. Code deployments and rollbacks keep the current
access rules.

Widefleet checks access before serving app pages and static files. It filters
identity headers and keeps SSO cookies and tokens private. Check permissions
for individual records and actions in your app. For calls between apps, see
[app services](/guides/app-services#user-identity).

## When membership changes take effect

An active app access rule applies to subsequent requests, including requests
from people already signed in. Established connections continue under their
earlier authorization.

Changes to a person's directory membership take effect at the next automatic
membership check. The first app request after the provider's access token or
ID token expires triggers that check; the earlier expiry applies. The seven-day
app session does not mean that permissions are kept for seven days.

| Sign-in method                | Membership checked                                                  | Check interval                                           |
| ----------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------- |
| Widefleet                     | Current organization membership                                     | First request after the five-minute access token expires |
| Microsoft Entra               | Current Graph memberships, including nested groups                  | First request after provider-token expiry                |
| Google Workspace              | Visible direct memberships, when group scope is enabled and granted | First request after provider-token expiry                |
| Other OpenID Connect provider | Groups in the newly verified ID token                               | First request after provider-token expiry                |

Company providers control their token lifetimes and how quickly directory
changes become visible. Allow for both when checking access removal. To verify
new sign-in behavior immediately, use a fresh browser profile; an existing app
login may still have earlier permissions until its next check.

If a required provider check fails temporarily, requests needing that check
receive `503`. The login is retained so the user can retry when the provider
recovers. A user outside the allowed people and groups receives `403`.
If the provider requires authentication again, browser requests return to
sign-in.

With company SSO, apps check sign-in and membership directly with your provider, including during control plane restarts. With Widefleet sign-in, the control plane handles new logins and membership checks. Previously verified access stays valid until the provider token expires.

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
to test an allowed account and one outside both lists. The first should open
the app. The second should receive `403`. If a person still has access, check
for an individual grant, membership in another allowed group or a
[pending membership check](#when-membership-changes-take-effect).

If activation fails, check the runtime and proxy logs. Widefleet verifies
the change through the app URL.

- With Compose, set `PLATFORM_PROXY_URL` on the runtime if the private proxy uses
  an address other than `https://app-platform-proxy:8443`.
- With Kubernetes, check that each runtime pod can reach the app's HTTPS hostname.

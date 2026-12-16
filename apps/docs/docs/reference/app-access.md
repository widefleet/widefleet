---
title: App access
description: Group rules, permissions, activation and the app access API.
lastModified: 2026-12-16
---

Open an app in management and choose **Access → App access** to select which company
groups may open it. App owners and organization administrators can change these
rules. Management collaborators can inspect them but cannot change them.
Management permissions do not bypass the running app's access rules.

The same rules apply to [MCP clients](/guides/mcp): everyone who may open an app
can use its published service methods.

Without a company IdP, Widefleet admits verified organization members and supplies no
company group claims; use an empty group list for that mode. With company SSO, the
app IdP registration determines who can authenticate. See [published app sign-in](/guides/members#opening-published-apps)
for the sign-in experience and [membership checks](#when-membership-changes-take-effect) for access changes.

Each original app has one group list shared automatically with all its previews.
A user needs membership in **any one** listed group. An empty
list allows every user admitted by the organization's sign-in configuration; it never
enables anonymous access. [Choose who can open it](/guides/applications#choose-who-can-open-it)
shows how to select groups.

## Group IDs

A rule stores each group under the ID sign-in reports for it:

- **Microsoft Entra:** the group's object ID. Members of nested groups count.
- **Google Workspace:** the group's primary email address. Only direct members
  count, and they need permission to view the group's membership list. Update
  the rule if the address changes.
- **Other OpenID Connect providers:** the configured group claim value.

IDs containing commas or control characters are not supported.

## Previews

Previews inherit the original app's group list and cannot override it, even
when the preview has a different owner. Changes update existing previews as well
as newly created ones. The lists start empty for existing apps during upgrade.
Deleting an original app also requests deletion of all its previews. Their
existing access rules remain in place until the runtime removes them.

## CLI

Use the ordinary platform login to manage access from an app project:

```sh
widefleet access
widefleet access set --group GROUP_ID --group OTHER_GROUP_ID
widefleet access show --app inventory
widefleet access set --all-authenticated
```

With a connected directory, `widefleet groups search "Finance"` returns group IDs.
Google groups also work by address, for example
`widefleet access set --group finance@example.com`.

`set` replaces the complete list. Every existing and future preview inherits the
same rule automatically. An empty command
is rejected: use `--all-authenticated` to explicitly remove the group restriction
while retaining sign-in. Group IDs and `--all-authenticated` are mutually exclusive.

The app is resolved from `name` in `wrangler.jsonc`, or from `--app NAME_OR_UUID`.
`--config PATH` selects another project file. The CLI reads the current revision
before writing and reports a concurrent edit instead of retrying an overwrite.
Writing on a preview is rejected with a reference to its original app.

Changes wait for the app and its published previews to activate. Apps without a
deployment report `saved` without waiting for publication. `--no-wait` returns
after saving, while activation continues asynchronously. Failed activation on the app or a
preview exits nonzero, as does a newer policy superseding the waiting command.
`show` displays the app's groups, inheritance and each preview's activation status.
`--json` returns the complete API state; redirected output is JSON by default.
The default login scopes `platform:read platform:write` are sufficient, subject
to the same owner or administrator permissions as the management UI.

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

An activated app access rule applies to subsequent requests, including requests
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
recovers. A user who no longer matches the app's group rules receives `403`.
If the provider requires authentication again, browser requests return to
sign-in.

With company SSO, apps check sign-in and membership directly with your provider, including during control plane restarts. With Widefleet sign-in, the control plane handles new logins and membership checks. Previously verified access stays valid until the provider token expires.

## API

`GET /api/v1/apps/{appId}/access` returns desired groups, revision,
applied revision, activation state, inheritance and preview status. Management
read authorization is required.

`PATCH /api/v1/apps/{appId}/access` accepts:

```json
{ "groups": ["company-group-id"], "revision": 0 }
```

Change rules on the original app. Supply the revision returned by GET;
concurrent edits return `409` rather than overwriting newer rules. An empty
`groups` array removes the group restriction. Writes require management write
authorization and the original app's owner or an administrator. Preview writes
return `403`.

## Installation and verification

After changing a group rule, wait for **Active**. Check both who can enter
the app and what each person can do inside it.

For example, suppose employees can see only their own purchase requests.
Use fictional requests and separate browser profiles for these checks.

1. Sign in as an employee in an allowed group. Create a request and copy its URL.
2. Sign in as another employee in the same group. The app should open, but
   the first employee's request should stay private even through the direct URL.
3. Sign in as someone outside every allowed group. Widefleet should deny
   access to the app.

If step 2 fails, check the app's server-side authorization for that record.
If step 3 fails, check the allowed groups and [membership updates](#when-membership-changes-take-effect).

If activation fails, check the runtime and proxy logs. Widefleet verifies
the change through the app URL.

- With Compose, set `PLATFORM_PROXY_URL` on the runtime if the private proxy uses
  an address other than `https://app-platform-proxy:8443`.
- With Kubernetes, check that each runtime pod can reach the app's HTTPS hostname.

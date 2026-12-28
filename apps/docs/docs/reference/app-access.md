---
title: App access
description: Access for people and groups, activation and the app access API.
lastModified: 2026-12-28
---

Open an app in management and choose **Access → App access** to select which people
and groups may open it. App owners and organization administrators can change these
rules. Management collaborators can inspect them but cannot change them.
Management permissions do not bypass the running app's access rules.

The same rules apply to [MCP clients](/guides/mcp): everyone who may open an app
can use its published service methods.

With Widefleet sign-in, organization members can open permitted apps before
verifying their email address. With company SSO, the app IdP registration
determines who can authenticate. See [published app sign-in](/guides/members#opening-published-apps)
and [membership checks](#when-membership-changes-take-effect).

An app and its previews share the same [access rules](/guides/applications#choose-who-can-open-it).
People can open the app if listed individually or through any selected group.
When both lists are empty, everyone who can sign in to the organization can open it.

## Group IDs

A rule stores each group under the ID sign-in reports for it:

- **Microsoft Entra:** the group's object ID. Members of nested groups count.
- **Google Workspace:** the group's primary email address. Only direct members
  count, and they need permission to view the group's membership list. Update
  the rule if the address changes.
- **Other OpenID Connect providers:** the configured group claim value.

IDs containing commas or control characters are not supported.

## Previews

Previews inherit the original app's people and groups and cannot override it, even
when the preview has a different owner. Changes update existing previews as well
as newly created ones. Deleting the original app also deletes its previews.

## CLI

Use the ordinary platform login to manage access from an app project:

```sh
widefleet access
widefleet access show --app inventory
```

With a connected directory, `widefleet groups search "Finance"` returns group IDs.
For Google groups, use the primary address, such as `finance@example.com`.

Use `widefleet people search "Anna"` to find a person's ID.
`widefleet access set --person PERSON_ID --group GROUP_ID` replaces **both**
lists. Repeat each option for every entry you want to keep. To clear both
lists and allow everyone signed in to the organization, run
`widefleet access set --all-authenticated` on its own.

The app is resolved from `name` in `wrangler.jsonc`, or from `--app NAME_OR_UUID`.
`--config PATH` selects another project file. The CLI reads the current revision
before writing and reports a concurrent edit instead of retrying an overwrite.
Writing on a preview is rejected with a reference to its original app.

Changes wait for the app and its published previews to activate. Apps without a
deployment report `saved` without waiting for publication. `--no-wait` returns
after saving, while activation continues asynchronously. Failed activation on the app or a
preview exits nonzero, as does a newer policy superseding the waiting command.
`show` displays the app's people, groups, inheritance and each preview's activation status.
`--json` returns the complete API state; redirected output is JSON by default.
The default login scopes `platform:read platform:write` are sufficient, subject
to the same owner or administrator permissions as the management UI.

## Activation and failures

**Saved · applies from the first deployment**
means that the rules will be used on the first deployment. **Activation pending**
means that a published app is waiting for its new rules. **Active** means that the
runtime has confirmed the change. The parent page also displays each
preview's activation status. Use **Refresh status** to refresh it.

Rules are applied independently to each hostname, not atomically across all
previews. If a job fails or management is unreachable, the last installed rules
remain in effect. An unconfirmed change may already have reached the runtime;
check the reported error and save the same rules again to reconcile it. Code
deployments and rollbacks always use the current access rules rather than rules
from the old code artifact.

The shared runtime checks app access before forwarding requests to app code or
static assets. User-supplied identity headers are removed, and SSO cookies
and tokens do not reach the app. Workflow and app service invocations
continue to use their existing capability boundaries; they are not browser SSO
requests. Resource-level permissions inside an app remain the app's responsibility.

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
recovers. A user who no longer matches the app's access rules receives `403`.
If the provider requires authentication again, browser requests return to
sign-in.

With company SSO, app sign-in and membership checks contact the provider directly.
A control-plane outage does not prevent those checks. With Widefleet sign-in,
new logins and membership checks need the control plane; previously checked
access remains usable only until the provider token expires.

## API

`GET /api/v1/apps/{appId}/access` returns selected people and groups, revision,
applied revision, activation state, inheritance and preview status. Management
read authorization is required.

`PATCH /api/v1/apps/{appId}/access` accepts:

```json
{ "groups": ["company-group-id"], "revision": 0 }
```

Change rules on the original app. Supply the revision returned by GET;
concurrent edits return `409` rather than overwriting newer rules. Omitting `people`
preserves individual grants. Send `people: []` and `groups: []` together to
allow everyone signed in to the organization. Writes require management write
authorization and the original app's owner or an administrator. Preview writes
return `403`.

## Installation and verification

The self-hosted runtime applies access changes without contacting the public
app URL. After a change, wait for **Active** and test with an allowed account
and a disallowed account. If activation fails, check `widefleet access` and
the runtime logs for [Compose](/self-hosting/maintenance#check-service-logs)
or [Kubernetes](/self-hosting/kubernetes#troubleshoot-setup).

---
title: App access
description: Rules for the people and groups who may open an app, permissions, activation and the app access API.
lastModified: 2026-12-14
---

Open an app in management and choose **Access → App access** to select which people
and groups may open it. App owners and organization administrators can change these
rules. Management collaborators can inspect them but cannot change them.
Management permissions do not bypass the running app's access rules.

The same rules apply to [MCP clients](/guides/mcp): everyone who may open an app
can use its published service methods.

Platform 0.4.0 applies these rules to the app's organization.
Without a company IdP, Widefleet admits verified organization members; name members
as people to restrict an app to some of them. With company SSO, the
app IdP registration determines who can authenticate. See [published app sign-in](/guides/members#opening-published-apps)
for the sign-in experience and [membership checks](#when-membership-changes-take-effect) for access changes.

Each original app has one rule shared automatically with all its previews. A user
needs to be one of its people or a member of **any one** of its groups. A rule
without people and groups allows every user admitted by the organization's sign-in
configuration; it never enables anonymous access. [Choose who can open it](/guides/applications#choose-who-can-open-it)
shows how to select them.

## Group IDs

A rule stores each group under the ID sign-in reports for it:

- **Microsoft Entra:** the group's object ID. Members of nested groups count.
- **Google Workspace:** the group's primary email address. Only direct members
  count, and they need permission to view the group's membership list. Update
  the rule if the address changes.
- **Other OpenID Connect providers:** the configured group claim value.

IDs containing commas or control characters are not supported.

## People

A rule names each person by the ID apps receive for them when they sign in, the
`id` that `widefleet people search` and `searchPeople` return:

- **Microsoft Entra:** the user's object ID.
- **Google Workspace:** the user's account ID.
- **Other OpenID Connect providers:** the `sub` claim.
- **Widefleet sign-in:** the member's Widefleet user ID.

Widefleet names each person together with the sign-in that admitted them. When the
organization changes its company sign-in, add the people again under the new one.

## Previews

Previews inherit the original app's rule and cannot override it, even
when the preview has a different owner. Changes update existing previews as well
as newly created ones. The lists start empty for existing apps during upgrade.
Deleting an original app also requests deletion of all its previews. Their
existing access rules remain in place until the deployment agent removes them.

## CLI

Use the ordinary platform login to manage access from an app project:

```sh
widefleet access
widefleet access set --group GROUP_ID --person PERSON_ID
widefleet access show --app inventory
widefleet access set --all-authenticated
```

With a connected directory, `widefleet groups search "Finance"` returns group IDs.
Google groups also work by address, for example
`widefleet access set --group finance@example.com`.

`set` replaces all groups and people. Every existing and future preview inherits the
same rule automatically. An empty command is rejected: use `--all-authenticated`
to explicitly remove the restriction while retaining sign-in. Groups and people
are mutually exclusive with `--all-authenticated`.

The app is resolved from `name` in `wrangler.jsonc`, or from `--app NAME_OR_UUID`.
`--config PATH` selects another project file. The CLI reads the current revision
before writing and reports a concurrent edit instead of retrying an overwrite.
Writing on a preview is rejected with a reference to its original app.

Changes wait for the app and its published previews to activate. Apps without a
deployment report `saved` without waiting for publication. `--no-wait` returns
after saving, while activation continues asynchronously. Failed activation on the app or a
preview exits nonzero, as does a newer policy superseding the waiting command.
`show` displays the app's groups and people, inheritance and each preview's activation status.
`--json` returns the complete API state; redirected output is JSON by default.
The default login scopes `platform:read platform:write` are sufficient, subject
to the same owner or administrator permissions as the management UI.

## Activation and failures

Saving changes stores the desired rules and queues agent work. **Saved · applies from the first deployment**
means that the rules will be used on the first deployment. **Activation pending**
means that a published app is waiting for its new rules. **Active** means that the
agent has confirmed the active runtime revision. The parent page also displays each
preview's activation status. Use **Refresh status** to refresh it.

Rules are applied independently to each hostname, not atomically across all
previews. If a job fails or management is unreachable, the last installed rules
remain in effect. An unconfirmed change may already have reached the runtime;
check the reported error and save the same rules again to reconcile it. Code
deployments and rollbacks always use the current access rules rather than rules
from the old code artifact. Removing all groups and people is also an explicit,
revisioned change.

The shared runtime checks the rule before forwarding requests to app code or
static assets. User-supplied identity headers are removed, and SSO cookies
and tokens do not reach the app. Internal Cron, Queue and app service invocations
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
recovers. A user the app's rule no longer allows receives `403`.
If the provider requires authentication again, browser requests return to
sign-in.

With company SSO, app sign-in and membership checks contact the provider directly.
A control-plane outage does not prevent those checks. With Widefleet sign-in,
new logins and membership checks need the control plane; previously checked
access remains usable only until the provider token expires.

## API

`GET /api/v1/apps/{appId}/access` returns desired groups and people, revision,
applied revision, activation state, inheritance and preview status. Management
read authorization is required.

`PATCH /api/v1/apps/{appId}/access` accepts:

```json
{ "groups": ["company-group-id"], "people": [{ "subject": "person-id" }], "revision": 0 }
```

Change rules on the original app. Supply the revision returned by GET;
concurrent edits return `409` rather than overwriting newer rules. A person without
an `issuer` is named under the organization's current sign-in; GET returns each
person with theirs. Leaving out `people` keeps the people the rule names. Empty
`groups` and `people` remove the restriction. Writes require management write
authorization and the original app's owner or an administrator. Preview writes
return `403`.

## Installation and verification

Use matching control-plane, agent and runtime images from the [installation guide](/self-hosting/installation). The standard Compose topology includes app authentication in the shared runtime.

For a custom topology, configure the agent's `PLATFORM_APP_RUNTIME_URL` (default `http://runtime:8080/`) and `PLATFORM_PROXY_URL` (default `https://app-platform-proxy:8443`) as private origins reachable by the relevant services. Preserve the runtime control-key mount from the Compose configuration.

After changing a rule, wait for **Active** and verify access with an allowed and a disallowed account. If activation fails, check agent, runtime and proxy logs before retrying.

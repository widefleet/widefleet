---
title: Company sign-in settings
description: Configure company sign-in through the CLI or API, manage credentials and check OpenID Connect requirements.
lastModified: 2026-12-21
---

For setup through the browser, follow [Set up company sign-in](/guides/company-sign-in).
This reference covers the same settings for administrators using the CLI or API.
Settings belong to the selected organization and require Owner or Admin permissions.

## Export and apply settings

Sign in with `widefleet login` and [select the organization](/reference/cli-configuration#select-an-organization)
before exporting:

```sh
widefleet settings get
widefleet settings export > settings.json
```

Edit the exported file, preserving unrelated settings. For a first connection,
replace `"sso": null` with the object below, using your provider's values:

```json
{
  "providerId": "example-company",
  "appIdentityType": "oidc",
  "issuer": "https://login.example.com",
  "domain": "example.com",
  "oidcConfig": {
    "clientId": "REPLACE_WITH_CLIENT_ID",
    "clientSecret": "REPLACE_WITH_CLIENT_SECRET",
    "pkce": true,
    "scopes": ["openid", "profile", "email"],
    "mapping": {
      "name": "name",
      "email": "email",
      "extraFields": { "groups": "groups" }
    }
  }
}
```

Choose a `providerId` unique within the installation. Keep it unchanged when
updating an existing connection. Initial setup requires the client secret.
Protect files containing secrets and keep them outside version control.

```sh
widefleet settings plan --file settings.json
widefleet settings apply --file settings.json
widefleet settings domain-verification
```

If the plan requires it, add `--acknowledge-restart` to the apply command.
Publish each returned TXT record at your DNS provider, then verify them:

```sh
widefleet settings verify-domain
```

In the browser, open **Settings → Company sign-in** and use **Test company
sign-in** to verify administrator access. Then require the provider for members:

```sh
widefleet settings activate-sso
widefleet login
```

The new login replaces CLI credentials authorized through email sign-in.
`widefleet account` shows the account's company-link status and browser URL.

Company addresses on your verified domains then sign in with company SSO in every
organization they belong to. To let them use other sign-in methods in other
organizations:

```sh
widefleet settings domain-sso false
```

## Provider values

| `appIdentityType` | `issuer`                                           | App group membership                                                  |
| ----------------- | -------------------------------------------------- | --------------------------------------------------------------------- |
| `entra`           | `https://login.microsoftonline.com/TENANT_ID/v2.0` | Microsoft Graph, including nested groups                              |
| `google`          | `https://accounts.google.com`                      | Cloud Identity API with optional user consent, direct membership only |
| `oidc` (default)  | Your provider's issuer URL                         | The ID-token field named by `oidcConfig.mapping.extraFields.groups`   |

`domain` lists the company email domains, separated by commas, without a URL or
wildcard. Omit it in an update to keep the current domains. For generic OIDC, the default name, email
and group fields are `name`, `email` and `groups`; its mapping is shared by workspace
and app sign-in. Google app identity uses its standard verified email, name and
subject claims.

### Directory credentials

To connect the Entra directory, set the exported `directory` field to:

```json
{
  "clientId": "DIRECTORY_APPLICATION_CLIENT_ID",
  "clientSecret": "DIRECTORY_CLIENT_SECRET"
}
```

The registration must be in the same tenant and have the Microsoft Graph
`User.Read.All` and `GroupMember.Read.All` application permissions with
administrator consent.
App membership checks use the sign-in registration's delegated `User.Read`
permission independently of this search connection.

With a connected directory, `widefleet people search "Ana" --json` and
`widefleet groups search "Finance" --json` find people and groups as apps receive
them. Without a query, they list everyone. Pass the returned `cursor` with
`--cursor` to read the next page.

`directoryFields` sets the person fields apps receive:

```json
[{ "name": "personnelNumber", "source": "employeeId" }]
```

`source` is a user property of the directory, or a value inside it after a dot.

### Optional Google group access

Set `appIdentityType` to `google` and use `https://accounts.google.com` as the
issuer. Connect the [Google Workspace directory](/guides/company-sign-in#connect-the-google-workspace-directory)
in the browser. For sign-in only, use the default scopes:

```json
{ "scopes": ["openid", "profile", "email"] }
```

To check direct group membership, enable Cloud Identity API in the OAuth client's
Google project and add the group scope to `sso.oidcConfig.scopes`:

```json
{
  "scopes": [
    "openid",
    "profile",
    "email",
    "https://www.googleapis.com/auth/cloud-identity.groups.readonly"
  ]
}
```

Complete the [group permission setup](/guides/company-sign-in#allow-app-access-by-google-group)
and use each group's primary email address in app access rules. No directory
credentials are needed. The runtime calls Cloud Identity with the signed-in
user's access token. Without the configured scope, or when the user declines it,
the runtime makes no group request and the user's app identity contains no groups.

Groups must allow the user to view their membership lists. Only direct groups
returned by Google's [searchDirectGroups API](https://docs.cloud.google.com/identity/docs/reference/rest/v1/groups.memberships/searchDirectGroups)
can grant access.

### Embedding hosts

To [show apps in Microsoft Teams](/guides/embedded-apps) or another portal, list
every page origin that may contain an app frame in `embeddingOrigins`:

```json
["https://teams.microsoft.com", "https://*.teams.microsoft.com", "https://*.cloud.microsoft"]
```

A leading `*.` includes all subdomains. A settings file without `embeddingOrigins`
keeps the saved list.

## Change credentials or providers

Exports omit `sso.oidcConfig.clientSecret` and `directory.clientSecret`.
Omitting these fields in an update preserves their saved values for the same
provider. Blank secret fields in the browser have the same effect. To rotate a
secret, enter its replacement and save; no platform restart is needed.

Setting `directory` to `null` removes the saved Entra search connection and secret.
Use `null` when switching to Google or generic OIDC. Adding or removing Google's
group scope requires fresh app sign-in after configuration activation; existing
app group restrictions remain in effect.

Rotating only the sign-in client secret preserves domain verification, linked
accounts and app sessions. Other changes to the sign-in configuration can
require users to sign in to apps again.

Changes to the issuer or client identity are rejected while provider accounts
are linked. Before replacing a provider, arrange another usable administrator
login; self-hosted operators can use [administrator recovery](/self-hosting/installation#secrets-and-administrator-recovery).

Removing company SSO deletes the provider's account links and switches apps
back to Widefleet sign-in. If sign-in codes are disabled, the administrator
removing SSO must have a passkey on their own account. Check that you still
have access to that passkey before removing the connection.

Provider changes leave existing workspace sessions and CLI refresh grants
in place. Current organization permissions still apply, and API access tokens
last five minutes. Follow [access removal](/guides/members#remove-someones-access)
when offboarding a person.

## OpenID Connect requirements

App sign-in uses `openid profile email`. Entra and generic OIDC also request
`offline_access`; Google uses `access_type=offline` with consent instead. Enable
refresh tokens for the client. To keep users signed in while updating their
permissions, the provider must return a newly signed ID token with current
identity and group claims on refresh. If it omits that token, users must sign
in again.

For rotating refresh tokens, configure a short reuse window that lets concurrent
browser requests receive the same replacement token. Widefleet's built-in
provider uses 30 seconds. Generic OIDC uses `sub` as the user identifier and the
configured ID-token fields for name, email and groups.

See [membership checks](/reference/app-access#when-membership-changes-take-effect)
for when access changes take effect and what happens during provider outages.

## API and external management

The settings API uses `GET/PUT /api/v1/settings` and
`POST /api/v1/settings/plan`. Domain verification and SSO activation use the
[company sign-in endpoints](/reference/api#members-invitations-and-company-sign-in).

Use `widefleet settings external-management true` or
`PUT /api/v1/settings/external-management` to make the settings UI read-only.
API and CLI changes remain available. An administrator can restore browser
editing with `widefleet settings external-management false`.

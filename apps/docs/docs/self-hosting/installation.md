---
title: Single-host installation
description: "Install Widefleet on one Linux server with Docker Compose: first start, company SSO, app access, logs, updates, and whole-installation backup and restore."
lastModified: 2026-12-16
---

Run Widefleet on one Linux x86-64 server with Docker Compose. This setup includes PostgreSQL, RustFS for object storage and Traefik for HTTPS. You can also [use external services or automatic HTTPS](/self-hosting/external-services).

Use Docker Engine 29.8.1 and Docker Compose 2.20 or newer. Choose a [Widefleet release](https://github.com/widefleet/widefleet/releases), check out its Git tag and run the commands from the repository root.

## Infrastructure and first start

Copy `infra/deployment.env.example` to a private file outside version control. Set the database/storage credentials, `PLATFORM_URL`, `APP_DOMAIN` and the absolute `PLATFORM_DATA_DIRECTORY`. The management hostname must be outside the app domain, for example `platform.example.test` and `*.apps.example.test`. Configure DNS and provide `${PLATFORM_DATA_DIRECTORY}/tls/fullchain.pem` and `privkey.pem`, or select [automatic HTTPS](/self-hosting/external-services#automatic-https-with-cloudflare).

Keep the `platform-state` volume with your installation. It holds the keys Widefleet uses for sign-in and encryption.

Restrict setup to the installing administrator until you create the owner account. The first person to complete setup becomes the owner. For unattended installations, supply a [bootstrap file](#automated-first-setup) before starting the services.

Choose how to receive sign-in codes in your private environment file.

- `LOGIN_CODE_DELIVERY=console` is selected in the example. Only administrators should have access to the control plane logs because they contain sign-in codes.
- `LOGIN_CODE_DELIVERY=email` sends codes through your configured email adapter. Invitations also use this adapter.

For team access, use email delivery or company sign-in.

## Pull the release images

Download `widefleet-images-VERSION.env` and its `.sha256` file from the [release](https://github.com/widefleet/widefleet/releases) matching your checkout. Save both in the repository root. The filenames use the version without the leading `v`.

```sh
tag=$(git describe --tags --exact-match --match 'v[0-9]*')
manifest="widefleet-images-${tag#v}.env"
sha256sum --check "$manifest.sha256" && cp "$manifest" release-images.env
```

Check for `OK` before continuing. The manifest pins the control plane and runtime images by digest. Keep it with your deployment configuration.

For [Kubernetes](/self-hosting/kubernetes#install) or [external services](/self-hosting/external-services#select-the-installation), continue in the linked guide. For the single-host setup, pull the images with Compose.

```sh
docker compose --env-file release-images.env --env-file /absolute/path/deployment.env -f infra/compose.yaml pull
```

## Start services

Create `objects`, `postgres` and `tls` under `PLATFORM_DATA_DIRECTORY`. Replace `/absolute/data/path` and `/absolute/path/deployment.env` below with your data directory and private environment file. The first command gives RustFS ownership of its data directory, including on rootless Docker.

```sh
docker run --rm --user 0 \
  -v /absolute/data/path/objects:/data \
  debian:bookworm-slim@sha256:3783cc01769c7b2b1b83a5c5ad96c815348e28ed7da68e2e3687004faa906251 \
  chown 10001:10001 /data
docker compose --env-file release-images.env --env-file /absolute/path/deployment.env -f infra/compose.yaml up -d control-plane proxy
docker compose --env-file release-images.env --env-file /absolute/path/deployment.env -f infra/compose.yaml ps --all
```

Look for `initialize` to exit with code 0 and `runtime` and `control-plane` to report healthy. If startup stalls, inspect the service logs.

```sh
docker compose --env-file release-images.env --env-file /absolute/path/deployment.env -f infra/compose.yaml logs initialize runtime control-plane
```

## Create the owner account

Open `PLATFORM_URL`. Enter your organization name, your name and your email address and request a sign-in code. For console delivery, read it with the following command.

```sh
docker compose --env-file release-images.env --env-file /absolute/path/deployment.env -f infra/compose.yaml logs --since=5m control-plane
```

Enter the code within five minutes. In **Settings → Agents**, register an agent and save its one-time token as `PLATFORM_AGENT_TOKEN` in your private environment file. Apply the token to the runtime to enable deployments.

```sh
docker compose --env-file release-images.env --env-file /absolute/path/deployment.env -f infra/compose.yaml up -d --no-deps runtime
```

Refresh **Settings → Agents** and check that **Last seen** shows a recent time.

## Deploy your first app

[Install the CLI and create the starter app](/getting-started/installation#install-the-cli) on your computer. When you reach **Connect and deploy**, use `widefleet login --url https://platform.example.test` with your own `PLATFORM_URL`. Open the deployed app, add a note and upload a photo. Reload the page to verify both are saved.

Your team can deploy from their own computers with a Widefleet account. [Configure company discovery](/self-hosting/company-setup) so colleagues can sign in with their work email. For AI assistants, Widefleet serves [MCP](/guides/mcp) at `mcp.APP_DOMAIN` using your app wildcard certificate.

## Set up team access

Follow [Set up company sign-in](/guides/company-sign-in) for Microsoft Entra,
Google Workspace or another OpenID Connect provider. It covers registering
both redirect URIs, connecting groups, verifying your domain and testing
administrator access before activation.

Open a published app with an allowed and a disallowed test account, as
described in the guide, before sharing it with colleagues.

The standard installation has one organization. Colleagues join through invitations or company SSO.

Customer administrators can change their own SSO and directory settings without restarting the platform.

Company sign-in automatically enrolls users admitted by the organization's provider as Members who can create apps, including external guests. Restrict the shared IdP registration to the intended users. Existing memberships keep their roles, and pending invitations retain their acceptance flow. Without company SSO, customers join through invitations. Apps enforce their own access rules and business permissions using the verified user and group context.

By default, `PLATFORM_SSO_TRUST_PROVIDER=true` trusts the installation's configured
provider without DNS verification. `PLATFORM_SSO_ALLOW_EMAIL_ACCOUNT_LINKING=true`
also lets it link existing accounts by matching email, for every address it
supplies, including guests.

Existing accounts with a matching email in the verified company domain are linked automatically, retaining their membership and role. External guests admitted by the provider can join, but a different email domain does not establish trusted linking to an existing account. See [company sign-in settings](/reference/company-sign-in) for CLI configuration and provider replacement.

Display names with non-ASCII characters can arrive empty in app code; the user's
ID is always available for authorization.

If sign-in returns `429`, wait for the delay in the `X-Retry-After` header before retrying.
Users behind a shared proxy share an IP-based request limit.

### Automated first setup

Mount a JSON file read-only into the control-plane container and set `PLATFORM_BOOTSTRAP_FILE` to its container path. The file must be readable by the container user. Keep it and its parent directory protected on the host.

```json
{
  "owner": {
    "name": "IT Administrator",
    "email": "admin@example.com",
    "organizationName": "Example Company"
  },
  "settings": {
    "externallyManaged": false,
    "directory": null,
    "sso": {
      "providerId": "company-widefleet",
      "appIdentityType": "entra",
      "domain": "example.com",
      "issuer": "https://login.microsoftonline.com/00000000-0000-4000-8000-000000000001/v2.0",
      "oidcConfig": {
        "clientId": "COMPANY_CLIENT_ID",
        "clientSecret": "COMPANY_CLIENT_SECRET"
      }
    }
  }
}
```

`owner.organizationName` optionally names the installation organization. `settings` is optional. SSO credentials belong to the native provider configuration; directory credentials, when used, accept a `clientSecret` string. Both are encrypted before storage. A Compose override can mount the bootstrap file; it must not mount the host Docker socket into management.

For example, add this override to the selected Compose files (the source paths must already exist):

```yaml
services:
  control-plane:
    environment:
      PLATFORM_BOOTSTRAP_FILE: /run/widefleet/bootstrap.json
    volumes:
      - /absolute/private/bootstrap.json:/run/widefleet/bootstrap.json:ro
```

The bootstrap file initializes the administrator and the optional settings once. If initialization fails after creating the administrator, the next start resumes with that account. Keep the file mounted, correct the reported configuration or provider failure, and restart until initialization succeeds. After successful initialization, the file is ignored and can be removed; later UI/API changes survive restarts. Use an email-code login or a recovery link to complete DNS verification and test the company login.

### UI, API and CLI configuration

```sh
widefleet settings get
widefleet settings export > settings.json
widefleet settings plan --file settings.json
widefleet settings apply --file settings.json
# Only when the plan reports a restart:
widefleet settings apply --file settings.json --acknowledge-restart
widefleet settings external-management true
widefleet settings external-management false
```

The CLI and external integrations use `GET/PUT /api/v1/settings`, `POST /api/v1/settings/plan` and `PUT /api/v1/settings/external-management`. Administrator permission is required for UI, API and CLI changes. Exports omit the SSO secret; leaving it out of an update preserves the saved value. Set `sso.oidcConfig.clientSecret` to replace it. Directory exports omit `clientSecret`; leaving it out of an update preserves the selected organization's saved secret. Stored secret values are never returned.

External management makes the settings UI read-only; API/CLI writes and app management remain available. An administrator can turn browser editing back on.

Settings are validated before saving. The shared runtime applies app sign-in configuration
without restarting. Activation status describes the published app sign-in configuration.
With email-code sign-in enabled, it can be active while company-domain verification is
pending because apps still use Widefleet sign-in. Check DNS verification and SSO enforcement
separately under company sign-in. If
publication fails, correct the runtime connection and save again.

The app runtime keeps the published authentication configuration and validates company
logins directly with the IdP. Company app sign-in does not contact the control plane or its
PostgreSQL database. Protect and back up the runtime state containing those credentials.

### Secrets and administrator recovery

Entered provider secrets are encrypted in PostgreSQL with a keyring. Widefleet
creates it as `encryption.keys` in `platform-state`. To manage it yourself, set
`PLATFORM_ENCRYPTION_KEYS` in the deployment environment to a JWK Set, active key
first, including every key from `encryption.keys`:

```json
{ "keys": [{ "kty": "oct", "kid": "2026-12", "k": "BASE64URL_32_BYTES" }] }
```

Generate a key with `openssl rand -base64 32 | tr '+/' '-_' | tr -d '='`. To rotate,
put a new key first in `PLATFORM_ENCRYPTION_KEYS`, keep the previous ones, recreate
the control plane and re-encrypt:

```sh
docker compose ... up -d control-plane
docker compose ... exec control-plane node tools/secret-encryption.ts reencrypt
```

The output shows the new key as `activeKeyVersion` and how many values each key
version holds in `keyVersions`. Remove an old key once no stored value or backup
needs it; a key from `platform-state/encryption.keys` goes once that file is removed.
Restore the database together with its keyring.

Enter and replace provider secrets through Settings or the settings API/CLI. The one-time bootstrap accepts initial values too. Saving applies the change directly.

If company SSO is broken, run on the selected installation's host:

```sh
docker compose ... exec control-plane node tools/recover.ts admin@example.com
```

The command requires an existing Owner or Admin and prints a one-use link. It opens a fixed ten-minute administrator session; it does not create a permanent login credential. The token travels in the URL fragment, not a request URL. Recovery sessions cannot authorize a CLI credential. Correct the settings, link a replacement company account if needed, and verify company sign-in. No mail service is needed.

### App group claims

To set up company groups for app access, follow the
[Microsoft Entra](/guides/company-sign-in#microsoft-entra) or
[Google Workspace](/guides/company-sign-in#google-workspace) instructions.
They include the required permissions and a test with allowed and disallowed accounts.

### Generic OIDC

Follow [Set up another OpenID Connect provider](/guides/company-sign-in#another-openid-connect-provider).
The [provider requirements](/reference/company-sign-in#openid-connect-requirements)
cover the configuration needed to keep users signed in and update their groups.

### Optional directory connection

To let apps find colleagues and groups, connect the
[Entra](/guides/company-sign-in#connect-the-entra-directory) or
[Google Workspace](/guides/company-sign-in#connect-the-google-workspace-directory)
directory.

## Versions and updates

Check the [release notes](https://github.com/widefleet/widefleet/releases) for migration steps. Let active deployments finish and take a [consistent backup](#whole-installation-backup-and-restore). Allow for a brief pause in app traffic while Compose replaces the runtime container.

If your installation runs a separate `agent` service, remove it **before switching checkouts** so only the new runtime picks up jobs. Use your existing Compose project, environment and image manifest in this command.

```sh
docker compose --env-file release-images.env --env-file /absolute/path/deployment.env -f infra/compose.yaml --profile agent rm -sf agent
```

Keep `PLATFORM_AGENT_TOKEN` in your private environment file. Check out the new release, complete any offline migrations and [pull the release images](#pull-the-release-images). Start the updated services with your existing data directory and volumes.

```sh
docker compose --env-file release-images.env --env-file /absolute/path/deployment.env -f infra/compose.yaml up -d control-plane proxy
widefleet runtime status
```

Use the CLI from the same release. Verify the reported version and open a deployed app. If you need to roll back, check the release notes for storage and database compatibility before restoring your previous checkout and manifest.

## Management members and app collaboration

Widefleet provisions one installation organization automatically. No organization selection is required in the browser or CLI.

| Role   | Permissions                                                                   |
| ------ | ----------------------------------------------------------------------------- |
| Member | Create apps; manage owned apps and apps explicitly shared with them           |
| Admin  | Manage all apps, deployment agents and member roles, except Owner assignments |
| Owner  | Admin permissions plus appointing and changing Owners                         |

After the first verified management sign-in, the person appears under **Members**. Owners and admins can search by name or email and change their role there. Role changes apply to existing browser and CLI sessions on their next API request. At least one Owner must remain. Only Owners can change Owner assignments.

On an app's **Access** tab, **Management access** lets you search members by name or email and grant or revoke app collaboration. A collaborator can deploy, roll back and delete that app; only its owner or an organization administrator can change its grants. Organization administrators retain access independently of individual grants. The CLI's existing `grant` and `revoke` commands remain compatible.

The first administrator is created by setup or the bootstrap file. Subsequent company sign-ins create Members. Role changes persist across restarts. Published apps have separate [access rules](/reference/app-access).

## App access

App owners and administrators publish apps on **Home**, where members find them.

The CLI offers the same operations as JSON: `widefleet catalog list`, `widefleet catalog publish APP_UUID` and `widefleet catalog unpublish APP_UUID`. The corresponding authenticated API endpoints are `GET /api/v1/catalog` and `PUT /api/v1/apps/{appId}/catalog` with `{ "listed": true }` or `{ "listed": false }`. Publication requires the app owner or an administrator through every interface.

The shared runtime handles app sign-in using the organization's published configuration. It removes client-supplied identity headers and forwards verified identity to the app; authentication cookies and tokens do not reach app code. The SvelteKit starter exposes the verified identity as `locals.user`.

App access rules are separate from management permissions. Configure them on the app's **Access** tab. Follow [sharing an app](/guides/applications) to choose who can open it and verify access. The [app access reference](/reference/app-access) covers rule activation and membership checks.

## Logs and recovery

`docker compose ... logs runtime` shows app runtime logs and deployment job progress. The management UI and `widefleet events` show persisted deployment events. Keep logs private; user code may log application data.

With [ClickHouse telemetry](/self-hosting/runtime-logs) enabled, `widefleet logs --level error --since 1h --json` queries server and browser failures with private source-map resolution. `widefleet logs --follow` follows incoming telemetry. These commands use current app permissions; ordinary app users do not receive diagnostic access automatically.

Published apps keep serving requests during control plane restarts. See [activation and recovery](/reference/runtime#activation-and-recovery) for details.

## Whole-installation backup and restore

Use an operator-managed, encrypted backup outside this host. Back up a **stopped, consistent installation**, not selected D1 object prefixes. Capture the environment/secrets, pinned image digests, repository revision, PostgreSQL directory, complete object-store directory, runtime state directories, proxy routes and TLS material together.

1. Stop incoming traffic at the proxy, stop new deploy submissions and wait for active deployment jobs to finish. Record the organization ID, active runtime version and deployed app versions.
2. Stop the control plane. Stop the `runtime` service gracefully, allowing its configured 45-second shutdown period. If enabled, stop the OpenTelemetry Collector and ClickHouse; then stop PostgreSQL and RustFS.
3. Archive the complete `PLATFORM_DATA_DIRECTORY` and the `platform-state`, `edge-config`, `runtime-config`, `runtime-state` and optional `acme` volumes, preserving ownership and permissions. Include the Compose project name and overrides, private environment, image manifest and any externally supplied encryption keyring or infrastructure secrets. The database and its keyring must be restored together. With external object storage, back up the complete bucket too; it holds the runtime's keyring for app secrets. Do not run `docker compose down --volumes`.
4. Copy the encrypted archive off-host. Start the control plane through Compose, which starts its storage, initialization and runtime dependencies. Start any telemetry services, then the proxy. Verify an existing database record and its associated file.

To restore on the existing host, stop the same services, restore the complete matching snapshot and environment, and restart with the recorded source and image versions. Do not mix database, object-store or runtime-state snapshots. Do not copy live PostgreSQL data files.

On a replacement host, restore the same absolute data path, Compose project name, named volumes and ownership before starting services. Restore the saved agent credential in the private environment. Start management and its dependencies, then telemetry. Restrict proxy access to the restore operator while checking sign-in, `widefleet runtime status`, an existing app, a database record and the corresponding private file. The restored runtime state and routes retain the installed deployments. Enable general access after these checks pass. Never run the old and restored runtime against the same storage simultaneously.

Before relying on the backup, complete a restore drill using the installation's actual storage and backup target.

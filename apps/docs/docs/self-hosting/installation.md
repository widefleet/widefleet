---
title: Install Widefleet with Docker Compose
description: Run Widefleet on one Linux server, publish your first app and give colleagues access through company sign-in.
lastModified: 2026-12-16
---

Run Widefleet on a single server with PostgreSQL, RustFS and Traefik. Once
you finish setup, colleagues can publish apps from their own computers
without access to the server.

For a trial on your laptop, use the [local quickstart](/getting-started/quickstart).
To upgrade an installation, go to [Versions and updates](#versions-and-updates).

## Infrastructure and first start

Use a Linux x86-64 host with Docker Engine 29.8.1 and Docker Compose 2.20 or
newer. Point two DNS records at the host and make ports 80 and 443 available
to Traefik. Keep access private until you create the owner account.

| DNS record              | Use                                                               |
| ----------------------- | ----------------------------------------------------------------- |
| `platform.example.test` | Sign in and manage Widefleet                                      |
| `*.apps.example.test`   | Open apps and previews, sign in to apps and connect AI assistants |

Use your own domain throughout. Keep the management hostname outside the
app domain. Prepare a certificate covering both names or use
[automatic HTTPS](/self-hosting/external-services#automatic-https-with-cloudflare).

Check out the Git tag of your [Widefleet release](https://github.com/widefleet/widefleet/releases).
Run the commands from the repository root in the same shell. Choose a new
private file outside the checkout for your settings.

```sh
export WF_ENV="$HOME/widefleet.env"
test ! -e "$WF_ENV" && install -m 600 infra/deployment.env.example "$WF_ENV"
```

Edit `$WF_ENV`. Set `PLATFORM_URL` to your management URL including `https://`,
`APP_DOMAIN` to the app domain without `*.` and `PLATFORM_DATA_DIRECTORY` to
an absolute path on the server. The examples use `/srv/app-platform`.

For the bundled services, generate separate values for `POSTGRES_PASSWORD`
and `S3_SECRET_ACCESS_KEY` with `openssl rand -hex 32`. To use
[external services](/self-hosting/external-services#select-the-installation),
choose your Compose files and credentials before continuing.

Keep `LOGIN_CODE_DELIVERY=console` for the first sign-in if only administrators
can read the logs. With a configured email adapter, set it to `email` instead.
For unattended setup, [supply the owner account](#automated-first-setup) before starting.

## Pull the release images

Download `widefleet-images-VERSION.env` and its `.sha256` file from the [release](https://github.com/widefleet/widefleet/releases) matching your checkout. Save both in the repository root. The filenames use the version without the leading `v`.

```sh
tag=$(git describe --tags --exact-match --match 'v[0-9]*')
manifest="widefleet-images-${tag#v}.env"
sha256sum --check "$manifest.sha256" && cp "$manifest" release-images.env
```

Check for `OK` before continuing. The manifest pins the control plane and runtime images by digest. Keep it with your deployment configuration.

## Start services

Create the data directory and its `tls` subdirectory. For your own certificate,
put `fullchain.pem` and `privkey.pem` in `tls`. Create `postgres` for local
PostgreSQL and `objects` for RustFS. Use your configured data path below.

For RustFS, set ownership through the Docker daemon so this also works with
rootless Docker.

```sh
docker run --rm --user 0 \
  -v /srv/app-platform/objects:/data \
  debian:bookworm-slim@sha256:3783cc01769c7b2b1b83a5c5ad96c815348e28ed7da68e2e3687004faa906251 \
  chown 10001:10001 /data
```

Compose reads `COMPOSE_FILE` from your private environment file. Check the
list of services before starting them. For example, an external database
means the list should omit `postgres`.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" config --services
docker compose --env-file release-images.env --env-file "$WF_ENV" pull
docker compose --env-file release-images.env --env-file "$WF_ENV" up -d control-plane proxy
docker compose --env-file release-images.env --env-file "$WF_ENV" ps --all
```

Look for `initialize` to exit with code 0 and `runtime`, `builder` and
`control-plane` to report healthy. For automatic HTTPS, finish
[certificate setup](/self-hosting/external-services#automatic-https-with-cloudflare)
before signing in. If startup stalls, check [service logs](#logs-and-recovery).

## Create the owner account

Open `PLATFORM_URL`. Enter your organization name, your name and your email address and request a sign-in code. For console delivery, read it with the following command.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" logs --since=5m control-plane
```

Enter the code within five minutes. In **Settings → Agents**, register an agent and save its one-time token as `PLATFORM_AGENT_TOKEN` in your private environment file. Apply the token to the runtime to enable deployments.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" up -d --no-deps runtime
```

Refresh **Settings → Agents** and check that **Last seen** shows a recent time.

## Deploy your first app

On your computer, [install the CLI and create a starter project](/getting-started/installation#install-the-cli).
At **Connect and deploy**, run these commands from the project directory
with your management URL.

```sh
widefleet login --url https://platform.example.test
pnpm check
widefleet deploy
```

Open the app URL from the deployment, sign in and save a note with a photo.
Reload the page. Seeing the note and photo again verifies that the app can
read its database and private file storage.

## Set up team access

Invite a colleague or [connect your identity provider](/guides/company-sign-in).
Company sign-in lets everyone admitted by the provider join as a Member and
create apps. Include guests in your review of who can sign in. Existing
members keep their roles.

By default, `PLATFORM_SSO_TRUST_PROVIDER=true` trusts the configured provider
without a DNS check. Keep `PLATFORM_SSO_ALLOW_EMAIL_ACCOUNT_LINKING=false`
unless you trust the provider to link existing accounts for every email address
it supplies, including guests. See [company sign-in settings](/reference/company-sign-in)
for domain verification and account linking.

[Share the starter app](/guides/applications#choose-who-can-open-it) and have
your colleague open it. [Configure discovery](/self-hosting/company-setup)
to help teammates and their AI assistants find your installation.

## Automated first setup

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

`owner.organizationName` optionally names the installation organization. `settings` is optional. Widefleet encrypts provider and directory credentials before saving them.

Save this override as `infra/compose.bootstrap.yaml` and append `:infra/compose.bootstrap.yaml` to `COMPOSE_FILE`. Create the private JSON file before starting Compose.

```yaml
services:
  control-plane:
    environment:
      PLATFORM_BOOTSTRAP_FILE: /run/widefleet/bootstrap.json
    volumes:
      - /absolute/private/bootstrap.json:/run/widefleet/bootstrap.json:ro
```

The bootstrap file initializes the administrator and the optional settings once. If initialization fails after creating the administrator, the next start resumes with that account. Keep the file mounted, correct the reported configuration or provider failure, and restart until initialization succeeds. After successful initialization, the file is ignored and can be removed; later UI/API changes survive restarts. Use an email-code login or a recovery link to complete DNS verification and test the company login.

## UI, API and CLI configuration

To automate later changes, [export, review and apply the settings](/reference/company-sign-in#export-and-apply-settings).
For environments managed through the CLI or API, [make browser settings
read-only](/reference/company-sign-in#api-and-external-management).

Check sign-in on a published app after changing providers. An **Active**
configuration means the runtime received it. Check domain verification and
company sign-in enforcement separately in Settings. If publication fails,
check the runtime connection and save again.

## Secrets and administrator recovery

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
docker compose --env-file release-images.env --env-file "$WF_ENV" up -d control-plane
docker compose --env-file release-images.env --env-file "$WF_ENV" exec control-plane node tools/secret-encryption.ts reencrypt
```

Check `activeKeyVersion` and the counts in `keyVersions`. Keep every key that a stored value or backup still needs.
Restore the database together with its keyring.

Enter and replace provider secrets through Settings or the settings API/CLI. The one-time bootstrap accepts initial values too. Saving applies the change directly.

If you cannot sign in, replace `admin@example.com` with an existing owner or administrator email and run this command on the host.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" exec control-plane node tools/recover.ts admin@example.com
```

Open the one-use link privately. You have ten minutes to correct the settings in the browser. Test company sign-in in a separate browser profile. The recovery session cannot authorize a CLI login.

## Versions and updates

Read the [release notes](https://github.com/widefleet/widefleet/releases) for
any steps required **before switching versions**. Let deployments finish and
take a [backup](#whole-installation-backup-and-restore). Plan for a brief
pause in app traffic while Compose replaces the runtime.

Check out the target tag and [verify its image manifest](#pull-the-release-images).
Point `WF_ENV` at your existing private file. Keep your data directory,
storage names, credentials and Compose project name.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" pull
docker compose --env-file release-images.env --env-file "$WF_ENV" up -d control-plane proxy
docker compose --env-file release-images.env --env-file "$WF_ENV" ps --all
```

With the matching CLI, run `widefleet runtime status`. Check the version
and open a published app. Before reverting to older images, check that they
can read the current database and object storage.

## Management members and app collaboration

Choose access based on what a colleague needs to do.

| Goal                                       | Where to grant access                                                                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Use an app                                 | [App access](/reference/app-access) on the original app. The same rules cover previews.                                                                                   |
| Find an app on Home                        | [Publish it to the catalog](/guides/applications#make-the-app-discoverable). People still need access to open it.                                                         |
| Help maintain one app                      | Choose **Access → Management access**. A collaborator can deploy, roll back and delete that app.                                                                          |
| Create apps or administer the installation | [Manage members and roles](/guides/members#invite-and-manage-members). Members can create apps. Administrators manage all apps. Only owners can change owner assignments. |

Only the app owner or an organization administrator can change its grants.
Test the app with a colleague's account before sharing it more widely.

## Logs and recovery

Choose the log that matches the problem.

| Symptom                            | Where to look                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------- |
| Setup stalls or a service restarts | Use the Compose command below. Start with the first service that failed.                          |
| A deployment fails                 | Open the deployment in Widefleet and [inspect its events](/guides/deployments#inspect-a-failure). |
| An app returns an error            | [Query app logs](/self-hosting/runtime-logs) if you enabled logging.                              |
| Company sign-in fails              | [Recover administrator access](#secrets-and-administrator-recovery) on the host.                  |

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" logs --since=15m initialize runtime control-plane proxy
```

Keep the output private. It can contain application data and sign-in codes.

## Whole-installation backup and restore

Keep an encrypted backup off the server. Take the following snapshots during
the same maintenance window so the database, files and encryption keys match.

1. Pause incoming traffic and new deployments. Let current jobs finish.
2. Stop the services with `docker compose --env-file release-images.env --env-file "$WF_ENV" stop`. Keep the volumes.
3. Save `PLATFORM_DATA_DIRECTORY` and the `platform-state`, `edge-config`, `runtime-config`, `runtime-state` and optional `acme` volumes with their ownership and permissions. Include the private environment file, external keys, certificate files, Compose overrides, project name, release tag and image manifest.
4. For external services, snapshot PostgreSQL and all configured buckets or containers. The database needs its matching encryption keys. Runtime storage includes the keys for app secrets.
5. Copy the backup off the host, then run `docker compose --env-file release-images.env --env-file "$WF_ENV" start`. Check a database record and its associated file before reopening traffic.

To restore, stop the original installation first. Restore the complete set
with the same release, paths, volume names and ownership. On a replacement
host, [start the services](#start-services) and bring up any optional logging
services. Keep access private while you check sign-in, `widefleet runtime status`
and a saved note and photo. Test this procedure before relying on your backup.

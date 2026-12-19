---
title: Install Widefleet with Docker Compose
description: Run Widefleet on one Linux server, publish your first app and give colleagues access through company sign-in.
lastModified: 2026-12-18
---

Your colleagues can publish apps from their own computers without server
access. Set up Widefleet on one Linux server, then invite a colleague to open
a notes app and check that it saves photos.

For a trial on your laptop, use the [local quickstart](/getting-started/quickstart).
Already running Widefleet? [Update your installation](/self-hosting/maintenance#update-widefleet).

## Infrastructure and first start

Use a Linux x86-64 host with Docker Engine 29.8.1 and Docker Compose 2.20 or
newer. Point two DNS records at the host and make ports 80 and 443 available
to Traefik. Keep the site private during setup. The first person to complete setup
becomes the owner.

| DNS record            | Use                                                               |
| --------------------- | ----------------------------------------------------------------- |
| `apps.example.test`   | Sign in to Widefleet and find your team's apps                    |
| `*.apps.example.test` | Open apps and previews, sign in to apps and connect AI assistants |

For example, colleagues open Widefleet at `apps.example.test` and the notes app
at `notes.apps.example.test`. You can also keep a separate address for Widefleet,
such as `platform.example.test`.

Use your own domain and prepare a certificate covering both DNS names or use
[automatic HTTPS](/self-hosting/external-services#automatic-https-with-cloudflare).

## Configure Docker Compose

Check out the Git tag of your [Widefleet release](https://github.com/widefleet/widefleet/releases).
Run the commands from the repository root in the same shell. Choose a new
private file outside the checkout for your settings.

```sh
export WF_ENV="$HOME/widefleet.env"
test ! -e "$WF_ENV" && install -m 600 infra/deployment.env.example "$WF_ENV"
```

Edit `$WF_ENV` to match your DNS records. For the example above, set

```dotenv
PLATFORM_URL=https://apps.example.test
APP_DOMAIN=apps.example.test
```

Set `PLATFORM_DATA_DIRECTORY` to an absolute path on the server. The examples
use `/srv/app-platform`.

By default, `COMPOSE_FILE=infra/compose.yaml` includes PostgreSQL and RustFS.
Run `openssl rand -hex 32` twice. Use one value for `POSTGRES_PASSWORD` and
the other for `S3_SECRET_ACCESS_KEY`.

To bring your own database or bucket, [choose your services](/self-hosting/external-services#select-the-installation)
and set their credentials instead.

Keep `LOGIN_CODE_DELIVERY=console` for the first sign-in if only administrators
can read the logs. With a configured email adapter, set it to `email` instead.
For unattended setup, [supply the owner account](/self-hosting/external-services#automated-first-setup) before starting.

## Pull the release images

Download `widefleet-images-VERSION.env` and its `.sha256` file from the [release](https://github.com/widefleet/widefleet/releases) matching your checkout. Save both in the repository root. The filenames use the version without the leading `v`.

```sh
tag=$(git describe --tags --exact-match --match 'v[0-9]*')
manifest="widefleet-images-${tag#v}.env"
sha256sum --check "$manifest.sha256" && cp "$manifest" release-images.env
```

Check for `OK` before continuing. The manifest pins the control plane and runtime images by digest. Keep it with your deployment configuration.

For a Kubernetes installation, return to [Configure the Helm release](/self-hosting/kubernetes#configure-the-helm-release) with these image references.

## Start services

Create the data directories under `PLATFORM_DATA_DIRECTORY`. Include
`postgres` for local PostgreSQL and `objects` for local RustFS.

```sh
install -d /srv/app-platform/tls /srv/app-platform/postgres /srv/app-platform/objects
```

For your own certificate, put `fullchain.pem` and `privkey.pem` in `tls`.
If you use RustFS, give it access to the objects directory.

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
```

Once the list matches your selection, pull and start the services.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" pull
docker compose --env-file release-images.env --env-file "$WF_ENV" up -d control-plane proxy
docker compose --env-file release-images.env --env-file "$WF_ENV" ps --all
```

Look for `initialize` to exit with code 0 and `runtime`, `builder` and
`control-plane` to report healthy. For automatic HTTPS, finish
[certificate setup](/self-hosting/external-services#activate-the-certificate)
before signing in. If startup stalls, check [service logs](/self-hosting/maintenance#check-service-logs).

## Create the owner account

Open `PLATFORM_URL`. Enter your organization name, your name and your email
address. If you [created the owner automatically](/self-hosting/external-services#automated-first-setup),
use that email address to sign in. Request a sign-in code. For console delivery,
read it with the following command.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" logs --since=5m control-plane
```

Enter the code within five minutes to sign in as the owner.

## Enable deployments

In **Settings → Agents**, register an agent. Copy its one-time token into
`PLATFORM_AGENT_TOKEN` in `$WF_ENV`. Apply the token to the runtime.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" up -d --no-deps runtime
```

Refresh **Settings → Agents** and check that **Last seen** shows a recent time.

## Deploy your first app

On your computer, [install the CLI and create a starter project](/getting-started/installation#install-the-cli).
At **Connect and deploy**, run these commands from the project directory
with your management URL.

```sh
widefleet login --url https://apps.example.test
pnpm check
widefleet deploy
```

Open the app URL from the deployment, sign in and save a note with a photo.
Reload the page. Seeing the note and photo again verifies that the app can
read its database and private file storage.

## Set up team access

[Invite a colleague](/guides/members#invite-and-manage-members) and
[share the app](/guides/applications#choose-who-can-open-it). Ask them to
sign in from their own computer and open the note.

For a wider rollout, [connect your identity provider](/guides/company-sign-in).
Everyone your provider admits, including guests, can join as a Member and
create apps. [Review who can sign in](/self-hosting/external-services#company-sign-in)
and [set up discovery](/self-hosting/company-setup) so colleagues and AI
assistants can find your installation.

## After installation

### Whole-installation backup and restore

Before people start using the app for work, [back up the installation](/self-hosting/maintenance#back-up-and-restore).
Test the restore by opening the note and its photo on a private host.

### Versions and updates

Use the [Compose update steps](/self-hosting/maintenance#update-widefleet)
to install a new version with your existing settings and data.

### Secrets and administrator recovery

[Recover administrator access](/self-hosting/maintenance#recover-administrator-access)
if a sign-in change locks you out. For planned key changes, follow
[Rotate encryption keys](/self-hosting/maintenance#rotate-encryption-keys).

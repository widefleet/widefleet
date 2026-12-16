---
title: External services and HTTPS
description: "Connect a self-hosted Widefleet installation to external PostgreSQL and object storage such as S3, and set up automatic HTTPS with Cloudflare DNS."
lastModified: 2026-12-16
---

Use Docker Compose with your own PostgreSQL database, object storage or HTTPS setup. Start with the [single-host prerequisites](/self-hosting/installation) and [verify the image manifest](/self-hosting/installation#pull-the-release-images). Prepare your database, buckets, credentials and DNS records for the services you select.

## Select the installation

Copy `infra/deployment.env.example` to a private file outside Git. Set the hostnames and data directory, then add credentials for the services you select.

Set `COMPOSE_FILE` in this file. Start with `infra/compose.base.yaml` and separate the entries with `:`. Choose one storage provider and add the optional services you need.

| File                              | Purpose                                                                          |
| --------------------------------- | -------------------------------------------------------------------------------- |
| `compose.base.yaml`               | Management, shared runtime with app sign-in, Traefik, builder and initialization |
| `compose.postgres.yaml`           | Add local PostgreSQL; omit for an external `DATABASE_URL`                        |
| `compose.s3.yaml`                 | S3 settings for external storage or local RustFS                                 |
| `compose.rustfs.yaml`             | Add local RustFS; combine with `compose.s3.yaml`                                 |
| `compose.azure.yaml`              | Connect to Azure Blob Storage                                                    |
| `compose.gcs.yaml`                | Connect to Google Cloud Storage                                                  |
| `compose.storage-credential.yaml` | Read-only credential-file mounts for Azure workload identity or GCS              |
| `compose.database-ca.yaml`        | Read-only PostgreSQL CA-bundle mount                                             |
| `compose.acme-cloudflare.yaml`    | Automatic HTTPS using Cloudflare DNS validation                                  |
| `compose.telemetry.yaml`          | ClickHouse and an internal OpenTelemetry Collector for runtime logs              |

Examples for the private env file:

```dotenv
# External PostgreSQL + Azure Blob + Cloudflare/Let's Encrypt:
COMPOSE_FILE=infra/compose.base.yaml:infra/compose.azure.yaml:infra/compose.acme-cloudflare.yaml

# External PostgreSQL + GCS with VM identity + supplied certificates:
# COMPOSE_FILE=infra/compose.base.yaml:infra/compose.gcs.yaml

# Local PostgreSQL + RustFS + automatic HTTPS:
# COMPOSE_FILE=infra/compose.base.yaml:infra/compose.postgres.yaml:infra/compose.s3.yaml:infra/compose.rustfs.yaml:infra/compose.acme-cloudflare.yaml
```

Run Compose from the repository root with `release-images.env` and your private file. Replace `/absolute/deployment.env` below with its path. Omit `-f` so Compose reads `COMPOSE_FILE`. Validate with `config --quiet` to keep credentials out of the output.

For `widefleet logs`, add `compose.telemetry.yaml` and follow [telemetry setup](/self-hosting/runtime-logs).

## External PostgreSQL

Create a database and use its owner for setup and normal operation. Widefleet creates the tables and indexes on startup. PostgreSQL 18 is the tested baseline.

Use a hostname that matches your server certificate and URL-encode special characters in the credentials.

```dotenv
DATABASE_URL=postgres://widefleet:URL_ENCODED_PASSWORD@database.example.com:5432/widefleet?sslmode=verify-full
```

For Azure Flexible Server, use its DNS name even on private networks. If your provider uses a private certificate authority, add `infra/compose.database-ca.yaml` and supply its CA bundle.

```dotenv
DATABASE_CA_HOST_FILE=/absolute/secrets/postgres-ca.pem
DATABASE_URL=postgres://widefleet:URL_ENCODED_PASSWORD@database.example.com:5432/widefleet?sslmode=verify-full&sslrootcert=/run/secrets/postgres-ca.pem
```

## Object storage

Choose two [storage locations](/self-hosting/storage), one for uploads and one for app data. Grant access to both and configure your provider in the private environment file.

For **Azure Blob Storage**, set the account and container names.

```dotenv
AZURE_STORAGE_ACCOUNT_NAME=examplestorage
AZURE_STORAGE_CONTAINER=widefleet-artifacts
FLEET_AZURE_CONTAINER=widefleet-fleets
```

Use Azure workload identity with `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and `AZURE_FEDERATED_TOKEN_FILE`, or supply an account key in `AZURE_STORAGE_ACCESS_KEY`.

For **Google Cloud Storage**, set `GCS_BUCKET` and `FLEET_GCS_BUCKET`. Grant your attached or file-based service account access to objects and bucket metadata.

For **external S3**, set `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `FLEET_S3_BUCKET`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`. Set `FLEET_RUNTIME_S3_ENDPOINT` if the runtime uses a different endpoint.

For file credentials, add `infra/compose.storage-credential.yaml`. Set `FLEET_CREDENTIAL_HOST_FILE` to the absolute path on the host. Make it readable by the control plane and runtime. Use `/run/widefleet/storage-credential` as the value of `AZURE_FEDERATED_TOKEN_FILE` or `GOOGLE_APPLICATION_CREDENTIALS` inside the containers.

## Automatic HTTPS with Cloudflare

Point `platform.example.com` and `*.apps.example.com` at the host's public IP. Set `PLATFORM_URL=https://platform.example.com` and `APP_DOMAIN=apps.example.com`. The wildcard covers apps, previews and app sign-in.

Choose **DNS only** in Cloudflare to serve HTTPS directly through Traefik. If you also use the Cloudflare proxy, [check certificate coverage](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/) for names such as `notes.apps.example.com`.

Create a Cloudflare API token with **Zone / Zone / Read** and **Zone / DNS / Edit**, scoped only to the zone(s) containing management and app hostnames. Store the token alone in a private host file, readable by Traefik's container user; keep the token out of Compose command arguments. The ACME configuration mounts it only into Traefik through `CF_DNS_API_TOKEN_FILE`. See the [Cloudflare DNS provider](https://go-acme.github.io/lego/dns/cloudflare/).

```dotenv
CLOUDFLARE_DNS_TOKEN_FILE=/absolute/secrets/cloudflare-dns-token
ACME_EMAIL=operator@example.com
ACME_ENVIRONMENT=staging
```

Add `infra/compose.acme-cloudflare.yaml` and [start the services](#start-and-verify). Traefik creates temporary DNS records for certificate validation. Check the proxy logs for successful issuance with the staging authority. Then set `ACME_ENVIRONMENT=production`, recreate the control plane and recreate the proxy before signing in.

Traefik renews the certificates automatically. Include the `acme` volume in your encrypted backups. It holds the private keys and certificates for both environments.

To use your own certificates, omit the ACME file. Put `fullchain.pem` and `privkey.pem` under `PLATFORM_DATA_DIRECTORY/tls`. Cover the management hostname, app wildcard and [existing preview addresses](/reference/previews#dns-https-and-upgrades). Recreate the proxy when you replace these files.

## Start and verify

For upgrades, follow [Versions and updates](/self-hosting/installation#versions-and-updates) with your existing `COMPOSE_FILE` selection. Omit `-f infra/compose.yaml` from those commands so Compose uses the files specified in your environment.

Create the host data directory and its `tls` subdirectory. For local services, also [prepare the PostgreSQL and RustFS directories](/self-hosting/installation#start-services). Check that any credential, CA and token files are in place.

```sh
docker compose --env-file release-images.env --env-file /absolute/deployment.env pull
docker compose --env-file release-images.env --env-file /absolute/deployment.env config --quiet
```

Start Widefleet and check the status of the services you selected.

```sh
docker compose --env-file release-images.env --env-file /absolute/deployment.env up -d control-plane proxy
docker compose --env-file release-images.env --env-file /absolute/deployment.env ps --all
```

Complete the staging/production certificate check if using ACME. Then verify `https://platform.example.com/healthz`, sign in to management, register the agent, and set `PLATFORM_AGENT_TOKEN` in the private environment file. Recreate the runtime so it can claim deployment jobs.

```sh
docker compose --env-file release-images.env --env-file /absolute/deployment.env up -d --no-deps runtime
```

Check **Last seen** in **Settings → Agents**. Then [deploy the starter app](/self-hosting/installation#deploy-your-first-app) to verify database and file storage.

When changing TLS mode or ACME settings, restart Traefik and keep its route and ACME volumes. Manage [company sign-in](/guides/company-sign-in) in Widefleet Settings.

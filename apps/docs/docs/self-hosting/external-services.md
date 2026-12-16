---
title: External services and HTTPS
description: "Connect a self-hosted Widefleet installation to external PostgreSQL and object storage such as S3, and set up automatic HTTPS with Cloudflare DNS."
lastModified: 2026-12-16
---

Keep the services you already operate and let Compose run the rest. For example,
to use managed PostgreSQL and S3, you only need the base and S3 files.

Start with the [server and DNS setup](/self-hosting/installation#infrastructure-and-first-start).
Edit `COMPOSE_FILE` in your private `$WF_ENV` file. The examples below use Linux paths.

## Select the installation

For **external PostgreSQL and S3**, set the following value and configure both
[the database](#external-postgresql) and [object storage](#object-storage).

```dotenv
COMPOSE_FILE=infra/compose.base.yaml:infra/compose.s3.yaml
```

For **local PostgreSQL and RustFS with automatic HTTPS**, use this selection and
[configure Cloudflare DNS](#automatic-https-with-cloudflare).

```dotenv
COMPOSE_FILE=infra/compose.base.yaml:infra/compose.postgres.yaml:infra/compose.s3.yaml:infra/compose.rustfs.yaml:infra/compose.acme-cloudflare.yaml
```

For other combinations, start with `infra/compose.base.yaml` and append
each file with its `infra/` path, separated by `:`. Choose one storage provider.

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

For app logs, follow the [logging setup](/self-hosting/runtime-logs#installation).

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

Widefleet uses one setting for deployment files and another for runtime data. For
**S3**, you can use one dedicated bucket for both. Set both names explicitly
for a new installation. Use the existing names when updating an installation.

```dotenv
S3_ENDPOINT=https://storage.example.com
S3_REGION=us-east-1
S3_BUCKET=widefleet
FLEET_S3_BUCKET=widefleet
S3_ACCESS_KEY_ID=YOUR_ACCESS_KEY_ID
S3_SECRET_ACCESS_KEY=YOUR_SECRET_ACCESS_KEY
```

For separate buckets, set `S3_BUCKET` for deployment files and `FLEET_S3_BUCKET`
for runtime data. Grant the credentials access to both. Set `FLEET_RUNTIME_S3_ENDPOINT`
if the runtime reaches the same storage through a different URL.

For **Azure Blob Storage**, set the account and container names.

```dotenv
AZURE_STORAGE_ACCOUNT_NAME=examplestorage
AZURE_STORAGE_CONTAINER=widefleet-artifacts
FLEET_AZURE_CONTAINER=widefleet-fleets
```

Use Azure workload identity with `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and `AZURE_FEDERATED_TOKEN_FILE`, or supply an account key in `AZURE_STORAGE_ACCESS_KEY`.

For **Google Cloud Storage**, set `GCS_BUCKET` and `FLEET_GCS_BUCKET`. Grant your attached or file-based service account access to objects and bucket metadata.

For provider settings and key rotation, see [storage backends](/self-hosting/storage).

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

Add `infra/compose.acme-cloudflare.yaml` and [start the services](#start-and-verify). Traefik creates temporary DNS records for certificate validation. Check the proxy logs for successful issuance with the staging authority. Then set `ACME_ENVIRONMENT=production` in `$WF_ENV` and run the following commands
before signing in.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" up -d control-plane
docker compose --env-file release-images.env --env-file "$WF_ENV" up -d --force-recreate proxy
```

Traefik renews the certificates automatically. Include the `acme` volume in your encrypted backups. It holds the private keys and certificates for both environments.

To use your own certificates, omit the ACME file. Put `fullchain.pem` and `privkey.pem` under `PLATFORM_DATA_DIRECTORY/tls`. Cover the management hostname, app wildcard and any existing preview addresses. Recreate the proxy when you replace these files.

## Start and verify

Check that the files for your selected credentials, certificates and private
CAs are in place. [Verify the release images](/self-hosting/installation#pull-the-release-images)
and follow [Start services](/self-hosting/installation#start-services) with the
same `$WF_ENV`. Prepare local data directories only for the services you selected.

Check that `https://platform.example.com/healthz` responds successfully on your
management hostname. Then [create the owner account](/self-hosting/installation#create-the-owner-account)
and deploy the starter app to test database and file access.

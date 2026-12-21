---
title: Docker Compose options
description: Use managed PostgreSQL and object storage, set up automatic HTTPS with Cloudflare DNS or create the owner account automatically with Docker Compose.
lastModified: 2026-12-20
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
| `compose.postgres.yaml`           | Run PostgreSQL locally                                                           |
| `compose.s3.yaml`                 | S3 settings for external storage or local RustFS                                 |
| `compose.rustfs.yaml`             | Run RustFS locally alongside `compose.s3.yaml`                                   |
| `compose.azure.yaml`              | Connect to Azure Blob Storage                                                    |
| `compose.gcs.yaml`                | Connect to Google Cloud Storage                                                  |
| `compose.storage-credential.yaml` | Read-only credential-file mounts for Azure workload identity or GCS              |
| `compose.database-ca.yaml`        | Read-only PostgreSQL CA-bundle mount                                             |
| `compose.acme-cloudflare.yaml`    | Automatic HTTPS using Cloudflare DNS validation                                  |
| `compose.telemetry.yaml`          | ClickHouse and an internal OpenTelemetry Collector for runtime logs              |

For app logs, follow the [logging setup](/self-hosting/runtime-logs#installation).

## External PostgreSQL

Create a PostgreSQL 18 database and use its owner for setup and normal operation. Widefleet creates the tables and indexes on startup.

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

For **Azure Blob Storage**, create the containers first, then set the account and container names.

```dotenv
AZURE_STORAGE_ACCOUNT_NAME=examplestorage
AZURE_STORAGE_CONTAINER=widefleet-artifacts
FLEET_AZURE_CONTAINER=widefleet-fleets
```

Use Azure workload identity with `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and `AZURE_FEDERATED_TOKEN_FILE`, or supply an account key in `AZURE_STORAGE_ACCESS_KEY`.

For **Google Cloud Storage**, create the buckets and set `GCS_BUCKET` and `FLEET_GCS_BUCKET`. Grant your attached or file-based service account access to objects and bucket metadata.

For file credentials, add `infra/compose.storage-credential.yaml`. Set `FLEET_CREDENTIAL_HOST_FILE` to the absolute path on the host. Make it readable by the control plane and runtime. Use `/run/widefleet/storage-credential` as the value of `AZURE_FEDERATED_TOKEN_FILE` or `GOOGLE_APPLICATION_CREDENTIALS` inside the containers.

See [storage backends](/self-hosting/storage) for provider-specific settings.

## Automatic HTTPS with Cloudflare

### Before you start Compose

Choose **DNS only** in Cloudflare to serve HTTPS directly through Traefik. If you also use the Cloudflare proxy, [check certificate coverage](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/) for names such as `notes.apps.example.com`.

Create a [Cloudflare API token](https://go-acme.github.io/lego/dns/cloudflare/)
with **Zone / Zone / Read** and **Zone / DNS / Edit** for the zones containing
the management and app hostnames. Store only the token in a private file
readable by Traefik's container user. Add `infra/compose.acme-cloudflare.yaml`
to your selection and set these values in `$WF_ENV`.

```dotenv
CLOUDFLARE_DNS_TOKEN_FILE=/absolute/secrets/cloudflare-dns-token
ACME_EMAIL=operator@example.com
ACME_ENVIRONMENT=staging
```

[Start the services](/self-hosting/installation#pull-the-release-images)
with staging enabled before requesting a production certificate.

### Activate the certificate

Check the proxy logs for the staging certificate.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" logs --since=15m proxy
```

Resolve any DNS validation errors first. Once staging succeeds, set
`ACME_ENVIRONMENT=production` in `$WF_ENV` and recreate the proxy.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" up -d control-plane
docker compose --env-file release-images.env --env-file "$WF_ENV" up -d --force-recreate proxy
```

Traefik renews the certificates automatically. Include the `acme` volume in your encrypted backups. It holds the private keys and certificates for both environments.

Open your management URL and check that the browser trusts the certificate.
Continue with [owner sign-in](/self-hosting/installation#create-the-owner-account).

## Automated first setup

To create the owner without the setup form, save a private JSON file
readable by the control-plane container. Replace the example owner details.

```json
{
  "owner": {
    "name": "IT Administrator",
    "email": "admin@example.com",
    "organizationName": "Example Company"
  }
}
```

Save this override as `infra/compose.bootstrap.yaml` and append `:infra/compose.bootstrap.yaml` to `COMPOSE_FILE`. Create the private JSON file before starting Compose.

```yaml
services:
  control-plane:
    environment:
      PLATFORM_BOOTSTRAP_FILE: /run/widefleet/bootstrap.json
    volumes:
      - /absolute/private/bootstrap.json:/run/widefleet/bootstrap.json:ro
```

For a [passkey link](#give-the-owner-a-one-time-passkey-link), generate the
token below before starting Compose. Otherwise, start Compose and sign in
with the owner's email address. If setup fails,
keep the file mounted, fix the reported error and start again. Once setup
succeeds you can remove the override and file. For later changes, use
[company sign-in settings](/reference/company-sign-in#export-and-apply-settings).

### Give the owner a one-time passkey link

The owner can sign in and open permitted apps with a passkey. If you don't
need sign-in codes in the logs, remove `LOGIN_CODE_DELIVERY=console` from
your environment file. Before the first start, generate a token in a private
terminal.

```sh
token=$(openssl rand -hex 32)
printf '%s' "$token" | openssl dgst -sha256 -r
```

Copy the first 64 characters of the output into a top-level
`"ownerPasskeyHash"` field alongside `"owner"` in `bootstrap.json`. Start
Compose with the override above. Replace the hostname with your Widefleet
hostname and print the link in the same terminal.

```sh
printf 'https://platform.example.test/setup/passkey#token=%s\n' "$token"
unset token
```

Keep the link private. Anyone with it can claim the owner account.
Choose **Create passkey** and follow your device's prompts. If you cancel,
open the same link to try again. The link stays valid until you successfully
register a passkey with it. Once your workspace opens, you can remove the
override and file. See [Sign in with a passkey](/guides/members#sign-in-with-a-passkey)
for return visits and changing your hostname.

## Company sign-in

Check which accounts your provider admits before enabling
[company sign-in](/guides/company-sign-in). The Compose defaults trust the
provider without DNS verification (`PLATFORM_SSO_TRUST_PROVIDER=true`).
Keep `PLATFORM_SSO_ALLOW_EMAIL_ACCOUNT_LINKING=false` unless the provider
can verify ownership of every email address it supplies, including guest
addresses. Enabling it lets a matching email link an existing account.

## Start and verify

Check that the files for your selected credentials, certificates and private
CAs are in place. [Verify the release images](/self-hosting/installation#pull-the-release-images)
and follow [Start services](/self-hosting/installation#start-services) with the
same `$WF_ENV`. Prepare local data directories only for the services you selected.

Check that `https://platform.example.com/healthz` responds successfully on your
management hostname. Then [create the owner account](/self-hosting/installation#create-the-owner-account)
and deploy the starter app to test database and file access.

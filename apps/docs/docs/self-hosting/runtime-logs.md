---
title: Runtime logs
description: Enable app telemetry and query errors with private source maps.
lastModified: 2026-12-16
---

Use `widefleet logs` to find browser and server errors and trace them back to your app's source code. App owners, collaborators and administrators can query logs using their Widefleet credentials. The logs stay in your infrastructure.

The local `./dev` setup includes logging. To try it, skip to [Querying](#querying).

## Installation

Add `infra/compose.telemetry.yaml` to an explicit Compose selection. For example, an Azure installation can use:

```dotenv
COMPOSE_FILE=infra/compose.base.yaml:infra/compose.azure.yaml:infra/compose.acme-cloudflare.yaml:infra/compose.telemetry.yaml
CLICKHOUSE_READ_PASSWORD=REPLACE_WITH_RANDOM_HEX
CLICKHOUSE_INGEST_PASSWORD=REPLACE_WITH_DIFFERENT_RANDOM_HEX
```

For local PostgreSQL and RustFS, use this file selection with the two passwords above in your private environment file.

```dotenv
COMPOSE_FILE=infra/compose.base.yaml:infra/compose.postgres.yaml:infra/compose.s3.yaml:infra/compose.rustfs.yaml:infra/compose.telemetry.yaml
```

Prepare `${PLATFORM_DATA_DIRECTORY}/clickhouse` and `${PLATFORM_DATA_DIRECTORY}/otel-queue`. The Collector runs as container UID/GID 10001; that identity must own `otel-queue`. ClickHouse's entrypoint prepares ownership of its data directory. For rootless Docker, set ownership through a temporary container on the same daemon, as in the storage setup in [operations](/self-hosting/installation). Retain both directories across updates and include them in the installation's stopped, consistent backups.

Use your [verified image manifest](/self-hosting/installation#pull-the-release-images) and private environment file to start logging.

```sh
docker compose --env-file release-images.env --env-file /absolute/path/deployment.env up -d clickhouse otel-collector
docker compose --env-file release-images.env --env-file /absolute/path/deployment.env up -d runtime control-plane
```

Deploy each app you want to monitor to enable logging. Redeploy those apps after rotating `BETTER_AUTH_SECRET` to refresh their credentials.

## Querying

```sh
widefleet logs --level error --since 1h --json
widefleet logs --source browser --json
widefleet logs --deployment DEPLOYMENT_UUID --json
widefleet logs --request-id REQUEST_ID --json
widefleet logs --trace-id TRACE_ID --json
widefleet logs --query "connection refused" --since 30m --json
widefleet logs --follow --json
```

Run the commands from your app project. By default, the CLI shows up to 100 records from the past hour. Use `--limit` for 1–500 records and `--since` and `--until` to narrow the time range to a window of up to 30 days. Use `--follow` to see new records as they arrive, including delayed reports.

For automation, use `--json` or query `GET /api/v1/apps/{appId}/logs` with `platform:read` and access to the app. Use `nextCursor` for subsequent pages and keep the same filters.

## Capture, correlation and source maps

The SvelteKit starter reports unexpected errors in the browser and on the server. Use `captureError` for failures you catch in your own code. Filter by deployment to include reports from browser tabs running that build.

Widefleet uses private source maps to show the original file, function and line in a stack trace. If you see only generated code, check that your app uses the starter's error hooks and that Vite produces source maps, then redeploy.

## Storage and failure behavior

ClickHouse retains records for 30 days after ingestion. Restrict access to logs and backups because app messages and stack traces can contain business data.

| Symptom                    | Next step                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `TELEMETRY_NOT_CONFIGURED` | Ask the administrator to enable logging, then deploy the app.                                                       |
| `TELEMETRY_UNAVAILABLE`    | Check ClickHouse and the Collector logs, then retry the query.                                                      |
| Missing records            | Check disk space, Collector export errors and runtime logs. App requests can complete even when log delivery fails. |

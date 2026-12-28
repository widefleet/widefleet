---
title: Troubleshoot an app with runtime logs
description: Find the request behind an app error, trace it to a deployment and collect browser and server logs on Docker Compose.
lastModified: 2026-12-16
---

When a colleague reports that saving a note fails, start with the error
from their request. You can follow it from the browser to the server and
check which version of the app they used.

Sign in as the app owner, a collaborator or an administrator. The local demo
includes logging. On a Compose server, [enable logging](#installation) first.

## Querying

From the app directory, look for errors in the last hour. From another
directory, pass the app name or ID, for example `widefleet logs notes --level error`.

```sh
widefleet logs --level error --since 1h
```

Check the time, message and source. A `browser` entry can come from an older
tab. A `server` entry comes from app code handling a request. A `runtime` entry
can help explain a failure before your handler finishes.

| What you know                    | What to run next                                                                                                                    |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| You can reproduce the error      | Run `widefleet logs --follow`, save the note again, then press Ctrl-C.                                                              |
| You have a `requestId`           | Run `widefleet logs --request-id REQUEST_ID` to include messages at every level for that request.                                   |
| The error started after a deploy | Copy the deployment ID from [history](/guides/deployments#inspect-a-failure) and run `widefleet logs --deployment DEPLOYMENT_UUID`. |
| You saw an error message         | Use `widefleet logs --query "connection refused"` to search the original log text.                                                  |

To verify a fix, repeat the same action with `--follow` running and confirm
that the saved note survives a reload.

### Query from a script

```sh
widefleet logs --source browser --level error --since 1h --json
```

The CLI emits one JSON object per line. Use `--trace-id` to narrow the results
to a trace. By default, queries return up to 100 records. Set `--limit` to
1–500 and use `--since` and `--until` to select up to 30 days.

For the API, use `GET /api/v1/apps/{appId}/logs` with `platform:read` and
access to the app. Pass `nextCursor` as the cursor for the next page and
keep the same filters.

## Capture, correlation and source maps

The SvelteKit starter reports unexpected errors in the browser and on the server. Use `captureError` for failures you catch in your own code. Filter by deployment to include reports from browser tabs running that build.

Widefleet uses private source maps to show the original file, function and line in a stack trace. If you see only generated code, check that your app uses the starter's error hooks and that Vite produces source maps, then redeploy.

## Installation

On Docker Compose, store logs on your server with ClickHouse and the
OpenTelemetry Collector. In your [private environment file](/self-hosting/installation#infrastructure-and-first-start),
set `CLICKHOUSE_READ_PASSWORD` and `CLICKHOUSE_INGEST_PASSWORD` to different
values generated with `openssl rand -hex 32`.

For the bundled PostgreSQL and RustFS setup, replace `COMPOSE_FILE` with this line.

```dotenv
COMPOSE_FILE=infra/compose.base.yaml:infra/compose.postgres.yaml:infra/compose.s3.yaml:infra/compose.rustfs.yaml:infra/compose.telemetry.yaml
```

If you already [selected individual files](/self-hosting/external-services#select-the-installation),
append `:infra/compose.telemetry.yaml` to that list instead.

Create `clickhouse` and `otel-queue` under `PLATFORM_DATA_DIRECTORY`. Give
the Collector ownership of `otel-queue` using the [RustFS ownership command](/self-hosting/installation#start-services)
with `otel-queue` in place of `objects`. Both use UID and GID 10001.
Include both directories in your backups.

From the release checkout, use the same `WF_ENV` and image manifest as the installation.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" up -d clickhouse otel-collector
docker compose --env-file release-images.env --env-file "$WF_ENV" up -d control-plane
docker compose --env-file release-images.env --env-file "$WF_ENV" ps clickhouse otel-collector
```

Check that ClickHouse is healthy and the Collector is running. Redeploy the apps
you want to monitor. Open one and trigger a known log message, then look for
that message with `widefleet logs --follow`. After rotating `BETTER_AUTH_SECRET`,
redeploy those apps to refresh their credentials.

## Storage and failure behavior

ClickHouse retains records for 30 days after ingestion. Restrict access to logs and backups because app messages and stack traces can contain business data.

| Symptom                    | Next step                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `TELEMETRY_NOT_CONFIGURED` | Ask the administrator to enable logging, then deploy the app.                                                       |
| `TELEMETRY_UNAVAILABLE`    | Check ClickHouse and the Collector logs, then retry the query.                                                      |
| Missing records            | Check disk space, Collector export errors and runtime logs. App requests can complete even when log delivery fails. |

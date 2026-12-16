---
title: Database migrations
description: "Run D1 database migrations for Widefleet apps with explicit CLI commands, write the SQL by hand or with Drizzle, and retry safely after a failure."
lastModified: 2026-12-16
---

Write SQL yourself or generate it with an ORM such as Drizzle. You choose when to apply migrations independently of app deployments.

For a new database, deploy the D1 binding first, apply the migrations, then deploy the code that uses the new schema. Keep each migration compatible with the version serving traffic during the update.

## Commands

From the app project, using your ordinary Widefleet login:

```sh
widefleet migrations list DB
widefleet migrations apply DB
```

`DB` selects a binding or an unambiguous `database_name` in `wrangler.jsonc`. `--config PATH` selects another configuration; paths inside it are relative to that file. `--app NAME_OR_UUID` selects an existing app, including an isolated preview. The local database identity must match the selected app's deployed binding. An app owner, granted creator or administrator can run migrations with `platform:write`; reading operation status also requires `platform:read`.

Both commands print each local file's applied or pending status. `--json` emits one operation result; redirected stdout also uses JSON. Progress and the operation ID go to stderr. Failures exit nonzero. `list` reads the D1 schema and history without creating a migration table or applying SQL.

## File configuration

By default, Widefleet reads `migrations/*.sql` and records names in `d1_migrations`. The history table records `id`, `name` and `applied_at`.

```jsonc
{
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "app-data",
      "database_id": "app-data",
      "migrations_dir": "migrations",
      "migrations_pattern": "migrations/*.sql",
      "migrations_table": "d1_migrations",
    },
  ],
}
```

The pattern is relative to the configuration file and must begin with `migrations_dir/`. Supported wildcards are `*` within a path segment and `**` as a complete segment. Other glob syntax is rejected. Migration directories must stay inside the app project and cannot contain symlinks.

Files are ordered by the numeric prefix of their relative path, then by the full path. For example, `2_initial.sql` precedes `10_add_notes.sql`. Migration names are the full paths relative to `migrations_dir`, with `/` separators. Use letters, numbers, underscores, hyphens and dots in path segments. Each operation supports up to 1000 files, 1 MiB of UTF-8 SQL per file and 8 MiB of SQL in total.

## Drizzle v1

Configure Drizzle's output directory as `drizzle`. In the corresponding D1 declaration, set:

```jsonc
{
  "migrations_dir": "drizzle",
  "migrations_pattern": "drizzle/**/migration.sql",
}
```

Then generate, review and commit migrations before applying them:

```sh
pnpm exec drizzle-kit generate
widefleet migrations list DB
widefleet migrations apply DB
```

Widefleet discovers files such as `drizzle/20261008120000_add_notes/migration.sql`. Snapshot JSON files are ignored, and SQL statement-breakpoint comments remain valid SQL comments. Use `drizzle-kit generate` to create the SQL and `widefleet migrations apply` to run it against Widefleet.

## Failure and retry behavior

Widefleet applies each file and its history entry in one transaction. If a file fails, that file rolls back and the run stops. Earlier files stay applied.

Run `widefleet migrations list DB` to see which files are pending. Correct the failed file and run `widefleet migrations apply DB` again. The same steps work after an interrupted run.

Widefleet identifies applied files by name. Keep their names and paths stable, and add a new file for each change. When switching migration tools, reconcile the database history first. Drizzle's `__drizzle_migrations` uses a different format.

## Management API

`POST /api/v1/apps/{appId}/migrations` accepts `action` (`list` or `apply`), `database` (binding name), `databaseId` (the configured ID, or database name when no ID is configured), `table` and `files`. Each file has a `name`; `sql` is required for `apply` and omitted for `list`. Supply a UUID `Idempotency-Key` header. Repeating the same request returns the original job; changing its content with the same key returns a conflict.

Poll `GET /api/v1/apps/{appId}/migrations/{jobId}` for `state`, `message` and `entries`. Jobs do not activate code or update network/app connection permissions. The agent checks the current runtime binding again before executing, so a queued migration cannot silently follow a binding that has changed identity.

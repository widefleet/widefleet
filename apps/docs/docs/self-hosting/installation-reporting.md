---
title: Installation reporting
description: Preview a usage report and manage reporting for your installation, cloud installer and CLI.
lastModified: 2026-12-28
---

By default, Widefleet sends usage statistics and sanitized error reports to PostHog in the EU. Cloud installers also report when setup starts and how it ends. Reports exclude app data, logs, credentials and personal account details.

## Manage reporting

Installation administrators can preview a sample report with `GET /api/v1/reporting/preview` and manage preferences with `GET` and `PUT /api/v1/reporting`.

- **Installation** — Set `PLATFORM_USAGE_REPORTING` and `PLATFORM_CRASH_REPORTING` to `true` or `false` in your deployment environment. Recreate the control plane and runtime to apply these overrides.
- **Cloud installer** — To skip setup reports, set `PLATFORM_USAGE_REPORTING=false` in the installer's environment before it starts.
- **CLI** — Check `widefleet telemetry status`. Use `widefleet telemetry disable` or `widefleet telemetry enable` to change it.

---
title: Runtime compatibility
description: Check a Workers project or Node.js dependency before deploying it to self-hosted Widefleet.
lastModified: 2026-12-28
---

Widefleet runs apps built for the Workers API. Self-hosted installations use
[workerd](https://github.com/cloudflare/workerd), the open-source Workers runtime. If
your project already exports a `fetch` handler, you can start with that entry point. For
an app that starts an HTTP server, move the request handling into `fetch` and return a
Web `Response`.

## Check an existing Workers project

Open `wrangler.jsonc` and compare your app with the
[supported configuration](/reference/configuration).

| If your app uses          | What to check                                                                                                                           |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| A Worker and static files | Set `main` to the Worker entry point and `assets.directory` to the built files.                                                         |
| D1, R2 or KV              | Declare the bindings in `d1_databases`, `r2_buckets` or `kv_namespaces`. Use the same binding names in your code.                       |
| Secrets                   | List the names in `secrets.required` and set their values in the app's **Secrets** tab.                                                 |
| Scheduled jobs            | Move scheduled work into a [Workflow](/guides/workflows#run-a-workflow-on-a-schedule) and set `workflows[].schedules` for self-hosting. |
| Queues or Durable Objects | Use a [Workflow](/guides/workflows) for background jobs and D1 for shared state.                                                        |
| External APIs             | Allow the destinations in [network permissions](/guides/network).                                                                       |
| Calls to other apps       | Connect to the target through [app services](/guides/app-services).                                                                     |

On Cloudflare installations, you can also set
[CPU and subrequest budgets](/reference/configuration#dynamic-worker-execution-limits).

## Node.js compatibility

Apps with a compatibility date of `2026-08-04` or later can use Node.js
built-ins such as `node:crypto` by default. For an earlier date, include
`"compatibility_flags": ["nodejs_compat"]` in `wrangler.jsonc`.

Choose packages that run in a Worker. For packages that rely on native
Node.js add-ons or child processes, look for a Web API or a Workers build.

## Verify the app

From the app directory, deploy a [preview](/reference/previews) of an existing
app or follow the [app development guide](/guides/app-development) for a new
one. Open the URL, exercise the routes that use your dependencies and check
the [application logs](/self-hosting/runtime-logs) if a request fails.

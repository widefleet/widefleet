---
title: Runtime compatibility
description: Choose APIs for storage, background work and communication between Widefleet apps.
lastModified: 2026-12-16
---

## Can I deploy an existing app?

Widefleet Cloud, Docker Compose and Kubernetes run the same Worker project.
Check how your app handles a request.

- **Already a Worker?** Point `main` in [`wrangler.jsonc`](/reference/configuration#minimal-app-configuration) to the entry module. Check the bindings below against the services your app uses.
- **Starts a server with `listen()`?** Adapt the HTTP handler to accept a `Request` and return a `Response`. The [starters](/guides/app-development) show how to do this with SvelteKit or TanStack Start.

For example, a dashboard that saves uploads to local disk can store those files
in R2. Declare the bucket in your app configuration and use its binding in `env`.

## Choose an API

| Task                               | API                                    | What you can do                                                                                                      |
| ---------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Query relational data              | D1                                     | Use prepared statements, batches, raw rows and sessions. Apply schema changes with [migrations](/guides/migrations). |
| Store files                        | R2                                     | Read and write objects, metadata and byte ranges. Use conditional operations and multipart uploads.                  |
| Look up values by key              | KV                                     | Store text, JSON, bytes and metadata. Read multiple keys or list a prefix.                                           |
| Run recurring or long-running work | [Workflows](/guides/workflows)         | Export a `WorkflowEntrypoint` and use steps, timers, events and schedules.                                           |
| Call another app                   | [App services](/guides/app-services)   | Export a `WorkerEntrypoint` and pass data through its methods. Use `fetch()` for HTTP request and response bodies.   |
| Call an external API               | [Network permissions](/guides/network) | Grant the backend origin for server requests or the browser origin for client requests.                              |

When porting a Worker, use SQL queries for D1 exports and standard R2 encryption.
Widefleet's app bindings exclude D1 `dump()`, customer-provided R2 encryption
keys and custom Durable Object namespaces.

## Node.js compatibility

Set `compatibility_date` to `2026-08-04` or later to use Node.js built-ins such as
`node:crypto`. For an earlier date, include `"compatibility_flags": ["nodejs_compat"]`
in `wrangler.jsonc`. Use storage bindings for files and data shared across requests.

## Package size

The CLI bundles the Worker entry module for deployment. If you upload modules
through the API, use an ES module as the entry point. A package can contain
up to 32 runtime modules and 500 source maps, with a maximum of 20 MiB per file.
Put static files in your [asset directory](/reference/configuration#minimal-app-configuration).

## Request cancellation

When a client disconnects before the app sends response headers, Widefleet
aborts `request.signal`. Pass the signal to downstream requests so they can
stop work too.

```ts
return env.SERVICE.fetch(url, { signal: request.signal });
```

If you stop reading a response after receiving its headers, cancel the response
body to release the stream.

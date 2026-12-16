---
title: Workflows
description: Declare durable background work and manage Workflow instances.
lastModified: 2026-12-04
---

## Declare and export a Workflow

Add a standard `workflows` entry to the app's Wrangler configuration:

```jsonc
{
  "name": "example",
  "main": "worker.ts",
  "compatibility_date": "2026-12-01",
  "assets": { "directory": "public", "binding": "ASSETS" },
  "workflows": [{ "binding": "PROCESS", "name": "process", "class_name": "Process" }],
}
```

The configured main module must export both the ordinary Worker handler and the named Workflow class:

```ts
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

type Parameters = { message: string };
type Environment = { PROCESS: Workflow<Parameters> };

export class Process extends WorkflowEntrypoint<Environment, Parameters> {
  async run(event: WorkflowEvent<Parameters>, step: WorkflowStep) {
    const message = await step.do("prepare", async () => event.payload.message.trim());
    const approval = await step.waitForEvent<{ accepted: boolean }>("approval", {
      type: "approval",
      timeout: "1 day",
    });
    return step.do("finish", async () => ({ message, accepted: approval.payload.accepted }));
  }
}

export default {
  async fetch(request: Request, env: Environment) {
    if (request.method !== "POST") return new Response("Use POST", { status: 405 });
    const instance = await env.PROCESS.create({ params: { message: "Example" } });
    return Response.json({ id: instance.id });
  },
};
```

For this standalone example, save the files as `wrangler.jsonc` and `worker.ts`, create the configured asset directory, and deploy from that directory with your ordinary login:

```sh
mkdir -p public
widefleet deploy
```

The CLI runs the project's `build` script when package.json defines one, then bundles `worker.ts`. For generated framework Workers, use a main-module wrapper that re-exports the generated default handler and your Workflow classes, and generate the framework Worker in the `build` script. The platform validates every declared Workflow export before activating a deployment. Cross-script Workflow declarations are not supported; each app owns its bindings.

## Run a Workflow on a schedule

Add `schedules` to start an instance at fixed times, here at 07:00 UTC on weekdays:

```jsonc
{
  "workflows": [
    {
      "binding": "REPORT",
      "name": "report",
      "class_name": "Report",
      "schedules": ["0 7 * * MON-FRI"],
    },
  ],
}
```

Schedules use [Cloudflare's cron syntax](https://developers.cloudflare.com/workers/configuration/cron-triggers/#supported-cron-expressions)
in UTC. Name weekdays, as in `MON-FRI`. Each instance receives its scheduled time in
`event.schedule.scheduledTime` and appears in `widefleet workflows list report` with an ID
such as `scheduled-20261207T0700Z-3f2a9c1b`.

These instances run without a person. To work with a person's connected accounts on a
schedule, [give each person their own schedule](#give-each-person-their-own-schedule).

## Give each person their own schedule

Create a schedule from app code when a person turns an automation on. It works for that
person: Widefleet asks them first, on their open page of the app or in their AI client, and
each occurrence starts an instance that uses their connected accounts.

```ts
const result = await env.SORT.schedule("0 7 * * MON-FRI", {
  id: `sort-${caller.id}`,
  params: { folder: "Inbox" },
});
```

`result.status` is `scheduled`, `declined` when the person said no, or `approval_required`
when nobody could be asked. Scheduling an existing ID replaces that schedule. Each
occurrence runs on the deployed version and receives `event.schedule` and the `params`.

`listSchedules()` returns every schedule with the person it works for and its next run.
`cancelSchedule(id)` removes one; instances it already started continue. A schedule
created without a person, for example from a Workflow's steps, starts instances without one.

Manage schedules from the CLI or on the app's **Workflows** page:

```sh
widefleet workflows schedules sort
widefleet workflows cancel-schedule sort sort-PERSON_ID
```

## Work for the person who started it

An instance that app code creates while handling a signed-in person's request, or
an agent's call through [MCP](/guides/mcp), works for that person for 24 hours.
Its steps receive them in `this.ctx.props.caller`, and the
[app services](/guides/app-services) and [templates](/guides/app-templates) they
call use that person's connected accounts, as the request did:

```ts
import type { MAIL } from "./mail.d.ts";

type SortEnvironment = { MAIL: MAIL };
type SortParameters = { ids: string[] };

export class Sort extends WorkflowEntrypoint<SortEnvironment, SortParameters> {
  async run(event: WorkflowEvent<SortParameters>, step: WorkflowStep) {
    const result = await step.do("archive", () => this.env.MAIL.archive(event.payload.ids));

    if (result.status === "approval_required") return { archived: false };

    return { archived: true };
  }
}
```

When a change needs the person's approval, Widefleet asks on their open page of the
app. If nobody answers in time, the call returns `{ status: "approval_required" }`.

Instances from the `schedules` you declare, from the CLI, the API or the app detail page,
and from another instance's steps work without a person. After 24 hours, calls from the
instance work without a person too; templates then return `authentication_required`.

## Manage instances

App code can use `create`, `createBatch`, `get`, `deleteBatch`, and instance `status`, `sendEvent`, `pause`, `resume`, `restart`, `terminate`, and `delete`. Batch methods accept 1–100 entries. Instance IDs are scoped to an app and Workflow name. Creation supports native retention and location options.

The CLI resolves `--app NAME_OR_ID` or the current project's name. Create the two JSON payload files used by this example:

```sh
printf '%s\n' '{"message":"Example"}' > parameters.json
printf '%s\n' '{"accepted":true}' > approval.json
```

Create an instance, then approve it:

```sh
widefleet workflows definitions
widefleet workflows create process --id example-1 --params parameters.json
widefleet workflows list process
widefleet workflows status process example-1
widefleet workflows send-event process example-1 approval --payload approval.json
widefleet workflows status process example-1
```

After completion, `status` returns the output `{ "message": "Example", "accepted": true }`. For lifecycle controls, restart the instance so that it waits for a new approval before pausing or terminating it:

```sh
widefleet workflows restart process example-1
widefleet workflows pause process example-1
widefleet workflows resume process example-1
widefleet workflows terminate process example-1
widefleet workflows delete process example-1
```

Commands print JSON. `--no-wait` returns a queued operation; `widefleet workflows operation OPERATION_UUID` retrieves its outcome. `list --cursor CURSOR` requests the next page. Restart without a step selector begins again from the first step on the instance's original code version and may repeat side effects.

The app detail page exposes the same operations. Requests remain visibly pending until the fleet agent confirms their outcome. Workflow names from earlier deployments can still be entered to manage their existing instances.

HTTP management endpoints are:

| Endpoint under `/api/v1/apps/{appId}` | Purpose                                                        |
| ------------------------------------- | -------------------------------------------------------------- |
| `GET /workflows`                      | Current declarations                                           |
| `POST /workflows/query`               | Queue a `list`, `status` or `schedules` query; `platform:read` |
| `POST /workflows`                     | Queue a mutation; `platform:write`                             |
| `GET /workflows/operations/{jobId}`   | Read a queued operation's state and result                     |

POST bodies contain a `request` object, for example `{"request":{"action":"create","workflow":"process","id":"example-1","params":{"message":"Example"}}}`. Supply a UUID `Idempotency-Key` header. All endpoints require management access to the app. Management payloads are JSON and bounded to 64 KiB; app-side bindings retain native structured-clone values. Management renders non-JSON outputs with `$type` tags (for example `BigInt`, `Map`, and binary values); repeated object references use `$ref` indices. Listings return instance summaries; use `status` for the output.

## Restart from a step

Selective restart requires CLI and control plane 0.3.2 or newer and app runtime 0.2.2 or newer. Existing fleets retain their selected runtime when the control plane is upgraded; an administrator must [update the app runtime](/reference/runtime) with `widefleet runtime update 0.2.2`. Confirm the active version with `widefleet runtime status` before using selective restart.

Use selective restart to repeat part of an instance while retaining earlier step results. The target must already exist in that instance's execution history. These examples use the Workflow definition and JSON files above; create a separate instance so that it has not been deleted by the lifecycle example:

```sh
widefleet workflows create process --id example-restart-1 --params parameters.json
widefleet workflows send-event process example-restart-1 approval --payload approval.json
widefleet workflows status process example-restart-1
```

Once `status` reports `complete`, repeat only `finish`:

```sh
widefleet workflows restart process example-restart-1 --from-step-name finish
widefleet workflows status process example-restart-1
```

The instance completes again with the original prepared message and approval. It does not wait for another approval. From an app handler with access to `env.PROCESS`, the equivalent call is:

```ts
const instance = await env.PROCESS.get("example-restart-1");
await instance.restart({ from: { name: "finish" } });
```

The selector supports repeated names and different step types:

| Binding/API field | CLI flag            | Meaning                                                                                |
| ----------------- | ------------------- | -------------------------------------------------------------------------------------- |
| `from.name`       | `--from-step-name`  | Exact step name from the app, including an empty name. Required for selective restart. |
| `from.count`      | `--from-step-count` | Positive, one-based occurrence of that name and type. Defaults to `1`.                 |
| `from.type`       | `--from-step-type`  | `do`, `sleep` or `waitForEvent`. Defaults to `do`; `sleep` also selects `sleepUntil`.  |

To request a new approval, restart the event-wait step and then send a fresh event:

```sh
widefleet workflows restart process example-restart-1 \
  --from-step-name approval --from-step-type waitForEvent
widefleet workflows send-event process example-restart-1 approval --payload approval.json
widefleet workflows status process example-restart-1
```

In the app's **Workflows** section, choose **Restart from a step**, enter the instance ID and step name, and select the occurrence and type. The request remains pending until the agent confirms it.

For HTTP management, send the same selector to `POST /api/v1/apps/{appId}/workflows` with the authorization and `Idempotency-Key` header described above:

```json
{
  "request": {
    "action": "restart",
    "workflow": "process",
    "id": "example-restart-1",
    "from": { "name": "finish", "count": 1, "type": "do" }
  }
}
```

The selected step and subsequent steps in execution history run again, including later steps in parallel branches. Earlier completed results are reused. Restart keeps the original instance input and pinned app code; deploying a fix does not change the code of this instance. Repeated external writes must tolerate repetition. Buffered, unconsumed events are cleared on restart; restarting an event wait requires a fresh event.

Step options are evaluated again on selective restart. A restarted `sleep` waits its duration again. For `sleepUntil`, an expression such as `Date.now() + 60000` produces a new future deadline. A fixed deadline returned by an earlier retained step remains unchanged and fails if it has expired. Ordinary recovery after a runtime crash retains the already scheduled options and deadlines.

If the target is missing, the request fails without resetting the instance. Check the exact name, type and occurrence against the path that ran; a step in an unvisited branch cannot be selected. After restart, use `status` to observe the new run. Delete the instance with `widefleet workflows delete process example-restart-1` when its retained results are no longer needed.

## Persistence and permissions

A trusted native Workflow drives the app coroutine through a scoped RPC session. App code and callbacks execute inside a separate Dynamic Worker with the existing storage facades, app connection grants, telemetry and egress policy. celld owns retries, durable step results, event buffering and timers.

Native checkpoints record command identities, their batch order and which parallel result was delivered next. Replay matches each step by its name, type and occurrence count, holding early commands until their recorded turn. Committed callback results reconstruct the app coroutine without re-executing committed callbacks. Step names and occurrence counts exposed to app callbacks retain their original values. Parallel branches whose registration order can vary must use distinct step names; repeated uses of the same name and type must retain their order across replay. Side effects outside steps can repeat during replay; side effects inside an uncommitted or retried step must also tolerate repetition.

Each instance pins its immutable app version. Redeployment and rollback affect new instances. Existing instances keep their code and declared storage resources, even if a later deployment removes the Workflow or storage declaration. The current network policy and still-granted app connections are selected when a Workflow session is reconstructed.

The agent retains resource declarations from Workflow-bearing app versions until the app is deleted. App deletion gates new creation, deletes the app's native Workflow instances, and then removes published files and resources through the existing removal process. Instance metadata can outlive the native engine's result retention and appear as `expired` in listings. Deleting an expired instance removes its catalog entry and releases its ID for reuse. Runtime limits, including native value-size bounds, still apply; internal checkpoint and start envelopes consume part of those bounds.

Management request IDs have durable receipts. A retry returns the recorded result. If a process dies after recording intent but before recording the native operation's outcome, the retry reports an unknown outcome and does not repeat the mutation. Inspect the instance before submitting a new request ID, especially for events and restarts.

## Supported step API and limits

Supported operations are `step.do`, `step.sleep`, `step.sleepUntil` and `step.waitForEvent`, including parallel branches, repeated step names, native static-delay retry policies, callback attempt context and `NonRetryableError`. `sleepUntil` requires a future deadline when scheduled, as in celld. Do not nest step calls inside a `step.do` callback.

Short global `setTimeout` waits and `fetch` calls (including response body methods such as `json()` and `text()`) can run between steps while another branch waits for an event. They repeat on replay. Command delivery has a 60-second timeout; use durable steps for longer work. Put other asynchronous I/O, such as direct app service calls, Node APIs and manual stream reads, inside `step.do`, and use `step.sleep` for durable delays.

Function-valued retry delays, step rollback handlers and rollback-on-termination are not supported. Unsupported options are rejected. Workflow facets and Workflow bindings to other apps are not part of this interface.

Cloudflare's `@cloudflare/dynamic-workflows` helper cannot directly supply this transport on celld 0.6.2: dynamic Workflow entrypoint lookup and native step-object transport are unavailable. The platform preserves the supported app API with its own transport.

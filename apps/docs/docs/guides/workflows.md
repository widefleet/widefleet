---
title: Workflows
description: Wait for an approval, run a Workflow on a schedule and restart a failed step without repeating earlier work.
lastModified: 2026-12-17
---

A Workflow can wait for an approval after the person who submitted the request
closes the app. Widefleet saves the completed steps and resumes the run when
the approval arrives.

| What starts the work?                          | Use                                                                                            |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| A request in your app                          | [Create an instance](#wait-for-an-approval) and send it an event when someone responds.        |
| A fixed time for the whole app                 | [Declare a schedule](#run-a-workflow-on-a-schedule) in `wrangler.jsonc`.                       |
| A person enabling automation for their account | [Ask for approval](#give-each-person-their-own-schedule) when the person sets up the schedule. |

## Wait for an approval

This example takes a message, waits up to one day for an approval and returns
the decision with the message. Use an empty project directory and a
[connected CLI](/getting-started/installation#connect-and-deploy). Save this
as `wrangler.jsonc`. Choose an unused app name in your organization.

```jsonc
{
  "name": "example",
  "main": "worker.ts",
  "compatibility_date": "2026-12-01",
  "assets": { "directory": "public", "binding": "ASSETS" },
  "workflows": [{ "binding": "PROCESS", "name": "process", "class_name": "Process" }],
}
```

Save the handler and the exported `Process` class together in `worker.ts`. The
`class_name` in the configuration must match the export exactly.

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

Put work that changes data inside `step.do`. Code between steps can run
again when the Workflow resumes. For example, give a payment request an
idempotency key so a retry charges the customer only once.

Create the configured assets directory and deploy. If you already have a
framework app, keep its existing handler and export the Workflow class from
the same entry module.

```sh
mkdir -p public
widefleet deploy
widefleet workflows definitions
```

Look for `process`. The CLI uses this name, while app code uses the `PROCESS`
binding. A POST to the app starts an instance and returns its ID. To try the
same flow from the CLI, start a run with a message.

```sh
printf '%s\n' '{"message":"Example"}' > parameters.json
widefleet workflows create process --id example-1 --params parameters.json
widefleet workflows status process example-1
```

The run waits for an `approval` event. Send the decision to that same instance.

```sh
printf '%s\n' '{"accepted":true}' > approval.json
widefleet workflows send-event process example-1 approval --payload approval.json
widefleet workflows status process example-1
```

Once the run completes, its output is `{ "message": "Example", "accepted": true }`.
If the run is still in progress, check `status` again. Use a fresh ID to try
a second request. If the day passes without a response, the wait times out
and this example stops before `finish`.

## Restart from a step

Suppose the approval arrived but the service that records the decision was
unavailable. Once the service recovers, restart at `finish` to keep the original
decision. You can try this on the completed `example-1` run.

```sh
widefleet workflows restart process example-1 --from-step-name finish
widefleet workflows status process example-1
```

The result contains the same message and decision. To ask for a new
decision, [restart the approval step](/reference/workflows#restart-from-a-step).

A restart runs the selected step and everything after it again, using the
original input and code. To run a fix you just deployed, start a new instance.
Resumed runs use current network permissions, app connections and secrets.

## Run a Workflow on a schedule

Use a fixed schedule for work that belongs to the app, such as preparing a
weekday report. Each run starts without a signed-in person. To check the
timing before adding your report code, add this class to `worker.ts` alongside
`Process`. It returns the scheduled time in UTC even if the run starts later.

```ts
export class Report extends WorkflowEntrypoint {
  async run(event: WorkflowEvent<unknown>, step: WorkflowStep) {
    const time = event.schedule?.scheduledTime ?? event.timestamp.getTime();
    return step.do("report date", async () => new Date(time).toISOString());
  }
}
```

Replace only the `workflows` field in `wrangler.jsonc`. Keep the other fields
from the first example. This schedule starts one instance at 07:00 UTC each weekday.

```jsonc
{
  "workflows": [
    { "binding": "PROCESS", "name": "process", "class_name": "Process" },
    {
      "binding": "REPORT",
      "name": "report",
      "class_name": "Report",
      "schedules": ["0 7 * * MON-FRI"],
    },
  ],
}
```

Schedules run in UTC. The five fields specify minute, hour, day of the month,
month and weekday. Deploy the app and try the report immediately.

```sh
widefleet deploy
widefleet workflows create report --id test-report
widefleet workflows status report test-report
```

The manual run verifies the class and returns its start time. To verify the
schedule itself, wait for the next weekday run and find its
`scheduled-` ID with `widefleet workflows list report`. Use that ID in place
of `test-report` to check the scheduled time, for example `2026-12-07T07:00:00.000Z`.

## Give each person their own schedule

If each colleague wants a report from their own connected account, let them
opt in individually. Widefleet asks them to approve the schedule in
the app or their AI client.

For the report above, remove the fixed `schedules` field if you only want
personal reports. Generate the types for the [service method](/guides/app-services#user-identity)
you'll add to the same project.

```sh
mkdir -p src
widefleet types
```

Add this class alongside `Report` in `worker.ts`. The method checks that a
person is signed in. Widefleet associates that person with the schedule.

```ts
import { WorkerEntrypoint } from "cloudflare:workers";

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

Run `widefleet deploy`. Ask a signed-in colleague to call
`Reports.enableWeekdayReport` through [MCP](/guides/mcp#use-app-services).
Check the `status` field in the response.

| Result              | What to show the person                                     |
| ------------------- | ----------------------------------------------------------- |
| `scheduled`         | Confirm the next run using `schedule.next`.                 |
| `declined`          | Keep their previous settings.                               |
| `approval_required` | Ask them to open the app and try again so they can approve. |

After approval, run `widefleet workflows schedules report`. Look for the
person's name and the next weekday at 07:00 UTC. Each call that a person approves creates a new schedule.

To stop future runs, copy the ID from the list and run
`widefleet workflows cancel-schedule report SCHEDULE_ID`. Check the list again.
Runs that already started can finish.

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

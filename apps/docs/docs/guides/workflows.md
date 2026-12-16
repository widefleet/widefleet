---
title: Workflows
description: Wait for an approval, run a Workflow on a schedule and restart a failed step without repeating earlier work.
lastModified: 2026-12-16
---

A Workflow can wait for an approval after the person who submitted the request
closes the app. Widefleet saves the completed steps and resumes the run when
the approval arrives.

| What starts the work?                          | Use                                                                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A request in your app                          | [Create an instance](#declare-and-export-a-workflow) and send it an event when someone responds. |
| A fixed time for the whole app                 | [Declare a schedule](#run-a-workflow-on-a-schedule) in `wrangler.jsonc`.                         |
| A person enabling automation for their account | [Ask for approval](#give-each-person-their-own-schedule) when the person sets up the schedule.   |

## Declare and export a Workflow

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
a second request.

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

Fixed schedules run without a person. To use a colleague's connected account,
[give them a personal schedule](#give-each-person-their-own-schedule).

## Give each person their own schedule

For an automation that sorts a person's inbox, use their connected account.
Call `schedule` when they turn on the automation. Widefleet asks for approval
in their open app or AI client.

This example assumes your app already has a `SORT` Workflow binding named
`sort`. Use the verified caller's ID so each person can change their schedule
independently.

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

## Manage instances

Use the app's **Workflows** page or run the CLI in the project directory.
To inspect another app, pass `--app NAME_OR_ID`. An instance ID belongs to one
Workflow in one app. Use the original Workflow name to find older runs.

| Goal                                      | Command for the approval example                                                                |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Find runs                                 | `widefleet workflows list process`                                                              |
| Read one result                           | `widefleet workflows status process example-1`                                                  |
| Repeat part of a run                      | [Restart from a step](#restart-from-a-step)                                                     |
| Repeat the whole run on its original code | `widefleet workflows restart process example-1`                                                 |
| Pause or resume an active run             | `widefleet workflows pause process example-1` or `widefleet workflows resume process example-1` |
| Stop a run                                | `widefleet workflows terminate process example-1`                                               |
| Remove a finished run and its result      | `widefleet workflows delete process example-1`                                                  |

Commands return JSON. For the next page, pass `--cursor CURSOR` to `list`.
With `--no-wait`, follow the queued operation with
`widefleet workflows operation OPERATION_UUID`.

In app code, use `create`, `createBatch`, `get` and `deleteBatch` on the binding.
Batch calls accept 1–100 entries. On each instance, use `status`, `sendEvent`,
`pause`, `resume`, `restart`, `terminate` or `delete`.

### Management API

| Endpoint under `/api/v1/apps/{appId}` | Purpose                                                        |
| ------------------------------------- | -------------------------------------------------------------- |
| `GET /workflows`                      | Current declarations                                           |
| `POST /workflows/query`               | Queue a `list`, `status` or `schedules` query; `platform:read` |
| `POST /workflows`                     | Queue a mutation; `platform:write`                             |
| `GET /workflows/operations/{jobId}`   | Read a queued operation's state and result                     |

POST bodies contain a `request` object, for example `{"request":{"action":"create","workflow":"process","id":"example-1","params":{"message":"Example"}}}`. Supply a UUID `Idempotency-Key` header. All endpoints require management access to the app. Management payloads are JSON and bounded to 64 KiB; app-side bindings retain native structured-clone values. Management renders non-JSON outputs with `$type` tags (for example `BigInt`, `Map`, and binary values); repeated object references use `$ref` indices. Listings return instance summaries; use `status` for the output.

## Restart from a step

If the final step fails after someone has approved a request, you can rerun
that step and keep the decision. Try it with a new run using the JSON files
from the [approval example](#declare-and-export-a-workflow).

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

In the app's **Workflows** section, choose **Restart from a step**, enter the instance ID and step name, and select the occurrence and type. Check the instance status to follow the new run.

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

The selected step and subsequent steps in execution history run again, including later steps in parallel branches. Earlier completed results are reused. Restart keeps the original instance input and pinned app code; deploying a fix does not change the code of this instance. Use an idempotency key for external writes that could run again. Buffered, unconsumed events are cleared on restart; restarting an event wait requires a fresh event.

Step options are evaluated again on selective restart. A restarted `sleep` waits its duration again. For `sleepUntil`, an expression such as `Date.now() + 60000` produces a new future deadline. A fixed deadline returned by an earlier retained step remains unchanged and fails if it has expired. Ordinary recovery after a runtime crash retains the already scheduled options and deadlines.

If the target is missing, the request fails without resetting the instance. Check the exact name, type and occurrence against the path that ran; a step in an unvisited branch cannot be selected. After restart, use `status` to observe the new run. Delete the instance with `widefleet workflows delete process example-restart-1` when its retained results are no longer needed.

## Persistence and permissions

Widefleet saves completed step results. When an instance resumes, it reuses
those results and continues with the remaining work. Give parallel steps
distinct names so Widefleet can match them on replay.

Each instance runs the app version it started with. Deployments and rollbacks
apply to new instances. Resumed instances use the current network permissions,
app connections and secrets.

When you retry a management request, reuse its `Idempotency-Key`. If the
outcome is unknown, check the instance before sending another event or
restart request. Delete an expired instance to reuse its ID.

## Supported step API and limits

| Method              | When to use it                                                          |
| ------------------- | ----------------------------------------------------------------------- |
| `step.do`           | Call a service, write data or perform other work that may need a retry. |
| `step.sleep`        | Wait for a duration, such as the interval between reminders.            |
| `step.sleepUntil`   | Wait until a specific time in the future.                               |
| `step.waitForEvent` | Resume when a person or service supplies an event.                      |

Keep steps at the top level of `run`. Code between steps can run again when
the instance resumes. For an external write, use an idempotency key so that
retrying the step has the same effect as running it once.

Set a retry limit and delay for temporary failures. For errors that need
a change to the input, throw `NonRetryableError`.

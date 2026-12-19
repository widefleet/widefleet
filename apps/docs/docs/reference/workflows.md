---
title: Workflow reference
description: Find Workflow commands, step methods, schedule options and API requests for managing runs and retrying individual steps.
lastModified: 2026-12-17
---

Use the Workflow name and instance ID to find a run. The examples below
use `process` and `example-1` from [Wait for an approval](/guides/workflows#wait-for-an-approval).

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

## Workflow graphs

Run `widefleet workflows definitions` or call `GET /workflows` under the
[management API](#management-api) to read the definitions shown in the
[dashboard](/guides/workflows#read-the-workflow-graph). When available, `graph`
describes the structure of the deployed code. It does not record which paths
a particular instance took.

The CLI and template builder analyze the bundled JavaScript at deployment
without running the app. Each entry in `graph` has a `kind`.

- `do`, `sleep`, `sleepUntil` and `waitForEvent` describe steps. Statically
  known options can include `duration`, `eventType`, `timeout`, `retries`
  (the retry limit), `delay` and `backoff`.
- `if`, `switch`, `try`, `loop`, `map` and `chain` contain labeled `paths`
  with their own `nodes`. A `chain` describes promise callbacks. A single
  `loop` path in a loop represents a `do…while` body. A block can include
  a simple `condition`. A `terminal` block has no continuation in its scope.
- `exit` records a `return`, `throw`, `break`, `continue` or switch fallthrough
  in `action`.
- `call` contains the `nodes` of a helper and a numeric `definition`. A `ref`
  with the same `definition` reuses that body at another call site. Different
  arguments can produce distinct bodies for the same helper. A `terminal`
  call or reference marks a helper that always throws. An enclosing `catch`
  can still handle the error.
- `parallel` contains `lanes`. Each lane has `nodes`, a zero-based start row
  (`starts`) and an exclusive end row (`resolves`). These rows record where
  the code starts and awaits work. They do not measure elapsed time. The
  `mode` identifies `await`, `all`, `allSettled`, `race` or `any`. A `work`
  lane represents intervening work. A `barrier` marks another await that
  separates operations.
- `start` groups work under a numeric `id`. A `wait` refers to starts by
  `ids` and records the wait `mode`. These nodes preserve dependencies
  across blocks and repeated waits. Task and definition IDs are local to
  one diagram and cannot identify a run or restart a step.

For a step named at runtime, `name` is `null`. The graph shows the fixed prefix
from `namePrefix`, such as `item-…`, or **Dynamic name** if no prefix is available.
When restarting from a step, use its full name from the instance history.

**Partial graph** (`graphPartial: true`) means Widefleet could identify only
some of the flow. For example, a dynamically assembled list of promises can
leave starts without a known wait.

You can still manage runs without a graph. For an older deployment, deploy the
app again with the current CLI. Widefleet discards a diagram it cannot parse
or whose format it does not support. Bundles over 4 MiB and uploads that omit
graph data have no graph. Smaller bundles can also exceed the memory available
to the template builder’s analyzer.

## Schedules

Use [fixed schedules](/guides/workflows#run-a-workflow-on-a-schedule) for
app-wide work. For schedules created by the app, use these binding methods.

| Method                           | Result                                                                                                                                          |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `schedule(cron, { id, params })` | Creates or replaces a schedule by ID. With a verified caller, Widefleet asks that person for approval. Without one, runs have no user identity. |
| `listSchedules()`                | Lists all schedules created on this binding, including `person` and the next run in `next`.                                                     |
| `cancelSchedule(id)`             | Stops future occurrences and returns `{ cancelled }`.                                                                                           |

Each occurrence starts on the deployed version. The handler receives
`event.schedule` and the supplied parameters in `event.payload`.

## Step methods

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

Give parallel steps distinct names so Widefleet can match them on replay.

## Management API

| Endpoint under `/api/v1/apps/{appId}` | Purpose                                                         |
| ------------------------------------- | --------------------------------------------------------------- |
| `GET /workflows`                      | Current declarations and available graphs                       |
| `POST /workflows/query`               | Queue a `list`, `status` or `schedules` query (`platform:read`) |
| `POST /workflows`                     | Queue a mutation (`platform:write`)                             |
| `GET /workflows/operations/{jobId}`   | Read a queued operation's state and result                      |

All endpoints require management access to the app. For POST requests,
send a JSON body up to 64 KiB with a `request` object. Supply a UUID in
`Idempotency-Key` and reuse it when retrying the same request.

```json
{
  "request": {
    "action": "create",
    "workflow": "process",
    "id": "example-1",
    "params": { "message": "Example" }
  }
}
```

Check `status` for the output or before retrying an event or restart whose
outcome is uncertain. App bindings preserve structured-clone values. The
management API represents values such as `BigInt`, `Map` and binary data with
`$type` tags and repeated references with `$ref` indices.

## Restart from a step

A restart keeps the original input and app code. Completed results before
the selected step are reused. The selected step and later steps run again,
including later steps in parallel branches. Use idempotency keys for external
writes. Restart clears buffered events, so send a fresh event when restarting a wait.

To repeat only the final step from an app handler, use the instance binding.

```ts
const instance = await env.PROCESS.get("example-1");
await instance.restart({ from: { name: "finish" } });
```

Use these fields to identify a repeated step by name, type and occurrence.

| Binding/API field | CLI flag            | Meaning                                                                                |
| ----------------- | ------------------- | -------------------------------------------------------------------------------------- |
| `from.name`       | `--from-step-name`  | Exact step name from the app, including an empty name. Required for selective restart. |
| `from.count`      | `--from-step-count` | Positive, one-based occurrence of that name and type. Defaults to `1`.                 |
| `from.type`       | `--from-step-type`  | `do`, `sleep` or `waitForEvent`. Defaults to `do`. Use `sleep` for `sleepUntil`.       |

To request a new approval, restart the event-wait step and then send a fresh event.

```sh
widefleet workflows restart process example-1 \
  --from-step-name approval --from-step-type waitForEvent
widefleet workflows send-event process example-1 approval --payload approval.json
widefleet workflows status process example-1
```

In the app's **Workflows** section, open **…** and choose **Restart from a step**, enter the instance ID and step name, and select the occurrence and type. Check the instance status to follow the new run.

For HTTP management, send the same selector to `POST /api/v1/apps/{appId}/workflows` with the authorization and `Idempotency-Key` header in [Management API](#management-api).

```json
{
  "request": {
    "action": "restart",
    "workflow": "process",
    "id": "example-1",
    "from": { "name": "finish", "count": 1, "type": "do" }
  }
}
```

When you restart a `sleep`, the wait starts over. A `sleepUntil` deadline
computed with `Date.now() + 60000` moves forward, while a deadline from a
retained result stays fixed and fails if it has passed. Automatic recovery
after an interruption keeps the original options and deadlines.

If the step isn't found, the instance stays unchanged. Check the name, type
and occurrence against the branch that ran. Use `status` to follow the restart.

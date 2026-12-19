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

## Read the Workflow graph

Open **Workflows** in your app and select **process**. The dashboard loads
runs when the list is visible. The graph shows `prepare`, `approval` and `finish` in order,
even before the first run. On small screens, select **Graph** to see it and
**Runs** to return to the list. Use **+** and **−** to zoom. Select the
percentage to fit the graph to the available width again. Drag or scroll to
move around a large graph.

Select a block heading to collapse or expand it. Use **Collapse all** to
see the outline and **Expand all** to restore the details. **Copy graph**
copies a PNG to the clipboard. **Download SVG** saves a scalable image.
Both include the whole diagram at the current level of detail, even the
parts outside the visible area.

The graph describes the active deployment. It can include branches that no run
has taken, such as a recovery step inside a `catch` block. A `throw` ends that
path. A `return` inside a **helper** ends the helper, so the calling Workflow
can continue. A `finally` block runs even when a path exits early.

A step can show its configured timeout, retries, sleep duration or event type.
These values come from the deployed code. Open a run to see what happened.

Read parallel columns from top to bottom. Two steps can start together while
another column continues through several steps. The rows show dependencies,
so a taller column need not take longer. For example, `Promise.race` resumes
when the first promise settles. The other step can still be running.

If a wait crosses a block boundary or appears more than once, match its
number to the start, such as **Start #1** and **Await #1**. A start without a
matching wait has no confirmed completion point in the graph.

An older run may have started on a different version. Open its ID to see its
status, output or error.
Select **Refresh runs** to update the list or **Refresh status** to check an
individual run. **Refresh app** updates the app details and deployed graph.
Expand **Raw JSON** for the full response.

Each page shows its runs in descending order of start time. A later page can
contain newer runs. **Filter** narrows the current page by status and stays
active when you change pages. Select **All statuses** to clear it. **Back to runs**
returns to the page you opened the run from.

To start another run, select **Run workflow** and enter `{"message":"Example"}`
as the parameters. Once the runtime confirms creation, select **View run** to
check its status or **Back to runs** to load the list. Open **…** for other
actions.

To find runs from a Workflow that is no longer deployed, open the Workflow
selector, choose **Other workflow…** and enter its original name.

See the [Workflow reference](/reference/workflows#workflow-graphs) for dynamic
step names, partial graphs and missing diagrams.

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

export class Reports extends WorkerEntrypoint<{ REPORT: Workflow }, WidefleetProps> {
  /** Schedule a report for the signed-in person at 07:00 UTC each weekday. */
  async enableWeekdayReport() {
    if (!this.ctx.props.caller) throw new Error("Sign in to schedule your report");
    return this.env.REPORT.schedule("0 7 * * MON-FRI");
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

See the [Workflow reference](/reference/workflows) for instance commands,
step options and the management API.

---
title: Workflows
description: Wait for an approval, run a Workflow on a schedule and restart a failed step without repeating earlier work.
lastModified: 2026-12-28
---

A Workflow can wait for an approval after the person who submitted the request
closes the app. Widefleet saves the completed steps and resumes the run when
the approval arrives.

| What starts the work?                          | Use                                                                                            |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| A request in your app                          | [Create an instance](#wait-for-an-approval) and send it an event when someone responds.        |
| A person whose connected accounts it needs     | [Work for that person](#work-for-the-person-who-started-it) for up to 24 hours.                |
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

## Work for the person who started it

A Workflow that a signed-in person starts in your app or through [MCP](/guides/mcp)
can use their connected accounts for 24 hours, even after they close the app. Its
steps call [app services](/guides/app-services) and [templates](/guides/app-templates)
as that person and find them in `this.ctx.props.caller`.

This example archives the messages someone selected. It uses a mail app
[connected](/guides/app-services#connect-a-caller) as `MAIL`.

```ts
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { MAIL } from "./mail.d.ts";

type SortEnvironment = { MAIL: MAIL };
type SortParameters = { ids: string[] };

export class Sort extends WorkflowEntrypoint<SortEnvironment, SortParameters> {
  async run(event: WorkflowEvent<SortParameters>, step: WorkflowStep) {
    const result = await step.do("archive", () => this.env.MAIL.archive(event.payload.ids));

    return { archived: result.status !== "approval_required" };
  }
}
```

If a change needs the person's approval, Widefleet asks them on the app page they
have open. When the result is `approval_required`, ask them to open the app and
start the Workflow again.

For work that continues beyond a day, let people
[set up their own schedule](#give-each-person-their-own-schedule). Each scheduled
run gets a new 24 hours with their accounts.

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

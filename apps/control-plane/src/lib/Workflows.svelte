<script lang="ts">
  import { getWorkspaceContext } from "#lib/workspace-context";
  import { onMount, untrack } from "svelte";
  import { workflowRequest } from "@platform/contracts";
  import { z } from "zod";
  import { getWorkflows, getWorkflowOperation, manageWorkflow } from "#lib/workflows.remote";
  import { warnBeforeLeaving } from "#lib/unsaved-changes";
  import { getAppContext } from "#lib/app-context";
  import { Button } from "@platform/ui/button";
  import { Input } from "@platform/ui/input";
  import { Label } from "@platform/ui/label";
  import { NativeSelect } from "@platform/ui/native-select";
  import { Textarea } from "@platform/ui/textarea";
  import Feedback from "#shadcn/components/Feedback.svelte";

  const workspace = getWorkspaceContext();

  let { appId }: { appId: string } = $props();

  const app = getAppContext();

  const definitions = $derived(
    await getWorkflows({ organizationId: workspace.organizationId, appId }),
  );

  let workflow = $state("");

  let action = $state("list");

  let id = $state("");

  let payload = $state("{}");

  let eventType = $state("");

  let cursor = $state("");

  let stepName = $state("");

  let stepCount = $state(1);

  let stepType = $state("do");

  const draft = $derived(
    JSON.stringify({
      workflow,
      action,
      id,
      payload,
      eventType,
      cursor,
      stepName,
      stepCount,
      stepType,
    }),
  );

  let submitted = $state(untrack(() => draft));

  warnBeforeLeaving(() => draft !== submitted);

  let submitting = $state(false);

  let message = $state("");

  const operation = $derived(app.workflowOperations[appId]);

  const busy = $derived(
    submitting || operation?.state === "queued" || operation?.state === "running",
  );

  let requestId = $state<string | null>(null);

  let fingerprint = "";

  onMount(() => {
    let disposed = false;
    let refreshing = false;

    const refresh = async () => {
      const current = operation;
      const currentAppId = appId;

      if (refreshing || !current || (current.state !== "queued" && current.state !== "running"))
        return;
      refreshing = true;

      try {
        const query = getWorkflowOperation({
          organizationId: workspace.organizationId,
          appId: currentAppId,
          jobId: current.id,
        });

        await query.refresh();
        const updated = await query;

        if (!disposed) {
          app.rememberWorkflowOperation(currentAppId, updated);
          message = "";
        }
      } catch (error) {
        if (!disposed)
          message =
            error instanceof Error ? error.message : "Could not refresh the workflow request.";
      } finally {
        refreshing = false;
      }
    };

    // Resume tracking an accepted request when returning to this section.
    void refresh();
    const timer = setInterval(() => void refresh(), 1000);

    return () => {
      disposed = true;
      clearInterval(timer);
    };
  });

  const scheduled = (value: string) => value === "schedules" || value === "cancelSchedule";

  // Instance IDs and page cursors do not carry over between instances and schedules.
  const choose = (next: string) => {
    if (scheduled(next) !== scheduled(action)) {
      id = "";
      cursor = "";
    }

    action = next;
  };

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();

    if (busy) return;
    submitting = true;
    message = "";
    const currentAppId = appId;

    try {
      const name = workflow || definitions[0]?.workflow_name;

      if (action === "create" && !id) id = crypto.randomUUID();
      let input;

      if (action === "list" || action === "schedules")
        input = { action, workflow: name, cursor: cursor || undefined };
      else if (action === "create")
        input = { action, workflow: name, id, params: z.json().parse(JSON.parse(payload)) };
      else if (action === "sendEvent")
        input = {
          action,
          workflow: name,
          id,
          event: { type: eventType, payload: z.json().parse(JSON.parse(payload)) },
        };
      else if (action === "restartFrom")
        input = {
          action: "restart",
          workflow: name,
          id,
          from: { name: stepName, count: stepCount, type: stepType },
        };
      else input = { action, workflow: name, id };
      const request = workflowRequest.parse(input);
      const next = JSON.stringify(request);

      if (!requestId || fingerprint !== next) {
        requestId = crypto.randomUUID();
        fingerprint = next;
      }

      const accepted = await manageWorkflow({
        appId: currentAppId,
        requestId,
        request,
        organizationId: workspace.organizationId,
      });

      app.rememberWorkflowOperation(currentAppId, accepted);
      // The operation is now accepted; leaving the page does not cancel it.
      submitted = draft;
      requestId = null;
    } catch (error) {
      message = error instanceof Error ? error.message : "The workflow request failed.";
    } finally {
      submitting = false;
    }
  };
</script>

<section
  id="workflows"
  aria-labelledby="workflows-heading"
  class="max-w-2xl space-y-5 rounded-xl border p-5 sm:p-6"
>
  <h2 id="workflows-heading" class="text-base font-semibold">Workflows</h2>
  {#if definitions.length === 0}<p class="text-muted-foreground text-sm leading-6">
      No workflows are defined in the current deployment. You can still manage instances from
      previous versions by entering their workflow name.
    </p>
  {:else}<ul class="text-muted-foreground space-y-2 text-sm wrap-anywhere">
      {#each definitions as definition (definition.name)}<li>
          <strong class="text-foreground">{definition.workflow_name}</strong> ·
          <code>{definition.name}</code>
          · {definition.class_name}
        </li>{/each}
    </ul>{/if}
  <form onsubmit={submit} class="space-y-4">
    <div class="space-y-2">
      <Label for="workflow-name">Workflow name</Label><Input
        id="workflow-name"
        bind:value={workflow}
        placeholder={definitions[0]?.workflow_name ?? "Workflow name"}
        list="workflow-names"
        required={definitions.length === 0}
        disabled={busy}
      />
    </div>
    <datalist id="workflow-names"
      >{#each definitions as definition (definition.name)}<option value={definition.workflow_name}
        ></option>{/each}</datalist
    >
    <div class="space-y-2">
      <Label for="workflow-action">Action</Label><NativeSelect
        id="workflow-action"
        bind:value={() => action, choose}
        disabled={busy}
        class="w-full"
      >
        <option value="list">List instances</option><option value="status">Show status</option
        ><option value="create">Start instance</option>
        <option value="sendEvent">Send event</option><option value="pause">Pause</option><option
          value="resume">Resume</option
        >
        <option value="restart">Restart from the beginning</option><option value="restartFrom"
          >Restart from a step</option
        ><option value="terminate">Terminate</option><option value="delete">Delete instance</option>
        <option value="schedules">List schedules</option><option value="cancelSchedule"
          >Remove schedule</option
        >
      </NativeSelect>
    </div>
    {#if action !== "list" && action !== "schedules"}<div class="space-y-2">
        <Label for="workflow-instance"
          >{action === "cancelSchedule" ? "Schedule ID" : "Instance ID"}</Label
        ><Input
          id="workflow-instance"
          bind:value={id}
          required={action !== "create"}
          placeholder={action === "create"
            ? "Generated automatically"
            : action === "cancelSchedule"
              ? "Schedule ID"
              : "Instance ID"}
          disabled={busy}
        />
      </div>
    {:else}<div class="space-y-2">
        <Label for="workflow-cursor">Page cursor (optional)</Label><Input
          id="workflow-cursor"
          bind:value={cursor}
          disabled={busy}
        />
      </div>{/if}
    {#if action === "sendEvent"}<div class="space-y-2">
        <Label for="workflow-event">Event type</Label><Input
          id="workflow-event"
          bind:value={eventType}
          required
          disabled={busy}
        />
      </div>{/if}
    {#if action === "sendEvent" || action === "create"}<div class="space-y-2">
        <Label for="workflow-payload"
          >{action === "create" ? "Parameters (JSON)" : "Event data (JSON)"}</Label
        ><Textarea
          id="workflow-payload"
          bind:value={payload}
          rows={5}
          required
          disabled={busy}
          class="font-mono"
        />
      </div>{/if}
    {#if action === "restart"}<Feedback>Previously completed steps will run again.</Feedback>{/if}
    {#if action === "restartFrom"}
      <div class="space-y-2">
        <Label for="workflow-step-name">Step name</Label><Input
          id="workflow-step-name"
          bind:value={stepName}
          maxlength={256}
          disabled={busy}
          aria-describedby="workflow-step-name-help"
        />
        <p id="workflow-step-name-help" class="text-muted-foreground text-xs leading-5">
          Use the name from your workflow code. An empty name selects an unnamed step.
        </p>
      </div>
      <div class="grid gap-4 sm:grid-cols-2">
        <div class="space-y-2">
          <Label for="workflow-step-count">Occurrence</Label><Input
            id="workflow-step-count"
            type="number"
            min={1}
            step={1}
            bind:value={stepCount}
            required
            disabled={busy}
          />
        </div>
        <div class="space-y-2">
          <Label for="workflow-step-type">Step type</Label><NativeSelect
            id="workflow-step-type"
            bind:value={stepType}
            disabled={busy}
            class="w-full"
          >
            <option value="do">Task (do)</option>
            <option value="sleep">Sleep (sleep / sleepUntil)</option>
            <option value="waitForEvent">Wait for event</option>
          </NativeSelect>
        </div>
      </div>
      <Feedback>
        Earlier step results are retained. The selected step and subsequent steps will run again
        using the instance's original code and parameters.
      </Feedback>
    {/if}
    {#if action === "delete"}<Feedback
        >The instance and its stored steps will be permanently deleted.</Feedback
      >{/if}
    {#if action === "schedules"}<p class="text-muted-foreground text-xs leading-5">
        Schedules your app's code created, with the person each one works for. Schedules in
        wrangler.jsonc change with a deployment.
      </p>{/if}
    {#if action === "cancelSchedule"}<Feedback
        >The schedule starts no further instances. Instances it already started continue.</Feedback
      >{/if}
    <Button type="submit" disabled={busy}>{busy ? "Processing request …" : "Run action"}</Button>
  </form>
  {#if message}<Feedback kind="error">{message}</Feedback>
    {#if requestId}<p class="text-muted-foreground text-xs leading-6 wrap-anywhere">
        This request has not been confirmed. Submitting the same inputs again checks the same
        operation: <code>{requestId}</code>.
      </p>{/if}
  {/if}
  {#if operation}
    <Feedback
      kind={operation.state === "failed"
        ? "error"
        : operation.state === "succeeded"
          ? "success"
          : "info"}
      >{operation.state === "queued"
        ? "Requested — waiting for the runtime."
        : operation.state === "running"
          ? "The runtime is processing this request."
          : operation.state === "failed"
            ? "The request failed."
            : "Request completed."}</Feedback
    >
    <p class="text-muted-foreground text-xs wrap-anywhere">
      Operation: <code>{operation.id}</code>
    </p>
    {#if operation.state === "failed"}<Feedback kind="error">{operation.message}</Feedback>{/if}
    {#if operation.state === "succeeded" && operation.result !== null}<pre
        class="bg-muted overflow-x-auto rounded-lg p-4 text-xs">{JSON.stringify(
          operation.result,
          null,
          2,
        )}</pre>{/if}
  {/if}
</section>

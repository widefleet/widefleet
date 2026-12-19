<script lang="ts">
  import { getWorkspaceContext } from "#lib/workspace-context";
  import { untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { workflowInstanceId, workflowRequest } from "@platform/contracts";
  import { z } from "zod";
  import { getWorkflows, getWorkflowOperation, manageWorkflow } from "#lib/workflows.remote";
  import type { WorkflowQuery } from "#lib/workflow-result";
  import { warnBeforeLeaving } from "#lib/unsaved-changes";
  import WorkflowGraph from "#shadcn/components/WorkflowGraph.svelte";
  import WorkflowResult from "#shadcn/components/WorkflowResult.svelte";
  import { getAppContext } from "#lib/app-context";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import Check from "@lucide/svelte/icons/check";
  import Ellipsis from "@lucide/svelte/icons/ellipsis";
  import PanelRight from "@lucide/svelte/icons/panel-right";
  import Play from "@lucide/svelte/icons/play";
  import * as DropdownMenu from "@platform/ui/dropdown-menu";
  import { Button, buttonVariants } from "@platform/ui/button";
  import { Input } from "@platform/ui/input";
  import { Label } from "@platform/ui/label";
  import { NativeSelect } from "@platform/ui/native-select";
  import { Textarea } from "@platform/ui/textarea";
  import Feedback from "#shadcn/components/Feedback.svelte";

  const workspace = getWorkspaceContext();

  let { appId }: { appId: string } = $props();

  const app = getAppContext();

  const definitions = $derived(
    await getWorkflows({
      organizationId: workspace.organizationId,
      appId,
      deploymentId: app.data.app.activeDeploymentId,
    }),
  );

  const last = $derived(app.workflowOperations[appId]);

  const panel = $derived(app.workflowPanels[appId]);

  const name = $derived(
    panel?.workflow ?? last?.query.workflow ?? definitions[0]?.workflow_name ?? "",
  );

  const selected = $derived(definitions.find((item) => item.workflow_name === name));

  const operation = $derived(last?.query.workflow === name ? last : undefined);

  const view = $derived(operation?.view);

  const affectedRun = $derived(
    operation?.query.action === "manage" ? operation.query.runId : undefined,
  );

  let graphOpen = $state(true);

  const mobileGraph = $derived(!!selected && !!panel?.graph);

  const actions = {
    create: "Run workflow",
    status: "Find run",
    sendEvent: "Send event",
    pause: "Pause",
    resume: "Resume",
    restart: "Restart from the beginning",
    restartFrom: "Restart from a step",
    terminate: "Terminate",
    delete: "Delete instance",
    list: "List instances",
    schedules: "List schedules",
    cancelSchedule: "Remove schedule",
  };

  type Action = keyof typeof actions;

  let action = $state<Action | null>(null);

  let target = $state("");

  let manual = $state(false);

  let id = $state("");

  const invalidId = $derived(!!id && !workflowInstanceId.safeParse(id).success);

  let payload = $state("{}");

  let eventType = $state("");

  let cursor = $state("");

  let stepName = $state("");

  let stepCount = $state(1);

  let stepType = $state("do");

  const draft = $derived(
    JSON.stringify({
      target,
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

  warnBeforeLeaving(() => action !== null && draft !== submitted);

  let submitting = $state(false);

  let message = $state("");

  const pending = $derived(operation?.state === "queued" || operation?.state === "running");

  const busy = $derived(submitting || pending);

  const stale = $derived(operation?.state === "failed" || pending);

  const locked = $derived(submitting || (pending && operation?.query.action === "manage"));

  let requestId = $state<string | null>(null);

  let fingerprint = "";

  const desktop = new MediaQuery("min-width: 64rem");

  // A list request starts a management job. Wait until the runs panel is visible.
  $effect(() => {
    if (!name || operation || (mobileGraph && !desktop.current) || action) return;
    untrack(() => void run({ action: "list", workflow: name }));
  });

  // Only check the existing request until the runtime has answered it.
  // A new list or status request would start another management job.
  $effect(() => {
    const current = operation;

    if (!pending || !current) return;

    const currentAppId = appId;
    let disposed = false;

    const pollOperation = async () => {
      try {
        const query = getWorkflowOperation({
          organizationId: workspace.organizationId,
          appId: currentAppId,
          jobId: current.id,
        });

        await query.refresh();
        const updated = await query;

        if (!disposed && current.id === operation?.id) {
          app.rememberWorkflowOperation(currentAppId, updated, current.query);

          if (!action) message = "";
        }
      } catch (error) {
        if (disposed || current.id !== operation?.id) return;

        if (!action)
          message =
            error instanceof Error ? error.message : "Could not refresh the workflow request.";
        timer = setTimeout(pollOperation, 1000);
      }
    };

    let timer = setTimeout(pollOperation, 1000);

    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  });

  const openAction = (next: Action, other = false) => {
    manual = other || !name;
    target = other ? "" : name;
    action = next;
    id =
      view?.query.action === "status" &&
      !["create", "cancelSchedule", "schedules", "list"].includes(next)
        ? view.query.id
        : "";
    payload = "{}";
    eventType = "";
    stepName = "";
    stepType = "do";
    stepCount = 1;
    cursor = "";
    message = "";
    app.workflowPanels[appId] = { workflow: name, graph: false };
    submitted = draft;
  };

  const cancel = () => {
    if (draft !== submitted && !window.confirm("Discard your unsaved changes?")) return;
    action = null;
    message = "";
    requestId = null;
  };

  const formRequest = () => {
    const name = target;

    let input;

    if (action === "list" || action === "schedules")
      input = { action, workflow: name, cursor: cursor || undefined };
    else if (action === "create") {
      const params = z.json().parse(JSON.parse(payload));

      if (!id) id = crypto.randomUUID();
      input = { action, workflow: name, id, params };
    } else if (action === "sendEvent")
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

    return workflowRequest.parse(input);
  };

  const run = async (query?: WorkflowQuery) => {
    if (locked) return;
    submitting = true;
    message = "";
    const currentAppId = appId;

    try {
      const request = query ? workflowRequest.parse(query) : formRequest();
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

      if (request.workflow !== name)
        app.workflowPanels[currentAppId] = { workflow: request.workflow, graph: false };
      app.rememberWorkflowOperation(
        currentAppId,
        accepted,
        request.action === "list"
          ? request
          : request.action === "status"
            ? { ...request, action: "status" }
            : {
                action: "manage",
                workflow: request.workflow,
                ...("id" in request &&
                  request.action !== "delete" &&
                  request.action !== "cancelSchedule" && {
                    runId: request.id,
                    created: request.action === "create",
                  }),
              },
      );

      // The operation is now accepted; leaving the page does not cancel it.
      action = null;
      requestId = null;
    } catch (error) {
      // Navigation only reads an instance or a page and can always be retried.
      if (query) requestId = null;

      if (error instanceof SyntaxError) message = "Enter valid JSON.";
      else if (error instanceof z.ZodError) {
        const issue = error.issues[0];

        if (issue?.code === "custom") message = issue.message;
        else if (issue?.path[0] === "workflow")
          message =
            "Use up to 64 letters, numbers, underscores or hyphens for the workflow name. Start with a letter, number or underscore.";
        else if (issue?.path[0] === "event")
          message =
            "Use up to 100 letters, numbers, underscores or hyphens for the event type. Start with a letter, number or underscore.";
        else message = "Check your workflow inputs and try again.";
      } else message = error instanceof Error ? error.message : "The workflow request failed.";
    } finally {
      submitting = false;
    }
  };

  const backToRuns = () => run({ action: "list", workflow: name, cursor: operation?.cursor });
</script>

<section
  id="workflows"
  aria-labelledby="workflows-heading"
  class={[
    "-mt-4 grid grid-cols-1 gap-x-8",
    selected && graphOpen && "lg:grid-cols-[minmax(0,1.15fr)_minmax(22rem,1fr)]",
  ]}
>
  <div class="min-w-0">
    <header class="mb-2 flex min-w-0 items-center gap-2">
      <h2 id="workflows-heading" class="sr-only">Workflows</h2>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          aria-label={`Select workflow, ${name || "none selected"}`}
          disabled={!!action || locked}
          class={buttonVariants({
            variant: "ghost",
            size: "sm",
            class: "-ml-2 min-w-0 shrink px-2 text-base font-semibold",
          })}
        >
          <span class="truncate">{name || "Select workflow"}</span><ChevronDown
            class="text-muted-foreground size-3.5"
          />
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="start" class="max-h-80 w-64">
          {#each definitions as item (item.name)}
            <DropdownMenu.Item
              onSelect={() =>
                (app.workflowPanels[appId] = { workflow: item.workflow_name, graph: mobileGraph })}
            >
              <span class="min-w-0 flex-1 wrap-anywhere">
                <span class="block font-medium">{item.workflow_name}</span>
                <span class="text-muted-foreground text-xs">{item.name} · {item.class_name}</span>
              </span>
              {#if item === selected}<Check />{/if}
            </DropdownMenu.Item>
          {/each}
          {#if definitions.length}<DropdownMenu.Separator />{/if}
          <DropdownMenu.Item onSelect={() => openAction("list", true)}
            >Other workflow…</DropdownMenu.Item
          >
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      <div class="ml-auto flex shrink-0 items-center gap-0.5 sm:gap-1">
        {#if !action}
          <Button
            size="sm"
            aria-label="Run workflow"
            disabled={locked}
            onclick={() => openAction("create")}
            ><Play class="size-3.5" /><span class="max-sm:hidden">Run workflow</span><span
              class="sm:hidden">Run</span
            ></Button
          >
          <DropdownMenu.Root>
            <DropdownMenu.Trigger
              aria-label="Workflow actions"
              disabled={locked}
              class={buttonVariants({ variant: "ghost", size: "icon-sm" })}
              ><Ellipsis /></DropdownMenu.Trigger
            >
            <DropdownMenu.Content align="end" class="w-60">
              {#each Object.entries(actions) as [key, title] (key)}
                {#if key !== "create"}
                  {#if key === "schedules" || key === "list" || key === "terminate"}<DropdownMenu.Separator
                    />{/if}
                  <DropdownMenu.Item onSelect={() => openAction(key as Action)}
                    >{title}</DropdownMenu.Item
                  >
                {/if}
              {/each}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        {/if}
        {#if selected}
          <Button
            size="icon-sm"
            variant="ghost"
            class="max-lg:hidden"
            aria-label="Toggle graph"
            aria-pressed={graphOpen}
            onclick={() => (graphOpen = !graphOpen)}><PanelRight /></Button
          >
          <Button
            size="sm"
            variant="ghost"
            class="lg:hidden"
            disabled={!!action}
            onclick={() => (app.workflowPanels[appId] = { workflow: name, graph: !mobileGraph })}
            >{mobileGraph ? "Runs" : "Graph"}</Button
          >
        {/if}
      </div>
    </header>
    <div class={["@container min-w-0", selected && mobileGraph && "max-lg:hidden"]}>
      {#if action}
        <form
          onsubmit={(event) => {
            event.preventDefault();
            if (!invalidId) void run();
          }}
          class="space-y-4 pt-2"
        >
          <h3 class={action === "create" ? "sr-only" : "font-semibold"}>{actions[action]}</h3>
          {#if manual}
            <div class="space-y-2">
              <Label for="workflow-name">Workflow name</Label>
              <Input id="workflow-name" bind:value={target} required disabled={locked} />
            </div>
          {/if}
          {#if action !== "list" && action !== "schedules"}<div class="space-y-2">
              <Label for="workflow-instance"
                >{action === "cancelSchedule" ? "Schedule ID" : "Instance ID"}</Label
              ><Input
                id="workflow-instance"
                bind:value={id}
                aria-invalid={invalidId}
                aria-describedby={invalidId ? "workflow-id-error" : undefined}
                required={action !== "create"}
                placeholder={action === "create"
                  ? "Generated automatically"
                  : action === "cancelSchedule"
                    ? "Schedule ID"
                    : "Instance ID"}
                disabled={locked}
              />
              {#if invalidId}
                <p id="workflow-id-error" class="text-destructive text-xs" role="alert">
                  Use up to 100 letters, numbers, underscores or hyphens. Start with a letter,
                  number or underscore.
                </p>
              {/if}
            </div>
          {:else}
            <details class="space-y-2" open={!!cursor}>
              <summary class="text-muted-foreground text-xs">Page cursor (optional)</summary>
              <Label class="sr-only" for="workflow-cursor">Page cursor</Label><Input
                id="workflow-cursor"
                bind:value={cursor}
                disabled={locked}
              />
            </details>
          {/if}
          {#if action === "sendEvent"}<div class="space-y-2">
              <Label for="workflow-event">Event type</Label><Input
                id="workflow-event"
                bind:value={eventType}
                required
                disabled={locked}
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
                disabled={locked}
                class="font-mono"
              />
            </div>{/if}
          {#if action === "restart"}<Feedback>Previously completed steps will run again.</Feedback
            >{/if}
          {#if action === "restartFrom"}
            <div class="space-y-2">
              <Label for="workflow-step-name">Step name</Label><Input
                id="workflow-step-name"
                bind:value={stepName}
                maxlength={256}
                disabled={locked}
                aria-describedby="workflow-step-name-help"
              />
              <p id="workflow-step-name-help" class="text-muted-foreground text-xs leading-5">
                Use the name from your workflow code. An empty name selects an unnamed step.
              </p>
            </div>
            <div class="grid gap-4 @md:grid-cols-2">
              <div class="space-y-2">
                <Label for="workflow-step-count">Occurrence</Label><Input
                  id="workflow-step-count"
                  type="number"
                  min={1}
                  step={1}
                  bind:value={stepCount}
                  required
                  disabled={locked}
                />
              </div>
              <div class="space-y-2">
                <Label for="workflow-step-type">Step type</Label><NativeSelect
                  id="workflow-step-type"
                  bind:value={stepType}
                  disabled={locked}
                  class="w-full"
                >
                  <option value="do">Task (do)</option>
                  <option value="sleep">Sleep (sleep / sleepUntil)</option>
                  <option value="waitForEvent">Wait for event</option>
                </NativeSelect>
              </div>
            </div>
            <Feedback>
              Earlier step results are retained. The selected step and subsequent steps will run
              again using the instance's original code and parameters.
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

          {#if message}<Feedback kind="error">{message}</Feedback>{/if}
          {#if requestId}<p class="text-muted-foreground text-xs leading-6 wrap-anywhere">
              This request has not been confirmed. Submitting the same inputs again checks the same
              operation: <code>{requestId}</code>.
            </p>{/if}
          <div class="flex flex-wrap gap-2">
            <Button
              type="submit"
              disabled={locked || invalidId}
              variant={action === "delete" || action === "terminate" ? "destructive" : "default"}
              >{submitting ? "Submitting…" : actions[action]}</Button
            >
            <Button type="button" variant="outline" onclick={cancel} disabled={submitting}
              >Cancel</Button
            >
          </div>
        </form>
      {/if}
      <div hidden={!!action}>
        {#if message}<div class="py-3"><Feedback kind="error">{message}</Feedback></div>{/if}
        {#if operation?.state === "failed"}
          <div class="py-3">
            <Feedback kind="error">{operation.message ?? "The request failed."}</Feedback>
          </div>
        {:else if busy}
          <p role="status" class="text-muted-foreground py-3 text-sm">
            {submitting
              ? "Submitting request…"
              : operation?.state === "queued"
                ? "Requested — waiting for the runtime."
                : "The runtime is processing this request."}
          </p>
        {/if}
        {#if view && operation}
          {#if stale}<p class="text-muted-foreground pb-2 text-xs">
              Showing the last successful request.
            </p>{/if}
          <WorkflowResult
            {view}
            bind:filter={operation.filter}
            onback={backToRuns}
            {busy}
            operationId={operation.state === "succeeded" ? operation.id : null}
            onquery={run}
          />
        {:else if operation?.state === "succeeded"}
          <div class="space-y-3 py-4">
            {#if operation.query.action === "manage" && operation.query.created}
              <p class="text-sm wrap-anywhere">Started <code>{operation.query.runId}</code></p>
            {:else}
              <Feedback kind="success">
                {#if affectedRun}
                  <span class="wrap-anywhere"
                    >Request completed for <code>{affectedRun}</code>.</span
                  >
                {:else}
                  Request completed.
                {/if}
              </Feedback>
              {#if operation.result !== null}
                <pre class="bg-muted max-h-96 overflow-auto rounded-lg p-4 text-xs">{JSON.stringify(
                    operation.result,
                    null,
                    2,
                  )}</pre>
              {/if}
            {/if}
            <div class="flex gap-2">
              {#if affectedRun}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onclick={() =>
                    affectedRun && run({ action: "status", workflow: name, id: affectedRun })}
                  >View run</Button
                >
              {/if}
              <Button
                size="sm"
                variant={affectedRun ? "ghost" : "outline"}
                disabled={busy}
                onclick={backToRuns}>Back to runs</Button
              >
            </div>
          </div>
        {:else if !busy && operation?.query.action === "status"}
          <p class="py-3 text-sm wrap-anywhere">{operation.query.id}</p>
          <div class="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              onclick={() => operation?.query.action === "status" && run(operation.query)}
              >Retry status</Button
            >
            <Button size="sm" variant="ghost" onclick={backToRuns}>Back to runs</Button>
          </div>
        {:else if !busy}
          <div class="space-y-3 py-4">
            {#if !name}<p class="text-muted-foreground text-sm">
                No workflows in this deployment. Enter a workflow name to find earlier runs.
              </p>{/if}
            <Button
              size="sm"
              variant="outline"
              onclick={() => (name ? backToRuns() : openAction("list"))}
              >{name ? "Load runs" : "Find workflow"}</Button
            >
          </div>
        {/if}
        {#if operation && (!view || stale)}
          <details class="text-muted-foreground py-3 text-xs">
            <summary class="hover:text-foreground">Request details</summary>
            <p class="mt-2 wrap-anywhere">Operation: <code>{operation.id}</code></p>
          </details>
        {/if}
      </div>
    </div>
  </div>
  {#if selected}
    <div class={["min-w-0", !graphOpen && "lg:hidden", !mobileGraph && "max-lg:hidden"]}>
      {#key selected.workflow_name}
        <WorkflowGraph nodes={selected.graph} partial={selected.graphPartial} />
      {/key}
    </div>
  {/if}
</section>

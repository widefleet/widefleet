<script lang="ts">
  import { Button, buttonVariants } from "@platform/ui/button";
  import * as DropdownMenu from "@platform/ui/dropdown-menu";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import CircleCheck from "@lucide/svelte/icons/circle-check";
  import CircleAlert from "@lucide/svelte/icons/circle-alert";
  import CircleDashed from "@lucide/svelte/icons/circle-dashed";
  import CircleDot from "@lucide/svelte/icons/circle-dot";
  import Check from "@lucide/svelte/icons/check";
  import ListFilter from "@lucide/svelte/icons/list-filter";
  import type { WorkflowQuery, workflowView } from "#lib/workflow-result";

  let {
    view,
    busy,
    operationId,
    onquery,
  }: {
    view: ReturnType<typeof workflowView>;
    busy: boolean;
    operationId: string | null;
    onquery: (query: WorkflowQuery) => Promise<void>;
  } = $props();

  const { query, page, instance } = $derived(view);

  const label = (state: string) =>
    state === "waitingForPause"
      ? "Pausing"
      : state === "rollingBack"
        ? "Rolling back"
        : state === "errored"
          ? "Failed"
          : state.charAt(0).toUpperCase() + state.slice(1);

  let filter = $state("");

  let returnCursor = $state<string>();

  const statuses = $derived([
    ...new Set(["", ...(page?.instances.map((item) => label(item.status)) ?? []), filter]),
  ]);

  const rows = $derived(
    (page?.instances.filter((item) => !filter || label(item.status) === filter) ?? []).sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
    ),
  );

  const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

  const clock = new Intl.DateTimeFormat("en-GB", { timeStyle: "short", timeZone: "UTC" });

  const groups = $derived.by(() => {
    const groups = new Map<string, typeof rows>();

    for (const row of rows) {
      const date = day.format(new Date(row.createdAt));
      const items = groups.get(date);

      if (items) items.push(row);
      else groups.set(date, [row]);
    }

    return groups;
  });
</script>

{#snippet status(state: string)}
  <span class="inline-flex items-center gap-1.5 whitespace-nowrap text-xs">
    {#if state === "complete"}
      <CircleCheck
        class="size-4 fill-emerald-600 text-white dark:fill-emerald-500 dark:text-zinc-950"
      />
    {:else if state === "failed" || state === "errored"}
      <CircleAlert class="fill-destructive text-background size-4" />
    {:else if state === "running" || state === "rollingBack"}
      <CircleDot class="size-4 text-sky-600 dark:text-sky-400" />
    {:else}
      <CircleDashed class="text-muted-foreground size-4" />
    {/if}
    {label(state)}
  </span>
{/snippet}

<section aria-label="Workflow results" class="text-sm">
  <div class="flex h-11 items-center gap-2">
    {#if query.action === "status"}
      <Button
        size="sm"
        variant="ghost"
        class="-ml-2"
        disabled={busy}
        onclick={() => onquery({ action: "list", workflow: query.workflow, cursor: returnCursor })}
        ><ArrowLeft />Back to runs</Button
      >
    {:else}
      <h3 class="font-medium">Runs</h3>
      {#if page}<span class="text-muted-foreground text-xs tabular-nums">{rows.length}</span>{/if}
    {/if}
    <div class="ml-auto flex items-center">
      {#if page && (page.instances.length || filter)}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger
            aria-label="Filter runs on this page"
            class={buttonVariants({
              variant: "ghost",
              size: "sm",
              class: "text-muted-foreground text-xs",
            })}
          >
            <ListFilter />{filter || "Filter"}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end">
            {#each statuses as choice (choice)}
              <DropdownMenu.Item onSelect={() => (filter = choice)}
                >{choice || "All statuses"}{#if choice === filter}<Check
                    class="ml-auto"
                  />{/if}</DropdownMenu.Item
              >
            {/each}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      {/if}
      <Button
        size="icon-sm"
        variant="ghost"
        class="text-muted-foreground"
        aria-label="Refresh"
        title="Refresh"
        disabled={busy}
        onclick={() => onquery(query)}><RefreshCw /></Button
      >
    </div>
  </div>
  {#if page}
    {#each groups as [date, items] (date)}
      <h4 class="text-muted-foreground border-b py-2 text-xs font-medium">
        {date}
      </h4>
      <ul>
        {#each items as item (item.id)}
          <li class="border-b border-border/60">
            <button
              type="button"
              class="hover:bg-muted/50 focus-visible:ring-ring -mx-2 flex w-[calc(100%+1rem)] items-center gap-x-3 gap-y-1 rounded-md px-2 py-3 @max-md:flex-wrap text-left focus-visible:ring-2 focus-visible:ring-inset disabled:cursor-default disabled:opacity-70"
              disabled={busy || item.status === "expired"}
              onclick={() => {
                returnCursor = query.action === "list" ? query.cursor : undefined;
                void onquery({ action: "status", workflow: query.workflow, id: item.id });
              }}
              title={`${item.id} · ${item.createdAt} · ${item.version}`}
            >
              <span class="min-w-0 flex-1 font-medium wrap-anywhere @max-md:basis-full"
                >{item.id}</span
              >
              <span class="w-24 @max-md:mr-auto">{@render status(item.status)}</span>
              <time
                class="text-muted-foreground text-xs whitespace-nowrap tabular-nums"
                datetime={item.createdAt}>{clock.format(new Date(item.createdAt))} UTC</time
              >
            </button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="text-muted-foreground px-4 py-10 text-center">
        {filter
          ? "No matching runs on this page."
          : page.cursor
            ? "No runs on this page."
            : "No runs found."}
      </p>
    {/each}
    {#if query.action === "list" && query.cursor}
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onclick={() => onquery({ action: "list", workflow: query.workflow })}>First page</Button
      >
    {/if}
    {#if page.cursor}
      <Button
        class="my-3"
        variant="outline"
        size="sm"
        disabled={busy}
        onclick={() =>
          onquery({ action: "list", workflow: query.workflow, cursor: page?.cursor ?? undefined })}
        >Next page</Button
      >
    {/if}
  {:else if instance && query.action === "status"}
    <div class="space-y-3 py-5">
      <h3 class="font-mono font-semibold wrap-anywhere">{query.id}</h3>
      {@render status(instance.status)}
      {#if instance.output !== undefined}
        <h4 class="text-muted-foreground text-xs">Output</h4>
        <pre
          class="bg-muted max-h-80 overflow-auto rounded-lg p-3 text-xs">{typeof instance.output ===
          "string"
            ? instance.output
            : JSON.stringify(instance.output, null, 2)}</pre>
      {/if}
      {#if instance.error}<p class="text-destructive wrap-anywhere">
          {instance.error.name} · {instance.error.message}
        </p>{/if}
    </div>
  {/if}
  <details open={!page && !instance} class="py-3">
    <summary class="text-muted-foreground hover:text-foreground text-xs">Raw JSON</summary>
    <pre class="bg-muted mt-2 max-h-96 overflow-auto rounded-lg p-4 text-xs">{JSON.stringify(
        view.result,
        null,
        2,
      )}</pre>
    {#if operationId}<p class="text-muted-foreground mt-2 text-xs wrap-anywhere">
        Operation: <code>{operationId}</code>
      </p>{/if}
  </details>
</section>

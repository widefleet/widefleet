<script lang="ts">
  import { ends, workflowLayout, type GraphPath as Path } from "#lib/workflow-layout";
  import { Button } from "@platform/ui/button";
  import Box from "@lucide/svelte/icons/box";
  import Timer from "@lucide/svelte/icons/timer";
  import Mail from "@lucide/svelte/icons/mail";
  import Minus from "@lucide/svelte/icons/minus";
  import Repeat2 from "@lucide/svelte/icons/repeat-2";
  import Plus from "@lucide/svelte/icons/plus";
  import type { WorkflowNode } from "@platform/contracts";

  let { nodes, partial }: { nodes: WorkflowNode[] | undefined; partial?: boolean | undefined } =
    $props();

  let available = $state(0);

  let width = $state(0);

  let manualZoom = $state<number>();

  const fit = $derived(
    available && width > available ? Math.max(1, Math.floor((100 * (available - 2)) / width)) : 100,
  );

  const zoom = $derived(manualZoom ?? fit);

  const layout = $derived(nodes && workflowLayout(nodes));

  function longPath(path: Path) {
    return path.nodes.length > 2 || path.nodes.some((node) => node.kind === "branch");
  }

  function compactBranch(paths: Path[]) {
    const [main, side] = paths;

    if (paths.length !== 2 || !main || !side) return null;

    if (!side.nodes.length) return { main, side };

    if (!main.nodes.length) return { main: side, side: main };

    // Route a single handler around the try block instead of reserving a full column.
    if (
      main.label === "try" &&
      side.label === "catch" &&
      longPath(main) &&
      side.nodes.length <= 2 &&
      !side.nodes.some((node) => node.kind === "branch")
    )
      return { main, side };

    return null;
  }
</script>

{#snippet label(text: string)}
  <span
    class="border-border bg-background text-muted-foreground rounded-full border px-2 py-0.5 text-xs whitespace-nowrap"
    >{text}</span
  >
{/snippet}

{#snippet body(path: Path)}
  <div class="bg-muted-foreground/45 h-4 w-0.5"></div>
  {#if path.label === "try"}
    <div class="relative flex flex-col items-center">
      <div
        class="border-muted-foreground/45 pointer-events-none absolute -inset-x-2 -top-2 bottom-2 rounded-xl border border-dashed"
      ></div>
      {@render sequence(path.nodes)}
    </div>
  {:else}
    {@render sequence(path.nodes)}
  {/if}
{/snippet}

{#snippet bypass(main: Path, side: Path)}
  {@const handler = side.nodes.length > 0}
  {@const tail = main.nodes.at(-1)?.kind === "exit" ? 2 : 1}
  {@const paired = handler && main.nodes.at(-tail)?.kind !== "branch"}
  <div class="relative flex min-w-44 flex-col items-center self-stretch px-3">
    <div
      class={`border-muted-foreground/45 absolute inset-y-0 right-0 left-1/2 rounded-tr-xl border-t-2 border-r-2 ${handler ? "" : "rounded-br-xl border-b-2"}`}
    >
      {#if !handler}
        <div class="absolute -top-px right-3 flex -translate-y-1/2">
          {@render label(side.label)}
        </div>
      {/if}
    </div>
    <div class="bg-muted-foreground/45 h-2.5 w-0.5"></div>
    {@render label(main.label)}
    {#if handler}
      <div class="bg-muted-foreground/45 h-4 w-0.5"></div>
      {@render sequence(paired ? main.nodes.slice(0, -tail) : main.nodes)}
    {:else}
      {@render body(main)}
    {/if}
  </div>
  {#if handler}
    <div class="outcomes grid grid-cols-2">
      <div
        class={[
          "path border-muted-foreground/45 relative flex flex-col items-center px-1 py-4",
          ends(main.nodes) && "terminal",
          !paired && ends(main.nodes) && "invisible",
        ]}
      >
        <div class="bg-muted-foreground/45 h-8 w-0.5"></div>
        {#if paired}
          {@render sequence(main.nodes.slice(-tail))}
        {/if}
        {#if !ends(main.nodes)}<div class="bg-muted-foreground/45 w-0.5 flex-1"></div>{/if}
      </div>
      <div
        class={[
          "path border-muted-foreground/45 relative flex flex-col items-center px-1 py-4",
          ends(side.nodes) && "terminal",
        ]}
      >
        {@render label(side.label)}
        <div class="bg-muted-foreground/45 h-2.5 w-0.5"></div>
        {@render sequence(side.nodes)}
        {#if !ends(side.nodes)}
          <div class="bg-muted-foreground/45 w-0.5 flex-1"></div>
        {/if}
      </div>
    </div>
  {/if}
{/snippet}

{#snippet sequence(steps: WorkflowNode[])}
  {#each steps as step (step)}
    {#if step.kind === "exit"}
      <span
        class="bg-background text-muted-foreground rounded-full border px-2 py-0.5 text-xs font-medium"
        >{step.action}</span
      >
    {:else if step.kind === "start"}
      <div
        class="border-muted-foreground/45 flex flex-col items-center rounded-xl border border-dashed px-3 pt-2"
      >
        {@render label("Start #" + step.id)}
        <div class="bg-muted-foreground/45 h-3 w-0.5"></div>
        {@render sequence(step.nodes)}
      </div>
    {:else if step.kind === "wait"}
      <span
        class="border-border bg-background text-muted-foreground max-w-56 rounded-xl border px-2 py-0.5 text-center text-xs"
      >
        {step.mode === "await" ? "Await" : "Promise." + step.mode} #{step.ids.join(", #")}
      </span>
    {:else if step.kind === "branch"}
      {@const compact = compactBranch(step.paths)}
      {@const first = step.paths[0]}
      {@const group = first && ["all", "race", "any", "allSettled"].includes(first.label)}
      {@const guard = compact?.main.nodes[0]}
      {#if compact && !compact.side.nodes.length && compact.main.nodes.length === 1 && guard?.kind === "exit"}
        <div class="guard text-muted-foreground flex items-center text-xs">
          {@render label(compact.main.label)}
          <div class="bg-muted-foreground/45 h-0.5 w-3"></div>
          {@render label(guard.action)}
        </div>
      {:else if first?.label === "function" && step.paths.length === 1}
        <div class="helper border-muted-foreground/50 relative flex flex-col items-center px-2">
          <span
            class="text-muted-foreground bg-background absolute -left-1 -translate-y-1/2 px-1 text-xs"
            >helper</span
          >
          {@render body(first)}
        </div>
      {:else if first && !group && (step.paths.length === 1 || (first.label === "loop" && compact?.side.label === "exit"))}
        <div
          class="border-muted-foreground/45 relative mt-2.5 flex flex-col items-center rounded-xl border border-dashed px-2"
        >
          <span
            class="border-border bg-background text-muted-foreground -mt-3 flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs"
            >{#if first.label === "loop"}<Repeat2 class="size-3" />{step.paths.length === 1
                ? "do…while"
                : "loop"}{:else}{first.label}{/if}</span
          >
          {@render body(first)}
        </div>
      {:else}
        <div class="relative flex flex-col items-center">
          <span
            class="bg-muted-foreground absolute -top-0.5 left-1/2 size-1.5 -translate-x-1/2 rounded-[1px]"
          ></span>
          {#if group && first}
            {@render label("Promise." + first.label)}
            <div class="bg-muted-foreground/45 h-3 w-0.5"></div>
          {/if}
          {#if compact && !group}
            {@render bypass(compact.main, compact.side)}
          {:else}
            <div class="fork flex">
              {#each step.paths as path (path)}
                <div
                  class={[
                    "path border-muted-foreground/45 relative flex min-w-16 flex-col items-center px-3 py-4",
                    ends(path.nodes) && "terminal",
                  ]}
                >
                  {#if !group}{@render label(path.label)}{/if}
                  {@render body(path)}
                  {#if !ends(path.nodes)}<div
                      class="bg-muted-foreground/45 w-0.5 flex-1"
                    ></div>{/if}
                </div>
              {/each}
            </div>
          {/if}
          {#if !ends([step])}<span
              class="bg-muted-foreground absolute -bottom-0.5 left-1/2 size-1.5 -translate-x-1/2 rounded-[1px]"
            ></span>{/if}
        </div>
      {/if}
    {:else}
      <div
        title={step.kind}
        class="step bg-background text-foreground relative flex w-max min-w-24 max-w-56 items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium wrap-anywhere shadow-xs"
      >
        <span class="sr-only">{step.kind}</span>
        {#if step.kind === "do"}<Box class="text-muted-foreground size-4 shrink-0" />
        {:else if step.kind === "waitForEvent"}<Mail
            class="text-muted-foreground size-4 shrink-0"
          />
        {:else}<Timer class="text-muted-foreground size-4 shrink-0" />{/if}
        <span>
          {step.name === null
            ? step.namePrefix
              ? `${step.namePrefix}…`
              : "Dynamic name"
            : step.name || "Unnamed step"}
        </span>
      </div>
    {/if}
    {#if ends([step])}<div class="h-4"></div>{:else}<div
        class="bg-muted-foreground/45 h-5 w-0.5"
      ></div>{/if}
  {/each}
{/snippet}

<section aria-label="Workflow graph" class="sticky top-4 flex min-w-0 flex-col overflow-hidden">
  {#if layout?.length}
    <div class="flex h-9 items-center justify-between gap-2 px-2">
      <span class="text-muted-foreground text-xs">{partial ? "Partial graph" : ""}</span>
      <div class="text-muted-foreground flex shrink-0 items-center">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Zoom out"
          disabled={zoom <= Math.min(40, fit)}
          onclick={() => (manualZoom = Math.max(Math.min(40, fit), zoom - 20))}><Minus /></Button
        >
        <Button
          size="sm"
          class="w-11 text-xs tabular-nums"
          variant="ghost"
          aria-label="Reset zoom"
          title="Fit to width"
          onclick={() => (manualZoom = undefined)}>{zoom}%</Button
        >
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Zoom in"
          disabled={zoom >= 180}
          onclick={() => (manualZoom = Math.min(180, zoom + 20))}><Plus /></Button
        >
      </div>
    </div>
    <div
      bind:clientWidth={available}
      class="@container max-h-[min(36rem,calc(100dvh-5rem))] min-h-56 overflow-auto"
    >
      <div
        bind:offsetWidth={width}
        class="mx-auto flex w-max flex-col items-center px-2 pt-1 pb-4"
        style:zoom={zoom / 100}
      >
        <div class="bg-muted-foreground/70 size-2 rounded-full" title="Start"></div>
        <div class="bg-muted-foreground/45 h-5 w-0.5"></div>
        {@render sequence(layout)}
        {#if !ends(layout)}<div
            class="bg-muted-foreground/70 size-2 rounded-full"
            title="End"
          ></div>{/if}
      </div>
    </div>
  {:else}
    <p class="text-muted-foreground m-auto max-w-xs px-6 py-12 text-center text-sm">
      No graph is available for this deployment.
    </p>
  {/if}
</section>

<style>
  section {
    background-image: radial-gradient(
      color-mix(in oklab, var(--muted-foreground) 19%, transparent) 0.9px,
      transparent 1px
    );
    background-size: 16px 16px;
  }

  .helper {
    border-left-width: 1px;
    min-width: 12rem;
  }

  .helper::after {
    content: "";
    position: absolute;
    bottom: 0;
    left: 0;
    width: 0.75rem;
    border-bottom: 1px solid;
    border-color: inherit;
  }

  .guard {
    padding-left: 5.5rem;
  }

  .guard > :last-child {
    width: 4.75rem;
    text-align: center;
  }

  /* Wrap wide parallel paths before shrinking the entire diagram. */
  @container (width < 36rem) {
    .fork:has(.fork) .step {
      max-width: 8rem;
      padding-inline: 0.5rem;
      gap: 0.375rem;
    }

    .fork:has(.fork) .path {
      padding-inline: 0.625rem;
    }
  }

  .outcomes {
    /* Leave room for the graph padding and an enclosing loop border and padding. */
    width: clamp(17rem, 100cqw - 2rem - 2px, 27rem);
    min-width: 100%;
  }

  .outcomes .step {
    max-width: min(100%, 14rem);
  }

  .path::before,
  .path::after {
    content: "";
    position: absolute;
    inset: 0 0 auto;
    height: 1rem;
    border-color: inherit;
    border-top-width: 2px;
    background: linear-gradient(currentColor, currentColor) center / 2px 100% no-repeat;
    color: color-mix(in oklab, var(--muted-foreground) 45%, transparent);
  }

  .path::after {
    inset-block: auto 0;
    transform: scaleY(-1);
  }

  .path:first-child::before,
  .path:first-child::after {
    left: calc(50% - 1px);
    border-top-left-radius: 0.75rem;
    border-left-width: 2px;
    background: none;
  }

  .path:last-child::before,
  .path:last-child::after {
    right: calc(50% - 1px);
    border-top-right-radius: 0.75rem;
    border-right-width: 2px;
    background: none;
  }

  /* Leave room for the bypass lines around a shared continuation. */
  .outcomes:has(> .terminal) {
    width: clamp(17rem, 100cqw - 4rem, 25rem);
  }

  .fork .path.terminal:not(:first-child, :last-child)::after {
    background: none;
  }

  .path.terminal:is(:first-child, :last-child)::after {
    display: none;
  }

  /* The catch connector comes down the outside of the try block. */
  .outcomes .path:last-child::before {
    left: calc(50% - 1px);
    right: 0;
    border-width: 2px 0 0 2px;
    border-radius: 0.75rem 0 0;
  }
</style>

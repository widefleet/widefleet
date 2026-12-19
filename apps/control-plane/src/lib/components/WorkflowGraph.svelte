<script lang="ts">
  import { workflowLayout } from "#lib/workflow-layout";
  import { copyWorkflow, downloadWorkflow } from "#lib/workflow-export";
  import { Button } from "@platform/ui/button";
  import Box from "@lucide/svelte/icons/box";
  import Timer from "@lucide/svelte/icons/timer";
  import Mail from "@lucide/svelte/icons/mail";
  import Minus from "@lucide/svelte/icons/minus";
  import Plus from "@lucide/svelte/icons/plus";
  import Copy from "@lucide/svelte/icons/copy";
  import Download from "@lucide/svelte/icons/download";
  import Check from "@lucide/svelte/icons/check";
  import FoldVertical from "@lucide/svelte/icons/fold-vertical";
  import UnfoldVertical from "@lucide/svelte/icons/unfold-vertical";
  import type { WorkflowNode } from "@platform/contracts";

  let { nodes, partial }: { nodes: WorkflowNode[] | undefined; partial?: boolean | undefined } =
    $props();

  let available = $state(0);

  let manualZoom = $state<number>();

  let folded = $state.raw<string[]>([]);

  let clipboard = $state<"idle" | "copied" | "failed">("idle");

  let diagram = $state<SVGSVGElement>();

  let pan: { x: number; y: number } | undefined;

  const layout = $derived(nodes?.length ? workflowLayout(nodes, new Set(folded)) : undefined);

  const fit = $derived(
    layout && available
      ? Math.max(1, Math.min(100, Math.floor((100 * (available - 2)) / layout.width)))
      : 100,
  );

  const zoom = $derived(manualZoom ?? fit);

  const label = $derived(folded.length ? "Expand all" : "Collapse all");

  function toggle(node: string) {
    folded = folded.includes(node) ? folded.filter((item) => item !== node) : [...folded, node];
  }

  async function copy() {
    if (!diagram) return;

    try {
      await copyWorkflow(diagram);
      clipboard = "copied";
    } catch {
      clipboard = "failed";
    }

    setTimeout(() => {
      clipboard = "idle";
    }, 2500);
  }
</script>

<section aria-label="Workflow graph" class="sticky top-4 flex min-w-0 flex-col overflow-hidden">
  {#if layout}
    <div class="text-muted-foreground flex h-9 items-center justify-between gap-1 px-1">
      <span class="pl-1 text-xs" role="status"
        >{clipboard === "failed"
          ? "Copy failed"
          : clipboard === "copied"
            ? "Copied"
            : partial
              ? "Partial graph"
              : ""}</span
      >
      <div class="flex shrink-0 items-center">
        {#if layout.controls.length}
          <Button
            size="icon-sm"
            variant="ghost"
            title={label}
            aria-label={label}
            onclick={() => (folded = folded.length ? [] : (layout?.controls ?? []))}
          >
            {#if folded.length}<UnfoldVertical />{:else}<FoldVertical />{/if}
          </Button>
        {/if}
        <Button
          size="icon-sm"
          variant="ghost"
          title="Copy graph"
          aria-label="Copy graph"
          onclick={copy}
        >
          {#if clipboard === "copied"}<Check />{:else}<Copy />{/if}
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          title="Download SVG"
          aria-label="Download SVG"
          onclick={() => diagram && downloadWorkflow(diagram)}><Download /></Button
        >
        <span class="bg-border mx-1 h-4 w-px"></span>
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
      role="group"
      aria-label="Pan diagram"
      bind:clientWidth={available}
      class="max-h-[min(36rem,calc(100dvh-5rem))] min-h-56 cursor-grab overflow-auto select-none active:cursor-grabbing"
      onpointerdown={(e) => {
        if (
          e.pointerType !== "mouse" ||
          e.button !== 0 ||
          (e.target instanceof Element && e.target.closest('[role="button"]'))
        )
          return;
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        pan = { x: el.scrollLeft + e.clientX, y: el.scrollTop + e.clientY };
      }}
      onpointermove={(e) => {
        if (pan && e.currentTarget.hasPointerCapture(e.pointerId))
          e.currentTarget.scrollTo(pan.x - e.clientX, pan.y - e.clientY);
      }}
      onlostpointercapture={() => (pan = undefined)}
    >
      <svg
        bind:this={diagram}
        class="mx-auto block max-w-none"
        viewBox={"0 0 " + layout.width + " " + layout.height}
        width={(layout.width * zoom) / 100}
        height={(layout.height * zoom) / 100}
        font-family="system-ui, sans-serif"
        text-anchor="middle"
        fill="var(--foreground)"
      >
        <title>Workflow structure</title>
        <g fill="none" stroke="var(--muted-foreground)" stroke-opacity="0.5">
          {#each layout.frames as frame (frame)}
            <rect {...frame} rx="13" stroke-dasharray="4 3" />
          {/each}
          <path
            d={layout.edges.map((e) => e.path).join(" ")}
            stroke-width="1.7"
            stroke-linejoin="round"
          />
        </g>
        {#each layout.dots as dot (dot)}
          <circle cx={dot.x} cy={dot.y} r="4" fill="var(--muted-foreground)" opacity=".75" />
        {/each}
        {#each layout.tiles as t (t.toggle ?? t)}
          {@const control = t.toggle}
          {@const hidden = control && folded.includes(control)}
          <g transform={"translate(" + t.x + " " + t.y + ")"} class:step={t.icon !== undefined}>
            {#if t.icon}<title>{t.icon}{t.detail.length ? " · " + t.detail.join(" ") : ""}</title
              >{/if}
            <rect
              x={-t.width / 2}
              width={t.width}
              height={t.height}
              fill="var(--background)"
              stroke="var(--border)"
              rx={t.icon ? 8 : 12}
            />
            {#if t.icon}
              <g
                transform={"translate(" + (-t.width / 2 + 12) + " " + (t.height / 2 - 8) + ")"}
                color="var(--muted-foreground)"
              >
                {#if t.icon === "do"}<Box size={16} />{:else if t.icon === "waitForEvent"}<Mail
                    size={16}
                  />{:else}<Timer size={16} />{/if}
              </g>
            {:else if control}
              <path
                d="M-3 -1L0 2L3 -1"
                transform={"translate(" +
                  (-t.width / 2 + 12) +
                  " " +
                  t.height / 2 +
                  ") rotate(" +
                  (hidden ? -90 : 0) +
                  ")"}
                fill="none"
                stroke="var(--muted-foreground)"
                stroke-width="1.5"
                stroke-linecap="round"
              />
            {/if}
            <text
              font-size={t.icon ? 13 : 12}
              font-weight={t.icon ? 500 : 400}
              fill={t.icon ? "var(--foreground)" : "var(--muted-foreground)"}
              >{#each t.lines as line, i (i)}<tspan
                  x={t.icon ? 10 : control ? 6 : 0}
                  y={(t.icon ? 24 : 16) + i * 17}>{line}</tspan
                >{/each}</text
            >
            {#each t.detail as detail, i (i)}
              <text
                x="10"
                y={t.height - 10 - (t.detail.length - i - 1) * 15}
                font-size="11"
                fill="var(--muted-foreground)">{detail}</text
              >
            {/each}
            {#if control}
              {@const target = Math.min(t.height + 14, Math.max(t.height, (24 * 100) / zoom))}
              <rect
                role="button"
                tabindex="0"
                aria-expanded={!hidden}
                aria-label={(hidden ? "Expand " : "Collapse ") + t.lines.join("")}
                x={-t.width / 2}
                width={t.width}
                y={(t.height - target) / 2}
                height={target}
                fill="transparent"
                rx="12"
                onclick={() => toggle(control)}
                onkeydown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    toggle(control);
                  }
                }}
              />
            {/if}
          </g>
        {/each}
      </svg>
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
  rect[role="button"] {
    cursor: pointer;
    outline: none;
  }
  rect[role="button"]:is(:hover, :focus-visible) {
    stroke: var(--foreground);
  }
</style>

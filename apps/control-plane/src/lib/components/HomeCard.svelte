<script lang="ts">
  import type { Snippet } from "svelte";
  import Layers2 from "@lucide/svelte/icons/layers-2";
  import IconImage from "./IconImage.svelte";

  let {
    app,
    icon,
    href,
    open,
    unlisted = false,
    options,
    footer,
  }: {
    app: { id: string; displayName: string; description: string | null; hostname: string };
    icon: string | null;
    href?: string;
    open?: () => void;
    unlisted?: boolean;
    options?: Snippet;
    footer?: Snippet;
  } = $props();
</script>

<li
  id={"app-" + app.id}
  class:border-dashed={unlisted}
  class="hover:border-primary/30 hover:bg-muted/30 relative flex h-full flex-col rounded-xl border transition-colors"
>
  <div class="flex-1 p-5">
    <div class="flex items-center gap-3">
      <span class="bg-primary/5 text-primary grid size-10 shrink-0 place-items-center rounded-xl">
        <IconImage source={icon}><Layers2 class="size-4" /></IconImage>
      </span>
      {#if href}
        <a
          {href}
          class="min-w-0 text-sm font-semibold wrap-anywhere after:absolute after:inset-0 after:rounded-xl"
          >{app.displayName}</a
        >
      {:else}
        <button
          type="button"
          class="min-w-0 text-left text-sm font-semibold wrap-anywhere after:absolute after:inset-0 after:rounded-xl"
          onclick={open}>{app.displayName}</button
        >
      {/if}
      {@render options?.()}
    </div>
    <p class="text-muted-foreground mt-3 line-clamp-2 text-xs/5 wrap-anywhere">
      {app.description ?? app.hostname}
    </p>
  </div>
  {#if footer}<div
      class="flex min-h-12 items-center justify-between gap-3 border-t py-1.5 pr-2 pl-5"
    >
      {@render footer()}
    </div>{/if}
</li>

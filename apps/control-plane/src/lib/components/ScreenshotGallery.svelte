<script lang="ts">
  import ChevronLeft from "@lucide/svelte/icons/chevron-left";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import { Button } from "@platform/ui/button";
  import * as Dialog from "@platform/ui/dialog";

  // A row of screenshots that pages with arrows instead of a scrollbar, and opens each picture
  // large in a lightbox on the same page.
  let { images, label }: { images: { src: string; alt: string }[]; label: string } = $props();

  // A screenshot that does not load is left out.
  let broken = $state<string[]>([]);

  const shown = $derived(images.filter((image) => !broken.includes(image.src)));

  let strip = $state<HTMLUListElement>();

  let canGoBack = $state(false);

  let canGoForward = $state(false);

  const measure = () => {
    if (!strip) return;
    canGoBack = strip.scrollLeft > 1;
    canGoForward = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
  };

  $effect(measure);

  // Pages by most of the visible width, so the next picture's edge stays in view for orientation.
  const page = (direction: 1 | -1) =>
    strip?.scrollBy({ left: direction * strip.clientWidth * 0.8 });

  let current = $state<number | null>(null);

  const enlarged = $derived(current === null ? undefined : shown[current]);

  const open = $derived(enlarged !== undefined);

  const step = (direction: 1 | -1) => {
    if (current !== null) current = (current + direction + shown.length) % shown.length;
  };

  let swipeStart: number | null = null;
</script>

<svelte:window onresize={measure} />

<div class="relative">
  <ul
    bind:this={strip}
    onscroll={measure}
    aria-label={label}
    class="flex snap-x gap-3 overflow-x-auto [scrollbar-width:none] motion-safe:scroll-smooth [&::-webkit-scrollbar]:hidden"
  >
    {#each images as image, index (image.src)}
      <li class="shrink-0 snap-start" hidden={broken.includes(image.src)}>
        <button
          type="button"
          class="focus-visible:ring-ring/50 block rounded-lg outline-none focus-visible:ring-3"
          onclick={() => (current = shown.indexOf(image))}
          aria-label={`Open screenshot ${index + 1} of ${images.length}`}
          ><img
            src={image.src}
            alt={image.alt}
            loading="lazy"
            onload={measure}
            onerror={() => broken.push(image.src)}
            class="bg-muted h-56 rounded-lg border"
          /></button
        >
      </li>
    {/each}
  </ul>
  {#if canGoBack}
    <Button
      variant="outline"
      size="icon"
      class="dark:bg-background dark:hover:bg-muted absolute inset-y-0 left-2 my-auto rounded-full shadow-sm"
      aria-label="Previous screenshots"
      onclick={() => page(-1)}><ChevronLeft /></Button
    >
  {/if}
  {#if canGoForward}
    <Button
      variant="outline"
      size="icon"
      class="dark:bg-background dark:hover:bg-muted absolute inset-y-0 right-2 my-auto rounded-full shadow-sm"
      aria-label="Next screenshots"
      onclick={() => page(1)}><ChevronRight /></Button
    >
  {/if}
</div>

<Dialog.Root {open} onOpenChange={(value) => !value && (current = null)}>
  {#if current !== null && enlarged}
    {@const image = enlarged}
    <Dialog.Content
      class="h-dvh w-screen max-w-none rounded-none bg-black/85 p-0 text-white ring-0 sm:max-w-none"
      onkeydown={(event) => {
        if (event.key === "ArrowLeft") step(-1);
        if (event.key === "ArrowRight") step(1);
      }}
    >
      <Dialog.Title class="sr-only">{image.alt}</Dialog.Title>
      <!-- Clicking the dark space beside the picture closes it, like the overlay of other dialogs. -->
      <div
        role="presentation"
        class="flex h-full items-center justify-center gap-4 px-4 py-14 sm:px-6"
        onclick={(event) => event.target === event.currentTarget && (current = null)}
        onpointerdown={(event) => (swipeStart = event.clientX)}
        onpointerup={(event) => {
          const distance = swipeStart === null ? 0 : event.clientX - swipeStart;
          swipeStart = null;
          if (Math.abs(distance) > 50) step(distance < 0 ? 1 : -1);
        }}
      >
        {#if shown.length > 1}
          <Button
            variant="ghost"
            size="icon-lg"
            class="hidden shrink-0 rounded-full sm:inline-flex"
            aria-label="Previous screenshot"
            onclick={() => step(-1)}><ChevronLeft /></Button
          >
        {/if}
        <img
          src={image.src}
          alt={image.alt}
          draggable="false"
          class="max-h-[calc(100dvh-7rem)] min-w-0 max-w-full rounded-lg object-contain select-none"
        />
        {#if shown.length > 1}
          <Button
            variant="ghost"
            size="icon-lg"
            class="hidden shrink-0 rounded-full sm:inline-flex"
            aria-label="Next screenshot"
            onclick={() => step(1)}><ChevronRight /></Button
          >
        {/if}
      </div>
      {#if shown.length > 1}
        <p class="absolute top-4 left-4 text-sm text-white/70 tabular-nums" aria-live="polite">
          {current + 1} / {shown.length}
        </p>
      {/if}
    </Dialog.Content>
  {/if}
</Dialog.Root>

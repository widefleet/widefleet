<script lang="ts">
  import Brand from "@platform/ui/brand";

  let { name, logo }: { name: string; logo: string | undefined } = $props();

  const letter = $derived(name.charAt(0).toUpperCase());
</script>

<!-- The client next to Widefleet, as PostHog, Linear and Slack show a connection. -->
<div class="mb-6 flex items-center gap-3" aria-hidden="true">
  <span
    class="bg-muted flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-full border"
  >
    {#if logo}
      <!-- The page allows no script, so a logo that fails to load shows the letter through ::before,
           which browsers draw only for a broken image. -->
      <img
        src={logo}
        alt=""
        data-letter={letter}
        referrerpolicy="no-referrer"
        class="before:bg-muted before:text-foreground relative size-8 object-contain before:absolute before:inset-[-8px] before:flex before:items-center before:justify-center before:text-lg before:font-semibold before:content-[attr(data-letter)]"
      />
    {:else}
      <span class="text-foreground text-lg font-semibold">{letter}</span>
    {/if}
  </span>
  <svg
    class="text-muted-foreground size-4 shrink-0"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    ><path d="M8 3 4 7l4 4" /><path d="M4 7h16" /><path d="m16 21 4-4-4-4" /><path
      d="M20 17H4"
    /></svg
  >
  <span class="bg-muted flex size-12 shrink-0 items-center justify-center rounded-full border">
    <Brand compact />
  </span>
</div>

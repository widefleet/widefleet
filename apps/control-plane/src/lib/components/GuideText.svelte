<script lang="ts" module>
  // Plain text with interface labels, menu paths and short code, as setup guides write them.
  export type GuidePart = string | { ui: string } | { menu: string[] } | { code: string };
</script>

<script lang="ts">
  let { parts }: { parts: GuidePart[] } = $props();
</script>

{#each parts as part, index (index)}{#if typeof part === "string"}{part}{:else if "ui" in part}<span
      class="text-foreground font-medium">{part.ui}</span
    >{:else if "menu" in part}<span class="text-foreground font-medium"
      >{part.menu.join(" › ")}</span
    >{:else}<code class="font-mono text-xs">{part.code}</code>{/if}{/each}

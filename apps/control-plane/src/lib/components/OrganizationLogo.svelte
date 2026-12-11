<script lang="ts">
  import * as Avatar from "@platform/ui/avatar";
  import { cn } from "@platform/ui/utils";

  let {
    name,
    logo,
    class: className,
    fallbackClass,
  }: { name: string; logo: string | null; class?: string; fallbackClass?: string } = $props();
</script>

<!-- The name is always shown next to the logo, so the logo itself is decorative. Bits UI keeps a
     loaded avatar loaded when its image goes away, so removing the logo starts a new avatar. -->
{#key Boolean(logo)}
  <Avatar.Root class={cn("shrink-0 after:rounded-[inherit]", className)} aria-hidden="true">
    {#if logo}
      <Avatar.Image src={logo} alt="" class="rounded-[inherit] object-contain" />
    {/if}
    <Avatar.Fallback class={cn("rounded-[inherit] font-medium", fallbackClass)}
      >{Array.from(name)[0]?.toUpperCase()}</Avatar.Fallback
    >
  </Avatar.Root>
{/key}

<script lang="ts">
  import { Button } from "@platform/ui/button";
  import type { McpPage } from "./pages.ts";

  let { page }: { page: Extract<McpPage, { kind: "organization" }> } = $props();

  // "Claude Code (plugin:…)" → the name people know, and the technical part shown quietly.
  const [clientName, clientSuffix] = $derived(page.clientName.split(/ \((.*)\)$/));

  const clientDetail = $derived(
    page.clientDomain ? `Verified domain: ${page.clientDomain}` : clientSuffix,
  );
</script>

<p class="text-muted-foreground mt-3 text-sm leading-relaxed wrap-anywhere">
  <strong class="text-foreground">{clientName}</strong> wants to use your apps in {page.organizationName}.
  It acts as you, with your access.
</p>
{#if clientDetail}<p class="text-muted-foreground mt-1 text-xs wrap-anywhere">
    {clientDetail}
  </p>{/if}
<form method="post" action="/oauth/continue" class="mt-6 grid gap-2">
  <input type="hidden" name="handle" value={page.handle} />
  <Button type="submit" name="provider" value="organization" class="h-11 w-full wrap-anywhere">
    Continue with {page.providerLabel}
  </Button>
  <Button type="submit" variant="ghost" name="provider" value="cancel" class="h-11 w-full"
    >Cancel</Button
  >
</form>
<p class="text-muted-foreground mt-6 border-t pt-4 text-xs leading-relaxed wrap-anywhere">
  {#if page.redirectIsLoopback}Afterwards you return to {clientName} on this computer.
  {:else}Afterwards you return to <strong class="text-foreground">{page.redirectHost}</strong>.{/if}
</p>

<script lang="ts">
  import { Button } from "@platform/ui/button";
  import type { McpPage } from "./pages.ts";

  let { page }: { page: Extract<McpPage, { kind: "organization" }> } = $props();
</script>

<p class="text-muted-foreground mt-3 text-sm leading-relaxed wrap-anywhere">
  <strong class="text-foreground">{page.clientName}</strong> will be able to use the app services
  available to your account at {page.organizationName}.
</p>
<p class="text-muted-foreground mt-3 text-xs leading-relaxed wrap-anywhere">
  Connecting to <strong class="text-foreground">{page.redirectHost}</strong>.
  {#if page.redirectIsLoopback}A local application on your device will receive this connection.{/if}
</p>
<form method="post" action="/oauth/continue" class="mt-6 grid gap-3">
  <input type="hidden" name="handle" value={page.handle} />
  <Button type="submit" name="provider" value="organization" class="h-11 w-full wrap-anywhere">
    Continue with {page.providerLabel}
  </Button>
  <Button type="submit" variant="ghost" name="provider" value="cancel" class="h-11 w-full"
    >Cancel</Button
  >
</form>

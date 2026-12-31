<script lang="ts">
  import { page } from "$app/state";
  import { Button } from "@platform/ui/button";
  import EmptyState from "#shadcn/components/EmptyState.svelte";
  import CircleAlert from "@lucide/svelte/icons/circle-alert";
  import { getWorkspaceContext } from "#lib/workspace-context";

  const workspace = getWorkspaceContext();

  // Below 500, the message says what the template's repository or release lacks.
  const reason = $derived(page.status < 500 ? page.error?.message : undefined);
</script>

<svelte:head><title>Template unavailable · Widefleet</title></svelte:head>
<EmptyState
  title="This template is not available"
  description={reason ?? "Templates are unavailable right now. Try again later."}
>
  {#snippet icon()}<CircleAlert />{/snippet}
  <Button href={workspace.path("/catalog/templates")} variant="outline">All templates</Button>
</EmptyState>

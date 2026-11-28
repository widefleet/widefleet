<script lang="ts">
  import { getAppContext } from "#lib/app-context";
  import { getApps } from "#lib/apps.remote";
  import AppDeployments from "#shadcn/components/AppDeployments.svelte";
  import AppRow from "#shadcn/components/AppRow.svelte";
  import { getWorkspaceContext } from "#lib/workspace-context";

  const workspace = getWorkspaceContext();

  const app = getAppContext();

  // The previews of this app that the person manages. Each is an app of its own, so it opens
  // its own page instead of joining this app's history.
  const managed = $derived(getApps({ organizationId: workspace.organizationId }));

  // Keep the confirmed list during transient failures, as the layout does with the app's details.
  const previews = $derived(
    (
      await managed.catch((cause: unknown) => {
        if (managed.error && managed.error.status >= 500 && managed.current) return managed.current;
        throw cause;
      })
    ).apps.filter((preview) => preview.parentId === app.data.app.id),
  );
</script>

<div class="space-y-10">
  {#if previews.length}
    <section aria-labelledby="previews-heading">
      <h2 id="previews-heading" class="text-base font-semibold">Previews</h2>
      <p class="text-muted-foreground mt-2 max-w-2xl text-sm leading-6">
        Each preview runs as its own app with its own data and deployment history.
      </p>
      <ul class="mt-4 divide-y" aria-label="Previews">
        {#each previews as preview (preview.id)}<AppRow app={preview} />{/each}
      </ul>
    </section>
  {/if}
  <AppDeployments
    data={app.data}
    search={app.search}
    requestId={app.requestId}
    rollbackPending={app.rollbackPending}
    submitRollback={app.submitRollback}
  />
</div>

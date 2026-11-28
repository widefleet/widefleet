<script lang="ts">
  import type { Snippet } from "svelte";
  import type { app as appSchema } from "@platform/contracts";
  import type { z } from "zod";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import AppIcon from "#shadcn/components/AppIcon.svelte";
  import AppStatus from "#shadcn/components/AppStatus.svelte";
  import { getWorkspaceContext } from "#lib/workspace-context";

  const workspace = getWorkspaceContext();

  // One app in a list of apps to manage; the whole row opens the app.
  let { app, badges }: { app: z.infer<typeof appSchema>; badges?: Snippet | undefined } = $props();
</script>

<li
  class="group relative grid grid-cols-[minmax(0,1fr)_24px] items-center gap-4 rounded-md px-3 py-3 hover:bg-muted/40 sm:grid-cols-[minmax(0,1fr)_190px_24px]"
>
  <div class="flex min-w-0 items-center gap-3">
    <AppIcon
      appId={app.id}
      deploymentId={app.web && app.state === "active" ? app.activeDeploymentId : null}
    />
    <div class="min-w-0">
      <div class="flex items-center gap-2">
        <a
          href={workspace.path(`/apps/${app.id}`)}
          class="truncate text-sm font-medium after:absolute after:inset-0 after:rounded-md"
          >{app.displayName}</a
        >{@render badges?.()}
      </div>
      <p class="text-muted-foreground mt-1 truncate text-xs">
        {app.web ? app.hostname : "Service only"}
      </p>
      <div class="mt-2 sm:hidden"><AppStatus state={app.state} /></div>
    </div>
  </div>
  <div class="hidden sm:block"><AppStatus state={app.state} /></div>
  <ChevronRight class="text-muted-foreground/50 group-hover:text-foreground size-4" />
</li>

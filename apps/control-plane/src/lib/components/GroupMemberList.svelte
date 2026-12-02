<script lang="ts">
  import { Button } from "@platform/ui/button";
  import { getGroupMembers } from "#lib/app-access.remote";
  import { getWorkspaceContext } from "#lib/workspace-context";
  import UserAvatar from "./UserAvatar.svelte";

  const workspace = getWorkspaceContext();

  let { group, name }: { group: string; name: string } = $props();

  // Each page continues the one before it.
  let cursors = $state<string[]>([]);

  const pages = $derived(
    [undefined, ...cursors].map((cursor) =>
      getGroupMembers({
        organizationId: workspace.organizationId,
        id: group,
        limit: 25,
        ...(cursor && { cursor }),
      }),
    ),
  );

  const last = $derived(pages.at(-1)?.current);

  // A page whose request failed has no answer of its own.
  const failed = $derived(Boolean(pages.at(-1)?.error));

  const empty = $derived(
    last?.value?.cursor === null && pages.every((page) => !page.current?.value?.people.length),
  );
</script>

<div class="bg-muted/50 space-y-1 rounded-md px-3 py-3">
  <ul aria-label={`Members of ${name}`}>
    {#each pages as page, index (index)}
      {#each page.current?.value?.people ?? [] as person (person.id)}
        <li class="flex items-center gap-3 py-1.5">
          <UserAvatar name={person.name} image={null} class="size-7" />
          <span class="min-w-0 text-xs">
            <span class="block truncate font-medium">{person.name}</span>
            <span class="text-muted-foreground block truncate"
              >{[person.jobTitle, person.department].filter(Boolean).join(" · ") ||
                person.email}</span
            >
          </span>
        </li>
      {/each}
    {/each}
  </ul>
  {#if last?.error}<p class="text-muted-foreground text-xs">{last.error}</p>
  {:else if failed}<p class="text-muted-foreground text-xs">
      Could not load the members. Check your connection and try again.
    </p>
  {:else if !last}<p class="text-muted-foreground py-1.5 text-xs">Loading members …</p>
  {:else if empty}<p class="text-muted-foreground py-1.5 text-xs">This group has no members.</p>
  {/if}
  {#if last?.value?.cursor}
    {@const cursor = last.value.cursor}
    <Button
      size="xs"
      variant="ghost"
      class="text-muted-foreground -ml-2"
      onclick={() => (cursors = [...cursors, cursor])}>Show more</Button
    >{/if}
</div>

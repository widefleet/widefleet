<script lang="ts">
  import { getGroupMembers } from "#lib/app-access.remote";
  import { getWorkspaceContext } from "#lib/workspace-context";

  const workspace = getWorkspaceContext();

  let { group }: { group: string } = $props();

  const members = $derived(
    getGroupMembers({ organizationId: workspace.organizationId, id: group, limit: 2 }),
  );

  const result = $derived(members.current);

  // The first names stand for the group; a further page means there are more.
  const summary = ({ people, cursor }: { people: { name: string }[]; cursor: string | null }) => {
    const names = people.map((person) => person.name);

    if (!names.length) return cursor ? "Show members" : "No members";

    return cursor ? `${names.join(", ")} and more` : names.join(" and ");
  };
</script>

{#if result?.value}
  <span class="text-muted-foreground block truncate text-xs">{summary(result.value)}</span>
{:else if result?.error}
  <span class="text-muted-foreground block text-xs">{result.error}</span>
{:else}
  <span class="bg-muted block h-4 w-40 animate-pulse rounded motion-reduce:animate-none"></span>
{/if}

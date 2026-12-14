<script lang="ts" module>
  import { browser } from "$app/env";

  // Changes to one app's groups and people reach the server in click order, also when the page is left and
  // opened again before earlier changes finish.
  const saves = new Map<string, Promise<void>>();

  // Leaving the page drops changes that have not reached the server yet, so the browser asks first.
  if (browser)
    window.addEventListener("beforeunload", (event) => {
      if (saves.size) event.preventDefault();
    });
</script>

<script lang="ts">
  import { onMount } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { appAccessGroup } from "@platform/contracts";
  import { toast } from "@platform/ui/sonner";
  import { Badge } from "@platform/ui/badge";
  import { Button } from "@platform/ui/button";
  import * as Command from "@platform/ui/command";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import ShieldCheck from "@lucide/svelte/icons/shield-check";
  import Users from "@lucide/svelte/icons/users";
  import X from "@lucide/svelte/icons/x";
  import {
    changeAccess,
    getAccessGroup,
    getAccessPerson,
    getAppAccess,
    searchAccessGroups,
    searchAccessPeople,
  } from "#lib/app-access.remote";
  import { failureMessage } from "#lib/sso-setup.svelte";
  import { getWorkspaceContext } from "#lib/workspace-context";
  import CapabilityStatus from "./CapabilityStatus.svelte";
  import Feedback from "./Feedback.svelte";
  import GroupMemberList from "./GroupMemberList.svelte";
  import GroupMembersSummary from "./GroupMembersSummary.svelte";
  import UserAvatar from "./UserAvatar.svelte";

  const workspace = getWorkspaceContext();

  let { appId }: { appId: string } = $props();

  const access = $derived(getAppAccess({ organizationId: workspace.organizationId, appId }));

  const data = $derived(
    await access.catch((cause: unknown) => {
      if (access.error && access.error.status >= 500 && access.current) return access.current;
      throw cause;
    }),
  );

  const status = {
    saved: "Saved · applies from the first deployment",
    pending: "Activation pending",
    active: "Active",
    failed: "Activation failed",
  };

  // Shown only while the rules differ from what the running app enforces.
  const stateHints = {
    saved: "Applies with the first deployment",
    pending: "Applying changes",
    failed: "Could not apply the changes.",
  };

  let refreshing = $state(false);

  const refresh = async () => {
    if (refreshing) return;
    refreshing = true;

    try {
      await access.refresh();
    } catch {
      // Keep the last confirmed result; the query exposes the refresh error.
    } finally {
      refreshing = false;
    }
  };

  onMount(() => {
    const timer = setInterval(() => {
      if (
        document.visibilityState === "visible" &&
        (data.state === "pending" || data.previews.some((preview) => preview.state === "pending"))
      )
        void refresh();
    }, 5000);

    return () => clearInterval(timer);
  });

  // The directory names each allowed group; a group it does not know keeps its ID.
  const lookups = $derived(
    data.groups.map((id) => ({
      id,
      lookup: getAccessGroup({ organizationId: workspace.organizationId, id }),
    })),
  );

  // The directory names each allowed person signed in under the current sign-in; a person it
  // does not know, or one named under an earlier sign-in, keeps their ID.
  const people = $derived(
    data.people.map((person) => ({
      person,
      key: JSON.stringify([person.issuer, person.subject]),
      lookup:
        person.issuer === data.signInIssuer
          ? getAccessPerson({ organizationId: workspace.organizationId, id: person.subject })
          : null,
    })),
  );

  const unavailable = $derived(
    [...lookups, ...people].find(({ lookup }) => lookup?.current?.error)?.lookup?.current?.error,
  );

  // Names found by the search, so an added group or person is named before its lookup answers.
  const found = new SvelteMap<string, string>();

  let expanded = $state<string | null>(null);

  type Entry =
    | { kind: "group"; id: string }
    | { kind: "person"; person: { issuer?: string; subject: string } };

  // `label` names the group or person in a failure message, as the page shows them.
  const change = (action: "add" | "remove", entry: Entry, label: string) => {
    // A queued change still belongs to the workspace and app it was made in.
    const target = { organizationId: workspace.organizationId, appId };
    const key = `${target.organizationId} ${target.appId}`;
    // Removing the last group or person the page shows opens the app to everyone on purpose.
    const last = action === "remove" && data.groups.length + data.people.length <= 1;

    const override = getAppAccess(target).withOverride((current) => {
      const groups =
        entry.kind === "group"
          ? [
              ...current.groups.filter((id) => id !== entry.id),
              ...(action === "add" ? [entry.id] : []),
            ]
          : current.groups;

      const people =
        entry.kind === "person"
          ? [
              ...current.people.filter(
                (person) =>
                  person.subject !== entry.person.subject ||
                  person.issuer !== (entry.person.issuer ?? current.signInIssuer),
              ),
              ...(action === "add"
                ? [{ issuer: current.signInIssuer ?? "", subject: entry.person.subject }]
                : []),
            ]
          : current.people;

      return {
        ...current,
        groups,
        people,
        // A changed rule is not enforced until the runtime confirms it.
        state: current.state === "active" ? "pending" : current.state,
      };
    });

    const queued = (saves.get(key) ?? Promise.resolve()).then(async () => {
      try {
        await changeAccess({ ...target, action, entry, last }).updates(override);
      } catch (cause) {
        toast.error(action === "add" ? `Could not allow ${label}.` : `Could not remove ${label}.`, {
          description: failureMessage(cause, "Try again."),
        });
        // The list may have changed elsewhere, as when a removal was refused.
        void getAppAccess(target).refresh();
      }
    });

    saves.set(key, queued);
    // Forget an app's queue once it has drained.
    void queued.then(() => {
      if (saves.get(key) === queued) saves.delete(key);
    });
  };

  let term = $state("");

  let query = $state("");

  // Searching waits for a pause in typing.
  $effect(() => {
    const next = term.trim();
    const timer = setTimeout(() => (query = next), 200);

    return () => clearTimeout(timer);
  });

  let searching = $state(false);

  let root = $state<HTMLElement | null>(null);

  // A value that cannot name a group can still find people by name or email address.
  const groupQuery = $derived(query && appAccessGroup.safeParse(query).success);

  const search = $derived(
    query && groupQuery && data.canManage
      ? searchAccessGroups({ organizationId: workspace.organizationId, appId, query })
      : null,
  );

  const peopleSearch = $derived(
    query && data.canManage
      ? searchAccessPeople({ organizationId: workspace.organizationId, appId, query })
      : null,
  );

  // Results belong to the text as typed; while typing pauses, the previous ones are not offered.
  const current = $derived(term.trim() === query);

  const results = $derived(current ? search?.current : undefined);

  const peopleResults = $derived(current ? peopleSearch?.current : undefined);

  const foundPeople = $derived(peopleResults?.value?.people ?? []);

  const named = (subject: string) =>
    data.people.some((person) => person.subject === subject && person.issuer === data.signInIssuer);

  // A pasted ID the directory knows leads the results with its name and members.
  const options = $derived.by(() => {
    const groups = results?.value?.groups ?? [];
    const pasted = results?.pasted?.group;

    return pasted && !groups.some(({ id }) => id === pasted.id) ? [pasted, ...groups] : groups;
  });

  // Where no directory lists groups, a pasted value is added as the ID sign-in reports for it.
  const typed = $derived.by(() => {
    const pasted = results?.pasted;

    if (!pasted || pasted.group || term.trim() !== query || data.groups.includes(pasted.id))
      return null;

    return pasted.id;
  });

  // Where no directory lists people, a typed value is added as the ID sign-in reports for them.
  const searched = $derived(
    (!groupQuery || results !== undefined) && (!query || peopleResults !== undefined),
  );

  // Offered once both searches answered, so Enter never picks it before a group ID could appear.
  const typedPerson = $derived(
    searched && peopleResults?.error && current && !named(query) && !/[\s,]/.test(query)
      ? query
      : null,
  );

  const add = (entry: Entry, name?: string) => {
    const id = entry.kind === "group" ? entry.id : entry.person.subject;

    if (name) found.set(id, name);

    if (entry.kind === "group" ? !data.groups.includes(id) : !named(id))
      change("add", entry, name ?? id);
    term = "";
    query = "";
  };
</script>

<section id="app-access" aria-labelledby="audience-heading" class="max-w-3xl space-y-6">
  <div>
    <h2 id="audience-heading" class="text-base font-semibold">App access</h2>
    <p class="text-muted-foreground mt-2 text-sm leading-6">
      These rules protect the published app, including its files and API requests. Allowed people
      and members of allowed groups can use it. Without either, everyone who signs in to your
      organization can. All previews inherit these rules.
    </p>
  </div>

  {#if access.error}<Feedback kind="error"
      >Could not refresh the status. Check your connection and try again.</Feedback
    >{/if}
  {#if data.error}<Feedback kind="error">{data.error}</Feedback>{/if}

  {#if data.inheritedFrom}
    <div class="rounded-xl border p-5">
      <p class="text-sm leading-6">
        This preview automatically inherits the original app's access rules. You cannot set separate
        rules.
      </p>
      <Button
        href={workspace.path(`/apps/${data.inheritedFrom}/access`)}
        variant="outline"
        class="mt-4">Original app rules</Button
      >
    </div>
  {/if}

  <div class="bg-background rounded-lg border shadow-xs">
    <div class="flex items-center gap-2 border-b px-4 py-4 text-sm font-medium">
      <Users class="text-muted-foreground size-4" />Allowed people and groups<Badge
        variant="secondary"
        class="ml-auto font-normal">{data.people.length + data.groups.length}</Badge
      >
    </div>

    {#if data.canManage}
      <div
        class="relative border-b px-3 py-2"
        bind:this={root}
        onfocusin={() => (searching = true)}
        onfocusout={(event) => {
          if (!(event.relatedTarget instanceof Node && root?.contains(event.relatedTarget)))
            searching = false;
        }}
      >
        <Command.Root
          shouldFilter={false}
          class="overflow-visible rounded-none! bg-transparent p-0"
        >
          <Command.Input
            placeholder="Add a person or group …"
            aria-label="Add a person or group"
            bind:value={term}
            onkeydown={(event) => {
              if (event.key === "Escape") term = "";
            }}
          />
          {#if searching && term.trim()}
            <Command.List
              class="bg-popover text-popover-foreground absolute inset-x-3 top-full z-20 mt-1 max-h-96 rounded-lg border p-1 shadow-md"
              onpointerdown={(event) => event.preventDefault()}
            >
              {#if foundPeople.length}
                <Command.Group heading="People">
                  {#each foundPeople as person (person.id)}
                    {@const allowed = named(person.id)}
                    <Command.Item
                      value={`person:${person.id}`}
                      disabled={allowed}
                      onSelect={() =>
                        add({ kind: "person", person: { subject: person.id } }, person.name)}
                      class="py-2"
                    >
                      <UserAvatar name={person.name} image={null} class="size-7" />
                      <span class="min-w-0 flex-1">
                        <span class="block truncate font-medium">{person.name}</span>
                        <span class="text-muted-foreground block truncate text-xs"
                          >{person.email ?? person.jobTitle ?? ""}</span
                        >
                      </span>
                      <span class="text-muted-foreground shrink-0 text-xs"
                        >{allowed ? "Allowed" : ""}</span
                      >
                    </Command.Item>
                  {/each}
                </Command.Group>
              {/if}
              {#if options.length}
                <Command.Group heading="Groups">
                  {#each options as group (group.id)}
                    {@const allowed = data.groups.includes(group.id)}
                    <Command.Item
                      value={`group:${group.id}`}
                      disabled={allowed}
                      onSelect={() => add({ kind: "group", id: group.id }, group.name)}
                      class="py-2"
                    >
                      <span
                        class="bg-muted text-muted-foreground flex size-7 shrink-0 items-center justify-center rounded-full"
                        ><Users class="size-3.5" /></span
                      >
                      <span class="min-w-0 flex-1 space-y-1">
                        <span class="block truncate font-medium">{group.name}</span>
                        <GroupMembersSummary group={group.id} />
                      </span>
                      <span class="text-muted-foreground shrink-0 text-xs"
                        >{allowed ? "Allowed" : ""}</span
                      >
                    </Command.Item>
                  {/each}
                </Command.Group>
              {/if}
              {#if !searched}
                <p class="text-muted-foreground px-2 py-2 text-xs">Searching …</p>
              {:else if !foundPeople.length && !options.length && !typed && !typedPerson}
                <p class="text-muted-foreground px-2 py-2 text-xs">
                  {peopleResults?.error ?? results?.error ?? "No people or groups found."}
                </p>
              {/if}
              {#if peopleResults?.value?.cursor || results?.value?.cursor}<p
                  class="text-muted-foreground px-2 py-1.5 text-xs"
                >
                  More match. Refine your search.
                </p>{/if}
              {#if typed}
                {@const value = typed}
                <Command.Item
                  value={`group-id:${value}`}
                  onSelect={() => add({ kind: "group", id: value })}
                >
                  <span class="min-w-0 flex-1 truncate">Add <code>{value}</code> as a group ID</span
                  >
                </Command.Item>
              {/if}
              {#if typedPerson}
                {@const value = typedPerson}
                <Command.Item
                  value={`person-id:${value}`}
                  onSelect={() => add({ kind: "person", person: { subject: value } })}
                >
                  <span class="min-w-0 flex-1 truncate"
                    >Add <code>{value}</code> as a person ID</span
                  >
                </Command.Item>
              {/if}
            </Command.List>
          {/if}
        </Command.Root>
      </div>
    {/if}

    {#if data.people.length || data.groups.length}
      <ul class="divide-y px-4" aria-label="Allowed people and groups">
        {#each people as { person, key, lookup } (key)}
          {@const known = lookup?.current?.person}
          {@const name = known?.name ?? found.get(person.subject)}
          {@const missing = !lookup || (lookup.current && !lookup.current.error && !known)}
          <li class="flex items-center gap-3 py-3">
            <UserAvatar name={name ?? "?"} image={null} class="size-7" />
            <div class="min-w-0 flex-1">
              {#if name}<p class="truncate text-sm font-medium">{name}</p>
              {:else}<p class="font-mono text-xs wrap-anywhere">{person.subject}</p>{/if}
              {#if known?.email}<p class="text-muted-foreground truncate text-xs">
                  {known.email}
                </p>
              {:else if missing}<p class="text-muted-foreground text-xs">
                  Not found in the directory.
                </p>{/if}
            </div>
            {#if data.canManage}<Button
                size="icon-xs"
                variant="ghost"
                class="text-muted-foreground"
                aria-label={`Remove ${name ?? person.subject}`}
                onclick={() => change("remove", { kind: "person", person }, name ?? person.subject)}
                ><X /></Button
              >{/if}
          </li>
        {/each}
        {#each lookups as { id, lookup } (id)}
          {@const group = lookup.current?.group}
          {@const name = group?.name ?? found.get(id)}
          {@const missing = lookup.current && !lookup.current.error && !group}
          <li class="py-3">
            <div class="flex items-center gap-3">
              <span
                class="bg-muted text-muted-foreground flex size-7 shrink-0 items-center justify-center rounded-full"
                ><Users class="size-3.5" /></span
              >
              <div class="min-w-0 flex-1 space-y-1">
                {#if name}<p class="truncate text-sm font-medium">{name}</p>
                {:else}<p class="font-mono text-xs wrap-anywhere">{id}</p>{/if}
                {#if missing}<p class="text-muted-foreground text-xs">
                    Not found in the directory.
                  </p>
                {:else if !unavailable}
                  <button
                    type="button"
                    class="hover:text-foreground focus-visible:ring-ring flex max-w-full items-center gap-1 rounded-sm text-left focus-visible:ring-2 focus-visible:outline-none"
                    aria-expanded={expanded === id}
                    onclick={() => (expanded = expanded === id ? null : id)}
                  >
                    <GroupMembersSummary group={id} />
                    <ChevronDown
                      class={[
                        "text-muted-foreground size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
                        expanded === id && "rotate-180",
                      ]}
                    />
                  </button>
                {/if}
              </div>
              {#if data.canManage}<Button
                  size="icon-xs"
                  variant="ghost"
                  class="text-muted-foreground"
                  aria-label={`Remove ${name ?? id}`}
                  onclick={() => change("remove", { kind: "group", id }, name ?? id)}><X /></Button
                >{/if}
            </div>
            {#if expanded === id}<div class="mt-3 ml-10">
                <GroupMemberList group={id} name={name ?? id} />
              </div>{/if}
          </li>
        {/each}
      </ul>
      {#if unavailable}<p class="text-muted-foreground border-t px-4 py-3 text-xs leading-5">
          Names and members are not shown. {unavailable}
        </p>{/if}
    {:else}
      <div class="px-4 py-6">
        <p class="text-sm">All signed-in users</p>
        <p class="text-muted-foreground mt-2 text-xs leading-5">
          Everyone who signs in to your organization can use the app.
        </p>
      </div>
    {/if}

    {#if data.state !== "active"}
      <div class="flex items-center gap-3 border-t px-4 py-3">
        <CapabilityStatus state={data.state} />
        <p class="text-muted-foreground min-w-0 flex-1 text-[11px] leading-4">
          {stateHints[data.state]}
        </p>
        <Button
          href={workspace.path(`/apps/${appId}/access`)}
          variant="ghost"
          size="icon-xs"
          class="text-muted-foreground"
          aria-label="Refresh status"
          data-sveltekit-reload
          onclick={(event) => {
            event.preventDefault();
            void refresh();
          }}
          aria-disabled={refreshing}
          ><RefreshCw class={refreshing ? "animate-spin motion-reduce:animate-none" : ""} /></Button
        >
      </div>
    {/if}
  </div>

  <div class="text-muted-foreground flex items-start gap-3 text-xs leading-6">
    <ShieldCheck class="mt-1 size-4 shrink-0" />
    <p>
      Group membership changes take effect after a new SSO sign-in. Permissions to manage this app
      are configured separately under Management access. On hosted installations, rule changes can
      take 60 seconds or longer to reach all locations, including after activation is confirmed.
    </p>
  </div>

  {#if data.previews.length}
    <section class="border-t pt-6">
      <h3 class="text-sm font-semibold">Preview activation</h3>
      <ul class="mt-3 divide-y">
        {#each data.previews as preview (preview.appId)}<li class="py-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <a
                href={workspace.path(`/apps/${preview.appId}/access`)}
                class="text-sm font-medium wrap-anywhere hover:underline">{preview.hostname}</a
              ><Badge variant="secondary">{status[preview.state]}</Badge>
            </div>
            {#if preview.error}<div class="mt-3">
                <Feedback kind="error">{preview.error}</Feedback>
              </div>{/if}
          </li>{/each}
      </ul>
    </section>
  {/if}
</section>

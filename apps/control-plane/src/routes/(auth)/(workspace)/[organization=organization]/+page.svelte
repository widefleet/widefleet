<script lang="ts">
  import { getApps } from "#lib/apps.remote";
  import { getCatalog, getOwnedApps, setHomeListing } from "#lib/catalog.remote";
  import { page } from "$app/state";
  import { goto } from "$app/navigation";
  import { Button, buttonVariants } from "@platform/ui/button";
  import * as DropdownMenu from "@platform/ui/dropdown-menu";
  import * as Popover from "@platform/ui/popover";
  import { toast } from "@platform/ui/sonner";
  import { failureMessage } from "#lib/sso-setup.svelte";
  import { Input } from "@platform/ui/input";
  import PageHeading from "#shadcn/components/PageHeading.svelte";
  import EmptyState from "#shadcn/components/EmptyState.svelte";
  import AppIcon from "#shadcn/components/AppIcon.svelte";
  import OpenApp from "#shadcn/components/OpenApp.svelte";
  import GetStarted from "#shadcn/components/GetStarted.svelte";
  import { getAssistantConnections } from "#lib/account.remote";
  import LayoutGrid from "@lucide/svelte/icons/layout-grid";
  import Search from "@lucide/svelte/icons/search";
  import Ellipsis from "@lucide/svelte/icons/ellipsis";
  import EyeOff from "@lucide/svelte/icons/eye-off";
  import Info from "@lucide/svelte/icons/info";
  import { onMount, untrack } from "svelte";
  import { getWorkspaceContext } from "#lib/workspace-context";
  import { getWorkspace } from "#lib/workspace.remote";
  import type { PageProps } from "./$types";

  let { params }: PageProps = $props();

  const workspace = getWorkspaceContext();

  const current = $derived(await getWorkspace({ organization: params.organization }));

  // The published apps are the organization's, so their section carries its name.
  const organizationName = $derived(current.organization.name);

  const catalog = $derived(await getCatalog({ organizationId: workspace.organizationId }));

  // The running apps the reader owns. Until they publish one, only its link leads to it.
  const owned = $derived(await getOwnedApps({ organizationId: workspace.organizationId }));

  const unlisted = $derived(owned.filter((app) => !app.catalogListed));

  const published = $derived(new Set(owned.flatMap((app) => (app.catalogListed ? [app.id] : []))));

  // Connectors have their place on My connections, so Home shows the other apps.
  const apps = $derived(catalog.filter((app) => !app.connector));

  // A card names the published connectors its app works with.
  const connectors = $derived(
    new Map(catalog.flatMap((app) => (app.connector ? [[app.id, app] as const] : []))),
  );

  const names = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

  // A tile leads the people who manage its app to the pages for managing it.
  const managed = $derived(
    new Set(
      (await getApps({ organizationId: workspace.organizationId })).apps.map((app) => app.id),
    ),
  );

  // The apps are already here, so the lists follow each keystroke. The address keeps the search
  // as typed, so a reload, a shared link or going back shows the same apps; opening Home again
  // starts without one. Going back restores the typed address as the shallow one. Only a real
  // navigation resets the field, so a slower address update cannot undo newer keystrokes.
  const addressSearch = () => (page.shallow?.url ?? page.url).searchParams.get("q") ?? "";

  let term = $derived(page.url && untrack(addressSearch));

  const search = $derived(term.trim().slice(0, 200));

  const searchFor = (value: string) => {
    term = value;
    const url = new URL(page.url.href);

    if (value.trim()) url.searchParams.set("q", value.slice(0, 200));
    else url.searchParams.delete("q");
    void goto(url, { shallow: true, replace: true });
  };

  // One search covers both sections.
  const found = (app: { displayName: string; description: string | null; hostname: string }) =>
    `${app.displayName} ${app.description ?? ""} ${app.hostname}`
      .toLocaleLowerCase("en")
      .includes(search.toLocaleLowerCase("en"));

  const matches = $derived(apps.filter(found));

  const unlistedMatches = $derived(unlisted.filter(found));

  // The newest unlisted apps lead; the others wait behind Show all, which the browser remembers.
  const expandedKey = "widefleet:home-unlisted-expanded";

  let expanded = $state(false);

  onMount(() => {
    try {
      expanded = localStorage.getItem(expandedKey) === "true";
    } catch {
      // Without storage, the section starts collapsed.
    }
  });

  const toggleExpanded = () => {
    expanded = !expanded;

    try {
      localStorage.setItem(expandedKey, String(expanded));
    } catch {
      // Without storage, the choice lasts until the page is left.
    }
  };

  // A search shows every unlisted match, so older apps can be found too.
  const shownUnlisted = $derived(
    search || expanded ? unlistedMatches : unlistedMatches.slice(0, 3),
  );

  const owner = $derived(current.principal.role === "owner");

  // An unreadable list leaves the connect step open instead of breaking Home.
  const connected = $derived(
    await getAssistantConnections({ organizationId: workspace.organizationId }).then(
      (connections) => connections.length > 0,
      () => false,
    ),
  );

  // Until its steps are done, Home leads to the first app. Skipping is remembered in this browser.
  const skippedKey = $derived(`widefleet:get-started-skipped:${workspace.organizationId}`);

  let skipped = $state(false);

  $effect(() => {
    try {
      skipped = localStorage.getItem(skippedKey) === "true";
    } catch {
      // Without storage, the steps show until they are done.
    }
  });

  const skipGetStarted = () => {
    skipped = true;

    try {
      localStorage.setItem(skippedKey, "true");
    } catch {
      // Without storage, skipping lasts until the page is left.
    }
  };

  // An owner is done once an app is published; a member once their assistant is connected.
  const gettingStarted = $derived(
    !skipped && !search && (owner ? !owned.some((app) => app.catalogListed) : !connected),
  );

  // A new organization welcomes its owner; Home with apps keeps its search.
  const welcome = $derived(gettingStarted && owner && !apps.length);

  // Each save returns both lists whole, so saves run one after another in the order they were
  // chosen. An earlier answer cannot then undo a later choice, also for another app.
  let listingSaves = Promise.resolve();

  // The card moves between the sections at once. A rejected change drops the overrides, so the
  // card returns, and the toast explains why.
  const setListing = (app: (typeof owned)[number], listed: boolean) => {
    // A queued save still belongs to the workspace it was chosen in.
    const { organizationId } = workspace;

    const ownedOverride = getOwnedApps({ organizationId }).withOverride((current) =>
      current.map((entry) => (entry.id === app.id ? { ...entry, catalogListed: listed } : entry)),
    );

    const { catalogListed: _, ...entry } = app;

    const catalogOverride = getCatalog({ organizationId }).withOverride((current) => {
      const others = current.filter((other) => other.id !== app.id);

      return listed
        ? [...others, entry].toSorted((left, right) =>
            left.displayName.localeCompare(right.displayName, "en"),
          )
        : others;
    });

    const saved = listingSaves.then(async () => {
      try {
        await setHomeListing({ organizationId, appId: app.id, listed }).updates(
          ownedOverride,
          catalogOverride,
        );

        return true;
      } catch (cause) {
        toast.error(`Could not ${listed ? "publish" : "unpublish"} ${app.displayName}.`, {
          description: failureMessage(cause, "Try again."),
        });

        return false;
      }
    });

    listingSaves = saved.then(() => {});

    return saved;
  };
</script>

{#snippet card(app: (typeof catalog)[number], unlistedApp: (typeof owned)[number] | null)}
  {@const used = app.uses.flatMap((id) => connectors.get(id) ?? [])}
  <li>
    <div
      class={[
        "hover:border-primary/30 hover:bg-muted/30 relative flex h-full flex-col rounded-xl border transition-colors",
        unlistedApp && "border-dashed",
      ]}
    >
      <div class="flex-1 p-5">
        <div class="flex items-center gap-3">
          <span
            class="bg-primary/5 text-primary grid size-10 shrink-0 place-items-center rounded-xl"
            ><AppIcon appId={app.id} deploymentId={app.activeDeploymentId} /></span
          >
          <a
            href={workspace.path(`${managed.has(app.id) ? "" : "/catalog"}/apps/${app.id}`)}
            class="min-w-0 text-sm font-semibold wrap-anywhere after:absolute after:inset-0 after:rounded-xl"
            >{app.displayName}</a
          >
          {#if !unlistedApp && published.has(app.id)}
            {@const own = owned.find((entry) => entry.id === app.id)}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger
                class={buttonVariants({
                  variant: "ghost",
                  size: "icon-sm",
                  class: "text-muted-foreground relative z-10 -my-1 ml-auto",
                })}
                aria-label={`Options for ${app.displayName}`}><Ellipsis /></DropdownMenu.Trigger
              >
              <DropdownMenu.Content align="end" class="w-44">
                <DropdownMenu.Item onclick={() => own && setListing(own, false)}
                  ><EyeOff />Unpublish</DropdownMenu.Item
                >
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          {/if}
        </div>
        <p class="text-muted-foreground mt-3 line-clamp-2 text-xs/5 wrap-anywhere">
          {app.description ?? app.hostname}
        </p>
      </div>
      <!-- Every card ends with the same bar, so the way into the app has a fixed place. -->
      <div class="flex min-h-12 items-center justify-between gap-3 border-t py-1.5 pr-2 pl-5">
        {#if unlistedApp}
          <Button
            variant="outline"
            size="sm"
            class="relative z-10"
            onclick={() => setListing(unlistedApp, true)}
            >Publish<span class="sr-only"> {app.displayName}</span></Button
          >
        {:else if used.length}
          <span
            role="img"
            aria-label={`Uses ${names.format(used.map((connector) => connector.displayName))}`}
            class="flex items-center"
          >
            {#each used.slice(0, 4) as connector (connector.id)}
              <!-- The icon is drawn for a larger box, so it is scaled into the circle. -->
              <span
                title={connector.displayName}
                class="bg-background ring-background -ml-1.5 grid size-6 place-items-center overflow-hidden rounded-full border ring-2 first:ml-0"
                ><span class="scale-[0.6]"
                  ><AppIcon
                    appId={connector.id}
                    deploymentId={connector.activeDeploymentId}
                  /></span
                ></span
              >
            {/each}
            {#if used.length > 4}<span class="text-muted-foreground ml-1.5 text-xs"
                >+{used.length - 4}</span
              >{/if}
          </span>
        {/if}
        <div class="relative z-10 ml-auto"><OpenApp {app} /></div>
      </div>
    </div>
  </li>
{/snippet}

<svelte:head><title>Home · Widefleet</title></svelte:head>
{#if welcome}
  <PageHeading
    title="Welcome to Widefleet"
    description="Your AI assistant builds apps for your team, and Widefleet runs them securely. Here is how to get your first app running."
  />
{:else}
  <PageHeading title="Home">
    <form
      role="search"
      class="relative w-full sm:w-64"
      onsubmit={(event) => event.preventDefault()}
    >
      <Search
        class="text-muted-foreground pointer-events-none absolute top-2.5 left-2.5 size-4"
      /><Input
        type="search"
        name="q"
        value={term}
        oninput={(event) => searchFor(event.currentTarget.value)}
        maxlength={200}
        placeholder="Search apps …"
        aria-label="Search apps"
        class="pl-8"
      />
    </form>
  </PageHeading>
{/if}
{#if gettingStarted}
  <GetStarted
    {owner}
    {connected}
    {organizationName}
    apps={owned}
    publish={async (app) => {
      if (await setListing(app, true))
        toast.success("You're all set.", {
          description: `${app.displayName} is now on Home for everyone in ${organizationName}.`,
        });
    }}
    skip={skipGetStarted}
  />
{/if}
{#if search && !matches.length && !unlistedMatches.length}
  <EmptyState title="No matching apps" description="Try another search or show all apps again."
    >{#snippet icon()}<Search />{/snippet}<Button variant="outline" onclick={() => searchFor("")}
      >Reset search</Button
    ></EmptyState
  >
{:else}
  <!-- While getting started, the last step offers the newest app, so one app is not shown twice. -->
  {#if unlistedMatches.length && !(gettingStarted && owner && unlisted.length === 1)}
    <section aria-labelledby="unlisted-heading" class="mt-8">
      <div class="flex min-h-8 items-center justify-between gap-4">
        <div class="flex items-center gap-1">
          <h2 id="unlisted-heading" class="flex items-center gap-2 text-sm font-medium">
            <EyeOff class="text-muted-foreground size-3.5" />Unlisted<span
              class="text-muted-foreground font-normal">{unlistedMatches.length}</span
            >
          </h2>
          <Popover.Root>
            <Popover.Trigger
              openOnHover
              class={buttonVariants({
                variant: "ghost",
                size: "icon-sm",
                class: "text-muted-foreground",
              })}
              aria-label="About unlisted apps"><Info /></Popover.Trigger
            >
            <!-- The text needs no focus, so focus stays on the button and Tab moves on. -->
            <Popover.Content
              align="start"
              trapFocus={false}
              onOpenAutoFocus={(event) => event.preventDefault()}
              aria-label="About unlisted apps"
              class="text-muted-foreground text-xs/5"
            >
              <p>Unlisted apps open through their link.</p>
              <p>Publish an app to show it on Home for everyone in {organizationName}.</p>
              <p>Either way, app access decides who can open it.</p>
            </Popover.Content>
          </Popover.Root>
        </div>
        {#if !search && unlisted.length > 3}
          <Button
            variant="ghost"
            size="sm"
            class="text-muted-foreground"
            aria-expanded={expanded}
            onclick={toggleExpanded}>{expanded ? "Show less" : "Show all"}</Button
          >
        {/if}
      </div>
      <ul class="mt-3 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {#each shownUnlisted as app (app.id)}{@render card(app, app)}{/each}
      </ul>
    </section>
  {/if}
  {#if (!search || matches.length) && !(gettingStarted && !apps.length)}
    <section aria-labelledby="published-heading" class={unlistedMatches.length ? "mt-12" : "mt-8"}>
      <h2
        id="published-heading"
        class="flex min-h-8 items-center gap-2 border-b pb-3 text-sm font-medium"
      >
        {organizationName}<span class="text-muted-foreground font-normal">{matches.length}</span>
      </h2>
      {#if matches.length}
        <ul class="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {#each matches as app (app.id)}{@render card(app, null)}{/each}
        </ul>
      {:else if unlisted.length}
        <p
          class="text-muted-foreground mt-6 rounded-xl border border-dashed px-6 py-10 text-center text-sm"
        >
          Nothing published yet
        </p>
      {:else if !gettingStarted}
        <EmptyState
          title="No apps to discover yet"
          description="Apps appear here once their owners publish them. Build the first one with your AI assistant."
          >{#snippet icon()}<LayoutGrid />{/snippet}
          <div class="flex flex-wrap justify-center gap-2">
            <Button href={workspace.path("/assistant")}>Connect your AI assistant</Button><Button
              href={workspace.path("/apps")}
              variant="outline">Go to Manage</Button
            >
          </div></EmptyState
        >
      {/if}
    </section>
  {/if}
{/if}

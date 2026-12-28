<script lang="ts" module>
  export type GetStartedApp = {
    id: string;
    url: string;
    displayName: string;
    activeDeploymentId: string | null;
    catalogListed: boolean;
  };
</script>

<script lang="ts" generics="App extends GetStartedApp">
  import type { Snippet } from "svelte";
  import { page } from "$app/state";
  import { getAssistantConnections } from "#lib/account.remote";
  import { getAssistantSetup } from "#lib/assistant-setup.remote";
  import { getOwnedApps } from "#lib/catalog.remote";
  import { getWorkspaceContext } from "#lib/workspace-context";
  import { Button } from "@platform/ui/button";
  import Check from "@lucide/svelte/icons/check";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import AgentPromptCard from "./AgentPromptCard.svelte";
  import AppIcon from "./AppIcon.svelte";
  import AssistantGuide, {
    assistantGuides,
    firstAppPrompt,
    organizationMcpUrl,
  } from "./AssistantGuide.svelte";
  import OpenApp from "./OpenApp.svelte";

  let {
    owner,
    connected,
    organizationName,
    apps,
    publish,
    skip,
  }: {
    // Owners start the organization, so they get the way to its first app. Members only connect.
    owner: boolean;
    connected: boolean;
    organizationName: string;
    apps: App[];
    publish: (app: App) => void;
    skip: () => void;
  } = $props();

  const workspace = getWorkspaceContext();

  const setup = $derived(await getAssistantSetup());

  const mcpUrl = $derived(organizationMcpUrl(setup, page.params.organization ?? ""));

  let chosen = $state(page.url.searchParams.get("assistant"));

  const guides = $derived(assistantGuides(setup, mcpUrl));

  // The guide opens on the first assistant until another is chosen.
  const shown = $derived(guides.find((guide) => guide.id === chosen) ?? guides[0]);

  // Someone may have connected another way, so only a chosen assistant is named.
  const target = $derived(
    chosen && shown && shown.id !== "other" ? shown.name : "your AI assistant",
  );

  const app = $derived(apps[0]);

  const steps = $derived([
    { id: "connect", done: connected },
    ...(owner
      ? [
          { id: "build", done: apps.length > 0 },
          { id: "share", done: apps.some((entry) => entry.catalogListed) },
        ]
      : []),
  ]);

  // The organization already exists, so it counts as the first finished step.
  const finished = $derived(1 + steps.filter((step) => step.done).length);

  // The next open step unfolds by itself; any step can be opened to look ahead or back.
  let picked = $state<string | null>(null);

  const open = $derived(picked ?? steps.find((step) => !step.done)?.id ?? null);

  const toggle = (id: string) => {
    picked = open === id ? "" : id;
  };

  // Setup happens in the assistant, usually in another window, so the steps check again when
  // this page is looked at again.
  const recheck = () => {
    if (document.visibilityState !== "visible") return;
    // A failed check keeps the last known steps; the next look checks again.
    getAssistantConnections({ organizationId: workspace.organizationId })
      .refresh()
      .catch(() => {});
    getOwnedApps({ organizationId: workspace.organizationId })
      .refresh()
      .catch(() => {});
  };

  const ideas = [
    {
      label: "Approvals",
      text: "an approval tracker where people submit requests and a manager approves or rejects them",
    },
    { label: "Mini CRM", text: "a simple CRM with our customers, contacts and open deals" },
    {
      label: "Equipment",
      text: "an equipment tracker that shows who has which laptop, phone or license",
    },
    {
      label: "Team directory",
      text: "a team directory with departments, roles and contact details",
    },
    {
      label: "KPI dashboard",
      text: "a dashboard that shows our key numbers from the tools we already use",
    },
  ];

  let idea = $state<string | null>(null);

  const prompt = $derived(
    idea
      ? `${firstAppPrompt(mcpUrl)}\n\nMy idea for the first app: ${idea}.`
      : firstAppPrompt(mcpUrl),
  );
</script>

<svelte:document onvisibilitychange={recheck} />
<svelte:window onfocus={recheck} />

{#snippet step(
  id: string,
  number: number,
  title: string,
  description: string,
  done: boolean,
  body: Snippet,
)}
  {@const expanded = open === id}
  <li class="relative flex gap-4">
    <span
      aria-hidden="true"
      class={[
        "relative z-10 mt-3 grid size-7 shrink-0 place-items-center rounded-full border text-xs font-medium tabular-nums",
        done
          ? "border-primary bg-primary text-primary-foreground"
          : expanded
            ? "border-primary text-foreground ring-primary/15 bg-background ring-4"
            : "bg-background text-muted-foreground",
      ]}
      >{#if done}<Check class="size-3.5" />{:else}{number}{/if}</span
    >
    <div class="min-w-0 flex-1">
      <button
        type="button"
        class="hover:bg-muted/50 -mx-2 flex w-[calc(100%+1rem)] items-start justify-between gap-4 rounded-lg px-2 py-3 text-left"
        aria-expanded={expanded}
        aria-controls={`get-started-${id}`}
        onclick={() => toggle(id)}
      >
        <span class="min-w-0">
          <span
            class={["block text-sm font-semibold", done && !expanded && "text-muted-foreground"]}
            >{title}<span class="sr-only">{done ? " (done)" : ""}</span></span
          >
          {#if !done || expanded}<span class="text-muted-foreground mt-0.5 block text-sm leading-6"
              >{description}</span
            >{/if}
        </span>
        <ChevronDown
          class={[
            "text-muted-foreground mt-0.5 size-4 shrink-0 transition-transform motion-reduce:transition-none",
            expanded && "rotate-180",
          ]}
        />
      </button>
      {#if expanded}<div id={`get-started-${id}`} class="pt-2 pb-5">{@render body()}</div>{/if}
    </div>
  </li>
{/snippet}

{#snippet waiting(text: string)}
  <p role="status" class="text-muted-foreground mt-4 flex items-center gap-2 text-sm">
    <LoaderCircle class="size-4 animate-spin motion-reduce:animate-none" />{text}
  </p>
{/snippet}

{#snippet connect()}
  <p class="text-sm font-medium">Which AI assistant do you use?</p>
  <AssistantGuide bind:chosen class="mt-2" />
  {#if connected}
    <p role="status" class="mt-4 flex items-center gap-2 text-sm font-medium">
      <Check class="text-primary size-4" />Your AI assistant is connected.
    </p>
  {:else}
    {@render waiting(`Waiting for ${target} to sign in …`)}
  {/if}
{/snippet}

{#snippet build()}
  <p class="text-sm font-medium">Need an idea?</p>
  <div class="mt-2 flex flex-wrap gap-2" role="group" aria-label="Ideas for your first app">
    {#each ideas as entry (entry.label)}
      <Button
        variant={idea === entry.text ? "default" : "outline"}
        size="sm"
        aria-pressed={idea === entry.text}
        onclick={() => (idea = idea === entry.text ? null : entry.text)}>{entry.label}</Button
      >
    {/each}
  </div>
  <AgentPromptCard
    id="get-started-prompt"
    class="mt-4"
    title="Copy the prompt"
    description={`Paste it into ${target}. It asks what you need, then builds the app and puts it online.`}
    {prompt}
  />
  <p class="text-muted-foreground mt-4 text-sm">
    Or <a
      class="text-foreground font-medium underline underline-offset-4"
      href={workspace.path("/catalog/templates")}>connect a tool you already use</a
    >, such as Gmail, Notion or HubSpot.
  </p>
  {#if !app}{@render waiting("Your app appears here once it is online …")}{/if}
{/snippet}

{#snippet share()}
  {#if app}
    <div class="flex flex-wrap items-center gap-3 rounded-lg border p-3">
      <span class="bg-primary/5 text-primary grid size-9 shrink-0 place-items-center rounded-lg"
        ><AppIcon appId={app.id} deploymentId={app.activeDeploymentId} /></span
      >
      <span class="min-w-0 flex-1 text-sm font-semibold wrap-anywhere">{app.displayName}</span>
      <div class="flex gap-2">
        <OpenApp {app} />
        {#if !app.catalogListed}<Button size="sm" onclick={() => publish(app)}
            >Publish<span class="sr-only"> {app.displayName}</span></Button
          >{/if}
      </div>
    </div>
  {:else}
    <p class="text-muted-foreground text-sm">Build your first app, then publish it here.</p>
  {/if}
{/snippet}

<section aria-labelledby="get-started-heading" class="mt-6 max-w-3xl">
  <header class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
    <!-- For owners, the page heading welcomes them; members get the step's own heading. -->
    {#if owner}
      <h2 id="get-started-heading" class="sr-only">Get started</h2>
      <span class="text-muted-foreground flex items-center gap-2 text-xs tabular-nums">
        <span class="bg-muted h-1.5 w-16 overflow-hidden rounded-full" aria-hidden="true"
          ><span
            class="bg-primary block h-full rounded-full"
            style:width={`${(finished / (steps.length + 1)) * 100}%`}
          ></span></span
        >{finished} of {steps.length + 1} done
      </span>
    {:else}
      <div class="min-w-0">
        <h2 id="get-started-heading" class="text-base font-semibold tracking-tight">
          Use your apps from your AI assistant
        </h2>
        <p class="text-muted-foreground mt-1 max-w-xl text-sm leading-6">
          Connect the AI assistant you already use, so it can work with the apps of {organizationName}.
        </p>
      </div>
    {/if}
    <Button variant="ghost" size="sm" class="text-muted-foreground -mr-2" onclick={skip}
      >Skip</Button
    >
  </header>
  <!-- The rail joins the step markers, so the steps read as one path. -->
  <ol
    class="before:bg-border relative mt-4 before:absolute before:top-5 before:bottom-5 before:left-3.5 before:w-px"
  >
    {#if owner}
      <li class="flex items-center gap-4">
        <span
          aria-hidden="true"
          class="border-primary bg-primary text-primary-foreground relative z-10 grid size-7 shrink-0 place-items-center rounded-full border"
          ><Check class="size-3.5" /></span
        >
        <span class="text-muted-foreground py-3 text-sm font-semibold"
          >Create your organization<span class="sr-only"> (done)</span></span
        >
      </li>
    {/if}
    {@render step(
      "connect",
      1,
      "Connect your AI assistant",
      "Add Widefleet to the AI assistant you already use, so it can build and use apps for you.",
      connected,
      connect,
    )}
    {#if owner}
      {@render step(
        "build",
        2,
        "Build your first app",
        "Tell your assistant what your team needs. It builds the app and puts it online.",
        apps.length > 0,
        build,
      )}
      {@render step(
        "share",
        3,
        "Share it with your team",
        `Publish your app so people with access in ${organizationName} can find it on Home.`,
        apps.some((entry) => entry.catalogListed),
        share,
      )}
    {/if}
  </ol>
</section>

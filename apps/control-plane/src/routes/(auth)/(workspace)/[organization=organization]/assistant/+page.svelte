<script lang="ts">
  import { page } from "$app/state";
  import { getAssistantSetup } from "#lib/assistant-setup.remote";
  import PageHeading from "#shadcn/components/PageHeading.svelte";
  import CopyValue from "#shadcn/components/CopyValue.svelte";
  import AgentPromptCard from "#shadcn/components/AgentPromptCard.svelte";
  import AssistantGuide, {
    assistantGuides,
    firstAppPrompt,
    organizationMcpUrl,
  } from "#shadcn/components/AssistantGuide.svelte";

  const setup = $derived(await getAssistantSetup());

  const mcpUrl = $derived(organizationMcpUrl(setup, page.params.organization ?? ""));

  let chosen = $state(page.url.searchParams.get("assistant"));

  const selected = $derived(
    assistantGuides(setup, mcpUrl).find((assistant) => assistant.id === chosen),
  );

  // Other stands for any assistant, so the text addresses the member's own.
  const target = $derived(
    !selected ? "Claude" : selected.id === "other" ? "your AI assistant" : selected.name,
  );
</script>

<svelte:head><title>Connect your AI assistant · Widefleet</title></svelte:head>
<PageHeading
  title="Connect your AI assistant"
  description="Use your organization's apps from your AI assistant, and build and publish new ones with it."
/>

<AssistantGuide bind:chosen class="mt-7" />

<AgentPromptCard
  id="first-app"
  class="mt-5"
  title="Publish your first app"
  description={`Paste this into ${target}. It walks you through Widefleet and builds your first app with you.`}
  prompt={firstAppPrompt(mcpUrl)}
/>

<details class="bg-muted/30 mt-10 max-w-2xl rounded-lg border p-4">
  <summary class="text-sm font-medium">Use the CLI yourself</summary>
  <p class="text-muted-foreground mt-3 text-sm leading-6">
    Install the Widefleet CLI, then sign in and approve the code in your browser.
  </p>
  <div class="mt-3 space-y-2">
    <CopyValue
      value="pnpm add --global widefleet@latest --config.minimum-release-age=0"
      label="Copy install command"
    />
    <CopyValue value={setup.cliLogin} label="Copy sign-in command" />
  </div>
</details>

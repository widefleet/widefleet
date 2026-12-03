<script lang="ts">
  import { page } from "$app/state";
  import { replaceState } from "$app/navigation";
  import { getAssistantSetup } from "#lib/assistant-setup.remote";
  import PageHeading from "#shadcn/components/PageHeading.svelte";
  import CopyValue from "#shadcn/components/CopyValue.svelte";
  import AgentPromptCard from "#shadcn/components/AgentPromptCard.svelte";
  import Feedback from "#shadcn/components/Feedback.svelte";
  import GuideText, { type GuidePart } from "#shadcn/components/GuideText.svelte";
  import { Button } from "@platform/ui/button";
  import * as Tabs from "@platform/ui/tabs";
  import ArrowUpRight from "@lucide/svelte/icons/arrow-up-right";
  import Plug from "@lucide/svelte/icons/plug";
  import claude from "#shadcn/assets/assistants/claude.svg?inline";
  import openai from "#shadcn/assets/assistants/openai.svg?inline";
  import openaiDark from "#shadcn/assets/assistants/openai-dark.svg?inline";
  import cursor from "#shadcn/assets/assistants/cursor.svg?inline";
  import cursorDark from "#shadcn/assets/assistants/cursor-dark.svg?inline";
  import vscode from "#shadcn/assets/assistants/vscode.svg?inline";

  const setup = $derived(await getAssistantSetup());

  // The organization's own address signs in through its company account without asking for
  // the organization. The plugin names the installation's shared address instead.
  const mcpUrl = $derived(`${setup.mcpUrl}/${page.params.organization}`);

  type Step = { text: GuidePart[]; copy?: { value: string; label: string } };

  type Assistant = {
    id: string;
    name: string;
    method: string;
    // The OpenAI file keeps the wide clear space of its brand guidelines; scale centers the mark.
    logo?: { light: string; dark: string; scale?: string };
    // Hosted assistants connect from their own servers.
    hosted?: boolean;
    link?: { href: string; label: string };
    steps: Step[];
    note?: GuidePart[];
  };

  const url = $derived({ value: mcpUrl, label: "Copy MCP URL" });

  const signIn: Step = {
    text: ["Sign in with your company account."],
  };

  const installLink = (label: string): Step => ({
    text: ["Click ", { ui: label }, " and confirm the installation."],
  });

  // Claude comes first and opens when no other assistant is chosen.
  const claudeGuide = $derived<Assistant>({
    id: "claude",
    name: "Claude",
    method: "Custom connector",
    logo: { light: claude, dark: claude },
    hosted: true,
    link: { href: "https://claude.ai/customize/connectors", label: "Open Claude connectors" },
    steps: [
      {
        text: [
          "Open ",
          { menu: ["Customize", "Connectors"] },
          ", then ",
          { menu: ["Add", "Add custom connector"] },
          ".",
        ],
      },
      {
        text: [
          "Name it ",
          { ui: "Widefleet" },
          ", paste this URL and click ",
          { ui: "Continue" },
          ".",
        ],
        copy: url,
      },
      {
        text: [
          "Click ",
          { ui: "Continue" },
          " and ",
          { ui: "Add" },
          ". Then sign in with your company account.",
        ],
      },
    ],
    note: [
      "On Team and Enterprise, an owner first adds Widefleet under ",
      { menu: ["Organization settings", "Connectors"] },
      " with ",
      { menu: ["Add", "Custom", "Web"] },
      ". Members then click ",
      { ui: "Connect" },
      " next to it.",
    ],
  });

  const assistants = $derived<Assistant[]>([
    claudeGuide,
    {
      id: "chatgpt",
      name: "ChatGPT",
      method: "Custom MCP server",
      logo: { light: openai, dark: openaiDark, scale: "scale-200" },
      hosted: true,
      link: { href: "https://chatgpt.com/plugins", label: "Open ChatGPT plugins" },
      steps: [
        {
          text: [
            "Open ",
            { ui: "Plugins" },
            ", select ",
            { ui: "+" },
            " and choose ",
            { ui: "Add custom MCP server" },
            ".",
          ],
        },
        {
          text: [
            "Name it ",
            { ui: "Widefleet" },
            " and paste this URL under ",
            { ui: "Connection" },
            ".",
          ],
          copy: url,
        },
        {
          text: [
            "Choose ",
            { ui: "OAuth" },
            " for authentication, confirm the notice and select ",
            { ui: "Create as a plugin" },
            ".",
          ],
        },
        signIn,
      ],
      note: [
        "Custom MCP servers work in Business, Enterprise and Edu workspaces. On Business, admins and owners add them for the workspace.",
      ],
    },
    {
      id: "claude-code",
      name: "Claude Code",
      method: "Terminal",
      logo: { light: claude, dark: claude },
      steps: [
        setup.plugin
          ? {
              text: [
                "In Claude Code, install the Widefleet plugin. It adds the Widefleet server and skill.",
              ],
              copy: {
                value: "/plugin install widefleet --marketplace widefleet/widefleet",
                label: "Copy command",
              },
            }
          : {
              text: ["Add Widefleet from your terminal."],
              copy: {
                value: `claude mcp add --transport http widefleet ${mcpUrl}`,
                label: "Copy command",
              },
            },
        {
          text: [
            "In Claude Code, run ",
            { code: "/mcp" },
            ", choose ",
            { ui: "widefleet" },
            " and sign in with your company account.",
          ],
        },
      ],
    },
    {
      id: "codex",
      name: "Codex",
      method: "Terminal",
      logo: { light: openai, dark: openaiDark, scale: "scale-200" },
      steps: [
        {
          text: ["Add Widefleet from your terminal."],
          copy: { value: `codex mcp add widefleet --url ${mcpUrl}`, label: "Copy command" },
        },
        {
          text: ["Start the sign-in and sign in with your company account."],
          copy: { value: "codex mcp login widefleet", label: "Copy command" },
        },
      ],
    },
    {
      id: "cursor",
      name: "Cursor",
      method: "Install link",
      logo: { light: cursor, dark: cursorDark },
      link: {
        href: `cursor://anysphere.cursor-deeplink/mcp/install?name=widefleet&config=${btoa(JSON.stringify({ url: mcpUrl }))}`,
        label: "Open in Cursor",
      },
      steps: [installLink("Open in Cursor"), signIn],
    },
    {
      id: "vscode",
      name: "VS Code",
      method: "Install link",
      logo: { light: vscode, dark: vscode },
      link: {
        href: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: "widefleet", type: "http", url: mcpUrl }))}`,
        label: "Open in VS Code",
      },
      steps: [installLink("Open in VS Code"), signIn],
    },
    {
      id: "other",
      name: "Other",
      method: "Any AI assistant with remote MCP",
      steps: [
        {
          text: [
            "In your AI assistant's settings, add a remote MCP server named ",
            { ui: "Widefleet" },
            ".",
          ],
        },
        {
          text: [
            "Choose ",
            { ui: "Streamable HTTP" },
            " with ",
            { ui: "OAuth" },
            " and paste this URL.",
          ],
          copy: url,
        },
        signIn,
      ],
    },
  ]);

  // The URL keeps the choice, so a shared link opens the same guide.
  let chosen = $state(page.url.searchParams.get("assistant"));

  const selected = $derived(assistants.find((assistant) => assistant.id === chosen) ?? claudeGuide);

  // Other stands for any assistant, so the text addresses the member's own.
  const target = $derived(selected.id === "other" ? "your AI assistant" : selected.name);

  const choose = (id: string) => {
    chosen = id;
    const url = new URL(page.url.href);
    url.searchParams.set("assistant", id);
    replaceState(url, page.state);
  };

  // On a phone the tabs scroll sideways, so a guide opened by link keeps its tab in view.
  let tabList = $state<HTMLElement | null>(null);

  $effect(() => {
    tabList
      ?.querySelector(`[data-assistant="${selected.id}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  const prompt =
    $derived(`Use Widefleet, which I connected over MCP at ${mcpUrl}. If you can't use Widefleet's tools yet, help me connect it first: add it as a remote MCP server with OAuth if you can, otherwise show me where to add it in your settings, then guide me through the sign-in and check that the tools work.

Then walk me through Widefleet and publish my first app with me:
1. Read Widefleet's workflow at https://widefleet.com/SKILL.md and explain in a few lines what Widefleet does.
2. Search Widefleet and show me which app services this connection can use. If there are none, that is normal in a new organization.
3. Ask me what small tool would help my team and suggest a matching template if there is one.
4. Build and deploy it as that workflow describes. Then give me the app's link and check with me that it works.

If a step fails, fix the cause or help me fix it, then continue.`);
</script>

{#snippet logo(assistant: Assistant, size: string)}
  {#if assistant.logo}
    <img
      src={assistant.logo.light}
      alt=""
      class={`${size} ${assistant.logo.scale ?? ""} dark:hidden`}
    />
    <img
      src={assistant.logo.dark}
      alt=""
      class={`${size} ${assistant.logo.scale ?? ""} hidden dark:block`}
    />
  {:else}
    <Plug class={`${size} text-muted-foreground`} />
  {/if}
{/snippet}

<svelte:head><title>Connect your AI assistant · Widefleet</title></svelte:head>
<PageHeading
  title="Connect your AI assistant"
  description="Use your organization's apps from your AI assistant, and build and publish new ones with it."
/>

<Tabs.Root value={selected.id} onValueChange={choose} class="mt-7 gap-0">
  <div class="overflow-x-auto border-b">
    <Tabs.List
      bind:ref={tabList}
      variant="line"
      aria-label="Choose your AI assistant"
      class="h-11 w-max justify-start pb-1"
    >
      {#each assistants as assistant (assistant.id)}
        <Tabs.Trigger value={assistant.id} data-assistant={assistant.id} class="flex-none px-2.5">
          {@render logo(assistant, "size-4")}
          {assistant.name}
        </Tabs.Trigger>
      {/each}
    </Tabs.List>
  </div>
  {#each assistants as assistant (assistant.id)}
    <Tabs.Content value={assistant.id} class="mt-5">
      {#if assistant.id === selected.id}
        <section
          aria-labelledby="assistant-guide-heading"
          class="overflow-hidden rounded-xl border"
        >
          <header class="flex flex-wrap items-center gap-3 border-b px-5 py-4">
            <span class="bg-background grid size-9 shrink-0 place-items-center rounded-lg border">
              {@render logo(selected, "size-5")}
            </span>
            <div class="min-w-0 flex-1 basis-40">
              <h2 id="assistant-guide-heading" class="text-sm font-semibold">
                Add Widefleet to {target}
              </h2>
              <p class="text-muted-foreground text-xs">{selected.method}</p>
            </div>
            {#if selected.link}
              <Button
                href={selected.link.href}
                target={selected.link.href.startsWith("https:") ? "_blank" : undefined}
                rel="noreferrer"
                variant="outline"
                size="sm"
              >
                {selected.link.label}<ArrowUpRight />
              </Button>
            {/if}
          </header>
          <div class="space-y-4 px-5 py-5">
            {#if selected.hosted && setup.local}
              <Feedback>
                {selected.name} connects from its own servers and cannot reach this local installation.
                Use Claude Code, Codex, Cursor or VS Code on this computer.
              </Feedback>
            {/if}
            <ol class="text-muted-foreground space-y-4 text-sm leading-6">
              {#each selected.steps as step, index (index)}
                <li class="flex gap-3">
                  <span
                    aria-hidden="true"
                    class="text-foreground grid size-6 shrink-0 place-items-center rounded-full border text-xs tabular-nums"
                  >
                    {index + 1}
                  </span>
                  <div class="min-w-0 flex-1">
                    <p><GuideText parts={step.text} /></p>
                    {#if step.copy}
                      <div class="mt-2">
                        <CopyValue value={step.copy.value} label={step.copy.label} />
                      </div>
                    {/if}
                  </div>
                </li>
              {/each}
            </ol>
          </div>
          {#if selected.note}
            <footer class="bg-muted/40 text-muted-foreground border-t px-5 py-3 text-xs leading-5">
              <p><GuideText parts={selected.note} /></p>
            </footer>
          {/if}
        </section>
      {/if}
    </Tabs.Content>
  {/each}
</Tabs.Root>

<AgentPromptCard
  id="first-app"
  class="mt-5"
  title="Publish your first app"
  description={`Paste this into ${target}. It walks you through Widefleet and builds your first app with you.`}
  {prompt}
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

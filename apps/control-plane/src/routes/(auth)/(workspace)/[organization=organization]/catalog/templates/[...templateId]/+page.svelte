<script lang="ts">
  import { getTemplate, installTemplate } from "#lib/catalog.remote";
  import { Button } from "@platform/ui/button";
  import { Input } from "@platform/ui/input";
  import { Label } from "@platform/ui/label";
  import OrganizationField from "#shadcn/OrganizationField.svelte";
  import { page } from "$app/state";
  import Markdown from "#shadcn/components/Markdown.svelte";
  import AgentPromptCard from "#shadcn/components/AgentPromptCard.svelte";
  import TemplateIcon from "#shadcn/components/TemplateIcon.svelte";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import ArrowUpRight from "@lucide/svelte/icons/arrow-up-right";
  import { getWorkspaceContext } from "#lib/workspace-context";
  import { appNamePlaceholder, appSlug, githubTemplateId } from "@platform/contracts";
  import { toast } from "@platform/ui/sonner";
  import { failureMessage } from "#lib/sso-setup.svelte";

  const workspace = getWorkspaceContext();

  const template = $derived(
    await getTemplate({
      organizationId: workspace.organizationId,
      templateId: page.params.templateId ?? "",
    }),
  );

  // A template outside the catalog comes from its publisher's GitHub repository.
  const repository = $derived(
    githubTemplateId.safeParse(template.id).data?.replace(/^github\//, ""),
  );

  // While the template's name is taken, the instructions name the host with a
  // placeholder for the app's name, which the name entered here replaces.
  const appHost = $derived.by(() => {
    const name = installTemplate.fields.name.value();

    return template.nameTaken && name && appSlug.safeParse(name).success
      ? `${name}${template.appHost.slice(appNamePlaceholder.length)}`
      : template.appHost;
  });

  const escapeHtml = (text: string) => text.replaceAll("<", "&lt;").replaceAll(">", "&gt;");

  const withAppHost = (html: string) =>
    html.replaceAll(escapeHtml(template.appHost), escapeHtml(appHost));

  // A failed install keeps what was entered and says why in a toast.
  const install = installTemplate.enhance(async ({ submit, fields }) => {
    try {
      if (await submit()) return;
      toast.error(`Could not install ${template.name}.`, {
        description: (fields.allIssues() ?? []).map((issue) => issue.message).join(" "),
      });
    } catch (cause) {
      toast.error(`Could not install ${template.name}.`, {
        description: failureMessage(cause, "Try again."),
      });
    }
  });

  // The install saves these secrets first, so it waits for every value.
  const secretsEntered = $derived(
    template.requiredSecrets.every((secret) =>
      Boolean(installTemplate.fields._secrets[secret]?.value()),
    ),
  );
</script>

{#snippet installFields()}
  <OrganizationField field={installTemplate.fields.organizationId} />
  <input {...installTemplate.fields.templateId.as("hidden", template.id)} />
  <input
    {...installTemplate.fields.network.as(
      "hidden",
      JSON.stringify(template.network ?? { backend: [], browser: [] }),
    )}
  />
{/snippet}

<!-- The field appears when the template's name is taken. -->
{#snippet nameField(classes: string, id?: string)}
  <Input
    {...installTemplate.fields.name.as("text")}
    {id}
    aria-label="App name"
    aria-describedby="name-taken"
    required
    maxlength={48}
    pattern="[a-z]([a-z0-9-]*[a-z0-9])?"
    class={classes}
    disabled={installTemplate.pending > 0}
  />
{/snippet}

{#snippet nameTakenNote()}
  <p id="name-taken" class="text-muted-foreground text-sm leading-6">
    An app named <code class="text-foreground">{template.appName}</code> already exists. Choose a name
    for this one; the instructions below use it.
  </p>
{/snippet}

<svelte:head><title>{template.name} template · Widefleet</title></svelte:head>
<a
  href={workspace.path("/catalog/templates")}
  class="text-muted-foreground hover:text-foreground mb-5 inline-flex items-center gap-2 text-sm"
  ><ArrowLeft class="size-4" />All templates</a
>
<div class="max-w-3xl">
  <div class="flex flex-wrap items-start justify-between gap-4 sm:flex-nowrap">
    <div class="min-w-0">
      <h1 class="flex items-center gap-3 text-2xl font-semibold tracking-tight">
        <TemplateIcon templateId={template.id} />{template.name}
      </h1>
      <p class="text-muted-foreground mt-2 text-sm leading-6">{template.description}</p>
      {#if repository}
        <p class="text-muted-foreground mt-2 text-sm leading-6">
          From
          <a
            href={template.source}
            target="_blank"
            rel="noreferrer"
            class="text-foreground underline underline-offset-4"
            >{repository}<span class="sr-only">Opens in a new tab</span></a
          >
          on GitHub, not from Widefleet. Install only apps whose publisher you trust.
        </p>
      {/if}
    </div>
    {#if template.installedAppId}
      <Button href={workspace.path(`/apps/${template.installedAppId}`)} class="w-full sm:w-auto"
        >Open</Button
      >
    {:else if template.installable && template.requiredSecrets.length === 0}
      <form {...install} class="flex w-full shrink-0 gap-2 sm:w-auto">
        {@render installFields()}
        {#if template.nameTaken}
          {@render nameField("min-w-0 flex-1 sm:w-48")}
        {/if}
        <Button
          type="submit"
          class={template.nameTaken ? "" : "w-full sm:w-auto"}
          disabled={installTemplate.pending > 0}
          >{installTemplate.pending ? "Installing …" : "Install"}</Button
        >
      </form>
    {/if}
  </div>
  {#if !template.installedAppId && template.installable && template.requiredSecrets.length === 0 && template.nameTaken}
    <div class="mt-3">{@render nameTakenNote()}</div>
  {/if}
  {#if !template.installedAppId && template.installable && template.requiredSecrets.length > 0}
    <form
      {...install}
      class="mt-6 space-y-4 rounded-lg border p-4"
      aria-labelledby="secrets-heading"
    >
      {@render installFields()}
      {#if template.nameTaken}
        <div class="space-y-2">
          <Label for="app-name">App name</Label>
          {@render nameTakenNote()}
          {@render nameField("sm:w-64", "app-name")}
        </div>
      {/if}
      <div>
        <h2 id="secrets-heading" class="text-sm font-semibold">Required secrets</h2>
        <p class="text-muted-foreground mt-1 text-sm leading-6">
          The app needs these values to run. They are saved as app secrets; the instructions below
          explain where to get them.
        </p>
      </div>
      {#each template.secretFields as { name: secret, helpHtml } (secret)}
        <div class="space-y-2">
          <Label for={`secret-${secret}`}><code>{secret}</code></Label>
          <Input
            {...installTemplate.fields._secrets[secret]?.as("password")}
            id={`secret-${secret}`}
            aria-describedby={helpHtml ? `secret-help-${secret}` : undefined}
            autocomplete="new-password"
            spellcheck={false}
            required
            disabled={installTemplate.pending > 0}
          />
          {#if helpHtml}
            <div id={`secret-help-${secret}`} class="text-muted-foreground">
              <Markdown html={withAppHost(helpHtml)} />
            </div>
          {/if}
        </div>
      {/each}
      <Button
        type="submit"
        class="w-full sm:w-auto"
        disabled={installTemplate.pending > 0 || !secretsEntered}
        >{installTemplate.pending ? "Installing …" : "Install"}</Button
      >
    </form>
  {/if}
  {#if !template.installedAppId && template.installable && template.network && template.network.backend.length + template.network.browser.length > 0}
    <p class="text-muted-foreground mt-3 text-sm leading-6">
      Installing allows the app to connect to
      {#each [...new Set( [...template.network.backend, ...template.network.browser] )] as origin, index (origin)}
        {index > 0 ? ", " : ""}<code class="text-foreground">{new URL(origin).host}</code>
      {/each}.
    </p>
  {/if}
  <AgentPromptCard
    id="setup"
    title="Set up with your AI assistant"
    description="Copy the prompt into your AI assistant. It deploys the app to this organization and guides you through configuration."
    prompt={template.prompt}
    class="mt-8"
  />
  {#if !repository}
    <a
      href={template.source}
      target="_blank"
      rel="noreferrer"
      class="mt-5 inline-flex items-center gap-1 text-sm underline underline-offset-4"
      >View source<ArrowUpRight class="size-3.5" /><span class="sr-only">Opens in a new tab</span
      ></a
    >
  {/if}
  <div class="mt-8 border-t pt-6">
    <Markdown html={withAppHost(template.html)} />
  </div>
</div>

<script lang="ts">
  import { tick } from "svelte";
  import { getTemplate, installTemplate, reserveTemplateApp } from "#lib/catalog.remote";
  import { sealAppSecret } from "#lib/secret-sealing";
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
  import { appNamePlaceholder, appSecretValue, appSlug } from "@platform/contracts";
  import { toast } from "@platform/ui/sonner";
  import { failureMessage } from "#lib/sso-setup.svelte";

  const workspace = getWorkspaceContext();

  const template = $derived(
    await getTemplate({
      organizationId: workspace.organizationId,
      templateId: page.params.templateId ?? "",
    }),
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

  // Where the runtime published a key, the values stay in fields that have no name and so are
  // never part of a submission. The form submits what this browser sealed from them instead.
  const entered = $state<Record<string, string>>({});

  let sealed = $state<Record<string, string>>({});

  const failed = (description: string) =>
    toast.error(`Could not install ${template.name}.`, { description });

  const issues = () =>
    (installTemplate.fields.allIssues() ?? []).map((issue) => issue.message).join(" ");

  // A failed install keeps what was entered and says why in a toast.
  const install = installTemplate.enhance(async (form) => {
    const key = template.sealingKey;

    try {
      if (!key) {
        if (!(await form.submit())) failed(issues());

        return;
      }

      const values = template.requiredSecrets.map(
        (secret) => [secret, entered[secret] ?? ""] as const,
      );

      for (const [secret, value] of values) {
        const issue = appSecretValue.safeParse(value).error?.issues[0];

        if (issue) {
          failed(`${secret}: ${issue.message}`);

          return;
        }
      }

      // A sealed value names its app, so the app exists before its secrets are sealed. The
      // install then continues that app.
      const { appId } = await reserveTemplateApp({
        organizationId: workspace.organizationId,
        name: installTemplate.fields.name.value() || template.id,
      });

      sealed = Object.fromEntries(
        await Promise.all(
          values.map(
            async ([secret, value]) =>
              [secret, await sealAppSecret(key, appId, secret, value)] as const,
          ),
        ),
      );

      // The submission above was read before the values were sealed. Submitting the form again
      // reads it as it is now, with the sealed values.
      await tick();

      try {
        if (!(await installTemplate.submit())) failed(issues());
      } finally {
        sealed = {};
      }
    } catch (cause) {
      failed(failureMessage(cause, "Try again."));
    }
  });

  // The install saves these secrets first, so it waits for every value.
  const secretsEntered = $derived(
    template.requiredSecrets.every((secret) =>
      Boolean(
        template.sealingKey ? entered[secret] : installTemplate.fields._secrets[secret]?.value(),
      ),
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

<!-- The field appears when the template's name is taken. While an install is pending it is
  read-only rather than disabled: the form is submitted again with the sealed secrets, and a
  disabled field would be left out of that submission. -->
{#snippet nameField(classes: string, id?: string)}
  <Input
    {...installTemplate.fields.name.as("text")}
    {id}
    aria-label="App name"
    aria-describedby="name-taken"
    required
    maxlength={48}
    pattern="[a-z]([a-z0-9-]*[a-z0-9])?"
    class={`${classes} read-only:pointer-events-none read-only:opacity-50`}
    readonly={installTemplate.pending > 0}
  />
{/snippet}

{#snippet nameTakenNote()}
  <p id="name-taken" class="text-muted-foreground text-sm leading-6">
    An app named <code class="text-foreground">{template.id}</code> already exists. Choose a name for
    this one; the instructions below use it.
  </p>
{/snippet}

<svelte:head><title>{template.name} template · Widefleet</title></svelte:head>
<a
  href={workspace.path("/catalog/templates")}
  class="text-muted-foreground hover:text-foreground mb-5 inline-flex items-center gap-2 text-sm"
  ><ArrowLeft class="size-4" />All templates</a
>
<div class="max-w-3xl">
  <div class="flex flex-wrap items-start justify-between gap-4">
    <div class="min-w-0">
      <h1 class="flex items-center gap-3 text-2xl font-semibold tracking-tight">
        <TemplateIcon templateId={template.id} />{template.name}
      </h1>
      <p class="text-muted-foreground mt-2 text-sm leading-6">{template.description}</p>
    </div>
    {#if template.installedAppId}
      <Button href={workspace.path(`/apps/${template.installedAppId}`)} class="w-full sm:w-auto"
        >Open</Button
      >
    {:else if template.installable && template.requiredSecrets.length === 0}
      <form {...install} class="flex w-full gap-2 sm:w-auto">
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
      {#each Object.entries(sealed) as [secret, value] (secret)}
        <input {...installTemplate.fields.sealedSecrets[secret]?.as("hidden", value)} />
      {/each}
      {#each template.secretFields as { name: secret, helpHtml } (secret)}
        <div class="space-y-2">
          <Label for={`secret-${secret}`}><code>{secret}</code></Label>
          {#if template.sealingKey}
            <Input
              type="password"
              bind:value={entered[secret]}
              id={`secret-${secret}`}
              aria-describedby={helpHtml ? `secret-help-${secret}` : undefined}
              autocomplete="new-password"
              spellcheck={false}
              required
              disabled={installTemplate.pending > 0}
            />
          {:else}
            <Input
              {...installTemplate.fields._secrets[secret]?.as("password")}
              id={`secret-${secret}`}
              aria-describedby={helpHtml ? `secret-help-${secret}` : undefined}
              autocomplete="new-password"
              spellcheck={false}
              required
              disabled={installTemplate.pending > 0}
            />
          {/if}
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
  <a
    href={template.source}
    target="_blank"
    rel="noreferrer"
    class="mt-5 inline-flex items-center gap-1 text-sm underline underline-offset-4"
    >View source<ArrowUpRight class="size-3.5" /><span class="sr-only">Opens in a new tab</span></a
  >
  <div class="mt-8 border-t pt-6">
    <Markdown html={withAppHost(template.html)} />
  </div>
</div>

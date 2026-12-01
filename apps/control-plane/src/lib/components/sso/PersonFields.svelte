<script lang="ts">
  import Contact from "@lucide/svelte/icons/contact";
  import Trash from "@lucide/svelte/icons/trash-2";
  import { directoryField, maxDirectoryFields, type settingsOverview } from "@platform/contracts";
  import type { z } from "zod";
  import { SettingsWriter, ssoDraft, ssoInput } from "#lib/sso-setup.svelte";
  import { Button } from "@platform/ui/button";
  import * as Dialog from "@platform/ui/dialog";
  import { Input } from "@platform/ui/input";
  import { Label } from "@platform/ui/label";
  import EmptyState from "../EmptyState.svelte";
  import Feedback from "../Feedback.svelte";
  import RestartDialog from "./RestartDialog.svelte";

  let {
    view,
    organizationId,
    readonly,
  }: {
    view: z.infer<typeof settingsOverview>;
    organizationId: string;
    readonly: boolean;
  } = $props();

  const fields = $derived(view.settings.directoryFields);

  let adding = $state(false);

  let name = $state("");

  let source = $state("");

  let inputError = $state("");

  let removing = $state<string | null>(null);

  const writer = new SettingsWriter(
    () => organizationId,
    () => {},
  );

  const save = async (next: z.infer<typeof directoryField>[]) => {
    await writer.save(() =>
      ssoInput({ ...ssoDraft(view, organizationId), directoryFields: next }, view),
    );

    return !writer.error;
  };

  const startAdding = () => {
    name = "";
    source = "";
    inputError = "";
    writer.error = "";
    adding = true;
  };

  const add = async (event: SubmitEvent) => {
    event.preventDefault();
    const parsed = directoryField.safeParse({ name, source });

    if (!parsed.success) {
      inputError = parsed.error.issues[0]?.message ?? "Enter a name and a property.";

      return;
    }

    if (fields.some((field) => field.name === parsed.data.name)) {
      inputError = `Apps already receive a field named ${parsed.data.name}.`;

      return;
    }

    inputError = "";

    if (await save([...fields, parsed.data])) adding = false;
  };

  const remove = async (field: string) => {
    removing = field;
    await save(fields.filter((entry) => entry.name !== field));
    removing = null;
  };
</script>

<section class="rounded-xl border" aria-labelledby="person-fields-title">
  <div class="flex flex-wrap items-start justify-between gap-4 p-6">
    <div class="max-w-md">
      <h2 id="person-fields-title" class="text-base font-semibold">Person fields</h2>
      <p class="text-muted-foreground mt-2 text-sm leading-6">
        Apps receive these Entra properties with each person, under the name you choose. Name,
        email, job title and department are always included.
      </p>
    </div>
    <Button
      variant="outline"
      size="sm"
      disabled={readonly || writer.busy || fields.length >= maxDirectoryFields}
      onclick={startAdding}>Add field</Button
    >
  </div>
  {#if writer.error && !adding}<div class="px-6 pb-4">
      <Feedback kind="error">{writer.error}</Feedback>
    </div>{/if}
  {#if fields.length === 0}
    <div class="border-t">
      <EmptyState
        title="No additional fields"
        description="Add a field when apps need more about a person, such as a personnel number."
        >{#snippet icon()}<Contact />{/snippet}</EmptyState
      >
    </div>
  {:else}
    <ul class="divide-y border-t" aria-label="Person fields">
      {#each fields as field (field.name)}
        <li class="flex min-h-8 items-center gap-3 px-6 py-3.5">
          <div class="min-w-0 flex-1">
            <p class="truncate font-mono text-xs leading-5">{field.name}</p>
            <p class="text-muted-foreground truncate text-xs leading-5">
              From <span class="font-mono">{field.source}</span>
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove ${field.name}`}
            title={`Remove ${field.name}`}
            disabled={readonly || writer.busy}
            onclick={() => remove(field.name)}><Trash /></Button
          >
          {#if removing === field.name}<span class="sr-only" role="status"
              >Removing {field.name}</span
            >{/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>

<Dialog.Root
  open={adding}
  onOpenChange={(next) => {
    if (!next && !writer.busy) adding = false;
  }}
>
  <Dialog.Content
    class="sm:max-w-lg"
    showCloseButton={!writer.busy}
    onInteractOutside={(event) => {
      if (writer.busy) event.preventDefault();
    }}
    onEscapeKeydown={(event) => {
      if (writer.busy) event.preventDefault();
    }}
  >
    <form class="grid gap-4" onsubmit={add}>
      <Dialog.Header>
        <Dialog.Title>Add person field</Dialog.Title>
        <Dialog.Description>
          Choose the name apps use and the Microsoft Graph user property it comes from.
        </Dialog.Description>
      </Dialog.Header>
      <div class="space-y-2">
        <Label for="new-person-field-name">Name in apps</Label>
        <Input
          id="new-person-field-name"
          bind:value={name}
          placeholder="personnelNumber"
          autocomplete="off"
          spellcheck={false}
          required
        />
      </div>
      <div class="space-y-2">
        <Label for="new-person-field-source">Entra property</Label>
        <Input
          id="new-person-field-source"
          bind:value={source}
          placeholder="employeeId"
          autocomplete="off"
          spellcheck={false}
          aria-describedby="new-person-field-source-hint"
          required
        />
        <p id="new-person-field-source-hint" class="text-muted-foreground text-xs">
          For a value inside a property, add its name after a dot, such as
          <span class="font-mono">onPremisesExtensionAttributes.extensionAttribute1</span>.
        </p>
      </div>
      {#if inputError}<p class="text-destructive text-xs" role="alert">{inputError}</p>{/if}
      {#if writer.error}<Feedback kind="error">{writer.error}</Feedback>{/if}
      <Dialog.Footer>
        <Button variant="outline" disabled={writer.busy} onclick={() => (adding = false)}
          >Cancel</Button
        >
        <Button type="submit" disabled={writer.busy}
          >{writer.busy ? "Adding …" : "Add field"}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
<RestartDialog {writer} />

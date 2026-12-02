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
  import { toast } from "@platform/ui/sonner";
  import EmptyState from "../EmptyState.svelte";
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

  // The list changes at once; the saved settings replace it, and a failure restores them.
  let override = $state<z.infer<typeof directoryField>[] | null>(null);

  const fields = $derived(override ?? view.settings.directoryFields);

  const google = $derived(view.sso?.appIdentityType === "google");

  let adding = $state(false);

  let name = $state("");

  let source = $state("");

  let inputError = $state("");

  const writer = new SettingsWriter(
    () => organizationId,
    () => {},
  );

  let latest = 0;

  // Saves run in click order, each with the whole list as it looked after that click.
  let queue = Promise.resolve();

  const save = (next: z.infer<typeof directoryField>[], failure: string) => {
    const change = ++latest;
    override = next;
    queue = queue.then(async () => {
      await writer.save(() =>
        ssoInput({ ...ssoDraft(view, organizationId), directoryFields: next }, view),
      );

      if (writer.error) toast.error(failure, { description: writer.error });
      writer.error = "";

      if (change === latest) override = null;
    });
  };

  const startAdding = () => {
    name = "";
    source = "";
    inputError = "";
    adding = true;
  };

  const add = (event: SubmitEvent) => {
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

    adding = false;
    save([...fields, parsed.data], `Could not add ${parsed.data.name}.`);
  };

  const remove = (field: string) =>
    save(
      fields.filter((entry) => entry.name !== field),
      `Could not remove ${field}.`,
    );
</script>

<section class="rounded-xl border" aria-labelledby="person-fields-title">
  <div class="flex flex-wrap items-start justify-between gap-4 p-6">
    <div class="max-w-md">
      <h2 id="person-fields-title" class="text-base font-semibold">Person fields</h2>
      <p class="text-muted-foreground mt-2 text-sm leading-6">
        Apps receive these {google ? "Google Workspace" : "Entra"} properties with each person,
        under the name you choose. Name, email, job title and department are always included.
      </p>
    </div>
    <Button
      variant="outline"
      size="sm"
      disabled={readonly || fields.length >= maxDirectoryFields}
      onclick={startAdding}>Add field</Button
    >
  </div>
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
            disabled={readonly}
            onclick={() => remove(field.name)}><Trash /></Button
          >
        </li>
      {/each}
    </ul>
  {/if}
</section>

<Dialog.Root
  open={adding}
  onOpenChange={(next) => {
    if (!next) adding = false;
  }}
>
  <Dialog.Content class="sm:max-w-lg">
    <form class="grid gap-4" onsubmit={add}>
      <Dialog.Header>
        <Dialog.Title>Add person field</Dialog.Title>
        <Dialog.Description>
          Choose the name apps use and the {google
            ? "Google Workspace user property"
            : "Microsoft Graph user property"} it comes from.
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
        <Label for="new-person-field-source"
          >{google ? "Google Workspace property" : "Entra property"}</Label
        >
        <Input
          id="new-person-field-source"
          bind:value={source}
          placeholder={google ? "externalIds.organization" : "employeeId"}
          autocomplete="off"
          spellcheck={false}
          aria-describedby="new-person-field-source-hint"
          required
        />
        <p id="new-person-field-source-hint" class="text-muted-foreground text-xs leading-5">
          {#if google}
            In a list, name the entry's type, such as
            <span class="font-mono">externalIds.organization</span> for the employee ID. For a custom
            attribute, use <span class="font-mono">customSchemas.Category.Attribute</span>.
          {:else}
            For a value inside a property, add its name after a dot, such as
            <span class="font-mono">onPremisesExtensionAttributes.extensionAttribute1</span>.
          {/if}
        </p>
      </div>
      {#if inputError}<p class="text-destructive text-xs" role="alert">{inputError}</p>{/if}
      <Dialog.Footer>
        <Button variant="outline" onclick={() => (adding = false)}>Cancel</Button>
        <Button type="submit">Add field</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
<RestartDialog {writer} />

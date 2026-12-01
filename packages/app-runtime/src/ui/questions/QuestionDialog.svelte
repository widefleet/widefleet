<script lang="ts">
  import type { InputRequest, InputResponse } from "@platform/contracts";
  import { Button } from "@platform/ui/button";
  import { untrack } from "svelte";
  import * as Field from "@platform/ui/field";
  import InputField from "../input-form/InputField.svelte";
  import { answerValue, initialValue, type FieldValue } from "../input-form/fields.ts";

  let {
    inputRequests,
    onanswer,
  }: {
    inputRequests: Record<string, InputRequest>;
    onanswer: (responses: Record<string, InputResponse>) => void;
  } = $props();

  let dialog = $state<HTMLDialogElement>();

  // Request and field names cannot contain dots, so the key is unambiguous.
  const key = (name: string, field: string) => `${name}.${field}`;

  // Each question mounts its own dialog, so the form starts from the requests once.
  const values = $state<Record<string, FieldValue>>(
    untrack(() =>
      Object.fromEntries(
        Object.entries(inputRequests).flatMap(([name, request]) =>
          Object.entries(request.requestedSchema.properties).map(([field, schema]) => [
            key(name, field),
            initialValue(schema),
          ]),
        ),
      ),
    ),
  );

  const asksForInput = $derived(
    Object.values(inputRequests).some(
      (request) => Object.keys(request.requestedSchema.properties).length > 0,
    ),
  );

  const reply = (action: "accept" | "decline" | "cancel") =>
    onanswer(
      Object.fromEntries(
        Object.entries(inputRequests).map(([name, request]) => [
          name,
          action === "accept"
            ? {
                action,
                content: Object.fromEntries(
                  Object.entries(request.requestedSchema.properties).flatMap(([field, schema]) => {
                    const value = answerValue(schema, values[key(name, field)]);

                    return value === undefined ? [] : [[field, value]];
                  }),
                ),
              }
            : { action },
        ]),
      ),
    );

  $effect(() => {
    dialog?.showModal();
  });
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="widefleet-question-title"
  class="bg-background text-foreground m-auto w-[min(32rem,calc(100vw-2rem))] max-h-[calc(100vh-2rem)] overflow-auto rounded-xl border p-5 shadow-lg backdrop:bg-black/40"
  oncancel={(event) => {
    // Escape dismisses the question without answering it.
    event.preventDefault();
    reply("cancel");
  }}
>
  <form
    class="flex flex-col gap-5"
    onsubmit={(event) => {
      event.preventDefault();
      reply("accept");
    }}
  >
    <p id="widefleet-question-title" class="text-muted-foreground text-xs font-medium">Widefleet</p>
    {#each Object.entries(inputRequests) as [name, request] (name)}
      <Field.Set>
        <Field.Description class="text-foreground text-sm whitespace-pre-wrap"
          >{request.message}</Field.Description
        >
        {#if Object.keys(request.requestedSchema.properties).length > 0}
          <Field.Group>
            {#each Object.entries(request.requestedSchema.properties) as [field, schema] (field)}
              <InputField
                id={key(name, field)}
                name={field}
                field={schema}
                required={request.requestedSchema.required?.includes(field) ?? false}
                bind:value={values[key(name, field)]}
              />
            {/each}
          </Field.Group>
        {/if}
      </Field.Set>
    {/each}
    <div class="flex justify-end gap-2">
      <Button type="button" variant="outline" onclick={() => reply("decline")}>Decline</Button>
      <Button type="submit">{asksForInput ? "Submit" : "Confirm"}</Button>
    </div>
  </form>
</dialog>

<script lang="ts">
  import {
    App,
    applyDocumentTheme,
    applyHostFonts,
    applyHostStyleVariables,
    type McpUiHostContext,
  } from "@modelcontextprotocol/ext-apps";
  import { Button } from "@platform/ui/button";
  import * as Field from "@platform/ui/field";
  import { z } from "zod";
  import {
    inputFormMetaKey,
    inputFormQuestion,
    type InputFormQuestion,
  } from "../../mcp-input-form.ts";
  import InputField from "./InputField.svelte";
  import { answerValue, initialValue, type FieldValue } from "./fields.ts";

  const meta = z.looseObject({ [inputFormMetaKey]: inputFormQuestion });

  // Replaced as a whole, never changed in place; plain objects can be posted to the host.
  let question = $state.raw<InputFormQuestion>();

  let values = $state<Record<string, FieldValue>>({});

  let status = $state("");

  let sending = $state(false);

  const app = new App({ name: "Widefleet input form", version: "1.0.0" });

  // Request and field names cannot contain dots, so the key is unambiguous.
  const key = (name: string, field: string) => `${name}.${field}`;

  const show = (next: InputFormQuestion) => {
    question = next;
    status = "";
    values = Object.fromEntries(
      Object.entries(next.inputRequests).flatMap(([name, request]) =>
        Object.entries(request.requestedSchema.properties).map(([field, schema]) => [
          key(name, field),
          initialValue(schema),
        ]),
      ),
    );
  };

  const theme = (context: McpUiHostContext | undefined) => {
    if (context?.theme) applyDocumentTheme(context.theme);

    if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);

    if (context?.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
  };

  const text = (content: { type: string; text?: string }[] | undefined) =>
    (content ?? [])
      .flatMap((entry) => (entry.type === "text" && entry.text ? [entry.text] : []))
      .join("\n");

  // The model learns the outcome from the host. Some hosts accept model context but never
  // show it to the model, so a short message also says what happened. Service results stay
  // out of that message: it is shown as the person's own words.
  const report = async (summary: string, details: string) => {
    const host = app.getHostCapabilities();

    // Delivery is best effort: the person already sees the outcome in the form.
    if (host?.updateModelContext)
      await app
        .updateModelContext({ content: [{ type: "text", text: details }] })
        .catch(() => undefined);

    if (!host?.message) return true;

    const sent = await app
      .sendMessage({ role: "user", content: [{ type: "text", text: summary }] })
      .catch(() => undefined);

    return sent !== undefined && !sent.isError;
  };

  const reply = async (action: "accept" | "decline") => {
    if (!question) return;
    const asked = question;
    sending = true;
    status = "Sending…";

    const inputResponses = Object.fromEntries(
      Object.entries(asked.inputRequests).map(([name, request]) => [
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
    );

    try {
      const result = await app.callServerTool({
        name: "answer",
        arguments: { ...asked.call, requestState: asked.requestState, inputResponses },
      });

      const next = meta.safeParse(result._meta);
      const message = text(result.content);

      if (next.success) {
        show(next.data[inputFormMetaKey]);

        return;
      }

      question = undefined;

      const method = asked.call.method;

      const summary =
        action === "decline"
          ? `I declined the form for ${method}.`
          : result.isError
            ? `I answered the form for ${method}, but the call failed.`
            : `I answered the form for ${method} and the call ran. Do not call it again; read the current state if you need its result.`;

      const details = result.isError
        ? `The person answered the form for ${method}, but the call failed: ${message}`
        : `The person answered the form for ${method}. Result: ${message}`;

      status = result.isError ? `The answer was not accepted. ${message}` : "Answer sent.";

      if (!(await report(summary, details)))
        status = `${status} The chat was not told; tell the assistant: ${summary}`;
    } catch (error) {
      status = `Sending failed: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      sending = false;
    }
  };

  app.addEventListener("toolresult", (result) => {
    const asked = meta.safeParse(result._meta);

    if (asked.success) show(asked.data[inputFormMetaKey]);
    else status = text(result.content);
  });

  app.addEventListener("hostcontextchanged", theme);

  void app.connect().then(() => theme(app.getHostContext()));
</script>

<main class="bg-background text-foreground p-4">
  {#if question}
    <form
      class="flex flex-col gap-5"
      onsubmit={(event) => {
        event.preventDefault();
        void reply("accept");
      }}
    >
      {#each Object.entries(question.inputRequests) as [name, request] (name)}
        <Field.Set>
          <Field.Description class="text-foreground text-sm whitespace-pre-wrap"
            >{request.message}</Field.Description
          >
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
        </Field.Set>
      {/each}
      <div class="flex gap-2">
        <Button type="submit" disabled={sending}>Submit</Button>
        <Button
          type="button"
          variant="outline"
          disabled={sending}
          onclick={() => void reply("decline")}
        >
          Decline
        </Button>
      </div>
    </form>
  {/if}
  {#if status}
    <p
      role="status"
      class={["text-muted-foreground text-sm whitespace-pre-wrap", question && "mt-4"]}
    >
      {status}
    </p>
  {/if}
</main>

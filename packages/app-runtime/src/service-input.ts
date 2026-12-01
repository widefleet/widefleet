import {
  inputRequired,
  inputResponse,
  type InputField,
  type InputRequest,
  type InputResponse,
} from "@platform/contracts";
import { z } from "zod";
import type { AppValue } from "./app-rpc.ts";

const json = z.json();

const asking = z.looseObject({ resultType: z.literal("input_required") });

// Recognize a provider's question. Other results pass through unchanged.
export const requestedInput = (value: AppValue) => {
  if (!asking.safeParse(value).success) return undefined;
  const parsed = inputRequired.safeParse(value);

  if (!parsed.success)
    throw new Error(`Invalid input request: ${z.prettifyError(parsed.error)}`, {
      cause: parsed.error,
    });

  return parsed.data;
};

const formats = {
  email: z.email(),
  uri: z.url(),
  date: z.iso.date(),
  "date-time": z.iso.datetime({ offset: true }),
};

const fieldValue = (field: InputField) => {
  switch (field.type) {
    case "string": {
      let value = z.string();

      if (field.minLength !== undefined) value = value.min(field.minLength);

      if (field.maxLength !== undefined) value = value.max(field.maxLength);

      if (field.format) {
        const format = formats[field.format];
        value = value.refine((entry) => format.safeParse(entry).success);
      }

      return field.enum ? value.refine((entry) => field.enum?.includes(entry)) : value;
    }

    case "number":
    case "integer": {
      let value = field.type === "integer" ? z.number().int() : z.number();

      if (field.minimum !== undefined) value = value.min(field.minimum);

      if (field.maximum !== undefined) value = value.max(field.maximum);

      return value;
    }

    case "boolean":
      return z.boolean();
  }
};

// Accepted content must match the form that was asked; anything else counts as unanswered.
const answer = (
  request: InputRequest,
  value: InputResponse | undefined,
): InputResponse | undefined => {
  const response = inputResponse.safeParse(value);

  if (!response.success) return undefined;

  if (response.data.action !== "accept") return response.data;
  const { properties, required = [] } = request.requestedSchema;

  const form = z.strictObject(
    Object.fromEntries(
      Object.entries(properties).map(([name, field]) => [
        name,
        required.includes(name) ? fieldValue(field) : fieldValue(field).optional(),
      ]),
    ),
  );

  const content = form.safeParse(response.data.content);

  return content.success
    ? {
        action: "accept",
        content: z
          .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
          .parse(content.data),
      }
    : undefined;
};

// What the provider receives as `ctx.props.input` when it is called again after its questions.
export const answeredInput = (
  requests: Record<string, InputRequest>,
  responses: Record<string, InputResponse>,
  state: z.infer<typeof json> | undefined,
) => {
  const inputResponses: Record<string, InputResponse> = {};

  for (const [name, request] of Object.entries(requests)) {
    const response = answer(request, responses[name]);

    if (response) inputResponses[name] = response;
  }

  return { inputResponses, requestState: state ?? null };
};

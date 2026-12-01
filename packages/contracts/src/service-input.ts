import { z } from "zod";

const text = z.string().min(1).max(256);

const description = z.string().max(1024);

// The flat primitive subset of MCP form elicitation, which HTML forms render too.
const inputField = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("string"),
    title: text.optional(),
    description: description.optional(),
    minLength: z.number().int().nonnegative().optional(),
    maxLength: z.number().int().positive().optional(),
    format: z.enum(["email", "uri", "date", "date-time"]).optional(),
    enum: z.array(text).min(1).max(100).optional(),
    enumNames: z.array(text).min(1).max(100).optional(),
    default: z.string().max(1024).optional(),
  }),
  z.strictObject({
    type: z.enum(["number", "integer"]),
    title: text.optional(),
    description: description.optional(),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
    default: z.number().optional(),
  }),
  z.strictObject({
    type: z.literal("boolean"),
    title: text.optional(),
    description: description.optional(),
    default: z.boolean().optional(),
  }),
]);

export type InputField = z.infer<typeof inputField>;

const inputName = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/);

const bytes = <T>(value: T) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

export const inputRequest = z.strictObject({
  message: z.string().min(1).max(4096),
  requestedSchema: z
    .strictObject({
      type: z.literal("object"),
      properties: z.record(inputName, inputField),
      required: z.array(z.string()).optional(),
    })
    .refine((schema) => Object.keys(schema.properties).length <= 32, "At most 32 fields")
    .refine(
      (schema) => (schema.required ?? []).every((name) => Object.hasOwn(schema.properties, name)),
      "Required fields must be declared",
    )
    .default({ type: "object", properties: {} }),
});

export type InputRequest = z.infer<typeof inputRequest>;

const requests = z
  .record(inputName, inputRequest)
  .refine((value) => Object.keys(value).length >= 1, "At least one input request")
  .refine((value) => Object.keys(value).length <= 8, "At most 8 input requests")
  .refine((value) => bytes(value) <= 16 * 1024, "Input requests must not exceed 16 KiB");

// What a service method returns to ask its caller for input. The platform
// seals `requestState` before the caller sees it and returns it with the answers.
export const inputRequired = z.strictObject({
  resultType: z.literal("input_required"),
  inputRequests: requests,
  requestState: z
    .json()
    .refine((value) => bytes(value) <= 8 * 1024, "Request state must not exceed 8 KiB")
    .optional(),
});

// Sealed state carries the requests and the provider's state, encrypted and base64 encoded.
const sealedState = z
  .string()
  .min(1)
  .max(64 * 1024);

// The same result after the platform sealed its state, as callers receive it.
export const sealedInputRequired = z.strictObject({
  resultType: z.literal("input_required"),
  inputRequests: requests,
  requestState: sealedState,
});

const content = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));

// An answer to one input request, in MCP's elicitation result shape. MCP results
// may carry `_meta`, such as a client's note on how the person approved; it is
// not part of the answer and is dropped.
export const inputResponse = z.discriminatedUnion("action", [
  z.object({ action: z.literal("accept"), content: content.default({}) }),
  z.object({ action: z.literal("decline") }),
  z.object({ action: z.literal("cancel") }),
]);

export type InputResponse = z.infer<typeof inputResponse>;

// What a caller supplies with its retry.
export const inputAnswer = z.strictObject({
  inputResponses: z.record(z.string(), z.json()),
  requestState: sealedState,
});

export type InputAnswer = z.infer<typeof inputAnswer>;

/**
 * The path on an app's host where its open pages receive the questions of the services the app
 * calls as the signed-in person, and send the person's answers. The runtime adds the script that
 * shows them, served at this path with `.js` appended, to the app's pages.
 */
export const appQuestionsPath = "/.widefleet/questions";

const questionId = z.uuid();

// What an open page of the app receives: a question to show, or that a question
// no longer needs an answer because it was answered, declined or expired.
export const pageQuestion = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("question"), id: questionId, inputRequests: requests }),
  z.strictObject({ type: z.literal("settled"), id: questionId }),
]);

export type PageQuestion = z.infer<typeof pageQuestion>;

// The person's answers to a question, by request name, sent from the page that showed it.
export const pageAnswer = z.strictObject({
  type: z.literal("answer"),
  id: questionId,
  inputResponses: z.record(z.string(), inputResponse),
});

export type PageAnswer = z.infer<typeof pageAnswer>;

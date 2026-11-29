// Slack publishes its Web API reference as structured data: the index lists
// every method, and each method's reference page is also served as JSON with
// its HTTP method, scopes, arguments and output. Slack keeps no OpenAPI
// description current, so `download` reads every method's page and writes one
// OpenAPI 3.0 description from them, with the objects in ./objects.ts that the
// pages name but do not define.
import { z } from "zod";
import { objects } from "./objects.ts";

/** The index of Slack's Web API methods. */
export const index = "https://docs.slack.dev/reference/methods.json";

const page = (method: string) => `https://docs.slack.dev/reference/methods/${method}.json`;

const json = z.json();

type Json = z.infer<typeof json>;

/** A schema as Slack's method pages write them, with `desc` and named objects as `schema`. */
interface SlackSchema {
  desc?: string | null | undefined;
  description?: string | null | undefined;
  type?: unknown;
  schema?: unknown;
  items?: SlackSchema | null | undefined;
  properties?: Record<string, SlackSchema> | null | undefined;
  required?: unknown;
  additionalProperties?: unknown;
  anyOf?: SlackSchema[] | undefined;
  oneOf?: SlackSchema[] | undefined;
  allOf?: SlackSchema[] | undefined;
  enum?: Json[] | undefined;
  minimum?: Json | undefined;
  maximum?: Json | undefined;
  minLength?: Json | undefined;
  maxLength?: Json | undefined;
  minItems?: Json | undefined;
  maxItems?: Json | undefined;
  default?: Json | undefined;
  format?: Json | undefined;
}

const slackSchema: z.ZodType<SlackSchema> = z.lazy(() =>
  z.looseObject({
    desc: z.string().nullish(),
    description: z.string().nullish(),
    type: z.unknown().optional(),
    schema: z.unknown().optional(),
    items: slackSchema.nullish(),
    properties: z.record(z.string(), slackSchema).nullish(),
    required: z.unknown().optional(),
    additionalProperties: z.unknown().optional(),
    anyOf: z.array(slackSchema).optional(),
    oneOf: z.array(slackSchema).optional(),
    allOf: z.array(slackSchema).optional(),
    enum: z.array(json).optional(),
    minimum: json.optional(),
    maximum: json.optional(),
    minLength: json.optional(),
    maxLength: json.optional(),
    minItems: json.optional(),
    maxItems: json.optional(),
    default: json.optional(),
    format: json.optional(),
  }),
);

// A method's reference page. Some name no scopes as `scope: "none"`.
const slackMethod = z.looseObject({
  desc: z.string().optional(),
  http_method: z.string().optional(),
  json_input_supported: z.boolean().optional(),
  rate_limits: z.unknown().optional(),
  scope: z.union([z.looseObject({ user: z.array(z.string()).optional() }), z.string()]).optional(),
  args: slackSchema.nullish(),
  output: slackSchema.nullish(),
  examples: z.record(z.string(), z.looseObject({ example: z.unknown().optional() })).optional(),
});

type SlackMethod = z.infer<typeof slackMethod>;

/** An OpenAPI 3.0 schema, as the generator reads them. */
interface Schema {
  $ref?: string;
  description?: string;
  type?: string;
  nullable?: boolean;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  enum?: Json[];
  minimum?: Json;
  maximum?: Json;
  minLength?: Json;
  maxLength?: Json;
  minItems?: Json;
  maxItems?: Json;
  default?: Json;
  format?: Json;
}

// Slack's object names as type names, such as `UserId` for `user_id`. A canvas
// `selection` would shadow the generated code's own `Selection`, and `date`
// the global `Date`; Slack names its Calls object `info`.
const renamed = new Map([
  ["selection", "canvas_selection"],
  ["date", "calendar_date"],
  ["info", "call"],
]);

const typeName = (name: string) =>
  (renamed.get(name) ?? name).replace(/(?:^|[_-])(\w)/g, (_, first: string) => first.toUpperCase());

const reference = (name: string) => `#/components/schemas/${typeName(name)}`;

// The objects, with their references to each other under the type names.
const renameReferences = (value: Json): Json => {
  if (Array.isArray(value)) return value.map(renameReferences);

  if (!(value instanceof Object)) return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      const target = z.string().safeParse(item);

      return [
        key,
        key === "$ref" && target.success
          ? reference(target.data.replace("#/components/schemas/", ""))
          : renameReferences(item),
      ];
    }),
  );
};

const text = async (url: string) => {
  const response = await fetch(url);

  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);

  return response.text();
};

const isNull = (value: SlackSchema) => value.type === "null";

const isEmptyString = (value: SlackSchema) => value.type === "string" && value.maxLength === 0;

const known = new Map<string, unknown>(Object.entries(objects));

const namedObject = z.object({
  type: z.literal("object"),
  properties: z.record(z.string(), z.unknown()),
  required: z.array(z.string()).optional(),
});

// Some outputs give an object only some of its fields, such as a file with
// just its `id` in `files.info`. A field named after one of ./objects.ts, whose
// fields that object has, is that object with the fields the output gives.
const sketched = (value: SlackSchema, key: string | undefined) => {
  if (!key || value.schema !== undefined || value.type !== "object" || !value.properties)
    return false;
  const named = namedObject.safeParse(known.get(key));

  if (!named.success) return false;
  const given = Object.keys(value.properties);
  const required = named.data.required ?? [];

  return (
    given.every((name) => Object.hasOwn(named.data.properties, name)) &&
    required.every((name) => given.includes(name))
  );
};

/**
 * An OpenAPI schema for one of Slack's: types, lists, objects and unions as
 * Slack writes them, and named objects as references to ./objects.ts. A schema
 * without a type, or naming an object Slack does not describe, takes any JSON.
 * `key` is the field's name, or the singular of a list's name for its items.
 */
export const schemaOf = (value: SlackSchema | null | undefined, key?: string): Schema => {
  const result: Schema = {};

  if (!value) return result;
  const description = value.desc ?? value.description;

  if (description) result.description = description;

  if (key && sketched(value, key)) {
    const given = schemaOf({ ...value, desc: null, description: null });
    const object: Schema = { allOf: [{ $ref: reference(key) }, given] };

    if (description) object.description = description;

    return object;
  }

  for (const key of [
    "enum",
    "minimum",
    "maximum",
    "minLength",
    "maxLength",
    "minItems",
    "maxItems",
    "default",
    "format",
  ] as const) {
    const kept = value[key];

    if (kept !== undefined) Object.assign(result, { [key]: kept });
  }

  const named = z.string().min(1).safeParse(value.schema);

  if (named.success && Object.hasOwn(objects, named.data)) {
    if (!description) return { $ref: reference(named.data) };

    return { allOf: [{ $ref: reference(named.data) }], description };
  }

  for (const variant of ["anyOf", "oneOf", "allOf"] as const) {
    const variants = value[variant];

    if (!variants) continue;

    // An empty string, which some IDs take to clear a value, is one of the
    // named IDs' strings already.
    const others = variants.filter(
      (variant) => !isNull(variant) && !(variants.length > 1 && isEmptyString(variant)),
    );

    if (others.length < variants.length) result.nullable = true;

    if (others.length === 1 && variant !== "allOf")
      return { ...schemaOf(others[0], key), ...result };
    result[variant] = others.map((other) => schemaOf(other, key));

    return result;
  }

  const type = z
    .enum(["string", "boolean", "integer", "number", "array", "object"])
    .safeParse(value.type);

  if (!type.success) return result;
  result.type = type.data;

  if (type.data === "array") result.items = schemaOf(value.items, key?.replace(/s$/, ""));

  if (type.data === "object") {
    if (value.properties)
      result.properties = Object.fromEntries(
        Object.entries(value.properties).map(([name, property]) => [
          name,
          schemaOf(property, name),
        ]),
      );

    const required = z.array(z.string()).safeParse(value.required);

    if (required.success && required.data.length) result.required = required.data;
    const additional = z.boolean().safeParse(value.additionalProperties);

    if (additional.success) result.additionalProperties = additional.data;
  }

  return result;
};

// Every answer carries `ok`, and may carry a warning and paging metadata.
const metadata = {
  type: "object",
  description: "The cursor of the next page and any warnings.",
  properties: {
    next_cursor: {
      type: "string",
      description: "The cursor of the next page; empty or missing on the last page.",
    },
    warnings: { type: "array", items: { type: "string" } },
    messages: { type: "array", items: { type: "string" } },
  },
  additionalProperties: true,
} satisfies Schema;

const envelope = {
  ok: { type: "boolean", description: "Whether the call succeeded; always `true` in results." },
  warning: {
    type: "string",
    description: "Warnings about the call, such as a deprecated argument, separated by commas.",
  },
} satisfies Record<string, Schema>;

// The fields of a success answer, from Slack's output. A field Slack lists as
// required counts as required only when every success example has it, since
// some outputs require fields their own examples leave out.
const outputOf = (method: SlackMethod): Schema => {
  const described = schemaOf({ ...method.output, type: "object" });
  const properties = described.properties ?? {};

  const examples = Object.entries(method.examples ?? {}).flatMap(([name, value]) => {
    const example = z.record(z.string(), z.unknown()).safeParse(value.example);

    return name.startsWith("success") && example.success ? [example.data] : [];
  });

  const required = (described.required ?? []).filter(
    (name) =>
      Object.hasOwn(properties, name) && examples.every((example) => Object.hasOwn(example, name)),
  );

  // Slack's own paging metadata keeps the envelope's warnings and messages.
  const own = schemaOf(method.output?.properties?.["response_metadata"]);

  const responseMetadata: Schema = {
    ...metadata,
    ...own,
    properties: { ...metadata.properties, ...own.properties },
    additionalProperties: true,
  };

  return {
    type: "object",
    properties: { ...envelope, ...properties, response_metadata: responseMetadata },
    required: ["ok", ...required],
    additionalProperties: true,
  };
};

// Slack describes some arguments as JSON text, which a form sends. A JSON body
// takes them as JSON too, such as `blocks` as Block Kit blocks.
const encoded = /JSON-based|JSON-encoded|URL-encoded JSON|^JSON object/;

const decodedOf = (key: string, description: string): Schema => {
  if (key === "blocks") return { $ref: reference("blocks") };

  // "JSON object with an `entities` array" is an object.
  if (!/^JSON object|hash|payload/i.test(description) && /array/i.test(description))
    return { type: "array", items: { type: "object", additionalProperties: true } };

  return { type: "object", additionalProperties: true };
};

const jsonArgument = (key: string, value: SlackSchema): Schema => {
  const description = value.desc ?? value.description ?? "";

  if (!encoded.test(description)) return schemaOf(value, key);
  const text = schemaOf({ ...value, desc: null, description: null }, key);

  return { description, anyOf: [text, decodedOf(key, description)] };
};

// Whether an argument is a file, which only a multipart form sends.
const isFile = (value: SlackSchema) => value.schema === "post_file";

const operationOf = (name: string, method: SlackMethod) => {
  const required = new Set(z.array(z.string()).catch([]).parse(method.args?.required));

  // The token goes in the Authorization header, never with the arguments.
  const inputs = Object.entries(method.args?.properties ?? {}).filter(([key]) => key !== "token");
  const scopes = z.object({ user: z.array(z.string()) }).safeParse(method.scope);
  const tier = z.string().safeParse(method.rate_limits);
  const lines = [method.desc ?? ""];

  if (scopes.success && scopes.data.user.length)
    lines.push(
      `Needs the user scope ${scopes.data.user.map((scope) => `\`${scope}\``).join(" or ")}.`,
    );

  if (tier.success)
    lines.push(`Rate limit: ${tier.data === "t5" ? "special" : `Tier ${tier.data.slice(1)}`}.`);
  const description = lines.filter(Boolean).join("\n\n");

  const responses = {
    "200": {
      description: "Success",
      content: { "application/json": { schema: outputOf(method) } },
    },
  };

  if (method.http_method === "GET")
    return {
      get: {
        operationId: name,
        description,
        parameters: inputs.map(([key, value]) => ({
          name: key,
          in: "query",
          required: required.has(key),
          // Slack takes lists in the query as one value, separated by commas.
          style: "form",
          explode: false,
          schema: schemaOf(value, key),
        })),
        responses,
      },
    };

  const json = method.json_input_supported === true;

  const schema: Schema = {
    type: "object",
    properties: Object.fromEntries(
      inputs.map(([key, value]) => [key, json ? jsonArgument(key, value) : schemaOf(value, key)]),
    ),
  };

  const requiredInputs = inputs.flatMap(([key]) => (required.has(key) ? [key] : []));

  if (requiredInputs.length) schema.required = requiredInputs;

  // JSON where Slack accepts it; files go in a multipart form, other arguments
  // in a form, whose lists Slack takes as one value separated by commas.
  if (json)
    return {
      post: {
        operationId: name,
        description,
        requestBody: {
          required: requiredInputs.length > 0,
          content: { "application/json": { schema } },
        },
        responses,
      },
    };

  const media = inputs.some(([, value]) => isFile(value))
    ? "multipart/form-data"
    : "application/x-www-form-urlencoded";

  const encoding = Object.fromEntries(
    inputs.flatMap(([key, value]) =>
      value.type === "array" ? [[key, { style: "form", explode: false }]] : [],
    ),
  );

  return {
    post: {
      operationId: name,
      description,
      requestBody: {
        required: requiredInputs.length > 0,
        content: { [media]: { schema, encoding } },
      },
      responses,
    },
  };
};

/** One OpenAPI description of every method Slack's reference lists, as JSON text. */
export const download = async () => {
  const names = z
    .array(z.looseObject({ name: z.string().min(1) }))
    .min(1)
    .parse(JSON.parse(await text(index)))
    .map((entry) => entry.name);

  const paths: Record<string, ReturnType<typeof operationOf>> = {};

  // A few pages at a time, so the documentation site is not flooded.
  for (let start = 0; start < names.length; start += 8) {
    const batch = names.slice(start, start + 8);
    const pages = await Promise.all(batch.map((name) => text(page(name))));

    for (const [position, name] of batch.entries())
      paths[`/${name}`] = operationOf(name, slackMethod.parse(JSON.parse(pages[position] ?? "")));
  }

  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Slack Web API", version: "1" },
    servers: [{ url: "https://slack.com/api" }],
    paths,
    components: {
      schemas: Object.fromEntries(
        Object.entries(objects).map(([name, schema]) => [
          typeName(name),
          renameReferences(json.parse(schema)),
        ]),
      ),
    },
  });
};

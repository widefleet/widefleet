// Atlassian publishes Jira's REST API as two OpenAPI descriptions: the Jira
// platform API (`/rest/api/3`), and the Jira Software API for boards, sprints,
// epics and the backlog (`/rest/agile/1.0` and `/rest/software/1.0`). Both
// describe a site's own host. Apps that act for a person with OAuth 2.0 reach a
// site through Atlassian's API gateway instead, at
// `https://api.atlassian.com/ex/jira/{cloudId}`, so `download` joins the two
// descriptions into one whose every path starts with the site's cloud ID.
import { z } from "zod";

export const platform = "https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json";

export const software = "https://developer.atlassian.com/cloud/jira/software/swagger.v3.json";

/** Where requests for a person's sites go; each path starts with the site's cloud ID. */
export const gateway = "https://api.atlassian.com/ex/jira";

const record = z.record(z.string(), z.json());

type Json = z.infer<typeof record>[string];

const methods = new Set(["get", "put", "post", "delete", "patch"]);

const operation = z.looseObject({
  operationId: z.string(),
  parameters: z.array(z.json()).optional(),
  responses: record.optional(),
  requestBody: z.json().optional(),
});

const description = z.looseObject({
  paths: z.record(z.string(), record),
  components: z.looseObject({ schemas: record }),
});

const text = async (url: string) => {
  const response = await fetch(url);

  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);

  return response.text();
};

// A description's text with every reference to a renamed schema pointing to
// its new name.
const retargeted = (source: string, names: ReadonlyMap<string, string>) =>
  [...names].reduce(
    (result, [from, to]) =>
      result.replaceAll(`"#/components/schemas/${from}"`, `"#/components/schemas/${to}"`),
    source,
  );

// Jira Software names a few schemas and operations as the platform does, with
// other content; they keep Jira Software's own meaning under another name.
const softwareSchema = (name: string) => `Software${name}`;

const softwareOperations = new Map([
  ["getIssue", "getAgileIssue"],
  ["getConfiguration", "getBoardConfiguration"],
]);

// The platform names one schema `fields` and another `Fields`, which would
// become the same type: the field values of `targetMandatoryFields`.
const platformNames = new Map([["fields", "TargetMandatoryFieldValue"]]);

const cloudId = {
  name: "cloudId",
  in: "path",
  required: true,
  description: "The site's cloud ID, as `listSites` returns it.",
  schema: { type: "string" },
};

// Content the descriptions leave out: attachment downloads answer the file
// itself with `redirect=false`, avatar images answer the image, and avatars
// upload an image's bytes.
const fileContent = { "*/*": { schema: { type: "string", format: "binary" } } };

const downloads = new Set([
  "getAttachmentContent",
  "getAttachmentThumbnail",
  "getAvatarImageByType",
  "getAvatarImageByID",
  "getAvatarImageByOwner",
]);

// Answers Jira sends as bare text although the descriptions name a JSON
// string: a free project key or name, such as `WF` without quotes.
const plainText = { "text/plain": { schema: { type: "string" } } };

const textAnswers = new Set(["getValidProjectKey", "getValidProjectName"]);

const imageUploads = new Set(["createIssueTypeAvatar", "createProjectAvatar", "storeAvatar"]);

// Lists Jira Software describes as objects: the values, joined with commas.
const lists = new Map([
  ["getAllBoards", new Map([["type", ["scrum", "kanban", "simple"]]])],
  ["getAllSprints", new Map([["state", ["future", "active", "closed"]]])],
]);

const parameter = z.looseObject({ name: z.string(), in: z.string(), schema: z.json().optional() });

// Jira Software, and the platform for project properties, describe lists of
// field or property names as lists of objects; Jira reads them as names joined
// with commas.
const objectItems = z.object({
  type: z.literal("array"),
  items: z.union([
    z.object({ type: z.literal("object") }),
    z.object({ $ref: z.literal("#/components/schemas/StringList") }),
  ]),
});

const completed = (entry: z.infer<typeof operation>) => {
  const listed = lists.get(entry.operationId);

  entry.parameters = entry.parameters?.map((value) => {
    const query = parameter.parse(value);

    if (query.in !== "query") return value;
    const values = listed?.get(query.name);
    const names = objectItems.safeParse(query.schema).success;

    return values || names
      ? {
          name: query.name,
          in: query.in,
          description: z.string().optional().parse(query["description"]) ?? "",
          style: "form",
          explode: false,
          schema: {
            type: "array",
            items: values ? { type: "string", enum: values } : { type: "string" },
          },
        }
      : value;
  });

  const responses = entry.responses ?? {};

  if (textAnswers.has(entry.operationId)) {
    const answer = responses["200"];

    if (answer !== undefined) responses["200"] = { ...record.parse(answer), content: plainText };
  } else if (downloads.has(entry.operationId)) {
    for (const code of ["200", "206"]) {
      const answer = responses[code];

      if (answer !== undefined) responses[code] = { ...record.parse(answer), content: fileContent };
    }
  } else {
    // Operations that start a task answer 303 See Other with the task, which
    // the template reads as their result.
    const task = responses["303"];

    const answered = Object.entries(responses).some(
      ([code, answer]) => code.startsWith("2") && record.parse(answer)["content"] !== undefined,
    );

    if (task !== undefined && !answered) responses["2XX"] = task;
  }

  entry.responses = responses;

  if (imageUploads.has(entry.operationId))
    entry.requestBody = {
      required: true,
      content: { "image/*": { schema: { type: "string", format: "binary" } } },
    };

  return entry;
};

/** Jira's platform and Jira Software descriptions as one, addressed through the gateway. */
export const download = async () => {
  const [first, second] = await Promise.all([text(platform), text(software)]);
  const platformSchemas = description.parse(JSON.parse(first)).components.schemas;

  const names = new Map(
    Object.keys(description.parse(JSON.parse(second)).components.schemas)
      .filter((name) => Object.hasOwn(platformSchemas, name))
      .map((name) => [name, softwareSchema(name)]),
  );

  const api = description.parse(JSON.parse(retargeted(first, platformNames)));
  const agile = description.parse(JSON.parse(retargeted(second, names)));
  const paths: Record<string, Record<string, z.infer<typeof operation> | Json>> = {};

  for (const source of [api, agile])
    for (const [path, item] of Object.entries(source.paths)) {
      const entries: Record<string, z.infer<typeof operation> | Json> = {};

      for (const [key, value] of Object.entries(item)) {
        if (!methods.has(key)) {
          entries[key] = value;
          continue;
        }

        const entry = operation.parse(value);

        if (source === agile)
          entry.operationId = softwareOperations.get(entry.operationId) ?? entry.operationId;
        entry.parameters = [cloudId, ...(entry.parameters ?? [])];
        entries[key] = completed(entry);
      }

      if (Object.hasOwn(paths, `/{cloudId}${path}`)) throw new Error(`${path} is described twice`);
      paths[`/{cloudId}${path}`] = entries;
    }

  const schemas = Object.fromEntries([
    ...Object.entries(api.components.schemas).map(
      ([name, schema]) => [platformNames.get(name) ?? name, schema] as const,
    ),
    ...Object.entries(agile.components.schemas).map(
      ([name, schema]) => [names.get(name) ?? name, schema] as const,
    ),
  ]);

  return JSON.stringify({
    ...api,
    servers: [{ url: gateway }],
    paths,
    components: { ...api.components, schemas },
  });
};

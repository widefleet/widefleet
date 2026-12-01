// HubSpot publishes one OpenAPI description per API, such as Contacts, Notes or
// Properties, in versions named by date (`2026-09`) or number (`3`), listed in
// one index. `download` reads the newest version of every API, a beta only for
// an API HubSpot publishes only as a beta, such as Reporting, and joins them
// into one description:
// - An operation that several APIs describe, such as the association
//   operations every CRM object's description repeats, is kept once.
// - Components of the same name that the APIs describe differently are renamed
//   after their API, such as `NotesPublicObjectId`, in the API's own references.
// - Operation IDs are left out. HubSpot derives them from method and path, and
//   they repeat across APIs, so the template lists operations by method and path.
import { z } from "zod";

/** HubSpot's index of its API descriptions. */
export const index = "https://api.hubspot.com/public/api/spec/v1/specs";

const listing = z.object({
  results: z.array(
    z.object({
      group: z.string(),
      name: z.string(),
      versions: z.array(z.object({ version: z.string(), openApi: z.url() })),
    }),
  ),
});

const entries = z.record(z.string(), z.json());

const description = z.looseObject({
  paths: z.record(z.string(), entries).default({}),
  components: z.record(z.string(), entries).default({}),
});

const operation = z.looseObject({ operationId: z.string().optional() });

const text = async (url: string) => {
  const response = await fetch(url);

  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);

  return response.text();
};

// Newer dated versions first, then numbered versions, newest first; betas, such
// as `2027-03-beta`, rank below every other version.
const rank = (version: string) => {
  const dated = /^(\d{4})-(\d{2})(-beta)?$/.exec(version);

  if (dated) return (dated[3] ? -1_000_000 : 1_000_000) + Number(dated[1]) * 100 + Number(dated[2]);

  return /^\d+$/.test(version) ? Number(version) : -Infinity;
};

const httpMethods = new Set(["get", "put", "post", "patch", "delete"]);

// Where several APIs describe one operation, the description of the API that
// owns it: generic CRM object and association operations belong to the
// Associations and Custom Objects APIs, the others to the API listed first.
const owners = ["Associations", "Associations Schema", "Custom Objects", "Posts"];

const pascal = (name: string) =>
  name
    .split(/[^A-Za-z0-9]+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");

type Json = z.infer<ReturnType<typeof z.json>>;

// A value's JSON with sorted object keys, so equal definitions compare equal.
const canonical = (value: Json | z.infer<typeof description> | undefined) =>
  JSON.stringify(value, (_, item: Json) =>
    item instanceof Object && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );

/** The joined description of every API's newest version that is not a beta. */
export const download = async () => {
  const apis = listing
    .parse(JSON.parse(await text(index)))
    // HubSpot lists its own test APIs too.
    .results.filter(({ group, name }) => group !== "Test" && !/\bTest\b/.test(name))
    // HubSpot's index lists the APIs in no fixed order.
    .sort((a, b) => `${a.group}/${a.name}`.localeCompare(`${b.group}/${b.name}`))
    .flatMap(({ name, versions }) => {
      const newest = versions
        .filter(({ version }) => rank(version) > -Infinity)
        .sort((a, b) => rank(b.version) - rank(a.version))[0];

      return newest ? [{ name, url: newest.openApi }] : [];
    });

  if (!apis.length) throw new Error("HubSpot's index lists no API descriptions");

  const downloaded: { name: string; text: string }[] = [];

  // A few descriptions at a time, so HubSpot is not flooded.
  for (let start = 0; start < apis.length; start += 8)
    downloaded.push(
      ...(await Promise.all(
        apis
          .slice(start, start + 8)
          .map(async ({ name, url }) => ({ name, text: await text(url) })),
      )),
    );

  // Each API with the components it renames, by reference.
  const parsed = downloaded.map(({ name, text }) => ({
    name,
    text: JSON.stringify(description.parse(JSON.parse(text))),
    renames: new Set<string>(),
  }));

  // An API's description with its renamed components' references renamed.
  // References are whole JSON strings, so renaming them in the API's text
  // renames exactly its references.
  const renamed = ({ name, text, renames }: (typeof parsed)[number]) => {
    let result = text;

    for (const key of renames) {
      const at = key.lastIndexOf("/") + 1;
      result = result.replaceAll(
        JSON.stringify(key),
        JSON.stringify(`${key.slice(0, at)}${pascal(name)}${key.slice(at)}`),
      );
    }

    return { name, renames, document: description.parse(JSON.parse(result)) };
  };

  // The most common definition of a component name keeps the name; the others
  // are renamed after their API. Renaming a component changes the definitions
  // that refer to it, which can then differ too, so this repeats until every
  // definition that keeps its name is the same in every API.
  let documents = parsed.map(renamed);

  for (;;) {
    const definitions = new Map<string, Map<string, number>>();

    for (const { document, renames } of documents)
      for (const [kind, named] of Object.entries(document.components))
        for (const [name, definition] of Object.entries(named)) {
          const key = `#/components/${kind}/${name}`;

          if (renames.has(key)) continue;
          const counts = definitions.get(key) ?? new Map<string, number>();
          const value = canonical(definition);

          counts.set(value, (counts.get(value) ?? 0) + 1);
          definitions.set(key, counts);
        }

    const kept = new Map(
      [...definitions].map(([key, counts]) => [
        key,
        [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0]?.[0],
      ]),
    );

    let changed = false;

    for (const { document, renames } of documents)
      for (const [kind, named] of Object.entries(document.components))
        for (const [name, definition] of Object.entries(named)) {
          const key = `#/components/${kind}/${name}`;

          if (renames.has(key) || kept.get(key) === canonical(definition)) continue;
          renames.add(key);
          changed = true;
        }

    if (!changed) break;
    documents = parsed.map(renamed);
  }

  const components: Record<string, Record<string, Json>> = {};
  const paths: Record<string, Record<string, Json>> = {};
  const ownerOf = new Map<string, number>();

  for (const { name, document, renames } of documents) {
    for (const [kind, named] of Object.entries(document.components)) {
      // Security schemes describe HubSpot's OAuth and keys, which the template handles itself.
      if (kind === "securitySchemes") continue;
      const target = (components[kind] ??= {});

      for (const [component, definition] of Object.entries(named)) {
        const own = !renames.has(`#/components/${kind}/${component}`);

        target[own ? component : `${pascal(name)}${component}`] = definition;
      }
    }

    const priority = owners.includes(name) ? owners.indexOf(name) : owners.length;

    for (const [path, item] of Object.entries(document.paths)) {
      const shared = Object.fromEntries(
        Object.entries(item).filter(([field]) => !httpMethods.has(field)),
      );

      for (const [method, described] of Object.entries(item)) {
        if (!httpMethods.has(method)) continue;
        const key = `${method.toUpperCase()} ${path}`;
        const current = ownerOf.get(key);

        if (current !== undefined && current <= priority) continue;
        ownerOf.set(key, priority);
        const { operationId: _, ...rest } = operation.parse(described);

        paths[path] = { ...shared, ...paths[path], [method]: z.json().parse(rest) };
      }
    }
  }

  return JSON.stringify({
    openapi: "3.0.1",
    info: { title: "HubSpot", version: "2026-09" },
    servers: [{ url: "https://api.hubapi.com" }],
    paths,
    components,
  });
};

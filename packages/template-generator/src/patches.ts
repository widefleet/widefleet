// Corrections a template's rules make to its provider's description, as JSON
// Patch operations (RFC 6902) applied to the parsed document before the
// generator reads it. They fix what the description gets wrong in ways no
// other rule reaches, such as a schema that requires two alternative fields,
// whether the description is downloaded or read from a saved copy.
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { json, type Json } from "./rules.ts";

const pointer = z.string().regex(/^(?:\/[^/]*)*$/, "A JSON pointer starts with a slash");

/**
 * One JSON Patch operation on the description. Unlike RFC 6902, `add`, `move`
 * and `copy` never overwrite an object's member, so a correction fails once the
 * provider describes what it adds; `replace` changes what exists, best after a
 * `test` of the value it corrects.
 */
export const patch = z.discriminatedUnion("op", [
  z.object({ op: z.literal("test"), path: pointer, value: json }),
  z.object({ op: z.literal("add"), path: pointer, value: json }),
  z.object({ op: z.literal("remove"), path: pointer }),
  z.object({ op: z.literal("replace"), path: pointer, value: json }),
  z.object({ op: z.literal("move"), from: pointer, path: pointer }),
  z.object({ op: z.literal("copy"), from: pointer, path: pointer }),
]);

export type Patch = z.infer<typeof patch>;

// The keys a pointer names; `~01` is the key `~1`.
const keysOf = (path: string) =>
  path
    .split("/")
    .slice(1)
    .map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));

type Container = Json[] | { [key: string]: Json };

const container = (value: Json | undefined): value is Container => value instanceof Object;

// The position of an existing entry of a list, or of a new one at its end with `-`.
const index = (list: Json[], key: string, adding: boolean) => {
  if (adding && key === "-") return list.length;

  if (!/^(?:0|[1-9]\d*)$/.test(key)) throw new Error(`${key} is not a list position`);
  const position = Number(key);

  if (position > list.length || (!adding && position === list.length))
    throw new Error(`the list has no position ${key}`);

  return position;
};

// The container that holds what a pointer names, and its key there.
const parentOf = (document: Json, path: string) => {
  const keys = keysOf(path);
  const last = keys.pop();

  if (last === undefined) throw new Error("the whole description cannot be patched");
  let value: Json | undefined = document;

  for (const key of keys) {
    if (!container(value)) throw new Error(`${path} passes through a value that holds nothing`);
    value = Array.isArray(value) ? value[index(value, key, false)] : value[key];
  }

  if (!container(value)) throw new Error(`${path} is not described`);

  return { parent: value, key: last };
};

const read = (document: Json, path: string) => {
  const { parent, key } = parentOf(document, path);
  const value = Array.isArray(parent) ? parent[index(parent, key, false)] : parent[key];

  if (value === undefined) throw new Error(`${path} is not described`);

  return value;
};

const add = (document: Json, path: string, value: Json) => {
  const { parent, key } = parentOf(document, path);

  if (Array.isArray(parent)) parent.splice(index(parent, key, true), 0, value);
  else if (Object.hasOwn(parent, key))
    throw new Error(`${path} is already described; replace it, or drop this correction`);
  else parent[key] = value;
};

const remove = (document: Json, path: string) => {
  const value = read(document, path);
  const { parent, key } = parentOf(document, path);

  if (Array.isArray(parent)) parent.splice(index(parent, key, false), 1);
  else delete parent[key];

  return value;
};

/** The description with the rules' corrections applied in order; the given one is left as it is. */
export const applyPatches = (description: Json, patches: readonly Patch[]): Json => {
  const document = structuredClone(description);

  for (const [position, operation] of patches.entries())
    try {
      switch (operation.op) {
        case "test":
          if (!isDeepStrictEqual(read(document, operation.path), operation.value))
            throw new Error("the description no longer holds the tested value");
          break;
        case "add":
          add(document, operation.path, structuredClone(operation.value));
          break;
        case "remove":
          remove(document, operation.path);
          break;
        case "replace": {
          const { parent, key } = parentOf(document, operation.path);
          read(document, operation.path);

          if (Array.isArray(parent))
            parent[index(parent, key, false)] = structuredClone(operation.value);
          else parent[key] = structuredClone(operation.value);
          break;
        }

        case "move":
          if (operation.path.startsWith(`${operation.from}/`))
            throw new Error("a value cannot move into itself");
          add(document, operation.path, remove(document, operation.from));
          break;
        case "copy":
          add(document, operation.path, structuredClone(read(document, operation.from)));
          break;
      }
    } catch (error) {
      throw new Error(
        `Correction ${position + 1} (${operation.op} ${operation.path}): ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }

  return document;
};

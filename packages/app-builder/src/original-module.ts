// Finds the project's module that declares a finished bundle's export, for
// frameworks that generate the entry module.

const digits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// A source map's base64 VLQ numbers: five bits per digit, the lowest first,
// with the sign in the lowest bit.
const numbers = (segment: string) => {
  const values: number[] = [];
  let value = 0;
  let shift = 0;

  for (const character of segment) {
    const digit = digits.indexOf(character);

    value += (digit & 31) << shift;
    shift += 5;

    if (digit & 32) continue;
    values.push(value & 1 ? -(value >> 1) : value >> 1);
    value = 0;
    shift = 0;
  }

  return values;
};

interface SourceMap {
  sources: readonly string[];
  names: readonly string[];
  mappings: string;
}

/** What the map has for a position, or for the first one after it on its line. */
const originalPosition = (map: SourceMap, line: number, column: number) => {
  let source = 0;
  let name = 0;
  let found: { source: number; name: number | undefined } | undefined;

  for (const [index, segments] of map.mappings.split(";", line + 1).entries()) {
    let start = 0;

    for (const segment of segments.split(",")) {
      const [columns = 0, sources, , , names] = numbers(segment);

      start += columns;

      if (sources === undefined) continue;
      source += sources;
      name += names ?? 0;

      if (index === line && (!found || start <= column))
        found = { source, name: names === undefined ? undefined : name };
    }
  }

  return found;
};

const escaped = (name: string) => name.replaceAll("$", "\\$");

/**
 * The module that declares a top-level variable, class or function of the
 * bundle, and its name there: bundlers rename declarations that would collide.
 */
export const originalDeclaration = (worker: string, map: SourceMap, local: string) => {
  const declared = new RegExp(
    `^((?:var|let|const|class|(?:async )?function\\*?) )${escaped(local)}(?![\\w$])`,
    "m",
  ).exec(worker);

  if (!declared) return undefined;
  const line = worker.slice(0, declared.index).split("\n").length - 1;
  const position = originalPosition(map, line, declared[1]?.length ?? 0);
  const path = position && map.sources[position.source];

  if (path === undefined) return undefined;

  return {
    path,
    name: (position?.name === undefined ? undefined : map.names[position.name]) ?? local,
  };
};

/** The name under which a module exports one of its declarations. */
export const exportName = (source: string, declaration: string) => {
  const name = escaped(declaration);

  if (
    new RegExp(
      `^export (?:(?:abstract|async) )*(?:var|let|const|class|function\\*?) ${name}(?![\\w$])`,
      "m",
    ).test(source)
  )
    return declaration;

  for (const [, clause = ""] of source.matchAll(/^export\s*\{([^}]*)\}(?!\s*from\b)/gm)) {
    const listed = new RegExp(`(?:^|[\\s,])${name}(?:\\s+as\\s+([\\w$]+))?\\s*(?:,|$)`).exec(
      clause,
    );

    if (listed) return listed[1] ?? declaration;
  }

  return "default";
};

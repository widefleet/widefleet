// Finds the project's module that declares a finished bundle's export, for
// frameworks that generate the entry module. Checking that module takes far
// less memory than checking the bundle, which has to fit into a Worker.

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

/** The source the map names for a position, or the first one after it on its line. */
const sourceAt = (
  map: { sources: readonly string[]; mappings: string },
  line: number,
  column: number,
) => {
  let source = 0;
  let found: number | undefined;

  for (const [index, segments] of map.mappings.split(";", line + 1).entries()) {
    let start = 0;

    for (const segment of segments.split(",")) {
      const [columns = 0, sources] = numbers(segment);

      start += columns;

      if (sources === undefined) continue;
      source += sources;

      if (index === line && (found === undefined || start <= column)) found = source;
    }
  }

  return found === undefined ? undefined : map.sources[found];
};

/** The source that declares the bundle's top-level variable, class or function. */
export const originalModule = (
  worker: string,
  map: { sources: readonly string[]; mappings: string },
  name: string,
) => {
  const declaration = new RegExp(
    `^(?:(?:var|let|const|class|(?:async )?function\\*?) )${name.replaceAll("$", "\\$")}(?![\\w$])`,
    "m",
  ).exec(worker);

  if (!declaration) return undefined;
  const before = worker.slice(0, declaration.index);

  return sourceAt(map, before.split("\n").length - 1, declaration[0].length);
};

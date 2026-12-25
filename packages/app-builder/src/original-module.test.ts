import { build } from "esbuild";
import { expect, it } from "vitest";
import { z } from "zod";
import { exportName, originalDeclaration } from "./original-module.ts";

const sources = new Map([
  [
    "entry",
    'export { default, Notes, TeamNotes } from "./server.ts";\nexport { load } from "./load.ts";\n',
  ],
  [
    "./server.ts",
    'import { label$ } from "./label.ts";\nexport { Notes } from "./service.ts";\nexport { Notes as TeamNotes } from "./team.ts";\nexport default { fetch: () => label$ };\n',
  ],
  [
    "./service.ts",
    "/** Notes. */\n\nexport class Notes {\n  list(): string[] {\n    return [];\n  }\n}\n",
  ],
  ["./team.ts", "export class Notes {}\n"],
  ["./label.ts", 'export const label$ = "label";\n'],
  ["./load.ts", "const loaded = 1;\n\nexport async function load() {\n  return loaded;\n}\n"],
]);

it("finds the modules and names of a bundle's declarations", async () => {
  const { outputFiles } = await build({
    entryPoints: ["entry"],
    bundle: true,
    format: "esm",
    sourcemap: "external",
    outdir: "/out",
    write: false,
    plugins: [
      {
        name: "sources",
        setup: (bundler) => {
          bundler.onResolve({ filter: /.*/ }, ({ path }) => ({ path, namespace: "app" }));
          bundler.onLoad({ filter: /.*/ }, ({ path }) => ({
            contents: sources.get(path) ?? "",
            loader: "ts",
          }));
        },
      },
    ],
  });

  const text = (extension: string) =>
    outputFiles.find(({ path }) => path.endsWith(extension))?.text ?? "";

  const map = z
    .object({ sources: z.array(z.string()), names: z.array(z.string()), mappings: z.string() })
    .parse(JSON.parse(text(".map")));

  const original = (name: string) => originalDeclaration(text(".js"), map, name);

  expect(original("Notes")).toEqual({ path: "app:./service.ts", name: "Notes" });
  // Both modules declare Notes, so the bundle has one of them under another name.
  expect(original("Notes2")).toEqual({ path: "app:./team.ts", name: "Notes" });
  expect(original("server_default")?.path).toBe("app:./server.ts");
  expect(original("label$")).toEqual({ path: "app:./label.ts", name: "label$" });
  expect(original("load")).toEqual({ path: "app:./load.ts", name: "load" });
  expect(original("missing")).toBeUndefined();
});

it.each([
  ["export class Notes {}", "Notes"],
  ["\nexport abstract class Notes {}", "Notes"],
  ["class Notes {}\nexport { Notes };", "Notes"],
  ["class Notes {}\nexport { other, Notes as TeamNotes, };", "TeamNotes"],
  ["class Notes {}\nexport {\n  Notes as default,\n};", "default"],
  ["class Notes {}\nexport { NotesV1 as Notes, Notes as TeamNotes };", "TeamNotes"],
  ["/** Notes. */ export class Notes {}", "Notes"],
  ["export default class Notes {}", "default"],
  ["class Notes {}\nexport default Notes;", "default"],
  ['export class Notes2 {}\nexport { Notes } from "./other.ts";\nexport default {};', "default"],
])("reads the name a module exports a declaration under: %s", (source, name) => {
  expect(exportName(source, "Notes")).toBe(name);
});

import { build } from "esbuild";
import { expect, it } from "vitest";
import { z } from "zod";
import { exportedDeclaration, originalModule } from "./original-module.ts";

const sources = new Map([
  ["entry", 'export { default, Notes } from "./server.ts";\nexport { load } from "./load.ts";\n'],
  [
    "./server.ts",
    'import { label$ } from "./label.ts";\nexport { Notes } from "./service.ts";\nexport default { fetch: () => label$ };\n',
  ],
  [
    "./service.ts",
    "/** Notes. */\n\nexport class Notes {\n  list(): string[] {\n    return [];\n  }\n}\n",
  ],
  ["./label.ts", 'export const label$ = "label";\n'],
  ["./load.ts", "const loaded = 1;\n\nexport async function load() {\n  return loaded;\n}\n"],
]);

it("finds the modules that declare a bundle's exports", async () => {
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
    .object({ sources: z.array(z.string()), mappings: z.string() })
    .parse(JSON.parse(text(".map")));

  const module = (name: string) => originalModule(text(".js"), map, name);

  expect(module("Notes")).toBe("app:./service.ts");
  expect(module("server_default")).toBe("app:./server.ts");
  expect(module("label$")).toBe("app:./label.ts");
  expect(module("load")).toBe("app:./load.ts");
  expect(module("missing")).toBeUndefined();
});

it("recognizes where a module exports a declaration", () => {
  for (const code of ["export class A {}", "export abstract class A {}", "\nexport const A = 1;"])
    expect(exportedDeclaration("A").test(code)).toBe(true);

  for (const code of ["class A {}\nexport { A };", "export class AB {}", "export default A;"])
    expect(exportedDeclaration("A").test(code)).toBe(false);
});

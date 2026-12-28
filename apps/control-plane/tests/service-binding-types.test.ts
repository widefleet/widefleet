import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { serviceBindingTypes, shortenTypeNames } from "@platform/contracts";
import { extractServiceDocumentation } from "./service-documentation-fixture.ts";

const native = it.runIf(process.env["RUN_CLI_TESTS"] === "1");

const directories: string[] = [];

afterEach(async () => {
  for (const directory of directories.splice(0).reverse())
    await rm(directory, { recursive: true, force: true });
});

const write = async (root: string, files: Record<string, string>) => {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
};

const strictest = fileURLToPath(
  new URL("../../../node_modules/@tsconfig/strictest/tsconfig.json", import.meta.url),
);

const tsc = fileURLToPath(new URL("../../../node_modules/typescript/bin/tsc", import.meta.url));

// Diagnostics of a caller that uses the generated file, compiled with the strictest options and
// without skipping declaration files, so errors in the generated declarations surface too.
const compile = async (root: string, files: string[]) => {
  await writeFile(
    join(root, "tsconfig.json"),
    JSON.stringify({
      extends: strictest,
      compilerOptions: {
        skipLibCheck: false,
        noEmit: true,
        target: "es2023",
        module: "esnext",
        moduleResolution: "bundler",
        allowImportingTsExtensions: true,
        verbatimModuleSyntax: true,
        lib: ["es2023"],
        types: [],
      },
      files,
    }),
  );

  const result = spawnSync(process.execPath, [tsc, "--project", root, "--pretty", "false"], {
    encoding: "utf8",
  });

  if (result.error) throw result.error;
  const output = `${result.stdout}${result.stderr}`.split("\n").filter((line) => line !== "");

  // A failed run without output still fails the comparison with an empty list.
  return result.status === 0 ? output : [...output, `tsc exited with ${String(result.status)}`];
};

const provider = {
  "workers.d.ts": `declare module "cloudflare:workers" {
  export class WorkerEntrypoint<E = unknown, P = unknown> { protected env: E; protected ctx: { props: P }; }
}`,
  "node_modules/vendor/package.json": JSON.stringify({ name: "vendor", types: "index.d.ts" }),
  "node_modules/vendor/index.d.ts": "export declare class Token { value: string; }",
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      strict: true,
      target: "es2022",
      module: "esnext",
      moduleResolution: "bundler",
    },
    include: ["**/*.ts"],
  }),
  "src/model.ts": `/** An item in a list. */
export interface Item {
  /** Stable identifier. */
  id: string;
}

/** A page of items with a link to the next. */
export interface Page<T extends Item = Item> {
  items: T[];
  /** The following page, or null on the last page. */
  next: Page<T> | null;
}

/** A node of a category tree. */
export type Tree = { name: string; children: Tree[] };

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
`,
  "src/a/record.ts": "export interface Entry { a: string }",
  "src/b/record.ts": "export interface Entry { b: number }",
  "src/app.ts": `import { WorkerEntrypoint } from "cloudflare:workers";
import type { Token } from "vendor";
import type { Entry as First } from "./a/record.ts";
import type { Entry as Second } from "./b/record.ts";
import type { Item, Json, Page, Tree } from "./model.ts";

type Input = { inputResponses: { confirm?: { action: string } }; requestState: { text: string } };

/** Lists and changes items. */
export class Items extends WorkerEntrypoint<unknown, { input?: Input }> {
  /**
   * List items of a kind.
   * @param kind - Which items to list.
   * @returns The first page.
   */
  async list<T extends Item = Item>(kind: string): Promise<Page<T>> {
    throw new Error(kind);
  }

  tree(): Tree {
    return { name: "root", children: [] };
  }

  value(): Json {
    return null;
  }

  entries(): [First, Second] {
    return [{ a: "a" }, { b: 1 }];
  }

  token(): Token {
    throw new Error();
  }

  /** Send an item after the user confirms. */
  async send(id: string) {
    const input = this.ctx.props.input;

    if (!input)
      return {
        resultType: "input_required" as const,
        inputRequests: { confirm: { message: \`Send \${id}?\` } },
        requestState: { text: id },
      };

    return { sent: input.inputResponses.confirm?.action === "accept" };
  }

  fetch() {
    return new Response();
  }
}
`,
};

const caller = `import type { ITEMS, Item, Json, Page, src_a_record_Entry, src_b_record_Entry, Tree } from "./items.d.ts";

declare const items: ITEMS;

type Named = Item & { name: string };

export const run = async () => {
  const page = await items.list<Named>("tools");
  const name: string | undefined = page.items[0]?.name;
  const next: Page<Named> | null = page.next;
  const defaulted: Page = await items.list("tools");
  // @ts-expect-error The type argument must be an item.
  await items.list<{ name: string }>("tools");
  // @ts-expect-error The kind is required.
  await items.list();

  const tree: Tree = await items.tree();
  const child: string | undefined = tree.children[0]?.children[0]?.name;
  const json: Json = await items.value();
  const [first, second]: [src_a_record_Entry, src_b_record_Entry] = await items.entries();
  const a: string = first.a;
  const b: number = second.b;

  const token = await items.token();
  // @ts-expect-error Types the documentation does not declare are unknown.
  void token.value;

  // Widefleet asks the person and calls again, so the caller receives the answered result.
  const sent = await items.send("item-1");
  // @ts-expect-error A question never reaches the caller.
  void sent.resultType;

  // In a Workflow, a question nobody could answer arrives as its own status.
  if ("status" in sent) {
    const status: "approval_required" = sent.status;
    void status;

    return;
  }

  const done: boolean = sent.sent;
  // @ts-expect-error Bindings have no way to answer for the person.
  void items.withInput;

  const response = await items.fetch("https://items.example.test/");
  void [name, next, defaulted, child, json, a, b, done, response];
};
`;

native(
  "generates binding types that callers compile against with the provider's types",
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "service binding types ")));
    directories.push(root);
    await write(root, provider);
    const bundle = join(root, "final/worker.js");
    await build({
      entryPoints: [join(root, "src/app.ts")],
      outfile: bundle,
      bundle: true,
      platform: "browser",
      format: "esm",
      target: "es2022",
      sourcemap: true,
      external: ["cloudflare:workers"],
    });

    const { documentation, warnings } = await extractServiceDocumentation(root, bundle, ["Items"]);
    expect(warnings).toEqual([]);
    const stored = shortenTypeNames(documentation);
    const options = { app: "items", entrypoint: "Items", binding: "ITEMS" };
    const { declarations } = serviceBindingTypes(stored, options);

    expect(declarations).toContain(
      "// Generated by `widefleet services types items --entrypoint Items --as ITEMS`",
    );
    const token = 'import("./node_modules/vendor/index").Token';
    expect(declarations).toContain(`// - ${token}`);
    expect(declarations).toContain(`token(): Promise<ITEMS.Result<unknown /* ${token} */>>;`);
    // Field descriptions are member comments, so editors show them.
    expect(declarations).toMatch(
      /\/\*\*\n \* An item in a list\.\n \*\/\nexport interface Item \{/,
    );
    expect(declarations).toMatch(
      / {4}\/\*\*\n {5}\* Stable identifier\.\n {5}\*\/\n {4}id: string;/,
    );
    expect(declarations).toContain("export interface Page<T extends Item = Item> {");
    expect(declarations).toContain("   * @param kind - Which items to list.");

    // Document order does not change the result.
    expect(
      serviceBindingTypes({ ...stored, types: [...stored.types].reverse() }, options).declarations,
    ).toBe(declarations);

    await write(root, { "caller/items.d.ts": declarations ?? "", "caller/caller.ts": caller });
    await writeFile(
      join(root, "caller/globals.d.ts"),
      "declare function fetch(input: string): Promise<{ ok: boolean }>;",
    );
    expect(await compile(join(root, "caller"), ["caller.ts", "globals.d.ts"])).toEqual([]);
  },
);

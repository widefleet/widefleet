import { generatedAppIcons } from "@platform/contracts";
import {
  buildFailure,
  bundlePath,
  bundleRequest,
  bundleResult,
  decodeBase64,
  documentRequest,
  documentResult,
  encodeBase64,
  iconsRequest,
  iconsResult,
} from "@platform/contracts/builds";
import { Miniflare, Request, Response } from "miniflare";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

// Built by `pnpm --filter @platform/app-builder build` after the service
// documentation module (see build.ts).
const dist = (file: string) => fileURLToPath(new URL(`../dist/${file}`, import.meta.url).href);

const registry = "https://registry.example.test";

const encoder = new TextEncoder();

// A gzipped tar archive with the files under package/, as npm packs packages.
const tarball = (files: Readonly<Record<string, string>>) => {
  const blocks: Uint8Array[] = [];

  for (const [name, content] of Object.entries(files)) {
    const body = encoder.encode(content);
    const header = new Uint8Array(512);
    const write = (offset: number, text: string) => header.set(encoder.encode(text), offset);

    write(0, `package/${name}`);
    write(100, "0000644\0");
    write(108, "0000000\0");
    write(116, "0000000\0");
    write(124, `${body.length.toString(8).padStart(11, "0")}\0`);
    write(136, "00000000000\0");
    write(148, "        ");
    write(156, "0");
    write(257, "ustar\0");
    write(263, "00");
    write(
      148,
      `${header
        .reduce((sum, byte) => sum + byte, 0)
        .toString(8)
        .padStart(6, "0")}\0 `,
    );
    blocks.push(header, body, new Uint8Array((512 - (body.length % 512)) % 512));
  }

  const archive = new Uint8Array(blocks.reduce((total, block) => total + block.length, 0) + 1024);

  let offset = 0;

  for (const block of blocks) {
    archive.set(block, offset);
    offset += block.length;
  }

  return new Uint8Array(gzipSync(archive));
};

const packages = {
  greeting: {
    "package.json": JSON.stringify({ name: "greeting", version: "1.0.0", main: "index.js" }),
    // Published with a source map, which the build does not install.
    "index.js":
      "export const greet = (name) => `Hello ${name}`;\n//# sourceMappingURL=index.js.map\n",
    "index.js.map": JSON.stringify({ version: 3, sources: ["index.ts"], names: [], mappings: "" }),
    "index.d.ts": "export declare const greet: (name: string) => string;\n",
    "README.md": "# greeting\n",
  },
  // Selects its build by export condition, as several Workers libraries do.
  "runtime-variant": {
    "package.json": JSON.stringify({
      name: "runtime-variant",
      version: "1.2.0",
      exports: {
        ".": {
          types: "./index.d.ts",
          workerd: "./workerd.js",
          node: "./node.js",
          default: "./default.js",
        },
      },
    }),
    "workerd.js": 'export const runtime = "workerd build";\n',
    "node.js": 'export const runtime = "node build";\n',
    "default.js": 'export const runtime = "default build";\n',
    "index.d.ts": "export declare const runtime: string;\n",
  },
  // A no-op module, as browser replacements often are.
  "empty-module": {
    "package.json": JSON.stringify({ name: "empty-module", version: "1.0.0", main: "empty.js" }),
    "empty.js": "",
  },
  // Code named like documentation stays installed.
  licensed: {
    "package.json": JSON.stringify({ name: "licensed", version: "1.0.0", main: "license.js" }),
    "license.js": 'export const license = "MIT";\n',
    LICENSE: "MIT License\n",
  },
  // Separate entries for import and require, as dual packages publish them.
  dual: {
    "package.json": JSON.stringify({
      name: "dual",
      version: "1.0.0",
      exports: { ".": { import: "./esm.mjs", require: "./cjs.js" } },
    }),
    "esm.mjs": 'export default () => "esm build";\n',
    "cjs.js": 'module.exports = () => "cjs build";\n',
  },
  // CommonJS that requires the dual package.
  "cjs-consumer": {
    "package.json": JSON.stringify({
      name: "cjs-consumer",
      version: "1.0.0",
      main: "index.js",
      dependencies: { dual: "1.0.0" },
    }),
    "index.js": 'module.exports = { viaRequire: require("dual")() };\n',
  },
  // Types published as TypeScript sources rather than declaration files.
  "source-types": {
    "package.json": JSON.stringify({
      name: "source-types",
      version: "1.0.0",
      exports: { ".": { types: "./src/index.ts", default: "./dist/index.js" } },
    }),
    "src/index.ts": "/** A note to file. */\nexport interface Note {\n  title: string;\n}\n",
    "dist/index.js": "export {};\n",
  },
  // Types only, used by a public method and erased from the bundle.
  "shape-types": {
    "package.json": JSON.stringify({ name: "shape-types", version: "2.0.0", types: "index.d.ts" }),
    "index.d.ts": "/** A shape to measure. */\nexport interface Shape {\n  size: number;\n}\n",
    // Published, but not named as the types until a patch changes the manifest.
    "src/published.ts":
      "/** A shape from its published source. */\nexport interface Shape {\n  size: number;\n}\n",
  },
  // Imports a peer dependency and an optional one, which the lockfile resolves.
  "plugin-host": {
    "package.json": JSON.stringify({
      name: "plugin-host",
      version: "1.0.0",
      main: "index.js",
      peerDependencies: { "plugin-peer": "^1.0.0" },
      optionalDependencies: { "optional-helper": "1.0.0", "native-addon": "1.0.0" },
    }),
    "index.js":
      'import { peer } from "plugin-peer";\nimport { helper } from "optional-helper";\nexport const plugin = () => `${peer} with ${helper}`;\n',
  },
  "plugin-peer": {
    "package.json": JSON.stringify({ name: "plugin-peer", version: "1.0.0", main: "index.js" }),
    "index.js": 'export const peer = "locked peer";\n',
  },
  "optional-helper": {
    "package.json": JSON.stringify({ name: "optional-helper", version: "1.0.0", main: "index.js" }),
    "index.js": 'export const helper = "optional helper";\n',
  },
  // A native binary for one platform, which the registry fixture does not serve.
  "native-addon": {
    "package.json": JSON.stringify({ name: "native-addon", version: "1.0.0", os: ["linux"] }),
  },
};

// Published after the lockfile was written. Ranges match them, so only the
// lockfile keeps builds on the locked releases.
const newerRuntimeVariant = {
  ...packages["runtime-variant"],
  "package.json": packages["runtime-variant"]["package.json"].replace('"1.2.0"', '"1.3.0"'),
  "workerd.js": 'export const runtime = "unlocked workerd build";\n',
};

const manifestOf = (files: Readonly<Record<string, string>>) =>
  z
    .looseObject({
      version: z.string(),
      dependencies: z.record(z.string(), z.string()).optional(),
      peerDependencies: z.record(z.string(), z.string()).optional(),
      optionalDependencies: z.record(z.string(), z.string()).optional(),
      os: z.array(z.string()).optional(),
    })
    .parse(JSON.parse(files["package.json"] ?? "{}"));

const releases = new Map<string, Readonly<Record<string, string>>[]>(
  Object.entries(packages).flatMap(([name, files]) =>
    name === "native-addon"
      ? []
      : [[name, name === "runtime-variant" ? [files, newerRuntimeVariant] : [files]] as const],
  ),
);

const packageFiles = new Map<string, Readonly<Record<string, string>>>(Object.entries(packages));

const archives = new Map(
  [...releases].flatMap(([name, versions]) =>
    versions.map((files) => [`${name}@${manifestOf(files).version}`, tarball(files)] as const),
  ),
);

/**
 * The pnpm-lock.yaml pnpm writes for a project with these dependencies,
 * locked to the fixture packages' first releases.
 */
const lockfileFor = (
  dependencies: Record<string, string>,
  devDependencies: Record<string, string>,
) => {
  const locked = (name: string) => {
    const files = packageFiles.get(name);

    if (!files) throw new Error(`No fixture package ${name}`);
    const version = manifestOf(files).version;
    const archive = archives.get(`${name}@${version}`) ?? tarball(files);

    return {
      files,
      version,
      integrity: `sha512-${createHash("sha512").update(archive).digest("base64")}`,
    };
  };

  const block = (label: string, entries: string[]) =>
    entries.length === 0
      ? ""
      : `    ${label}:\n${entries.map((entry) => `      ${entry}\n`).join("")}`;

  const importer = (entries: Record<string, string>) =>
    Object.entries(entries)
      .map(
        ([name, specifier]) =>
          `      ${name}:\n        specifier: ${JSON.stringify(specifier)}\n        version: ${locked(name).version}\n`,
      )
      .join("");

  const names = Object.keys(packages);

  return [
    "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n",
    `    dependencies:\n${importer(dependencies)}`,
    `    devDependencies:\n${importer(devDependencies)}`,
    "\npackages:\n\n",
    ...names.map((name) => {
      const { files, version, integrity } = locked(name);
      const manifest = manifestOf(files);

      return [
        `  ${name}@${version}:\n    resolution: {integrity: ${integrity}}\n`,
        block(
          "peerDependencies",
          Object.entries(manifest.peerDependencies ?? {}).map(
            ([peer, range]) => `${peer}: ${JSON.stringify(range)}`,
          ),
        ),
        manifest.os ? `    os: [${manifest.os.join(", ")}]\n` : "",
        "\n",
      ].join("");
    }),
    "snapshots:\n\n",
    ...names.map((name) => {
      const { files, version } = locked(name);
      const manifest = manifestOf(files);

      // pnpm lists resolved peer dependencies with the dependencies.
      const resolved = (entries: Record<string, string> | undefined) =>
        Object.keys(entries ?? {}).map(
          (dependency) => `${dependency}: ${locked(dependency).version}`,
        );

      const body =
        block("dependencies", [
          ...resolved(manifest.dependencies),
          ...resolved(manifest.peerDependencies),
        ]) + block("optionalDependencies", resolved(manifest.optionalDependencies));

      return body === "" ? `  ${name}@${version}: {}\n\n` : `  ${name}@${version}:\n${body}\n`;
    }),
  ].join("");
};

const registryRequests: string[] = [];

// A package whose archive the registry fails to serve, as during an outage.
let unavailableArchive: string | undefined;

// A package whose metadata fails only once the other packages' archives are
// downloading, so an install fails while extractions are in flight.
let stalledMetadata: string | undefined;

const stalledArchives: (() => void)[] = [];

// A promise with its resolver, so the resolving side may run before the waiting one.
const signal = () => {
  let resolve = () => {};

  const promise = new Promise<void>((done) => (resolve = done));

  return { promise, resolve: () => resolve() };
};

let archivesDownloading = signal();

// The registry metadata and tarballs the installer requests.
const registryResponse = (request: Request) => {
  const url = new URL(request.url);
  registryRequests.push(url.pathname);
  const [, name, separator, file] = url.pathname.split("/");
  const versions = name === undefined ? undefined : releases.get(name);

  if (url.origin !== registry || !name || !versions)
    return new Response("Not found", { status: 404 });

  if (separator === "-" && name === unavailableArchive)
    return new Response("Unavailable", { status: 503 });

  if (stalledMetadata !== undefined) {
    if (separator === "-")
      return new Promise<Response>((release) => {
        stalledArchives.push(() => release(new Response("Unavailable", { status: 503 })));

        // Three archives download at once.
        if (stalledArchives.length === 3) archivesDownloading.resolve();
      });

    if (name === stalledMetadata)
      return archivesDownloading.promise.then(() => new Response("Unavailable", { status: 503 }));
  }

  if (separator === "-") {
    const archive = archives.get(`${name}@${file?.slice(name.length + 1, -".tgz".length)}`);

    return archive ? new Response(archive) : new Response("Not found", { status: 404 });
  }

  // Version metadata repeats the package's manifest, as npm serves it.
  const manifests = versions.map(manifestOf);

  return Response.json({
    name,
    "dist-tags": { latest: manifests.at(-1)?.version },
    versions: Object.fromEntries(
      manifests.map((manifest) => [
        manifest.version,
        {
          ...manifest,
          name,
          dist: { tarball: `${registry}/${name}/-/${name}-${manifest.version}.tgz` },
        },
      ]),
    ),
  });
};

const dependencies = {
  greeting: "1.0.0",
  "runtime-variant": "^1.0.0",
  "empty-module": "1.0.0",
  licensed: "1.0.0",
  "cjs-consumer": "1.0.0",
};

const devDependencies = { "shape-types": "2.0.0", "source-types": "1.0.0" };

const project = {
  "wrangler.jsonc": `{
  // Wrangler accepts comments and trailing commas.
  "name": "fixture",
  "main": "src/app.ts",
  "compatibility_date": "2026-10-01",
  "compatibility_flags": ["nodejs_compat"],
  "vars": { "GREETING": "hi", "PATTERN": "[,}]" },
  "d1_databases": [{ "binding": "DB", "database_name": "accounts" }],
  "triggers": { "crons": ["0 * * * *"] },
}
`,
  "package.json": JSON.stringify({ name: "fixture", private: true, dependencies, devDependencies }),
  "pnpm-lock.yaml": lockfileFor(dependencies, devDependencies),
  "tsconfig.json": `{
  // TypeScript accepts comments and trailing commas.
  "compilerOptions": {
    "strict": true,
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
  },
  "include": ["src"],
}
`,
  "src/app.ts": `import "empty-module";
import { greet } from "greeting";
import { license } from "licensed";
import { viaRequire } from "cjs-consumer";
import { runtime } from "runtime-variant";
import type { Shape } from "shape-types";
import type { Note } from "source-types";

export default {
  /**
   * Greet someone.
   * @param name Who to greet.
   */
  async greet(name: string): Promise<string> {
    return \`\${greet(name)} from \${runtime} under \${license} via \${viaRequire}\`;
  },

  /** Measure a shape. */
  async measure(shape: Shape): Promise<number> {
    return shape.size;
  },

  /** File a note. */
  async file(note: Note): Promise<string> {
    return note.title;
  },
};
`,
};

describe.runIf(process.env["RUN_BUILDER_TESTS"] === "1")("app builder", () => {
  let builder: Miniflare;

  const post = (
    path: string,
    body:
      | z.input<typeof bundleRequest>
      | z.input<typeof documentRequest>
      | z.input<typeof iconsRequest>,
  ) =>
    builder.dispatchFetch(`https://builder.example.test${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const failure = async (response: Awaited<ReturnType<typeof post>>) =>
    buildFailure.parse(await response.json()).message;

  beforeAll(async () => {
    const module = async (name: string) => new Uint8Array(await readFile(dist(name)));

    builder = new Miniflare({
      workers: [
        {
          config: {
            name: "builder",
            compatibilityDate: "2026-10-01",
            manifest: {
              mainModule: "builder.js",
              modules: {
                "builder.js": {
                  type: "esm",
                  contents: await readFile(dist("builder.js"), "utf8"),
                },
                "esbuild.wasm": { type: "wasm", contents: await module("esbuild.wasm") },
                "service-docs.wasm": { type: "wasm", contents: await module("service-docs.wasm") },
                "workflow-graph.wasm": {
                  type: "wasm",
                  contents: await module("workflow-graph.wasm"),
                },
                "app-icons.wasm": { type: "wasm", contents: await module("app-icons.wasm") },
              },
            },
            env: {
              NPM_REGISTRY: { type: "json", value: registry },
            },
          },
          dev: { outboundService: { type: "fetcher", handler: registryResponse } },
        },
      ],
    });
    await builder.ready;
  });

  afterAll(async () => {
    await builder.dispose();
  });

  it.each([
    { date: "2026-10-01", bridge: true },
    { date: "2026-08-03", bridge: false },
  ])(
    "takes Node.js compatibility from compatibility date $date without the flag",
    async ({ date, bridge }) => {
      const wrangler = project["wrangler.jsonc"]
        .replace('  "compatibility_flags": ["nodejs_compat"],\n', "")
        .replace('"compatibility_date": "2026-10-01"', `"compatibility_date": "${date}"`);

      const bundled = await post("/bundle", { files: { ...project, "wrangler.jsonc": wrangler } });
      expect(bundled.status).toBe(200);
      const result = bundleResult.parse(await bundled.json());

      expect(result.metadata.compatibility_flags).toEqual([]);
      expect(result.worker.startsWith("var require = (specifier) => {")).toBe(bridge);
    },
  );

  it("bundles and documents an app as widefleet deploy does", async () => {
    const bundled = await post("/bundle", { files: project });
    expect(bundled.status).toBe(200);
    const result = bundleResult.parse(await bundled.json());

    expect(result.entry).toBe("src/app.ts");
    expect(result.warnings).toEqual([]);
    expect(result.metadata).toMatchObject({
      main_module: "worker.js",
      compatibility_date: "2026-10-01",
      compatibility_flags: ["nodejs_compat"],
      bindings: [
        { type: "plain_text", name: "GREETING", text: "hi" },
        // Commas inside strings are not trailing commas.
        { type: "plain_text", name: "PATTERN", text: "[,}]" },
        { type: "d1", name: "DB", database_name: "accounts" },
      ],
      web: true,
      entrypoints: ["default"],
      crons: ["0 * * * *"],
    });
    expect(result.metadata.debug?.build_id).toMatch(/^[0-9a-f]{64}$/);
    // As the CLI names maps: by digest, so the build ID covers the map.
    expect(result.metadata.debug?.source_maps["worker.js"]).toMatch(/^map-[0-9a-f]{64}\.map$/);
    // nodejs_compat bundles keep built-ins external behind the CLI's require bridge.
    expect(result.worker.startsWith("var require = (specifier) => {")).toBe(true);
    expect(result.worker).toContain("workerd build");
    // The range admits a newer release; the lockfile keeps the locked one.
    expect(result.worker).not.toContain("unlocked workerd build");
    expect(result.worker).not.toContain("node build");
    expect(result.worker).toContain('"MIT"');
    // require() selects the dual package's CommonJS entry, as esbuild does.
    expect(result.worker).toContain("cjs build");
    expect(result.worker).not.toContain("esm build");
    expect(result.worker.trimEnd().endsWith("//# sourceMappingURL=worker.js.map")).toBe(true);

    const map = z
      .looseObject({ sources: z.array(z.string()), mappings: z.string() })
      .parse(JSON.parse(result.map));

    expect(map.sources).toContain("src/app.ts");
    expect(map).not.toHaveProperty("sourcesContent");
    // The bridge's five lines precede the bundle's first mapped line.
    expect(map.mappings.startsWith(";;;;;")).toBe(true);

    const documented = await post("/document", {
      files: project,
      worker: result.worker,
      map: result.map,
      entry: result.entry,
      entrypoints: result.metadata.entrypoints,
    });

    expect(documented.status).toBe(200);
    const { documentation, warnings } = documentResult.parse(await documented.json());

    expect(warnings).toEqual([]);

    expect(documentation.entrypoints).toEqual([
      expect.objectContaining({
        name: "default",
        methods: [
          expect.objectContaining({
            name: "greet",
            summary: "Greet someone.",
            signatures: [
              {
                parameters: [
                  {
                    name: "name",
                    type: "string",
                    description: "Who to greet.",
                    optional: false,
                    rest: false,
                  },
                ],
                returns: { type: "Promise<string>", description: "" },
                uses: [],
              },
            ],
          }),
          expect.objectContaining({
            name: "measure",
            summary: "Measure a shape.",
            signatures: [
              expect.objectContaining({
                // Resolved from the installed declarations; without them it would be `any`.
                parameters: [
                  expect.objectContaining({
                    name: "shape",
                    type: 'import("./node_modules/shape-types/index").Shape',
                  }),
                ],
                uses: ['import("./node_modules/shape-types/index").Shape'],
              }),
            ],
          }),
          expect.objectContaining({
            name: "file",
            summary: "File a note.",
            signatures: [
              expect.objectContaining({
                // Resolved from the package's TypeScript sources.
                parameters: [
                  expect.objectContaining({
                    name: "note",
                    type: 'import("./node_modules/source-types/src/index").Note',
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
    ]);
    // The type-only development dependency is installed for documentation.
    expect(documentation.types).toEqual([
      expect.objectContaining({
        name: 'import("./node_modules/shape-types/index").Shape',
        definition: "{\n    size: number;\n}",
        summary: "A shape to measure.",
      }),
      expect.objectContaining({
        name: 'import("./node_modules/source-types/src/index").Note',
        summary: "A note to file.",
      }),
    ]);
    expect(registryRequests).toEqual(expect.arrayContaining(["/greeting", "/runtime-variant"]));
  });

  it("installs the peer and optional dependencies the lockfile resolves", async () => {
    const withPlugin = { ...dependencies, "plugin-host": "1.0.0" };

    registryRequests.length = 0;

    const bundled = await post("/bundle", {
      files: {
        ...project,
        "package.json": JSON.stringify({ dependencies: withPlugin, devDependencies }),
        "pnpm-lock.yaml": lockfileFor(withPlugin, devDependencies),
        "src/app.ts": 'import { plugin } from "plugin-host";\nexport default { plugin };\n',
      },
    });

    expect(bundled.status, await bundled.clone().text()).toBe(200);
    const { worker } = bundleResult.parse(await bundled.json());

    expect(worker).toContain("locked peer");
    expect(worker).toContain("optional helper");
    // A platform's native package is left out, so the registry is never asked for it.
    expect(registryRequests.filter((path) => path.startsWith("/native-addon"))).toEqual([]);
  });

  it("fails instead of resolving again when a locked package is unavailable", async () => {
    unavailableArchive = "runtime-variant";

    try {
      const bundled = await post("/bundle", { files: project });

      expect(bundled.status).toBe(500);
    } finally {
      unavailableArchive = undefined;
    }

    // An archive that differs from the lockfile's integrity fails too.
    const tampered = await post("/bundle", {
      files: {
        ...project,
        "pnpm-lock.yaml": project["pnpm-lock.yaml"].replace(
          /(greeting@1\.0\.0:\n {4}resolution: \{integrity: sha512-)[^}]+/,
          `$1${"A".repeat(86)}==`,
        ),
      },
    });

    expect(tampered.status).toBe(500);
  });

  it("keeps building after an install fails while archives download", async () => {
    archivesDownloading = signal();
    stalledMetadata = "licensed";

    try {
      const failed = await post("/bundle", { files: project });

      expect(failed.status).toBe(500);
      // The install failed while three archives were still downloading.
      expect(stalledArchives).toHaveLength(3);
    } finally {
      stalledMetadata = undefined;

      for (const release of stalledArchives.splice(0)) release();
    }

    const bundled = await post("/bundle", { files: project });

    expect(bundled.status, await bundled.clone().text()).toBe(200);
    expect(bundleResult.parse(await bundled.json()).entry).toBe("src/app.ts");
  });

  it("installs only from a lockfile that matches package.json", async () => {
    const { "pnpm-lock.yaml": _lockfile, ...unlocked } = project;

    const missing = await post("/bundle", { files: unlocked });

    expect(missing.status).toBe(422);
    expect(await failure(missing)).toBe(
      "The project has no pnpm-lock.yaml. Run pnpm install and commit the lockfile",
    );

    const stale = await post("/bundle", {
      files: {
        ...project,
        "package.json": JSON.stringify({
          name: "fixture",
          private: true,
          dependencies: { ...dependencies, greeting: "^1.0.0" },
          devDependencies,
        }),
      },
    });

    expect(stale.status).toBe(422);
    expect(await failure(stale)).toBe(
      "pnpm-lock.yaml does not match package.json. Run pnpm install and commit it",
    );
  });

  it("derives the build ID from the bundle and its source map", async () => {
    const build = async (files: Record<string, string>) =>
      bundleResult.parse(await (await post("/bundle", { files })).json());

    const first = await build(project);
    // Comments change source map positions but not the bundle.

    const second = await build({
      ...project,
      "src/app.ts": `// A note.\n${project["src/app.ts"]}`,
    });

    expect(second.worker).toBe(first.worker);
    expect(second.map).not.toBe(first.map);
    expect(second.metadata.debug?.build_id).not.toBe(first.metadata.debug?.build_id);
  });

  it("reports source errors as the CLI's bundler does", async () => {
    const syntax = await post("/bundle", {
      files: { ...project, "src/app.ts": "export default {\n  async greet( {\n};\n" },
    });

    expect(syntax.status).toBe(422);
    expect(await failure(syntax)).toMatch(/src\/app\.ts:\d+:\d+: ERROR:/);

    const relative = await post("/bundle", {
      files: {
        ...project,
        "src/app.ts": 'import { value } from "./missing.ts";\nexport default { value };\n',
      },
    });

    expect(relative.status).toBe(422);
    expect(await failure(relative)).toBe("Could not resolve ./missing.ts");

    const dependency = await post("/bundle", {
      files: { ...project, "src/app.ts": 'import pad from "left-pad";\nexport default { pad };\n' },
    });

    expect(dependency.status).toBe(422);
    expect(await failure(dependency)).toBe("Could not resolve left-pad");

    // Code that only mentions a require() call in a string builds.
    const mentioned = await post("/bundle", {
      files: {
        ...project,
        "src/app.ts": "export default { fetch: () => new Response(\"__require('left-pad')\") };\n",
      },
    });

    expect(mentioned.status).toBe(200);

    // As with the CLI's esbuild, a require() of a package that is not
    // installed stays for run time, as optional dependencies use it.
    const optional = await post("/bundle", {
      files: {
        ...project,
        "src/app.ts":
          'let pad;\ntry {\n  pad = require("left-pad");\n} catch {}\nexport default { pad };\n',
      },
    });

    expect(optional.status).toBe(200);
  });

  it("renders PNG app icons from an SVG icon", async () => {
    const svg = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 1"><rect width="2" height="1"/></svg>',
    );

    const response = await post("/icons", { svg: encodeBase64(svg) });
    const { icons } = iconsResult.parse(await response.json());

    expect(
      icons.map(({ path, png }) => {
        const view = new DataView(decodeBase64(png).buffer);

        return [path, view.getUint32(16), view.getUint32(20)];
      }),
    ).toEqual(generatedAppIcons.map(({ path, size }) => [path, size, size]));

    // An SVG near the size limit grows the module's memory while it is passed in.
    const large = new TextEncoder().encode(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><!--${"x".repeat(250 * 1024)}--><rect width="1" height="1"/></svg>`,
    );

    expect((await post("/icons", { svg: encodeBase64(large) })).status).toBe(200);

    const invalid = await post("/icons", { svg: encodeBase64(new TextEncoder().encode("<p>")) });

    expect(invalid.status).toBe(422);
    expect(await failure(invalid)).toContain("not a valid SVG");
  });

  it("reports project errors", async () => {
    const assets = await post("/bundle", {
      files: {
        ...project,
        "wrangler.jsonc": JSON.stringify({
          main: "src/app.ts",
          compatibility_date: "2026-10-01",
          assets: { directory: "public", binding: "ASSETS" },
        }),
        "src/app.ts":
          'import { WorkerEntrypoint } from "cloudflare:workers";\nexport class Notes extends WorkerEntrypoint {}\n',
      },
    });

    // The control plane uploads static assets; the bundle needs only the code.
    // As with the CLI, static assets give an app without a default export a URL.
    expect(assets.status).toBe(200);
    expect(bundleResult.parse(await assets.json()).metadata).toMatchObject({
      web: true,
      entrypoints: ["Notes"],
    });

    const flags = await post("/bundle", {
      files: {
        ...project,
        "wrangler.jsonc": JSON.stringify({
          main: "src/app.ts",
          compatibility_date: "2026-10-01",
          compatibility_flags: ["nodejs_compat", "nodejs_compat"],
        }),
      },
    });

    expect(flags.status).toBe(422);
    expect(await failure(flags)).toContain("Compatibility flags must be unique");

    const entry = await post("/bundle", {
      files: Object.fromEntries(Object.entries(project).filter(([path]) => path !== "src/app.ts")),
    });

    expect(entry.status).toBe(422);
    expect(await failure(entry)).toBe("The Worker entry src/app.ts is missing");

    const unknown = await post("/bundle", {
      files: {
        ...project,
        "wrangler.jsonc": JSON.stringify({
          main: "src/app.ts",
          compatibility_date: "2026-10-01",
          network: { backend: ["https://api.example.test"] },
        }),
      },
    });

    expect(unknown.status).toBe(422);
    expect(await failure(unknown)).toContain("network");
  });

  it("adds the network origins widefleet.jsonc declares, as widefleet deploy does", async () => {
    const declared = await post("/bundle", {
      files: {
        ...project,
        "widefleet.jsonc": `{
  // Comments and trailing commas, as in wrangler.jsonc.
  "network": { "backend": ["https://api.example.test"], },
}
`,
      },
    });

    expect(declared.status, await declared.clone().text()).toBe(200);
    expect(bundleResult.parse(await declared.json()).metadata.network).toEqual({
      backend: ["https://api.example.test"],
      browser: [],
    });

    const invalid = await post("/bundle", {
      files: {
        ...project,
        "widefleet.jsonc": '{ "network": { "backend": ["http://api.example.test/path"] } }',
      },
    });

    expect(invalid.status).toBe(422);
    expect(await failure(invalid)).toContain("Invalid widefleet.jsonc");
  });

  it("carries the secrets Wrangler's secrets.required lists, as widefleet deploy does", async () => {
    const configuration = (secrets: Readonly<Record<string, readonly string[]>>) =>
      post("/bundle", {
        files: {
          ...project,
          "wrangler.jsonc": JSON.stringify({
            main: "src/app.ts",
            compatibility_date: "2026-10-01",
            vars: { GREETING: "hi" },
            d1_databases: [{ binding: "DB", database_name: "accounts" }],
            secrets,
          }),
        },
      });

    const declared = await configuration({ required: ["API_KEY", "API_SECRET"] });

    expect(declared.status, await declared.clone().text()).toBe(200);
    expect(bundleResult.parse(await declared.json()).metadata.required_secrets).toEqual([
      "API_KEY",
      "API_SECRET",
    ]);

    for (const [secrets, message] of [
      [{ required: ["API_KEY", "API_KEY"] }, "Required secrets must be unique"],
      [{ required: ["GREETING", "DB"] }, "binding or variable: GREETING, DB"],
      [{ required: ["WIDEFLEET_TOKEN"] }, "Reserved app secret name"],
      [{ required: ["__proto__"] }, "Reserved app secret name"],
      [
        { required: Array.from({ length: 129 }, (_, index) => `SECRET_${index}`) },
        "secrets.required",
      ],
      // The configuration has no assets key; deployments still bind ASSETS.
      [{ required: ["ASSETS"] }, "binding or variable: ASSETS"],
      [{ required: ["api-key"] }, "secrets.required"],
      [{ optional: ["API_KEY"] }, "optional"],
    ] as const) {
      const invalid = await configuration(secrets);

      expect(invalid.status).toBe(422);
      expect(await failure(invalid)).toContain(message);
    }
  });

  const bundleJob = async (
    source: string,
    path = bundlePath,
    workflows = [{ binding: "JOBS", name: "jobs", class_name: "Job" }],
  ) => {
    const response = await post(path, {
      files: {
        ...project,
        "wrangler.jsonc": JSON.stringify({
          main: "src/app.ts",
          compatibility_date: "2026-10-01",
          workflows,
        }),
        "src/app.ts": source,
      },
    });

    expect(response.status, await response.clone().text()).toBe(200);

    return bundleResult.parse(await response.json()).workflowGraphs;
  };

  it("omits workflow graphs unless the caller supports the graph format", async () => {
    const source = 'export class Job { run(event, step) { return step.do("sync", f) } }';

    expect(await bundleJob(source, "/bundle")).toBeUndefined();
    expect(await bundleJob(source, "/bundle?workflowGraphFormat=2")).toBeUndefined();
    expect(await bundleJob(source)).toBeDefined();
  });

  it("still bundles the worker when workflow analysis exhausts the WASM stack", async () => {
    const source = `export class Job {
      run(event, step) { return step.do("sum", () => ${"x+".repeat(20_000)}x) }
    }`;

    expect(await bundleJob(source)).toBeUndefined();
  });

  it("extracts multiple declared workflow graphs in WebAssembly without running app code", async () => {
    const graphs = await bundleJob(
      `import { WorkflowEntrypoint } from "cloudflare:workers";
      throw new Error("never execute the app");
      const adapt = step => ({run: (name, fn) => step.do(name, fn)});
      async function build({actions}) {
        try { await actions.run("build",async()=>1); }
        catch { await actions.run("record-failure",async()=>2); }
      }
      const make=()=>class extends WorkflowEntrypoint {
        async run(event, step) { return build({actions: adapt(step)}); }
      };
      export const Job=make();
      export class Reminder extends WorkflowEntrypoint {
        run(event, step) { return step.sleep("wait", 100); }
      }`,
      bundlePath,
      [
        { binding: "JOBS", name: "jobs", class_name: "Job" },
        { binding: "REMINDERS", name: "reminders", class_name: "Reminder" },
      ],
    );

    expect(graphs).toEqual({
      format: 1,
      workflows: [
        {
          class_name: "Job",
          partial: false,
          nodes: [
            {
              kind: "call",
              definition: 1,
              name: "build",
              nodes: [
                {
                  kind: "try",
                  paths: [
                    { label: "try", nodes: [{ kind: "do", name: "build" }] },
                    { label: "catch", nodes: [{ kind: "do", name: "record-failure" }] },
                  ],
                },
              ],
            },
          ],
        },
        {
          class_name: "Reminder",
          partial: false,
          nodes: [{ kind: "sleep", name: "wait", duration: "100 ms" }],
        },
      ],
    });
  });

  it("retains lane dependencies and shared helper calls in the uploaded graph", async () => {
    const graphs = await bundleJob(`async function verify(step) {
        await step.do("check", {retries: {limit: 2, delay: "3 seconds"}}, f);
        await step.do("confirm", f);
      }
      export class Job {
        async run(event, step) {
          const left = step.do("left", f);
          const right = step.do("right", f);
          await verify(step);
          await verify(step);
          await Promise.all([left, right]);
        }
      }`);

    expect(graphs?.workflows[0]).toMatchObject({
      partial: false,
      nodes: [
        {
          kind: "parallel",
          lanes: [
            { mode: "all", starts: 0, resolves: 3, nodes: [{ name: "left" }] },
            { mode: "all", starts: 0, resolves: 3, nodes: [{ name: "right" }] },
            {
              mode: "work",
              starts: 0,
              resolves: 1,
              nodes: [
                {
                  kind: "call",
                  definition: 1,
                  nodes: [{ name: "check", retries: 2, delay: "3 seconds" }, { name: "confirm" }],
                },
              ],
            },
            { mode: "work", starts: 1, resolves: 2, nodes: [{ kind: "ref", definition: 1 }] },
          ],
        },
      ],
    });
  });

  it("keeps a race, its error exit and one shared continuation through bundling", async () => {
    const graphs = await bundleJob(`export class Job {
      async run(event, step) {
        const timeout = step.sleep("timeout", 100);
        await event.ready();
        try {
          await Promise.race([timeout, step.waitForEvent("reply", {})]);
        } catch (error) {
          await step.do("report", f);
          throw error;
        }
        await step.do("finish", f);
      }
    }`);

    expect(graphs?.workflows[0]).toEqual({
      class_name: "Job",
      partial: false,
      nodes: [
        { kind: "start", id: 1, nodes: [{ kind: "sleep", name: "timeout", duration: "100 ms" }] },
        { kind: "barrier" },
        {
          kind: "try",
          paths: [
            {
              label: "try",
              nodes: [
                { kind: "start", id: 2, nodes: [{ kind: "waitForEvent", name: "reply" }] },
                { kind: "wait", mode: "race", ids: [1, 2] },
              ],
            },
            {
              label: "catch",
              nodes: [
                { kind: "do", name: "report" },
                { kind: "exit", action: "throw" },
              ],
            },
          ],
        },
        { kind: "do", name: "finish" },
      ],
    });
  });

  it("preserves conditional steps and escaped callbacks after bundling", async () => {
    const graphs = await bundleJob(`class WorkerJob {
      async run(event, step) {
        send(...await step.do("load", f));
        event.cache[await step.do("key", f)] ??= await step.do("store", f);
        register({ work: () => step.do("deferred", f) });
      }
    }
    export { WorkerJob as Job };`);

    expect(graphs?.workflows).toEqual([
      {
        class_name: "Job",
        partial: true,
        nodes: [
          { kind: "do", name: "load" },
          { kind: "do", name: "key" },
          {
            kind: "if",
            paths: [
              { label: "fallback", nodes: [{ kind: "do", name: "store" }] },
              { label: "skip", nodes: [] },
            ],
          },
        ],
      },
    ]);
  });

  it("keeps the graph within the WASM heap when a bundle initializes many callbacks", async () => {
    const graphs = await bundleJob(
      "register((event) => event.detail);\n".repeat(50_000) +
        'export class Job { run(e, step) { step.do("start", f) } }',
    );

    expect(graphs?.workflows[0]?.nodes).toEqual([
      { kind: "start", id: 1, nodes: [{ kind: "do", name: "start" }] },
    ]);
  }, 20_000);

  it("carries Workflow schedules as Wrangler declares them, as widefleet deploy does", async () => {
    const configuration = (schedules: string | readonly string[]) =>
      post("/bundle", {
        files: {
          ...project,
          "wrangler.jsonc": JSON.stringify({
            main: "src/app.ts",
            compatibility_date: "2026-10-01",
            workflows: [{ binding: "REPORT", name: "report", class_name: "Report", schedules }],
          }),
        },
      });

    for (const [schedules, expected] of [
      ["0 7 * * MON", ["0 7 * * MON"]],
      [
        ["0 5 * * *", "30 17 * * FRI"],
        ["0 5 * * *", "30 17 * * FRI"],
      ],
      [[], undefined],
    ] as const) {
      const declared = await configuration(schedules);

      expect(declared.status, await declared.clone().text()).toBe(200);
      expect(bundleResult.parse(await declared.json()).metadata.bindings).toEqual([
        {
          type: "workflow",
          name: "REPORT",
          workflow_name: "report",
          class_name: "Report",
          schedules: expected,
        },
      ]);
    }

    for (const [schedules, message] of [
      ["0 7 * * 0", "day of week field has 0 outside 1-7"],
      [["0 7 * * *", "0 7 * * *"], "Schedules must be unique"],
    ] as const) {
      const invalid = await configuration(schedules);

      expect(invalid.status).toBe(422);
      expect(await failure(invalid)).toContain(message);
    }
  });

  // As pnpm-workspace.yaml declares them for `pnpm install`.
  const patched = (patches: Record<string, string>, files: Record<string, string> = {}) => ({
    ...project,
    "pnpm-workspace.yaml": `patchedDependencies:\n${Object.entries(patches)
      .map(([dependency, path]) => `  "${dependency}": ${path}\n`)
      .join("")}`,
    ...files,
  });

  const greetingPatch = [
    "diff --git a/index.js b/index.js",
    "index 0000000..1111111 100644",
    "--- a/index.js",
    "+++ b/index.js",
    "@@ -1,2 +1,2 @@",
    "-export const greet = (name) => `Hello ${name}`;",
    "+export const greet = (name) => `Patched hello ${name}`;",
    " //# sourceMappingURL=index.js.map",
    "",
  ].join("\n");

  // Changes a declaration, which bundles do not install, and adds a file.
  const declarationPatch = [
    "diff --git a/index.d.ts b/index.d.ts",
    "--- a/index.d.ts",
    "+++ b/index.d.ts",
    "@@ -1,4 +1,4 @@",
    "-/** A shape to measure. */",
    "+/** A patched shape. */",
    " export interface Shape {",
    "   size: number;",
    " }",
    "diff --git a/added.d.ts b/added.d.ts",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/added.d.ts",
    "@@ -0,0 +1 @@",
    "+export {};",
    "\\ No newline at end of file",
    "",
  ].join("\n");

  it("applies the dependency patches the project declares for pnpm", async () => {
    const files = patched(
      { "greeting@1.0.0": "patches/greeting@1.0.0.patch", "shape-types": "./patches/shape.patch" },
      { "patches/greeting@1.0.0.patch": greetingPatch, "patches/shape.patch": declarationPatch },
    );

    const bundled = await post("/bundle", { files });

    expect(bundled.status, await bundled.clone().text()).toBe(200);
    const result = bundleResult.parse(await bundled.json());

    expect(result.worker).toContain("Patched hello");
    expect(result.worker).not.toContain("`Hello ");

    const documented = await post("/document", {
      files,
      worker: result.worker,
      map: result.map,
      entry: result.entry,
      entrypoints: result.metadata.entrypoints,
    });

    expect(documented.status, await documented.clone().text()).toBe(200);
    const { documentation } = documentResult.parse(await documented.json());

    expect(documentation.types).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'import("./node_modules/shape-types/index").Shape',
          summary: "A patched shape.",
        }),
      ]),
    );
  });

  it("keeps type sources a patched manifest names", async () => {
    const manifest = JSON.stringify({ name: "shape-types", version: "2.0.0", types: "index.d.ts" });

    const sourcePatch = [
      "diff --git a/package.json b/package.json",
      "--- a/package.json",
      "+++ b/package.json",
      "@@ -1 +1 @@",
      `-${manifest}`,
      "\\ No newline at end of file",
      `+${manifest.replace("index.d.ts", "src/shape.ts")}`,
      "\\ No newline at end of file",
      "diff --git a/src/shape.ts b/src/shape.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/shape.ts",
      "@@ -0,0 +1,4 @@",
      "+/** A shape from its source. */",
      "+export interface Shape {",
      "+  size: number;",
      "+}",
      "",
    ].join("\n");

    const files = patched(
      { "shape-types@2.0.0": "patches/shape.patch" },
      { "patches/shape.patch": sourcePatch },
    );

    const bundled = await post("/bundle", { files });

    expect(bundled.status, await bundled.clone().text()).toBe(200);
    const result = bundleResult.parse(await bundled.json());

    const documented = await post("/document", {
      files,
      worker: result.worker,
      map: result.map,
      entry: result.entry,
      entrypoints: result.metadata.entrypoints,
    });

    expect(documented.status, await documented.clone().text()).toBe(200);
    expect(documentResult.parse(await documented.json()).documentation.types).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'import("./node_modules/shape-types/src/shape").Shape',
          summary: "A shape from its source.",
        }),
      ]),
    );
  });

  it("keeps published type sources that only the patched manifest names", async () => {
    const manifest = JSON.stringify({ name: "shape-types", version: "2.0.0", types: "index.d.ts" });

    const manifestPatch = [
      "diff --git a/package.json b/package.json",
      "--- a/package.json",
      "+++ b/package.json",
      "@@ -1 +1 @@",
      `-${manifest}`,
      "\\ No newline at end of file",
      `+${manifest.replace("index.d.ts", "src/published.ts")}`,
      "\\ No newline at end of file",
      "",
    ].join("\n");

    const files = patched(
      { "shape-types@2.0.0": "patches/shape.patch" },
      { "patches/shape.patch": manifestPatch },
    );

    const bundled = await post("/bundle", { files });

    expect(bundled.status, await bundled.clone().text()).toBe(200);
    const result = bundleResult.parse(await bundled.json());

    const documented = await post("/document", {
      files,
      worker: result.worker,
      map: result.map,
      entry: result.entry,
      entrypoints: result.metadata.entrypoints,
    });

    expect(documented.status, await documented.clone().text()).toBe(200);
    expect(documentResult.parse(await documented.json()).documentation.types).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'import("./node_modules/shape-types/src/published").Shape',
          summary: "A shape from its published source.",
        }),
      ]),
    );
  });

  it("fails builds whose dependency patches do not apply", async () => {
    const context = await post("/bundle", {
      files: patched(
        { "greeting@1.0.0": "patches/greeting.patch" },
        { "patches/greeting.patch": greetingPatch.replace("`Hello ${name}`", "`Hi ${name}`") },
      ),
    });

    expect(context.status).toBe(422);
    expect(await failure(context)).toBe("The patch greeting@1.0.0 does not apply to index.js");

    const version = await post("/bundle", {
      files: patched(
        { "greeting@2.0.0": "patches/greeting.patch" },
        { "patches/greeting.patch": greetingPatch },
      ),
    });

    expect(version.status).toBe(422);
    expect(await failure(version)).toBe(
      "No installed package matches the patched dependency greeting@2.0.0",
    );

    const missing = await post("/bundle", {
      files: patched({ "greeting@1.0.0": "patches/greeting.patch" }),
    });

    expect(missing.status).toBe(422);
    expect(await failure(missing)).toBe("The patch file patches/greeting.patch is missing");
  });
});

// Documents a bundle's service entrypoints with the service documentation
// module. Declarations are installed separately from the bundle's packages, so
// each phase holds only the files it reads.
import { InMemoryFileSystem, installDependencies } from "@cloudflare/worker-bundler";
import { documentResult, type documentRequest } from "@platform/contracts/builds";
import { DocumentationError, documentServices } from "@platform/service-docs";
import { parse } from "es-module-lexer/js";
import { z } from "zod";
import serviceDocs from "./service-docs.wasm";
import { BuildError, parseJson, parseJsonc } from "./configuration.ts";
import { installPlan } from "./lockfile.ts";
import { exportedDeclaration, originalModule } from "./original-module.ts";
import { dependencyPatches, projectPatches } from "./patches.ts";

const manifest = z.looseObject({
  dependencies: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
});

const tsconfig = z.looseObject({
  extends: z.union([z.string(), z.array(z.string())]).optional(),
  compilerOptions: z.looseObject({ types: z.array(z.string()).optional() }).optional(),
});

const sourceFile = /\.(?:[cm]?tsx?|[cm]?jsx?)$/;

const specifierPattern =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|<reference\s+types\s*=\s*)["']([^"']+)["']/g;

const project = "/project";

const sourceMap = z.looseObject({ sources: z.array(z.string()), mappings: z.string() });

// Apart from the project's files, which can have any name.
const bundleDirectory = `${project}/.bundle`;

// The package a bare specifier or tsconfig reference names, if any.
const packageName = (specifier: string) => {
  if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.includes(":"))
    return undefined;

  const parts = specifier.split("/");

  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
};

// The DefinitelyTyped package for a package name.
const typesPackage = (name: string) =>
  `@types/${name.startsWith("@") ? name.slice(1).replace("/", "__") : name}`;

/**
 * Development dependencies the type checker can read: packages the sources or
 * tsconfig.json reference, their `@types` packages, type packages and shared
 * tsconfig bases. Type-only imports are erased from the bundle, so the
 * bundle's dependencies alone do not cover them.
 */
const developmentDeclarations = (
  files: Readonly<Record<string, string>>,
  developmentDependencies: Readonly<Record<string, string>>,
) => {
  const referenced = new Set<string>();

  const reference = (specifier: string) => {
    const name = packageName(specifier);

    if (name) referenced.add(name).add(typesPackage(name));
  };

  for (const [path, content] of Object.entries(files)) {
    if (!sourceFile.test(path)) continue;

    for (const match of content.matchAll(specifierPattern)) if (match[1]) reference(match[1]);
  }

  const configuration = tsconfig.safeParse(
    parseJsonc(files["tsconfig.json"] ?? "{}", "tsconfig.json"),
  );

  if (configuration.success) {
    const bases = configuration.data.extends ?? [];

    for (const base of Array.isArray(bases) ? bases : [bases]) reference(base);

    for (const type of configuration.data.compilerOptions?.types ?? []) reference(type);
  }

  return Object.fromEntries(
    Object.entries(developmentDependencies).filter(
      ([name]) =>
        referenced.has(name) ||
        name.startsWith("@types/") ||
        name.startsWith("@tsconfig/") ||
        name === "@cloudflare/workers-types",
    ),
  );
};

/**
 * Stands in for an entry module a framework generates: it exports the
 * entrypoints from the project's modules that declare them. Checking those
 * modules takes far less memory than checking the bundle.
 */
const generatedEntry = ({ files, worker, map, entrypoints }: z.infer<typeof documentRequest>) => {
  const sources = sourceMap.parse(parseJson(map, "The Worker's source map"));

  const exports = parse(worker)[1].flatMap(({ n: name, ln: local }) => {
    if (local === undefined || !entrypoints.includes(name)) return [];
    const path = originalModule(worker, sources, local);
    const source = path === undefined ? undefined : files[path];

    if (source === undefined) return [];
    // A module between them can export the declaration under another name.
    const declared = exportedDeclaration(local).test(source) ? local : name;

    return [`export { ${declared} as ${name} } from ${JSON.stringify(`../${path}`)};\n`];
  });

  // An empty module when the project declares none of them.
  return [...exports, "export {};\n"].join("");
};

export const document = async (request: z.infer<typeof documentRequest>, registry: string) => {
  const packages = manifest.parse(parseJson(request.files["package.json"] ?? "{}", "package.json"));

  const dependencies = {
    ...packages.dependencies,
    ...developmentDeclarations(request.files, packages.devDependencies),
  };

  const declarations = new InMemoryFileSystem({
    "package.json": JSON.stringify({ dependencies }),
  });

  // What a finished build's documentation goes without, which leaves types unknown.
  const warnings: string[] = [];
  const unavailable = request.finished ? (reason: string) => warnings.push(reason) : undefined;

  const readPatches = () => {
    try {
      return projectPatches(request.files);
    } catch (error) {
      if (!unavailable || !(error instanceof BuildError)) throw error;
      unavailable(error.message);

      return [];
    }
  };

  const patches = dependencyPatches(readPatches());

  const installed = await installDependencies(declarations, {
    files: "declarations",
    registry,
    patchPackage: patches.patchPackage,
    plan: installPlan(request.files, dependencies, unavailable),
    unavailable,
  });

  if (!request.finished) patches.verify(installed.installed);
  const files = new Map<string, string>();

  for (const path of declarations.list()) {
    const content = declarations.read(path);

    if (content !== null && path !== "package.json") files.set(`${project}/${path}`, content);
  }

  for (const [path, content] of Object.entries(request.files))
    files.set(`${project}/${path}`, content);

  files.set(`${bundleDirectory}/worker.js`, request.worker);
  files.set(`${bundleDirectory}/worker.js.map`, request.map);

  let entry = `${project}/${request.entry}`;

  if (request.files[request.entry] === undefined) {
    entry = `${bundleDirectory}/entry.ts`;
    files.set(entry, generatedEntry(request));
  }

  try {
    const { documentation } = documentServices(serviceDocs, {
      project,
      bundle: `${bundleDirectory}/worker.js`,
      map: `${bundleDirectory}/worker.js.map`,
      entry,
      entrypoints: request.entrypoints,
      files,
    });

    return documentResult.parse({
      documentation,
      warnings: [...new Set(warnings), ...installed.warnings],
    });
  } catch (error) {
    if (error instanceof DocumentationError) throw new BuildError(error.message);

    throw error;
  }
};

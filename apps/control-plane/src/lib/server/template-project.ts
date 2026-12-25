// Splits a template's files into the sources the app builder bundles and the
// static assets the control plane uploads, with the CLI's asset limits.
import { assetManifest, bindingName, requiredSecrets } from "@platform/contracts";
import { type builtBundle, buildSourcePath } from "@platform/contracts/builds";
import { parseJsonc, stripJsonc } from "@platform/contracts/jsonc";
import { Result } from "better-result";
import { z } from "zod";
import { hashAsset } from "./asset-hash.ts";
import { InvalidOperation } from "./errors.ts";

const maxAssetBytes = 25 * 1024 * 1024;

const maxAssetTotal = 250 * 1024 * 1024;

const maxAssets = 10_000;

const wranglerConfiguration = z.looseObject({
  assets: z.unknown().optional(),
  secrets: z.unknown().optional(),
});

const secretsSettings = z.looseObject({ required: requiredSecrets.default([]) });

const assetsSettings = z.strictObject({ directory: z.string().min(1), binding: bindingName });

const invalid = (message: string) => new InvalidOperation({ code: "BAD_REQUEST", message });

const decoder = new TextDecoder();

/**
 * The static assets a Wrangler file declares, with the directory relative to
 * the project. The builder reports an unreadable Wrangler file with its own
 * message, but asset settings that the upload cannot use fail here.
 */
export const declaredAssets = (wrangler: string | undefined) => {
  const configuration = wranglerConfiguration.safeParse(
    wrangler === undefined ? null : Result.try(() => parseJsonc(wrangler)).unwrapOr(null),
  );

  if (!configuration.success || configuration.data.assets === undefined)
    return Result.ok(undefined);

  const assets = assetsSettings.safeParse(configuration.data.assets);

  if (!assets.success)
    return Result.err(
      invalid(
        "Static assets need a directory and a binding name of letters, digits and underscores",
      ),
    );

  const directory = assets.data.directory.replace(/^\.\//, "").replace(/\/+$/, "");

  if (!buildSourcePath.safeParse(directory).success)
    return Result.err(invalid("The static asset directory must be inside the template"));

  return Result.ok({ binding: assets.data.binding, directory });
};

/**
 * The secrets a Wrangler file requires. An unreadable list is left to the
 * builder, which reports it with its own message.
 */
export const declaredSecrets = (wrangler: string | undefined) => {
  const configuration = wranglerConfiguration.safeParse(
    wrangler === undefined ? null : Result.try(() => parseJsonc(wrangler)).unwrapOr(null),
  );

  if (!configuration.success || configuration.data.secrets === undefined) return [];

  return secretsSettings.safeParse(configuration.data.secrets).data?.required ?? [];
};

// Tests, in test directories or beside the code, are not part of the deployed app.
const testFile = /(?:^|\/)(?:tests|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** The files of a project its build reads: everything but tests. */
export const buildInput = (files: Readonly<Record<string, Uint8Array>>) =>
  Object.fromEntries(Object.entries(files).filter(([path]) => !testFile.test(path)));

// Where a Wrangler file has the Worker's name. Its bindings and Workflows have
// names too, inside other objects.
const workerName = (wrangler: string) => {
  let depth = 0;
  let key: string | undefined;

  for (const { 0: token, index } of stripJsonc(wrangler).matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],]/g)) {
    if (!token.startsWith('"')) {
      if (token !== ",") depth += token === "{" || token === "[" ? 1 : -1;
      key = undefined;
    } else if (key === '"name"' && depth === 1) return { start: index, end: index + token.length };
    else key = token;
  }

  return undefined;
};

/**
 * The template's project as the installed app's source: its Wrangler `name`
 * is the app's slug, so `widefleet deploy` in a clone deploys to the app.
 */
export const namedProject = (files: Readonly<Record<string, Uint8Array>>, slug: string) =>
  Result.gen(function* () {
    const path = files["wrangler.jsonc"] ? "wrangler.jsonc" : "wrangler.json";
    const wrangler = files[path];

    if (!wrangler) return yield* invalid("The template has no Wrangler configuration");
    const text = decoder.decode(wrangler);

    const name = Result.try(() => {
      z.looseObject({ name: z.string() }).parse(parseJsonc(text));

      return workerName(text);
    }).unwrapOr(undefined);

    if (name === undefined)
      return yield* invalid("The template's Wrangler configuration cannot name the app");

    return Result.ok({
      ...files,
      [path]: new TextEncoder().encode(
        `${text.slice(0, name.start)}${JSON.stringify(slug)}${text.slice(name.end)}`,
      ),
    });
  });

const wranglerText = (files: Readonly<Record<string, Uint8Array>>) => {
  const wrangler = files["wrangler.jsonc"] ?? files["wrangler.json"];

  return wrangler && decoder.decode(wrangler);
};

// The files below a directory by the path they are served at, and the others.
const splitAssets = (
  files: Readonly<Record<string, Uint8Array>>,
  directory: string | undefined,
) => {
  const prefix = `${directory}/`;
  const entries = Object.entries(files);

  const inside = ([path]: [string, Uint8Array]) =>
    directory !== undefined && path.startsWith(prefix);

  return {
    assets: entries
      .filter(inside)
      .map(([path, bytes]) => [`/${path.slice(prefix.length)}`, bytes] as const),
    others: entries.filter((entry) => !inside(entry)),
  };
};

const decoded = (files: readonly (readonly [string, Uint8Array])[]) =>
  Object.fromEntries(files.map(([path, bytes]) => [path, decoder.decode(bytes)]));

const staticAssets = (
  binding: string | undefined,
  files: readonly (readonly [string, Uint8Array])[],
) =>
  Result.gen(function* () {
    const manifest: z.infer<typeof assetManifest> = {};
    const bytes = new Map<string, Uint8Array>();
    let total = 0;

    for (const [name, content] of files) {
      if (name === "/.assetsignore")
        return yield* invalid("Custom static asset ignore rules are not supported");

      if (content.byteLength > maxAssetBytes)
        return yield* invalid(`Static asset exceeds 25 MiB: ${name}`);

      const hash = hashAsset(name, content);

      if (!bytes.has(hash)) total += content.byteLength;
      bytes.set(hash, content);
      manifest[name] = { hash, size: content.byteLength };

      if (Object.keys(manifest).length > maxAssets || total > maxAssetTotal)
        return yield* invalid("Static assets exceed the platform limit");
    }

    return Result.ok({ binding: binding ?? "ASSETS", manifest, bytes });
  });

export const templateProject = (files: Readonly<Record<string, Uint8Array>>) =>
  Result.gen(function* () {
    const declared = yield* declaredAssets(wranglerText(files));
    const { assets, others } = splitAssets(files, declared?.directory);

    if (assets.some(([name]) => name.endsWith(".map")))
      return yield* invalid("Source maps in static assets are deployed with the Widefleet CLI");

    return Result.ok({
      sources: decoded(others),
      assets: yield* staticAssets(declared?.binding, assets),
    });
  });

// What the builder reads of a project it does not build: its configuration and
// the code and declarations that document its API. Other JSON files hold data,
// which can be larger than the builder's memory allows.
const describedFile = /^[^/]+\.jsonc?$|\.(?:[cm]?[jt]sx?|ya?ml|patch)$/;

/** Where a release carries the Worker, apart from the directories frameworks build into. */
const workerDirectory = "dist-worker";

const versionFile = z.object({ version: z.string().min(1).max(128) });

/**
 * The version the browser's code reports with its errors, as the CLI reads it:
 * from the framework's manifest, or a new one for assets without a manifest.
 */
const buildVersion = (assets: ReadonlyMap<string, Uint8Array>) => {
  const manifest = assets.get("/_widefleet/version.json") ?? assets.get("/_app/version.json");

  if (!manifest) return Result.ok(crypto.randomUUID());

  return Result.try({
    try: () => versionFile.parse(JSON.parse(decoder.decode(manifest))).version,
    catch: () => invalid("The version.json in the release's static assets is not valid"),
  });
};

/**
 * A project whose release carries its finished build: Wrangler's output and the
 * static assets the Wrangler file declares, by path in the project. Browser
 * source maps stay out of the static assets, as when the CLI deploys them.
 */
export const builtProject = (
  files: Readonly<Record<string, Uint8Array>>,
  build: Readonly<Record<string, Uint8Array>>,
) =>
  Result.gen(function* () {
    const wrangler = wranglerText(files);
    const declared = yield* declaredAssets(wrangler);

    const main = Result.try(() =>
      z.looseObject({ main: z.string() }).parse(parseJsonc(wrangler ?? "")),
    );

    if (main.isErr()) return yield* invalid("The Wrangler configuration has no main module");

    // Wrangler names its output after the main module.
    const output = `${workerDirectory}/${main.value.main.replace(/^.*\//, "").replace(/\.[^.]+$/, "")}.js`;
    const worker = build[output];
    const map = build[`${output}.map`];

    if (!worker || !map)
      return yield* invalid(
        `The release has no ${worker ? `${output}.map` : output}. Build it with wrangler deploy --dry-run --config wrangler.jsonc --outdir ${workerDirectory}`,
      );

    // The Worker's code is never public.
    if (declared && `${declared.directory}/`.startsWith(`${workerDirectory}/`))
      return yield* invalid(
        `Static assets cannot be in ${workerDirectory}, which holds the Worker`,
      );

    const released = splitAssets(build, declared?.directory).assets;

    if (declared && released.length === 0)
      return yield* invalid(`The release has no static assets in ${declared.directory}`);

    const bundle: z.infer<typeof builtBundle> = {
      worker: decoder.decode(worker),
      map: decoder.decode(map),
    };

    return Result.ok({
      sources: decoded(
        splitAssets(files, declared?.directory).others.filter(([path]) => describedFile.test(path)),
      ),
      assets: yield* staticAssets(
        declared?.binding,
        released.filter(([name]) => !name.endsWith(".map")),
      ),
      build: {
        bundle,
        // Without static assets, as with the CLI, the Worker's digest is the version.
        version: declared && (yield* buildVersion(new Map(released))),
        browserMaps: released.flatMap(([name, bytes]) =>
          name.endsWith(".map") ? [{ generated: name.slice(0, -".map".length), bytes }] : [],
        ),
      },
    });
  });

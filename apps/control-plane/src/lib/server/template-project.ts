// Splits a template's files into the sources the app builder bundles and the
// static assets the control plane uploads, with the CLI's asset limits.
import { assetManifest, bindingName, requiredSecrets } from "@platform/contracts";
import { type builtBundle, buildSourcePath } from "@platform/contracts/builds";
import { parseJsonc } from "@platform/contracts/jsonc";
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

    // The templates name their Worker before any other `name` in the file.
    const renamed = text.replace(/"name"\s*:\s*"[^"]*"/, `"name": ${JSON.stringify(slug)}`);

    const named = Result.try(() => z.looseObject({ name: z.string() }).parse(parseJsonc(renamed)));

    if (named.isErr() || named.value.name !== slug)
      return yield* invalid("The template's Wrangler configuration cannot name the app");

    return Result.ok({ ...files, [path]: new TextEncoder().encode(renamed) });
  });

const wranglerText = (files: Readonly<Record<string, Uint8Array>>) => {
  const wrangler = files["wrangler.jsonc"] ?? files["wrangler.json"];

  return wrangler && decoder.decode(wrangler);
};

export const templateProject = (files: Readonly<Record<string, Uint8Array>>) =>
  Result.gen(function* () {
    const assets = yield* declaredAssets(wranglerText(files));
    const directory = assets?.directory;
    const prefix = directory === undefined ? undefined : `${directory}/`;
    const sources: Record<string, string> = {};
    const manifest: z.infer<typeof assetManifest> = {};
    const bytes = new Map<string, Uint8Array>();
    let total = 0;

    for (const [path, content] of Object.entries(files)) {
      if (prefix === undefined || !path.startsWith(prefix)) {
        sources[path] = decoder.decode(content);
        continue;
      }

      const name = `/${path.slice(prefix.length)}`;

      if (name === "/.assetsignore")
        return yield* invalid("Custom static asset ignore rules are not supported");

      if (name.endsWith(".map"))
        return yield* invalid("Source maps in static assets are deployed with the Widefleet CLI");

      if (content.byteLength > maxAssetBytes)
        return yield* invalid(`Static asset exceeds 25 MiB: ${name}`);

      const hash = hashAsset(name, content);

      if (!bytes.has(hash)) total += content.byteLength;
      bytes.set(hash, content);
      manifest[name] = { hash, size: content.byteLength };

      if (Object.keys(manifest).length > maxAssets || total > maxAssetTotal)
        return yield* invalid("Static assets exceed the platform limit");
    }

    return Result.ok({
      sources,
      assets: { binding: assets?.binding ?? "ASSETS", manifest, bytes },
    });
  });

// What the builder reads of a project it does not build: its configuration and
// the code and declarations that document its API.
const describedFile = /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|patch)$/;

const versionFile = z.object({ version: z.string().min(1).max(128) });

/**
 * A project whose release carries its finished build: Wrangler's output in
 * `dist` and the static assets the Wrangler file declares, by path in the
 * project. Browser source maps stay out of the static assets, as when the CLI
 * deploys them.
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
    const output = `dist/${main.value.main.replace(/^.*\//, "").replace(/\.[^.]+$/, "")}.js`;
    const worker = build[output];
    const map = build[`${output}.map`];

    if (!worker || !map)
      return yield* invalid(
        `The release has no ${worker ? `${output}.map` : output}. Build it with wrangler deploy --dry-run --outdir dist`,
      );

    const prefix = declared && `${declared.directory}/`;
    const isAsset = (path: string) => prefix !== undefined && path.startsWith(prefix);
    const assetFiles = Object.entries(build).filter(([path]) => isAsset(path));

    if (declared && assetFiles.length === 0)
      return yield* invalid(`The release has no static assets in ${declared.directory}`);

    const project = yield* templateProject({
      ...Object.fromEntries(
        Object.entries(files).filter(([path]) => describedFile.test(path) && !isAsset(path)),
      ),
      ...Object.fromEntries(assetFiles.filter(([path]) => !path.endsWith(".map"))),
    });

    // The version the browser's code reports with its errors.
    const version = ["_widefleet/version.json", "_app/version.json"].flatMap((path) => {
      const file = build[`${prefix ?? ""}${path}`];

      const parsed =
        file && Result.try(() => versionFile.parse(JSON.parse(decoder.decode(file))).version);

      return parsed?.isOk() ? [parsed.value] : [];
    })[0];

    const bundle: z.infer<typeof builtBundle> = {
      worker: decoder.decode(worker),
      map: decoder.decode(map),
    };

    return Result.ok({
      ...project,
      build: {
        bundle,
        version,
        browserMaps: assetFiles.flatMap(([path, bytes]) =>
          path.endsWith(".map")
            ? [{ generated: `/${path.slice(prefix?.length, -".map".length)}`, bytes }]
            : [],
        ),
      },
    });
  });

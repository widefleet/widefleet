// Splits a template's files into the sources the app builder bundles and the
// static assets the control plane uploads, with the CLI's asset limits.
import { appDeclaration, assetManifest, bindingName, requiredSecrets } from "@platform/contracts";
import { buildSourcePath } from "@platform/contracts/builds";
import { parseJsonc } from "@platform/contracts/jsonc";
import { Result } from "better-result";
import { isDeepStrictEqual } from "node:util";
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

/** The origins a project's `widefleet.jsonc` declares. An invalid file throws. */
export const declaredNetwork = (declaration: Uint8Array | undefined) => {
  const { network } = declaration
    ? appDeclaration.parse(parseJsonc(decoder.decode(declaration)))
    : {};

  return { backend: network?.backend ?? [], browser: network?.browser ?? [] };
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

    const parse = (jsonc: string) =>
      Result.try(() => z.looseObject({ name: z.string() }).parse(parseJsonc(jsonc))).unwrapOr(null);

    const expected = { ...parse(text), name: slug };

    // Workflows and other settings have names too. The Worker's is the one whose
    // replacement changes nothing else.
    for (const { 0: name, index } of text.matchAll(/"name"\s*:\s*"[^"]*"/g)) {
      const renamed = `${text.slice(0, index)}"name": ${JSON.stringify(slug)}${text.slice(index + name.length)}`;

      if (isDeepStrictEqual(parse(renamed), expected))
        return Result.ok({ ...files, [path]: new TextEncoder().encode(renamed) });
    }

    return yield* invalid("The template's Wrangler configuration cannot name the app");
  });

/** The static assets below a directory of these files, by the path they are served at. */
export const staticAssets = (
  files: Readonly<Record<string, Uint8Array>>,
  directory: string,
  binding: string,
) =>
  Result.gen(function* () {
    const manifest: z.infer<typeof assetManifest> = {};
    const bytes = new Map<string, Uint8Array>();
    let total = 0;

    for (const [path, content] of Object.entries(files)) {
      if (!path.startsWith(`${directory}/`)) continue;
      const name = path.slice(directory.length);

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

    return Result.ok({ binding, manifest, bytes });
  });

export const templateProject = (files: Readonly<Record<string, Uint8Array>>) =>
  Result.gen(function* () {
    const wrangler = files["wrangler.jsonc"] ?? files["wrangler.json"];
    const declared = yield* declaredAssets(wrangler && decoder.decode(wrangler));

    const sources = Object.fromEntries(
      Object.entries(files)
        .filter(([path]) => !declared || !path.startsWith(`${declared.directory}/`))
        .map(([path, content]) => [path, decoder.decode(content)]),
    );

    return Result.ok({
      sources,
      assets: declared
        ? yield* staticAssets(files, declared.directory, declared.binding)
        : { binding: "ASSETS", manifest: {}, bytes: new Map<string, Uint8Array>() },
    });
  });

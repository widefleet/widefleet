// What an install deploys, from either source: the app builder builds a catalog
// template, and an app published on GitHub carries the build its publisher made
// with `widefleet deploy --dry-run`.
import {
  appIconSource,
  type assetManifest,
  serviceDocumentation,
  wantsGeneratedIcons,
} from "@platform/contracts";
import { decodeBase64 } from "@platform/contracts/builds";
import { Result } from "better-result";
import { z } from "zod";
import type { AppBuilder } from "./app-builder.ts";
import { hashAsset } from "./asset-hash.ts";
import { InvalidOperation } from "./errors.ts";
import { staticAssets, templateProject } from "./template-project.ts";
import type { WorkerModule } from "./worker-modules.ts";

const encoder = new TextEncoder();

const decoder = new TextDecoder();

const buildMetadata = z.looseObject({ assets: z.looseObject({ binding: z.string() }) });

/** What a deployment uploads. The install checks its metadata as the upload does. */
export interface TemplateBuild {
  metadata: z.infer<typeof buildMetadata>;
  documentation: z.infer<typeof serviceDocumentation>;
  modules: WorkerModule[];
  assets: {
    binding: string;
    manifest: z.infer<typeof assetManifest>;
    bytes: Map<string, Uint8Array>;
  };
  warnings: string[];
}

export const buildTemplate = (builder: AppBuilder, files: Readonly<Record<string, Uint8Array>>) =>
  Result.gen(async function* () {
    // The builder bundles the code; static assets are uploaded as the CLI does.
    const { sources, assets } = yield* templateProject(files);
    const built = yield* Result.await(builder.bundle(sources));

    const documented = yield* Result.await(
      builder.document({
        files: sources,
        worker: built.worker,
        map: built.map,
        entry: built.entry,
        entrypoints: built.metadata.entrypoints,
      }),
    );

    // Home screens need PNG icons; a template that ships only its SVG icon gets
    // them rendered, as the CLI does for its deployments. They are optional:
    // an SVG the builder cannot render leaves the template's assets as they are.
    const icon = assets.manifest[appIconSource.path];
    const svg = icon && assets.bytes.get(icon.hash);

    if (
      svg &&
      svg.byteLength <= appIconSource.maxBytes &&
      wantsGeneratedIcons((path) => Object.hasOwn(assets.manifest, path))
    ) {
      const rendered = await builder.icons(svg);

      for (const { path, png } of rendered.isOk() ? rendered.value.icons : []) {
        const bytes = decodeBase64(png);
        const hash = hashAsset(path, bytes);

        assets.bytes.set(hash, bytes);
        assets.manifest[path] = { hash, size: bytes.byteLength };
      }
    }

    const mapName = built.metadata.debug?.source_maps["worker.js"];

    return Result.ok<TemplateBuild>({
      metadata: { ...built.metadata, assets: { binding: assets.binding } },
      documentation: documented.documentation,
      modules: [
        { name: "worker.js", type: "esm" as const, bytes: encoder.encode(built.worker) },
        ...(mapName
          ? [{ name: mapName, type: "sourcemap" as const, bytes: encoder.encode(built.map) }]
          : []),
      ],
      assets,
      warnings: [...built.warnings, ...documented.warnings],
    });
  });

/** The build a release carries. */
export const releasedBuild = (files: Readonly<Record<string, Uint8Array>>) =>
  Result.gen(function* () {
    const json = (name: string) => z.json().parse(JSON.parse(decoder.decode(files[name])));

    const described = Result.try(() => ({
      metadata: buildMetadata.parse(json("metadata.json")),
      documentation: serviceDocumentation.parse(json("documentation.json")),
    }));

    if (described.isErr())
      return yield* new InvalidOperation({
        code: "BAD_REQUEST",
        message: "The release has no valid build. Create it with widefleet deploy --dry-run",
      });

    const { metadata, documentation } = described.value;

    return Result.ok<TemplateBuild>({
      metadata,
      documentation,
      modules: Object.entries(files).flatMap(([path, bytes]) =>
        path.startsWith("modules/")
          ? [
              {
                name: path.slice("modules/".length),
                type: path.endsWith(".map") ? ("sourcemap" as const) : ("esm" as const),
                bytes,
              },
            ]
          : [],
      ),
      assets: yield* staticAssets(files, "assets", metadata.assets.binding),
      warnings: [],
    });
  });

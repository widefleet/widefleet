// One-click template installs: the builder builds a catalog template's project
// at the current commit, and a GitHub repository's latest release carries its
// finished build. The result is published through the same upload path as
// `widefleet deploy`, under the caller's authorization. Where the installation
// stores source code, the project is first saved as a commit on the main branch
// of the app's repository, which the deployment names as its source, so the app can be
// cloned, changed and built like one deployed with `widefleet deploy`. An
// install never replaces a deployed app: it creates the app, or continues an
// earlier install whose app never received a deployment. The values of the
// secrets the template requires are saved when that first deployment is
// published.
import { createHash } from "node:crypto";
import * as contract from "@platform/contracts";
import { decodeBase64 } from "@platform/contracts/builds";
import { Result } from "better-result";
import { z } from "zod";
import type { AppBuilder } from "./app-builder.ts";
import { templateAppName, templateDescription, templateSources } from "./app-templates.ts";
import { hashAsset } from "./asset-hash.ts";
import {
  buildInput,
  builtProject,
  declaredSecrets,
  namedProject,
  templateProject,
} from "./template-project.ts";
import { assetSkills } from "./artifact-skills.ts";
import type { createAppSecrets } from "./app-secrets.ts";
import type { createAppSource } from "./app-source.ts";
import type { createAppService } from "./apps.ts";
import type { Configuration } from "./config.ts";
import { InvalidOperation, StorageUnavailable } from "./errors.ts";
import { pushCommit } from "./git-push.ts";
import type { Principal } from "./identity.ts";
import type { createNetworkService } from "./network.ts";
import { appAlreadyDeployed, type createUploadService } from "./uploads.ts";

const encoder = new TextEncoder();

const decoder = new TextDecoder();

export const templateNetworkChanged =
  "The template's network access changed. Review it and install again.";

// Whether a network policy names origins another one does not allow.
const exceeds = (
  declared: z.infer<typeof contract.networkPolicy>,
  allowed: z.infer<typeof contract.networkPolicy>,
) =>
  (["backend", "browser"] as const).some((target) =>
    declared[target].some((origin) => !allowed[target].includes(origin)),
  );

// The author of the commit an install saves, as `widefleet deploy` commits
// without a configured Git identity.
const author = { name: "Widefleet", email: "noreply@widefleet.app" };

// Whether an install under an app's name cannot use it: an install continues
// only an app that never received a deployment. A preview's source is a branch
// of its parent's repository, which an install never writes. Apps the caller
// does not see reveal nothing more.
const taken = (existing: { deployed: boolean; preview: boolean; visible: boolean } | null) =>
  Boolean(existing && (existing.deployed || existing.preview || !existing.visible));

// A DNS label's limit, which the first part of an app's host has to keep.
const maxLabelLength = 63;

/** The name an install gives an app by default, and the host that name gets. */
const defaultApp = (
  apps: Pick<ReturnType<typeof createAppService>, "newAppHostname">,
  principal: Principal,
  templateId: string,
) =>
  Result.gen(async function* () {
    const name = templateAppName(templateId);
    const hostname = yield* Result.await(apps.newAppHostname(principal, name));
    const excess = hostname.indexOf(".") - maxLabelLength;

    if (excess <= 0) return Result.ok({ name, hostname });
    const short = templateAppName(templateId, Math.max(1, name.length - excess));

    return Result.ok({
      name: short,
      hostname: yield* Result.await(apps.newAppHostname(principal, short)),
    });
  });

export const createTemplateInstalls = (
  configuration: Pick<Configuration, "GITHUB_TOKEN">,
  apps: Pick<
    ReturnType<typeof createAppService>,
    "named" | "newAppHostname" | "create" | "resolve" | "recordTemplateInstall"
  >,
  uploads: Pick<ReturnType<typeof createUploadService>, "start" | "putAsset" | "publish">,
  network: Pick<ReturnType<typeof createNetworkService>, "change" | "read">,
  secrets: Pick<ReturnType<typeof createAppSecrets>, "encrypt">,
  source: Pick<ReturnType<typeof createAppSource>, "supported" | "prepare" | "credential">,
  builder?: AppBuilder,
) => ({
  available: Boolean(builder),
  /**
   * Installs a template. The template's page lists the declared origins next
   * to its install button, and that click grants exactly those
   * (`consentedNetwork`). A caller allowed to manage network permissions grants
   * whatever the template declares (`"declared"`). Other installs leave them
   * requested for the app's owner or an administrator.
   */
  /** The host a new install under the template's name gets, and whether that name is taken. */
  newApp: (principal: Principal, templateId: string) =>
    Result.gen(async function* () {
      const app = yield* Result.await(defaultApp(apps, principal, templateId));

      return Result.ok({
        ...app,
        taken: taken(yield* Result.await(apps.named(principal, app.name))),
      });
    }),
  install: (
    principal: Principal,
    input: z.infer<typeof contract.templateInstallInput>,
    options: { consentedNetwork?: z.infer<typeof contract.networkPolicy> | "declared" },
  ) =>
    Result.gen(async function* () {
      if (!builder)
        return yield* new InvalidOperation({
          code: "BAD_REQUEST",
          message: "This installation does not build templates; set one up with the Widefleet CLI",
        });

      // Permission and name checks come before any build work.
      if (!principal.creator)
        return yield* new InvalidOperation({
          code: "FORBIDDEN",
          message: "App creator permission is required",
        });

      const template = yield* Result.await(templateSources(configuration, input.templateId));

      // By default the app gets the name GitHub gives a renamed repository now.
      const slug =
        input.name ?? (yield* Result.await(defaultApp(apps, principal, template.id))).name;

      const appInput = contract.createAppInput.safeParse({
        slug,
        displayName: slug,
      });

      if (!appInput.success)
        return yield* new InvalidOperation({
          code: "BAD_REQUEST",
          message: z.prettifyError(appInput.error),
        });

      const name = appInput.data.slug;

      const nameTaken = () =>
        new InvalidOperation({
          code: "CONFLICT",
          message: `An app named ${name} already exists. Install the template under another name.`,
        });

      const existing = yield* Result.await(apps.named(principal, name));

      if (taken(existing)) return yield* nameTaken();

      // The app's source is the template's whole project, named as the app; the
      // build reads it without tests.
      const project = yield* namedProject(template.files, name);
      const files = buildInput(project);

      // Read before any write: failing once the deployment was accepted would leave
      // a deployed app that the install can neither finish nor repeat.
      const description = Result.try(() => templateDescription(files));

      if (description.isErr())
        return yield* new InvalidOperation({
          code: "BAD_REQUEST",
          message: "The template has no readable description in its template.md",
        });

      const wrangler = files["wrangler.jsonc"] ?? files["wrangler.json"];
      const required = declaredSecrets(wrangler && decoder.decode(wrangler));

      const unset = required.filter((secret) => !Object.hasOwn(input.secrets, secret));
      const unrequired = Object.keys(input.secrets).filter((secret) => !required.includes(secret));

      if (unset.length > 0)
        return yield* new InvalidOperation({
          code: "BAD_REQUEST",
          message: `Provide values for the template's required secrets: ${unset.join(", ")}`,
        });

      if (unrequired.length > 0)
        return yield* new InvalidOperation({
          code: "BAD_REQUEST",
          message: `The template does not require ${unrequired.join(", ")}. Set other secrets after installing.`,
        });

      // The builder bundles the code; static assets are uploaded as the CLI does.
      const { sources, assets, build } = template.build
        ? yield* builtProject(files, template.build)
        : { ...(yield* templateProject(files)), build: undefined };

      // Publishing checks the skills in the template's assets again; checking them
      // first leaves the name free when they are invalid.
      const skills = await assetSkills(assets.manifest, async (hash) =>
        Result.ok(assets.bytes.get(hash) ?? new Uint8Array()),
      );

      if (skills.isErr())
        return yield* new InvalidOperation({
          code: "BAD_REQUEST",
          message: `The template's skills are not deployable: ${skills.error.message}`,
        });
      const built = yield* Result.await(builder.bundle(sources, build?.bundle));

      // As the CLI: map modules are named by their digest.
      const browserMaps = (build?.browserMaps ?? []).map((map) => ({
        ...map,
        name: `map-${createHash("sha256").update(map.bytes).digest("hex")}.map`,
      }));

      const declared = contract.networkPolicy.parse({
        backend: built.metadata.network?.backend ?? [],
        browser: built.metadata.network?.browser ?? [],
      });

      // The template can change after its page was shown; never grant more
      // than the person saw.
      const consented =
        options.consentedNetwork === "declared" ? declared : options.consentedNetwork;

      if (consented && exceeds(declared, consented))
        return yield* new InvalidOperation({
          code: "CONFLICT",
          message: templateNetworkChanged,
        });

      // The upload validates the same metadata. Checking it before the app
      // exists keeps a template the platform rejects from leaving an app behind.
      const checked = contract.workerMetadata.safeParse({
        ...built.metadata,
        ...(built.metadata.debug && {
          debug: {
            build_id: build?.version ?? built.metadata.debug.build_id,
            source_maps: {
              ...built.metadata.debug.source_maps,
              ...Object.fromEntries(browserMaps.map((map) => [map.generated, map.name])),
            },
          },
        }),
        assets: { upload_session: crypto.randomUUID(), binding: assets.binding },
      });

      if (!checked.success)
        return yield* new InvalidOperation({
          code: "BAD_REQUEST",
          message: `The template's build is not deployable: ${z.prettifyError(checked.error)}`,
        });

      const documented = yield* Result.await(
        builder.document({
          files: sources,
          worker: built.worker,
          map: built.map,
          entry: built.entry,
          entrypoints: built.metadata.entrypoints,
          finished: Boolean(build),
        }),
      );

      // Home screens need PNG icons; a template that ships only its SVG icon gets
      // them rendered, as the CLI does for its deployments. They are optional:
      // an SVG the builder cannot render leaves the template's assets as they are.
      const icon = assets.manifest[contract.appIconSource.path];
      const svg = icon && assets.bytes.get(icon.hash);

      if (
        svg &&
        svg.byteLength <= contract.appIconSource.maxBytes &&
        contract.wantsGeneratedIcons((path) => Object.hasOwn(assets.manifest, path))
      ) {
        const rendered = await builder.icons(svg);

        for (const { path, png } of rendered.isOk() ? rendered.value.icons : []) {
          const bytes = decodeBase64(png);
          const hash = hashAsset(path, bytes);

          assets.bytes.set(hash, bytes);
          assets.manifest[path] = { hash, size: bytes.byteLength };
        }
      }

      // The app exists only once its build succeeded, so a failed build leaves
      // the name free. An app without deployments is an earlier install that
      // failed to publish, which this one completes.
      const created = await (existing
        ? apps.resolve(principal, name)
        : apps.create(principal, appInput.data));

      if (
        created.isErr() &&
        created.error instanceof InvalidOperation &&
        created.error.code === "CONFLICT"
      )
        return yield* nameTaken();

      const installed = yield* created;

      // Saved before publishing, so a failed save leaves the app without
      // deployments for the install to be repeated. A repeated install commits
      // on top of what an earlier one saved.
      let commit: string | null = null;

      if (source.supported) {
        // Preparing creates the app's repository.
        yield* Result.await(source.prepare(principal, installed.id));

        const credential = yield* Result.await(source.credential(principal, installed.id, "write"));

        commit = yield* Result.await(
          Result.tryPromise({
            try: () =>
              pushCommit(
                credential,
                "main",
                Object.entries(project).map(([path, bytes]) => ({
                  path,
                  bytes,
                  executable: template.executable.has(path),
                })),
                {
                  message: `Install the ${template.id} template\n\nFrom ${template.origin}@${template.commit}.`,
                  author: { ...author, time: Math.floor(Date.now() / 1000) },
                },
              ),
            catch: (cause) =>
              new StorageUnavailable({
                message: "The app's source could not be saved. Install the template again.",
                cause,
              }),
          }),
        );
      }

      const sourceRevision = commit && { commit, branch: "main", directory: "." };

      const session = yield* Result.await(uploads.start(principal, installed.id, assets.manifest));

      const missing = new Set(session.missing);

      for (const [hash, bytes] of assets.bytes)
        if (missing.has(hash))
          yield* Result.await(uploads.putAsset(principal, installed.id, session.id, hash, bytes));

      const mapName = built.metadata.debug?.source_maps["worker.js"];

      const metadata = {
        ...checked.data,
        assets: { ...checked.data.assets, upload_session: session.id },
        ...(sourceRevision && { source: sourceRevision }),
      };

      const modules = [
        { name: "worker.js", type: "esm" as const, bytes: encoder.encode(built.worker) },
        ...(mapName
          ? [{ name: mapName, type: "sourcemap" as const, bytes: encoder.encode(built.map) }]
          : []),
        // Files with the same map share its module.
        ...[...new Map(browserMaps.map((map) => [map.name, map.bytes]))].map(([name, bytes]) => ({
          name,
          type: "sourcemap" as const,
          bytes,
        })),
      ];

      // Publishing checks again, under the app's lock, that the app was not
      // deployed while the template was building, and saves the template's
      // secrets in the same step.
      const published = await uploads.publish(
        principal,
        installed.id,
        metadata,
        documented.documentation,
        modules,
        crypto.randomUUID(),
        {
          firstDeployment: true,
          ...(required.length > 0 && {
            secrets: await secrets.encrypt(installed, input.secrets),
          }),
        },
      );

      if (
        published.isErr() &&
        published.error instanceof InvalidOperation &&
        published.error.message === appAlreadyDeployed
      )
        return yield* nameTaken();

      const deployment = yield* published;

      const notes: string[] = [];

      // Recorded once the deployment was accepted, so a rejected install
      // keeps offering Install in the catalog and leaves the app's description.
      const recorded = await apps.recordTemplateInstall(installed.id, deployment.id, {
        id: template.id,
        commit: template.commit,
        description: description.value,
      });

      if (recorded.isErr())
        notes.push("The catalog could not record this install and still offers the template.");

      // Granted only once this install owns the app's first deployment, so a
      // rejected install leaves permissions unchanged. The app is installed by
      // then: a grant that fails stays requested for the owner to allow.
      if (consented)
        for (const target of ["backend", "browser"] as const)
          if (declared[target].length > 0) {
            const granted = await network.change(principal, installed.id, {
              target,
              action: "allow",
              origins: declared[target],
            });

            if (granted.isErr())
              notes.push(`Network access could not be allowed yet: ${granted.error.message}`);
          }

      const { requested } = yield* Result.await(network.read(principal, installed.id));

      return Result.ok(
        contract.templateInstall.parse({
          app: { ...installed, ...(recorded.isOk() ? recorded.value : undefined) },
          deployment,
          source: sourceRevision,
          warnings: [...built.warnings, ...documented.warnings, ...notes],
          requestedNetwork:
            requested && (requested.backend.length > 0 || requested.browser.length > 0)
              ? requested
              : undefined,
        }),
      );
    }),
});

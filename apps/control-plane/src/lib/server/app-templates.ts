import {
  appDeclaration,
  appNamePlaceholder,
  appDescriptionLength,
  appTemplate,
  appTemplateCatalog,
  catalogTemplateId,
  createAppInput,
  githubTemplateId,
} from "@platform/contracts";
import { Result } from "better-result";
import { parseJsonc } from "@platform/contracts/jsonc";
import { parse } from "yaml";
import { z } from "zod";
import type { Principal } from "./identity.ts";
import type { Configuration } from "./config.ts";
import { InvalidOperation } from "./errors.ts";
import {
  github,
  latestRelease,
  repositorySources,
  templatesUnavailable,
} from "./github-templates.ts";
import { iconPaths, maxIconBytes } from "./app-icons.ts";
import { appUrl } from "./apps.ts";
import { declaredAssets, declaredSecrets } from "./template-project.ts";
import { readBody } from "./upload-body.ts";
import { widefleetCli } from "../cli-command.ts";

const maxWranglerBytes = 1024 * 1024;

const repository = "https://github.com/widefleet/widefleet/tree/main/templates";

const files = "https://raw.githubusercontent.com/widefleet/widefleet/main/templates";

const cli = (principal: Principal, configuration: Pick<Configuration, "PLATFORM_URL">) =>
  widefleetCli(configuration.PLATFORM_URL, principal.application.organizationId);

/** The prompt that lets a person's agent build an app of their own for this organization. */
export const createAppPrompt = (
  principal: Principal,
  configuration: Pick<Configuration, "PLATFORM_URL">,
) =>
  `Help me create an app on Widefleet. Ask what it should do. Read https://widefleet.com/SKILL.md. Use ${cli(principal, configuration)} for this installation and organization. Check existing apps and templates, then build, test and deploy the app and help me complete its setup.`;

/** A template file that is there but cannot be used, which its author has to correct. */
class UnreadableFile extends Error {}

const readable = <T>(file: string, read: () => T) => {
  try {
    return read();
  } catch (cause) {
    throw new UnreadableFile(file, { cause });
  }
};

const templateDocument = (text: string, id: string) => {
  const parts = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/u.exec(text);

  if (!parts) throw new Error(`Missing frontmatter in ${id}/template.md`);

  return {
    metadata: appTemplate
      .pick({ name: true, description: true, secretHelp: true })
      // Templates on main can gain fields before an installation upgrades.
      .strip()
      .parse(parse(parts[1] ?? "")),
    markdown: parts[2] ?? "",
  };
};

/** Where GitHub serves a template's files, and the page that shows them. */
interface TemplateLocation {
  id: string;
  files: string;
  source: string;
}

const catalogLocation = (id: string): TemplateLocation => ({
  id,
  files: `${files}/${id}`,
  source: `${repository}/${id}`,
});

const repositoryLocation = (configuration: Pick<Configuration, "GITHUB_TOKEN">, id: string) =>
  Result.gen(async function* () {
    const release = yield* Result.await(latestRelease(configuration, id));

    return Result.ok({
      id: release.id,
      files: `https://raw.githubusercontent.com/${release.repository}/${release.commit}`,
      source: `https://github.com/${release.repository}/tree/${encodeURIComponent(release.tag)}`,
    });
  });

/** A template's name as an app's, of at most `length` characters. */
export const templateAppName = (id: string, length = 48) => {
  const name = (id.split("/").at(-1) ?? "").toLowerCase().replaceAll(/[^a-z0-9]+/g, "-");
  const slug = name.replace(/^-/, "").slice(0, length).replace(/-$/, "");

  // A repository name can start with a digit or be reserved, which an app's cannot.
  return createAppInput.shape.slug.safeParse(slug).success
    ? slug
    : `app-${slug}`.slice(0, length).replace(/-$/, "");
};

const loadTemplate = async ({ id, files, source }: TemplateLocation) => {
  const response = await fetch(`${files}/template.md`, {
    signal: AbortSignal.timeout(10_000),
  });

  if (response.status === 404) return null;

  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
  const text = await response.text();
  const { metadata, markdown } = readable("template.md", () => templateDocument(text, id));

  return { id, ...metadata, source, markdown };
};

/** The description an app installed from these template files starts with. */
export const templateDescription = (files: Readonly<Record<string, Uint8Array>>) => {
  const document = files["template.md"];

  if (!document) throw new Error("Missing template.md");

  return templateDocument(new TextDecoder().decode(document), "the template")
    .metadata.description.trim()
    .slice(0, appDescriptionLength);
};

// The origins a template declares in widefleet.jsonc, which an install grants.
const loadNetwork = async ({ files }: TemplateLocation) => {
  const response = await fetch(`${files}/widefleet.jsonc`, {
    signal: AbortSignal.timeout(10_000),
  });

  if (response.status === 404) return undefined;

  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
  const text = await response.text();

  const { network } = readable("widefleet.jsonc", () => appDeclaration.parse(parseJsonc(text)));

  return network && { backend: network.backend, browser: network.browser };
};

// The secrets a template's Wrangler file requires, which an install provides.
const loadRequiredSecrets = async ({ files }: TemplateLocation) => {
  // The installer's precedence for the Wrangler file.
  for (const file of ["wrangler.jsonc", "wrangler.json"]) {
    const response = await fetch(`${files}/${file}`, { signal: AbortSignal.timeout(10_000) });

    if (response.ok) return declaredSecrets(await response.text());
    await response.body?.cancel();

    if (response.status !== 404) throw new Error(`GitHub returned HTTP ${response.status}`);
  }

  return [];
};

export const templateCatalog = (
  principal: Principal,
  configuration: Pick<Configuration, "PLATFORM_URL" | "GITHUB_TOKEN">,
  installed: ReadonlyMap<string, { id: string }>,
  search = "",
) =>
  Result.tryPromise({
    try: async () => {
      const entries = await github(
        configuration,
        "widefleet/widefleet/contents/templates?ref=main",
        z.array(z.object({ name: z.string(), type: z.string() })),
      );

      if (!entries) throw new Error("GitHub has no template directory");

      const templates = await Promise.all(
        entries.flatMap((entry) =>
          entry.type === "dir" && catalogTemplateId.safeParse(entry.name).success
            ? [loadTemplate(catalogLocation(entry.name))]
            : [],
        ),
      );

      const term = search.trim().toLowerCase();

      return appTemplateCatalog.parse({
        templates: templates.flatMap((template) =>
          template && `${template.name} ${template.description}`.toLowerCase().includes(term)
            ? [
                {
                  id: template.id,
                  name: template.name,
                  description: template.description,
                  installedAppId: installed.get(template.id)?.id ?? null,
                },
              ]
            : [],
        ),
        createPrompt: createAppPrompt(principal, configuration),
      });
    },
    catch: templatesUnavailable,
  });

// Instructions name the app's host with this placeholder, as a provider's
// redirect URI needs it before the app is installed.
const appHostPlaceholder = "YOUR-APP-HOST";

/**
 * A template whose instructions name the installed app's host, or the host an
 * install under the template's name gets. While that name is taken, the host
 * starts with a placeholder for the name the install uses instead.
 */
export const readTemplate = <E>(
  principal: Principal,
  configuration: Pick<Configuration, "PLATFORM_URL" | "APP_HTTPS_PORT" | "GITHUB_TOKEN">,
  templateId: string,
  installable: boolean,
  installed: ReadonlyMap<string, { id: string; hostname: string }>,
  newApp: (
    templateId: string,
  ) => Promise<Result<{ name: string; hostname: string; taken: boolean }, E>>,
) =>
  Result.gen(async function* () {
    const location = githubTemplateId.safeParse(templateId).success
      ? yield* Result.await(repositoryLocation(configuration, templateId))
      : catalogLocation(templateId);

    const { id } = location;

    const template = yield* Result.await(
      Result.tryPromise({
        try: async () => {
          const [template, network, requiredSecrets] = await Promise.all([
            loadTemplate(location),
            loadNetwork(location),
            loadRequiredSecrets(location),
          ]);

          return template && { ...template, network, requiredSecrets };
        },
        catch: (cause) =>
          cause instanceof UnreadableFile
            ? new InvalidOperation({
                code: "BAD_REQUEST",
                message: `The template's ${cause.message} is not valid`,
              })
            : templatesUnavailable(cause),
      }),
    );

    if (!template)
      return yield* new InvalidOperation({
        code: "NOT_FOUND",
        message: githubTemplateId.safeParse(id).success
          ? "The repository has no template.md that describes the app"
          : "App template not found",
      });

    const install = installed.get(id);
    // A renamed repository's app takes the name GitHub gives it now.
    const app = yield* Result.await(newApp(id));
    const nameTaken = !install && app.taken;

    const host = new URL(appUrl(install?.hostname ?? app.hostname, configuration.APP_HTTPS_PORT))
      .host;

    // A host name starts with the app's name.
    const appHost = nameTaken ? `${appNamePlaceholder}${host.slice(app.name.length)}` : host;

    const withHost = (text: string) => text.replaceAll(appHostPlaceholder, appHost);

    return Result.ok(
      appTemplate.parse({
        ...template,
        appName: app.name,
        markdown: withHost(template.markdown),
        secretHelp:
          template.secretHelp &&
          Object.fromEntries(
            Object.entries(template.secretHelp).map(([name, help]) => [name, withHost(help)]),
          ),
        appHost,
        nameTaken,
        prompt: `Set up the ${template.name} app on Widefleet. Read https://widefleet.com/SKILL.md, then run ${cli(principal, configuration)} catalog templates show ${id} and follow its template instructions. Reuse a suitable existing app where possible. Help me finish setup and report its URL and any steps that still need my attention.`,
        installable,
        installedAppId: install?.id ?? null,
      }),
    );
  });

const raw = "https://raw.githubusercontent.com/widefleet/widefleet";

/**
 * A template's tracked files at the current commit, by path relative to its
 * directory, with the files Git marks executable. Static assets can be
 * binary, so files are bytes.
 */
const catalogSources = (configuration: Pick<Configuration, "GITHUB_TOKEN">, id: string) =>
  Result.gen(async function* () {
    const tree = yield* Result.await(
      Result.tryPromise({
        try: async () => {
          const head = await github(
            configuration,
            "widefleet/widefleet/commits/main",
            z.object({ sha: z.string() }),
          );

          const listing =
            head &&
            (await github(
              configuration,
              `widefleet/widefleet/git/trees/${head.sha}?recursive=1`,
              z.object({
                truncated: z.boolean().optional(),
                tree: z.array(z.object({ path: z.string(), type: z.string(), mode: z.string() })),
              }),
            ));

          if (!listing) throw new Error("GitHub has no template sources");

          if (listing.truncated) throw new Error("GitHub truncated the repository tree");

          return { commit: head.sha, entries: listing.tree };
        },
        catch: templatesUnavailable,
      }),
    );

    const prefix = `templates/${id}/`;

    const entries = tree.entries.flatMap((entry) =>
      entry.path.startsWith(prefix) && entry.type !== "tree"
        ? [{ ...entry, path: entry.path.slice(prefix.length) }]
        : [],
    );

    if (!entries.some((entry) => entry.path === "template.md" && entry.type === "blob"))
      return yield* new InvalidOperation({ code: "NOT_FOUND", message: "App template not found" });

    // An installed app's repository holds regular files only.
    const unsupported = entries.find(
      (entry) => entry.type !== "blob" || !["100644", "100755"].includes(entry.mode),
    );

    if (unsupported)
      return yield* new InvalidOperation({
        code: "BAD_REQUEST",
        message: `The template contains ${unsupported.path}, which is not a regular file`,
      });

    const files = yield* Result.await(
      Result.tryPromise({
        try: async () =>
          Object.fromEntries(
            await Promise.all(
              entries.map(async ({ path }) => {
                // Paths can hold characters a URL reads as syntax, such as `#` or `?`.
                const encoded = `${prefix}${path}`.split("/").map(encodeURIComponent).join("/");

                const response = await fetch(`${raw}/${tree.commit}/${encoded}`, {
                  signal: AbortSignal.timeout(10_000),
                });

                if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);

                return [path, new Uint8Array(await response.arrayBuffer())] as const;
              }),
            ),
          ),
        catch: templatesUnavailable,
      }),
    );

    return Result.ok({
      id,
      origin: `templates/${id} at widefleet/widefleet`,
      commit: tree.commit,
      files,
      executable: new Set(
        entries.flatMap((entry) => (entry.mode === "100755" ? [entry.path] : [])),
      ),
    });
  });

/**
 * What an install deploys: a catalog template's sources, which the app builder
 * builds, or a repository's with the finished build of its latest release.
 */
export const templateSources = (configuration: Pick<Configuration, "GITHUB_TOKEN">, id: string) =>
  Result.gen(async function* () {
    if (githubTemplateId.safeParse(id).success)
      return Result.ok(yield* Result.await(repositorySources(configuration, id)));

    const template = yield* Result.await(catalogSources(configuration, id));

    return Result.ok({ ...template, build: undefined });
  });

/**
 * A template's favicon from the static assets on the main branch, for the
 * catalog. It is read as a deployed app's icon would be, by its root path.
 */
export const readTemplateIcon = (id: string) =>
  Result.gen(async function* () {
    const missing = () =>
      new InvalidOperation({ code: "NOT_FOUND", message: "Template icon not found" });

    // A file above the limit is unusable, so it stops downloading at the limit.
    const read = (path: string, limit: number) =>
      Result.tryPromise({
        try: async () => {
          const response = await fetch(`${files}/${id}/${path}`, {
            signal: AbortSignal.timeout(10_000),
          });

          if (response.ok) return (await readBody(response, limit)).unwrapOr(null);
          await response.body?.cancel();

          if (response.status === 404) return null;

          throw new Error(`GitHub returned HTTP ${response.status}`);
        },
        catch: templatesUnavailable,
      });

    // The installer's precedence for the Wrangler file.
    const wrangler =
      (yield* Result.await(read("wrangler.jsonc", maxWranglerBytes))) ??
      (yield* Result.await(read("wrangler.json", maxWranglerBytes)));

    const assets = declaredAssets(
      wrangler ? new TextDecoder().decode(wrangler) : undefined,
    ).unwrapOr(undefined);

    if (!assets) return yield* missing();

    for (const [path, contentType] of iconPaths) {
      const bytes = yield* Result.await(read(`${assets.directory}${path}`, maxIconBytes));

      if (bytes && bytes.byteLength > 0) return Result.ok({ bytes, contentType });
    }

    return yield* missing();
  });

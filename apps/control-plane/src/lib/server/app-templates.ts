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
import { InvalidOperation, StorageUnavailable } from "./errors.ts";
import { githubHeaders, latestRelease } from "./github-templates.ts";
import type { GitFileMode } from "./git-push.ts";
import { iconPaths, maxIconBytes } from "./app-icons.ts";
import { appUrl } from "./apps.ts";
import { declaredAssets, declaredSecrets } from "./template-project.ts";
import { readBody } from "./upload-body.ts";
import { widefleetCli } from "../cli-command.ts";

const maxWranglerBytes = 1024 * 1024;

const repository = "https://github.com/widefleet/widefleet/tree/main/templates";

const directory = "https://api.github.com/repos/widefleet/widefleet/contents/templates?ref=main";

const files = "https://raw.githubusercontent.com/widefleet/widefleet/main/templates";

const cli = (principal: Principal, configuration: Pick<Configuration, "PLATFORM_URL">) =>
  widefleetCli(configuration.PLATFORM_URL, principal.application.organizationId);

/** The prompt that lets a person's agent build an app of their own for this organization. */
export const createAppPrompt = (
  principal: Principal,
  configuration: Pick<Configuration, "PLATFORM_URL">,
) =>
  `Help me create an app on Widefleet. Ask what it should do. Read https://widefleet.com/SKILL.md. Use ${cli(principal, configuration)} for this installation and organization. Check existing apps and templates, then build, test and deploy the app and help me complete its setup.`;

/** The name an app gets from its template unless the install names another one. */
export const templateAppName = (templateId: string) => {
  const repository = templateId.split("/").at(-1) ?? "";
  const words = repository.toLowerCase().match(/[a-z0-9]+/g) ?? [];

  const name = (parts: readonly string[]) =>
    createAppInput.shape.slug.safeParse(parts.join("-").slice(0, 48).replace(/-$/, ""));

  // A repository's name can start with a digit or be reserved, which an app's cannot.
  return name(words).data ?? name(["app", ...words]).data ?? "app";
};

/** A template file that its author has to correct. */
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

const loadTemplate = async (id: string, files: string, source: string) => {
  const response = await fetch(`${files}/template.md`, {
    signal: AbortSignal.timeout(10_000),
  });

  if (response.status === 404) return null;

  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
  const text = await response.text();
  const { metadata, markdown } = readable("template.md", () => templateDocument(text, id));

  return { id, ...metadata, source, markdown };
};

const loadCatalogTemplate = (id: string) =>
  loadTemplate(id, `${files}/${id}`, `${repository}/${id}`);

/** The description an app installed from these template files starts with. */
export const templateDescription = (files: Readonly<Record<string, Uint8Array>>) => {
  const document = files["template.md"];

  if (!document) return undefined;

  return templateDocument(new TextDecoder().decode(document), "the template")
    .metadata.description.trim()
    .slice(0, appDescriptionLength);
};

// The origins a template declares in widefleet.jsonc, which an install grants.
const loadNetwork = async (files: string) => {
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
const loadRequiredSecrets = async (files: string) => {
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
      const headers = new Headers({
        accept: "application/vnd.github+json",
        "user-agent": "Widefleet",
      });

      if (configuration.GITHUB_TOKEN)
        headers.set("authorization", `Bearer ${configuration.GITHUB_TOKEN}`);

      const response = await fetch(directory, {
        headers,
        signal: AbortSignal.timeout(10_000),
      });

      if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);

      const entries = z
        .array(z.object({ name: z.string(), type: z.string() }))
        .parse(await response.json());

      const templates = await Promise.all(
        entries.flatMap((entry) =>
          entry.type === "dir" && catalogTemplateId.safeParse(entry.name).success
            ? [loadCatalogTemplate(entry.name)]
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
    catch: (cause) =>
      new StorageUnavailable({ message: "App templates are unavailable. Try again later.", cause }),
  });

// Instructions name the app's host with this placeholder, as a provider's
// redirect URI needs it before the app is installed.
const appHostPlaceholder = "YOUR-APP-HOST";

/**
 * A template whose instructions name the installed app's host, or the host an
 * install under the template's name gets. While that name is taken, the host
 * starts with a placeholder for the name the install uses instead.
 */
export const readTemplate = (
  principal: Principal,
  configuration: Pick<Configuration, "PLATFORM_URL" | "APP_HTTPS_PORT" | "GITHUB_TOKEN">,
  templateId: string,
  installable: boolean,
  installed: ReadonlyMap<string, { id: string; hostname: string }>,
  newApp: { name: string; hostname: string; taken: boolean },
) =>
  Result.gen(async function* () {
    const release = githubTemplateId.safeParse(templateId).success
      ? yield* Result.await(latestRelease(configuration, templateId))
      : undefined;

    const id = release?.id ?? templateId;
    const location = release?.files ?? `${files}/${id}`;

    const template = yield* Result.await(
      Result.tryPromise({
        try: async () => {
          const [template, network, requiredSecrets] = await Promise.all([
            release ? loadTemplate(id, location, release.page) : loadCatalogTemplate(id),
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
            : new StorageUnavailable({
                message: "App templates are unavailable. Try again later.",
                cause,
              }),
      }),
    );

    if (!template)
      return yield* new InvalidOperation({
        code: "NOT_FOUND",
        message: release
          ? `${release.repository} has no template.md that describes the app`
          : "App template not found",
      });

    const install = installed.get(id);
    const nameTaken = !install && newApp.taken;

    const host = new URL(appUrl(install?.hostname ?? newApp.hostname, configuration.APP_HTTPS_PORT))
      .host;

    // A host name starts with the app's name.
    const appHost = nameTaken ? `${appNamePlaceholder}${host.slice(newApp.name.length)}` : host;

    const withHost = (text: string) => text.replaceAll(appHostPlaceholder, appHost);

    return Result.ok(
      appTemplate.parse({
        ...template,
        appName: newApp.name,
        markdown: withHost(template.markdown),
        secretHelp:
          template.secretHelp &&
          Object.fromEntries(
            Object.entries(template.secretHelp).map(([name, help]) => [name, withHost(help)]),
          ),
        appHost,
        nameTaken,
        prompt: `Set up the ${template.name} app on Widefleet. Read https://widefleet.com/SKILL.md, then run ${cli(principal, configuration)} catalog templates show ${id} and follow its template instructions. Reuse a suitable existing app where possible. Help me finish setup and report its URL and any steps that still need my attention.`,
        // Only the catalog's templates need the installation's builder.
        installable: installable || release !== undefined,
        installedAppId: install?.id ?? null,
      }),
    );
  });

const api = "https://api.github.com/repos/widefleet/widefleet";

const raw = "https://raw.githubusercontent.com/widefleet/widefleet";

const github = async <T>(url: string, schema: z.ZodType<T>, headers: Headers) => {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });

  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);

  return schema.parse(await response.json());
};

/**
 * A catalog template's tracked files at the current commit, by path relative
 * to its directory, with their Git modes. Static assets can be binary, so
 * files are bytes.
 */
export const templateSources = (configuration: Pick<Configuration, "GITHUB_TOKEN">, id: string) =>
  Result.gen(async function* () {
    const headers = githubHeaders(configuration);

    const tree = yield* Result.await(
      Result.tryPromise({
        try: async () => {
          const { sha } = await github(
            `${api}/commits/main`,
            z.object({ sha: z.string() }),
            headers,
          );

          const listing = await github(
            `${api}/git/trees/${sha}?recursive=1`,
            z.object({
              truncated: z.boolean().optional(),
              tree: z.array(z.object({ path: z.string(), type: z.string(), mode: z.string() })),
            }),
            headers,
          );

          if (listing.truncated) throw new Error("GitHub truncated the repository tree");

          return { commit: sha, entries: listing.tree };
        },
        catch: (cause) =>
          new StorageUnavailable({
            message: "App templates are unavailable. Try again later.",
            cause,
          }),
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
        catch: (cause) =>
          new StorageUnavailable({
            message: "App templates are unavailable. Try again later.",
            cause,
          }),
      }),
    );

    return Result.ok({
      id,
      origin: `templates/${id} at widefleet/widefleet`,
      commit: tree.commit,
      files,
      modes: new Map<string, GitFileMode>(
        entries.map((entry) => [entry.path, entry.mode === "100755" ? "100755" : "100644"]),
      ),
      // The app builder builds it.
      build: undefined,
    });
  });

/**
 * A template's favicon from the static assets on the main branch, for the
 * catalog. It is read as a deployed app's icon would be, by its root path.
 */
export const readTemplateIcon = (id: string) =>
  Result.gen(async function* () {
    const missing = () =>
      new InvalidOperation({ code: "NOT_FOUND", message: "Template icon not found" });

    const unavailable = (cause: unknown) =>
      new StorageUnavailable({ message: "App templates are unavailable. Try again later.", cause });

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
        catch: unavailable,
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

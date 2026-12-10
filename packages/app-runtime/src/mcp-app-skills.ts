import {
  DIRECTORY_MIME_TYPE,
  memorySkillFiles,
  SkillsExtension,
  type Skill,
  type SkillCatalog,
  type SkillSource,
} from "@modelcontextprotocol/server/ext/skills";
import {
  hasAppAccess,
  userConnectionEntrypoint,
  type appSkills,
  type mcpClaims,
} from "@platform/contracts";
import type { z } from "zod";
import { authHostname } from "@platform/auth-proxy/publication";
import { readAppSkills } from "./catalog.ts";
import { servingApp } from "./hosts.ts";
import { serviceRoute } from "./mcp-authorization.ts";
import { readServiceIndex } from "./service-index.ts";
import type { PlatformSkills } from "./mcp-skills.ts";
import type { ParentEnvironment, PublishedApp } from "./types.ts";

type Claims = z.infer<typeof mcpClaims>;

type Files = z.infer<typeof appSkills>["files"];

// An app's skills are served at skill://<hostname>/<skill>/<file>. Hostnames
// always contain a dot; the names of Widefleet's own skills cannot.
const appSkillUri = /^skill:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)\/(.+)$/;

const platformSkillUri = /^skill:\/\/(.+)$/;

// Artifacts never change, so a catalog built for one stays valid. The bound
// keeps an isolate that serves many apps from holding all of them.
const catalogs = new Map<string, Promise<SkillCatalog | null>>();

const maximumCatalogs = 64;

// Apps one page of the skills tool lists: 16 skills each with descriptions of up
// to 1,024 characters of any script stay within one tool result.
const toolAppsPerPage = 8;

// Index reads one skills listing may take while the index is rebuilt.
const rebuildSteps = 5;

// What clients receive a file as, by its extension.
const mimeTypes = new Map([
  ["md", "text/markdown"],
  ["markdown", "text/markdown"],
  ["json", "application/json"],
  ["csv", "text/csv"],
  ["yaml", "application/yaml"],
  ["yml", "application/yaml"],
  ["xml", "application/xml"],
  ["html", "text/html"],
  ["svg", "image/svg+xml"],
]);

const mimeType = (uri: string) =>
  mimeTypes.get(/\.([a-z0-9]+)$/iu.exec(uri)?.[1]?.toLowerCase() ?? "") ?? "text/plain";

const appCatalog = (app: PublishedApp, files: Files) => {
  const key = `${app.id}/${app.hostname}`;
  let catalog = catalogs.get(key);

  if (!catalog) {
    // Publishing checked the skills; a catalog that no longer loads serves none.
    catalog = SkillsExtension.load(memorySkillFiles(files), {
      strict: true,
      prefix: app.hostname,
    }).catch(() => null);

    if (catalogs.size >= maximumCatalogs) catalogs.delete(catalogs.keys().next().value ?? "");
    catalogs.set(key, catalog);
  }

  return catalog;
};

/**
 * The skills of the app at a hostname, from the artifact it serves now, when
 * the caller may use the app. Missing and forbidden apps look the same.
 */
export const permittedAppSkills = async (
  environment: ParentEnvironment,
  claims: Claims,
  hostname: string,
) => {
  // Any name a caller passes, such as a hostname to search, that cannot name an app has no skills.
  if (!authHostname.safeParse(hostname).success) return null;
  const route = await serviceRoute(environment, hostname);

  if (
    !route ||
    route.organizationId !== claims.mcp.organizationId ||
    !hasAppAccess(route.access.groups, claims.mcp.identity.groups)
  )
    return null;

  const app = await servingApp(environment, hostname, {
    appId: route.appId,
    organizationId: route.organizationId,
  });

  // Skills explain an app's API, so only apps with service entrypoints publish them.
  if (
    !app ||
    app.appId !== route.appId ||
    app.organizationId !== route.organizationId ||
    !app.metadata.entrypoints?.some((entrypoint) => entrypoint !== userConnectionEntrypoint)
  )
    return null;

  const skills = await readAppSkills(environment, app);
  const catalog = skills && (await appCatalog(app, skills.files));

  return skills && catalog ? { appId: app.appId, hostname, files: skills.files, catalog } : null;
};

type PermittedApp = NonNullable<Awaited<ReturnType<typeof permittedAppSkills>>>;

// The file an app skill URI names, if it is part of a skill the catalog serves.
const appFile = (app: PermittedApp, uri: string) => {
  const path = appSkillUri.exec(uri)?.[2];

  if (
    path === undefined ||
    !app.catalog.entries.some(
      (entry) => Array.isArray(entry.resources) && entry.resources.some((file) => file.uri === uri),
    )
  )
    return undefined;

  return app.files[path];
};

// A listed skill; its files come with the skill when it is read, so a listing
// of many apps stays within one tool result.
const listed = (skill: Skill, hostname?: string) => ({
  ...(hostname && { hostname }),
  name: skill.frontmatter.name,
  description: skill.frontmatter.description,
  uri: skill.uri,
});

const summary = (skill: Skill, hostname?: string) => ({
  ...listed(skill, hostname),
  files: Array.isArray(skill.resources) ? skill.resources.map((file) => file.uri) : [],
});

/** Reads and lists Widefleet's skills and the skills of the apps a caller may use. */
export const mcpSkills = (
  environment: ParentEnvironment,
  claims: Claims,
  platform: PlatformSkills,
) => {
  const apps = new Map<string, Promise<PermittedApp | null>>();

  // One request reads each app at most once.
  const app = (hostname: string) => {
    let permitted = apps.get(hostname);

    if (!permitted) {
      permitted = permittedAppSkills(environment, claims, hostname);
      apps.set(hostname, permitted);
    }

    return permitted;
  };

  // Hostnames of apps whose serving artifacts publish skills, by the index; each
  // is checked again when read. While the index is rebuilt, each read advances
  // the rebuild, so a listing reads a few steps before it reports a partial list.
  const indexed = async () => {
    let index = await readServiceIndex(environment, claims.mcp.organizationId);

    for (let step = 1; !index.complete && step < rebuildSteps; step++)
      index = await readServiceIndex(environment, claims.mcp.organizationId);

    return {
      complete: index.complete,
      hostnames: Object.entries(index.services)
        .filter(
          ([, service]) =>
            service.skills.length &&
            hasAppAccess(service.access.groups, claims.mcp.identity.groups),
        )
        .map(([hostname]) => hostname)
        .toSorted((left, right) => left.localeCompare(right, "en")),
    };
  };

  let listing: ReturnType<typeof indexed> | undefined;

  const hostnames = () => (listing ??= indexed());

  const appEntries = async (names: string[]) =>
    (await Promise.all(names.map(app))).flatMap((permitted) =>
      permitted ? permitted.catalog.entries : [],
    );

  const get = async (uri: string) => {
    const hostname = appSkillUri.exec(uri)?.[1];

    if (hostname === undefined)
      return (await platform.catalog()).entries.find((entry) => entry.uri === uri);

    return (await app(hostname))?.catalog.entries.find((entry) => entry.uri === uri);
  };

  const read = async (uri: string) => {
    const hostname = appSkillUri.exec(uri)?.[1];

    if (hostname !== undefined) {
      const permitted = await app(hostname);

      return permitted ? appFile(permitted, uri) : undefined;
    }

    const path = platformSkillUri.exec(uri)?.[1];
    const served = (await platform.catalog()).entries.some((entry) => entry.uri === uri);

    return served && path !== undefined ? platform.files[path] : undefined;
  };

  // A page lists the skills of this many apps, so each page reads a bounded number of objects.
  const appsPerPage = 8;

  const rebuilding = "rebuilding:";

  // The files under a skill folder, or one of its subfolders, as the folder's direct children.
  const directory = (uri: string, prefix: string, files: Record<string, string>) => {
    if (!uri.startsWith(prefix)) return undefined;
    const path = uri.slice(prefix.length).replace(/\/$/u, "");

    if (!path) return undefined;
    const children = new Map<string, boolean>();

    for (const file of Object.keys(files)) {
      if (!file.startsWith(`${path}/`)) continue;
      const [child = "", ...rest] = file.slice(path.length + 1).split("/");

      children.set(child, rest.length > 0);
    }

    if (!children.size) return undefined;

    return {
      resources: [...children]
        .toSorted(([left], [right]) => left.localeCompare(right, "en"))
        .map(([name, folder]) => ({
          uri: `${prefix}${path}/${name}`,
          name,
          mimeType: folder ? DIRECTORY_MIME_TYPE : mimeType(name),
        })),
    };
  };

  const source: SkillSource = {
    async list({ cursor }) {
      const own = cursor === undefined ? (await platform.catalog()).entries : [];
      const { complete, hostnames: names } = await hostnames();

      // While the index is rebuilt, app skills wait, so a later page cannot miss an
      // app the rebuild places before it. Each page advances the rebuild and has its
      // own cursor, which clients that stop on a repeated cursor keep following.
      // A cursor during the rebuild keeps the last app listed before it, if any.
      const rebuild = cursor?.startsWith(rebuilding)
        ? /^rebuilding:(\d+)(>.*)?$/u.exec(cursor)
        : null;

      const position = rebuild ? rebuild[2] : cursor;

      if (!complete)
        return {
          skills: [...own],
          nextCursor: `${rebuilding}${Number(rebuild?.[1] ?? 0) + 1}${position ?? ""}`,
        };

      // The cursor names the last app listed, so apps added or removed meanwhile
      // neither repeat nor skip one.
      const after = position?.startsWith(">") ? position.slice(1) : undefined;

      const page = names
        .filter((name) => after === undefined || name.localeCompare(after, "en") > 0)
        .slice(0, appsPerPage);

      const last = page.at(-1);

      return {
        skills: [...own, ...(await appEntries(page))],
        ...(last !== undefined && last !== names.at(-1) && { nextCursor: `>${last}` }),
      };
    },
    get,
    async read(uri) {
      const text = await read(uri);

      return text === undefined ? undefined : { text, mimeType: mimeType(uri) };
    },
    async readDirectory(uri) {
      const hostname = appSkillUri.exec(uri)?.[1];

      if (hostname === undefined) return directory(uri, "skill://", platform.files);
      const permitted = await app(hostname);

      return permitted ? directory(uri, `skill://${hostname}/`, permitted.files) : undefined;
    },
    // resources/list names Widefleet's own skills, as for clients without the Skills extension.
    async listResources() {
      return (await platform.catalog()).entries.map((skill) => ({
        uri: skill.uri,
        name: skill.frontmatter.name,
        description: skill.frontmatter.description,
        mimeType: "text/markdown",
      }));
    },
  };

  return {
    // The MCP Skills extension, for clients that load skills themselves.
    extension: () => new SkillsExtension({ source }),

    // The skills tool, for every client.
    async tool(input: {
      name?: string | undefined;
      uri?: string | undefined;
      cursor?: string | undefined;
    }) {
      if (input.uri !== undefined) {
        const content = await read(input.uri);

        if (content === undefined)
          throw new Error(
            `No skill file at ${input.uri}. List the skills, or search, to find their URIs.`,
          );

        const hostname = appSkillUri.exec(input.uri)?.[1];
        const skill = await get(input.uri);

        return {
          ...(hostname !== undefined && { hostname }),
          uri: input.uri,
          ...(skill && { files: summary(skill).files }),
          content,
        };
      }

      const own = (await platform.catalog()).entries;

      if (input.name !== undefined) {
        const skill = own.find((entry) => entry.frontmatter.name === input.name);

        if (!skill)
          throw new Error(
            `Unknown skill ${JSON.stringify(input.name)}. Available: ${own.map((entry) => entry.frontmatter.name).join(", ")}. ` +
              "Read an app's skill by its uri.",
          );

        return { ...summary(skill), content: (await read(skill.uri)) ?? "" };
      }

      // Pages of apps, so a listing of many apps stays within one tool result.
      const { complete, hostnames: names } = await hostnames();
      const after = input.cursor;

      const page = names
        .filter((name) => after === undefined || name.localeCompare(after, "en") > 0)
        .slice(0, toolAppsPerPage);

      const permitted = (await Promise.all(page.map(app))).flatMap((entry) => entry ?? []);
      const last = page.at(-1);

      return {
        // false while the service list is being rebuilt; list again to include the remaining apps.
        complete,
        ...(after === undefined && { skills: own.map((skill) => listed(skill)) }),
        appSkills: permitted.flatMap((entry) =>
          entry.catalog.entries.map((skill) => listed(skill, entry.hostname)),
        ),
        // Pass as cursor to list the following apps; null after the last.
        cursor: last !== undefined && last !== names.at(-1) ? last : null,
      };
    },
  };
};

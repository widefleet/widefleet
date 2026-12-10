import {
  memorySkillFiles,
  SkillsExtension,
  type Skill,
  type SkillCatalog,
  type SkillSource,
} from "@modelcontextprotocol/server/ext/skills";
import { hasAppAccess, type appSkills, type mcpClaims } from "@platform/contracts";
import type { z } from "zod";
import { readAppSkills } from "./catalog.ts";
import { servingApp } from "./hosts.ts";
import { serviceRoute } from "./mcp-authorization.ts";
import { readServiceIndex } from "./service-index.ts";
import type { ParentEnvironment, PublishedApp } from "./types.ts";

type Claims = z.infer<typeof mcpClaims>;

type Files = z.infer<typeof appSkills>["files"];

/** Widefleet's own skills, which the runtime build embeds. */
export interface PlatformSkills {
  catalog: () => Promise<SkillCatalog>;
  files: Record<string, string>;
}

// An app's skills are served at skill://<hostname>/<skill>/<file>. Hostnames
// always contain a dot; the names of Widefleet's own skills cannot.
const appSkillUri = /^skill:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)\/(.+)$/;

const platformSkillUri = /^skill:\/\/(.+)$/;

// Artifacts never change, so a catalog built for one stays valid. The bound
// keeps an isolate that serves many apps from holding all of them.
const catalogs = new Map<string, Promise<SkillCatalog | null>>();

const maximumCatalogs = 64;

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
    !app.metadata.entrypoints?.length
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

const summary = (skill: Skill, hostname?: string) => ({
  ...(hostname && { hostname }),
  name: skill.frontmatter.name,
  description: skill.frontmatter.description,
  uri: skill.uri,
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

  // Hostnames of apps whose serving artifacts publish skills, by the index; each is checked again when read.
  const hostnames = async () => {
    const { services } = await readServiceIndex(environment, claims.mcp.organizationId);

    return Object.entries(services)
      .filter(
        ([, service]) =>
          service.skills.length && hasAppAccess(service.access.groups, claims.mcp.identity.groups),
      )
      .map(([hostname]) => hostname)
      .toSorted((left, right) => left.localeCompare(right, "en"));
  };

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

  const source: SkillSource = {
    async list({ cursor }) {
      const offset = cursor === undefined ? 0 : Number(cursor);

      if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid cursor");
      const names = await hostnames();
      const page = names.slice(offset, offset + appsPerPage);
      const next = offset + page.length;

      return {
        skills: [
          ...(offset === 0 ? (await platform.catalog()).entries : []),
          ...(await appEntries(page)),
        ],
        ...(next < names.length && { nextCursor: String(next) }),
      };
    },
    get,
    async read(uri) {
      const text = await read(uri);

      return text === undefined ? undefined : { text, mimeType: "text/markdown" };
    },
  };

  return {
    // The MCP Skills extension, for clients that load skills themselves.
    extension: () => new SkillsExtension({ source }),

    // The skills tool, for every client.
    async tool(input: { name?: string | undefined; uri?: string | undefined }) {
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

      const permitted = (await Promise.all((await hostnames()).map(app))).flatMap(
        (entry) => entry ?? [],
      );

      return {
        skills: own.map((skill) => summary(skill)),
        appSkills: permitted.flatMap((entry) =>
          entry.catalog.entries.map((skill) => summary(skill, entry.hostname)),
        ),
      };
    },
  };
};

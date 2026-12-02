import {
  groupLookup,
  groupLookupResult,
  groupSearch,
  groupSearchResult,
  peopleLookup,
  peopleLookupResult,
  peopleSearch,
  peopleSearchResult,
  picturePath,
} from "@platform/contracts";
import { z } from "zod";
import {
  DirectoryError,
  fieldValue,
  invalidCursor,
  memoryTokens,
  noRedirect,
  readCursor,
  releaseBody,
  type List,
  type Search,
  type TokenStore,
  writeCursor,
} from "./shared.ts";

export {
  type AccessToken,
  DirectoryError,
  readOffset,
  type Search,
  type TokenStore,
  writeCursor,
} from "./shared.ts";

export * from "./google.ts";

/** Why an organization's sign-in provider cannot list its people or groups. */
export const unavailableReason = (provider: "entra" | "google" | "oidc") =>
  provider === "oidc"
    ? "The directory is not available for this company sign-in provider."
    : "The company directory is not connected. Ask an administrator to connect it.";

// Only the list the search reads may be continued, so its token never leaves Graph.
const nextPage = (cursor: string, list: List, search: Search, url: string) => {
  const { next, total } = readCursor(cursor, list, search);

  if (!next) throw invalidCursor();
  const page = new URL(next);

  if (
    page.origin !== new URL(url).origin ||
    page.pathname !== new URL(url).pathname ||
    page.username ||
    page.password ||
    page.hash
  )
    throw invalidCursor();

  return { page, total };
};

const tokenResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
});

const graphGroups = z.object({
  value: z.array(
    z.object({
      id: z.uuid(),
      displayName: z.string().min(1).max(512),
      description: z.string().max(4096).nullable().optional(),
    }),
  ),
  "@odata.nextLink": z.string().optional(),
});

const graphUsers = z.object({
  value: z.array(
    // Configured person fields add properties of their own.
    z.looseObject({
      id: z.uuid(),
      displayName: z.string().max(512).nullable().optional(),
      mail: z.string().max(320).nullable().optional(),
      jobTitle: z.string().max(512).nullable().optional(),
      department: z.string().max(512).nullable().optional(),
    }),
  ),
  // Graph counts the matches on a search's first page only.
  "@odata.count": z.number().int().min(0).optional(),
  "@odata.nextLink": z.string().optional(),
});

const graphUserFields = ["id", "displayName", "mail", "jobTitle", "department"];

const graphGroupFields = "id,displayName,description";

const graphUsersUrl = "https://graph.microsoft.com/v1.0/users";

const graphGroupsUrl = "https://graph.microsoft.com/v1.0/groups";

// Graph accepts at most 15 values in one `in` expression.
const lookupChunk = 15;

const chunks = <T>(values: T[], size: number) =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, index) =>
    values.slice(index * size, (index + 1) * size),
  );

// Entra IDs are object IDs; other values cannot name a user or group.
const objectIds = (ids: string[]) =>
  chunks(
    ids.filter((id) => z.uuid().safeParse(id).success),
    lookupChunk,
  ).map((chunk) => `id in (${chunk.map((id) => `'${id}'`).join(",")})`);

/** A connected Entra directory: the tenant of the organization's sign-in and its client. */
export type EntraDirectory = {
  authority: string;
  tenantId: string;
  /** The provider name apps receive as each group's source. */
  label: string;
  clientId: string;
  clientSecret: string;
  /** The extra person fields, by the name apps use and the Graph property they come from. */
  fields: readonly { name: string; source: string }[];
};

/**
 * The people and groups of a connected Entra directory, read live from Microsoft Graph.
 * Every method rejects with a DirectoryError whose message explains the failure.
 */
export const createEntraDirectory = (
  directory: EntraDirectory,
  {
    request = fetch,
    tokens = memoryTokens(),
  }: { request?: typeof fetch; tokens?: TokenStore } = {},
) => {
  // Parallel lookups of one directory share a token request.
  let pendingToken: Promise<string> | undefined;

  const accessToken = async () => {
    const token = tokens.read();

    if (token && token.expiresAt > Date.now() + 30_000) return token.value;

    if (pendingToken) return pendingToken;

    pendingToken = (async () => {
      const response = await request(
        `${new URL(directory.authority).origin}/${directory.tenantId}/oauth2/v2.0/token`,
        {
          method: "POST",
          redirect: noRedirect,
          signal: AbortSignal.timeout(10_000),
          body: new URLSearchParams({
            grant_type: "client_credentials",
            client_id: directory.clientId,
            client_secret: directory.clientSecret,
            scope: "https://graph.microsoft.com/.default",
          }),
        },
      );

      if (!response.ok) {
        releaseBody(response);
        throw new DirectoryError(
          "The directory connection could not authenticate. Ask an administrator to check its credentials and consent.",
        );
      }

      const result = tokenResponse.parse(await response.json());
      const value = result.access_token;
      tokens.write({ value, expiresAt: Date.now() + result.expires_in * 1000 });

      return value;
    })();

    try {
      return await pendingToken;
    } finally {
      pendingToken = undefined;
    }
  };

  // Advanced queries ($search, or $filter with $orderby) need eventual consistency. Graph
  // v1.0 searches for names with "&" only with the current search behavior.
  // A group read with `missing` that no longer exists answers null.
  const graph = async (url: URL, permission: string, { missing = false } = {}) => {
    const response = await request(url, {
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        ConsistencyLevel: "eventual",
        Prefer: "legacySearch=false",
      },
      redirect: noRedirect,
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      releaseBody(response);

      if (missing && response.status === 404) return null;

      if (response.status === 401) tokens.write(undefined);

      // Graph rejects a person field it cannot select in a list.
      if (
        (response.status === 400 || response.status === 501) &&
        (url.pathname === new URL(graphUsersUrl).pathname ||
          url.pathname.endsWith("/microsoft.graph.user"))
      )
        throw new DirectoryError(
          "Microsoft Graph rejected the person fields. Check them in the company sign-in settings.",
        );
      throw new DirectoryError(
        response.status === 403
          ? `Directory access has not been granted. Ask an administrator to approve the ${permission} application permission.`
          : "The company directory is temporarily unavailable. Try the search again.",
      );
    }

    return z.json().parse(await response.json());
  };

  const attempt = async <T>(run: () => Promise<T>) => {
    try {
      return await run();
    } catch (cause) {
      if (cause instanceof DirectoryError) throw cause;
      throw new DirectoryError(
        "The company directory could not be queried. Try again or ask an administrator to check the connection.",
      );
    }
  };

  const group = ({
    id,
    displayName,
    description,
  }: z.infer<typeof graphGroups>["value"][number]) => ({
    id,
    name: displayName,
    description: description ?? null,
    source: directory.label,
  });

  // A configured field names a property, or one value inside it, such as an extension attribute.
  const select = [
    ...new Set([...graphUserFields, ...directory.fields.map(({ source }) => source.split(".")[0])]),
  ].join(",");

  const person = (user: z.infer<typeof graphUsers>["value"][number]) => ({
    id: user.id,
    name: user.displayName ?? user.mail ?? "",
    email: user.mail ?? null,
    jobTitle: user.jobTitle ?? null,
    department: user.department ?? null,
    picture: picturePath(user.id),
    fields: Object.fromEntries(
      directory.fields.map(({ name, source }) => {
        const [property = "", inner] = source.split(".");
        const value = user[property];

        return [
          name,
          fieldValue.parse(
            inner === undefined
              ? value
              : z.record(z.string(), z.json()).safeParse(value).data?.[inner],
          ),
        ];
      }),
    ),
  });

  return {
    groups: {
      search: (input: z.input<typeof groupSearch>) =>
        attempt(async () => {
          const query = groupSearch.parse(input);
          let url = new URL(graphGroupsUrl);

          if (query.cursor)
            ({ page: url } = nextPage(query.cursor, "groups", query, graphGroupsUrl));
          else {
            url.searchParams.set("$select", graphGroupFields);
            url.searchParams.set("$top", String(query.limit));
            url.searchParams.set("$orderby", "displayName");
            url.searchParams.set("$count", "true");

            if (query.query)
              // Quote one search expression; the query admits no quotes of its own.
              url.searchParams.set("$search", `"displayName:${query.query}"`);
          }

          const result = graphGroups.parse(await graph(url, "GroupMember.Read.All"));
          const next = result["@odata.nextLink"];

          return groupSearchResult.parse({
            groups: result.value.map(group),
            cursor: next ? writeCursor("groups", query, { next }) : null,
          });
        }),
      lookup: (input: z.input<typeof groupLookup>) =>
        attempt(async () => {
          const ids = [...new Set(groupLookup.parse(input).ids)];

          const pages = await Promise.all(
            objectIds(ids).map(async (filter) => {
              const url = new URL(graphGroupsUrl);
              url.searchParams.set("$filter", filter);
              url.searchParams.set("$select", graphGroupFields);

              return graphGroups.parse(await graph(url, "GroupMember.Read.All")).value;
            }),
          );

          const found = new Map(
            pages.flat().map((entry) => [entry.id.toLowerCase(), group(entry)]),
          );

          return groupLookupResult.parse({
            groups: ids.flatMap((id) => found.get(id.toLowerCase()) ?? []),
          });
        }),
    },
    people: {
      search: (input: z.input<typeof peopleSearch>) =>
        attempt(async () => {
          const query = peopleSearch.parse(input);
          const none = peopleSearchResult.parse({ people: [], cursor: null, total: 0 });

          // Entra names a group by its object ID; no other value names a group with members.
          if (query.group !== undefined && !z.uuid().safeParse(query.group).success) return none;

          // Graph lists a group's direct and nested members, as access admits them.
          const list =
            query.group === undefined
              ? graphUsersUrl
              : `${graphGroupsUrl}/${query.group}/transitiveMembers/microsoft.graph.user`;

          let url = new URL(list);
          let total: number | undefined;

          if (query.cursor) ({ page: url, total } = nextPage(query.cursor, "people", query, list));
          else {
            url.searchParams.set("$filter", "accountEnabled eq true");
            url.searchParams.set("$select", select);
            url.searchParams.set("$top", String(query.limit));
            url.searchParams.set("$orderby", "displayName");
            url.searchParams.set("$count", "true");

            if (query.query)
              // Quoted expressions; the query admits no quotes of its own.
              url.searchParams.set(
                "$search",
                `"displayName:${query.query}" OR "mail:${query.query}"`,
              );
          }

          const body = await graph(url, "User.Read.All", { missing: query.group !== undefined });

          if (body === null) return none;
          const result = graphUsers.parse(body);
          const next = result["@odata.nextLink"];
          const count = total ?? result["@odata.count"];

          if (count === undefined) throw new Error("Microsoft Graph returned no count");

          return peopleSearchResult.parse({
            people: result.value.map(person),
            total: count,
            cursor: next ? writeCursor("people", query, { next, total: count }) : null,
          });
        }),
      lookup: (input: z.input<typeof peopleLookup>) =>
        attempt(async () => {
          const ids = [...new Set(peopleLookup.parse(input).ids)];

          const pages = await Promise.all(
            objectIds(ids).map(async (filter) => {
              const url = new URL(graphUsersUrl);
              url.searchParams.set("$filter", filter);
              url.searchParams.set("$select", select);

              return graphUsers.parse(await graph(url, "User.Read.All")).value;
            }),
          );

          const found = new Map(pages.flat().map((user) => [user.id.toLowerCase(), person(user)]));

          return peopleLookupResult.parse({
            people: ids.flatMap((id) => found.get(id.toLowerCase()) ?? []),
          });
        }),
    },
  };
};

export type Directory = ReturnType<typeof createEntraDirectory>;

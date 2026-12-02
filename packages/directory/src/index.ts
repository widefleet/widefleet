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
import { base64url } from "jose";
import { z } from "zod";

/**
 * The organization's directory cannot answer. Its message explains why and is safe to show
 * to agents, apps and the people using them.
 */
export class DirectoryError extends Error {
  override name = "DirectoryError";
}

/** Why an organization's sign-in provider cannot list its people or groups. */
export const unavailableReason = (
  provider: "entra" | "google" | "oidc",
  list: "people" | "groups",
) =>
  provider === "entra"
    ? "The company directory is not connected. Ask an administrator to connect it."
    : provider === "google"
      ? list === "people"
        ? "The directory cannot list Google Workspace people yet."
        : "The directory cannot list Google Workspace groups yet. Apps receive each group as its email address, so use that address as the group's ID."
      : "The directory is not available for this company sign-in provider.";

const invalidCursor = () =>
  new DirectoryError("The cursor is not valid for this search; search again.");

// A cursor continues one search: it repeats the list and query it was issued for, and a
// page of Graph's own list or an offset into Widefleet's records.
const cursorState = z.strictObject({
  list: z.enum(["people", "groups"]),
  query: z.string().nullable(),
  next: z.url().optional(),
  offset: z.number().int().min(0).optional(),
});

type List = z.infer<typeof cursorState>["list"];

export const writeCursor = (
  list: List,
  query: string | undefined,
  page: Omit<z.infer<typeof cursorState>, "list" | "query">,
) => base64url.encode(JSON.stringify({ list, query: query ?? null, ...page }));

const readCursor = (cursor: string, list: List, query: string | undefined) => {
  let state: z.infer<typeof cursorState> | undefined;

  try {
    state = cursorState.safeParse(
      JSON.parse(new TextDecoder().decode(base64url.decode(cursor))),
    ).data;
  } catch {
    throw invalidCursor();
  }

  if (!state || state.list !== list || state.query !== (query ?? null)) throw invalidCursor();

  return state;
};

/** Where a page of Widefleet's own records continues. */
export const readOffset = (cursor: string | undefined, list: List, query: string | undefined) => {
  if (!cursor) return 0;
  const { offset } = readCursor(cursor, list, query);

  if (offset === undefined) throw invalidCursor();

  return offset;
};

// Only the list the search reads may be continued, so its token never leaves Graph.
const nextPage = (cursor: string, list: List, query: string | undefined, url: string) => {
  const { next } = readCursor(cursor, list, query);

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

  return page;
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
  "@odata.nextLink": z.string().optional(),
});

const graphUserFields = ["id", "displayName", "mail", "jobTitle", "department"];

// Apps receive scalar values as text and structured values as JSON.
const fieldValue = z
  .union([
    z.string(),
    z.number().transform(String),
    z.boolean().transform(String),
    z.json().transform((value) => JSON.stringify(value)),
  ])
  .nullable()
  .optional()
  .transform((value) => value ?? null);

const graphGroupFields = "id,displayName,description";

const graphUsersUrl = "https://graph.microsoft.com/v1.0/users";

const graphGroupsUrl = "https://graph.microsoft.com/v1.0/groups";

// Graph accepts at most 15 values in one `in` expression.
const lookupChunk = 15;

// Workers accept only "follow" and "manual" redirects. With "manual", a redirect fails the
// status checks below, so credentials never leave the directory's own endpoints.
const noRedirect = "manual";

// Cleanup never delays or replaces the error a failed request reports.
const releaseBody = (response: Response) => {
  void response.body?.cancel().catch(() => undefined);
};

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

export type AccessToken = { value: string; expiresAt: number };

/** Where a directory keeps its Graph token between calls. */
export type TokenStore = {
  read(): AccessToken | undefined;
  write(token: AccessToken | undefined): void;
};

const memoryTokens = (): TokenStore => {
  let token: AccessToken | undefined;

  return {
    read: () => token,
    write: (next) => {
      token = next;
    },
  };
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
  const graph = async (url: URL, permission: string) => {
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

      if (response.status === 401) tokens.write(undefined);

      // Graph rejects a person field it cannot select in a list.
      if (
        (response.status === 400 || response.status === 501) &&
        url.pathname === new URL(graphUsersUrl).pathname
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

          if (query.cursor) url = nextPage(query.cursor, "groups", query.query, graphGroupsUrl);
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
            cursor: next ? writeCursor("groups", query.query, { next }) : null,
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
          let url = new URL(graphUsersUrl);

          if (query.cursor) url = nextPage(query.cursor, "people", query.query, graphUsersUrl);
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

          const result = graphUsers.parse(await graph(url, "User.Read.All"));
          const next = result["@odata.nextLink"];

          return peopleSearchResult.parse({
            people: result.value.map(person),
            cursor: next ? writeCursor("people", query.query, { next }) : null,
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

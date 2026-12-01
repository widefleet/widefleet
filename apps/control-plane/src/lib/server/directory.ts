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
import { Result, TaggedError } from "better-result";
import { base64url } from "jose";
import { z } from "zod";
import type { companyIdentity } from "./company-identity.ts";
import type { Principal } from "./identity.ts";
import { InvalidOperation } from "./errors.ts";
import type { MemberDirectory } from "./member-directory.ts";

export class DirectoryUnavailable extends TaggedError("DirectoryUnavailable")<{
  message: string;
}> {}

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

const invalidCursor = () =>
  new DirectoryUnavailable({ message: "The cursor is not valid for this search; search again." });

// A cursor continues one search: it repeats the list and query it was issued for, and a
// page of Graph's own list or an offset into Widefleet's records.
const cursorState = z.strictObject({
  list: z.enum(["people", "groups"]),
  query: z.string().nullable(),
  next: z.url().optional(),
  offset: z.number().int().min(0).optional(),
});

type List = z.infer<typeof cursorState>["list"];

const writeCursor = (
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

const createCompanyDirectory = (
  identity: z.infer<typeof companyIdentity> | null,
  request: typeof fetch,
) => {
  let token: { value: string; expiresAt: number } | undefined;
  let pendingToken: Promise<string> | undefined;

  const credentials = () => {
    if (!identity || identity.provider.type !== "entra" || !identity.directory)
      throw new DirectoryUnavailable({
        message: "The company directory is not connected. Ask an administrator to connect it.",
      });

    return { provider: identity.provider, client: identity.directory };
  };

  const accessToken = async () => {
    if (token && token.expiresAt > Date.now() + 30_000) return token.value;

    if (pendingToken) return pendingToken;

    pendingToken = (async () => {
      const { provider, client } = credentials();

      const response = await request(
        `${new URL(provider.authority).origin}/${provider.tenantId}/oauth2/v2.0/token`,
        {
          method: "POST",
          redirect: noRedirect,
          signal: AbortSignal.timeout(10_000),
          body: new URLSearchParams({
            grant_type: "client_credentials",
            client_id: client.clientId,
            client_secret: client.clientSecret,
            scope: "https://graph.microsoft.com/.default",
          }),
        },
      );

      if (!response.ok) {
        releaseBody(response);
        throw new DirectoryUnavailable({
          message:
            "The directory connection could not authenticate. Ask an administrator to check its credentials and consent.",
        });
      }

      const result = tokenResponse.parse(await response.json());
      token = { value: result.access_token, expiresAt: Date.now() + result.expires_in * 1000 };

      return token.value;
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

      if (response.status === 401) token = undefined;

      // Graph rejects a person field it cannot select in a list.
      if (
        (response.status === 400 || response.status === 501) &&
        url.pathname === new URL(graphUsersUrl).pathname
      )
        throw new DirectoryUnavailable({
          message:
            "Microsoft Graph rejected the person fields. Check them in the company sign-in settings.",
        });
      throw new DirectoryUnavailable({
        message:
          response.status === 403
            ? `Directory access has not been granted. Ask an administrator to approve the ${permission} application permission.`
            : "The company directory is temporarily unavailable. Try the search again.",
      });
    }

    return z.json().parse(await response.json());
  };

  const attempt = <T>(run: () => Promise<T>) =>
    Result.tryPromise({
      try: run,
      catch: (cause) =>
        cause instanceof DirectoryUnavailable
          ? cause
          : new DirectoryUnavailable({
              message:
                "The company directory could not be queried. Try again or ask an administrator to check the connection.",
            }),
    });

  const group =
    (source: string) =>
    ({ id, displayName, description }: z.infer<typeof graphGroups>["value"][number]) => ({
      id,
      name: displayName,
      description: description ?? null,
      source,
    });

  const groups = {
    search: (input: z.infer<typeof groupSearch>) =>
      attempt(async () => {
        const { provider } = credentials();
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
          groups: result.value.map(group(provider.label)),
          cursor: next ? writeCursor("groups", query.query, { next }) : null,
        });
      }),
    lookup: (input: z.infer<typeof groupLookup>) =>
      attempt(async () => {
        const { provider } = credentials();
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
          pages.flat().map((entry) => [entry.id.toLowerCase(), group(provider.label)(entry)]),
        );

        return groupLookupResult.parse({
          groups: ids.flatMap((id) => found.get(id.toLowerCase()) ?? []),
        });
      }),
  };

  // A configured field names a property, or one value inside it, such as an extension attribute.
  const fields = () => credentials().client.fields;

  const select = () =>
    [...new Set([...graphUserFields, ...fields().map(({ source }) => source.split(".")[0])])].join(
      ",",
    );

  const person = (user: z.infer<typeof graphUsers>["value"][number]) => ({
    id: user.id,
    name: user.displayName ?? user.mail ?? "",
    email: user.mail ?? null,
    jobTitle: user.jobTitle ?? null,
    department: user.department ?? null,
    picture: picturePath(user.id),
    fields: Object.fromEntries(
      fields().map(({ name, source }) => {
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

  const people = {
    search: (input: z.infer<typeof peopleSearch>) =>
      attempt(async () => {
        credentials();
        const query = peopleSearch.parse(input);
        let url = new URL(graphUsersUrl);

        if (query.cursor) url = nextPage(query.cursor, "people", query.query, graphUsersUrl);
        else {
          url.searchParams.set("$filter", "accountEnabled eq true");
          url.searchParams.set("$select", select());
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
    lookup: (input: z.infer<typeof peopleLookup>) =>
      attempt(async () => {
        credentials();
        const ids = [...new Set(peopleLookup.parse(input).ids)];

        const pages = await Promise.all(
          objectIds(ids).map(async (filter) => {
            const url = new URL(graphUsersUrl);
            url.searchParams.set("$filter", filter);
            url.searchParams.set("$select", select());

            return graphUsers.parse(await graph(url, "User.Read.All")).value;
          }),
        );

        const found = new Map(pages.flat().map((user) => [user.id.toLowerCase(), person(user)]));

        return peopleLookupResult.parse({
          people: ids.flatMap((id) => found.get(id.toLowerCase()) ?? []),
        });
      }),
  };

  return { groups, people };
};

// Pages of Widefleet's own records continue at an offset.
const readOffset = (cursor: string | undefined, list: List, query: string | undefined) => {
  if (!cursor) return 0;
  const { offset } = readCursor(cursor, list, query);

  if (offset === undefined) throw invalidCursor();

  return offset;
};

const teamsUnavailable = (cause: unknown) =>
  cause instanceof DirectoryUnavailable
    ? cause
    : new DirectoryUnavailable({
        message: "The organization's teams could not be read. Try again.",
      });

const team = ({ id, name }: { id: string; name: string }) => ({
  id,
  name,
  description: null,
  source: "Widefleet",
});

// Apps signed in through Widefleet receive the member's teams as groups.
const createTeamGroups = (members: MemberDirectory, organizationId: string) => ({
  search: (input: z.infer<typeof groupSearch>) =>
    Result.tryPromise({
      try: async () => {
        const query = groupSearch.parse(input);
        const offset = readOffset(query.cursor, "groups", query.query);
        const rows = await members.teams(organizationId, query.query, offset, query.limit);

        return groupSearchResult.parse({
          groups: rows.slice(0, query.limit).map(team),
          cursor:
            rows.length > query.limit
              ? writeCursor("groups", query.query, { offset: offset + query.limit })
              : null,
        });
      },
      catch: teamsUnavailable,
    }),
  lookup: (input: z.infer<typeof groupLookup>) =>
    Result.tryPromise({
      try: async () => {
        const ids = [...new Set(groupLookup.parse(input).ids)];

        const found = new Map(
          (await members.teamsById(organizationId, ids)).map((row) => [row.id, team(row)]),
        );

        return groupLookupResult.parse({ groups: ids.flatMap((id) => found.get(id) ?? []) });
      },
      catch: teamsUnavailable,
    }),
});

// Apps of organizations without company sign-in receive Widefleet's user IDs.
const createMemberPeople = (members: MemberDirectory, organizationId: string) => ({
  search: (input: z.infer<typeof peopleSearch>) =>
    Result.tryPromise({
      try: async () => {
        const query = peopleSearch.parse(input);
        const offset = readOffset(query.cursor, "people", query.query);

        const rows = await members.search(organizationId, query.query, offset, query.limit);
        const more = rows.length > query.limit;

        return peopleSearchResult.parse({
          people: rows.slice(0, query.limit),
          cursor: more
            ? writeCursor("people", query.query, { offset: offset + query.limit })
            : null,
        });
      },
      catch: (cause) =>
        cause instanceof DirectoryUnavailable
          ? cause
          : new DirectoryUnavailable({
              message: "The organization's members could not be read. Try again.",
            }),
    }),
  lookup: (input: z.infer<typeof peopleLookup>) =>
    Result.tryPromise({
      try: async () => {
        const ids = [...new Set(peopleLookup.parse(input).ids)];

        const found = new Map(
          (await members.lookup(organizationId, ids)).map((person) => [person.id, person]),
        );

        return peopleLookupResult.parse({ people: ids.flatMap((id) => found.get(id) ?? []) });
      },
      catch: () =>
        new DirectoryUnavailable({
          message: "The organization's members could not be read. Try again.",
        }),
    }),
});

const unavailableSource = (message: string) => {
  const fail = () => Promise.resolve(Result.err(new DirectoryUnavailable({ message })));

  return { search: fail, lookup: fail };
};

export const createDirectory = (
  /** The organization's company identity; null when apps sign in through Widefleet. */
  resolveIdentity: (organizationId: string) => Promise<z.infer<typeof companyIdentity> | null>,
  members: MemberDirectory,
  request: typeof fetch = fetch,
) => {
  const directories = new Map<
    string,
    { fingerprint: string; directory: ReturnType<typeof createCompanyDirectory> }
  >();

  const companyDirectory = async (organizationId: string) => {
    const identity = await resolveIdentity(organizationId);

    const fingerprint = JSON.stringify(identity);
    let cached = directories.get(organizationId);

    if (!cached || cached.fingerprint !== fingerprint) {
      cached = { fingerprint, directory: createCompanyDirectory(identity ?? null, request) };
      directories.set(organizationId, cached);
    }

    return { identity, directory: cached.directory };
  };

  const unavailable = () =>
    new DirectoryUnavailable({
      message: "Company sign-in configuration is unavailable. Try again later.",
    });

  // Agents and administrators read the directory of the organization they build apps for.
  const organizationFor = (principal: Principal) =>
    principal.creator || principal.application.admin
      ? Result.ok(principal.application.organizationId)
      : Result.err(
          new InvalidOperation({
            code: "FORBIDDEN",
            message: "App creation permission is required to read the organization's directory",
          }),
        );

  // The people and groups the organization's apps receive.
  const resolveSources = async (organizationId: string) => {
    const { identity, directory } = await companyDirectory(organizationId);

    if (!identity)
      return {
        people: createMemberPeople(members, organizationId),
        groups: createTeamGroups(members, organizationId),
      };

    if (identity.provider.type === "entra") return directory;

    if (identity.provider.type === "google")
      return {
        people: unavailableSource("The directory cannot list Google Workspace people yet."),
        groups: unavailableSource(
          "The directory cannot list Google Workspace groups yet. Apps receive each group as its email address, so use that address as the group's ID.",
        ),
      };

    const source = unavailableSource(
      "The directory is not available for this company sign-in provider.",
    );

    return { people: source, groups: source };
  };

  const fromSources = <T>(
    organizationId: string,
    read: (
      sources: Awaited<ReturnType<typeof resolveSources>>,
    ) => Promise<Result<T, DirectoryUnavailable>>,
  ) =>
    Result.gen(async function* () {
      const sources = yield* Result.await(
        Result.tryPromise({ try: () => resolveSources(organizationId), catch: unavailable }),
      );

      return Result.ok(yield* Result.await(read(sources)));
    });

  return {
    organizationFor,
    /** The people of the organization, as its apps and agents receive them. */
    people: {
      search: (organizationId: string, input: z.infer<typeof peopleSearch>) =>
        fromSources(organizationId, ({ people }) => people.search(input)),
      lookup: (organizationId: string, input: z.infer<typeof peopleLookup>) =>
        fromSources(organizationId, ({ people }) => people.lookup(input)),
    },
    /** The groups of the organization, as its apps and agents receive them. */
    groups: {
      search: (organizationId: string, input: z.infer<typeof groupSearch>) =>
        fromSources(organizationId, ({ groups }) => groups.search(input)),
      lookup: (organizationId: string, input: z.infer<typeof groupLookup>) =>
        fromSources(organizationId, ({ groups }) => groups.lookup(input)),
    },
  };
};

import {
  googleDirectoryScopes,
  googleGroupsScope,
  googleUsersScope,
  groupLookup,
  groupLookupResult,
  groupMembers,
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
  type TokenStore,
  writeCursor,
} from "./shared.ts";

const authorizationEndpoint = "https://accounts.google.com/o/oauth2/v2/auth";

const tokenEndpoint = "https://oauth2.googleapis.com/token";

const googleUsersUrl = "https://admin.googleapis.com/admin/directory/v1/users";

const googleGroupsUrl = "https://cloudidentity.googleapis.com/v1/groups";

type Client = { clientId: string; clientSecret: string };

/** Sends an administrator to Google to allow the directory client to read users and groups. */
export const googleAuthorization = ({
  clientId,
  redirectUri,
  state,
  challenge,
}: {
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
}) => {
  const url = new URL(authorizationEndpoint);

  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: googleDirectoryScopes.join(" "),
    // The directory also answers without anyone signed in, so it keeps a refresh token.
    access_type: "offline",
    prompt: "consent",
    // Only Workspace accounts can grant access to a Workspace directory.
    hd: "*",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();

  return url.href;
};

const tokenFailure = z.object({ error: z.string() });

const exchangedTokens = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  id_token: z.string().min(1),
  scope: z.string(),
});

const refreshedToken = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
});

const tokenRequest = (request: typeof fetch, body: Record<string, string>) =>
  request(tokenEndpoint, {
    method: "POST",
    redirect: noRedirect,
    signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams(body),
  });

/** Exchanges the code Google returned to the callback for the administrator's tokens. */
export const exchangeGoogleCode = async (
  request: typeof fetch,
  client: Client,
  { code, verifier, redirectUri }: { code: string; verifier: string; redirectUri: string },
) => {
  const response = await tokenRequest(request, {
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    client_id: client.clientId,
    client_secret: client.clientSecret,
  });

  if (!response.ok) {
    const failure = tokenFailure.safeParse(await response.json().catch(() => null)).data?.error;

    throw new DirectoryError(
      failure === "invalid_client"
        ? "Google rejected the directory client ID or secret. Check them in the company sign-in settings."
        : "Google did not complete the connection. Connect the directory again.",
    );
  }

  const tokens = exchangedTokens.parse(await response.json());
  const granted = tokens.scope.split(" ");

  // Google lets people allow only some of the requested permissions.
  if (!granted.includes(googleUsersScope) || !granted.includes(googleGroupsScope))
    throw new DirectoryError(
      "Allow Widefleet to see users and groups on your domain when Google asks, then connect again.",
    );

  if (!tokens.refresh_token)
    throw new DirectoryError("Google returned no lasting access. Connect the directory again.");

  return { ...tokens, refresh_token: tokens.refresh_token };
};

// Google names a failure's reason in `details`, and the Admin SDK also in `errors`.
const errorInfo = z.object({
  error: z.object({
    details: z.array(z.looseObject({ reason: z.string().optional() })).default([]),
    errors: z.array(z.looseObject({ reason: z.string().optional() })).default([]),
  }),
});

// Google answers 403 also when a quota is used up, which passes without anyone's help.
const quotaReasons = new Set(["userRateLimitExceeded", "rateLimitExceeded", "quotaExceeded"]);

const failureReasons = async (response: Response) => {
  const error = errorInfo.safeParse(await response.json().catch(() => null)).data?.error;

  return [...(error?.details ?? []), ...(error?.errors ?? [])].flatMap(({ reason }) =>
    reason === undefined ? [] : [reason],
  );
};

/** What a failed Google request means for the administrator who has to fix it. */
const failureMessage = (
  status: number,
  reasons: string[],
  account: string,
  api: "users" | "groups",
) => {
  if (reasons.some((reason) => quotaReasons.has(reason)))
    return "The Google Workspace directory is busy. Try again in a minute.";

  if (reasons.includes("SERVICE_DISABLED"))
    return api === "users"
      ? "Enable the Admin SDK API in the Google Cloud project of the directory client."
      : "Enable the Cloud Identity API in the Google Cloud project of the directory client.";

  if (status === 403)
    return `${account} cannot read the ${api} of Google Workspace. Give that account an administrator role that can read users and groups.`;

  return "The Google Workspace directory is temporarily unavailable. Try again.";
};

const googleUser = z.looseObject({
  suspended: z.boolean().optional(),
  archived: z.boolean().optional(),
  id: z.string().min(1),
  primaryEmail: z.string().max(320).optional(),
  name: z.object({ fullName: z.string().max(512).optional() }).optional(),
  // Person fields read further properties of each organization, such as its cost center.
  organizations: z
    .array(
      z.looseObject({
        title: z.string().max(512).optional(),
        department: z.string().max(512).optional(),
        primary: z.boolean().optional(),
      }),
    )
    .optional(),
});

const jsonList = z.array(z.json());

const jsonObject = z.record(z.string(), z.json());

const listEntry = z.object({
  type: z.string().optional(),
  customType: z.string().optional(),
  primary: z.boolean().optional(),
  value: z.json().optional(),
});

// A configured field names a property and values inside it. In a list, such as externalIds or
// organizations, a name picks the entry of that type and reads its value; any other name reads
// the primary entry, or the first.
export const googleField = (user: z.infer<typeof googleUser>, source: string) => {
  let value = z.json().optional().parse(user);

  for (const name of source.split(".")) {
    const list = jsonList.safeParse(value).data;

    if (list) {
      const typed = list
        .map((entry) => listEntry.safeParse(entry).data)
        .find((entry) => entry?.type === name || entry?.customType === name);

      if (typed) {
        value = typed.value;
        continue;
      }

      value = list.find((entry) => listEntry.safeParse(entry).data?.primary === true) ?? list[0];
    }

    value = jsonObject.safeParse(value).data?.[name];
  }

  return fieldValue.parse(value);
};

const googleUsers = z.object({
  users: z.array(googleUser).default([]),
  nextPageToken: z.string().optional(),
});

const googleGroup = z.object({
  groupKey: z.object({ id: z.string().min(1).max(256) }),
  parent: z.string().optional(),
  displayName: z.string().max(512).optional(),
  description: z.string().max(4096).optional(),
});

const googleGroups = z.object({
  groups: z.array(googleGroup).default([]),
  nextPageToken: z.string().optional(),
});

const googleMemberships = z.object({
  memberships: z
    .array(
      z.object({
        preferredMemberKey: z.object({ id: z.string().min(1).max(320) }),
        type: z.string().optional(),
      }),
    )
    .default([]),
  nextPageToken: z.string().optional(),
});

// Google finds one member's account at a time; a few at once keep a page of members quick.
const inBatches = async <T, R>(values: T[], size: number, run: (value: T) => Promise<R>) => {
  const results: R[] = [];

  for (let start = 0; start < values.length; start += size)
    results.push(...(await Promise.all(values.slice(start, start + size).map(run))));

  return results;
};

// Google user IDs are decimal account numbers; other values cannot name a user.
const userId = /^\d{1,64}$/;

// Group search lists the groups sign-in reports, in the Workspace customer of the connection.
const groupQuery = (customerId: string, extra?: string) =>
  [
    `parent == 'customers/${customerId}'`,
    "'cloudidentity.googleapis.com/groups.discussion_forum' in labels",
    ...(extra ? [extra] : []),
  ].join(" && ");

/** The administrator's account and Workspace customer, which also proves they can read users. */
export const googleAccount = async (
  request: typeof fetch,
  accessToken: string,
  { sub, email }: { sub: string; email: string },
) => {
  const url = new URL(`${googleUsersUrl}/${encodeURIComponent(sub)}`);
  url.searchParams.set("viewType", "admin_view");
  url.searchParams.set("fields", "customerId");

  const response = await request(url, {
    headers: { authorization: `Bearer ${accessToken}` },
    redirect: noRedirect,
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok)
    throw new DirectoryError(
      failureMessage(response.status, await failureReasons(response), email, "users"),
    );

  return z.object({ customerId: z.string().min(1) }).parse(await response.json()).customerId;
};

/** Confirms that the administrator's token lists the customer's groups. */
export const checkGoogleGroups = async (
  request: typeof fetch,
  accessToken: string,
  { customerId, email }: { customerId: string; email: string },
) => {
  const url = new URL(`${googleGroupsUrl}:search`);
  url.searchParams.set("query", groupQuery(customerId));
  url.searchParams.set("pageSize", "1");

  const response = await request(url, {
    headers: { authorization: `Bearer ${accessToken}` },
    redirect: noRedirect,
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok)
    throw new DirectoryError(
      failureMessage(response.status, await failureReasons(response), email, "groups"),
    );
  releaseBody(response);
};

/** A connected Google Workspace directory: the access an administrator granted its client. */
export type GoogleDirectory = {
  /** The provider name apps receive as each group's source. */
  label: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** The administrator whose access the directory uses. */
  account: string;
  /** The Workspace customer whose groups the directory lists. */
  customerId: string;
  /** The extra person fields, by the name apps use and the Google property they come from. */
  fields: readonly { name: string; source: string }[];
};

// Google continues a list with a page token of its own.
const pageToken = (cursor: string | undefined, list: List, query: string | undefined) => {
  if (!cursor) return undefined;
  const { token } = readCursor(cursor, list, query);

  if (!token) throw invalidCursor();

  return token;
};

/**
 * The people and groups of a connected Google Workspace directory, read live from the Admin SDK
 * and the Cloud Identity API. Every method rejects with a DirectoryError whose message explains
 * the failure.
 */
export const createGoogleDirectory = (
  directory: GoogleDirectory,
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
      const response = await tokenRequest(request, {
        grant_type: "refresh_token",
        refresh_token: directory.refreshToken,
        client_id: directory.clientId,
        client_secret: directory.clientSecret,
      });

      if (!response.ok) {
        const failure = tokenFailure.safeParse(await response.json().catch(() => null)).data?.error;

        throw new DirectoryError(
          failure === "invalid_grant"
            ? `The Google Workspace access of ${directory.account} has ended. Ask an administrator to connect the directory again.`
            : failure === "invalid_client"
              ? "Google rejected the directory client ID or secret. Ask an administrator to check them."
              : "The Google Workspace directory is temporarily unavailable. Try again.",
        );
      }

      const result = refreshedToken.parse(await response.json());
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

  const google = async (url: URL, api: "users" | "groups", lookup = false) => {
    const response = await request(url, {
      headers: { authorization: `Bearer ${await accessToken()}` },
      redirect: noRedirect,
      signal: AbortSignal.timeout(10_000),
    });

    if (response.status === 404) {
      releaseBody(response);

      return null;
    }

    if (!response.ok) {
      if (response.status === 401) tokens.write(undefined);
      const reasons = await failureReasons(response);

      // Cloud Identity answers the lookup of a group that does not exist as forbidden.
      if (lookup && response.status === 403 && !reasons.length) return null;
      throw new DirectoryError(failureMessage(response.status, reasons, directory.account, api));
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

  const userUrl = (path = "") => {
    const url = new URL(`${googleUsersUrl}${path}`);
    url.searchParams.set("viewType", "admin_view");
    // Custom schema fields come only with the full projection.
    url.searchParams.set(
      "projection",
      directory.fields.some(({ source }) => source.startsWith("customSchemas")) ? "full" : "basic",
    );

    return url;
  };

  const person = (user: z.infer<typeof googleUser>) => {
    const organization =
      user.organizations?.find(({ primary }) => primary) ?? user.organizations?.[0];

    return {
      id: user.id,
      name: user.name?.fullName ?? user.primaryEmail ?? "",
      email: user.primaryEmail ?? null,
      jobTitle: organization?.title ?? null,
      department: organization?.department ?? null,
      picture: picturePath(user.id),
      fields: Object.fromEntries(
        directory.fields.map(({ name, source }) => [name, googleField(user, source)]),
      ),
    };
  };

  // The resource name of the organization's group with this email address, or null.
  const ownGroup = async (email: string) => {
    const lookup = new URL(`${googleGroupsUrl}:lookup`);
    lookup.searchParams.set("groupKey.id", email);

    const named = await google(lookup, "groups", true);

    if (named === null) return null;
    const { name } = z.object({ name: z.string().regex(/^groups\/[^/]+$/) }).parse(named);

    const entry = await google(
      new URL(`https://cloudidentity.googleapis.com/v1/${name}`),
      "groups",
    );

    return entry !== null && googleGroup.parse(entry).parent === `customers/${directory.customerId}`
      ? name
      : null;
  };

  const group = ({ groupKey, displayName, description }: z.infer<typeof googleGroup>) => ({
    id: groupKey.id,
    name: displayName || groupKey.id,
    description: description || null,
    source: directory.label,
  });

  return {
    people: {
      search: (input: z.input<typeof peopleSearch>) =>
        attempt(async () => {
          const query = peopleSearch.parse(input);
          const page = pageToken(query.cursor, "people", query.query);
          const url = userUrl();
          // Every domain of the Workspace, as people of each may sign in.
          url.searchParams.set("customer", "my_customer");
          url.searchParams.set("maxResults", String(query.limit));
          url.searchParams.set("orderBy", "givenName");
          url.searchParams.set(
            "query",
            [
              "isSuspended=false",
              "isArchived=false",
              // Without a field name, each quoted word matches the start of a given name,
              // family name or email address. Google rejects a colon even when quoted.
              ...(query.query
                ?.split(/[\s:]+/)
                .flatMap((word) => (word ? [`'${word.replaceAll("'", "\\'")}'`] : [])) ?? []),
            ].join(" "),
          );

          if (page) url.searchParams.set("pageToken", page);

          const result = googleUsers.parse(await google(url, "users"));
          const next = result.nextPageToken;

          return peopleSearchResult.parse({
            people: result.users.map(person),
            cursor: next ? writeCursor("people", query.query, { token: next }) : null,
          });
        }),
      lookup: (input: z.input<typeof peopleLookup>) =>
        attempt(async () => {
          const ids = [...new Set(peopleLookup.parse(input).ids)];

          // Google looks up one ID at a time; only account numbers can name a user.
          const found = await Promise.all(
            ids.flatMap((id) =>
              userId.test(id)
                ? [
                    google(userUrl(`/${id}`), "users").then((user) =>
                      user === null ? [] : [person(googleUser.parse(user))],
                    ),
                  ]
                : [],
            ),
          );

          const byId = new Map(found.flat().map((entry) => [entry.id, entry]));

          return peopleLookupResult.parse({ people: ids.flatMap((id) => byId.get(id) ?? []) });
        }),
    },
    groups: {
      // Resolve the current primary address from the stable Google subject. An
      // address stored on a workspace profile may have been reassigned.
      memberships: (subject: string, candidates: string[]) =>
        attempt(async () => {
          if (!userId.test(subject)) return [];
          const user = await google(userUrl(`/${subject}`), "users");

          if (user === null) return [];
          const account = googleUser.parse(user);

          if (
            account.id !== subject ||
            account.suspended ||
            account.archived ||
            !account.primaryEmail
          )
            return [];
          const remaining = new Set(candidates);
          const matched: string[] = [];
          const seen = new Set<string>();
          const url = new URL(`${googleGroupsUrl}/-/memberships:searchDirectGroups`);
          url.searchParams.set(
            "query",
            `member_key_id == ${JSON.stringify(account.primaryEmail)} && 'cloudidentity.googleapis.com/groups.discussion_forum' in labels`,
          );
          url.searchParams.set("pageSize", "1000");

          while (remaining.size) {
            const answer = await google(url, "groups");

            const page = z
              .object({
                memberships: z
                  .array(z.object({ groupKey: z.object({ id: z.string() }) }))
                  .default([]),
                nextPageToken: z.string().optional(),
              })
              .parse(answer);

            for (const { groupKey } of page.memberships)
              if (remaining.delete(groupKey.id)) matched.push(groupKey.id);

            if (!page.nextPageToken) break;

            if (seen.has(page.nextPageToken) || seen.size >= 100) throw invalidCursor();
            seen.add(page.nextPageToken);
            url.searchParams.set("pageToken", page.nextPageToken);
          }

          return matched;
        }),
      search: (input: z.input<typeof groupSearch>) =>
        attempt(async () => {
          const query = groupSearch.parse(input);
          const page = pageToken(query.cursor, "groups", query.query);
          const url = new URL(`${googleGroupsUrl}:search`);
          // The query admits no double quotes or backslashes of its own.
          url.searchParams.set(
            "query",
            groupQuery(
              directory.customerId,
              query.query ? `display_name.contains("${query.query}")` : undefined,
            ),
          );
          url.searchParams.set("pageSize", String(query.limit));
          url.searchParams.set("view", "FULL");

          if (page) url.searchParams.set("pageToken", page);

          const result = googleGroups.parse(await google(url, "groups"));
          const next = result.nextPageToken;

          return groupSearchResult.parse({
            groups: result.groups.map(group),
            cursor: next ? writeCursor("groups", query.query, { token: next }) : null,
          });
        }),
      // Direct members only: sign-in gives apps the groups a person belongs to directly.
      members: (input: z.input<typeof groupMembers>) =>
        attempt(async () => {
          const query = groupMembers.parse(input);
          const empty = peopleSearchResult.parse({ people: [], cursor: null });
          const page = pageToken(query.cursor, "members", query.id);
          const name = await ownGroup(query.id);

          if (name === null) return empty;
          const url = new URL(`https://cloudidentity.googleapis.com/v1/${name}/memberships`);
          url.searchParams.set("view", "FULL");
          url.searchParams.set("pageSize", String(query.limit));

          if (page) url.searchParams.set("pageToken", page);
          const answer = await google(url, "groups");

          if (answer === null) return empty;
          const result = googleMemberships.parse(answer);

          // Nested groups, service accounts and the like are no people.
          const emails = result.memberships.flatMap(({ type, preferredMemberKey }) =>
            type === "USER" ? [preferredMemberKey.id] : [],
          );

          // A search finds only the organization's own active accounts, as people search lists
          // them; an outside address finds nobody instead of being refused.
          const people = await inBatches(emails, 10, async (email) => {
            const url = userUrl();
            url.searchParams.set("customer", "my_customer");
            url.searchParams.set("maxResults", "1");
            url.searchParams.set(
              "query",
              `email='${email.replaceAll("'", "\\'")}' isSuspended=false isArchived=false`,
            );

            return googleUsers.parse(await google(url, "users")).users.map(person);
          });

          const next = result.nextPageToken;

          return peopleSearchResult.parse({
            people: people.flat(),
            cursor: next ? writeCursor("members", query.id, { token: next }) : null,
          });
        }),
      // Apps receive a group as its email address, which Google resolves to the group.
      lookup: (input: z.input<typeof groupLookup>) =>
        attempt(async () => {
          const ids = [...new Set(groupLookup.parse(input).ids)];

          const found = (
            await Promise.all(
              ids.map(async (id) => {
                const lookup = new URL(`${googleGroupsUrl}:lookup`);
                lookup.searchParams.set("groupKey.id", id);

                const named = await google(lookup, "groups", true);

                if (named === null) return [];

                const { name } = z
                  .object({ name: z.string().regex(/^groups\/[^/]+$/) })
                  .parse(named);

                const entry = await google(
                  new URL(`https://cloudidentity.googleapis.com/v1/${name}`),
                  "groups",
                );

                return entry === null ? [] : [group(googleGroup.parse(entry))];
              }),
            )
          ).flat();

          // Email addresses ignore case; apps keep the address sign-in reported.
          const byId = new Map(found.map((entry) => [entry.id.toLowerCase(), entry]));

          return groupLookupResult.parse({
            groups: ids.flatMap((id) => byId.get(id.toLowerCase()) ?? []),
          });
        }),
    },
  };
};

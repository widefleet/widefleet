import {
  type directoryGroup,
  groupLookup,
  groupLookupResult,
  groupMembers,
  groupSearch,
  groupSearchResult,
  peopleLookup,
  peopleLookupResult,
  peopleSearch,
  peopleSearchResult,
} from "@platform/contracts";
import {
  type AccessToken,
  createEntraDirectory,
  createGoogleDirectory,
  DirectoryError,
  readOffset,
  unavailableReason,
  writeCursor,
} from "@platform/directory";
import { Result, TaggedError } from "better-result";
import { z } from "zod";
import type { companyIdentity } from "./company-identity.ts";
import type { Principal } from "./identity.ts";
import { InvalidOperation } from "./errors.ts";
import type { MemberDirectory } from "./member-directory.ts";

export class DirectoryUnavailable extends TaggedError("DirectoryUnavailable")<{
  message: string;
}> {}

// Messages of the shared directory carry over; anything else gets a generic reason.
const unavailableAs = (fallback: string) => (cause: unknown) =>
  cause instanceof DirectoryUnavailable
    ? cause
    : new DirectoryUnavailable({
        message: cause instanceof DirectoryError ? cause.message : fallback,
      });

const queryFailed = unavailableAs(
  "The company directory could not be queried. Try again or ask an administrator to check the connection.",
);

const teamsUnavailable = unavailableAs("The organization's teams could not be read. Try again.");

const membersUnavailable = unavailableAs(
  "The organization's members could not be read. Try again.",
);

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
  members: (input: z.infer<typeof groupMembers>) =>
    Result.tryPromise({
      try: async () => {
        const query = groupMembers.parse(input);
        const offset = readOffset(query.cursor, "members", query.id);

        const rows = await members.teamMembers(organizationId, query.id, offset, query.limit);

        return peopleSearchResult.parse({
          people: rows.slice(0, query.limit),
          cursor:
            rows.length > query.limit
              ? writeCursor("members", query.id, { offset: offset + query.limit })
              : null,
        });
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
      catch: membersUnavailable,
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
      catch: membersUnavailable,
    }),
});

const unavailableSource = (message: string) => {
  const fail = () => Promise.resolve(Result.err(new DirectoryUnavailable({ message })));

  return { search: fail, lookup: fail, members: fail };
};

export const createDirectory = (
  /** The organization's company identity; null when apps sign in through Widefleet. */
  resolveIdentity: (organizationId: string) => Promise<z.infer<typeof companyIdentity> | null>,
  members: MemberDirectory,
  request: typeof fetch = fetch,
) => {
  // Finished Graph and Google tokens per organization and configuration. Each call creates its own
  // directory, so no call waits on a token request another request started.
  const tokens = new Map<string, { fingerprint: string; token: AccessToken }>();

  // The organization's connected directory, reusing its access token.
  const connectedDirectory = (
    organizationId: string,
    identity: z.infer<typeof companyIdentity>,
  ) => {
    const { provider, directory: client } = identity;
    const fingerprint = JSON.stringify(identity);

    const options = {
      request,
      tokens: {
        read: () => {
          const cached = tokens.get(organizationId);

          return cached?.fingerprint === fingerprint ? cached.token : undefined;
        },
        write: (token: AccessToken | undefined) => {
          if (token) tokens.set(organizationId, { fingerprint, token });
          else if (tokens.get(organizationId)?.fingerprint === fingerprint)
            tokens.delete(organizationId);
        },
      },
    };

    if (!client) return null;

    const source =
      provider.type === "entra"
        ? createEntraDirectory(
            {
              authority: provider.authority,
              tenantId: provider.tenantId,
              label: provider.label,
              clientId: client.clientId,
              clientSecret: client.clientSecret,
              fields: client.fields,
            },
            options,
          )
        : provider.type === "google" && client.grant
          ? createGoogleDirectory(
              {
                label: provider.label,
                clientId: client.clientId,
                clientSecret: client.clientSecret,
                refreshToken: client.grant.refreshToken,
                account: client.grant.account,
                customerId: client.grant.customerId,
                fields: client.fields,
              },
              options,
            )
          : null;

    if (!source) return null;
    const { people, groups } = source;

    return {
      people: {
        search: (input: z.infer<typeof peopleSearch>) =>
          Result.tryPromise({ try: () => people.search(input), catch: queryFailed }),
        lookup: (input: z.infer<typeof peopleLookup>) =>
          Result.tryPromise({ try: () => people.lookup(input), catch: queryFailed }),
      },
      groups: {
        search: (input: z.infer<typeof groupSearch>) =>
          Result.tryPromise({ try: () => groups.search(input), catch: queryFailed }),
        lookup: (input: z.infer<typeof groupLookup>) =>
          Result.tryPromise({ try: () => groups.lookup(input), catch: queryFailed }),
        members: (input: z.infer<typeof groupMembers>) =>
          Result.tryPromise({ try: () => groups.members(input), catch: queryFailed }),
      },
    };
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

  // The people and groups the organization's apps receive, as the app runtime resolves them.
  // `unlisted` names the sign-in provider when no directory lists its groups.
  const resolveSources = async (organizationId: string) => {
    const identity = await resolveIdentity(organizationId);

    if (!identity)
      return {
        people: createMemberPeople(members, organizationId),
        groups: createTeamGroups(members, organizationId),
        unlisted: null,
      };

    const connected = connectedDirectory(organizationId, identity);

    if (connected) return { ...connected, unlisted: null };

    return {
      people: unavailableSource(unavailableReason(identity.provider.type)),
      groups: unavailableSource(unavailableReason(identity.provider.type)),
      unlisted: identity.provider.type,
    };
  };

  // Without a directory, a value counts only in the form the provider's sign-in reports: an Entra
  // object ID, a Google group's address, or any OpenID Connect claim value as given.
  const unlistedGroup = (provider: "entra" | "google" | "oidc", value: string) => {
    if (provider === "oidc") return value;

    const valid = (provider === "entra" ? z.uuid() : z.email()).safeParse(value).success;

    return valid ? value.toLowerCase() : null;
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
      /** The people in a group, as apps receive its ID in the members' groups. */
      members: (organizationId: string, input: z.infer<typeof groupMembers>) =>
        fromSources(organizationId, ({ groups }) => groups.members(input)),
      /**
       * The group a pasted value names, under the ID sign-in reports for it: the directory's
       * own entry, or the value itself where no directory lists groups. Null when it names none.
       */
      named: (organizationId: string, value: string) =>
        fromSources<{ id: string; group: z.infer<typeof directoryGroup> | null } | null>(
          organizationId,
          async ({ groups, unlisted }) => {
            if (unlisted) {
              const id = unlistedGroup(unlisted, value);

              return Result.ok(id === null ? null : { id, group: null });
            }

            const found = await groups.lookup({ ids: [value] });

            return found.map(({ groups: [group] }) => (group ? { id: group.id, group } : null));
          },
        ),
    },
  };
};

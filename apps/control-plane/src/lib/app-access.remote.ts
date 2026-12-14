import { command, query } from "$app/server";
import { error } from "@sveltejs/kit";
import {
  appAccessGroup,
  appAccessPerson,
  appPath,
  directoryGroup,
  directoryPerson,
  groupMembers,
  groupSearch,
  organizationSelection,
  peopleSearch,
} from "@platform/contracts";
import { Result } from "better-result";
import { z } from "zod";
import { commandContext, queryValue, remoteContext } from "#server/remote-support";

const appTarget = appPath.extend(organizationSelection.shape);

// With the rule, the issuer a person the page adds is named under.
export const getAppAccess = query(appTarget, async ({ appId, organizationId }) => {
  const { runtime, principal } = await remoteContext({ organizationId });
  const access = queryValue(await runtime.appAccess.read(principal, appId));

  return {
    ...access,
    signInIssuer: await runtime.appAccess.signInIssuer(principal.application.organizationId),
  };
});

// The page shows why the directory cannot answer in place of its answer.
const answer = <T>(result: Result<T, { message: string }>) =>
  result.isOk()
    ? { value: result.value, error: null }
    : { value: null, error: result.error.message };

const managedAccess = async (organizationId: string, appId: string) => {
  const { runtime, principal } = await remoteContext({ organizationId });
  const access = queryValue(await runtime.appAccess.read(principal, appId));

  if (!access.canManage) error(403, "Only owners and admins can change who may use the app.");

  return { runtime, organization: principal.application.organizationId };
};

// The search also finds a group by its pasted ID.
export const searchAccessGroups = query(
  appTarget.extend({ query: appAccessGroup }),
  async ({ appId, query, organizationId }) => {
    const { runtime, organization } = await managedAccess(organizationId, appId);
    // Each result loads a preview of its members, so the picker asks for a short list.
    const search = groupSearch.safeParse({ query, limit: 8 });

    const [found, pasted] = await Promise.all([
      search.success
        ? runtime.directory.groups.search(organization, search.data)
        : Result.ok({ groups: [], cursor: null }),
      runtime.directory.groups.lookup(organization, { ids: [query] }),
    ]);

    return { ...answer(found), pasted: pasted.isOk() ? (pasted.value.groups[0] ?? null) : null };
  },
);

// People found by name or email address, as apps receive them when they sign in.
export const searchAccessPeople = query(
  appTarget.extend({ query: z.string().trim().min(1).max(256) }),
  async ({ appId, query, organizationId }) => {
    const { runtime, organization } = await managedAccess(organizationId, appId);
    const search = peopleSearch.safeParse({ query, limit: 5 });

    return answer(
      search.success
        ? await runtime.directory.people.search(organization, search.data)
        : Result.ok({ people: [], cursor: null }),
    );
  },
);

// The queries of one page ask together; a page belongs to one organization.
const pageDirectory = async (inputs: readonly { organizationId: string }[]) => {
  const [organizationId, ...others] = new Set(inputs.map((input) => input.organizationId));

  if (!organizationId || others.length) error(400, "Ask for one organization at a time.");

  const { runtime, principal } = await remoteContext({ organizationId });

  return {
    directory: runtime.directory,
    organization: runtime.directory.organizationFor(principal),
  };
};

// Each allowed group's row names it; the rows of a page ask together.
export const getAccessGroup = query.batch(
  organizationSelection.extend({ id: directoryGroup.shape.id }),
  async (inputs) => {
    const { directory, organization } = await pageDirectory(inputs);

    const ids = [...new Set(inputs.map(({ id }) => id))];

    const found = answer(
      await Result.gen(async function* () {
        const scope = yield* organization;
        const groups: z.infer<typeof directoryGroup>[] = [];

        // The directory looks up at most 100 groups at a time; a rule can list more.
        for (let start = 0; start < ids.length; start += 100) {
          const page = yield* Result.await(
            directory.groups.lookup(scope, { ids: ids.slice(start, start + 100) }),
          );

          groups.push(...page.groups);
        }

        return Result.ok({ groups });
      }),
    );

    // A group the directory does not know is named by its ID.
    return ({ id }) => ({
      group: found.value?.groups.find((group) => group.id === id) ?? null,
      error: found.error,
    });
  },
);

// Each allowed person's row names them; the rows of a page ask together.
export const getAccessPerson = query.batch(
  organizationSelection.extend({ id: directoryPerson.shape.id }),
  async (inputs) => {
    const { directory, organization } = await pageDirectory(inputs);

    const ids = [...new Set(inputs.map(({ id }) => id))];

    const found = answer(
      await Result.gen(async function* () {
        const scope = yield* organization;
        const people: z.infer<typeof directoryPerson>[] = [];

        // The directory looks up at most 100 people at a time; a rule can name more.
        for (let start = 0; start < ids.length; start += 100) {
          const page = yield* Result.await(
            directory.people.lookup(scope, { ids: ids.slice(start, start + 100) }),
          );

          people.push(...page.people);
        }

        return Result.ok({ people });
      }),
    );

    // A person the directory does not know is named by their ID.
    return ({ id }) => ({
      person: found.value?.people.find((person) => person.id === id) ?? null,
      error: found.error,
    });
  },
);

// The rows of a page and the search results ask for their members together.
export const getGroupMembers = query.batch(
  organizationSelection.extend(groupMembers.shape),
  async (inputs) => {
    const { directory, organization } = await pageDirectory(inputs);

    const answers = await Promise.all(
      inputs.map(async ({ id, limit, cursor }) =>
        answer(
          await Result.gen(async function* () {
            return directory.groups.members(yield* organization, { id, limit, cursor });
          }),
        ),
      ),
    );

    return (_, index) => answers[index] ?? { value: null, error: null };
  },
);

const accessEntry = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("group"), id: appAccessGroup }),
  // A person the page adds is named under the organization's app sign-in.
  z.strictObject({ kind: z.literal("person"), person: appAccessPerson.partial({ issuer: true }) }),
]);

const samePerson = (
  left: { issuer?: string | undefined; subject: string },
  right: z.infer<typeof appAccessPerson>,
) => left.subject === right.subject && (left.issuer ?? right.issuer) === right.issuer;

// One group or person joins or leaves the rule as it stands, so a change made elsewhere is kept.
// Only a removal the administrator sees as the last one may leave the app open to everyone.
export const changeAccess = command(
  appTarget.extend({
    action: z.enum(["add", "remove"]),
    entry: accessEntry,
    last: z.boolean().default(false),
  }),
  async ({ appId, organizationId, action, entry, last }) => {
    const { runtime, principal } = await commandContext({ organizationId });
    const access = queryValue(await runtime.appAccess.read(principal, appId));

    const groups =
      entry.kind === "group"
        ? [
            ...access.groups.filter((group) => group !== entry.id),
            ...(action === "add" ? [entry.id] : []),
          ]
        : access.groups;

    const people =
      entry.kind === "person"
        ? [
            ...access.people.filter((person) => !samePerson(entry.person, person)),
            ...(action === "add" ? [entry.person] : []),
          ]
        : access.people;

    if (
      action === "remove" &&
      !last &&
      !groups.length &&
      !people.length &&
      access.groups.length + access.people.length
    )
      error(
        409,
        "Another change removed the other groups and people, so this would allow everyone. Check the list and try again.",
      );

    queryValue(
      await runtime.appAccess.change(principal, appId, {
        revision: access.revision,
        groups,
        people,
      }),
    );
    await getAppAccess({ appId, organizationId }).refresh();
  },
);

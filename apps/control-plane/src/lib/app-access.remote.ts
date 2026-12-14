import { command, query } from "$app/server";
import { error } from "@sveltejs/kit";
import {
  appAccessGroup,
  appPath,
  directoryGroup,
  groupMembers,
  groupSearch,
  organizationSelection,
} from "@platform/contracts";
import { Result } from "better-result";
import { z } from "zod";
import { commandContext, queryValue, remoteContext } from "#server/remote-support";

const appTarget = appPath.extend(organizationSelection.shape);

export const getAppAccess = query(appTarget, async ({ appId, organizationId }) => {
  const { runtime, principal } = await remoteContext({ organizationId });

  return queryValue(await runtime.appAccess.read(principal, appId));
});

// The page shows why the directory cannot answer in place of its answer.
const answer = <T>(result: Result<T, { message: string }>) =>
  result.isOk()
    ? { value: result.value, error: null }
    : { value: null, error: result.error.message };

// The search also reads the value as a pasted group ID, in the form sign-in reports it.
export const searchAccessGroups = query(
  appTarget.extend({ query: appAccessGroup }),
  async ({ appId, query, organizationId }) => {
    const { runtime, principal } = await remoteContext({ organizationId });
    const access = queryValue(await runtime.appAccess.read(principal, appId));

    if (!access.canManage) error(403, "Only owners and admins can select access groups.");

    const organization = principal.application.organizationId;
    // Each result loads a preview of its members, so the picker asks for a short list.
    const search = groupSearch.safeParse({ query, limit: 8 });

    const [found, named] = await Promise.all([
      search.success
        ? runtime.directory.groups.search(organization, search.data)
        : Result.ok({ groups: [], cursor: null }),
      runtime.directory.groups.named(organization, query),
    ]);

    return { ...answer(found), pasted: named.isOk() ? named.value : null };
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

// Each allowed group's row names it; the rows of a page ask together, in one directory lookup.
export const getAccessGroup = query.batch(
  organizationSelection.extend({ id: directoryGroup.shape.id }),
  async (inputs) => {
    const { directory, organization } = await pageDirectory(inputs);

    const found = answer(
      await Result.gen(async function* () {
        return directory.groups.lookup(yield* organization, {
          ids: [...new Set(inputs.map(({ id }) => id))],
        });
      }),
    );

    // A group the directory does not know is named by its ID.
    return ({ id }) => ({
      group: found.value?.groups.find((group) => group.id === id) ?? null,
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

// One group joins or leaves the list as it stands, so a change made elsewhere is kept. Only a
// removal the administrator sees as the last one may leave the app open to everyone.
export const changeAccessGroup = command(
  appTarget.extend({
    action: z.enum(["add", "remove"]),
    group: appAccessGroup,
    last: z.boolean().default(false),
  }),
  async ({ appId, organizationId, action, group, last }) => {
    const { runtime, principal } = await commandContext({ organizationId });
    const access = queryValue(await runtime.appAccess.read(principal, appId));
    const others = access.groups.filter((current) => current !== group);

    if (
      action === "remove" &&
      !last &&
      !others.length &&
      !access.people.length &&
      access.groups.length
    )
      error(
        409,
        "Another change removed the other groups and people, so this would allow everyone. Check the list and try again.",
      );

    queryValue(
      await runtime.appAccess.change(principal, appId, {
        revision: access.revision,
        groups: action === "add" ? [...others, group] : others,
      }),
    );
    await getAppAccess({ appId, organizationId }).refresh();
  },
);

import { hasAppAccess } from "@platform/contracts";
import { APIError } from "better-auth/api";
import { createAppUserIdentity } from "./app-user-identity.ts";
import type { Principal } from "./identity.ts";
import type { Runtime } from "./runtime-services.ts";

export const homeCatalog = async (
  runtime: Pick<Runtime, "database" | "configuration" | "settings" | "directory" | "apps">,
  principal: Principal,
  appId?: string,
) => {
  const identify = createAppUserIdentity(
    runtime.database.db,
    runtime.configuration,
    runtime.settings,
  );

  const person = await identify(principal).catch((cause) => {
    // Recovery sessions can manage apps without having an app identity.
    if (cause instanceof APIError && cause.status === "FORBIDDEN") return null;
    throw cause;
  });

  if (!person) return [];

  const candidates = (await runtime.apps.homeCandidates(principal, appId)).unwrap();
  const direct = { ...person, groups: [] };

  const ids = candidates.flatMap(({ access }) =>
    hasAppAccess(access, direct) ? [] : access.groups,
  );

  // Only group-dependent grants need a working directory.
  const groups = ids.length
    ? (
        await runtime.directory.groups.memberships(
          principal.application.organizationId,
          person.subject,
          ids,
        )
      ).unwrapOr([])
    : [];

  const caller = { ...person, groups };

  return candidates.filter(({ access }) => hasAppAccess(access, caller)).map(({ entry }) => entry);
};

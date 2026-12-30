import { hasAppAccess } from "@platform/contracts";
import { APIError } from "better-auth/api";
import type { createAppUserIdentity } from "./app-user-identity.ts";
import type { createDirectory } from "./directory.ts";
import type { Principal } from "./identity.ts";

type Access = Parameters<typeof hasAppAccess>[0];

/**
 * Decides which access rules admit a member, with the identity and groups app sign-in would
 * report. Null for someone without an app identity, such as an administrator who signed in
 * to recover access. Groups that cannot be read admit nobody; `unavailable` tells why.
 */
export const createAppAdmission =
  (
    identify: ReturnType<typeof createAppUserIdentity>,
    directory: Pick<ReturnType<typeof createDirectory>, "groups">,
  ) =>
  async (principal: Principal, rules: Access[]) => {
    const person = await identify(principal).catch((cause) => {
      if (cause instanceof APIError && cause.status === "FORBIDDEN") return null;
      throw cause;
    });

    if (!person) return null;
    const direct = { ...person, groups: [] };

    // Only group-dependent grants need a working directory.
    const ids = rules.flatMap((access) => (hasAppAccess(access, direct) ? [] : access.groups));

    const memberships = ids.length
      ? await directory.groups.memberships(
          principal.application.organizationId,
          person.subject,
          ids,
        )
      : null;

    const caller = { ...person, groups: memberships?.unwrapOr([]) ?? [] };

    return {
      admits: (access: Access) => hasAppAccess(access, caller),
      unavailable: memberships?.isErr() ? memberships.error : null,
    };
  };

export type AppAdmission = ReturnType<typeof createAppAdmission>;

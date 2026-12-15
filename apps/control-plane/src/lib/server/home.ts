import { and, eq } from "drizzle-orm";
import { symmetricDecrypt } from "better-auth/crypto";
import { googleGroupsScope } from "@platform/contracts";
import { graphGroups, issuer, providerIdentity } from "@platform/auth-proxy/identity";
import { account, team, teamMember } from "./auth-schema.ts";
import type { Principal } from "./identity.ts";
import type { Runtime } from "./runtime-services.ts";
import type { CatalogCaller } from "./apps.ts";

// Resolve groups only when a published app restricts access. A missing provider
// credential cannot prove group membership, but a direct grant can still match.
export const homeCaller = async (
  runtime: Pick<Runtime, "database" | "configuration" | "settings" | "auth">,
  principal: Principal,
): Promise<CatalogCaller | null> => {
  const { organizationId } = principal.application;
  const { identity, sso, errors, domains } = await runtime.settings.resolve(organizationId);

  if (errors.length) return null;
  const db = runtime.database.db;

  if (!identity) {
    const teams = await db
      .select({ id: team.id })
      .from(teamMember)
      .innerJoin(team, eq(team.id, teamMember.teamId))
      .where(and(eq(teamMember.userId, principal.id), eq(team.organizationId, organizationId)));

    return {
      issuer: runtime.configuration.PLATFORM_URL + "/api/auth",
      subject: principal.id,
      groups: teams.map(({ id }) => id),
    };
  }

  if (!sso) return null;

  const linked = await db
    .select({
      accountId: account.accountId,
      accessToken: account.accessToken,
      accessTokenExpiresAt: account.accessTokenExpiresAt,
      idToken: account.idToken,
    })
    .from(account)
    .where(and(eq(account.userId, principal.id), eq(account.providerId, sso.providerId)));

  const [company] = linked;

  if (!company || linked.length !== 1) return null;
  const caller = { issuer: issuer(identity.provider), subject: company.accountId };
  const empty = { ...caller, groups: [] };

  try {
    const accessToken =
      company.accessToken &&
      (!company.accessTokenExpiresAt || company.accessTokenExpiresAt.getTime() > Date.now())
        ? await symmetricDecrypt({
            data: company.accessToken,
            key: (await runtime.auth.$context).secretConfig,
          })
        : undefined;

    if (identity.provider.type === "entra")
      return accessToken ? { ...caller, groups: await graphGroups(accessToken) } : empty;

    if (!company.idToken) return empty;

    const verified = await providerIdentity(
      identity.provider,
      company.idToken,
      accessToken,
      organizationId,
      domains.filter((domain) => domain.verified).map((domain) => domain.domain),
      identity.scopes?.includes(googleGroupsScope),
    );

    return verified.identity.id === caller.subject
      ? { ...caller, groups: verified.identity.groups }
      : empty;
  } catch {
    return empty;
  }
};

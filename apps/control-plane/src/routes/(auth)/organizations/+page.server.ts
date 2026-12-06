import { getUserSession, pageOrganizations } from "#server/page-auth";
import { localDestination } from "#server/navigation";
import { chosenDestination } from "#lib/workspace-path";
import { getRuntime } from "#server/runtime";
import { sessionSignIn } from "#server/identity";
import type { PageServerLoad } from "./$types";

// A proven company domain names the organization; otherwise the person's first name does.
const suggestedName = (domain: string | null, name: string) => {
  if (domain) {
    const [label = ""] = domain.split(".");

    return label
      .split("-")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ");
  }

  const [first] = name.trim().split(/\s+/);

  // CLI sign-in can store the email address as the name; it makes a poor public address.
  return first && !first.includes("@") ? `${first}'s workspace` : "";
};

export const load: PageServerLoad = async ({ url }) => {
  const runtime = await getRuntime();
  const { user, session } = getUserSession();
  const next = localDestination(url.searchParams.get("next"));
  const signIn = sessionSignIn(user, session);

  const [joinable, creation] = await Promise.all([
    runtime.domainAccess.enabled ? runtime.domainAccess.joinable(signIn) : [],
    runtime.onboarding.domains(signIn),
  ]);

  return {
    organizations: (await pageOrganizations()).map((organization) => ({
      ...organization,
      destination: chosenDestination(next, organization.slug),
    })),
    joinable,
    canCreateOrganization: await runtime.onboarding.available(signIn),
    joinDomain: creation.joinDomain,
    suggestedName: suggestedName(creation.joinDomain, user.name),
    creationRestricted: creation.restricted,
    // New organizations are addressed by their slug on this host.
    host: url.host,
    next,
    // MCP sign-in sends people here to pick the organization a client connects to.
    connecting: new URL(next, "https://navigation.invalid").pathname === "/mcp/sign-in",
  };
};

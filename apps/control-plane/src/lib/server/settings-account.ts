import { companySsoAvailable } from "./sso-policy.ts";
import { and, eq } from "drizzle-orm";
import { companyLoginRevision, type Authentication } from "./auth.ts";
import { account, member } from "./auth-schema.ts";
import type { Principal } from "./identity.ts";
import type { Runtime } from "./runtime.ts";
import { readOrganizationSlug } from "./organization.ts";
import { workspacePath } from "../workspace-path.ts";
import { mcpSubjects } from "./mcp-cli-login.ts";
import { InvalidOperation } from "./errors.ts";

export const readCompanyAccount = async (
  runtime: Runtime,
  principal: Principal,
  session: Authentication["$Infer"]["Session"]["session"] | null,
) => {
  const organizationId = principal.application.organizationId;
  const resolved = await runtime.settings.resolve(organizationId);
  const provider = resolved.sso?.providerId ?? null;
  const slug = await readOrganizationSlug(runtime.database.db, organizationId);

  const linked = provider
    ? await runtime.database.db
        .select({ id: account.id })
        .from(account)
        .where(and(eq(account.userId, principal.id), eq(account.providerId, provider)))
        .limit(1)
    : [];

  return {
    organizationId,
    provider,
    label: resolved.identity?.provider.label ?? null,
    accountUrl: new URL(workspacePath(slug, "/account"), runtime.configuration.PLATFORM_URL).href,
    linked: linked.length > 0,
    tested: Boolean(
      companySsoAvailable(runtime.configuration, resolved.sso) &&
      session?.identityOrganizationId === organizationId &&
      session?.companyConfiguration === companyLoginRevision(resolved.sso),
    ),
  };
};

export const readSettingsAccount = async (
  runtime: Runtime,
  principal: Principal,
  session: Authentication["$Infer"]["Session"]["session"] | null,
) => ({
  view: await runtime.settings.overview(principal),
  ...(await readCompanyAccount(runtime, principal, session)),
  emailSignIn: runtime.emailSignIn,
  platformUrl: runtime.configuration.PLATFORM_URL,
});

// The issuers and subjects the person's MCP authorizations in this organization are kept under.
const assistantSubjects = (runtime: Runtime, principal: Principal) =>
  mcpSubjects(
    runtime.database.db,
    runtime.configuration,
    runtime.settings,
    principal.application.organizationId,
    principal.id,
  );

// The AI assistants the person connected to this organization over MCP.
export const readAssistantConnections = async (runtime: Runtime, principal: Principal) =>
  (
    await Promise.all(
      (await assistantSubjects(runtime, principal)).map((person) =>
        runtime.settings.mcpConnections(principal.application.organizationId, person),
      ),
    )
  )
    .flat()
    // Newest first, so rows keep their place when the list is read again.
    .toSorted(
      (left, right) =>
        right.connectedAt.localeCompare(left.connectedAt) || left.id.localeCompare(right.id),
    );

// The runtime only revokes a connection the person could see listed.
export const disconnectAssistant = async (runtime: Runtime, principal: Principal, id: string) => {
  for (const person of await assistantSubjects(runtime, principal))
    if (await runtime.settings.disconnectMcp(principal.application.organizationId, person, id))
      return;

  throw new InvalidOperation({ code: "NOT_FOUND", message: "This AI assistant is not connected." });
};

const membership = (principal: Principal) =>
  and(
    eq(member.organizationId, principal.application.organizationId),
    eq(member.userId, principal.id),
  );

// Skipping Home's get-started steps is remembered for the member on every device.
export const readGetStartedSkipped = async (runtime: Runtime, principal: Principal) => {
  const [row] = await runtime.database.db
    .select({ skippedAt: member.getStartedSkippedAt })
    .from(member)
    .where(membership(principal));

  return Boolean(row?.skippedAt);
};

export const recordGetStartedSkipped = async (runtime: Runtime, principal: Principal) => {
  await runtime.database.db
    .update(member)
    .set({ getStartedSkippedAt: new Date() })
    .where(membership(principal));
};

import { and, eq, gt, isNotNull, isNull, like, lt } from "drizzle-orm";
import type { AuthContext } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { z } from "zod";
import { mcpStatementOrganization, type mcpCliLogin } from "@platform/auth-proxy/mcp-cli-login";
import { providerIssuer } from "../company-identity.ts";
import type { OrganizationAccess } from "./application-context.ts";
import {
  account,
  deviceCode,
  invitation,
  member,
  organization,
  verification,
} from "./auth-schema.ts";
import { cliClientId } from "./auth-options.ts";
import { authenticationReference } from "./authentication-context.ts";
import type { Configuration } from "./config.ts";
import type { DatabaseExecutor } from "./database.ts";
import type { companyIdentity } from "./company-identity.ts";
import { admitCompanyMember } from "./domain-access.ts";
import { InvalidOperation } from "./errors.ts";
import { ssoDomains } from "./schema.ts";
import { operatorTrustedSso, ssoPolicy } from "./sso-policy.ts";

const prefix = "mcp-cli-login:";

const unknownDevice = () =>
  new APIError("BAD_REQUEST", {
    message: "The CLI's device login is unknown, expired or already used. Run the command again.",
  });

const invalidCode = () =>
  new APIError("BAD_REQUEST", {
    message: "This login code is invalid, expired or already used. Run cli_login again.",
  });

// Declared rather than derived from the settings service: authentication types
// feed the services that settings depend on.
export interface CliLoginSettings {
  resolve(organizationId: string): Promise<{
    identity: z.infer<typeof companyIdentity> | null;
    sso: { providerId: string } | null;
  }>;
  verifyCliLogin(organizationId: string, code: string): Promise<z.infer<typeof mcpCliLogin> | null>;
}

/**
 * The Widefleet user behind an MCP authorization: the account linked to the
 * organization's company SSO, or the Widefleet user when Widefleet is the
 * organization's app identity provider. Membership is the caller's check.
 */
export const mcpAccount = async (
  database: DatabaseExecutor,
  configuration: Pick<Configuration, "PLATFORM_URL">,
  settings: Pick<CliLoginSettings, "resolve">,
  caller: { organizationId: string; issuer: string; subject: string },
) => {
  const { identity, sso } = await settings.resolve(caller.organizationId);

  // Without required company SSO, Widefleet is the organization's app identity provider.
  if (!identity) {
    if (caller.issuer !== `${configuration.PLATFORM_URL}/api/auth`) return null;

    return caller.subject;
  }

  if (!sso || providerIssuer(identity.provider) !== caller.issuer) return null;

  // Company SSO keys accounts by the app identity's subject: the `sub`, or
  // Entra's object ID.
  const users = await database
    .select({ userId: account.userId })
    .from(account)
    .where(and(eq(account.providerId, sso.providerId), eq(account.accountId, caller.subject)));

  return users.length === 1 ? (users[0]?.userId ?? null) : null;
};

/**
 * The issuers and subjects under which a Widefleet user's MCP authorizations in an organization
 * are kept: each one `mcpAccount` maps back to this user.
 */
export const mcpSubjects = async (
  database: DatabaseExecutor,
  configuration: Pick<Configuration, "PLATFORM_URL">,
  settings: Pick<CliLoginSettings, "resolve">,
  organizationId: string,
  userId: string,
) => {
  const { identity, sso } = await settings.resolve(organizationId);

  if (!identity) return [{ issuer: `${configuration.PLATFORM_URL}/api/auth`, subject: userId }];

  if (!sso) return [];

  const linked = await database
    .select({ accountId: account.accountId })
    .from(account)
    .where(and(eq(account.providerId, sso.providerId), eq(account.userId, userId)));

  const owned = await Promise.all(
    linked.map(async ({ accountId }) => {
      const owners = await database
        .select({ userId: account.userId })
        .from(account)
        .where(and(eq(account.providerId, sso.providerId), eq(account.accountId, accountId)));

      // A subject linked to several users is nobody's, as in `mcpAccount`.
      return owners.length === 1 && owners[0]?.userId === userId
        ? [{ issuer: providerIssuer(identity.provider), subject: accountId }]
        : [];
    }),
  );

  return owned.flat();
};

type Accounts = AuthContext["internalAdapter"];

type CompanyLogin = Pick<
  z.infer<typeof mcpCliLogin>,
  "organizationId" | "issuer" | "subject" | "name" | "email"
>;

// Workspace entry through a verified company identity shares account linking, pending
// invitation handling and membership limits across the CLI and the embedded catalog.
export const createCompanyAdmission = (
  database: DatabaseExecutor,
  configuration: Configuration,
  settings: Pick<CliLoginSettings, "resolve">,
  access?: OrganizationAccess,
  allowUser?: (userId: string) => Promise<boolean>,
) => {
  const pendingInvitation = async (organizationId: string, email: string) => {
    const [pending] = await database
      .select({ id: invitation.id })
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, organizationId),
          eq(invitation.email, email.toLowerCase()),
          eq(invitation.status, "pending"),
          gt(invitation.expiresAt, new Date()),
        ),
      )
      .limit(1);

    return Boolean(pending);
  };

  // A first login creates the Widefleet account a first company sign-in would: a new user
  // with the company account, or, where the operator allows linking by email, the company
  // account linked to the user with that address. Other cases, such as a pending invitation,
  // go through the company sign-in in the browser.
  const createCompanyAccount = async (login: CompanyLogin, accounts: Accounts) => {
    const { identity, sso } = await settings.resolve(login.organizationId);

    if (!identity || !sso || !login.email || providerIssuer(identity.provider) !== login.issuer)
      return null;
    const email = login.email.toLowerCase();

    if (await pendingInvitation(login.organizationId, email)) return null;
    const existing = await accounts.findUserByEmail(email);

    if (existing) {
      if (!ssoPolicy(configuration, login.organizationId).allowEmailAccountLinking) return null;
      await accounts.linkAccount({
        userId: existing.user.id,
        providerId: sso.providerId,
        accountId: login.subject,
      });

      return existing.user.id;
    }

    const [proven] = await database
      .select({ domain: ssoDomains.domain })
      .from(ssoDomains)
      .where(
        and(
          eq(ssoDomains.organizationId, login.organizationId),
          eq(ssoDomains.domain, email.slice(email.lastIndexOf("@") + 1)),
          isNotNull(ssoDomains.verifiedAt),
        ),
      )
      .limit(1);

    const trusted = Boolean(proven) || operatorTrustedSso(configuration, login.organizationId);

    const created = await accounts.createOAuthUser(
      { email, name: login.name || email, emailVerified: trusted },
      { providerId: sso.providerId, accountId: login.subject },
    );

    return created.user.id;
  };

  // Like a company sign-in, a first login adds the person to the organization unless an
  // invitation names their role.
  const membership = async (login: CompanyLogin, userId: string) => {
    const [current] = await database
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.userId, userId), eq(member.organizationId, login.organizationId)));

    if (current) return true;
    const { identity } = await settings.resolve(login.organizationId);

    if (!identity || !login.email || (await pendingInvitation(login.organizationId, login.email)))
      return false;

    try {
      await admitCompanyMember(database, login.organizationId, userId);
    } catch (cause) {
      if (cause instanceof InvalidOperation) return false;
      throw cause;
    }

    return true;
  };

  return async (login: CompanyLogin, accounts: Accounts) => {
    const { organizationId } = login;

    if (
      access &&
      !(await access.filterOrganizations([{ id: organizationId }])).includes(organizationId)
    )
      return null;

    const userId =
      (await mcpAccount(database, configuration, settings, login)) ??
      (await createCompanyAccount(login, accounts));

    if (!userId || (allowUser && !(await allowUser(userId)))) return null;

    return (await membership(login, userId)) ? userId : null;
  };
};

// Signs a CLI in as the user behind an MCP authorization. The MCP server signs a
// short-lived code; the edge verifies it here and this approves the CLI's own
// device request, so token issuance stays on the normal device grant.
export const createMcpCliLogin = (
  database: DatabaseExecutor,
  configuration: Configuration,
  settings: CliLoginSettings,
  access?: OrganizationAccess,
) => {
  const admit = createCompanyAdmission(database, configuration, settings, access);

  return {
    async redeem(code: string, userCode: string, accounts: Accounts) {
      const organizationId = mcpStatementOrganization(code);

      if (!organizationId) throw invalidCode();
      const login = await settings.verifyCliLogin(organizationId, code);

      if (!login || login.organizationId !== organizationId) throw invalidCode();

      // Nothing is written for a CLI whose device request no longer waits.
      const waiting = and(
        eq(deviceCode.userCode, userCode),
        eq(deviceCode.status, "pending"),
        eq(deviceCode.oauthClientId, cliClientId),
        isNull(deviceCode.userId),
        gt(deviceCode.expiresAt, new Date()),
      );

      const [device] = await database
        .select({ id: deviceCode.id })
        .from(deviceCode)
        .where(waiting)
        .limit(1);

      if (!device) throw unknownDevice();

      // Each code works once, also when a later step fails.
      await database.transaction(async (transaction) => {
        await transaction
          .delete(verification)
          .where(and(like(verification.id, `${prefix}%`), lt(verification.expiresAt, new Date())));

        const used = await transaction
          .insert(verification)
          .values({
            id: prefix + login.id,
            identifier: prefix + login.id,
            value: "",
            expiresAt: new Date(login.expiresAt),
          })
          .onConflictDoNothing()
          .returning({ id: verification.id });

        // Expired use records are removed above, so an expired code must not claim its ID again.
        if (!used.length || login.expiresAt <= Date.now()) throw invalidCode();
      });

      const userId = await admit(login, accounts);

      if (!userId) {
        // A company sign-in in the browser covers the remaining cases, such as accepting a
        // pending invitation. The link opens that organization's sign-in.
        const [current] = await database
          .select({ slug: organization.slug })
          .from(organization)
          .where(eq(organization.id, organizationId));

        const signInUrl = new URL("/sign-in", configuration.PLATFORM_URL);

        if (current) signInUrl.searchParams.set("organization", current.slug);

        throw new APIError("FORBIDDEN", {
          message: `No Widefleet account in this organization matches this sign-in yet. Open ${signInUrl.href} and sign in once, then run cli_login again.`,
        });
      }

      const approved = await database
        .update(deviceCode)
        .set({
          status: "approved",
          userId,
          // Like an SSO session, a company login keeps its organization as authority.
          referenceId: authenticationReference(userId, organizationId),
          sessionId: null,
          authTime: new Date(),
        })
        .where(waiting)
        .returning({ id: deviceCode.id });

      if (!approved.length) throw unknownDevice();

      return { success: true };
    },
  };
};

export const mcpCliLoginPlugin = (login: ReturnType<typeof createMcpCliLogin>) => ({
  id: "mcp-cli-login",
  // Hosted installations provide one Cloudflare binding per policy; reuse an existing one.
  rateLimit: [{ pathMatcher: (path: string) => path === "/mcp/cli-login", window: 60, max: 5 }],
  endpoints: {
    redeemMcpCliLogin: createAuthEndpoint(
      "/mcp/cli-login",
      {
        method: "POST",
        body: z.object({ code: z.string().max(4096), user_code: z.string().min(1).max(128) }),
      },
      async (context) => {
        context.setHeader("cache-control", "no-store");

        return context.json(
          await login.redeem(
            context.body.code,
            context.body.user_code,
            context.context.internalAdapter,
          ),
        );
      },
    ),
  },
});

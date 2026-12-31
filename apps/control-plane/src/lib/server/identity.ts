import { companySignInLimit, companySsoAvailableSql, type SignIn } from "./sso-policy.ts";
import { buildSignIn, isBuildToken } from "./build-tokens.ts";
import type { SecretEncryption } from "./secret-encryption.ts";
import { accessTokenVerifier, InvalidAccessToken } from "./access-token.ts";
import { copilotTokenUser, isEntraToken } from "./copilot-token.ts";
import { createCompanyAdmission, mcpAccount, type CliLoginSettings } from "./mcp-cli-login.ts";
import { Result, TaggedError, type InferOk } from "better-result";
import { eq, sql } from "drizzle-orm";
import { organizationLogo } from "../organization-logo.ts";
import { member, user, organization, ssoProvider } from "./auth-schema.ts";
import {
  installationOrganizationId,
  organizationRole,
  organizationRoles,
} from "../organization.ts";
import type { Authentication } from "./auth.ts";
import type { Configuration } from "./config.ts";
import type { Database } from "./database.ts";
import type { OrganizationAccess } from "./application-context.ts";
import { organizationRuntimes, organizationSettings } from "./schema.ts";
import { DatabaseUnavailable } from "./errors.ts";
import { observe, type Observation } from "./observation.ts";

// Page requests read the sign-in from their session instead of a token.
export const sessionSignIn = (
  person: { id: string },
  session: { identityOrganizationId?: string | null | undefined; recovery?: boolean | undefined },
) => ({
  userId: person.id,
  identityOrganizationId: session.identityOrganizationId ?? null,
  recovery: session.recovery === true,
});

export class AuthenticationFailed extends TaggedError("AuthenticationFailed")<{
  code: "UNAUTHORIZED" | "FORBIDDEN" | "ORGANIZATION_REQUIRED" | "SSO_REQUIRED";
  message: string;
  organizationSlug?: string;
}> {}

// Only Widefleet's own copy is shown, never another address stored in the column.
const logo = (value: string | null) => organizationLogo.nullable().catch(null).parse(value);

/** A sign-in; that of a build names the app it is confined to. */
const verifiedSignIn = (signIn: SignIn, buildAppId?: string): SignIn & { buildAppId?: string } =>
  buildAppId ? { ...signIn, buildAppId } : signIn;

export const createIdentityService = (
  auth: Authentication,
  database: Database,
  configuration: Configuration,
  access: OrganizationAccess = {
    filterOrganizations: async () => [installationOrganizationId],
    defaultOrganizationId: installationOrganizationId,
  },
  allowUser?: (userId: string) => Promise<boolean>,
  /** Opens build tokens; without it, builds cannot authenticate. */
  encryption?: SecretEncryption,
  /** Resolves company SSO; without it, Copilot connector tokens cannot authenticate. */
  companySettings?: Pick<CliLoginSettings, "resolve">,
  observation?: Observation,
) => {
  const verifyToken = accessTokenVerifier(auth, configuration);

  const memberships = (signIn: SignIn) =>
    Result.tryPromise({
      try: async () => {
        const limit = await companySignInLimit(database, signIn);

        const records = await database
          .select({
            id: user.id,
            name: user.name,
            email: user.email,
            role: member.role,
            organizationId: organization.id,
            organizationName: organization.name,
            organizationSlug: organization.slug,
            organizationLogo: organization.logo,
            ssoRequired: sql<boolean>`coalesce(${companySsoAvailableSql(configuration)} AND ${organizationSettings.ssoRequired}, false)`,
          })
          .from(user)
          .innerJoin(member, eq(member.userId, user.id))
          .innerJoin(organization, eq(organization.id, member.organizationId))
          .innerJoin(organizationRuntimes, eq(organizationRuntimes.organizationId, organization.id))
          .leftJoin(ssoProvider, eq(ssoProvider.organizationId, organization.id))
          .leftJoin(organizationSettings, eq(organizationSettings.organizationId, organization.id))
          .where(eq(user.id, signIn.userId))
          .orderBy(organization.name, organization.id);

        const admitted = new Set(
          await access.filterOrganizations(
            records.map((record) => ({
              id: record.organizationId,
            })),
          ),
        );

        // An extension can narrow membership access, never grant membership itself.
        return records.flatMap((record) => {
          const role = organizationRole.safeParse(record.role);

          return admitted.has(record.organizationId) &&
            role.success &&
            (limit === null || limit === record.organizationId)
            ? [{ ...record, role: role.data }]
            : [];
        });
      },
      catch: (cause) =>
        new DatabaseUnavailable({ message: "Could not read organization access", cause }),
    });

  // A selection names an organization by ID, as API clients do, or by the slug in a page URL.
  // Without one, the extension's default or the member's only organization applies.
  const resolveMember = (
    signIn: SignIn,
    selection: { organizationId: string | null } | { organizationSlug: string },
  ) =>
    Result.gen(async function* () {
      const records = yield* Result.await(memberships(signIn));
      const requested = "organizationId" in selection ? selection.organizationId : undefined;

      const selected =
        requested === undefined ? undefined : (requested ?? access.defaultOrganizationId ?? null);

      const matching =
        "organizationSlug" in selection
          ? records.filter((record) => record.organizationSlug === selection.organizationSlug)
          : selected === null
            ? records
            : records.filter((record) => record.organizationId === selected);

      if (selected === null && matching.length !== 1)
        return yield* new AuthenticationFailed({
          code: "ORGANIZATION_REQUIRED",
          message:
            "Select an organization. API clients must send X-Widefleet-Organization; CLI users can pass --organization ID.",
        });

      const record = matching[0];

      if (!record || matching.length !== 1) {
        const named =
          "organizationSlug" in selection ? selection.organizationSlug : (requested ?? undefined);

        // Only an organization the caller named is recorded, so a denied default stays silent.
        if (named !== undefined)
          observe(observation, {
            event: "organization_access_denied",
            id: crypto.randomUUID(),
            userId: signIn.userId,
            properties: {
              requested_organization: named.slice(0, 100),
              selection: "organizationSlug" in selection ? "slug" : "id",
            },
          });

        return yield* new AuthenticationFailed({
          code: "FORBIDDEN",
          message: "This organization is unavailable or you are no longer a member",
        });
      }

      if (record.ssoRequired && signIn.identityOrganizationId !== record.organizationId)
        return yield* new AuthenticationFailed({
          code: "SSO_REQUIRED",
          organizationSlug: record.organizationSlug,
          message: `Sign in with company SSO for ${record.organizationName}. Open /sign-in?organization=${encodeURIComponent(record.organizationSlug)} before authorizing the CLI.`,
        });

      const admin = organizationRoles[record.role].authorize({ installation: ["manage"] }).success;

      return Result.ok({
        principal: {
          id: record.id,
          name: record.name,
          email: record.email,
          role: record.role,
          admin: record.organizationId === installationOrganizationId && admin,
          application: {
            organizationId: record.organizationId,
            admin,
          },
          creator: organizationRoles[record.role].authorize({ app: ["create"] }).success,
        },
        organization: {
          id: record.organizationId,
          name: record.organizationName,
          slug: record.organizationSlug,
          logo: logo(record.organizationLogo),
        },
      });
    });

  const resolveUser = (signIn: SignIn, organizationId: string | null) =>
    resolveMember(signIn, { organizationId }).then((result) =>
      result.map(({ principal }) => principal),
    );

  // Build tokens act only through callers that confine them to their app.
  const verify = (
    request: Request,
    scope: "platform:read" | "platform:write" | "network:manage",
    builds = false,
  ) =>
    Result.gen(async function* () {
      const authorization = request.headers.get("authorization");

      if (authorization !== null) {
        if (!authorization.startsWith("Bearer ")) {
          return yield* new AuthenticationFailed({
            code: "UNAUTHORIZED",
            message: "A Bearer access token is required",
          });
        }

        const bearer = authorization.slice(7);

        if (isBuildToken(bearer)) {
          if (!builds)
            return yield* new AuthenticationFailed({
              code: "FORBIDDEN",
              message: "Build tokens only deploy their app",
            });

          if (scope === "network:manage")
            return yield* new AuthenticationFailed({
              code: "FORBIDDEN",
              message: "Builds cannot manage network access",
            });

          const build = yield* Result.await(
            Result.tryPromise({
              try: async () => (encryption ? buildSignIn(database, encryption, bearer) : null),
              catch: (cause) =>
                new DatabaseUnavailable({ message: "Could not verify the build", cause }),
            }),
          );

          if (!build || (allowUser && !(await allowUser(build.signIn.userId))))
            return yield* new AuthenticationFailed({
              code: "UNAUTHORIZED",
              message: "The build has finished",
            });

          if (scope === "platform:read" && !build.reads)
            return yield* new AuthenticationFailed({
              code: "FORBIDDEN",
              message: "The build's starter cannot read with the credential that started it",
            });

          return Result.ok(verifiedSignIn(build.signIn, build.appId));
        }

        // A Copilot connector forwards the user's Entra token for the organization's
        // company SSO registration; the token itself names no Widefleet organization.
        if (companySettings && isEntraToken(bearer)) {
          if (scope === "network:manage")
            return yield* new AuthenticationFailed({
              code: "FORBIDDEN",
              message: "Microsoft tokens cannot manage network access",
            });

          const organizationId = request.headers.get("x-widefleet-organization");

          if (!organizationId)
            return yield* new AuthenticationFailed({
              code: "ORGANIZATION_REQUIRED",
              message: "Name the organization with X-Widefleet-Organization",
            });

          const userId = yield* Result.await(
            Result.tryPromise({
              try: () => copilotTokenUser(database, companySettings, organizationId, bearer),
              catch: (cause) =>
                new DatabaseUnavailable({ message: "Could not verify the Microsoft token", cause }),
            }),
          );

          // Like interactive company sign-in, only an admitted organization authenticates.
          const admitted = yield* Result.await(
            Result.tryPromise({
              try: () => access.filterOrganizations([{ id: organizationId }]),
              catch: (cause) =>
                new DatabaseUnavailable({ message: "Could not read organization access", cause }),
            }),
          );

          if (
            !userId ||
            !admitted.includes(organizationId) ||
            (allowUser && !(await allowUser(userId)))
          )
            return yield* new AuthenticationFailed({
              code: "UNAUTHORIZED",
              message: "Invalid or expired access token",
            });

          // The organization's company SSO authenticated this sign-in.
          return Result.ok(
            verifiedSignIn({ userId, identityOrganizationId: organizationId, recovery: false }),
          );
        }

        const verified = yield* Result.await(
          Result.tryPromise({
            try: () => verifyToken(bearer),
            catch: (cause) =>
              cause instanceof InvalidAccessToken
                ? new AuthenticationFailed({
                    code: "UNAUTHORIZED",
                    message: "Invalid or expired access token",
                  })
                : new DatabaseUnavailable({ message: "Could not read the signing keys", cause }),
          }),
        );

        if (!verified.scope.split(" ").includes(scope)) {
          return yield* new AuthenticationFailed({
            code: "FORBIDDEN",
            message: "The access token lacks the required scope",
          });
        }

        const [current] = yield* Result.await(
          Result.tryPromise({
            try: () => database.select({ id: user.id }).from(user).where(eq(user.id, verified.sub)),
            catch: (cause) =>
              new DatabaseUnavailable({ message: "Could not verify the current user", cause }),
          }),
        );

        if (!current || (allowUser && !(await allowUser(current.id))))
          return yield* new AuthenticationFailed({
            code: "UNAUTHORIZED",
            message: "The account is unavailable",
          });

        // Recovery cannot authorize tokens, so a token's authority is always a company or none.
        return Result.ok(
          verifiedSignIn({
            userId: current.id,
            identityOrganizationId: verified.authority.organizationId,
            recovery: false,
          }),
        );
      }

      if (
        scope !== "platform:read" &&
        request.headers.get("origin") !== configuration.PLATFORM_URL
      ) {
        return yield* new AuthenticationFailed({
          code: "FORBIDDEN",
          message: "A same-origin request is required",
        });
      }

      const session = yield* Result.await(
        Result.tryPromise({
          try: () => auth.api.getSession({ headers: request.headers }),
          catch: (cause) =>
            new DatabaseUnavailable({ message: "Could not verify the session", cause }),
        }),
      );

      if (!session || (allowUser && !(await allowUser(session.user.id)))) {
        return yield* new AuthenticationFailed({
          code: "UNAUTHORIZED",
          message: "Sign in to continue",
        });
      }

      return Result.ok(verifiedSignIn(sessionSignIn(session.user, session.session)));
    });

  // Requests name their organization with X-Widefleet-Organization. Without it, the
  // extension's default or the member's only organization applies.
  // With `builds`, a build's principal names the app it may act on, which the caller enforces.
  const authenticate = (
    request: Request,
    scope: "platform:read" | "platform:write" | "network:manage",
    builds = false,
  ) =>
    Result.gen(async function* () {
      const verified = yield* Result.await(verify(request, scope, builds));

      const principal = yield* Result.await(
        resolveUser(verified, request.headers.get("x-widefleet-organization")),
      );

      const confined: typeof principal & { buildAppId?: string } = verified.buildAppId
        ? { ...principal, buildAppId: verified.buildAppId }
        : principal;

      return Result.ok(confined);
    });

  const listOrganizations = (signIn: SignIn) =>
    Result.gen(async function* () {
      const records = yield* Result.await(memberships(signIn));

      return Result.ok(
        records.map((record) => ({
          id: record.organizationId,
          name: record.organizationName,
          slug: record.organizationSlug,
          logo: logo(record.organizationLogo),
          role: record.role,
          ssoRequired:
            record.ssoRequired === true && signIn.identityOrganizationId !== record.organizationId,
        })),
      );
    });

  const organizations = (request: Request) =>
    Result.gen(async function* () {
      const verified = yield* Result.await(verify(request, "platform:read"));

      return Result.ok(yield* Result.await(listOrganizations(verified)));
    });

  return {
    admitCompanyUser: companySettings
      ? createCompanyAdmission(database, configuration, companySettings, access, allowUser)
      : null,
    async companyMember(caller: { organizationId: string; issuer: string; subject: string }) {
      if (!companySettings) return null;
      const userId = await mcpAccount(database, configuration, companySettings, caller);

      if (!userId || (allowUser && !(await allowUser(userId)))) return null;
      const { organizationId } = caller;

      const membership = await resolveMember(
        { userId, identityOrganizationId: organizationId, recovery: false },
        { organizationId },
      );

      return membership.isOk() ? membership.value : null;
    },
    authenticate,
    organizations,
    authenticateUser: verify,
    principal: resolveUser,
    member: resolveMember,
    listOrganizations,
  };
};

export type IdentityService = ReturnType<typeof createIdentityService>;

export type Principal = InferOk<Awaited<ReturnType<IdentityService["authenticate"]>>>;

export type AuthenticatedUser = InferOk<Awaited<ReturnType<IdentityService["authenticateUser"]>>>;

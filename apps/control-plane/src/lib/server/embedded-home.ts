import { base64url } from "jose";
import { z } from "zod";
import { error } from "@sveltejs/kit";
import { authConfiguration } from "@platform/auth-proxy";
import { EmbeddedSignInFailure, entraIdentity } from "@platform/auth-proxy/embedded";
import { issuer } from "@platform/auth-proxy/identity";
import { openSession, sealSession, type SessionCookie } from "@platform/auth-proxy/session-cookie";
import { organizationIdentifier } from "@platform/contracts";
import { appCallbackUrl } from "./app-sign-in.ts";
import { mcpAccount } from "./mcp-cli-login.ts";
import type { Runtime } from "./runtime-services.ts";

export const embeddedHome = async (
  runtime: Pick<Runtime, "database" | "settings" | "configuration" | "identity" | "auth" | "apps">,
  organizationId: string,
) => {
  if (!organizationIdentifier.safeParse(organizationId).success) error(404, "Unknown organization");
  const { identity, errors } = await runtime.settings.resolve(organizationId);

  if (errors.length) error(503, "Company sign-in is unavailable");

  if (identity?.provider.type !== "entra" || !identity.embeddingOrigins.length)
    error(404, "Embedded Home is unavailable");
  const { configuration, auth } = runtime;
  const context = await auth.$context;

  const cookieSecret = base64url.encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(context.secret))),
  );

  const config = authConfiguration.parse({
    organizationId,
    provider: identity.provider,
    ...identity.management,
    cookieSecret,
    embeddingOrigins: identity.embeddingOrigins,
    domain: configuration.APP_DOMAIN,
    redirectUrl: appCallbackUrl(configuration, organizationId),
  });

  // This cookie proves only the catalog caller. It cannot authenticate to the
  // management API, and a normal workspace cookie cannot replace it.
  const cookie: SessionCookie = {
    name: "__Secure-widefleet-home-" + organizationId,
    purpose: "widefleet embedded home",
    issuer: configuration.PLATFORM_URL,
    audience: organizationId,
    attributes: (age) =>
      `Path=/organizations/${organizationId}/embed; Max-Age=${age}; Secure; HttpOnly; SameSite=None; Partitioned`,
  };

  const company = issuer(config.provider);

  return {
    origins: identity.embeddingOrigins,
    authOrigin: new URL(config.redirectUrl).origin,
    async signIn(request: Request) {
      if (
        request.headers.get("origin") !== configuration.PLATFORM_URL ||
        request.headers.get("content-type")?.split(";")[0] !== "application/json"
      )
        error(403, "Invalid sign-in request");

      const input = z
        .object({ token: z.string().min(1).max(16384) })
        .safeParse(await request.json().catch(() => null));

      if (!input.success) error(400, "Missing host token");

      const verified = await entraIdentity(config, input.data.token, null).catch((cause) => {
        if (cause instanceof EmbeddedSignInFailure) error(cause.status, cause.code);
        throw cause;
      });

      const person = verified.identity;

      const userId = await runtime.identity.admitCompanyUser?.(
        {
          organizationId,
          issuer: company,
          subject: person.id,
          name: person.name,
          email: person.email,
        },
        context.internalAdapter,
      );

      if (!userId) error(403, "Sign in to the workspace to finish joining the organization.");
      const headers = new Headers({ "cache-control": "private, no-store" });

      for (const value of await sealSession(
        config,
        cookie,
        person,
        verified.expiresAt,
        request.headers,
      ))
        headers.append("set-cookie", value);

      return new Response(null, { status: 204, headers });
    },
    async catalog(request: Request, appId?: string) {
      const person = await openSession(config, cookie, request.headers);

      if (!person) error(401, "Sign in to see your apps");
      const caller = { issuer: company, subject: person.id, groups: person.groups };

      const userId = await mcpAccount(runtime.database.db, configuration, runtime.settings, {
        organizationId,
        ...caller,
      });

      if (!userId || (runtime.identity.allowUser && !(await runtime.identity.allowUser(userId))))
        error(403, "Account unavailable");

      const member = await runtime.identity.member(
        { userId, identityOrganizationId: organizationId, recovery: false },
        { organizationId },
      );

      if (member.isErr()) error(403, "Organization unavailable");
      const { principal, organization } = member.value;
      const catalog = await runtime.apps.catalog(principal, async () => caller, appId);

      if (catalog.isErr()) error(503, "Catalog unavailable");

      const apps = catalog.value
        .filter((app) => !app.connector)
        .map(({ id, displayName, description, hostname, url }) => ({
          id,
          displayName,
          description,
          hostname,
          url,
        }));

      return { principal, apps, name: organization.name };
    },
  };
};

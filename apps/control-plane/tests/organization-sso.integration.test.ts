import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEVICE_CODE_GRANT_TYPE } from "@better-auth/oauth-provider";
import { decodeJwt } from "jose";
import { and, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { createHash, randomBytes } from "node:crypto";
import { createTestEnvironment } from "./environment.ts";
import { createIdentityProvider } from "./edge/auth-proxy-idp.ts";
import { createAuthentication } from "../src/lib/server/auth.ts";
import { apiResource, cliClientId } from "../src/lib/server/auth-options.ts";
import { createIdentityService } from "../src/lib/server/identity.ts";
import {
  invitation,
  member,
  oauthRefreshToken,
  organization,
  session,
  ssoProvider,
  team,
  teamMember,
  user,
} from "../src/lib/server/auth-schema.ts";
import { organizationRuntimes, organizationSettings } from "../src/lib/server/schema.ts";
import { registerAppLogin, readAppLogin } from "../src/lib/server/app-login-client.ts";
import { readUserPicture, saveUserPicture, tokenViewer } from "../src/lib/server/user-pictures.ts";
import {
  createInvitationService,
  prepareOrganizationInvitation,
} from "../src/lib/server/members.ts";
import { createOnboardingService } from "../src/lib/server/onboarding.ts";

const cookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .filter((cookie) => !cookie.includes("Max-Age=0"))
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

const deviceResponse = z.object({ device_code: z.string(), user_code: z.string() });

const tokenResponse = z.object({ access_token: z.string(), refresh_token: z.string() });

describe("Organization SSO authority across browser and CLI sessions", () => {
  let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
  let auth: ReturnType<typeof createAuthentication>;
  let identity: ReturnType<typeof createIdentityService>;
  let firstProvider: Awaited<ReturnType<typeof createIdentityProvider>>;
  let secondProvider: Awaited<ReturnType<typeof createIdentityProvider>>;
  let userId: string;
  let firstCookie: string;
  let secondCookie: string;
  const firstOrg = crypto.randomUUID();
  const secondOrg = crypto.randomUUID();
  const origin = "http://localhost:25430";
  const authUrl = `${origin}/api/auth`;

  const request = (
    path: string,
    body?: URLSearchParams | z.infer<ReturnType<typeof z.json>>,
    cookie = "",
  ) => {
    const headers = new Headers({ origin, cookie, accept: "application/json" });

    if (body)
      headers.set(
        "content-type",
        body instanceof URLSearchParams ? "application/x-www-form-urlencoded" : "application/json",
      );

    return auth.handler(
      new Request(`${authUrl}${path}`, {
        method: body ? "POST" : "GET",
        headers,
        body: body ? (body instanceof URLSearchParams ? body : JSON.stringify(body)) : null,
      }),
    );
  };

  const redirect = async (response: Response) => {
    if (response.status === 302 || response.status === 303)
      return z.string().parse(response.headers.get("location"));
    const raw = await response.text();
    expect(raw, `status ${response.status}`).not.toBe("");
    const body: unknown = JSON.parse(raw);
    expect(response.status, JSON.stringify(body)).toBe(200);

    return z.object({ url: z.string() }).parse(body).url;
  };

  const loginCompany = async (providerId: string) => {
    const started = await request("/sign-in/sso", {
      providerId,
      callbackURL: `${origin}/`,
    });

    const target = await redirect(started);
    const authorized = await fetch(target, { redirect: "manual" });
    expect(authorized.status, await authorized.clone().text()).toBe(302);
    const callback = z.string().parse(authorized.headers.get("location"));

    const completed = await auth.handler(
      new Request(callback, { headers: { cookie: cookies(started) } }),
    );

    expect(completed.headers.get("location"), await completed.clone().text()).toBe(`${origin}/`);
    const result = cookies(completed);
    const current = await auth.api.getSession({ headers: new Headers({ cookie: result }) });
    expect(current?.user.id).toBe(userId);

    return { cookie: result, current };
  };

  const start = async () => {
    const response = await request(
      "/device/code",
      new URLSearchParams({
        client_id: cliClientId,
        scope: "openid offline_access platform:read platform:write",
        resource: apiResource(environment.configuration),
      }),
    );

    expect(response.status, await response.clone().text()).toBe(200);

    return deviceResponse.parse(await response.json());
  };

  const consent = async (code: string, cookie: string) => {
    const response = await request(
      `/device?user_code=${encodeURIComponent(code)}`,
      undefined,
      cookie,
    );

    expect(response.status, await response.clone().text()).toBe(200);

    return code;
  };

  const approve = (code: string, cookie: string, accept = true) =>
    request(accept ? "/device/approve" : "/device/deny", { userCode: code }, cookie);

  const confirmed = async (response: Response) => {
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({ success: true });
  };

  const poll = (code: string) =>
    request(
      "/oauth2/token",
      new URLSearchParams({
        grant_type: DEVICE_CODE_GRANT_TYPE,
        client_id: cliClientId,
        device_code: code,
      }),
    );

  const refresh = (token: string) =>
    request(
      "/oauth2/token",
      new URLSearchParams({
        grant_type: "refresh_token",
        client_id: cliClientId,
        refresh_token: token,
      }),
    );

  const access = (token: string, organizationId: string) =>
    identity.authenticate(
      new Request(`${apiResource(environment.configuration)}/me`, {
        headers: { authorization: `Bearer ${token}`, "x-widefleet-organization": organizationId },
      }),
      "platform:read",
    );

  const guestDomain = (providerId: string) =>
    environment.database.db
      .update(ssoProvider)
      .set({ domain: "partner.test", domainVerified: true })
      .where(eq(ssoProvider.providerId, providerId));

  beforeAll(async () => {
    environment = await createTestEnvironment(origin);
    firstProvider = await createIdentityProvider(`${authUrl}/sso/callback/company-alpha`, false);
    secondProvider = await createIdentityProvider(`${authUrl}/sso/callback/company-bravo`, false);

    auth = createAuthentication(environment.configuration, environment.database.db, {
      organizationAccess: {
        filterOrganizations: async (candidates) => candidates.map((candidate) => candidate.id),
      },
    });
    identity = createIdentityService(auth, environment.database.db, environment.configuration, {
      filterOrganizations: async (candidates) => candidates.map((candidate) => candidate.id),
    });
    const user = environment.users.createUser({ email: "user@example.test", emailVerified: true });
    await environment.users.saveUser(user);
    userId = user.id;

    for (const [index, id] of [firstOrg, secondOrg].entries()) {
      await environment.database.db.insert(organization).values({
        id,
        slug: `company-check-${index}`,
        name: `Fixture ${index}`,
        createdAt: new Date(),
      });
      await environment.database.db.insert(organizationRuntimes).values({ organizationId: id });
      await environment.database.db
        .insert(organizationSettings)
        .values({ organizationId: id, settings: {}, ssoRequired: true });
      await environment.database.db.insert(member).values({
        id: crypto.randomUUID(),
        userId,
        organizationId: id,
        role: "owner",
        createdAt: new Date(),
      });
      const provider = [firstProvider, secondProvider][index];

      if (!provider) throw new Error("Missing synthetic provider");
      const { adapter } = await auth.$context;
      await adapter.create({
        model: "ssoProvider",
        data: {
          providerId: index === 0 ? "company-alpha" : "company-bravo",
          organizationId: id,
          issuer: provider.origin,
          domain: "example.test",
          domainVerified: true,
          oidcConfig: JSON.stringify({
            clientId: "app-login",
            clientSecret: "synthetic-client-secret",
            issuer: provider.origin,
            discoveryEndpoint: `${provider.origin}/.well-known/openid-configuration`,
            pkce: true,
            scopes: ["openid", "profile", "email"],
            mapping: { email: "mail", name: "display_name" },
          }),
        },
      });
    }

    const first = await loginCompany("company-alpha");
    firstCookie = first.cookie;
    expect(first.current?.session.identityOrganizationId).toBe(firstOrg);
    const second = await loginCompany("company-bravo");
    secondCookie = second.cookie;
    expect(second.current?.session.identityOrganizationId).toBe(secondOrg);
    // Both companies keep this person as an external guest: the address is on neither domain.
    await guestDomain("company-alpha");
    await guestDomain("company-bravo");
  });

  afterAll(async () => {
    await firstProvider?.stop();
    await secondProvider?.stop();
    await environment?.close();
  });

  it("preserves the authenticating organization through approval, another login, and refresh", async () => {
    const device = await start();
    const query = await consent(device.user_code, firstCookie);
    await confirmed(await approve(query, firstCookie));
    // A concurrent login must never redefine the already approved grant.
    await loginCompany("company-bravo");
    const issued = await poll(device.device_code);
    expect(issued.status, await issued.clone().text()).toBe(200);
    const tokens = tokenResponse.parse(await issued.json());
    expect(decodeJwt(tokens.access_token)["reference_id"]).toBe(`organization:${firstOrg}`);
    expect((await access(tokens.access_token, firstOrg)).isOk()).toBe(true);
    expect(await access(tokens.access_token, secondOrg)).toMatchObject({
      error: { code: "FORBIDDEN" },
    });
    const renewed = await refresh(tokens.refresh_token);
    expect(renewed.status, await renewed.clone().text()).toBe(200);
    const rotated = tokenResponse.parse(await renewed.json());
    expect(rotated.refresh_token).not.toBe(tokens.refresh_token);
    expect(decodeJwt(rotated.access_token)["reference_id"]).toBe(`organization:${firstOrg}`);
    expect((await access(rotated.access_token, firstOrg)).isOk()).toBe(true);
    expect(await access(rotated.access_token, secondOrg)).toMatchObject({
      error: { code: "FORBIDDEN" },
    });
    expect(
      (
        await identity.organizations(
          new Request(`${apiResource(environment.configuration)}/organizations`, {
            headers: { authorization: `Bearer ${rotated.access_token}` },
          }),
        )
      )
        .unwrap()
        .map((entry) => entry.id),
    ).toEqual([firstOrg]);
  });

  it("issues an independently scoped token for the second company login", async () => {
    const device = await start();
    await confirmed(await approve(await consent(device.user_code, secondCookie), secondCookie));
    const tokens = tokenResponse.parse(await (await poll(device.device_code)).json());
    expect((await access(tokens.access_token, secondOrg)).isOk()).toBe(true);
    expect(await access(tokens.access_token, firstOrg)).toMatchObject({
      error: { code: "FORBIDDEN" },
    });
  });

  it("rejects a foreign browser origin without approving the device", async () => {
    const device = await start();
    await consent(device.user_code, firstCookie);

    const foreign = await auth.handler(
      new Request(`${authUrl}/device/approve`, {
        method: "POST",
        headers: {
          origin: "https://foreign.example.test",
          cookie: firstCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({ userCode: device.user_code }),
      }),
    );

    expect(foreign.status).toBe(403);
    expect(await (await poll(device.device_code)).json()).toMatchObject({
      error: "authorization_pending",
    });
  });

  it("derives authority from the approving session instead of request fields", async () => {
    const device = await start();
    await consent(device.user_code, firstCookie);
    await confirmed(
      await request(
        "/device/approve",
        {
          userCode: device.user_code,
          referenceId: `user:${userId}`,
          organizationId: secondOrg,
          sessionId: "forged-session",
          authTime: new Date(0).toISOString(),
        },
        firstCookie,
      ),
    );
    const tokens = tokenResponse.parse(await (await poll(device.device_code)).json());
    expect(decodeJwt(tokens.access_token)["reference_id"]).toBe(`organization:${firstOrg}`);
    expect(await access(tokens.access_token, secondOrg)).toMatchObject({
      error: { code: "FORBIDDEN" },
    });
  });

  it("keeps the CLI authority after its approving browser session ends", async () => {
    const company = await loginCompany("company-alpha");
    const device = await start();
    await confirmed(await approve(await consent(device.user_code, company.cookie), company.cookie));
    const tokens = tokenResponse.parse(await (await poll(device.device_code)).json());
    await environment.database.db
      .delete(session)
      .where(eq(session.id, z.string().parse(company.current?.session.id)));
    const rotated = tokenResponse.parse(await (await refresh(tokens.refresh_token)).json());
    expect((await access(rotated.access_token, firstOrg)).isOk()).toBe(true);
    expect(await access(rotated.access_token, secondOrg)).toMatchObject({
      error: { code: "FORBIDDEN" },
    });
  });

  it("uses the same company boundary for organization access and discovery", async () => {
    const headers = { cookie: firstCookie, origin, "x-widefleet-organization": secondOrg };

    const request = new Request(`${apiResource(environment.configuration)}/organizations`, {
      headers,
    });

    expect((await identity.organizations(request)).unwrap().map((entry) => entry.id)).toEqual([
      firstOrg,
    ]);
    expect(await identity.authenticate(request, "platform:read")).toMatchObject({
      error: { code: "FORBIDDEN" },
    });

    const own = new Request(request, {
      headers: { ...headers, "x-widefleet-organization": firstOrg },
    });

    expect((await identity.authenticate(own, "platform:read")).isOk()).toBe(true);
  });

  it.each(["/link-social", "/unlink-account", "/get-access-token", "/refresh-token"])(
    "does not let one company session manage another company's linked account: %s",
    async (path) => {
      const response = await request(
        path,
        { provider: "company-bravo", providerId: "company-bravo" },
        firstCookie,
      );

      expect(response.status, await response.clone().text()).toBe(403);
    },
  );

  it.each(["/list-accounts", "/list-sessions", "/revoke-sessions", "/update-user"])(
    "requires independent sign-in for global account management: %s",
    async (path) => {
      const body = path.startsWith("/list-") ? undefined : { name: "Changed by company" };
      const response = await request(path, body, firstCookie);
      expect(response.status, await response.clone().text()).toBe(403);
    },
  );

  it("lets a company login reach other memberships for an address on its verified domain", async () => {
    const personal = crypto.randomUUID();
    await environment.database.db.insert(organization).values({
      id: personal,
      slug: "personal-fixture",
      name: "Personal fixture",
      createdAt: new Date(),
    });
    await environment.database.db.insert(organizationRuntimes).values({ organizationId: personal });
    await environment.database.db.insert(member).values({
      id: crypto.randomUUID(),
      userId,
      organizationId: personal,
      role: "member",
      createdAt: new Date(),
    });

    const browser = (organizationId: string) =>
      new Request(`${apiResource(environment.configuration)}/organizations`, {
        headers: { cookie: firstCookie, origin, "x-widefleet-organization": organizationId },
      });

    const listed = async () =>
      (await identity.organizations(browser(firstOrg)))
        .unwrap()
        .map(({ id, ssoRequired }) => ({ id, ssoRequired }));

    const invited = await environment.database.db.transaction(async (transaction) => {
      const organizationId = crypto.randomUUID();
      await transaction.insert(organization).values({
        id: organizationId,
        slug: "domain-invitation",
        name: "Domain invitation",
        createdAt: new Date(),
      });
      await transaction.insert(organizationRuntimes).values({ organizationId });

      return prepareOrganizationInvitation(transaction, organizationId, environment.owner.id, {
        email: "user@example.test",
        role: "member",
      });
    });

    const invitations = createInvitationService(
      environment.database.db,
      environment.configuration,
      undefined,
      { filterOrganizations: async (candidates) => candidates.map(({ id }) => id) },
    );

    const onboarding = createOnboardingService(
      environment.database.db,
      { publish: () => Promise.reject(new Error("Publication is not expected")) },
      () => Promise.reject(new Error("Creation reached")),
    );

    const signIn = (await identity.authenticateUser(browser(firstOrg), "platform:read")).unwrap();

    const device = await start();
    await confirmed(await approve(await consent(device.user_code, firstCookie), firstCookie));
    const tokens = tokenResponse.parse(await (await poll(device.device_code)).json());
    expect(decodeJwt(tokens.access_token)["reference_id"]).toBe(`organization:${firstOrg}`);
    expect(await listed()).toEqual([{ id: firstOrg, ssoRequired: false }]);
    expect(await access(tokens.access_token, personal)).toMatchObject({
      error: { code: "FORBIDDEN" },
    });
    await expect(invitations.read(signIn, invited.invitation.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(onboarding.create(signIn, { name: "Own", slug: "own" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    try {
      await environment.database.db
        .update(ssoProvider)
        .set({ domain: "example.test" })
        .where(eq(ssoProvider.providerId, "company-alpha"));

      // Another company that requires its own SSO still requires it.
      expect(await listed()).toEqual([
        { id: firstOrg, ssoRequired: false },
        { id: secondOrg, ssoRequired: true },
        { id: personal, ssoRequired: false },
      ]);
      expect((await identity.authenticate(browser(personal), "platform:read")).isOk()).toBe(true);
      expect(await identity.authenticate(browser(secondOrg), "platform:read")).toMatchObject({
        error: { code: "SSO_REQUIRED" },
      });
      expect((await access(tokens.access_token, personal)).isOk()).toBe(true);
      expect(await access(tokens.access_token, secondOrg)).toMatchObject({
        error: { code: "SSO_REQUIRED" },
      });

      expect(await invitations.read(signIn, invited.invitation.id)).toMatchObject({
        organizationName: "Domain invitation",
      });
      await expect(onboarding.create(signIn, { name: "Own", slug: "own" })).rejects.toThrow(
        "Creation reached",
      );

      for (const path of ["/list-accounts", "/list-sessions"])
        expect((await request(path, undefined, firstCookie)).status).toBe(200);
      const renamed = await request("/update-user", { name: "Renamed by owner" }, firstCookie);
      expect(renamed.status, await renamed.clone().text()).toBe(200);

      // The company keeps its address and the person's links to other providers.
      const moved = await request(
        "/change-email",
        { newEmail: "user@elsewhere.test" },
        firstCookie,
      );

      expect(moved.status).toBe(403);
      expect(await moved.json()).toMatchObject({
        message: "Your organization manages this email address",
      });
      expect(
        (await request("/link-social", { provider: "company-bravo" }, firstCookie)).status,
      ).toBe(403);

      // Recovery stays in the organization it opened, even for an address on its domain.
      const recovery = await environment.users.login({ userId });
      await environment.database.db
        .update(session)
        .set({ recovery: true, identityOrganizationId: firstOrg })
        .where(eq(session.token, recovery.token));

      expect(
        (
          await identity.organizations(
            new Request(`${apiResource(environment.configuration)}/organizations`, {
              headers: { cookie: new Headers(recovery.headers).get("cookie") ?? "", origin },
            }),
          )
        )
          .unwrap()
          .map(({ id }) => id),
      ).toEqual([firstOrg]);

      // Losing the domain proof limits existing sessions and tokens again.
      await environment.database.db
        .update(ssoProvider)
        .set({ domainVerified: false })
        .where(eq(ssoProvider.providerId, "company-alpha"));
      expect(await listed()).toEqual([{ id: firstOrg, ssoRequired: false }]);
      expect(await access(tokens.access_token, personal)).toMatchObject({
        error: { code: "FORBIDDEN" },
      });
    } finally {
      await guestDomain("company-alpha");
      await environment.database.db
        .delete(member)
        .where(and(eq(member.userId, userId), eq(member.organizationId, personal)));
    }
  });

  it("leads every personal sign-in of a company address to that company's SSO", async () => {
    const { internalAdapter } = await auth.$context;
    const outsider = environment.users.createUser({ email: "user@elsewhere.test" });
    await environment.users.saveUser(outsider);

    const rule = (domainSsoRequired: boolean) =>
      environment.database.db
        .update(organizationSettings)
        .set({ domainSsoRequired })
        .where(eq(organizationSettings.organizationId, firstOrg));

    const required = { body: { code: "COMPANY_SSO_REQUIRED", providerId: "company-alpha" } };

    try {
      await environment.database.db
        .update(ssoProvider)
        .set({ domain: "example.test" })
        .where(eq(ssoProvider.providerId, "company-alpha"));
      await rule(true);

      // Session creation is the check every personal sign-in method passes.
      await expect(internalAdapter.createSession(userId)).rejects.toMatchObject(required);
      expect(await internalAdapter.createSession(outsider.id)).toMatchObject({
        identityOrganizationId: null,
      });

      // Company SSO, another organization's SSO and recovery remain available.
      expect((await loginCompany("company-alpha")).current?.session.identityOrganizationId).toBe(
        firstOrg,
      );
      expect((await loginCompany("company-bravo")).current?.session.identityOrganizationId).toBe(
        secondOrg,
      );
      // Recovery sessions are created as the recovery command creates them.
      expect(
        await internalAdapter.createSession(userId, true, { recovery: true }, true),
      ).toMatchObject({ recovery: true });

      // An organization the installation does not admit cannot claim the address.
      const excluded = createAuthentication(environment.configuration, environment.database.db, {
        organizationAccess: { filterOrganizations: async () => [] },
      });

      expect(await (await excluded.$context).internalAdapter.createSession(userId)).toBeTruthy();

      // A domain both organizations verified before verification became exclusive still
      // requires the SSO of the one the installation admits.
      await environment.database.db
        .update(ssoProvider)
        .set({ domain: "example.test" })
        .where(eq(ssoProvider.providerId, "company-bravo"));
      await environment.database.db
        .update(organizationSettings)
        .set({ domainSsoRequired: true })
        .where(eq(organizationSettings.organizationId, secondOrg));

      const bravoOnly = createAuthentication(environment.configuration, environment.database.db, {
        organizationAccess: {
          filterOrganizations: async (candidates) =>
            candidates.flatMap(({ id }) => (id === secondOrg ? [id] : [])),
        },
      });

      await expect(
        (await bravoOnly.$context).internalAdapter.createSession(userId),
      ).rejects.toMatchObject({ body: { providerId: "company-bravo" } });
      await guestDomain("company-bravo");

      await environment.database.db
        .update(organizationSettings)
        .set({ ssoRequired: false })
        .where(eq(organizationSettings.organizationId, firstOrg));
      expect(await internalAdapter.createSession(userId)).toBeTruthy();
      await environment.database.db
        .update(organizationSettings)
        .set({ ssoRequired: true })
        .where(eq(organizationSettings.organizationId, firstOrg));
      await rule(false);
      expect(await internalAdapter.createSession(userId)).toBeTruthy();
    } finally {
      await environment.database.db
        .update(organizationSettings)
        .set({ domainSsoRequired: false })
        .where(eq(organizationSettings.organizationId, secondOrg));
      await rule(false);
      await guestDomain("company-alpha");
      await guestDomain("company-bravo");
    }
  });

  it("preserves rejection and blocks replay of a consumed device code", async () => {
    const denied = await start();
    await confirmed(
      await approve(await consent(denied.user_code, firstCookie), firstCookie, false),
    );
    expect(await (await poll(denied.device_code)).json()).toMatchObject({ error: "access_denied" });
    const approved = await start();
    await confirmed(await approve(await consent(approved.user_code, firstCookie), firstCookie));
    expect((await poll(approved.device_code)).status).toBe(200);
    expect((await poll(approved.device_code)).status).toBeGreaterThanOrEqual(400);
  });

  it("blocks recovery sessions from approving CLI credentials", async () => {
    const recovery = await environment.users.login({ userId });
    await environment.database.db
      .update(session)
      .set({ recovery: true })
      .where(eq(session.token, recovery.token));
    const cookie = new Headers(recovery.headers).get("cookie") ?? "";
    const device = await start();
    const result = await approve(await consent(device.user_code, cookie), cookie);
    expect(result.status).toBe(403);
    expect(await (await poll(device.device_code)).json()).toMatchObject({
      error: "authorization_pending",
    });
  });

  it("requires company SSO even when global email login has an existing membership", async () => {
    const global = await environment.users.login({ userId });
    const cookie = new Headers(global.headers).get("cookie") ?? "";
    const device = await start();
    await confirmed(await approve(await consent(device.user_code, cookie), cookie));
    const tokens = tokenResponse.parse(await (await poll(device.device_code)).json());
    expect(decodeJwt(tokens.access_token)["reference_id"]).toBe(`user:${userId}`);
    expect(await access(tokens.access_token, firstOrg)).toMatchObject({
      error: { code: "SSO_REQUIRED" },
    });
    expect(await access(tokens.access_token, secondOrg)).toMatchObject({
      error: { code: "SSO_REQUIRED" },
    });
  });

  it("does not accept tokens without an authentication reference", async () => {
    const now = Math.floor(Date.now() / 1000);

    const { token } = await auth.api.signJWT({
      body: {
        payload: {
          sub: userId,
          aud: apiResource(environment.configuration),
          iss: authUrl,
          iat: now,
          exp: now + 300,
          scope: "platform:read",
        },
      },
    });

    expect(await access(token, firstOrg)).toMatchObject({ error: { code: "UNAUTHORIZED" } });
  });

  it("uses the session at final approval when it changes after opening consent", async () => {
    const device = await start();
    const query = await consent(device.user_code, firstCookie);
    const changed = await approve(query, secondCookie);
    await confirmed(changed);
    const tokens = tokenResponse.parse(await (await poll(device.device_code)).json());
    expect(decodeJwt(tokens.access_token)["reference_id"]).toBe(`organization:${secondOrg}`);
    expect((await access(tokens.access_token, secondOrg)).isOk()).toBe(true);
    expect(await access(tokens.access_token, firstOrg)).toMatchObject({
      error: { code: "FORBIDDEN" },
    });
  });

  it.each(["approve", "deny"])(
    "rejects a stale browser page when attempting to %s",
    async (decision) => {
      const device = await start();
      await consent(device.user_code, firstCookie);
      const original = await auth.api.getSession({ headers: new Headers({ cookie: firstCookie }) });

      const response = await auth.handler(
        new Request(`${authUrl}/device/${decision}`, {
          method: "POST",
          headers: {
            origin,
            cookie: secondCookie,
            "content-type": "application/json",
            "x-widefleet-approval-session": z.string().parse(original?.session.id),
          },
          body: JSON.stringify({ userCode: device.user_code }),
        }),
      );

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: "access_denied",
        error_description: "Your sign-in changed. Reload this page before connecting the CLI.",
      });
      expect(await (await poll(device.device_code)).json()).toMatchObject({
        error: "authorization_pending",
      });
    },
  );

  it.each(["missing-expiry", "missing-issued-at"])(
    "rejects company ID tokens with missing required timestamps: %s",
    async (failure) => {
      firstProvider.settings.failure = failure;

      try {
        const started = await request("/sign-in/sso", {
          providerId: "company-alpha",
          callbackURL: `${origin}/`,
        });

        const authorized = await fetch(await redirect(started), { redirect: "manual" });
        const callback = z.string().parse(authorized.headers.get("location"));

        const completed = await auth.handler(
          new Request(callback, { headers: { cookie: cookies(started) } }),
        );

        expect(completed.headers.get("location")).toContain("error=");
        expect(
          await auth.api.getSession({ headers: new Headers({ cookie: cookies(completed) }) }),
        ).toBeNull();
      } finally {
        firstProvider.settings.failure = "";
      }
    },
  );

  it("does not let a company login accept an invitation to another organization", async () => {
    const organizationId = crypto.randomUUID();

    const prepared = await environment.database.db.transaction(async (transaction) => {
      await transaction.insert(organization).values({
        id: organizationId,
        slug: "invitation-destination",
        name: "Invitation destination",
        createdAt: new Date(),
      });
      await transaction.insert(organizationRuntimes).values({ organizationId });

      return prepareOrganizationInvitation(transaction, organizationId, environment.owner.id, {
        email: "user@example.test",
        role: "owner",
      });
    });

    const invitations = createInvitationService(
      environment.database.db,
      environment.configuration,
      undefined,
      {
        filterOrganizations: async (candidates) => candidates.map((candidate) => candidate.id),
      },
    );

    const scoped = (
      await identity.authenticateUser(
        new Request(`${origin}/invitations/${prepared.invitation.id}`, {
          headers: { cookie: firstCookie },
        }),
        "platform:read",
      )
    ).unwrap();

    await expect(invitations.read(scoped, prepared.invitation.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      invitations.accept(prepared.invitation.id, {
        auth,
        headers: new Headers({ cookie: firstCookie }),
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      invitations.accept(prepared.invitation.id, {
        auth,
        headers: (await environment.users.login({ userId })).headers,
      }),
    ).resolves.toEqual({ organizationId });
  });

  it("routes only pending invitations to an admitted, verified company login", async () => {
    const organizationId = crypto.randomUUID();
    await environment.database.db.insert(organization).values({
      id: organizationId,
      slug: "invitation-routing",
      name: "Routing fixture",
      createdAt: new Date(),
    });

    const prepared = await environment.database.db.transaction((transaction) =>
      prepareOrganizationInvitation(transaction, organizationId, environment.owner.id, {
        email: "invited@example.test",
        role: "member",
      }),
    );

    let admitted = true;

    const invitations = createInvitationService(
      environment.database.db,
      environment.configuration,
      undefined,
      {
        filterOrganizations: async (candidates) => (admitted ? candidates.map(({ id }) => id) : []),
      },
    );

    const id = prepared.invitation.id;
    expect(await invitations.companySignIn(id)).toBeNull();
    await environment.database.db.insert(ssoProvider).values({
      id: crypto.randomUUID(),
      providerId: "invitation-routing",
      organizationId,
      issuer: firstProvider.origin,
      domain: "example.test",
      domainVerified: false,
    });
    expect(await invitations.companySignIn(id)).toBeNull();
    await environment.database.db
      .update(ssoProvider)
      .set({ domainVerified: true })
      .where(eq(ssoProvider.organizationId, organizationId));
    expect(await invitations.companySignIn(id)).toBeNull();
    await environment.database.db
      .insert(organizationSettings)
      .values({ organizationId, settings: {}, ssoRequired: true });
    expect(await invitations.companySignIn(id)).toEqual({
      id: organizationId,
      slug: "invitation-routing",
    });
    admitted = false;
    expect(await invitations.companySignIn(id)).toBeNull();
    admitted = true;

    for (const status of ["canceled", "accepted", "rejected"]) {
      await environment.database.db.update(invitation).set({ status }).where(eq(invitation.id, id));
      expect(await invitations.companySignIn(id)).toBeNull();
    }

    await environment.database.db
      .update(invitation)
      .set({ status: "pending", expiresAt: new Date(0) })
      .where(eq(invitation.id, id));
    expect(await invitations.companySignIn(id)).toBeNull();
    expect(await invitations.companySignIn(crypto.randomUUID())).toBeNull();
  });

  it("does not expose Widefleet app sign-in when company SSO is active", async () => {
    await environment.database.db.transaction((transaction) =>
      registerAppLogin(transaction, environment.configuration, environment.encryption, secondOrg),
    );

    const client = await readAppLogin(
      environment.database.db,
      environment.configuration,
      environment.encryption,
      secondOrg,
    );

    if (!client) throw new Error("Expected an app sign-in client");
    const secret = client.management.clientSecret;
    const callback = `https://auth.${environment.configuration.APP_DOMAIN}/oauth2/${secondOrg}/callback`;

    const exchange = async (cookie: string) => {
      const verifier = randomBytes(32).toString("base64url");

      const parameters = new URLSearchParams({
        client_id: client.management.clientId,
        response_type: "code",
        redirect_uri: callback,
        scope: "openid profile email",
        state: crypto.randomUUID(),
        nonce: crypto.randomUUID(),
        code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      });

      const authorized = await request(`/oauth2/authorize?${parameters}`, undefined, cookie);
      const destination = new URL(await redirect(authorized));

      return request(
        "/oauth2/token",
        new URLSearchParams({
          grant_type: "authorization_code",
          client_id: client.management.clientId,
          client_secret: secret,
          code: z.string().parse(destination.searchParams.get("code")),
          redirect_uri: callback,
          code_verifier: verifier,
        }),
      );
    };

    const denied = await exchange(firstCookie);
    expect(denied.status, await denied.clone().text()).toBeGreaterThanOrEqual(400);
    const ownCompany = await exchange(secondCookie);
    expect(ownCompany.status).toBe(403);
  });

  const builtInAppLogin = async () => {
    const organizationId = crypto.randomUUID();
    await environment.database.db.insert(organization).values({
      id: organizationId,
      slug: `refresh-${organizationId}`,
      name: "Refresh fixture",
      createdAt: new Date(),
    });
    await environment.database.db
      .insert(organizationSettings)
      .values({ organizationId, settings: {} });
    await environment.database.db.insert(member).values({
      id: crypto.randomUUID(),
      organizationId,
      userId,
      role: "member",
      createdAt: new Date(),
    });
    await environment.database.db.transaction((transaction) =>
      registerAppLogin(
        transaction,
        environment.configuration,
        environment.encryption,
        organizationId,
      ),
    );

    const client = await readAppLogin(
      environment.database.db,
      environment.configuration,
      environment.encryption,
      organizationId,
    );

    if (!client) throw new Error("Expected an app client");
    const { clientId, clientSecret } = client.management;

    // Each sign-in starts its own grant from a fresh session and authorization code.
    const signIn = async () => {
      const global = await environment.users.login({ userId });
      const cookie = new Headers(global.headers).get("cookie") ?? "";
      const verifier = randomBytes(32).toString("base64url");
      const callback = `https://auth.${environment.configuration.APP_DOMAIN}/oauth2/${organizationId}/callback`;

      const parameters = new URLSearchParams({
        client_id: clientId,
        response_type: "code",
        redirect_uri: callback,
        scope: "openid profile email offline_access",
        state: crypto.randomUUID(),
        nonce: crypto.randomUUID(),
        code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      });

      const target = new URL(
        await redirect(await request(`/oauth2/authorize?${parameters}`, undefined, cookie)),
      );

      const issued = await request(
        "/oauth2/token",
        new URLSearchParams({
          grant_type: "authorization_code",
          client_id: clientId,
          client_secret: clientSecret,
          code: z.string().parse(target.searchParams.get("code")),
          redirect_uri: callback,
          code_verifier: verifier,
        }),
      );

      expect(issued.status, await issued.clone().text()).toBe(200);

      return tokenResponse.extend({ id_token: z.string() }).parse(await issued.json());
    };

    const renew = (refreshToken: string) =>
      request(
        "/oauth2/token",
        new URLSearchParams({
          grant_type: "refresh_token",
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: refreshToken,
        }),
      );

    const revoke = (refreshToken: string) =>
      request(
        "/oauth2/revoke",
        new URLSearchParams({
          token: refreshToken,
          token_type_hint: "refresh_token",
          client_id: clientId,
          client_secret: clientSecret,
        }),
      );

    return { organizationId, clientId, signIn, renew, revoke };
  };

  // Moves every rotated refresh token of the client past its reuse window, as a copy
  // presented later would be.
  const expireReuseWindow = (clientId: string) =>
    environment.database.db
      .update(oauthRefreshToken)
      .set({ rotationReplayExpiresAt: new Date(0) })
      .where(and(eq(oauthRefreshToken.clientId, clientId), isNotNull(oauthRefreshToken.rotatedAt)));

  it("renews built-in app login, tolerates duplicate refreshes and rechecks membership", async () => {
    const { organizationId, signIn, renew } = await builtInAppLogin();
    await saveUserPicture(environment.database.db, userId, {
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      contentType: "image/png",
    });
    const grant = await signIn();

    // Apps receive the copied picture as a URL on this installation.
    const [stored] = await environment.database.db
      .select({ image: user.image })
      .from(user)
      .where(eq(user.id, userId));

    const picture = new URL(z.string().parse(stored?.image), origin).href;

    expect(decodeJwt(grant.id_token)["picture"]).toBe(picture);

    const userInfo = await auth.handler(
      new Request(`${authUrl}/oauth2/userinfo`, {
        headers: { authorization: `Bearer ${grant.access_token}` },
      }),
    );

    expect(userInfo.status, await userInfo.clone().text()).toBe(200);
    expect(await userInfo.json()).toMatchObject({ picture });

    // The app proxy fetches that URL with the sign-in's access token: its own picture only.
    const bearer = new Headers({ authorization: `Bearer ${grant.access_token}` });
    const viewer = await tokenViewer(auth, bearer);

    if (!viewer) throw new Error("Expected the access token's subject");
    expect(viewer).toEqual({ id: userId, organizations: [] });
    expect(await readUserPicture(environment.database.db, viewer, userId)).toMatchObject({
      contentType: "image/png",
    });
    await saveUserPicture(environment.database.db, environment.owner.id, {
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
      contentType: "image/png",
    });
    expect(await readUserPicture(environment.database.db, viewer, environment.owner.id)).toBeNull();
    expect(
      await tokenViewer(auth, new Headers({ authorization: "Bearer not-a-token" })),
    ).toBeNull();

    const renewed = await renew(grant.refresh_token);
    expect(renewed.status, await renewed.clone().text()).toBe(200);
    const current = tokenResponse.extend({ id_token: z.string() }).parse(await renewed.json());
    expect(decodeJwt(current.id_token)["organization_id"]).toBe(organizationId);
    expect(current.refresh_token).not.toBe(grant.refresh_token);
    const duplicate = await renew(grant.refresh_token);
    expect(duplicate.status, await duplicate.clone().text()).toBe(200);
    expect(tokenResponse.parse(await duplicate.json()).refresh_token).toBe(current.refresh_token);
    await environment.database.db
      .delete(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)));
    expect((await renew(current.refresh_token)).status).toBe(403);
  });

  it("gives apps signed in through Widefleet the member's teams of that organization as groups", async () => {
    const { organizationId, signIn, renew } = await builtInAppLogin();
    const other = await builtInAppLogin();
    expect(decodeJwt((await signIn()).id_token)["groups"]).toEqual([]);

    const [teamId, otherTeamId] = [crypto.randomUUID(), crypto.randomUUID()];
    await environment.database.db.insert(team).values([
      { id: teamId, name: "Purchasing", organizationId, createdAt: new Date() },
      {
        id: otherTeamId,
        name: "Elsewhere",
        organizationId: other.organizationId,
        createdAt: new Date(),
      },
      { id: crypto.randomUUID(), name: "Without the user", organizationId, createdAt: new Date() },
    ]);
    await environment.database.db.insert(teamMember).values([
      { id: crypto.randomUUID(), teamId, userId, createdAt: new Date() },
      { id: crypto.randomUUID(), teamId: otherTeamId, userId, createdAt: new Date() },
    ]);

    const grant = await signIn();
    expect(decodeJwt(grant.id_token)["groups"]).toEqual([teamId]);
    expect(decodeJwt((await other.signIn()).id_token)["groups"]).toEqual([otherTeamId]);

    // A refresh reads the current teams.
    await environment.database.db.delete(teamMember).where(eq(teamMember.teamId, teamId));
    const renewed = await renew(grant.refresh_token);
    expect(renewed.status, await renewed.clone().text()).toBe(200);

    expect(
      decodeJwt(
        tokenResponse.extend({ id_token: z.string() }).parse(await renewed.json()).id_token,
      )["groups"],
    ).toEqual([]);
  });

  it("ends only the replayed app sign-in and keeps the user's other sign-ins", async () => {
    const { signIn, renew, revoke, clientId } = await builtInAppLogin();
    const copied = await signIn();
    const other = await signIn();
    const third = await signIn();

    const rotated = tokenResponse.parse(await (await renew(copied.refresh_token)).json());
    await expireReuseWindow(clientId);

    // A copy that kept the rotated token presents it after the window.
    const replayed = await renew(copied.refresh_token);
    expect(replayed.status).toBe(400);
    expect(await replayed.json()).toMatchObject({ error: "invalid_grant" });
    expect((await renew(rotated.refresh_token)).status).toBe(400);

    const userInfo = await auth.handler(
      new Request(`${authUrl}/oauth2/userinfo`, {
        headers: { authorization: `Bearer ${rotated.access_token}` },
      }),
    );

    expect(userInfo.status).toBe(401);

    const kept = await renew(other.refresh_token);
    expect(kept.status, await kept.clone().text()).toBe(200);
    const current = tokenResponse.parse(await kept.json());

    // Revoking an already rotated token also ends only its own sign-in.
    await expireReuseWindow(clientId);
    expect((await revoke(other.refresh_token)).status).toBe(400);
    expect((await renew(current.refresh_token)).status).toBe(400);
    const untouched = await renew(third.refresh_token);
    expect(untouched.status, await untouched.clone().text()).toBe(200);
  });

  it("still ends every device grant of the client on replay, which has no authorization code", async () => {
    const authorize = async () => {
      const device = await start();
      await confirmed(await approve(await consent(device.user_code, firstCookie), firstCookie));

      return tokenResponse.parse(await (await poll(device.device_code)).json());
    };

    const replayedGrant = await authorize();
    const otherGrant = await authorize();

    const rotated = await refresh(replayedGrant.refresh_token);
    expect(rotated.status, await rotated.clone().text()).toBe(200);
    await expireReuseWindow(cliClientId);

    expect((await refresh(replayedGrant.refresh_token)).status).toBe(400);
    expect((await refresh(otherGrant.refresh_token)).status).toBe(400);
  });

  it("uses real CLI credentials for plugin operations without creating browser sessions", async () => {
    const device = await start();
    await confirmed(await approve(await consent(device.user_code, firstCookie), firstCookie));
    const tokens = tokenResponse.parse(await (await poll(device.device_code)).json());

    const headers = new Headers({
      authorization: `Bearer ${tokens.access_token}`,
      "x-widefleet-organization": firstOrg,
    });

    const sessionsBefore = await environment.database.db.select({ id: session.id }).from(session);

    const invited = await auth.api.createInvitation({
      headers,
      body: { organizationId: firstOrg, email: "cli-plugin@example.test", role: "member" },
    });

    expect(invited.organizationId).toBe(firstOrg);
    await auth.api.cancelInvitation({ headers, body: { invitationId: invited.id } });
    await expect(
      auth.api.createInvitation({
        headers,
        body: { organizationId: secondOrg, email: "foreign-plugin@example.test", role: "owner" },
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      auth.api.updateSSOProvider({
        headers,
        body: { providerId: "company-bravo", domain: "example.test" },
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(await environment.database.db.select({ id: session.id }).from(session)).toEqual(
      sessionsBefore,
    );

    const direct = await auth.handler(
      new Request(`${authUrl}/organization/invite-member`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokens.access_token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          organizationId: firstOrg,
          email: "bypass@example.test",
          role: "owner",
        }),
      }),
    );

    expect(direct.status).toBe(404);
  });

  it("checks current membership even for a previously issued scoped token", async () => {
    const device = await start();
    await confirmed(await approve(await consent(device.user_code, firstCookie), firstCookie));
    const tokens = tokenResponse.parse(await (await poll(device.device_code)).json());
    // The last-owner trigger requires a second owner before removing this fixture.
    await environment.database.db.insert(member).values({
      id: crypto.randomUUID(),
      userId: environment.owner.id,
      organizationId: firstOrg,
      role: "owner",
      createdAt: new Date(),
    });
    await environment.database.db
      .delete(member)
      .where(and(eq(member.userId, userId), eq(member.organizationId, firstOrg)));
    expect(await access(tokens.access_token, firstOrg)).toMatchObject({
      error: { code: "FORBIDDEN" },
    });
    const rotated = tokenResponse.parse(await (await refresh(tokens.refresh_token)).json());
    expect(await access(rotated.access_token, firstOrg)).toMatchObject({
      error: { code: "FORBIDDEN" },
    });
    expect(await access(rotated.access_token, secondOrg)).toMatchObject({
      error: { code: "FORBIDDEN" },
    });
  });
});

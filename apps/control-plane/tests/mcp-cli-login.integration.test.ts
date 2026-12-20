import { eq } from "drizzle-orm";
import { decodeJwt } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { mcpCliLogin } from "@platform/auth-proxy/mcp-cli-login";
import { settingsInput } from "@platform/contracts";
import {
  account,
  invitation,
  member,
  ssoProvider,
  user,
  verification,
} from "../src/lib/server/auth-schema.ts";
import { createMcpCliLogin, mcpSubjects } from "../src/lib/server/mcp-cli-login.ts";
import { enrollCompanyUser } from "../src/lib/server/organization.ts";
import { organizationSettings } from "../src/lib/server/schema.ts";
import { createIdentityProvider, objectId as entraObjectId } from "./edge/auth-proxy-idp.ts";
import { createTestEnvironment, linkCompanyAccount } from "./environment.ts";

const origin = "https://platform.example.test";

describe("CLI sign-in with an MCP login code", () => {
  let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
  let entraIssuer: string;
  let tenantId: string;

  beforeAll(async () => {
    // Operator trust makes the fixture's company SSO the published app identity provider.
    environment = await createTestEnvironment(origin, "entra", { trustProvider: true });
    tenantId = environment.environment.ENTRA_TENANT_ID;
    entraIssuer = `${new URL(environment.environment.ENTRA_AUTHORITY).origin}/${tenantId}/v2.0`;
  });

  afterAll(async () => {
    await environment?.close();
  });

  const startDevice = async () => {
    const created = await environment.auth.handler(
      new Request(`${origin}/api/auth/device/code`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: "platform-cli",
          scope: "openid offline_access platform:read platform:write",
          resource: `${origin}/api/v1`,
        }),
      }),
    );

    expect(created.status, await created.clone().text()).toBe(200);

    return z.object({ user_code: z.string(), device_code: z.string() }).parse(await created.json());
  };

  const redeem = (code: string, userCode: string) =>
    environment.auth.handler(
      new Request(`${origin}/api/auth/mcp/cli-login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, user_code: userCode }),
      }),
    );

  const exchange = (deviceCode: string) =>
    environment.auth.handler(
      new Request(`${origin}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: "platform-cli",
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          device_code: deviceCode,
        }),
      }),
    );

  // The company identity an MCP sign-in verified, named in each code.
  const person = (email: string | null = `person-${crypto.randomUUID()}@example.test`) => ({
    email,
    name: "Example Person",
  });

  const signIn = async (login: { issuer: string; subject: string; email?: string | null }) => {
    const device = await startDevice();

    const code = await environment.authControl.signCliLogin({
      organizationId: "widefleet",
      ...person(login.email),
      issuer: login.issuer,
      subject: login.subject,
    });

    const redeemed = await redeem(code, device.user_code);

    return { device, code, redeemed };
  };

  const expectSignedIn = async (deviceCode: string, userId: string) => {
    const exchanged = await exchange(deviceCode);
    expect(exchanged.status, await exchanged.clone().text()).toBe(200);

    const tokens = z
      .object({ access_token: z.string(), refresh_token: z.string() })
      .parse(await exchanged.json());

    expect(decodeJwt(tokens.access_token)).toMatchObject({
      sub: userId,
      reference_id: "organization:widefleet",
    });
  };

  const companyUser = async (email: string, member = true) => {
    const user = environment.users.createUser({ email });
    await environment.users.saveUser(user);

    if (member) await enrollCompanyUser(environment.database.db, user.id);

    return user;
  };

  it("approves the CLI's device request for the account of the registration's subject", async () => {
    const user = await companyUser("person@example.test", false);
    // Entra issues a subject per registration; the MCP connection used the same one.
    const subject = `pairwise-${crypto.randomUUID()}`;
    await environment.linkMicrosoftUser(user.id, subject);

    const { device, code, redeemed } = await signIn({ issuer: entraIssuer, subject });

    expect(redeemed.status, await redeemed.clone().text()).toBe(200);
    expect(redeemed.headers.get("cache-control")).toBe("no-store");
    await expectSignedIn(device.device_code, user.id);

    const replay = await startDevice();
    const replayed = await redeem(code, replay.user_code);
    expect(replayed.status).toBe(400);
    expect(await replayed.text()).toContain("already used");
    expect((await exchange(replay.device_code)).status).toBe(400);
  });

  it("requires a company address before creating a new company account", async () => {
    const { redeemed } = await signIn({
      issuer: entraIssuer,
      subject: crypto.randomUUID(),
      email: null,
    });

    expect(redeemed.status).toBe(403);
  });

  it("creates the account and membership a first company sign-in would", async () => {
    const subject = crypto.randomUUID();
    const email = `first-${crypto.randomUUID()}@example.test`;
    const { device, redeemed } = await signIn({ issuer: entraIssuer, subject, email });

    expect(redeemed.status, await redeemed.clone().text()).toBe(200);

    const [created] = await environment.database.db
      .select({ id: user.id, name: user.name, emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.email, email));

    expect(created).toMatchObject({ name: "Example Person", emailVerified: true });
    const userId = z.string().parse(created?.id);

    expect(
      await environment.database.db
        .select({ providerId: account.providerId, accountId: account.accountId })
        .from(account)
        .where(eq(account.userId, userId)),
    ).toEqual([{ providerId: "microsoft", accountId: subject }]);

    expect(
      await environment.database.db
        .select({ organizationId: member.organizationId, role: member.role })
        .from(member)
        .where(eq(member.userId, userId)),
    ).toEqual([{ organizationId: "widefleet", role: "member" }]);

    await expectSignedIn(device.device_code, userId);

    // The next login finds the same account.
    const again = await signIn({ issuer: entraIssuer, subject, email });
    expect(again.redeemed.status, await again.redeemed.clone().text()).toBe(200);
    await expectSignedIn(again.device.device_code, userId);
  });

  it("leaves pending invitations, other issuers and forged codes to the browser sign-in", async () => {
    const email = `invited-${crypto.randomUUID()}@example.test`;

    await environment.database.db.insert(invitation).values({
      id: crypto.randomUUID(),
      organizationId: "widefleet",
      email,
      role: "admin",
      status: "pending",
      expiresAt: new Date(Date.now() + 3600_000),
      inviterId: environment.owner.id,
    });

    // The invitation names the role, so the person accepts it in the browser.
    const invited = (await signIn({ issuer: entraIssuer, subject: crypto.randomUUID(), email }))
      .redeemed;

    expect(invited.status).toBe(403);
    expect(await invited.text()).toContain(
      `Open ${environment.configuration.PLATFORM_URL}/sign-in?organization=widefleet and sign in once`,
    );
    expect(await environment.database.db.select().from(user).where(eq(user.email, email))).toEqual(
      [],
    );

    expect(
      (
        await signIn({
          issuer: "https://login.example.test/other/v2.0",
          subject: crypto.randomUUID(),
        })
      ).redeemed.status,
    ).toBe(403);

    const device = await startDevice();

    const code = await environment.authControl.signCliLogin({
      organizationId: "widefleet",
      ...person(),
      issuer: entraIssuer,
      subject: crypto.randomUUID(),
    });

    const [payload] = code.split(".");

    expect((await redeem(`${payload}.forged-signature`, device.user_code)).status).toBe(400);
    expect((await redeem("not-a-code", device.user_code)).status).toBe(400);
  });

  it("links a user with the same address only where the operator allows it", async () => {
    const existing = await companyUser(`linked-${crypto.randomUUID()}@example.test`, false);
    const subject = crypto.randomUUID();
    const internalAdapter = async () => (await environment.auth.$context).internalAdapter;

    const code = () =>
      environment.authControl.signCliLogin({
        organizationId: "widefleet",
        ...person(existing.email),
        issuer: entraIssuer,
        subject,
      });

    // Like the company sign-in in the browser, the address alone links no account by default.
    const refused = await signIn({ issuer: entraIssuer, subject, email: existing.email });
    expect(refused.redeemed.status).toBe(403);

    expect(
      await environment.database.db
        .select({ id: account.id })
        .from(account)
        .where(eq(account.userId, existing.id)),
    ).toEqual([]);

    const linking = createMcpCliLogin(
      environment.database.db,
      { ...environment.configuration, PLATFORM_SSO_ALLOW_EMAIL_ACCOUNT_LINKING: true },
      environment.settings,
    );

    const device = await startDevice();
    await expect(
      linking.redeem(await code(), device.user_code, await internalAdapter()),
    ).resolves.toEqual({ success: true });
    await expectSignedIn(device.device_code, existing.id);
  });

  it("does not approve an unknown device request", async () => {
    const user = await companyUser("device@example.test", false);
    const objectId = crypto.randomUUID();
    await environment.linkMicrosoftUser(user.id, objectId);

    const code = await environment.authControl.signCliLogin({
      organizationId: "widefleet",
      ...person(),
      issuer: entraIssuer,
      subject: objectId,
    });

    const unknown = await redeem(code, "UNKNOWN1");
    expect(unknown.status).toBe(400);
    expect(await unknown.text()).toContain("device login");
  });

  it("rejects a code that expires after edge verification, even after its use record is removed", async () => {
    const user = await companyUser("expiry@example.test", false);
    const objectId = crypto.randomUUID();
    await environment.linkMicrosoftUser(user.id, objectId);

    const code = await environment.authControl.signCliLogin({
      organizationId: "widefleet",
      ...person(),
      issuer: entraIssuer,
      subject: objectId,
    });

    const verified = mcpCliLogin.parse(
      await environment.settings.verifyCliLogin("widefleet", code),
    );

    const expired = { ...verified, expiresAt: Date.now() - 1 };

    // The first use's record has expired and is removed before this request claims the ID.
    await environment.database.db.insert(verification).values({
      id: `mcp-cli-login:${verified.id}`,
      identifier: `mcp-cli-login:${verified.id}`,
      value: "",
      expiresAt: new Date(expired.expiresAt),
    });

    const login = createMcpCliLogin(environment.database.db, environment.configuration, {
      resolve: (organizationId) => environment.settings.resolve(organizationId),
      verifyCliLogin: async () => expired,
    });

    const device = await startDevice();
    await expect(
      login.redeem(code, device.user_code, (await environment.auth.$context).internalAdapter),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect((await exchange(device.device_code)).status).toBe(400);
  });

  it("uses Widefleet user IDs when Widefleet is the app identity provider", async () => {
    await environment.database.db.update(organizationSettings).set({ ssoRequired: false });

    const user = await companyUser("email@example.test");

    const { device, redeemed } = await signIn({
      issuer: `${origin}/api/auth`,
      subject: user.id,
      email: null,
    });

    expect(redeemed.status, await redeemed.clone().text()).toBe(200);
    await expectSignedIn(device.device_code, user.id);
    // The person's MCP connections are kept under the same subject.
    expect(
      await mcpSubjects(
        environment.database.db,
        environment.configuration,
        environment.settings,
        "widefleet",
        user.id,
      ),
    ).toEqual([{ issuer: `${environment.configuration.PLATFORM_URL}/api/auth`, subject: user.id }]);

    expect(
      (await signIn({ issuer: entraIssuer, subject: crypto.randomUUID() })).redeemed.status,
    ).toBe(403);
  });
});

describe("Entra company SSO sign-in for MCP CLI logins", () => {
  const origin = "http://localhost:25430";
  const providerId = "company-entra";
  let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
  let provider: Awaited<ReturnType<typeof createIdentityProvider>>;
  let issuer: string;

  const cookies = (response: Response) =>
    response.headers
      .getSetCookie()
      .filter((value) => !value.includes("Max-Age=0"))
      .map((value) => value.split(";")[0])
      .join("; ");

  beforeAll(async () => {
    environment = await createTestEnvironment(origin, "entra", { trustProvider: true });
    provider = await createIdentityProvider(`${origin}/api/auth/sso/callback/${providerId}`, false);
    provider.settings.entra = true;
    issuer = `${provider.origin}/${environment.environment.ENTRA_TENANT_ID}/v2.0`;
    await environment.database.db.delete(ssoProvider);
    await environment.database.db.update(organizationSettings).set({ ssoRequired: false });

    const { headers } = await environment.users.login({ userId: environment.owner.id });

    await environment.settings.initialize(
      settingsInput.parse({
        sso: {
          appIdentityType: "entra",
          providerId,
          issuer,
          oidcConfig: {
            clientId: "app-login",
            clientSecret: "synthetic-client-secret",
            mapping: { email: "email", name: "name" },
          },
        },
      }),
      "widefleet",
      { auth: environment.auth, headers },
    );

    await linkCompanyAccount(environment.database.db, environment.owner.id);

    await environment.settings.activateSso({
      ...environment.owner,
      role: "owner",
      admin: true,
      creator: true,
      application: { organizationId: "widefleet", admin: true },
    });
  });

  afterAll(async () => {
    await provider?.stop();
    await environment?.close();
  });

  it("signs in the CLI with the app identity's subject that company SSO stored", async () => {
    const started = await environment.auth.handler(
      new Request(`${origin}/api/auth/sign-in/sso`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ providerId, callbackURL: "/apps" }),
      }),
    );

    expect(started.status, await started.clone().text()).toBe(200);
    const { url } = z.object({ url: z.url() }).parse(await started.json());
    const authorized = await fetch(url, { redirect: "manual" });

    const completed = await environment.auth.handler(
      new Request(z.url().parse(authorized.headers.get("location")), {
        headers: { cookie: cookies(started) },
      }),
    );

    const session = await environment.auth.api.getSession({
      headers: new Headers({ cookie: cookies(completed), origin }),
    });

    const userId = z.string().parse(session?.user.id);

    // Company SSO keys Entra accounts by object ID, the subject app sign-in issues,
    // not by the registration's pairwise `sub`.
    const [stored] = await environment.database.db
      .select({ accountId: account.accountId })
      .from(account)
      .where(eq(account.userId, userId));

    expect(stored).toEqual({ accountId: entraObjectId });

    const created = await environment.auth.handler(
      new Request(`${origin}/api/auth/device/code`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: "platform-cli",
          scope: "openid offline_access platform:read",
          resource: `${origin}/api/v1`,
        }),
      }),
    );

    const device = z.object({ user_code: z.string() }).parse(await created.json());

    const code = await environment.authControl.signCliLogin({
      organizationId: "widefleet",
      email: "person@example.test",
      name: "Example Person",
      issuer,
      subject: entraObjectId,
    });

    const redeemed = await environment.auth.handler(
      new Request(`${origin}/api/auth/mcp/cli-login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, user_code: device.user_code }),
      }),
    );

    expect(redeemed.status, await redeemed.clone().text()).toBe(200);
    // The person's MCP connections are kept under the subject the MCP sign-in verified.
    expect(
      await mcpSubjects(
        environment.database.db,
        environment.configuration,
        environment.settings,
        "widefleet",
        userId,
      ),
    ).toEqual([{ issuer, subject: entraObjectId }]);

    // Each linked subject that maps back to only this user is theirs.
    const second = crypto.randomUUID();
    await environment.database.db.insert(account).values({
      id: crypto.randomUUID(),
      accountId: second,
      providerId,
      userId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    expect(
      await mcpSubjects(
        environment.database.db,
        environment.configuration,
        environment.settings,
        "widefleet",
        userId,
      ),
    ).toEqual(
      expect.arrayContaining([
        { issuer, subject: entraObjectId },
        { issuer, subject: second },
      ]),
    );

    // A subject linked to more than one user is nobody's.
    const other = crypto.randomUUID();
    await environment.database.db.insert(user).values({
      id: other,
      name: "Other Person",
      email: "other@example.test",
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await environment.database.db.insert(account).values({
      id: crypto.randomUUID(),
      accountId: entraObjectId,
      providerId,
      userId: other,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    expect(
      await mcpSubjects(
        environment.database.db,
        environment.configuration,
        environment.settings,
        "widefleet",
        userId,
      ),
    ).toEqual([{ issuer, subject: second }]);
  });
});

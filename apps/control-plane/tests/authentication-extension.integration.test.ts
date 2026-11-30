import { afterAll, beforeAll, expect, it } from "vitest";
import { createAuthEndpoint } from "better-auth/api";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { createAuthentication } from "../src/lib/server/auth.ts";
import { member, organization, session, ssoProvider } from "../src/lib/server/auth-schema.ts";
import { organizationSettings } from "../src/lib/server/schema.ts";
import { createIdentityService } from "../src/lib/server/identity.ts";
import { createTestEnvironment } from "./environment.ts";

let environment: Awaited<ReturnType<typeof createTestEnvironment>>;

beforeAll(async () => {
  environment = await createTestEnvironment();
});

afterAll(async () => {
  await environment.close();
});

it("composes installation plugins and checks current user admission without changing the default", async () => {
  const denied = new Set<string>();

  const authentication = {
    plugins: [
      {
        id: "fixture-extension",
        endpoints: {
          extensionStatus: createAuthEndpoint("/extension-status", { method: "GET" }, async (ctx) =>
            ctx.json({ active: true }),
          ),
        },
      },
    ],
    allowUser: async (id: string) => !denied.has(id),
  };

  const auth = createAuthentication(environment.configuration, environment.database.db, {
    authentication,
  });

  const response = await auth.handler(
    new Request(`${environment.configuration.PLATFORM_URL}/api/auth/extension-status`),
  );

  expect(await response.json()).toEqual({ active: true });

  const login = await environment.users.login({ userId: environment.owner.id });

  const request = new Request(environment.configuration.PLATFORM_URL, { headers: login.headers });

  const identity = createIdentityService(
    auth,
    environment.database.db,
    environment.configuration,
    undefined,
    authentication.allowUser,
  );

  expect((await identity.authenticateUser(request, "platform:read")).isOk()).toBe(true);

  denied.add(environment.owner.id);

  expect((await identity.authenticateUser(request, "platform:read")).isErr()).toBe(true);

  const standard = createIdentityService(
    environment.auth,
    environment.database.db,
    environment.configuration,
  );

  expect((await standard.authenticateUser(request, "platform:read")).isOk()).toBe(true);
});

it("blocks direct account access and new sessions while still allowing sign-out", async () => {
  let allowed = true;

  const auth = createAuthentication(environment.configuration, environment.database.db, {
    authentication: { plugins: [], allowUser: async () => allowed },
  });

  const login = await environment.users.login({ userId: environment.owner.id });

  const headers = new Headers(login.headers);

  headers.set("origin", environment.configuration.PLATFORM_URL);
  headers.set("content-type", "application/json");

  const request = (path: string, body?: { name?: string }) => {
    const init: RequestInit = { method: body ? "POST" : "GET", headers };

    if (body) init.body = JSON.stringify(body);

    return auth.handler(
      new Request(`${environment.configuration.PLATFORM_URL}/api/auth${path}`, init),
    );
  };

  expect((await request("/get-session")).status).toBe(200);
  expect((await request("/list-sessions")).status).toBe(200);
  expect((await request("/update-user", { name: "Allowed name" })).status).toBe(200);
  const context = await auth.$context;

  expect(await context.internalAdapter.createSession(environment.owner.id)).toBeTruthy();

  allowed = false;

  for (const path of ["/list-sessions", "/list-accounts", "/token"])
    expect((await request(path)).status).toBe(403);

  // Session lookups are not rechecked: an extension that blocks a user ends their sessions.
  expect((await request("/get-session")).status).toBe(200);

  expect((await request("/update-user", { name: "Blocked name" })).status).toBe(403);
  await expect(context.internalAdapter.createSession(environment.owner.id)).rejects.toThrow(
    "This account is unavailable",
  );
  expect((await context.internalAdapter.findUserById(environment.owner.id))?.name).toBe(
    "Allowed name",
  );
  expect((await request("/sign-out", {})).status).toBe(200);
  allowed = true;
  expect(await (await request("/get-session")).json()).toBeNull();
});

it.each([false, true])(
  "preserves session renewal cookies with admission enabled: %s",
  async (enabled) => {
    const auth = enabled
      ? createAuthentication(environment.configuration, environment.database.db, {
          authentication: { plugins: [], allowUser: async () => true },
        })
      : environment.auth;

    const login = await environment.users.login({ userId: environment.owner.id });

    const current = await auth.api.getSession({ headers: login.headers });

    if (!current) throw new Error("Expected owner session");
    const lifetime = 7 * 24 * 60 * 60;

    await environment.database.db
      .update(session)
      .set({
        expiresAt: new Date(Date.now() + (lifetime - 25 * 60 * 60) * 1000),
      })
      .where(eq(session.id, current.session.id));

    const renewed = await auth.api.getSession({ headers: login.headers, returnHeaders: true });

    expect(renewed.response?.session.expiresAt.getTime()).toBeGreaterThan(
      Date.now() + (lifetime - 10) * 1000,
    );
    expect(renewed.headers.get("set-cookie")).toMatch(/Max-Age=604800/i);
  },
);

it("lets an extension's own sessions stand for a person's company SSO", async () => {
  const organizationId = crypto.randomUUID();
  const providerId = `company-${organizationId}`;
  const database = environment.database.db;

  await database
    .insert(organization)
    .values({ id: organizationId, name: "Acting", slug: "acting", createdAt: new Date() });
  await database.insert(ssoProvider).values({
    id: crypto.randomUUID(),
    providerId,
    organizationId,
    issuer: "https://sso.example.test",
    domain: "acting.example.test",
    domainVerified: true,
  });
  // Addresses on the domain sign in only through the organization's SSO.
  await database.insert(organizationSettings).values({
    organizationId,
    settings: {},
    ssoRequired: true,
    domainSsoRequired: true,
  });

  const person = environment.users.createUser({
    email: "person@acting.example.test",
    name: "Person",
    emailVerified: false,
  });

  await environment.users.saveUser(person);
  await database.insert(member).values({
    id: crypto.randomUUID(),
    organizationId,
    userId: person.id,
    role: "member",
    createdAt: new Date(),
  });

  const auth = createAuthentication(environment.configuration, environment.database.db, {
    organizationAccess: {
      filterOrganizations: async (candidates) => candidates.map(({ id }) => id),
    },
    authentication: {
      plugins: [
        {
          id: "fixture-acting",
          endpoints: {
            actAs: createAuthEndpoint("/fixture/act-as", { method: "POST" }, async (ctx) => {
              const created = await ctx.context.internalAdapter.createSession(person.id);

              return ctx.json({ id: created.id });
            }),
            signInDirectly: createAuthEndpoint(
              "/fixture/sign-in-directly",
              { method: "POST" },
              async (ctx) => {
                const created = await ctx.context.internalAdapter.createSession(person.id);

                return ctx.json({ id: created.id });
              },
            ),
          },
        },
      ],
      sessionProvider: async (_, path) => (path === "/fixture/act-as" ? providerId : undefined),
    },
  });

  const post = (path: string) =>
    auth.handler(
      new Request(`${environment.configuration.PLATFORM_URL}/api/auth${path}`, {
        method: "POST",
        headers: { origin: environment.configuration.PLATFORM_URL },
      }),
    );

  // Any other session for the address still needs the organization's SSO.
  expect((await post("/fixture/sign-in-directly")).status).not.toBe(200);

  const acting = await post("/fixture/act-as");

  expect(acting.status).toBe(200);
  const { id } = z.object({ id: z.string() }).parse(await acting.json());

  const [stored] = await database.select().from(session).where(eq(session.id, id));

  expect(stored?.identityOrganizationId).toBe(organizationId);
  // Acting as the person proves neither the provider's configuration nor their address.
  expect(stored?.companyConfiguration).toBe("");
  expect((await (await auth.$context).internalAdapter.findUserById(person.id))?.emailVerified).toBe(
    false,
  );
});

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { workerMetadata } from "@platform/contracts";
import * as embedded from "@platform/auth-proxy/embedded";
import { createAppAdmission } from "../src/lib/server/app-admission.ts";
import { createAppUserIdentity } from "../src/lib/server/app-user-identity.ts";
import { createDirectory } from "../src/lib/server/directory.ts";
import { createMemberDirectory } from "../src/lib/server/member-directory.ts";
import { Result } from "better-result";
import { issuer } from "@platform/auth-proxy/identity";
import { createTestEnvironment } from "./environment.ts";
import { createInstalledAppSignIn } from "../src/lib/server/app-sign-in-installed.ts";
import { createAppService } from "../src/lib/server/apps.ts";
import { createIdentityService } from "../src/lib/server/identity.ts";
import { hashAsset } from "../src/lib/server/asset-hash.ts";
import { createStorage } from "../src/lib/server/storage.ts";
import { memoryStorage } from "./memory-storage.fixture.ts";
import { apps, artifacts, deployments, organizationSettings } from "../src/lib/server/schema.ts";
import { member } from "../src/lib/server/auth-schema.ts";
import { embeddedHome } from "../src/lib/server/embedded-home.ts";
import { homeCatalog } from "../src/lib/server/home.ts";
import { allowedHost, matchesApp } from "../src/lib/home-catalog.ts";

const origin = "https://platform.example.test";

const host = "https://portal.example.test";

const endpoint = origin + "/organizations/widefleet/embed/catalog";

const subject = crypto.randomUUID();

describe("Embedded Home", () => {
  let env: Awaited<ReturnType<typeof createTestEnvironment>>;
  beforeAll(async () => {
    env = await createTestEnvironment(origin, "entra", { trustProvider: true });
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await env?.close();
  });

  const installIcon = async (
    appId: string,
    deploymentId: string,
    storage: ReturnType<typeof createStorage>,
  ) => {
    const db = env.database.db;
    const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const hash = hashAsset("/favicon.svg", bytes);
    const artifactId = crypto.randomUUID();
    await db.insert(artifacts).values({
      id: artifactId,
      appId,
      metadata: workerMetadata.parse({
        main_module: "worker.js",
        compatibility_date: "2026-10-01",
        assets: { upload_session: artifactId },
      }),
      modules: [],
      manifest: { "/favicon.svg": { hash, size: bytes.length } },
    });
    await db.insert(deployments).values({
      id: deploymentId,
      appId,
      artifactId,
      status: "succeeded",
      requestId: crypto.randomUUID(),
    });
    (await storage.put(`apps/${appId}/assets/${hash}`, bytes, "image/svg+xml")).unwrap();

    return bytes;
  };

  it("only accepts host messages from configured origins, including subdomains", () => {
    const origins = [host, "https://*.teams.example.test"];
    expect(allowedHost(host, origins)).toBe(true);
    expect(allowedHost("https://a.b.teams.example.test", origins)).toBe(true);

    for (const value of [
      "https://teams.example.test",
      "http://x.teams.example.test",
      "https://x.teams.example.test.evil.test",
      "https://x.teams.example.test:8888",
      "null",
    ])
      expect(allowedHost(value, origins)).toBe(false);
    expect(
      matchesApp({ hostname: "a", description: "Forecast", displayName: "Sales" }, " FORE "),
    ).toBe(true);
  });

  it("publishes the HTTPS workspace as a frame ancestor only with configured portals", async () => {
    const { identity } = await env.settings.resolve("widefleet");

    if (!identity) throw new Error("Missing test SSO");
    const put = vi.fn(async () => new Response(null, { status: 204 }));

    const installation = createInstalledAppSignIn(
      env.configuration,
      Buffer.alloc(32, 1).toString("base64url"),
      put,
      "immediate",
    );

    await installation.publish({ ...identity, embeddingOrigins: [host] }, "secret");
    expect(put).toHaveBeenLastCalledWith(
      expect.any(String),
      "PUT",
      expect.stringContaining('"embeddedHomeOrigin":"' + origin + '"'),
    );
    await installation.publish({ ...identity, embeddingOrigins: [] }, "secret");
    expect(put).toHaveBeenLastCalledWith(
      expect.any(String),
      "PUT",
      expect.not.stringContaining("embeddedHomeOrigin"),
    );
  });

  it("admits a new company member, isolates its cookie and checks app access on both Home views", async () => {
    const db = env.database.db;
    const service = createAppService(db, env.configuration);

    const directory = createDirectory(
      async (id) => (await env.settings.resolve(id)).identity,
      createMemberDirectory(db),
    );

    const runtime = {
      ...env,
      apps: service,
      storage: createStorage(env.configuration, memoryStorage()),
      admission: createAppAdmission(
        createAppUserIdentity(db, env.configuration, env.settings),
        directory,
      ),
      identity: createIdentityService(
        env.auth,
        db,
        env.configuration,
        undefined,
        undefined,
        env.encryption,
        env.settings,
      ),
    };

    await expect(embeddedHome(runtime, "widefleet")).rejects.toMatchObject({ status: 404 });
    await db.update(organizationSettings).set({ settings: { embeddingOrigins: [host] } });
    const home = await embeddedHome(runtime, "widefleet");

    const submit = (source: string) =>
      home.signIn(
        new Request(endpoint, {
          method: "POST",
          headers: { origin: source, "content-type": "application/json" },
          body: JSON.stringify({ token: "test" }),
        }),
      );

    await expect(submit(host)).rejects.toMatchObject({ status: 403 });
    await expect(home.catalog(new Request(endpoint))).rejects.toMatchObject({ status: 401 });
    vi.spyOn(embedded, "embeddedProfile").mockResolvedValue({
      identity: {
        id: subject,
        name: "Catalog Reader",
        email: "catalog@example.test",
        groups: [],
      },
      expiresAt: Date.now() + 600000,
    });
    const result = await submit(origin);
    const cookies = result.headers.getSetCookie();
    expect(cookies[0]).toContain("HttpOnly; SameSite=None; Partitioned");
    const headers = { cookie: cookies.map((v) => v.split(";")[0]).join("; ") };
    const request = new Request(endpoint, { headers });
    expect(await env.auth.api.getSession({ headers })).toBeNull();
    const { principal } = await home.catalog(request);
    expect(principal.role).toBe("member");
    const current = await env.settings.resolve("widefleet");

    if (!current.identity) throw new Error("Missing test SSO");
    const person = { issuer: issuer(current.identity.provider), subject };

    for (const [slug, accessGroups, accessPeople] of [
      ["public-app", [], []],
      ["direct-app", [], [person]],
      ["sales-app", ["sales"], []],
      ["other-app", ["finance"], []],
      ["hidden-app", [], []],
    ] as const) {
      const app = (
        await service.create(principal, { slug, displayName: slug, parentId: null })
      ).unwrap();

      await db
        .update(apps)
        .set({
          state: "active",
          appliedAccessRevision: 0,
          catalogListed: slug !== "hidden-app",
          activeDeploymentId: crypto.randomUUID(),
          accessGroups,
          accessPeople,
        })
        .where(eq(apps.id, app.id));
    }

    expect((await home.catalog(request)).apps.map((app) => app.displayName)).toEqual([
      "direct-app",
      "public-app",
    ]);

    const memberships = vi
      .spyOn(directory.groups, "memberships")
      .mockImplementation(async (_org, _subject, ids) =>
        Result.ok(ids.filter((id) => id === "sales")),
      );

    const visible = await homeCatalog(runtime, principal);
    memberships.mockClear();
    expect(visible.map((app) => app.displayName)).toEqual(
      (await home.catalog(request)).apps.map((app) => app.displayName),
    );
    const sales = visible.find((app) => app.displayName === "sales-app");

    if (!sales) throw new Error("Missing group grant");

    if (!sales.activeDeploymentId) throw new Error("Missing deployment");
    const bytes = await installIcon(sales.id, sales.activeDeploymentId, runtime.storage);
    await expect(home.icon(new Request(endpoint), sales.id)).rejects.toMatchObject({ status: 401 });
    expect((await home.icon(request, sales.id)).unwrap().icon?.bytes).toEqual(bytes);
    expect(memberships).toHaveBeenCalledTimes(1);

    await db
      .update(apps)
      .set({ accessGroups: ["other"] })
      .where(eq(apps.id, sales.id));
    expect((await home.catalog(request)).apps.map((app) => app.id)).not.toContain(sales.id);
    expect((await service.list(principal)).unwrap()).toHaveLength(5);
    await db
      .update(apps)
      .set({ ownerId: env.owner.id, catalogListed: false })
      .where(eq(apps.id, sales.id));
    expect((await home.icon(request, sales.id)).isErr()).toBe(true);
    await db.update(member).set({ role: "admin" }).where(eq(member.userId, principal.id));
    await submit(origin);
    expect((await home.catalog(request)).principal.role).toBe("admin");
    await db.delete(member).where(eq(member.userId, principal.id));
    await expect(home.catalog(request)).rejects.toMatchObject({ status: 403 });
    await expect(home.icon(request, sales.id)).rejects.toMatchObject({ status: 403 });
  });
});

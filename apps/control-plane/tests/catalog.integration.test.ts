import { Result } from "better-result";
import { createAppUserIdentity } from "../src/lib/server/app-user-identity.ts";
import { createDirectory, DirectoryUnavailable } from "../src/lib/server/directory.ts";
import { createMemberDirectory } from "../src/lib/server/member-directory.ts";
import { createAppAdmission } from "../src/lib/server/app-admission.ts";
import { homeCatalog } from "../src/lib/server/home.ts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppService } from "../src/lib/server/apps.ts";
import { apps } from "../src/lib/server/schema.ts";
import { createTestEnvironment } from "./environment.ts";

describe("App catalog", () => {
  let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
  let service: ReturnType<typeof createAppService>;
  let creator: Awaited<ReturnType<typeof person>>;
  let colleague: Awaited<ReturnType<typeof person>>;

  const person = async (name: string) => {
    const record = environment.users.createUser({ name, email: `${name}@example.test` });
    await environment.users.saveUser(record);
    await environment.linkMicrosoftUser(record.id);

    return {
      ...record,
      application: environment.application,
      role: "member" as const,
      admin: false,
      creator: true,
    };
  };

  const admin = () => ({
    ...environment.owner,
    application: { ...environment.application, admin: true },
    role: "owner" as const,
    admin: true,
    creator: true,
  });

  beforeAll(async () => {
    environment = await createTestEnvironment();
    service = createAppService(environment.database.db, {
      ...environment.configuration,
      APP_HTTPS_PORT: 25453,
    });
    creator = await person("creator");
    colleague = await person("colleague");
  });

  beforeEach(async () => {
    await environment.database.db.delete(apps);
  });

  afterAll(async () => {
    await environment.close();
  });

  const createApp = async (slug: string) =>
    (await service.create(creator, { slug, displayName: slug, parentId: null })).unwrap();

  const activate = async (appId: string) => {
    const activeDeploymentId = crypto.randomUUID();
    await environment.database.db
      .update(apps)
      .set({ state: "active", activeDeploymentId })
      .where(eq(apps.id, appId));

    return activeDeploymentId;
  };

  const home = () => {
    const directory = createDirectory(
      async (id) => (await environment.settings.resolve(id)).identity,
      createMemberDirectory(environment.database.db),
    );

    const identify = createAppUserIdentity(
      environment.database.db,
      environment.configuration,
      environment.settings,
    );

    return {
      ...environment,
      apps: service,
      directory,
      admission: createAppAdmission(identify, directory),
    };
  };

  const publish = async (slug: string, rules: Partial<typeof apps.$inferInsert> = {}) => {
    const app = await createApp(slug);
    await activate(app.id);
    await environment.database.db
      .update(apps)
      .set({ catalogListed: true, appliedAccessRevision: 0, ...rules })
      .where(eq(apps.id, app.id));

    return app;
  };

  it("filters Home once per member and keeps access rules out of the response", async () => {
    const runtime = home();

    const { issuer, subject } = await createAppUserIdentity(
      runtime.database.db,
      runtime.configuration,
      runtime.settings,
    )(colleague);

    await publish("open-app");
    await publish("direct-app", {
      accessPeople: [{ issuer, subject }],
      accessGroups: ["irrelevant"],
    });
    await publish("wrong-issuer", { accessPeople: [{ issuer: "https://other.example", subject }] });
    await publish("group-app", { accessGroups: ["team"] });
    await publish("private-app", { accessGroups: ["other"] });
    await publish("pending-app", { accessRevision: 1 });
    await publish("failed-app", { accessError: "failed" });
    const memberships = vi.spyOn(runtime.directory.groups, "memberships");
    const names = async () => (await homeCatalog(runtime, colleague)).map((app) => app.displayName);
    expect(await names()).toEqual(["direct-app", "open-app"]);
    expect(memberships).toHaveBeenCalledExactlyOnceWith(
      colleague.application.organizationId,
      subject,
      ["team", "other"],
    );
    memberships.mockResolvedValueOnce(Result.ok(["team"]));
    const visible = await homeCatalog(runtime, colleague);
    expect(visible.map((app) => app.displayName)).toEqual(["direct-app", "group-app", "open-app"]);
    expect(visible).toEqual(
      (await service.catalog(colleague))
        .unwrap()
        .filter((app) => visible.some((entry) => entry.id === app.id)),
    );
    memberships.mockResolvedValueOnce(Result.err(new DirectoryUnavailable({ message: "offline" })));
    expect(await names()).toEqual(["direct-app", "open-app"]);
    expect((await service.catalog(colleague)).unwrap()).toHaveLength(7);
  });

  it("does not grant usage through ownership or query the directory for direct rules", async () => {
    const runtime = home();
    const memberships = vi.spyOn(runtime.directory.groups, "memberships");
    await publish("restricted-app", {
      accessPeople: [{ issuer: "https://other.example", subject: "other" }],
    });
    await activate((await createApp("unlisted-app")).id);
    expect(await homeCatalog(runtime, creator)).toEqual([]);
    expect(await homeCatalog(runtime, admin())).toEqual([]);
    expect(await homeCatalog(runtime, { ...creator, id: crypto.randomUUID() })).toEqual([]);
    expect((await service.ownedLiveApps(creator)).unwrap()).toHaveLength(2);
    expect(memberships).not.toHaveBeenCalled();
  });

  it("requires explicit listing and exposes only launch information without management access", async () => {
    const app = await createApp("team-notes");
    expect(app.catalogListed).toBe(false);
    const activeDeploymentId = await activate(app.id);
    expect((await service.catalog(colleague)).unwrap()).toEqual([]);

    (await service.setCatalogListing(creator, app.id, true)).unwrap();
    expect((await service.catalog(colleague)).unwrap()).toEqual([
      {
        id: app.id,
        displayName: "team-notes",
        description: null,
        hostname: "team-notes.apps.localhost",
        url: "https://team-notes.apps.localhost:25453/",
        activeDeploymentId,
        connector: false,
        uses: [],
      },
    ]);
    expect((await service.list(colleague)).unwrap()).toEqual([]);
    expect(await service.get(colleague, app.id)).toMatchObject({ error: { code: "NOT_FOUND" } });
    expect(await service.history(colleague, app.id)).toMatchObject({
      error: { code: "NOT_FOUND" },
    });
    expect(await service.remove(colleague, app.id)).toMatchObject({ error: { code: "NOT_FOUND" } });
    expect(await service.setCatalogListing(colleague, app.id, false)).toMatchObject({
      error: { code: "NOT_FOUND" },
    });

    (await service.setCatalogListing(creator, app.id, false)).unwrap();
    expect((await service.catalog(colleague)).unwrap()).toEqual([]);
  });

  it("lets administrators change listings but rejects ordinary app collaborators", async () => {
    const app = await createApp("shared-app");
    await activate(app.id);
    (await service.grant(creator, app.id, colleague.id)).unwrap();
    expect(await service.setCatalogListing(colleague, app.id, true)).toMatchObject({
      error: { code: "FORBIDDEN" },
    });
    expect((await service.catalog(colleague)).unwrap()).toEqual([]);

    (await service.setCatalogListing(admin(), app.id, true)).unwrap();
    expect(await service.setCatalogListing(colleague, app.id, false)).toMatchObject({
      error: { code: "FORBIDDEN" },
    });
    expect((await service.catalog(colleague)).unwrap()).toHaveLength(1);
    (await service.setCatalogListing(admin(), app.id, false)).unwrap();
    expect((await service.catalog(colleague)).unwrap()).toEqual([]);
  });

  it.each([
    { state: "created", deployed: false, preview: false },
    { state: "active", deployed: false, preview: false },
    { state: "active", deployed: true, preview: true },
    { state: "deleting", deployed: true, preview: false },
  ] as const)("excludes ineligible apps: %j", async ({ state, deployed, preview }) => {
    const app = await createApp("ineligible");
    await environment.database.db
      .update(apps)
      .set({
        state,
        activeDeploymentId: deployed ? crypto.randomUUID() : null,
        parentId: preview ? crypto.randomUUID() : null,
      })
      .where(eq(apps.id, app.id));

    expect(await service.setCatalogListing(creator, app.id, true)).toMatchObject({
      error: { code: "CONFLICT" },
    });

    // A previously enabled listing must not override the current runtime state.
    await environment.database.db
      .update(apps)
      .set({ catalogListed: true })
      .where(eq(apps.id, app.id));
    expect((await service.catalog(colleague)).unwrap()).toEqual([]);
    (await service.setCatalogListing(creator, app.id, false)).unwrap();
  });

  it("offers owners their running apps, newest first, whether listed or not", async () => {
    const older = await createApp("older-app");
    const olderDeployment = await activate(older.id);
    const newer = await createApp("newer-app");
    await activate(newer.id);
    await environment.database.db
      .update(apps)
      .set({ createdAt: new Date(Date.now() + 1000) })
      .where(eq(apps.id, newer.id));
    // Apps without a running version and previews are not offered.
    await createApp("not-deployed");

    const preview = (
      await service.create(creator, {
        slug: "older-preview",
        displayName: "Older Preview",
        parentId: older.id,
      })
    ).unwrap();

    await activate(preview.id);
    (await service.setCatalogListing(creator, older.id, true)).unwrap();

    expect((await service.ownedLiveApps(creator)).unwrap()).toEqual([
      expect.objectContaining({ id: newer.id, catalogListed: false }),
      {
        id: older.id,
        displayName: "older-app",
        description: null,
        hostname: "older-app.apps.localhost",
        url: "https://older-app.apps.localhost:25453/",
        activeDeploymentId: olderDeployment,
        connector: false,
        uses: [],
        catalogListed: true,
      },
    ]);
    // Other people, administrators included, find only what is published.
    expect((await service.ownedLiveApps(colleague)).unwrap()).toEqual([]);
    expect((await service.ownedLiveApps(admin())).unwrap()).toEqual([]);
  });

  it("keeps listing through version changes, starts previews unlisted and hides deletion requests", async () => {
    const app = await createApp("published-app");
    await activate(app.id);
    (await service.setCatalogListing(creator, app.id, true)).unwrap();
    await activate(app.id);
    expect((await service.catalog(colleague)).unwrap()).toHaveLength(1);

    const preview = (
      await service.create(creator, {
        slug: "published-preview",
        displayName: "Published Preview",
        parentId: app.id,
      })
    ).unwrap();

    expect(preview.catalogListed).toBe(false);
    await activate(preview.id);
    expect((await service.catalog(colleague)).unwrap()).toHaveLength(1);

    (await service.remove(creator, app.id)).unwrap();
    expect((await service.catalog(colleague)).unwrap()).toEqual([]);
  });
});

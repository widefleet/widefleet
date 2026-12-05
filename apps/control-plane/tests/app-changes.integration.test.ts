import { eq } from "drizzle-orm";
import { Result } from "better-result";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appChanges } from "../src/lib/server/app-changes.ts";
import { createAppService } from "../src/lib/server/apps.ts";
import {
  apps,
  artifacts,
  cloudflareOperations,
  deploymentEvents,
  deployments,
  jobs,
} from "../src/lib/server/schema.ts";
import { transact } from "../src/lib/server/transactions.ts";
import { createTestEnvironment } from "./environment.ts";

describe("App change signals", () => {
  let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
  let service: ReturnType<typeof createAppService>;
  let creator: Awaited<ReturnType<typeof person>>;
  let colleague: Awaited<ReturnType<typeof person>>;
  const listening = new AbortController();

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

  const create = async (slug: string, parentId: string | null = null) =>
    (await service.create(creator, { slug, displayName: slug, parentId })).unwrap();

  // Publishing finishes before the write returns, so a signal is already waiting or never comes.
  const listen = async (appId: string) => {
    const changes = appChanges(appId, listening.signal);

    // The first value only confirms the subscription.
    await changes.next();

    // A wait that timed out still waits for the next signal, which the next check then sees.
    let waiting: Promise<true> | undefined;

    return {
      changed: () => {
        waiting ??= changes.next().then(() => {
          waiting = undefined;

          return true as const;
        });

        return Promise.race([
          waiting,
          new Promise<false>((resolve) => setTimeout(() => resolve(false), 100)),
        ]);
      },
    };
  };

  const deploy = async (appId: string) => {
    const artifactId = crypto.randomUUID();
    const deploymentId = crypto.randomUUID();

    await environment.database.db.transaction(async (transaction) => {
      await transaction
        .insert(artifacts)
        .values({ id: artifactId, appId, metadata: {}, manifest: {}, modules: [] });
      await transaction
        .insert(deployments)
        .values({ id: deploymentId, appId, artifactId, requestId: deploymentId });
    });

    return deploymentId;
  };

  beforeAll(async () => {
    environment = await createTestEnvironment();
    service = createAppService(environment.database.db, environment.configuration);
    creator = await person("creator");
    colleague = await person("colleague");
  });

  afterAll(async () => {
    listening.abort();
    await environment.close();
  });

  it("signals an app's pages after a service changes it", async () => {
    const app = await create("granted");
    const pages = await listen(app.id);

    (await service.grant(creator, app.id, colleague.id)).unwrap();

    expect(await pages.changed()).toBe(true);
    expect(await pages.changed()).toBe(false);
  });

  it("signals a preview's parent, which lists it", async () => {
    const parent = await create("parent");
    const preview = await create("preview", parent.id);
    const parentPages = await listen(parent.id);
    const previewPages = await listen(preview.id);
    const deploymentId = await deploy(preview.id);

    expect(await previewPages.changed()).toBe(true);
    expect(await parentPages.changed()).toBe(true);

    await environment.database.db.transaction(async (transaction) => {
      await transaction
        .insert(deploymentEvents)
        .values({ deploymentId, level: "info", message: "Synthetic progress" });
    });

    expect(await previewPages.changed()).toBe(true);
    expect(await parentPages.changed()).toBe(true);
  });

  it("signals every app an operation applies to", async () => {
    const first = await create("first");
    const second = await create("second");
    const firstPages = await listen(first.id);
    const secondPages = await listen(second.id);

    await environment.database.db.transaction(async (transaction) => {
      await transaction.insert(cloudflareOperations).values({
        id: crypto.randomUUID(),
        organizationId: first.organizationId,
        command: {},
        targets: [{ appId: first.id }, { appId: second.id }],
        result: {},
        createdAt: new Date(),
      });
    });

    expect(await firstPages.changed()).toBe(true);
    expect(await secondPages.changed()).toBe(true);
  });

  it("signals a job's progress but not its agent's lease renewals", async () => {
    const app = await create("job-lease");
    const pages = await listen(app.id);
    const id = crypto.randomUUID();
    const db = environment.database.db;

    await db.transaction(async (transaction) => {
      await transaction
        .insert(jobs)
        .values({ id, appId: app.id, organizationId: app.organizationId, kind: "deploy" });
    });
    expect(await pages.changed()).toBe(true);

    await db.transaction(async (transaction) => {
      await transaction
        .update(jobs)
        .set({ leaseUntil: new Date(Date.now() + 90_000) })
        .where(eq(jobs.id, id));
    });
    expect(await pages.changed()).toBe(false);

    await db.transaction(async (transaction) => {
      await transaction.update(jobs).set({ state: "running" }).where(eq(jobs.id, id));
    });
    expect(await pages.changed()).toBe(true);
  });

  it("signals nothing for writes that roll back", async () => {
    const app = await create("rolled-back");
    const pages = await listen(app.id);

    const rejected = await transact(environment.database.db, async (transaction) => {
      await transaction.update(apps).set({ displayName: "Discarded" }).where(eq(apps.id, app.id));

      return Result.err(new Error("Synthetic rejection"));
    });

    expect(rejected.isErr()).toBe(true);
    expect(await pages.changed()).toBe(false);

    await expect(
      environment.database.db.transaction(async (transaction) => {
        await transaction.update(apps).set({ displayName: "Failed" }).where(eq(apps.id, app.id));
        throw new Error("Synthetic failure");
      }),
    ).rejects.toThrow("Synthetic failure");
    expect(await pages.changed()).toBe(false);
  });
});

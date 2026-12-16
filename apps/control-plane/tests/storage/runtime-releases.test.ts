import type { z } from "zod";
import * as contract from "@platform/contracts";
import { Result } from "better-result";
import { sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { saveRuntime, loadRuntime } from "../../src/lib/server/runtime-releases.ts";
import { organizationRuntimes, jobs, runtimeReleases } from "../../src/lib/server/schema.ts";
import { transact } from "../../src/lib/server/transactions.ts";
import { createTestEnvironment } from "../environment.ts";
import { createStorageTestEnvironment } from "./environment.ts";

describe("Runtime installation with PostgreSQL and Azure Blob Storage", () => {
  let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
  let fixture: Awaited<ReturnType<typeof createStorageTestEnvironment>>;

  const save = (input: z.infer<typeof contract.runtimeRelease>) =>
    transact(environment.database.db, async (transaction) =>
      Result.ok(await saveRuntime(transaction, fixture.storage, input)),
    );

  const source = "export default {};";

  const release = contract.runtimeRelease.parse({
    protocol: 3,
    auth: 1,
    version: "99.0.0",
    celld: "0.6.3-widefleet.2",
    main: "loader.js",
    modules: [
      { name: "loader.js", source, sha256: createHash("sha256").update(source).digest("hex") },
    ],
  });

  const bytes = Buffer.from(JSON.stringify(release));
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const key = `packages/sha256/${checksum}.json`;

  const bundledRelease = async () =>
    contract.runtimeRelease.parse(
      JSON.parse(
        await readFile(new URL(import.meta.resolve("@platform/app-runtime/release")), "utf8"),
      ),
    );

  beforeAll(async () => {
    environment = await createTestEnvironment();
  });

  beforeEach(async () => {
    await environment.database.db.delete(jobs);
    await environment.database.db
      .update(organizationRuntimes)
      .set({ runtime: null, appliedRuntime: null, runtimeJobId: null });
    await environment.database.db.delete(runtimeReleases);
    fixture = await createStorageTestEnvironment("azure");
  });

  afterEach(async () => {
    await fixture?.close();
    expect(fixture?.failures).toEqual([]);
  });

  afterAll(async () => {
    await environment?.close();
  });

  it("loads saved 0.6.2 runtime packages without rewriting their metadata", async () => {
    const legacy = { ...release, version: "98.0.0", celld: "0.6.2" };
    const savedBytes = Buffer.from(JSON.stringify(legacy));

    const reference = {
      version: legacy.version,
      checksum: createHash("sha256").update(savedBytes).digest("hex"),
    };

    const savedKey = `packages/sha256/${reference.checksum}.json`;

    // Seed the exact bytes and references left by the previous control plane.
    fixture.objects.set(savedKey, savedBytes);
    await environment.database.db.insert(runtimeReleases).values(reference);
    await environment.database.db.update(organizationRuntimes).set({
      runtime: reference,
      appliedRuntime: reference,
    });

    expect(await loadRuntime(fixture.storage, reference)).toEqual({ runtime: legacy });
    expect(fixture.objects.get(savedKey)).toEqual(savedBytes);
  });

  it("accepts repeated and concurrent installs without replacing immutable package bytes", async () => {
    (await save(release)).unwrap();

    const results = await Promise.all([save(release), save(release)]);

    for (const result of results) expect(result.unwrap().version).toBe(release.version);
    expect([...fixture.objects.keys()]).toEqual([key]);
    expect(fixture.objects.get(key)).toEqual(bytes);
    expect(await environment.database.db.select().from(runtimeReleases)).toHaveLength(1);
  });

  it("installs the bundled version explicitly with a single upload on an empty execution", async () => {
    const bundled = await bundledRelease();
    const submitted = (await save(bundled)).unwrap();

    expect(submitted.version).toBe(bundled.version);
    expect(fixture.objects.size).toBe(1);
    expect(fixture.requests.map(({ method }) => method)).toEqual(["PUT"]);
  });

  it("reuses an uploaded package after the database transaction rolls back", async () => {
    await environment.database.db.execute(
      sql`ALTER TABLE runtime_release ADD CONSTRAINT reject_runtime_fixture CHECK (version <> '99.0.0')`,
    );

    try {
      const failed = await save(release);

      expect(failed.isErr()).toBe(true);
      expect(failed.isErr() && failed.error).toMatchObject({ _tag: "DatabaseUnavailable" });
      expect([...fixture.objects.keys()]).toEqual([key]);
      expect(fixture.objects.get(key)).toEqual(bytes);
      expect(await environment.database.db.select().from(runtimeReleases)).toHaveLength(0);
      expect(await environment.database.db.select().from(jobs)).toHaveLength(0);
      expect(await environment.database.db.select().from(organizationRuntimes)).toMatchObject([
        { runtime: null, runtimeJobId: null },
      ]);
    } finally {
      await environment.database.db.execute(
        sql`ALTER TABLE runtime_release DROP CONSTRAINT reject_runtime_fixture`,
      );
    }

    expect((await save(release)).unwrap().version).toBe(release.version);
    expect([...fixture.objects.keys()]).toEqual([key]);
    expect(fixture.objects.get(key)).toEqual(bytes);
    expect(await environment.database.db.select().from(runtimeReleases)).toHaveLength(1);
  });

  it("does not commit a release or job when artifact storage rejects the upload", async () => {
    fixture.failUpload(409, "ContainerBeingDeleted");
    const failed = await save(release);

    expect(failed.isErr()).toBe(true);
    expect(failed.isErr() && failed.error).toMatchObject({ _tag: "StorageUnavailable" });
    expect(fixture.objects.size).toBe(0);
    expect(await environment.database.db.select().from(runtimeReleases)).toHaveLength(0);
    expect(await environment.database.db.select().from(jobs)).toHaveLength(0);
    expect(await environment.database.db.select().from(organizationRuntimes)).toMatchObject([
      { runtime: null, runtimeJobId: null },
    ]);
  });

  it("rejects different valid bytes for an installed version", async () => {
    (await save(release)).unwrap();
    const changed = "export default { changed: true };";

    const failed = await save({
      ...release,
      modules: [
        {
          name: release.main,
          source: changed,
          sha256: createHash("sha256").update(changed).digest("hex"),
        },
      ],
    });

    expect(failed.isErr()).toBe(true);
    expect(failed.isErr() && failed.error).toMatchObject({ code: "CONFLICT" });
    expect([...fixture.objects.keys()]).toEqual([key]);
    expect(fixture.objects.get(key)).toEqual(bytes);
    expect(await environment.database.db.select().from(runtimeReleases)).toMatchObject([
      { version: release.version, checksum },
    ]);
  });
});

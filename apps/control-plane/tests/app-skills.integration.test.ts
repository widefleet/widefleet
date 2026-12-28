import * as contract from "@platform/contracts";
import { Result } from "better-result";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { hashAsset } from "../src/lib/server/asset-hash.ts";
import { createRuntime } from "../src/lib/server/runtime-services.ts";
import { createStorage } from "../src/lib/server/storage.ts";
import { createTestEnvironment } from "./environment.ts";
import { memoryStorage } from "./memory-storage.fixture.ts";

let environment: Awaited<ReturnType<typeof createTestEnvironment>>;

beforeAll(async () => {
  environment = await createTestEnvironment();
});

afterAll(async () => environment?.close());

const encoder = new TextEncoder();

const skill = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`;

it("publishes the skills in an app's static assets and rejects invalid ones with the reason", async () => {
  const runtime = await createRuntime({
    configuration: environment.configuration,
    database: environment.database,
    settings: environment.settings,
    storage: createStorage(environment.configuration, memoryStorage()),
    reporting: environment.reporting,
    encryption: environment.encryption,
  })();

  vi.spyOn(runtime.identity, "authenticate").mockResolvedValue(
    Result.ok({
      ...environment.owner,
      role: "owner",
      admin: true,
      creator: true,
      application: environment.application,
    }),
  );

  const principal = (
    await runtime.identity.authenticate(new Request("http://localhost"), "platform:write")
  ).unwrap();

  const app = (
    await runtime.apps.create(
      principal,
      contract.createAppInput.parse({ slug: "skilled", displayName: "skilled" }),
    )
  ).unwrap();

  // Uploads the assets as the CLI does, then publishes the worker.
  const publish = async (assets: Record<string, string>) => {
    const files = Object.entries(assets).map(([path, text]) => {
      const bytes = encoder.encode(text);

      return { path, bytes, hash: hashAsset(path, bytes) };
    });

    const session = (
      await runtime.uploads.start(
        principal,
        app.id,
        Object.fromEntries(
          files.map(({ path, bytes, hash }) => [path, { hash, size: bytes.byteLength }]),
        ),
      )
    ).unwrap();

    for (const { hash, bytes } of files)
      if (session.missing.includes(hash))
        (await runtime.uploads.putAsset(principal, app.id, session.id, hash, bytes)).unwrap();

    return runtime.uploads.publish(
      principal,
      app.id,
      contract.workerMetadata.parse({
        main_module: "worker.js",
        compatibility_date: "2026-10-01",
        bindings: [],
        assets: { upload_session: session.id, binding: "ASSETS" },
      }),
      null,
      [
        {
          name: "worker.js",
          type: "esm",
          bytes: encoder.encode('export default { fetch: () => new Response("") };\n'),
        },
      ],
      crypto.randomUUID(),
    );
  };

  const stored = async (artifactId: string) => {
    const key = `apps/${app.id}/skills/${artifactId}.json`;

    return (await runtime.storage.exists(key)).unwrap()
      ? contract.appSkills.parse(
          JSON.parse(new TextDecoder().decode((await runtime.storage.get(key)).unwrap())),
        )
      : null;
  };

  const deployments = () =>
    environment.database.db.query.deployments.findMany({
      where: (deployments, { eq }) => eq(deployments.appId, app.id),
    });

  // An invalid skill fails the deployment with the reason.
  const rejected = await publish({
    "/.well-known/agent-skills/triage/SKILL.md": skill("move-issues", "Moves issues."),
  });

  expect(rejected.isErr() && rejected.error).toMatchObject({ code: "BAD_REQUEST" });
  expect(rejected.isErr() && rejected.error.message).toContain("must match");
  expect(await deployments()).toEqual([]);

  // Skills come with their references; hidden files and other assets stay out.
  const published = (
    await publish({
      "/index.html": "<h1>App</h1>",
      "/.well-known/agent-skills/triage/SKILL.md": skill("triage", "Triages new issues."),
      "/.well-known/agent-skills/triage/references/states.md": "States",
      "/.well-known/agent-skills/triage/.DS_Store": "x",
    })
  ).unwrap();

  expect(await stored(published.artifactId)).toEqual({
    format: 1,
    skills: [{ name: "triage", description: "Triages new issues." }],
    files: {
      "triage/SKILL.md": skill("triage", "Triages new issues."),
      "triage/references/states.md": "States",
    },
  });

  // An app without skills in its assets publishes none.
  expect(
    await stored((await publish({ "/index.html": "<h1>App</h1>" })).unwrap().artifactId),
  ).toBeNull();
});

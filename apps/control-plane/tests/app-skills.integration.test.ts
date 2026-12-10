import * as contract from "@platform/contracts";
import { Result } from "better-result";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createRuntime } from "../src/lib/server/runtime-services.ts";
import { createStorage } from "../src/lib/server/storage.ts";
import { createTestEnvironment } from "./environment.ts";
import { memoryStorage } from "./memory-storage.fixture.ts";

let environment: Awaited<ReturnType<typeof createTestEnvironment>>;

beforeAll(async () => {
  environment = await createTestEnvironment();
});

afterAll(async () => environment?.close());

const skill = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`;

it("publishes an app's skills with its artifact and rejects invalid ones with the reason", async () => {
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

  // An entrypoint with its documented methods, as the CLI extracts them.
  const entrypoint = (name: string, methods: string[]) => ({
    name,
    summary: "",
    remarks: "",
    examples: [],
    http: name === "default",
    methods: methods.map((method) => ({
      name: method,
      summary: "",
      remarks: "",
      examples: [],
      throws: [],
      signatures: [{ parameters: [], returns: { type: "Promise<void>", description: "" } }],
    })),
  });

  const publish = (
    sessionId: string,
    skills: Record<string, string> | null,
    requestId: string,
    api = entrypoint("Reader", ["read"]),
  ) =>
    runtime.uploads.publish(
      principal,
      app.id,
      contract.workerMetadata.parse({
        main_module: "worker.js",
        compatibility_date: "2026-10-01",
        bindings: [],
        entrypoints: [api.name],
        assets: { upload_session: sessionId, binding: "ASSETS" },
      }),
      contract.serviceDocumentation.parse({ format: 3, entrypoints: [api], types: [] }),
      skills,
      [
        {
          name: "worker.js",
          type: "esm",
          bytes: new TextEncoder().encode('export default { fetch: () => new Response("") };\n'),
        },
      ],
      requestId,
    );

  const session = () => runtime.uploads.start(principal, app.id, {}).then((s) => s.unwrap().id);

  const deployments = () =>
    environment.database.db.query.deployments.findMany({
      where: (deployments, { eq }) => eq(deployments.appId, app.id),
    });

  // An invalid skill fails the deployment before anything is stored.
  const rejected = await publish(
    await session(),
    { "triage/SKILL.md": skill("move-issues", "Moves issues.") },
    crypto.randomUUID(),
  );

  expect(rejected.isErr() && rejected.error).toMatchObject({ code: "BAD_REQUEST" });
  expect(rejected.isErr() && rejected.error.message).toContain("must match");
  expect(await deployments()).toEqual([]);

  const files = {
    "triage/SKILL.md": skill("triage", "Triages new issues."),
    "triage/references/states.md": "States",
  };

  const sessionId = await session();
  const requestId = crypto.randomUUID();
  const published = (await publish(sessionId, files, requestId)).unwrap();

  expect(
    contract.appSkills.parse(
      JSON.parse(
        new TextDecoder().decode(
          (
            await runtime.storage.get(`apps/${app.id}/skills/${published.artifactId}.json`)
          ).unwrap(),
        ),
      ),
    ),
  ).toEqual({ format: 1, skills: [{ name: "triage", description: "Triages new issues." }], files });

  // A retry of the same upload must carry the same skills, in any order.
  expect(
    (
      await publish(sessionId, Object.fromEntries(Object.entries(files).toReversed()), requestId)
    ).isOk(),
  ).toBe(true);
  expect(
    await publish(sessionId, { "triage/SKILL.md": skill("triage", "Something else.") }, requestId),
  ).toMatchObject({ error: { code: "CONFLICT" } });
  expect(await publish(sessionId, null, requestId)).toMatchObject({
    error: { code: "CONFLICT" },
  });

  // A retry cannot add skills to an artifact that was published without them.
  const bare = await session();
  const bareRequest = crypto.randomUUID();
  const withoutSkills = (await publish(bare, null, bareRequest)).unwrap();

  expect(await publish(bare, files, bareRequest)).toMatchObject({ error: { code: "CONFLICT" } });
  expect(
    (
      await runtime.storage.exists(`apps/${app.id}/skills/${withoutSkills.artifactId}.json`)
    ).unwrap(),
  ).toBe(false);

  // Skills explain how to combine methods: a web app whose handler offers none publishes none.
  const headless = (
    await publish(
      await session(),
      { "x/SKILL.md": "invalid" },
      crypto.randomUUID(),
      entrypoint("default", []),
    )
  ).unwrap();

  expect(
    (await runtime.storage.exists(`apps/${app.id}/skills/${headless.artifactId}.json`)).unwrap(),
  ).toBe(false);
});

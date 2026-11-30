import { templateIds, templateRepository } from "./template-repository.fixture.ts";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import * as contract from "@platform/contracts";
import { Result } from "better-result";
import { createApi } from "../src/lib/server/api.ts";
import { deploymentCommand } from "../src/lib/server/deployment-execution.ts";
import { createRuntime, type Runtime } from "../src/lib/server/runtime-services.ts";
import { createStorage } from "../src/lib/server/storage.ts";
import { createTestEnvironment } from "./environment.ts";
import { memoryStorage } from "./memory-storage.fixture.ts";
import { AuthenticationFailed } from "../src/lib/server/identity.ts";
import { runtimeConfigurationSchema } from "../src/lib/server/config.ts";
import { apps, artifacts, deployments } from "../src/lib/server/schema.ts";

let environment: Awaited<ReturnType<typeof createTestEnvironment>>;

let runtime: Runtime;

const originalFetch = globalThis.fetch;

beforeAll(async () => {
  environment = await createTestEnvironment();
  runtime = await createRuntime({
    configuration: environment.configuration,
    database: environment.database,
    settings: environment.settings,
    storage: createStorage(environment.configuration, memoryStorage()),
    reporting: environment.reporting,
    encryption: environment.encryption,
  })();
});

beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));

    return (await templateRepository(url)) ?? originalFetch(input, init);
  });

  vi.spyOn(runtime.identity, "authenticate").mockResolvedValue(
    Result.ok({
      ...environment.owner,
      role: "owner",
      admin: true,
      creator: true,
      application: environment.application,
    }),
  );
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => environment?.close());

const request = (path: string, body: string) =>
  createApi(runtime)(
    new Request(`http://localhost/api/v1${path}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body,
    }),
  );

it("lets members discover templates without creating apps or granting management access", async () => {
  const principal = (
    await runtime.identity.authenticate(new Request("http://localhost"), "platform:read")
  ).unwrap();

  vi.mocked(runtime.identity.authenticate).mockResolvedValue(
    Result.ok({
      ...principal,
      role: "member",
      admin: false,
      creator: false,
      application: { ...principal.application, admin: false },
    }),
  );
  const create = vi.spyOn(runtime.apps, "create");
  const api = createApi(runtime);
  const listing = await api(new Request("http://localhost/api/v1/catalog/templates"));
  expect(listing.status).toBe(200);
  const catalog = contract.appTemplateCatalog.parse(await listing.json());
  expect(catalog.templates.map(({ id }) => id)).toEqual(await templateIds());
  expect(catalog.createPrompt).toContain(
    `--organization '${principal.application.organizationId}'`,
  );

  for (const { id } of catalog.templates) {
    const response = await api(new Request(`http://localhost/api/v1/catalog/templates/${id}`));
    expect(response.status).toBe(200);
    const template = contract.appTemplate.parse(await response.json());
    expect(template.id).toBe(id);
    expect(template.network?.backend.length).toBeGreaterThan(0);
    expect(template.source).toBe(
      `https://github.com/widefleet/widefleet/tree/main/templates/${id}`,
    );
    expect(template.prompt).toContain(
      `--url '${environment.configuration.PLATFORM_URL}' --organization '${principal.application.organizationId}' catalog templates show ${id}`,
    );
    expect(template.markdown).toContain("## Set up");
    expect(template.markdown).toContain(`widefleet connect ${id}`);
    expect(template).not.toHaveProperty("instructions");
  }

  const filtered = await api(
    new Request("http://localhost/api/v1/catalog/templates?search=PULL%20REQUESTS"),
  );

  expect(
    contract.appTemplateCatalog.parse(await filtered.json()).templates.map(({ id }) => id),
  ).toEqual(["github"]);
  const empty = await api(new Request("http://localhost/api/v1/catalog/templates?search=missing"));
  expect(contract.appTemplateCatalog.parse(await empty.json()).templates).toEqual([]);
  const missing = await api(new Request("http://localhost/api/v1/catalog/templates/missing"));
  expect(missing.status).toBe(404);
  expect(await missing.json()).toMatchObject({ code: "NOT_FOUND" });
  const invalid = await api(new Request("http://localhost/api/v1/catalog/templates/INVALID"));
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toMatchObject({ code: "INVALID_REQUEST" });
  const unknownRoute = await api(new Request("http://localhost/api/v1/catalog/unknown-route"));
  expect(unknownRoute.status).toBe(404);
  expect(await unknownRoute.json()).toEqual({ code: "ROUTE_NOT_FOUND", message: "Not found" });
  expect(create).not.toHaveBeenCalled();
  expect(runtime.identity.authenticate).toHaveBeenLastCalledWith(
    expect.any(Request),
    "platform:read",
    false,
  );
});

it.each([undefined, "", "fixture-catalog-token"])(
  "keeps the optional catalog token on the server (%s)",
  async (token) => {
    const { GITHUB_TOKEN } = runtimeConfigurationSchema.parse({
      ...environment.environment,
      GITHUB_TOKEN: token,
    });

    const api = createApi({
      ...runtime,
      configuration: { ...runtime.configuration, GITHUB_TOKEN },
    });

    const listing = await api(new Request("http://localhost/api/v1/catalog/templates"));
    expect(listing.status).toBe(200);
    const catalog = contract.appTemplateCatalog.parse(await listing.json());
    const ids = await templateIds();
    expect(catalog.templates).toHaveLength(ids.length);
    const detail = await api(new Request("http://localhost/api/v1/catalog/templates/gmail"));
    expect(detail.status).toBe(200);
    const template = contract.appTemplate.parse(await detail.json());
    expect(JSON.stringify({ catalog, template })).not.toContain("fixture-catalog-token");

    const requests = vi
      .mocked(globalThis.fetch)
      .mock.calls.map(([input, init]) => new Request(input, init));

    const directory = requests.filter(
      (request) => new URL(request.url).hostname === "api.github.com",
    );

    expect(directory).toHaveLength(1);
    expect(directory[0]?.headers.get("authorization")).toBe(token ? `Bearer ${token}` : null);

    const documents = requests.filter(
      (request) => new URL(request.url).hostname === "raw.githubusercontent.com",
    );

    // Each listed template, then the detail's template.md, widefleet.jsonc and wrangler.jsonc.
    expect(documents).toHaveLength(ids.length + 3);

    for (const document of documents) expect(document.headers.has("authorization")).toBe(false);
  },
);

it("reads a new template from its directory and frontmatter without provider-specific fields", async () => {
  const markdown =
    "## Start\n\nCreate a board and add `https://YOUR-APP-HOST/callback`.\n\n```text\n---\n```\n";

  const requests: string[] = [];
  vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push(url.href);

    if (url.hostname === "api.github.com")
      return Response.json([
        { type: "file", name: "README.md" },
        { type: "dir", name: "kanban" },
        { type: "dir", name: "no-template" },
        { type: "dir", name: "../outside" },
      ]);

    if (url.pathname.endsWith("/no-template/template.md"))
      return new Response(null, { status: 404 });

    // A template without widefleet.jsonc declares no network access.
    if (url.pathname.endsWith("/widefleet.jsonc")) return new Response(null, { status: 404 });

    // Templates read wrangler.json when they have no wrangler.jsonc.
    if (url.pathname.endsWith("/wrangler.jsonc")) return new Response(null, { status: 404 });

    if (url.pathname.endsWith("/wrangler.json"))
      return Response.json({ main: "src/app.ts", secrets: { required: ["BOARD_TOKEN"] } });

    return new Response(
      `\uFEFF---\r\nname: Team board\r\ndescription: >-\r\n  Organize tasks\r\n  together.\r\nfutureField: [one, two]\r\nid: spoofed\r\ninstalledAppId: ${crypto.randomUUID()}\r\nsecretHelp:\r\n  BOARD_TOKEN: "Open [API settings](https://example.test/settings) for YOUR-APP-HOST."\r\n---\r\n${markdown}`,
    );
  });
  const api = createApi(runtime);
  const listing = await api(new Request("http://localhost/api/v1/catalog/templates"));
  expect(listing.status).toBe(200);
  expect(contract.appTemplateCatalog.parse(await listing.json()).templates).toEqual([
    {
      id: "kanban",
      name: "Team board",
      description: "Organize tasks together.",
      installedAppId: null,
    },
  ]);
  const response = await api(new Request("http://localhost/api/v1/catalog/templates/kanban"));
  expect(response.status).toBe(200);
  const template = contract.appTemplate.parse(await response.json());
  expect(template.id).toBe("kanban");
  expect(template.installedAppId).toBeNull();
  expect(template).not.toHaveProperty("futureField");

  // An install under the template's name gets this host, which the instructions name.
  const host = new URL(
    `https://kanban.${environment.configuration.APP_DOMAIN}:${environment.configuration.APP_HTTPS_PORT}`,
  ).host;

  expect(template.appHost).toBe(host);
  expect(template.nameTaken).toBe(false);
  expect(template.markdown).toBe(markdown.replace("YOUR-APP-HOST", host));
  expect(template.network).toBeUndefined();
  expect(template.requiredSecrets).toEqual(["BOARD_TOKEN"]);
  expect(template.secretHelp).toEqual({
    BOARD_TOKEN: `Open [API settings](https://example.test/settings) for ${host}.`,
  });
  expect(template.source).toBe("https://github.com/widefleet/widefleet/tree/main/templates/kanban");
  expect(template.prompt).toContain("catalog templates show kanban");
  expect(template.prompt).not.toMatch(/OAuth|personal account/i);
  expect(requests).not.toContainEqual(expect.stringContaining("outside"));

  // While a deployed app has the template's name, the host leaves the name open.
  const takenId = crypto.randomUUID();
  const artifactId = crypto.randomUUID();

  await environment.database.db.insert(apps).values({
    id: takenId,
    slug: "kanban",
    displayName: "Kanban",
    organizationId: environment.application.organizationId,
    ownerId: environment.owner.id,
    hostname: `kanban.${environment.configuration.APP_DOMAIN}`,
    state: "active",
  });
  await environment.database.db.insert(artifacts).values({
    id: artifactId,
    appId: takenId,
    metadata: contract.workerMetadata.parse({
      main_module: "worker.js",
      compatibility_date: "2026-10-01",
      assets: { upload_session: artifactId, binding: "ASSETS" },
    }),
    manifest: {},
    modules: [{ name: "worker.js", type: "esm", size: 1, sha256: "a".repeat(64) }],
  });
  await environment.database.db.insert(deployments).values({
    id: crypto.randomUUID(),
    appId: takenId,
    artifactId,
    status: "succeeded",
    requestId: crypto.randomUUID(),
  });

  const taken = contract.appTemplate.parse(
    await (await api(new Request("http://localhost/api/v1/catalog/templates/kanban"))).json(),
  );

  const namedHost = host.replace(/^kanban/u, "<app-name>");

  expect(taken.nameTaken).toBe(true);
  expect(taken.appHost).toBe(namedHost);
  expect(taken.markdown).toBe(markdown.replace("YOUR-APP-HOST", namedHost));
  expect(taken.secretHelp).toEqual({
    BOARD_TOKEN: `Open [API settings](https://example.test/settings) for ${namedHost}.`,
  });

  // Once installed under another name, the instructions name that app's host.
  const appId = crypto.randomUUID();
  const hostname = `board.${environment.configuration.APP_DOMAIN}`;

  await environment.database.db.insert(apps).values({
    id: appId,
    slug: "board",
    displayName: "Board",
    organizationId: environment.application.organizationId,
    ownerId: environment.owner.id,
    hostname,
    templateId: "kanban",
    state: "active",
  });

  const installed = contract.appTemplate.parse(
    await (await api(new Request("http://localhost/api/v1/catalog/templates/kanban"))).json(),
  );

  const installedHost = new URL(`https://${hostname}:${environment.configuration.APP_HTTPS_PORT}`)
    .host;

  expect(installed.installedAppId).toBe(appId);
  expect(installed.nameTaken).toBe(false);
  expect(installed.appHost).toBe(installedHost);
  expect(installed.markdown).toBe(markdown.replace("YOUR-APP-HOST", installedHost));
});

it.each([
  { status: 503, content: "" },
  { status: 200, content: "No frontmatter" },
  { status: 200, content: "---\nname: [broken\n---\nInstructions" },
  { status: 200, content: "---\nname: Gmail\n---\nInstructions" },
  { status: 200, content: "---\nname: Gmail\ndescription: Mail\nsecretHelp: []\n---\n" },
])("reports unavailable template content ($status, $content)", async ({ status, content }) => {
  vi.mocked(globalThis.fetch).mockResolvedValue(new Response(content, { status }));

  const response = await createApi(runtime)(
    new Request("http://localhost/api/v1/catalog/templates/gmail"),
  );

  expect(response.status).toBe(503);
});

it("reports a GitHub listing failure instead of an empty catalog", async () => {
  vi.mocked(globalThis.fetch).mockResolvedValue(new Response(null, { status: 403 }));

  const response = await createApi(runtime)(
    new Request("http://localhost/api/v1/catalog/templates"),
  );

  expect(response.status).toBe(503);
});

it.each(["/catalog/templates", "/catalog/templates/gmail"])(
  "requires authentication for %s",
  async (path) => {
    vi.mocked(runtime.identity.authenticate).mockResolvedValue(
      Result.err(new AuthenticationFailed({ code: "UNAUTHORIZED", message: "Sign in" })),
    );
    expect((await createApi(runtime)(new Request(`http://localhost/api/v1${path}`))).status).toBe(
      401,
    );
  },
);

it.each(["backend", "browser"])(
  "passes %s network changes through hosted command validation",
  async (target) => {
    const change = runtime.network.change;

    vi.spyOn(runtime.network, "change").mockImplementation((actor, appId, input) => {
      deploymentCommand.parse({
        kind: "network",
        id: crypto.randomUUID(),
        appId,
        actor,
        input,
        createdAt: new Date().toISOString(),
      });

      return change(actor, appId, input);
    });

    const actor = (
      await runtime.identity.authenticate(new Request("http://localhost"), "platform:write")
    ).unwrap();

    const app = (
      await runtime.apps.create(
        actor,
        contract.createAppInput.parse({
          slug: `network-${target}`,
          displayName: "Network fixture",
        }),
      )
    ).unwrap();

    for (const action of ["allow", "deny"]) {
      const response = await request(
        `/apps/${app.id}/network`,
        JSON.stringify({
          target,
          action,
          origins: ["https://api.example.test"],
        }),
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        state: "saved",
        policy: { [target]: action === "allow" ? ["https://api.example.test"] : [] },
      });
    }
  },
);

it("passes access changes through hosted command validation", async () => {
  const change = runtime.appAccess.change;

  vi.spyOn(runtime.appAccess, "change").mockImplementation((actor, appId, input) => {
    deploymentCommand.parse({
      kind: "access",
      id: crypto.randomUUID(),
      appId,
      actor,
      input,
      createdAt: new Date().toISOString(),
    });

    return change(actor, appId, input);
  });

  const actor = (
    await runtime.identity.authenticate(new Request("http://localhost"), "platform:write")
  ).unwrap();

  const app = (
    await runtime.apps.create(
      actor,
      contract.createAppInput.parse({ slug: "access-change", displayName: "Access fixture" }),
    )
  ).unwrap();

  const initial = (await runtime.appAccess.read(actor, app.id)).unwrap();

  const response = await request(
    `/apps/${app.id}/access`,
    JSON.stringify({
      revision: initial.revision,
      groups: ["engineering"],
    }),
  );

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    state: "saved",
    revision: initial.revision + 1,
    groups: ["engineering"],
  });
});

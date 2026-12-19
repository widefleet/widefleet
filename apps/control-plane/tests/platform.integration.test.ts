import { createConnectionService } from "../src/lib/server/connections.ts";
import { createAppSource } from "../src/lib/server/app-source.ts";
import { createAppSecrets, storedAppSecrets } from "../src/lib/server/app-secrets.ts";
import { createWorkflowService } from "../src/lib/server/workflows.ts";
import { createMigrationService } from "../src/lib/server/migrations.ts";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRuntimeReleaseService } from "../src/lib/server/runtime-releases.ts";
import { createDirectory } from "../src/lib/server/directory.ts";
import { createMemberDirectory } from "../src/lib/server/member-directory.ts";
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  type S3Client,
} from "@aws-sdk/client-s3";
import { createS3Client } from "../src/lib/server/storage/s3.ts";
import * as contract from "@platform/contracts";
import {
  createSealing,
  parseKeyring,
  sealFor,
  sealedForRecipient,
} from "@platform/contracts/keyring";
import { Result } from "better-result";
import { and, eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createAgentService } from "../src/lib/server/agents.ts";
import { createApi } from "../src/lib/server/api.ts";
import { apiResource } from "../src/lib/server/auth-options.ts";
import { createAppAccessService } from "../src/lib/server/app-access.ts";
import { createAppSignInIssuer } from "../src/lib/server/app-user-identity.ts";
import { createNetworkService } from "../src/lib/server/network.ts";
import { createAppService } from "../src/lib/server/apps.ts";
import { organization, user } from "../src/lib/server/auth-schema.ts";
import { hashAsset } from "../src/lib/server/asset-hash.ts";
import { createIdentityService } from "../src/lib/server/identity.ts";
import { createMcpManagement } from "../src/lib/server/mcp-service.ts";
import { signAppDirectory, verifyAppDirectory } from "@platform/auth-proxy/app-directory";
import { createJobService } from "../src/lib/server/jobs.ts";
import {
  agents,
  apps,
  artifacts,
  organizationRuntimes,
  jobs,
  runtimeReleases,
} from "../src/lib/server/schema.ts";
import { InvalidOperation, StorageUnavailable } from "../src/lib/server/errors.ts";
import { transact } from "../src/lib/server/transactions.ts";
import { createStorage } from "../src/lib/server/storage.ts";
import { createUploadService } from "../src/lib/server/uploads.ts";
import { createTemplateInstalls } from "../src/lib/server/template-installs.ts";
import { createBuildService } from "../src/lib/server/builds.ts";
import { createTestEnvironment } from "./environment.ts";
import { keySet, keyVersion } from "./keyring.fixture.ts";
import { createTelemetry } from "../src/lib/server/telemetry.ts";

describe("Platform API with PostgreSQL and RustFS", () => {
  let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
  let api: ReturnType<typeof createApi>;
  let storage: ReturnType<typeof createStorage>;
  let s3: S3Client;
  let adminHeaders: Headers;
  let outsiderHeaders: Headers;
  let outsiderId: string;
  let agentId: string;
  let organizationId: string;
  let agentHeaders: Headers;
  const directoryRequests: URL[] = [];
  const reportedOperations: z.infer<typeof contract.reportingOperation>[] = [];
  let directoryStatus = 200;
  const directoryKey = "local-app-directory-key-never-deploy";

  beforeAll(async () => {
    environment = await createTestEnvironment();
    environment.configuration.S3_BUCKET = `test-${crypto.randomUUID()}`;
    const configuration = environment.configuration;
    s3 = createS3Client(configuration);
    await s3.send(new CreateBucketCommand({ Bucket: configuration.S3_BUCKET }));
    storage = createStorage(configuration);
    api = createApi({
      directory: createDirectory(
        async () => ({
          ...configuration.IDENTITY,
          directory: {
            ...configuration.IDENTITY.management,
            fields: [
              { name: "personnelNumber", source: "employeeId" },
              { name: "costCenter", source: "employeeOrgData.costCenter" },
            ],
            grant: null,
          },
        }),
        createMemberDirectory(environment.database.db),
        async (input, init) => {
          const request = new Request(input, init);

          if (request.url.endsWith("/token"))
            return Response.json({ access_token: "directory-test-token", expires_in: 3600 });
          directoryRequests.push(new URL(request.url));

          if (directoryStatus !== 200)
            return new Response("sensitive upstream error", { status: directoryStatus });

          const path = new URL(request.url).pathname;

          if (path === "/v1.0/users" || path.endsWith("/transitiveMembers/microsoft.graph.user")) {
            const page = {
              value: [
                {
                  id: "00000000-0000-4000-8000-000000000021",
                  displayName: "Alice Einkauf",
                  accountEnabled: true,
                  mail: "alice@example.test",
                  jobTitle: "Buyer",
                  department: null,
                  employeeId: "4711",
                  employeeOrgData: { costCenter: "CC-9", division: null },
                },
              ],
            };

            // The first page links the next one.
            return Response.json(
              new URL(request.url).searchParams.has("$skiptoken")
                ? page
                : {
                    ...page,
                    "@odata.nextLink":
                      "https://graph.microsoft.com/v1.0/users?$top=1&$skiptoken=next-page",
                  },
            );
          }

          return Response.json({
            value: [
              {
                id: "00000000-0000-4000-8000-000000000011",
                displayName: "Einkauf International",
                description: "Procurement",
              },
            ],
          });
        },
      ),
      ...environment,
      // The edge verifies app directory statements with the key the runtime signs them with.
      settings: {
        ...environment.settings,
        verifyDirectory: (_organizationId: string, statement: string) =>
          verifyAppDirectory(directoryKey, statement),
      },
      storage,
      identity: createIdentityService(environment.auth, environment.database.db, configuration),
      mcpManagement: createMcpManagement(
        environment.database.db,
        configuration,
        environment.settings,
        environment.auth,
      ),
      apps: createAppService(environment.database.db, configuration),
      network: createNetworkService(environment.database.db),
      appAccess: createAppAccessService(
        environment.database.db,
        createAppSignInIssuer(configuration, environment.settings),
      ),
      workflows: createWorkflowService(environment.database.db),
      migrations: createMigrationService(environment.database.db, storage),
      connections: createConnectionService(environment.database.db, storage),
      appSecrets: createAppSecrets(environment.database.db, environment.encryption),
      agents: createAgentService(environment.database.db),
      jobs: createJobService(environment.database.db, storage, environment.encryption, (event) => {
        reportedOperations.push(event);
      }),
      releases: createRuntimeReleaseService(undefined, async () => ["0.8.0"]),
      uploads: createUploadService(environment.database.db, storage, configuration),
      builds: createBuildService(environment.database.db),
      templates: createTemplateInstalls(
        configuration,
        createAppService(environment.database.db, configuration),
        createUploadService(environment.database.db, storage, configuration),
        createNetworkService(environment.database.db),
        createAppSecrets(environment.database.db, environment.encryption),
        createAppSource(environment.database.db),
      ),
      telemetry: createTelemetry(environment.database.db, storage, configuration),
    });
    const admin = environment.users.createUser({ email: "admin@example.test" });
    const outsider = environment.users.createUser({ email: "outsider@example.test" });
    outsiderId = outsider.id;
    await environment.users.saveUser(admin);
    await environment.users.saveUser(outsider);
    await environment.linkMicrosoftUser(admin.id, z.uuid().parse(environment.ownerSubject));
    await environment.linkMicrosoftUser(outsider.id, crypto.randomUUID());
    adminHeaders = new Headers((await environment.users.login({ userId: admin.id })).headers);
    outsiderHeaders = new Headers((await environment.users.login({ userId: outsider.id })).headers);
    const response = await json("/agents", "POST", { name: "Local test agent" });
    expect(response.status).toBe(200);

    const created = z
      .object({ agent: contract.agent, token: z.string() })
      .parse(await response.json());

    agentId = created.agent.id;
    const [execution] = await environment.database.db.select().from(organizationRuntimes);

    if (!execution) throw new Error("Missing default execution");
    organizationId = execution.organizationId;
    agentHeaders = new Headers({ authorization: `Bearer ${created.token}` });
  });

  afterAll(async () => {
    if (s3) {
      const page = await s3.send(
        new ListObjectsV2Command({ Bucket: environment.configuration.S3_BUCKET }),
      );

      const objects = (page.Contents ?? []).flatMap((entry) =>
        entry.Key ? [{ Key: entry.Key }] : [],
      );

      if (objects.length)
        await s3.send(
          new DeleteObjectsCommand({
            Bucket: environment.configuration.S3_BUCKET,
            Delete: { Objects: objects },
          }),
        );
      await s3.send(new DeleteBucketCommand({ Bucket: environment.configuration.S3_BUCKET }));
      s3.destroy();
    }

    await environment?.close();
  });

  const json = <T>(
    path: string,
    method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH",
    body?: T,
    credentials = adminHeaders,
    key?: string,
  ) => {
    const headers = new Headers(credentials);
    headers.set("origin", environment.configuration.PLATFORM_URL);
    headers.set("content-type", "application/json");

    if (key) headers.set("idempotency-key", key);

    const options: RequestInit = { method, headers };

    if (body !== undefined) {
      if (method === "GET") throw new Error("GET requests cannot have a body");
      options.body = JSON.stringify(body);
    }

    return api(new Request(`${environment.configuration.PLATFORM_URL}/api/v1${path}`, options));
  };

  const createApp = async (slug: string) => {
    const response = await json("/apps", "POST", {
      slug,
      displayName: slug,
      parentId: null,
    });

    expect(response.status).toBe(200);

    return contract.app.parse(await response.json());
  };

  it("authorizes reporting settings and rejects arbitrary diagnostic fields", async () => {
    expect((await json("/reporting", "GET", undefined, outsiderHeaders)).status).toBe(403);
    expect(
      (await json("/reporting", "PUT", { usage: false, crashes: false }, outsiderHeaders)).status,
    ).toBe(403);
    const status = contract.reportingStatus.parse(await (await json("/reporting", "GET")).json());
    expect(status.effective).toEqual({ usage: false, crashes: false });
    expect(
      (
        await json("/reporting/errors", "POST", {
          version: "0.2.0",
          error: { type: "Error", frames: [], message: "secret" },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await json("/reporting/errors", "POST", {
          version: "0.2.0",
          error: { type: "Error", frames: [] },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await json(
          "/agent/reporting",
          "POST",
          { version: "0.2.0", os: "linux", arch: "x86_64" },
          agentHeaders,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await json(
          "/agent/reporting",
          "POST",
          { version: "customer-name", os: "linux", arch: "x86_64" },
          agentHeaders,
        )
      ).status,
    ).toBe(400);
  });

  it("reports the running image and rejects self-hosted loader changes without queueing work", async () => {
    const release = contract.runtimeRelease.parse(
      JSON.parse(
        await readFile(new URL(import.meta.resolve("@platform/app-runtime/release")), "utf8"),
      ),
    );

    expect(await (await json("/runtime", "GET")).json()).toMatchObject({
      activeVersion: "0.8.0",
      desiredVersion: null,
      versions: ["0.8.0"],
    });
    expect((await json("/runtime", "PUT", release, outsiderHeaders)).status).toBe(403);
    expect((await json("/runtime", "GET", undefined, outsiderHeaders)).status).toBe(403);
    expect((await json("/runtime", "PUT", release)).status).toBe(409);
    expect((await json("/runtime/rollback", "POST", { version: release.version })).status).toBe(
      409,
    );
    expect(await environment.database.db.select().from(runtimeReleases)).toHaveLength(0);
    expect(
      await environment.database.db.select().from(jobs).where(eq(jobs.kind, "runtime")),
    ).toHaveLength(0);
  });

  it("authenticates group search and validates query parameters through the API", async () => {
    const path = "/groups?query=Einkauf%20International&limit=2";
    expect((await json(path, "GET", undefined, new Headers())).status).toBe(401);
    expect(directoryRequests).toHaveLength(0);

    const response = await json(path, "GET", undefined, outsiderHeaders);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      groups: [
        {
          id: "00000000-0000-4000-8000-000000000011",
          name: "Einkauf International",
          description: "Procurement",
          source: "Microsoft",
        },
      ],
      cursor: null,
    });
    expect(directoryRequests).toHaveLength(1);
    expect(directoryRequests[0]?.searchParams.get("$search")).toBe(
      '"displayName:Einkauf International"',
    );
    expect(directoryRequests[0]?.searchParams.get("$top")).toBe("2");
    expect((await json("/groups?query=Einkauf&limit=0", "GET")).status).toBe(400);
    expect(directoryRequests).toHaveLength(1);
  });

  it("answers published apps' people requests from Entra for the app's verified organization", async () => {
    const people = (
      path: "" | "/lookup",
      body: z.input<typeof contract.peopleSearch> | z.input<typeof contract.peopleLookup>,
      statement?: string,
    ) => {
      const headers = new Headers({ "content-type": "application/json" });

      if (statement) headers.set("authorization", `Bearer ${statement}`);

      return api(
        new Request(`${environment.configuration.PLATFORM_URL}/api/v1/directory/people${path}`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        }),
      );
    };

    const statement = await signAppDirectory(directoryKey, {
      organizationId,
      appId: crypto.randomUUID(),
    });

    const forged = await signAppDirectory("another-local-key-that-is-long-enough", {
      organizationId,
      appId: crypto.randomUUID(),
    });

    const before = directoryRequests.length;
    expect((await people("", {})).status).toBe(401);
    expect((await people("", {}, forged)).status).toBe(401);
    expect(directoryRequests).toHaveLength(before);

    const alice = {
      id: "00000000-0000-4000-8000-000000000021",
      name: "Alice Einkauf",
      email: "alice@example.test",
      jobTitle: "Buyer",
      department: null,
      picture: "/oauth2/pictures/00000000-0000-4000-8000-000000000021",
      fields: { personnelNumber: "4711", costCenter: "CC-9" },
    };

    const first = await people("", { query: 'Alice "x"', limit: 1 }, statement);
    expect(first.status).toBe(400);

    const page = await people("", { query: "Alice", limit: 1 }, statement);
    expect(page.status, await page.clone().text()).toBe(200);
    const result = contract.peopleSearchResult.parse(await page.json());
    expect(result.people).toEqual([alice]);
    expect(result.cursor).not.toBeNull();

    const searched = directoryRequests.at(-1);
    expect(searched?.searchParams.get("$search")).toBe('"displayName:Alice" OR "mail:Alice"');
    expect(searched?.searchParams.get("$filter")).toBe("accountEnabled eq true");
    expect(searched?.searchParams.get("$top")).toBe("1");
    expect(searched?.searchParams.get("$select")).toBe(
      "id,displayName,mail,jobTitle,department,employeeId,employeeOrgData",
    );

    const next = await people(
      "",
      { query: "Alice", limit: 1, cursor: result.cursor ?? "" },
      statement,
    );

    expect(await next.json()).toEqual({ people: [alice], cursor: null });
    expect(directoryRequests.at(-1)?.searchParams.get("$skiptoken")).toBe("next-page");

    // A cursor never sends the directory's token anywhere but Graph's user list.
    for (const elsewhere of [
      "https://attacker.example.test/v1.0/users",
      "https://graph.microsoft.com/v1.0/groups",
      "not a url",
    ]) {
      const response = await people(
        "",
        {
          query: "Alice",
          cursor: Buffer.from(
            JSON.stringify({ list: "people", query: "Alice", next: elsewhere }),
          ).toString("base64url"),
        },
        statement,
      );

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        message: "The cursor is not valid for this search; search again.",
      });
    }

    // A cursor continues only the search it came from.
    const switched = await people("", { query: "Bob", cursor: result.cursor ?? "" }, statement);
    expect(switched.status).toBe(503);

    const lookup = await people(
      "/lookup",
      { ids: [alice.id, "not-an-object-id", "00000000-0000-4000-8000-000000000099"] },
      statement,
    );

    expect(await lookup.json()).toEqual({ people: [alice] });
    expect(directoryRequests.at(-1)?.searchParams.get("$filter")).toBe(
      `id in ('${alice.id}','00000000-0000-4000-8000-000000000099')`,
    );
  });

  it("gives agents the people and groups apps receive, through the same directory", async () => {
    const alice = "00000000-0000-4000-8000-000000000021";
    expect((await json("/people", "GET", undefined, new Headers())).status).toBe(401);

    const search = await json("/people?query=Alice&limit=1", "GET", undefined, outsiderHeaders);
    expect(search.status, await search.clone().text()).toBe(200);
    expect(contract.peopleSearchResult.parse(await search.json()).people).toMatchObject([
      { id: alice, name: "Alice Einkauf", picture: `/oauth2/pictures/${alice}` },
    ]);
    expect(directoryRequests.at(-1)?.pathname).toBe("/v1.0/users");

    const lookup = await json("/people/lookup", "POST", { ids: [alice] }, outsiderHeaders);
    expect(lookup.status, await lookup.clone().text()).toBe(200);
    expect(contract.peopleLookupResult.parse(await lookup.json()).people).toMatchObject([
      { id: alice },
    ]);

    // A group's people come from its members, nested groups included.
    const members = await json(
      "/groups/members",
      "POST",
      { id: "00000000-0000-4000-8000-000000000011" },
      outsiderHeaders,
    );

    expect(members.status, await members.clone().text()).toBe(200);
    expect(contract.peopleSearchResult.parse(await members.json()).people).toMatchObject([
      { id: alice },
    ]);
    expect(directoryRequests.at(-1)?.pathname).toBe(
      "/v1.0/groups/00000000-0000-4000-8000-000000000011/transitiveMembers/microsoft.graph.user",
    );

    // Groups answer the same way, by the IDs apps receive in a person's groups.
    const group = "00000000-0000-4000-8000-000000000011";
    const groups = await json("/groups/lookup", "POST", { ids: [group] }, outsiderHeaders);
    expect(groups.status, await groups.clone().text()).toBe(200);
    expect(contract.groupLookupResult.parse(await groups.json()).groups).toMatchObject([
      { id: group, name: "Einkauf International" },
    ]);
  });

  it("answers published apps' group requests from Entra for the app's verified organization", async () => {
    const groups = (
      path: "" | "/lookup",
      body: z.input<typeof contract.groupSearch> | z.input<typeof contract.groupLookup>,
      statement?: string,
    ) => {
      const headers = new Headers({ "content-type": "application/json" });

      if (statement) headers.set("authorization", `Bearer ${statement}`);

      return api(
        new Request(`${environment.configuration.PLATFORM_URL}/api/v1/directory/groups${path}`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        }),
      );
    };

    const statement = await signAppDirectory(directoryKey, {
      organizationId,
      appId: crypto.randomUUID(),
    });

    const before = directoryRequests.length;
    expect((await groups("", {})).status).toBe(401);
    expect(directoryRequests).toHaveLength(before);

    const purchasing = {
      id: "00000000-0000-4000-8000-000000000011",
      name: "Einkauf International",
      description: "Procurement",
      source: "Microsoft",
    };

    const search = await groups("", { query: "Einkauf" }, statement);
    expect(search.status, await search.clone().text()).toBe(200);
    expect(await search.json()).toEqual({ groups: [purchasing], cursor: null });
    expect(directoryRequests.at(-1)?.pathname).toBe("/v1.0/groups");
    expect(directoryRequests.at(-1)?.searchParams.get("$search")).toBe('"displayName:Einkauf"');

    const unknown = "00000000-0000-4000-8000-000000000099";

    const lookup = await groups(
      "/lookup",
      { ids: [purchasing.id, "group@example.test", unknown] },
      statement,
    );

    expect(await lookup.json()).toEqual({ groups: [purchasing] });
    expect(directoryRequests.at(-1)?.searchParams.get("$filter")).toBe(
      `id in ('${purchasing.id}','${unknown}')`,
    );
  });

  it("shows agents the person fields apps receive", async () => {
    const response = await json("/people?query=Alice", "GET", undefined, outsiderHeaders);

    expect(response.status, await response.clone().text()).toBe(200);
    expect(contract.peopleSearchResult.parse(await response.json()).people).toMatchObject([
      { fields: { personnelNumber: "4711", costCenter: "CC-9" } },
    ]);
  });

  it("maps unavailable directory access to HTTP 503 without exposing upstream errors", async () => {
    directoryStatus = 403;

    try {
      const response = await json("/groups?query=Einkauf", "GET", undefined, outsiderHeaders);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        code: "SERVICE_UNAVAILABLE",
        message:
          "Directory access has not been granted. Ask an administrator to approve the GroupMember.Read.All application permission.",
      });
    } finally {
      directoryStatus = 200;
    }
  });

  it("explains disabled runtime logging after checking app access", async () => {
    const app = await createApp("logging-disabled");
    const path = `/apps/${app.id}/logs`;
    const reporting = vi.spyOn(environment.reporting, "exception");

    try {
      expect((await json(path, "GET", undefined, new Headers())).status).toBe(401);
      expect((await json(path, "GET", undefined, outsiderHeaders)).status).toBe(404);
      expect((await json(`/apps/${crypto.randomUUID()}/logs`, "GET")).status).toBe(404);
      expect((await json(`${path}?since=0s`, "GET")).status).toBe(400);

      const response = await json(path, "GET");
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        code: "TELEMETRY_NOT_CONFIGURED",
        message:
          "Runtime logging is not enabled for this installation. An administrator must enable telemetry.",
      });
      expect(reporting).not.toHaveBeenCalled();
    } finally {
      reporting.mockRestore();
    }
  });

  it.each([403, 500, 200])(
    "returns a safe telemetry failure when the logging backend replies with HTTP %s and invalid data",
    async (status) => {
      const app = await createApp(`logging-unavailable-${status}`);

      const upstream = createServer((request, response) => {
        request.resume();
        response.writeHead(status).end("private upstream query and credential details");
      });

      upstream.listen(0, "127.0.0.1");
      await once(upstream, "listening");

      const address = z.object({ port: z.number() }).parse(upstream.address());
      const previousUrl = environment.configuration.CLICKHOUSE_URL;
      const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
      environment.configuration.CLICKHOUSE_URL = `http://127.0.0.1:${address.port}`;

      try {
        const response = await json(`/apps/${app.id}/logs`, "GET");
        const body = await response.text();
        expect(response.status).toBe(503);
        expect(JSON.parse(body)).toMatchObject({
          code: "TELEMETRY_UNAVAILABLE",
          message: "Runtime logs are temporarily unavailable. Please try again later.",
        });
        expect(body).not.toContain("private upstream");
        expect(body).not.toContain("127.0.0.1");
        expect(body).not.toContain("stack");
        expect(diagnostics).toHaveBeenCalledWith("API operation failed", expect.any(Error));
        expect(diagnostics.mock.calls[0]?.[1]).toHaveProperty("cause", expect.any(Error));
      } finally {
        environment.configuration.CLICKHOUSE_URL = previousUrl;
        diagnostics.mockRestore();
        upstream.closeAllConnections();
        await new Promise<void>((resolve, reject) => {
          upstream.close((cause) => (cause ? reject(cause) : resolve()));
        });
      }
    },
  );

  it.each([443, 25453])(
    "returns the app URL with HTTPS port %s across app endpoints",
    async (port) => {
      const previousPort = environment.configuration.APP_HTTPS_PORT;
      environment.configuration.APP_HTTPS_PORT = port;

      try {
        const app = await createApp(`url-${port}`);
        const expected = `https://${app.hostname}${port === 443 ? "" : `:${port}`}/`;
        expect(app.url).toBe(expected);
        expect((await start(app.id)).url).toBe(expected);
        expect(contract.app.parse(await (await json(`/apps/${app.id}`, "GET")).json()).url).toBe(
          expected,
        );
        expect(
          contract.app.parse(await (await json(`/apps/by-name/${app.slug}`, "PUT", {})).json()).url,
        ).toBe(expected);
        expect(
          z
            .array(contract.appListEntry)
            .parse(await (await json("/apps", "GET")).json())
            .find((item) => item.id === app.id)?.url,
        ).toBe(expected);
      } finally {
        environment.configuration.APP_HTTPS_PORT = previousPort;
      }
    },
  );

  it("keeps app identity independent of agent registration and replacement", async () => {
    const app = await createApp("stable-execution");
    expect(app.organizationId).toBe(organizationId);
    expect(app.organizationId).not.toBe(agentId);

    const registration = z
      .object({ agent: contract.agent, token: z.string() })
      .parse(await (await json("/agents", "POST", { name: "Replacement executor" })).json());

    expect((await createApp("same-execution")).organizationId).toBe(organizationId);
    await json(`/agents/${registration.agent.id}`, "DELETE");
    expect(contract.app.parse(await (await json(`/apps/${app.id}`, "GET")).json())).toEqual({
      ...app,
      source: { supported: false, branch: "main", deployed: null },
    });
  });

  it("allows members to create apps while no executor is connected", async () => {
    expect(
      (
        await json(
          "/apps",
          "POST",
          { slug: "member-app", displayName: "Member App" },
          outsiderHeaders,
        )
      ).status,
    ).toBe(200);
    await environment.database.db
      .update(agents)
      .set({ enabled: false })
      .where(eq(agents.id, agentId));

    try {
      const response = await json("/apps", "POST", { slug: "no-host", displayName: "No host" });
      expect(response.status).toBe(200);
      expect((await json("/agent/jobs/claim", "POST", {}, agentHeaders)).status).toBe(403);
    } finally {
      await environment.database.db
        .update(agents)
        .set({ enabled: true })
        .where(eq(agents.id, agentId));
    }
  });

  it("resolves a configured name atomically and enforces app-specific permissions", async () => {
    const responses = await Promise.all([
      json("/apps/by-name/named-app", "PUT", {}),
      json("/apps/by-name/named-app", "PUT", {}),
    ]);

    const resolved = await Promise.all(
      responses.map(async (response) => {
        expect(response.status).toBe(200);

        return contract.app.parse(await response.json());
      }),
    );

    const app = contract.app.parse(resolved[0]);
    expect(resolved[1]?.id).toBe(app.id);
    expect(app.organizationId).toBe(organizationId);
    expect((await json("/apps/by-name/named-app", "PUT", {}, outsiderHeaders)).status).toBe(404);
    expect((await json("/apps/by-name/member-named-app", "PUT", {}, outsiderHeaders)).status).toBe(
      200,
    );
    expect((await json(`/apps/${app.id}/creators/${outsiderId}`, "PUT", {})).status).toBe(200);
    const permitted = await json("/apps/by-name/named-app", "PUT", {}, outsiderHeaders);
    expect(permitted.status).toBe(200);
    expect(contract.app.parse(await permitted.json()).id).toBe(app.id);
    expect((await json(`/apps/${app.id}/creators/${outsiderId}`, "DELETE", {})).status).toBe(200);
    const second = await json("/apps/by-name/another-name", "PUT", {});
    expect(second.status).toBe(200);
    expect(contract.app.parse(await second.json()).id).not.toBe(app.id);
    expect((await json("/apps/by-name/auth", "PUT", {})).status).toBe(400);
    await environment.database.db
      .update(apps)
      .set({ state: "deleting" })
      .where(eq(apps.id, app.id));
    expect((await json("/apps/by-name/named-app", "PUT", {})).status).toBe(409);
  });

  const start = async (appId: string, manifest: z.infer<typeof contract.assetManifest> = {}) => {
    const response = await json(`/apps/${appId}/assets-upload-session`, "POST", { manifest });
    expect(response.status).toBe(200);

    return contract.uploadSession.parse(await response.json());
  };

  const publish = (
    appId: string,
    sessionId: string,
    requestId = crypto.randomUUID(),
    code = "export default { fetch() { return new Response('ok'); } }",
    credentials = adminHeaders,
    bindings: z.infer<typeof contract.workerMetadata>["bindings"] = [],
    documentation: z.input<typeof contract.serviceDocumentation> = {
      format: 3,
      entrypoints: [],
      types: [],
    },
  ) => {
    const form = new FormData();
    form.set(
      "metadata",
      JSON.stringify({
        main_module: "worker.js",
        compatibility_date: "2026-10-01",
        assets: { upload_session: sessionId },
        bindings,
      }),
    );
    form.set(
      contract.serviceDocumentationPart,
      new Blob([JSON.stringify(documentation)], { type: "application/json" }),
      "documentation.json",
    );
    form.set("worker.js", new Blob([code], { type: "application/javascript+module" }), "worker.js");
    const headers = new Headers(credentials);
    headers.set("origin", environment.configuration.PLATFORM_URL);
    headers.set("idempotency-key", requestId);

    return api(
      new Request(`${environment.configuration.PLATFORM_URL}/api/v1/apps/${appId}/worker`, {
        method: "PUT",
        headers,
        body: form,
      }),
    );
  };

  it("enforces app visibility, creator rights and unique names under concurrent requests", async () => {
    const responses = await Promise.all([
      json("/apps", "POST", { slug: "permissions", displayName: "Permissions" }),
      json("/apps", "POST", { slug: "permissions", displayName: "Permissions" }),
    ]);

    expect(
      responses.map((response) => response.status).sort((left, right) => left - right),
    ).toEqual([200, 409]);
    const listed = await json("/apps", "GET");
    const records = z.array(contract.appListEntry).parse(await listed.json());
    const app = records.find((record) => record.slug === "permissions");
    expect(app).toBeDefined();

    if (!app) throw new Error("App was not created");
    expect((await json(`/apps/${app.id}`, "GET", undefined, outsiderHeaders)).status).toBe(404);

    const memberApps = z
      .array(contract.appListEntry)
      .parse(await (await json("/apps", "GET", undefined, outsiderHeaders)).json());

    expect(memberApps.map((record) => record.slug).sort()).toEqual([
      "member-app",
      "member-named-app",
    ]);
    expect(
      (
        await json(
          "/apps",
          "POST",
          { slug: "member-owned", displayName: "Member Owned" },
          outsiderHeaders,
        )
      ).status,
    ).toBe(200);
  });

  it("validates and deduplicates assets, then publishes an immutable multipart worker idempotently", async () => {
    const app = await createApp("upload");
    const bytes = new TextEncoder().encode("hello");
    const hash = hashAsset("/index.html", bytes);
    const manifest = { "/index.html": { hash, size: bytes.byteLength } };
    const session = await start(app.id, manifest);
    expect(session.missing).toEqual([hash]);
    expect((await publish(app.id, session.id)).status).toBe(409);

    const put = (content: Uint8Array, credentials = adminHeaders) => {
      const headers = new Headers(credentials);
      headers.set("origin", environment.configuration.PLATFORM_URL);
      headers.set("content-type", "application/octet-stream");

      return api(
        new Request(
          `${environment.configuration.PLATFORM_URL}/api/v1/apps/${app.id}/assets/${session.id}/${hash}`,
          { method: "PUT", headers, body: Buffer.from(content) },
        ),
      );
    };

    expect((await put(new TextEncoder().encode("wrong"))).status).toBe(400);
    expect((await put(bytes, outsiderHeaders)).status).toBe(404);
    expect((await put(bytes)).status).toBe(200);
    expect((await put(bytes)).status).toBe(200);
    expect((await start(app.id, manifest)).missing).toEqual([]);
    const requestId = crypto.randomUUID();

    // Documentation may only describe entrypoints the worker publishes.
    expect(
      (
        await publish(app.id, session.id, crypto.randomUUID(), undefined, undefined, undefined, {
          format: 3,
          entrypoints: [
            { name: "Other", summary: "", remarks: "", examples: [], http: false, methods: [] },
          ],
          types: [],
        })
      ).status,
    ).toBe(400);
    const first = await publish(app.id, session.id, requestId);
    expect(first.status).toBe(200);
    const deployment = contract.deployment.parse(await first.json());
    const retry = await publish(app.id, session.id, requestId);
    expect(retry.status).toBe(200);
    expect(contract.deployment.parse(await retry.json()).id).toBe(deployment.id);
    expect((await publish(app.id, session.id, requestId, "export default {};")).status).toBe(409);

    const history = z
      .array(contract.deployment)
      .parse(await (await json(`/apps/${app.id}/deployments`, "GET")).json());

    expect(history).toHaveLength(1);
  });

  it("serializes conflicting concurrent publishes for the same build identity", async () => {
    const app = await createApp("concurrent-build");
    const sessions = await Promise.all([start(app.id), start(app.id)]);

    const responses = await Promise.all(
      sessions.map((session, index) => {
        const form = new FormData();
        form.set(
          "metadata",
          JSON.stringify({
            main_module: "worker.js",
            compatibility_date: "2026-10-01",
            assets: { upload_session: session.id },
            debug: {
              build_id: "concurrent-version",
              source_maps: { "worker.js": "worker.js.map" },
            },
          }),
        );
        form.set(
          "worker.js",
          new Blob([`export default { version: ${index} };`], {
            type: "application/javascript+module",
          }),
          "worker.js",
        );
        form.set(
          "worker.js.map",
          new Blob(
            [
              JSON.stringify({
                version: 3,
                sources: [`source-${index}.js`],
                names: [],
                mappings: "AAAA",
              }),
            ],
            { type: "application/source-map+json" },
          ),
          "worker.js.map",
        );
        const headers = new Headers(adminHeaders);
        headers.set("origin", environment.configuration.PLATFORM_URL);
        headers.set("idempotency-key", crypto.randomUUID());

        return api(
          new Request(`${environment.configuration.PLATFORM_URL}/api/v1/apps/${app.id}/worker`, {
            method: "PUT",
            headers,
            body: form,
          }),
        );
      }),
    );

    expect(
      responses.map((response) => response.status).sort((left, right) => left - right),
    ).toEqual([200, 409]);

    const stored = await environment.database.db
      .select()
      .from(artifacts)
      .where(eq(artifacts.appId, app.id));

    expect(stored).toHaveLength(1);
    expect(stored[0]?.metadata).toHaveProperty("debug.build_id", "concurrent-version");
  });

  it("stores source maps privately and rejects mismatched or changed debug artifacts", async () => {
    const app = await createApp("source-maps");
    const session = await start(app.id);
    const requestId = crypto.randomUUID();

    const sourceMap = JSON.stringify({
      version: 3,
      sources: ["src/routes/+page.server.ts"],
      names: [],
      mappings: "AAAA",
      sourcesContent: ["throw new Error('private fixture');"],
    });

    const upload = (
      map = sourceMap,
      mapName = "worker.js.map",
      credentials = adminHeaders,
      generated = "worker.js",
    ) => {
      const form = new FormData();
      form.set(
        "metadata",
        JSON.stringify({
          main_module: "worker.js",
          compatibility_date: "2026-10-01",
          assets: { upload_session: session.id },
          debug: { build_id: "fixture-version", source_maps: { [generated]: "worker.js.map" } },
        }),
      );
      form.set(
        "worker.js",
        new Blob(["export default {};"], { type: "application/javascript+module" }),
        "worker.js",
      );
      form.set(mapName, new Blob([map], { type: "application/source-map+json" }), mapName);
      const headers = new Headers(credentials);
      headers.set("origin", environment.configuration.PLATFORM_URL);
      headers.set("idempotency-key", requestId);

      return api(
        new Request(`${environment.configuration.PLATFORM_URL}/api/v1/apps/${app.id}/worker`, {
          method: "PUT",
          headers,
          body: form,
        }),
      );
    };

    expect((await upload(sourceMap, "worker.js.map", outsiderHeaders)).status).toBe(404);
    expect((await upload("not JSON")).status).toBe(400);
    expect((await upload(sourceMap, "unreferenced.map")).status).toBe(400);
    const response = await upload();
    expect(response.status).toBe(200);
    const deployment = contract.deployment.parse(await response.json());
    expect(contract.deployment.parse(await (await upload()).json()).id).toBe(deployment.id);
    expect((await upload(sourceMap, "worker.js.map", adminHeaders, "different.js")).status).toBe(
      409,
    );
    expect((await upload(sourceMap.replace("private fixture", "changed fixture"))).status).toBe(
      409,
    );

    const [stored] = await environment.database.db
      .select()
      .from(artifacts)
      .where(eq(artifacts.id, deployment.artifactId));

    expect(stored?.manifest).toEqual({});
    expect(stored?.metadata).toHaveProperty("debug.build_id", "fixture-version");
    expect(stored?.modules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "worker.js.map", type: "sourcemap" }),
      ]),
    );

    const inventory = await s3.send(
      new ListObjectsV2Command({
        Bucket: environment.configuration.S3_BUCKET,
        Prefix: `apps/${app.id}/assets/`,
      }),
    );

    expect(inventory.Contents ?? []).toHaveLength(0);
  });

  it("grants app-specific access and revokes it without renewing the user's session", async () => {
    const app = await createApp("shared");
    const permissionPath = `/apps/${app.id}/creators/${outsiderId}`;
    expect((await json(`/apps/${app.id}/creators/missing-user`, "PUT", {})).status).toBe(404);
    expect((await json(permissionPath, "PUT", {})).status).toBe(200);
    expect((await json(`/apps/${app.id}`, "GET", undefined, outsiderHeaders)).status).toBe(200);
    expect(
      (
        await json(
          `/apps/${app.id}/assets-upload-session`,
          "POST",
          { manifest: {} },
          outsiderHeaders,
        )
      ).status,
    ).toBe(200);
    expect((await json(permissionPath, "DELETE", undefined, outsiderHeaders)).status).toBe(403);
    expect((await json(permissionPath, "DELETE")).status).toBe(200);
    expect((await json(`/apps/${app.id}`, "GET", undefined, outsiderHeaders)).status).toBe(404);
    expect(
      (
        await json(
          `/apps/${app.id}/assets-upload-session`,
          "POST",
          { manifest: {} },
          outsiderHeaders,
        )
      ).status,
    ).toBe(404);
  });

  it("serializes jobs per execution, fences expired leases, and preserves retry acknowledgments after hard deletion", async () => {
    // Drain the earlier upload test's independent app before checking this app's queue.
    let pending = contract.job
      .nullable()
      .parse(await (await json("/agent/jobs/claim", "POST", {}, agentHeaders)).json());

    while (pending) {
      expect(
        (
          await json(
            `/agent/jobs/${pending.id}/complete`,
            "POST",
            { leaseToken: pending.leaseToken, outcome: "failed", message: "Fixture cleanup" },
            agentHeaders,
          )
        ).status,
      ).toBe(200);
      pending = contract.job
        .nullable()
        .parse(await (await json("/agent/jobs/claim", "POST", {}, agentHeaders)).json());
    }

    const app = await createApp("jobs");
    const firstSession = await start(app.id);

    // Extracted names carry module paths; the stored document names types without them.
    const extracted: z.input<typeof contract.serviceDocumentation> = {
      format: 3,
      entrypoints: [],
      types: [
        {
          name: 'import("./src/model").Item',
          kind: "type",
          definition: '{ next?: import("./src/model").Item; page: import("./src/model").Page }',
          summary: "",
          remarks: "",
          examples: [],
          uses: ['import("./src/model").Page'],
        },
        {
          name: 'import("./src/model").Page',
          kind: "type",
          definition: "{ size: number }",
          summary: "",
          remarks: "",
          examples: [],
          uses: [],
        },
      ],
    } as const;

    const stored = {
      ...extracted,
      types: [
        {
          ...extracted.types[0],
          name: "Item",
          definition: "{ next?: Item; page: Page }",
          uses: ["Page"],
        },
        { ...extracted.types[1], name: "Page" },
      ],
    };

    const first = contract.deployment.parse(
      await (
        await publish(
          app.id,
          firstSession.id,
          undefined,
          undefined,
          undefined,
          undefined,
          extracted,
        )
      ).json(),
    );

    const secondSession = await start(app.id);

    const second = contract.deployment.parse(
      await (await publish(app.id, secondSession.id)).json(),
    );

    const claimed = await Promise.all([
      json("/agent/jobs/claim", "POST", {}, agentHeaders),
      json("/agent/jobs/claim", "POST", {}, agentHeaders),
    ]);

    const claims = await Promise.all(
      claimed.map(async (response) => contract.job.nullable().parse(await response.json())),
    );

    expect(claims.filter((entry) => entry !== null)).toHaveLength(1);
    const claim = claims.find((entry) => entry !== null);

    if (!claim) throw new Error("No job was claimed");
    expect(claim.deploymentId).toBe(first.id);
    await environment.database.db
      .update(jobs)
      .set({ leaseUntil: new Date(0) })
      .where(eq(jobs.id, claim.id));

    const retry = contract.job.parse(
      await (await json("/agent/jobs/claim", "POST", {}, agentHeaders)).json(),
    );

    expect(retry.id).toBe(claim.id);
    expect(retry.leaseToken).not.toBe(claim.leaseToken);
    expect(
      (
        await json(
          `/agent/jobs/${claim.id}/complete`,
          "POST",
          { leaseToken: claim.leaseToken, outcome: "succeeded", message: "Stale completion" },
          agentHeaders,
        )
      ).status,
    ).toBe(409);

    const artifact = await json(
      `/agent/jobs/${retry.id}/artifact?leaseToken=${retry.leaseToken}`,
      "GET",
      undefined,
      agentHeaders,
    );

    expect(artifact.status).toBe(200);
    const executionArtifact = contract.artifact.parse(await artifact.json());
    expect(executionArtifact.id).toBe(first.artifactId);
    expect(executionArtifact.metadata).not.toHaveProperty("service_documentation");

    const packages = contract.runtimePackages.parse(
      await (
        await json(
          `/agent/jobs/${retry.id}/packages?leaseToken=${retry.leaseToken}`,
          "GET",
          undefined,
          agentHeaders,
        )
      ).json(),
    );

    expect(packages).not.toHaveProperty("runtime");
    expect(packages.serviceDocumentation).toEqual({
      artifactId: first.artifactId,
      documentation: stored,
    });

    const [storedArtifact] = await environment.database.db
      .select()
      .from(artifacts)
      .where(eq(artifacts.id, first.artifactId));

    // The database keeps a summary; the document itself lives in artifact storage.
    expect(storedArtifact?.metadata).not.toHaveProperty("service_documentation");
    expect(storedArtifact?.documentation).toMatchObject({ entrypoints: [] });
    expect(
      JSON.parse(
        new TextDecoder().decode(
          (
            await storage.get(
              `apps/${storedArtifact?.appId}/service-documentation/${first.artifactId}.json`,
            )
          ).unwrap(),
        ),
      ),
    ).toEqual(stored);
    expect(
      (
        await json(
          `/agent/jobs/${retry.id}/complete`,
          "POST",
          { leaseToken: retry.leaseToken, outcome: "succeeded", message: "Activated" },
          agentHeaders,
        )
      ).status,
    ).toBe(200);

    const next = contract.job.parse(
      await (await json("/agent/jobs/claim", "POST", {}, agentHeaders)).json(),
    );

    expect(next.deploymentId).toBe(second.id);
    const previews = [];

    for (const previewName of [undefined, "review"]) {
      const preview = contract.app.parse(
        await (
          await json("/apps", "POST", {
            slug: previewName ? "jobs-named-preview" : "jobs-flat-preview",
            displayName: "Deletion Preview",
            parentId: app.id,
            previewName,
          })
        ).json(),
      );

      const bytes = new TextEncoder().encode("preview asset");
      const hash = hashAsset("/index.html", bytes);

      const session = await start(preview.id, {
        "/index.html": { hash, size: bytes.byteLength },
      });

      const headers = new Headers(adminHeaders);
      headers.set("origin", environment.configuration.PLATFORM_URL);
      headers.set("content-type", "application/octet-stream");

      const upload = await api(
        new Request(
          `${environment.configuration.PLATFORM_URL}/api/v1/apps/${preview.id}/assets/${session.id}/${hash}`,
          { method: "PUT", headers, body: bytes },
        ),
      );

      expect(upload.status).toBe(200);

      const stored = await s3.send(
        new ListObjectsV2Command({
          Bucket: environment.configuration.S3_BUCKET,
          Prefix: `apps/${preview.id}/`,
        }),
      );

      expect(stored.Contents).toHaveLength(1);
      previews.push(preview);
    }

    // Older servers allowed nested previews; newer creation rejects them.
    const nested = await createApp("jobs-nested-preview");
    const legacyParent = previews[0]?.id;

    if (!legacyParent) throw new Error("Missing preview fixture");
    await environment.database.db
      .update(apps)
      .set({ parentId: legacyParent })
      .where(eq(apps.id, nested.id));
    previews.push({ ...nested, parentId: legacyParent });

    expect((await json(`/apps/${app.id}`, "DELETE")).status).toBe(200);
    expect((await json(`/apps/${app.id}`, "DELETE")).status).toBe(200);

    for (const preview of previews) {
      expect(
        contract.app.parse(await (await json(`/apps/${preview.id}`, "GET")).json()),
      ).toMatchObject({ state: "deleting", parentId: preview.parentId });
      expect(
        (await json(`/apps/${preview.id}/assets-upload-session`, "POST", { manifest: {} })).status,
      ).toBe(409);
    }

    expect(
      (
        await json(
          `/agent/jobs/${next.id}/complete`,
          "POST",
          { leaseToken: next.leaseToken, outcome: "succeeded", message: "Activated" },
          agentHeaders,
        )
      ).status,
    ).toBe(200);
    expect(contract.app.parse(await (await json(`/apps/${app.id}`, "GET")).json()).state).toBe(
      "deleting",
    );
    expect(
      (await json(`/apps/${app.id}/assets-upload-session`, "POST", { manifest: {} })).status,
    ).toBe(409);

    const removalOrder = [nested.id, ...previews.slice(0, 2).map((preview) => preview.id)];
    const removed = [];

    for (let index = 0; index < previews.length + 1; index += 1) {
      let deletion = contract.job.parse(
        await (await json("/agent/jobs/claim", "POST", {}, agentHeaders)).json(),
      );

      expect(deletion.kind).toBe("delete");

      if (index === 0) {
        expect(deletion.appId).toBe(nested.id);
        expect(
          (
            await json(
              `/agent/jobs/${deletion.id}/complete`,
              "POST",
              {
                leaseToken: deletion.leaseToken,
                outcome: "failed",
                message: "Retry teardown",
              },
              agentHeaders,
            )
          ).status,
        ).toBe(200);

        const retryDeletion = contract.job.parse(
          await (await json("/agent/jobs/claim", "POST", {}, agentHeaders)).json(),
        );

        expect(retryDeletion.id).toBe(deletion.id);
        expect(retryDeletion.leaseToken).not.toBe(deletion.leaseToken);
        deletion = retryDeletion;
      }

      if (index === previews.length) expect(deletion.appId).toBe(app.id);
      else expect(removalOrder).toContain(deletion.appId);

      const body = { leaseToken: deletion.leaseToken, outcome: "succeeded", message: "Removed" };
      const reportsBeforeDeletion = reportedOperations.length;
      expect(
        (await json(`/agent/jobs/${deletion.id}/complete`, "POST", body, agentHeaders)).status,
      ).toBe(200);
      expect(
        (await json(`/agent/jobs/${deletion.id}/complete`, "POST", body, agentHeaders)).status,
      ).toBe(200);
      expect((await json(`/apps/${deletion.appId}`, "GET")).status).toBe(404);
      expect(reportedOperations).toHaveLength(reportsBeforeDeletion + 1);
      expect(reportedOperations.at(-1)).toMatchObject({
        operation: "delete",
        outcome: "succeeded",
      });

      if (!deletion.appId) throw new Error("Removal job has no app");
      expect(
        await environment.database.db.select().from(apps).where(eq(apps.id, deletion.appId)),
      ).toEqual([
        expect.objectContaining({
          id: deletion.appId,
          organizationId,
          activeDeploymentId: null,
        }),
      ]);
      expect(
        (await environment.database.db.select().from(apps).where(eq(apps.id, deletion.appId)))[0]
          ?.removedAt,
      ).toBeInstanceOf(Date);
      removed.push(deletion.appId);

      const remaining = await s3.send(
        new ListObjectsV2Command({
          Bucket: environment.configuration.S3_BUCKET,
          Prefix: `apps/${deletion.appId}/`,
        }),
      );

      expect(remaining.Contents ?? []).toHaveLength(0);
    }

    expect(new Set(removed)).toEqual(new Set([app.id, ...removalOrder]));
    expect(await (await json("/agent/jobs/claim", "POST", {}, agentHeaders)).json()).toBeNull();
  });

  it("cleans up previews when completing a deletion queued before cascade cleanup", async () => {
    const parent = await createApp("legacy-deletion");

    const preview = contract.app.parse(
      await (
        await json("/apps", "POST", {
          slug: "legacy-deletion-preview",
          displayName: "Legacy Preview",
          parentId: parent.id,
        })
      ).json(),
    );

    await environment.database.db
      .update(apps)
      .set({ state: "deleting" })
      .where(eq(apps.id, parent.id));
    await environment.database.db.insert(jobs).values({
      id: crypto.randomUUID(),
      appId: parent.id,
      organizationId: parent.organizationId,
      kind: "delete",
    });

    const deletion = contract.job.parse(
      await (await json("/agent/jobs/claim", "POST", {}, agentHeaders)).json(),
    );

    expect(deletion.appId).toBe(parent.id);
    expect(
      (
        await json(
          `/agent/jobs/${deletion.id}/complete`,
          "POST",
          {
            leaseToken: deletion.leaseToken,
            outcome: "succeeded",
            message: "Removed parent",
          },
          agentHeaders,
        )
      ).status,
    ).toBe(200);
    expect((await json(`/apps/${parent.id}`, "GET")).status).toBe(404);
    expect(
      contract.app.parse(await (await json(`/apps/${preview.id}`, "GET")).json()),
    ).toMatchObject({ state: "deleting", parentId: parent.id });

    const previewDeletion = contract.job.parse(
      await (await json("/agent/jobs/claim", "POST", {}, agentHeaders)).json(),
    );

    expect(previewDeletion.appId).toBe(preview.id);
    expect(previewDeletion.kind).toBe("delete");
    expect(
      (
        await json(
          `/agent/jobs/${previewDeletion.id}/complete`,
          "POST",
          {
            leaseToken: previewDeletion.leaseToken,
            outcome: "succeeded",
            message: "Removed preview",
          },
          agentHeaders,
        )
      ).status,
    ).toBe(200);
    expect((await json(`/apps/${preview.id}`, "GET")).status).toBe(404);
  });

  it("provides the deploy URL to write-only tokens while preserving read and app permissions", async () => {
    const app = await createApp("write-only");
    expect((await json(`/apps/${app.id}/creators/${outsiderId}`, "PUT", {})).status).toBe(200);
    const now = Math.floor(Date.now() / 1000);

    const { token } = await environment.auth.api.signJWT({
      body: {
        payload: {
          sub: outsiderId,
          reference_id: `user:${outsiderId}`,
          aud: apiResource(environment.configuration),
          iss: `${environment.configuration.PLATFORM_URL}/api/auth`,
          iat: now,
          exp: now + 300,
          scope: "platform:write",
        },
      },
    });

    const credentials = new Headers({ authorization: `Bearer ${token}` });
    expect((await json(`/apps/${app.id}`, "GET", undefined, credentials)).status).toBe(403);
    const target = await json("/apps/source-target", "POST", { appId: app.id }, credentials);
    expect(target.status).toBe(200);
    expect(await target.json()).toEqual({ supported: false, branch: "main", preview: false });
    const directoryCalls = directoryRequests.length;
    expect((await json("/groups?query=Einkauf", "GET", undefined, credentials)).status).toBe(403);
    expect(directoryRequests).toHaveLength(directoryCalls);

    const response = await json(
      `/apps/${app.id}/assets-upload-session`,
      "POST",
      { manifest: {} },
      credentials,
    );

    expect(response.status).toBe(200);
    const session = contract.uploadSession.parse(await response.json());
    expect(session.url).toBe(app.url);
    const deployed = await publish(app.id, session.id, crypto.randomUUID(), undefined, credentials);
    expect(deployed.status).toBe(200);
    expect(contract.deployment.parse(await deployed.json())).toMatchObject({
      appId: app.id,
      status: "queued",
    });

    const denied = await createApp("write-only-denied");
    expect(
      (await json("/apps/source-target", "POST", { appId: denied.id }, credentials)).status,
    ).toBe(404);
    expect(
      (
        await json(
          `/apps/${denied.id}/assets-upload-session`,
          "POST",
          { manifest: {} },
          credentials,
        )
      ).status,
    ).toBe(404);
  });

  it("publishes a generated OpenAPI contract for the authenticated management API", async () => {
    const response = await json("/openapi.json", "GET");
    expect(response.status).toBe(200);

    const spec = z
      .object({ paths: z.record(z.string(), z.unknown()) })
      .parse(await response.json());

    expect(spec.paths["/apps"]).toBeDefined();
    expect(spec.paths["/agent/jobs/{jobId}/complete"]).toBeDefined();
    expect(spec.paths["/apps/{appId}/worker"]).toBeDefined();

    expect(spec.paths["/connectors/{name}"]).toBeUndefined();
    expect(spec.paths["/connector-catalog"]).toBeUndefined();
    expect(spec.paths["/apps/{appId}/secrets"]).toBeDefined();
    expect(spec.paths["/app-services"]).toBeDefined();
    expect(spec.paths["/apps/{appId}/assets/{sessionId}/{hash}"]).toBeDefined();
    expect(spec.paths["/agent/jobs/{jobId}/migrations/{sha256}"]).toBeDefined();

    const logs = z
      .object({ get: z.object({ responses: z.record(z.string(), z.json()) }) })
      .parse(spec.paths["/apps/{appId}/logs"]);

    const unavailable = JSON.stringify(logs.get.responses["503"]);
    expect(unavailable).toContain("TELEMETRY_NOT_CONFIGURED");
    expect(unavailable).toContain("TELEMETRY_UNAVAILABLE");
  });

  it("rolls back database writes when an operation returns an expected error", async () => {
    const id = crypto.randomUUID();

    const result = await transact(environment.database.db, async (transaction) => {
      await transaction
        .insert(agents)
        .values({ id, organizationId, name: "Aborted agent", tokenHash: crypto.randomUUID() });

      return Result.err(new InvalidOperation({ code: "CONFLICT", message: "Abort after write" }));
    });

    expect(result.isErr()).toBe(true);
    expect(await environment.database.db.select().from(agents).where(eq(agents.id, id))).toEqual(
      [],
    );
  });
  it.each(["0008_app_network.sql", "0009_it_connectors.sql"])(
    "rejects an in-use foundation before %s",
    async (file) => {
      const migration = await readFile(new URL(`../migrations/${file}`, import.meta.url), "utf8");

      const guard = z.string().parse(migration.split("--> statement-breakpoint")[0]);
      const client = new pg.Client({ connectionString: environment.configuration.DATABASE_URL });
      await client.connect();

      try {
        await client.query("BEGIN");
        await client.query(
          "CREATE TEMP TABLE app (id integer); CREATE TEMP TABLE fleet (runtime jsonb); CREATE TEMP TABLE job (state text)",
        );
        await client.query(guard);

        for (const fixture of [
          "INSERT INTO app VALUES (1)",
          "INSERT INTO fleet VALUES ('{}')",
          "INSERT INTO job VALUES ('running')",
        ]) {
          await client.query("SAVEPOINT fixture");
          await client.query(fixture);
          await expect(client.query(guard)).rejects.toThrow("require a fresh shared fleet");
          await client.query("ROLLBACK TO SAVEPOINT fixture");
        }
      } finally {
        await client.query("ROLLBACK");
        await client.end();
      }
    },
  );

  it.each(["create", "restart"])("authorizes Workflow %s through agent jobs", async (action) => {
    const app = await createApp(`workflow-management-${action}`);
    const base = `/apps/${app.id}/workflows`;

    const input = {
      request:
        action === "create"
          ? { action, workflow: "example", id: "run-1", params: { value: 1 } }
          : {
              action,
              workflow: "example",
              id: "run-1",
              from: { name: "aggregate", count: 2, type: "do" },
            },
    };

    expect((await json(base, "POST", input, outsiderHeaders, crypto.randomUUID())).status).toBe(
      404,
    );
    expect((await json(base, "POST", input, adminHeaders, crypto.randomUUID())).status).toBe(409);
    const session = await start(app.id);

    const declaration = {
      type: "workflow",
      name: "WORKFLOW",
      workflow_name: "example",
      class_name: "Example",
    };

    const deployment = contract.deployment.parse(
      await (
        await publish(app.id, session.id, crypto.randomUUID(), undefined, adminHeaders, [
          contract.workerBinding.parse(declaration),
        ])
      ).json(),
    );

    await environment.database.db
      .update(jobs)
      .set({ state: "succeeded" })
      .where(eq(jobs.deploymentId, deployment.id));
    await environment.database.db
      .update(apps)
      .set({
        activeDeploymentId: deployment.id,
        state: "active",
        networkRevision: 3,
        appliedNetworkRevision: 2,
      })
      .where(eq(apps.id, app.id));
    expect(await (await json(base, "GET")).json()).toEqual([declaration]);
    expect(
      (await json(`${base}/query`, "POST", input, adminHeaders, crypto.randomUUID())).status,
    ).toBe(400);
    const requestId = crypto.randomUUID();
    const response = await json(base, "POST", input, adminHeaders, requestId);
    expect(response.status).toBe(200);
    const operation = contract.workflowOperation.parse(await response.json());
    expect(operation).toMatchObject({ id: requestId, state: "queued", result: null });
    expect(await (await json(base, "POST", input, adminHeaders, requestId)).json()).toEqual(
      operation,
    );
    expect(
      (
        await json(
          base,
          "POST",
          { request: { ...input.request, id: "other" } },
          adminHeaders,
          requestId,
        )
      ).status,
    ).toBe(409);
    expect(
      (await json(`${base}/operations/${requestId}`, "GET", undefined, outsiderHeaders)).status,
    ).toBe(404);
    const other = await createApp(`workflow-elsewhere-${action}`);
    expect((await json(`/apps/${other.id}/workflows/operations/${requestId}`, "GET")).status).toBe(
      404,
    );
    const [before] = await environment.database.db.select().from(apps).where(eq(apps.id, app.id));

    if (!before) throw new Error("Missing workflow fixture app");
    const now = Math.floor(Date.now() / 1000);

    const signed = await environment.auth.api.signJWT({
      body: {
        payload: {
          sub: before.ownerId,
          reference_id: `user:${before.ownerId}`,
          aud: apiResource(environment.configuration),
          iss: `${environment.configuration.PLATFORM_URL}/api/auth`,
          iat: now,
          exp: now + 300,
          scope: "platform:read",
        },
      },
    });

    const readHeaders = new Headers({ authorization: `Bearer ${signed.token}` });
    expect((await json(base, "POST", input, readHeaders, crypto.randomUUID())).status).toBe(403);
    expect(
      (
        await json(
          `${base}/query`,
          "POST",
          { request: { action: "status", workflow: "example", id: "run-1" } },
          readHeaders,
          crypto.randomUUID(),
        )
      ).status,
    ).toBe(200);
    expect(
      (await json(`${base}/operations/${requestId}`, "GET", undefined, readHeaders)).status,
    ).toBe(200);

    await environment.database.db
      .update(jobs)
      .set({ state: "succeeded" })
      .where(sql`${jobs.id} <> ${requestId} AND ${jobs.state} IN ('queued', 'running')`);

    const lease = contract.job.parse(
      await (await json("/agent/jobs/claim", "POST", undefined, agentHeaders)).json(),
    );

    expect(lease).toMatchObject({
      id: requestId,
      kind: "workflows",
      workflow: input.request,
      deploymentId: null,
    });
    expect(
      (
        await json(
          `/agent/jobs/${requestId}/complete`,
          "POST",
          {
            leaseToken: lease.leaseToken,
            outcome: "succeeded",
            message: "Created",
            workflow: { id: "run-1" },
          },
          agentHeaders,
        )
      ).status,
    ).toBe(200);
    expect(await (await json(`${base}/operations/${requestId}`, "GET")).json()).toMatchObject({
      state: "succeeded",
      result: { id: "run-1" },
    });
    const [after] = await environment.database.db.select().from(apps).where(eq(apps.id, app.id));
    expect(after).toEqual(before);
  });

  it("authorizes and records explicit migration jobs without activating code or permissions", async () => {
    const app = await createApp("migration-access");
    const path = `/apps/${app.id}/migrations`;

    const input = {
      action: "apply",
      database: "DB",
      databaseId: "fixture",
      table: "d1_migrations",
      files: [
        { name: "20261008120000_initial/migration.sql", sql: "CREATE TABLE example (id INTEGER);" },
      ],
    };

    expect((await json(path, "POST", input, outsiderHeaders, crypto.randomUUID())).status).toBe(
      404,
    );
    expect((await json(path, "POST", input, adminHeaders, crypto.randomUUID())).status).toBe(409);
    const session = await start(app.id);

    const deployment = contract.deployment.parse(
      await (
        await publish(app.id, session.id, crypto.randomUUID(), undefined, adminHeaders, [
          { type: "d1", name: "DB", database_name: "fixture" },
        ])
      ).json(),
    );

    await environment.database.db
      .update(jobs)
      .set({ state: "succeeded" })
      .where(eq(jobs.deploymentId, deployment.id));
    await environment.database.db
      .update(apps)
      .set({
        activeDeploymentId: deployment.id,
        state: "active",
        networkRevision: 2,
        appliedNetworkRevision: 1,
      })
      .where(eq(apps.id, app.id));

    expect(
      (
        await json(
          path,
          "POST",
          { ...input, databaseId: "another-app" },
          adminHeaders,
          crypto.randomUUID(),
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await json(
          path,
          "POST",
          { ...input, table: "table; DROP TABLE app" },
          adminHeaders,
          crypto.randomUUID(),
        )
      ).status,
    ).toBe(400);
    expect(
      (await json(path, "POST", { ...input, action: "list" }, adminHeaders, crypto.randomUUID()))
        .status,
    ).toBe(400);
    expect(
      (
        await json(
          path,
          "POST",
          { ...input, files: [input.files[0], input.files[0]] },
          adminHeaders,
          crypto.randomUUID(),
        )
      ).status,
    ).toBe(400);
    const key = crypto.randomUUID();
    const bytes = Buffer.from(JSON.stringify(contract.migrationRequest.parse(input)));

    const reference = {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
    };

    const artifactKey = `apps/${app.id}/migrations/${reference.sha256}`;

    const upload = vi
      .spyOn(storage, "put")
      .mockResolvedValueOnce(
        Result.err(new StorageUnavailable({ message: "Synthetic upload failure", cause: null })),
      );

    try {
      expect((await json(path, "POST", input, adminHeaders, key)).status).toBe(503);
      expect(await environment.database.db.select().from(jobs).where(eq(jobs.id, key))).toEqual([]);
      expect((await storage.exists(artifactKey)).unwrap()).toBe(false);
    } finally {
      upload.mockRestore();
    }

    // A failed database commit can leave an uploaded object. A retry must safely reuse it.
    await environment.database.db.execute(
      sql`ALTER TABLE job ADD CONSTRAINT reject_migration_fixture CHECK (kind <> 'migrations')`,
    );

    try {
      expect((await json(path, "POST", input, adminHeaders, key)).status).toBe(503);
      expect(await environment.database.db.select().from(jobs).where(eq(jobs.id, key))).toEqual([]);
      expect(Buffer.from((await storage.get(artifactKey)).unwrap())).toEqual(bytes);
    } finally {
      await environment.database.db.execute(
        sql`ALTER TABLE job DROP CONSTRAINT reject_migration_fixture`,
      );
    }

    const first = await json(path, "POST", input, adminHeaders, key);
    expect(first.status).toBe(200);
    const operation = contract.migrationOperation.parse(await first.json());
    expect(operation).toMatchObject({ id: key, state: "queued", entries: null });
    expect(await (await json(path, "POST", input, adminHeaders, key)).json()).toEqual(operation);

    const reordered = {
      files: input.files.map(({ name, sql }) => ({ sql, name })),
      table: input.table,
      databaseId: input.databaseId,
      database: input.database,
      action: input.action,
    };

    expect(await (await json(path, "POST", reordered, adminHeaders, key)).json()).toEqual(
      operation,
    );
    const [saved] = await environment.database.db.select().from(jobs).where(eq(jobs.id, key));
    expect(saved?.migration).toEqual(reference);

    const stored = await s3.send(
      new GetObjectCommand({ Bucket: environment.configuration.S3_BUCKET, Key: artifactKey }),
    );

    expect(await stored.Body?.transformToString()).toBe(bytes.toString());
    expect(
      (await json(path, "POST", { ...input, table: "other_history" }, adminHeaders, key)).status,
    ).toBe(409);
    expect((await json(`${path}/${key}`, "GET", undefined, outsiderHeaders)).status).toBe(404);
    const other = await createApp("migration-other");
    expect((await json(`/apps/${other.id}/migrations/${key}`, "GET")).status).toBe(404);

    const leaseToken = crypto.randomUUID();
    await environment.database.db
      .update(jobs)
      .set({ state: "running", agentId, leaseToken, leaseUntil: new Date(Date.now() + 90000) })
      .where(eq(jobs.id, key));

    const download = `/agent/jobs/${key}/migrations/${reference.sha256}`;

    const downloaded = await json(
      `${download}?leaseToken=${leaseToken}`,
      "GET",
      undefined,
      agentHeaders,
    );

    expect(downloaded.status).toBe(200);
    expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(bytes);
    expect((await json(`${download}?leaseToken=${leaseToken}`, "GET")).status).toBe(401);
    expect(
      (await json(`${download}?leaseToken=${crypto.randomUUID()}`, "GET", undefined, agentHeaders))
        .status,
    ).toBe(409);
    expect(
      (
        await json(
          `/agent/jobs/${key}/migrations/${"0".repeat(64)}?leaseToken=${leaseToken}`,
          "GET",
          undefined,
          agentHeaders,
        )
      ).status,
    ).toBe(404);

    await environment.database.db
      .update(jobs)
      .set({ leaseUntil: new Date(0) })
      .where(eq(jobs.id, key));
    expect(
      (await json(`${download}?leaseToken=${leaseToken}`, "GET", undefined, agentHeaders)).status,
    ).toBe(409);
    await environment.database.db
      .update(jobs)
      .set({ leaseUntil: new Date(Date.now() + 90000) })
      .where(eq(jobs.id, key));

    const result = {
      leaseToken,
      outcome: "succeeded",
      message: "Applied",
      migrations: [{ name: input.files[0]?.name, applied: true }],
    };

    expect(
      (
        await json(
          `/agent/jobs/${key}/complete`,
          "POST",
          { ...result, leaseToken: crypto.randomUUID() },
          agentHeaders,
        )
      ).status,
    ).toBe(409);
    expect((await json(`/agent/jobs/${key}/complete`, "POST", result, agentHeaders)).status).toBe(
      200,
    );
    expect(
      (await json(`${download}?leaseToken=${leaseToken}`, "GET", undefined, agentHeaders)).status,
    ).toBe(409);
    expect((await json(`/agent/jobs/${key}/complete`, "POST", result, agentHeaders)).status).toBe(
      200,
    );
    expect(await (await json(`${path}/${key}`, "GET")).json()).toMatchObject({
      state: "succeeded",
      entries: result.migrations,
    });
    const [after] = await environment.database.db.select().from(apps).where(eq(apps.id, app.id));
    expect(after).toMatchObject({ activeDeploymentId: deployment.id, appliedNetworkRevision: 1 });
    expect((await json(`/apps/${app.id}/creators/${outsiderId}`, "PUT", {})).status).toBe(200);

    const listed = await json(
      path,
      "POST",
      { ...input, action: "list", files: input.files.map(({ name }) => ({ name })) },
      outsiderHeaders,
      crypto.randomUUID(),
    );

    expect(listed.status).toBe(200);
    const listing = contract.migrationOperation.parse(await listed.json());
    await environment.database.db
      .update(jobs)
      .set({ state: "failed" })
      .where(eq(jobs.id, listing.id));
  });

  it("reports failed code separately from permissions already active on the serving app", async () => {
    const app = await createApp("network-status");
    const session = await start(app.id);
    const active = contract.deployment.parse(await (await publish(app.id, session.id)).json());
    await environment.database.db
      .update(jobs)
      .set({ state: "succeeded" })
      .where(eq(jobs.deploymentId, active.id));
    await environment.database.db
      .update(apps)
      .set({ activeDeploymentId: active.id, state: "active", appliedNetworkRevision: 1 })
      .where(eq(apps.id, app.id));

    for (const revision of [1, 2]) {
      await environment.database.db
        .update(apps)
        .set({ networkRevision: revision })
        .where(eq(apps.id, app.id));
      const upload = await start(app.id);
      const deployment = contract.deployment.parse(await (await publish(app.id, upload.id)).json());
      const leaseToken = crypto.randomUUID();

      const [attempt] = await environment.database.db
        .update(jobs)
        .set({
          state: "running",
          agentId,
          leaseToken,
          leaseUntil: new Date(Date.now() + 90000),
          network: { revision, policy: { backend: [], browser: [] } },
        })
        .where(eq(jobs.deploymentId, deployment.id))
        .returning();

      if (!attempt) throw new Error("Missing deployment job");
      expect(
        (
          await json(
            `/agent/jobs/${attempt.id}/complete`,
            "POST",
            {
              leaseToken,
              outcome: "failed",
              message: "Synthetic code failure",
            },
            agentHeaders,
          )
        ).status,
      ).toBe(200);
      expect(await (await json(`/apps/${app.id}/network`, "GET")).json()).toMatchObject({
        state: revision === 1 ? "active" : "failed",
        error: revision === 1 ? null : "Synthetic code failure",
        appliedRevision: 1,
      });
    }
  });

  it("changes individual origins atomically with normal scoped credentials and app permissions", async () => {
    const app = await createApp("network-access");
    const [record] = await environment.database.db.select().from(apps).where(eq(apps.id, app.id));

    if (!record) throw new Error("Missing fixture app");

    const bearer = async (subject: string, scope: string) => {
      const now = Math.floor(Date.now() / 1000);

      const signed = await environment.auth.api.signJWT({
        body: {
          payload: {
            sub: subject,
            reference_id: `user:${subject}`,
            aud: apiResource(environment.configuration),
            iss: `${environment.configuration.PLATFORM_URL}/api/auth`,
            iat: now,
            exp: now + 300,
            scope,
          },
        },
      });

      return new Headers({ authorization: `Bearer ${signed.token}` });
    };

    const path = `/apps/${app.id}/network`;
    const change = { target: "backend", action: "allow", origins: ["https://api.example.test"] };
    const deployOnly = await bearer(record.ownerId, "platform:read platform:write");
    const combined = await bearer(record.ownerId, "platform:read platform:write network:manage");
    const outsider = await bearer(outsiderId, "platform:read platform:write network:manage");

    expect((await json(path, "PATCH", change, deployOnly)).status).toBe(403);
    expect((await json(path, "GET", undefined, deployOnly)).status).toBe(200);
    expect((await json(path, "PATCH", change, outsider)).status).toBe(404);
    expect((await json(`/apps/${app.id}/creators/${outsiderId}`, "PUT", {})).status).toBe(200);
    expect((await json(path, "PATCH", change, outsider)).status).toBe(403);
    expect((await json(path, "PATCH", change, combined)).status).toBe(200);
    expect(
      (await json(path, "PATCH", { ...change, origins: ["https://*.example.test"] }, combined))
        .status,
    ).toBe(400);
    expect(
      (await json(path, "PATCH", { ...change, origins: ["http://api.example.test"] }, combined))
        .status,
    ).toBe(400);
    expect(
      (await json(path, "PATCH", { ...change, origins: ["api.example.test/v1"] }, combined)).status,
    ).toBe(400);

    const deniedCsrf = await api(
      new Request(`${apiResource(environment.configuration)}${path}`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify(change),
      }),
    );

    expect(deniedCsrf.status).toBe(403);

    // Separate concurrent grants must not overwrite each other, and the list is
    // not artificially capped at 32 origins.
    const origins = Array.from({ length: 40 }, (_, index) => `https://api-${index}.example.test`);

    const granted = await Promise.all(
      origins.map((origin) =>
        json(
          path,
          "PATCH",
          {
            ...change,
            origins: [origin],
          },
          combined,
        ),
      ),
    );

    expect(granted.every((response) => response.status === 200)).toBe(true);
    const saved = contract.networkState.parse(await (await json(path, "GET")).json());
    expect(saved.policy.backend).toEqual([...origins, ...change.origins].sort());
    expect(saved.policy.browser).toEqual([]);
    expect(saved.state).toBe("saved");

    const repeated = contract.networkState.parse(
      await (await json(path, "PATCH", change, combined)).json(),
    );

    expect(repeated.revision).toBe(saved.revision);

    // A host names the same HTTPS origin, so allowing it again changes nothing.
    const byHost = contract.networkState.parse(
      await (
        await json(path, "PATCH", { ...change, origins: ["api.example.test"] }, combined)
      ).json(),
    );

    expect(byHost.revision).toBe(saved.revision);
    expect(byHost.policy.backend).toEqual(saved.policy.backend);

    const removed = contract.networkState.parse(
      await (
        await json(
          path,
          "PATCH",
          {
            ...change,
            action: "deny",
            origins: [origins[0]],
          },
          combined,
        )
      ).json(),
    );

    expect(removed.policy.backend).not.toContain(origins[0]);
    expect(removed.policy.backend).toHaveLength(40);

    // A failed application can be retried with the same ordinary command.
    await environment.database.db
      .update(apps)
      .set({ networkError: "Synthetic activation failure" })
      .where(eq(apps.id, app.id));
    expect(await (await json(path, "GET")).json()).toMatchObject({ state: "failed" });

    const retry = contract.networkState.parse(
      await (await json(path, "PATCH", change, combined)).json(),
    );

    expect(retry.revision).toBe(removed.revision);
    expect(retry.error).toBeNull();
    expect(retry.state).toBe("saved");
  });
  it("shares one wildcard for apps and named previews while preserving legacy preview URLs", async () => {
    const parent = await createApp("preview-parent");

    const input = {
      slug: "preview-parent-review",
      displayName: "Review",
      parentId: parent.id,
      previewName: "review",
    };

    const response = await json("/apps", "POST", input);
    expect(response.status).toBe(200);
    const preview = contract.app.parse(await response.json());
    expect(preview).toMatchObject({
      hostname: `review-${parent.hostname}`,
      parentId: parent.id,
      organizationId: parent.organizationId,
    });
    expect(preview.url).toBe(`https://review-${parent.hostname}/`);
    expect(preview.id).not.toBe(parent.id);

    expect(
      (
        await json("/apps", "POST", {
          slug: "review-preview-parent",
          displayName: "Conflict",
          parentId: null,
        })
      ).status,
    ).toBe(409);

    const legacy = await json("/apps", "POST", {
      slug: "legacy-preview",
      displayName: "Legacy",
      parentId: parent.id,
    });

    expect(contract.app.parse(await legacy.json()).hostname).toBe(
      `legacy-preview.${environment.configuration.APP_DOMAIN}`,
    );
    expect((await json("/apps", "POST", { ...input, slug: "other-slug" })).status).toBe(409);
    expect(
      (await json("/apps", "POST", { ...input, slug: "orphan-preview", parentId: null })).status,
    ).toBe(400);
    expect(
      (await json("/apps", "POST", { ...input, slug: "nested-preview", parentId: preview.id }))
        .status,
    ).toBe(400);
    expect(
      (await json("/apps", "POST", { ...input, slug: "invalid-preview", previewName: "a.b" }))
        .status,
    ).toBe(400);
    expect(
      (await json("/apps", "POST", { ...input, slug: "outsider-preview" }, outsiderHeaders)).status,
    ).toBe(404);

    // Reopening a preview created before the switch keeps its published address.
    await environment.database.db
      .update(apps)
      .set({ hostname: `review.${parent.hostname}` })
      .where(eq(apps.id, preview.id));
    const existing = await json(`/apps/by-name/${input.slug}`, "PUT", {});
    expect(contract.app.parse(await existing.json()).hostname).toBe(`review.${parent.hostname}`);
  });

  it("keeps the existing SSO policy active when migrating published apps", async () => {
    const migration = await readFile(
      new URL("../migrations/0012_app_access.sql", import.meta.url),
      "utf8",
    );

    const client = new pg.Client({ connectionString: environment.configuration.DATABASE_URL });
    await client.connect();

    try {
      await client.query(
        "CREATE TEMP TABLE app (id integer, active_deployment_id uuid); CREATE TEMP TABLE job (id integer)",
      );
      await client.query("INSERT INTO app VALUES (1, $1), (2, NULL)", [crypto.randomUUID()]);
      await client.query(migration);

      const result = await client.query(
        "SELECT id, access_groups, access_revision, applied_access_revision FROM app ORDER BY id",
      );

      expect(result.rows).toEqual([
        { id: 1, access_groups: [], access_revision: 0, applied_access_revision: 0 },
        { id: 2, access_groups: [], access_revision: 0, applied_access_revision: null },
      ]);
    } finally {
      await client.end();
    }
  });

  it("serializes preview creation with inherited access changes", async () => {
    const parent = await createApp("access-creation-race");

    const [creation, change] = await Promise.all([
      json("/apps", "POST", {
        slug: "access-racing-preview",
        displayName: "Concurrent preview",
        parentId: parent.id,
        previewName: "review",
      }),
      json(`/apps/${parent.id}/access`, "PATCH", {
        groups: ["reviewers"],
        revision: 0,
      }),
    ]);

    expect(creation.status).toBe(200);
    expect(change.status).toBe(200);
    const preview = contract.app.parse(await creation.json());
    expect(await (await json(`/apps/${preview.id}/access`, "GET")).json()).toMatchObject({
      groups: ["reviewers"],
      revision: 1,
      inheritedFrom: parent.id,
    });

    const edits = await Promise.all([
      json(`/apps/${parent.id}/access`, "PATCH", {
        groups: ["finance"],
        revision: 1,
      }),
      json(`/apps/${parent.id}/access`, "PATCH", { groups: ["audit"], revision: 1 }),
    ]);

    expect(edits.map((response) => response.status).sort((left, right) => left - right)).toEqual([
      200, 409,
    ]);
  });

  it("inherits access rules, rejects preview overrides and preserves inherited restrictions until preview cleanup", async () => {
    const app = await createApp("group-access-parent");
    const path = `/apps/${app.id}/access`;
    const initial = contract.appAccessState.parse(await (await json(path, "GET")).json());
    expect(initial).toMatchObject({
      groups: [],
      inheritedFrom: null,
      canManage: true,
      state: "saved",
      revision: 0,
    });
    expect((await json(path, "GET", undefined, outsiderHeaders)).status).toBe(404);
    expect((await json(`/apps/${app.id}/creators/${outsiderId}`, "PUT", {})).status).toBe(200);
    expect(
      (await json(path, "PATCH", { groups: ["finance"], revision: 0 }, outsiderHeaders)).status,
    ).toBe(403);
    expect((await json(path, "PATCH", { groups: ["finance,all"], revision: 0 })).status).toBe(400);
    expect((await json(path, "PATCH", { groups: ["finance"], revision: 0 })).status).toBe(200);
    expect((await json(path, "PATCH", { groups: ["reviewers"], revision: 0 })).status).toBe(409);
    expect((await json(path, "PATCH", { groups: ["reviewers"], revision: 1 })).status).toBe(200);

    const preview = contract.app.parse(
      await (
        await json("/apps", "POST", {
          slug: "group-access-review",
          displayName: "Review",
          parentId: app.id,
          previewName: "review",
        })
      ).json(),
    );

    const previewPath = `/apps/${preview.id}/access`;
    expect(await (await json(previewPath, "GET")).json()).toMatchObject({
      groups: ["reviewers"],
      inheritedFrom: app.id,
      canManage: false,
      revision: 2,
    });
    expect((await json(previewPath, "PATCH", { groups: [], revision: 2 })).status).toBe(403);
    expect((await json(path, "PATCH", { groups: ["qa"], revision: 2 })).status).toBe(200);
    expect(await (await json(previewPath, "GET")).json()).toMatchObject({
      groups: ["qa"],
      revision: 3,
    });
    expect(await (await json(path, "GET")).json()).toMatchObject({
      groups: ["qa"],
      previews: [{ appId: preview.id, groups: ["qa"] }],
    });

    expect((await json(`/apps/${app.id}`, "DELETE")).status).toBe(200);
    expect(await (await json(previewPath, "GET")).json()).toMatchObject({
      groups: ["qa"],
      inheritedFrom: app.id,
      revision: 3,
    });
    expect((await json(previewPath, "PATCH", { groups: [], revision: 3 })).status).toBe(403);

    for (const target of [app, preview]) {
      const token = crypto.randomUUID();

      const [deletion] = await environment.database.db
        .update(jobs)
        .set({
          state: "running",
          agentId,
          leaseToken: token,
          leaseUntil: new Date(Date.now() + 90000),
        })
        .where(sql`${jobs.appId} = ${target.id} and ${jobs.kind} = 'delete'`)
        .returning();

      if (!deletion) throw new Error("Missing deletion job");
      expect(
        (
          await json(
            `/agent/jobs/${deletion.id}/complete`,
            "POST",
            {
              leaseToken: token,
              outcome: "succeeded",
              message: "Fixture removed",
            },
            agentHeaders,
          )
        ).status,
      ).toBe(200);
      expect((await json(`/apps/${target.id}`, "GET")).status).toBe(404);

      if (target.id === app.id) {
        expect(await (await json(previewPath, "GET")).json()).toMatchObject({
          groups: ["qa"],
          inheritedFrom: app.id,
          revision: 3,
        });
        expect((await json(previewPath, "PATCH", { groups: [], revision: 3 })).status).toBe(403);
      }
    }
  });

  it("fences old agents, tracks confirmed revisions and reconciles access edits during first deploy and rollback", async () => {
    // Earlier tests also exercise the queue without running a real agent.
    await environment.database.db.update(jobs).set({ state: "succeeded" });
    const app = await createApp("access-activation");
    const path = `/apps/${app.id}/access`;
    const session = await start(app.id);
    const deployment = contract.deployment.parse(await (await publish(app.id, session.id)).json());

    const claim = async () =>
      contract.job.parse(
        await (await json("/agent/jobs/claim", "POST", { accessRules: 1 }, agentHeaders)).json(),
      );

    const complete = (
      job: z.infer<typeof contract.job>,
      accessRevision: number | undefined,
      outcome: "succeeded" | "failed" = "succeeded",
    ) =>
      json(
        `/agent/jobs/${job.id}/complete`,
        "POST",
        {
          leaseToken: job.leaseToken,
          outcome,
          message: "Synthetic access activation",
          accessRevision,
        },
        agentHeaders,
      );

    const first = await claim();
    expect(first.access).toEqual({ revision: 0, groups: [] });
    expect((await json(path, "PATCH", { groups: ["finance"], revision: 0 })).status).toBe(200);
    expect((await complete(first, 0)).status).toBe(200);
    expect(await (await json(path, "GET")).json()).toMatchObject({
      state: "pending",
      revision: 1,
      appliedRevision: 0,
    });
    expect((await json("/agent/jobs/claim", "POST", {}, agentHeaders)).status).toBe(409);
    const restricted = await claim();
    expect(restricted).toMatchObject({
      kind: "configure",
      deploymentId: deployment.id,
      access: { revision: 1, groups: ["finance"] },
    });
    expect((await complete(restricted, undefined)).status).toBe(409);
    expect((await complete(restricted, 0)).status).toBe(409);
    expect((await complete(restricted, 1)).status).toBe(200);
    expect(await (await json(path, "GET")).json()).toMatchObject({
      state: "active",
      appliedRevision: 1,
    });
    expect((await json(path, "PATCH", { groups: ["operations"], revision: 1 })).status).toBe(200);
    const outdated = await claim();
    expect((await json(path, "PATCH", { groups: ["audit"], revision: 2 })).status).toBe(200);
    expect((await complete(outdated, 2, "failed")).status).toBe(200);
    expect(await (await json(path, "GET")).json()).toMatchObject({
      state: "pending",
      appliedRevision: 1,
      error: null,
    });
    const current = await claim();
    expect(current.access).toEqual({ revision: 3, groups: ["audit"] });
    expect((await complete(current, 3, "failed")).status).toBe(200);
    expect(await (await json(path, "GET")).json()).toMatchObject({
      state: "failed",
      appliedRevision: 1,
    });
    expect((await json(path, "PATCH", { groups: ["audit"], revision: 3 })).status).toBe(200);
    const retry = await claim();
    expect((await complete(retry, 3)).status).toBe(200);
    expect(
      (
        await json(
          `/apps/${app.id}/rollback`,
          "POST",
          { artifactId: deployment.artifactId },
          adminHeaders,
          crypto.randomUUID(),
        )
      ).status,
    ).toBe(200);
    const rollback = await claim();
    expect(rollback).toMatchObject({ kind: "deploy", access: { revision: 3, groups: ["audit"] } });
    expect((await complete(rollback, 3)).status).toBe(200);
    expect((await json(path, "PATCH", { groups: [], revision: 3 })).status).toBe(200);
    const unrestricted = await claim();
    expect(unrestricted.access).toEqual({ revision: 4, groups: [] });
    expect((await complete(unrestricted, 4)).status).toBe(200);
    expect(await (await json(path, "GET")).json()).toMatchObject({
      state: "active",
      groups: [],
      appliedRevision: 4,
    });
  });

  it("names people under the organization's app sign-in and fences agents that publish only groups", async () => {
    // Earlier tests also exercise the queue without running a real agent.
    await environment.database.db.update(jobs).set({ state: "succeeded" });
    const app = await createApp("people-access");
    const path = `/apps/${app.id}/access`;
    // Apps of an organization without company sign-in sign people in through Widefleet.
    const issuer = `${environment.configuration.PLATFORM_URL}/api/auth`;
    const session = await start(app.id);
    await publish(app.id, session.id);

    const claim = (accessRules?: 1 | 2) =>
      json("/agent/jobs/claim", "POST", accessRules ? { accessRules } : {}, agentHeaders);

    const first = contract.job.parse(await (await claim(2)).json());
    expect(
      (
        await json(
          `/agent/jobs/${first.id}/complete`,
          "POST",
          {
            leaseToken: first.leaseToken,
            outcome: "succeeded",
            message: "Deployed",
            accessRevision: 0,
          },
          agentHeaders,
        )
      ).status,
    ).toBe(200);

    const named = await json(path, "PATCH", {
      groups: [],
      people: [{ subject: "person-1" }],
      revision: 0,
    });

    expect(named.status).toBe(200);
    expect(await named.json()).toMatchObject({
      groups: [],
      people: [{ issuer, subject: "person-1" }],
      revision: 1,
    });

    // A client that sets only groups keeps the people the rule names.
    expect(
      await (await json(path, "PATCH", { groups: ["finance"], revision: 1 })).json(),
    ).toMatchObject({
      groups: ["finance"],
      people: [{ issuer, subject: "person-1" }],
      revision: 2,
    });
    // Saving the same people again, in another order, keeps the revision.
    const other = { issuer: "https://login.example.test/tenant/v2.0", subject: "person-2" };
    expect(
      await (
        await json(path, "PATCH", {
          groups: ["finance"],
          people: [other, { issuer, subject: "person-1" }],
          revision: 2,
        })
      ).json(),
    ).toMatchObject({ revision: 3 });
    expect(
      await (
        await json(path, "PATCH", {
          groups: ["finance"],
          people: [{ subject: "person-1" }, other],
          revision: 3,
        })
      ).json(),
    ).toMatchObject({ revision: 3 });
    expect(
      (
        await json(path, "PATCH", {
          groups: [],
          people: [{ subject: "person-1" }, { issuer, subject: "person-1" }],
          revision: 3,
        })
      ).status,
    ).toBe(400);

    const preview = contract.app.parse(
      await (
        await json("/apps", "POST", {
          slug: "people-access-review",
          displayName: "Review",
          parentId: app.id,
          previewName: "review",
        })
      ).json(),
    );

    expect(await (await json(`/apps/${preview.id}/access`, "GET")).json()).toMatchObject({
      people: [{ issuer, subject: "person-1" }, other],
      inheritedFrom: app.id,
    });

    // An agent that publishes only groups would let everyone in.
    expect((await claim(1)).status).toBe(409);
    expect((await claim()).status).toBe(409);
    const configure = contract.job.parse(await (await claim(2)).json());
    expect(configure.access).toEqual({
      revision: 3,
      groups: ["finance"],
      people: [{ issuer, subject: "person-1" }, other],
    });
  });

  it("delivers and records the app's current secrets without storing their values on the job", async () => {
    // Earlier tests also exercise the queue without running a real agent.
    await environment.database.db.update(jobs).set({ state: "succeeded" });
    const app = await createApp("job-secrets");
    const secrets = `/apps/${app.id}/secrets`;
    const session = await start(app.id);
    const deployment = contract.deployment.parse(await (await publish(app.id, session.id)).json());
    expect((await json(`${secrets}/SYNTHETIC_TOKEN`, "PUT", { value: "first" })).status).toBe(200);

    const claim = async () =>
      contract.job.parse(await (await json("/agent/jobs/claim", "POST", {}, agentHeaders)).json());

    const packages = (job: z.infer<typeof contract.job>) =>
      json(
        `/agent/jobs/${job.id}/packages?leaseToken=${job.leaseToken}`,
        "GET",
        undefined,
        agentHeaders,
      );

    const stored = async (jobId: string) => {
      const [record] = await environment.database.db
        .select({ appSecrets: jobs.appSecrets })
        .from(jobs)
        .where(eq(jobs.id, jobId));

      return record?.appSecrets;
    };

    const complete = (job: z.infer<typeof contract.job>) =>
      json(
        `/agent/jobs/${job.id}/complete`,
        "POST",
        {
          leaseToken: job.leaseToken,
          outcome: "succeeded",
          message: "Synthetic secret activation",
        },
        agentHeaders,
      );

    const first = await claim();
    expect(first).toMatchObject({ kind: "deploy", deploymentId: deployment.id, attempt: 1 });
    expect(await stored(first.id)).toEqual({ appId: app.id, revision: 1 });

    // A change after the claim reaches the agent through packages.
    expect((await json(`${secrets}/SYNTHETIC_TOKEN`, "PUT", { value: "second" })).status).toBe(200);
    expect((await json(`${secrets}/SYNTHETIC_KEY`, "PUT", { value: "key" })).status).toBe(200);
    const delivered = await packages(first);
    expect(delivered.status).toBe(200);
    expect(contract.runtimePackages.parse(await delivered.json()).appSecrets).toEqual({
      appId: app.id,
      revision: 3,
      values: { SYNTHETIC_KEY: "key", SYNTHETIC_TOKEN: "second" },
    });
    expect(await stored(first.id)).toEqual({ appId: app.id, revision: 3, delivered: "values" });

    // A new attempt delivers the secrets current at its own packages request.
    await environment.database.db
      .update(jobs)
      .set({ leaseUntil: new Date(0) })
      .where(eq(jobs.id, first.id));
    expect((await json(`${secrets}/SYNTHETIC_TOKEN`, "DELETE")).status).toBe(200);
    const retry = await claim();
    expect(retry).toMatchObject({ id: first.id, attempt: 2 });
    expect((await packages(first)).status).toBe(409);
    expect(await stored(first.id)).toEqual({ appId: app.id, revision: 4 });
    expect((await json(`${secrets}/SYNTHETIC_KEY`, "PUT", { value: "rotated" })).status).toBe(200);
    expect(contract.runtimePackages.parse(await (await packages(retry)).json()).appSecrets).toEqual(
      { appId: app.id, revision: 5, values: { SYNTHETIC_KEY: "rotated" } },
    );
    expect(await stored(first.id)).toEqual({ appId: app.id, revision: 5, delivered: "values" });
    expect((await complete(first)).status).toBe(409);
    expect((await complete(retry)).status).toBe(200);
    expect(await (await json(secrets, "GET")).json()).toMatchObject({
      names: ["SYNTHETIC_KEY"],
      revision: 5,
      appliedRevision: 5,
    });

    // A job that completes without requesting packages delivered nothing, so the applied
    // revision stays the one the runtime holds.
    expect((await json(`${secrets}/SYNTHETIC_KEY`, "DELETE")).status).toBe(200);
    const redeploy = await claim();
    expect(redeploy).toMatchObject({ kind: "deploy", attempt: 1 });
    expect(await stored(redeploy.id)).toEqual({ appId: app.id, revision: 6 });
    expect((await complete(redeploy)).status).toBe(200);
    expect(await (await json(secrets, "GET")).json()).toMatchObject({
      revision: 6,
      appliedRevision: 5,
    });

    expect(
      await environment.database.db
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.appId, app.id), sql`${jobs.appSecrets} ? 'values'`)),
    ).toEqual([]);
  });

  it("accepts only sealed secrets once the agent reports its runtime's key and delivers them as a change", async () => {
    await environment.database.db.update(jobs).set({ state: "succeeded" });
    const app = await createApp("job-sealed-secrets");
    const secrets = `/apps/${app.id}/secrets`;
    const session = await start(app.id);
    expect((await publish(app.id, session.id)).status).toBe(200);

    // Saved before the runtime's key is known, so the control plane encrypts it itself.
    expect((await json(`${secrets}/SYNTHETIC_EARLIER`, "PUT", { value: "earlier" })).status).toBe(
      200,
    );

    const runtime = createSealing(parseKeyring(keySet(keyVersion("runtime")), "test"), "runtime");
    const appSecretKey = await runtime.recipientKey("app-secret-delivery");

    const job = contract.job.parse(
      await (await json("/agent/jobs/claim", "POST", {}, agentHeaders)).json(),
    );

    const packages = (key?: string) =>
      json(
        `/agent/jobs/${job.id}/packages?leaseToken=${job.leaseToken}${key === undefined ? "" : `&appSecretKey=${encodeURIComponent(key)}`}`,
        "GET",
        undefined,
        agentHeaders,
      );

    /** A delivered change with its values as only the runtime's keyring opens them. */
    const change = async () => {
      const delivered = contract.runtimePackages.parse(
        await (await packages(JSON.stringify(appSecretKey))).json(),
      );

      expect(delivered.appSecrets).toBeUndefined();
      const { set, ...rest } = contract.appSecretChange.parse(delivered.appSecretChange);

      return {
        ...rest,
        values: Object.fromEntries(
          await Promise.all(
            Object.entries(set).map(
              async ([name, sealed]) =>
                [
                  name,
                  new TextDecoder().decode(
                    await runtime.receive(
                      "app-secret-delivery",
                      contract.appSecretContext(app.id, name),
                      sealed,
                    ),
                  ),
                ] as const,
            ),
          ),
        ),
      };
    };

    // A runtime that reports its key receives the earlier value sealed to it.
    expect(await change()).toEqual({
      appId: app.id,
      base: 0,
      revision: 1,
      keep: [],
      values: { SYNTHETIC_EARLIER: "earlier" },
    });

    // From now on clients seal, and a value sent unsealed is refused, so the control plane
    // stores only values it cannot open.
    const unsealed = await json(`${secrets}/SYNTHETIC_TOKEN`, "PUT", { value: "unsealed" });

    expect(unsealed.status).toBe(400);
    expect(await unsealed.text()).toContain(
      "Seal the secret's value to the app runtime's key before sending it",
    );
    expect(await (await json(secrets, "GET")).json()).toMatchObject({
      names: ["SYNTHETIC_EARLIER"],
      revision: 1,
    });

    const put = async (name: string, value: string) =>
      json(`${secrets}/${name}`, "PUT", {
        sealed: await sealFor(
          appSecretKey,
          contract.appSecretContext(app.id, name),
          new TextEncoder().encode(value),
        ),
      });

    expect((await put("SYNTHETIC_TOKEN", "sealed")).status).toBe(200);

    const [saved] = await environment.database.db.select().from(apps).where(eq(apps.id, app.id));
    const stored = storedAppSecrets.parse(saved?.secrets);

    expect(Object.keys(stored).sort()).toEqual(["SYNTHETIC_EARLIER", "SYNTHETIC_TOKEN"]);
    expect(sealedForRecipient(stored["SYNTHETIC_EARLIER"] ?? "")).toBe(false);
    expect(sealedForRecipient(stored["SYNTHETIC_TOKEN"] ?? "")).toBe(true);
    await expect(
      environment.encryption.decrypt(
        {
          kind: "app-secret",
          organizationId: saved?.organizationId ?? "",
          appId: app.id,
          name: "SYNTHETIC_TOKEN",
        },
        stored["SYNTHETIC_TOKEN"] ?? "",
      ),
    ).rejects.toThrow("Stored credentials could not be decrypted");
    expect(await (await json(secrets, "GET")).json()).toMatchObject({
      names: ["SYNTHETIC_EARLIER", "SYNTHETIC_TOKEN"],
      revision: 2,
    });
    expect(await change()).toMatchObject({
      revision: 2,
      values: { SYNTHETIC_EARLIER: "earlier", SYNTHETIC_TOKEN: "sealed" },
    });

    // An agent or runtime from before sealed secrets reports no key and cannot open the value.
    const refused = await packages();

    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain(
      "Only a runtime that accepts sealed app secrets can keep or open SYNTHETIC_TOKEN",
    );
    expect((await packages("{}")).status).toBe(400);
    expect((await packages("not json")).status).toBe(400);

    const names = async () => {
      const [record] = await environment.database.db
        .select({ secrets: apps.secrets })
        .from(apps)
        .where(eq(apps.id, app.id));

      return storedAppSecrets.parse(record?.secrets);
    };

    const complete = (id: string, leaseToken: string) =>
      json(
        `/agent/jobs/${id}/complete`,
        "POST",
        { leaseToken, outcome: "succeeded", message: "Synthetic secret activation" },
        agentHeaders,
      );

    // A secret saved after the delivery keeps the control plane's copies: the runtime
    // confirmed revision 2, not the app's current one.
    await change();
    expect((await put("SYNTHETIC_LATER", "later")).status).toBe(200);
    expect((await complete(job.id, job.leaseToken)).status).toBe(200);
    expect(await (await json(secrets, "GET")).json()).toMatchObject({
      revision: 3,
      appliedRevision: 2,
    });
    expect(Object.values(await names()).every((value) => value !== null)).toBe(true);

    // Once the runtime confirms the current revision, the control plane keeps only names.
    const claim = async () => {
      const claimed = contract.job.parse(
        await (await json("/agent/jobs/claim", "POST", {}, agentHeaders)).json(),
      );

      const delivered = contract.runtimePackages.parse(
        await (
          await json(
            `/agent/jobs/${claimed.id}/packages?leaseToken=${claimed.leaseToken}&appSecretKey=${encodeURIComponent(JSON.stringify(appSecretKey))}`,
            "GET",
            undefined,
            agentHeaders,
          )
        ).json(),
      );

      return { claimed, change: contract.appSecretChange.parse(delivered.appSecretChange) };
    };

    const second = await claim();

    expect(second.change).toMatchObject({ base: 2, revision: 3, keep: [] });
    expect(Object.keys(second.change.set).sort()).toEqual([
      "SYNTHETIC_EARLIER",
      "SYNTHETIC_LATER",
      "SYNTHETIC_TOKEN",
    ]);
    expect((await complete(second.claimed.id, second.claimed.leaseToken)).status).toBe(200);
    expect(await names()).toEqual({
      SYNTHETIC_EARLIER: null,
      SYNTHETIC_LATER: null,
      SYNTHETIC_TOKEN: null,
    });
    expect(await (await json(secrets, "GET")).json()).toMatchObject({
      names: ["SYNTHETIC_EARLIER", "SYNTHETIC_LATER", "SYNTHETIC_TOKEN"],
      revision: 3,
      appliedRevision: 3,
    });

    // A changed and a deleted secret reach the runtime as the names to keep and the new value.
    expect((await put("SYNTHETIC_TOKEN", "rotated")).status).toBe(200);
    expect((await json(`${secrets}/SYNTHETIC_LATER`, "DELETE")).status).toBe(200);

    const third = await claim();

    expect(third.change).toMatchObject({ base: 3, revision: 5, keep: ["SYNTHETIC_EARLIER"] });
    expect(Object.keys(third.change.set)).toEqual(["SYNTHETIC_TOKEN"]);
    expect(
      new TextDecoder().decode(
        await runtime.receive(
          "app-secret-delivery",
          contract.appSecretContext(app.id, "SYNTHETIC_TOKEN"),
          third.change.set["SYNTHETIC_TOKEN"] ?? "",
        ),
      ),
    ).toBe("rotated");
    expect((await complete(third.claimed.id, third.claimed.leaseToken)).status).toBe(200);
    expect(await names()).toEqual({ SYNTHETIC_EARLIER: null, SYNTHETIC_TOKEN: null });

    // A deployment without a secret change asks the runtime to confirm what it holds.
    const pending = await start(app.id);

    expect((await publish(app.id, pending.id)).status).toBe(200);

    const fourth = await claim();

    expect(fourth.change).toEqual({
      appId: app.id,
      base: 5,
      revision: 5,
      keep: ["SYNTHETIC_EARLIER", "SYNTHETIC_TOKEN"],
      set: {},
    });

    // Without a key nothing can keep the values that only the runtime holds.
    const unkept = await json(
      `/agent/jobs/${fourth.claimed.id}/packages?leaseToken=${fourth.claimed.leaseToken}`,
      "GET",
      undefined,
      agentHeaders,
    );

    expect(unkept.status).toBe(409);
    expect(await unkept.text()).toContain("keep or open SYNTHETIC_EARLIER, SYNTHETIC_TOKEN");
  });

  it("stores a value the client sealed to the runtime's key without reading it", async () => {
    const app = await createApp("client-sealed-secrets");
    const secrets = `/apps/${app.id}/secrets`;
    const runtime = createSealing(parseKeyring(keySet(keyVersion("runtime")), "test"), "runtime");
    const key = await runtime.recipientKey("app-secret-delivery");

    const sealed = (name: string, appId = app.id, recipient = key) =>
      sealFor(
        recipient,
        contract.appSecretContext(appId, name),
        new TextEncoder().encode("client"),
      );

    const put = (name: string, body: { value?: string; sealed?: string }) =>
      json(`${secrets}/${name}`, "PUT", body);

    // Until the runtime published a key there is nothing to seal to.
    await environment.database.db.update(organizationRuntimes).set({ appSecretKey: null });
    expect(await (await json(secrets, "GET")).json()).toMatchObject({ sealingKey: null });
    expect(
      (await put("SYNTHETIC_CLIENT", { sealed: await sealed("SYNTHETIC_CLIENT") })).status,
    ).toBe(400);

    await environment.database.db.update(organizationRuntimes).set({ appSecretKey: key });
    expect(await (await json(secrets, "GET")).json()).toMatchObject({ sealingKey: key });

    const value = await sealed("SYNTHETIC_CLIENT");
    const saved = await put("SYNTHETIC_CLIENT", { sealed: value });

    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ names: ["SYNTHETIC_CLIENT"], sealingKey: key });

    const [record] = await environment.database.db.select().from(apps).where(eq(apps.id, app.id));

    expect(storedAppSecrets.parse(record?.secrets)).toEqual({ SYNTHETIC_CLIENT: value });

    // The control plane checks what a sealed value states about itself. A value sealed to
    // an earlier key version names it.
    const other = await createSealing(
      parseKeyring(keySet(keyVersion("earlier")), "test"),
      "runtime",
    ).recipientKey("app-secret-delivery");

    for (const [body, status] of [
      [{ sealed: await sealed("SYNTHETIC_OTHER") }, 400],
      [{ sealed: await sealed("SYNTHETIC_CLIENT", crypto.randomUUID()) }, 400],
      [{ sealed: "not sealed" }, 400],
      [{ sealed: await sealed("SYNTHETIC_CLIENT", app.id, other) }, 409],
      [{ value: "plain", sealed: value }, 400],
      [{}, 400],
    ] as const)
      expect((await put("SYNTHETIC_CLIENT", body)).status).toBe(status);
    expect(
      storedAppSecrets.parse(
        (await environment.database.db.select().from(apps).where(eq(apps.id, app.id)))[0]?.secrets,
      ),
    ).toEqual({ SYNTHETIC_CLIENT: value });
  });

  it("exposes catalog discovery without management access and restricts publication to owners or administrators", async () => {
    const app = await createApp("catalog-api");
    const path = `/apps/${app.id}/catalog`;
    const activeDeploymentId = crypto.randomUUID();
    expect((await json("/catalog", "GET", undefined, new Headers())).status).toBe(401);
    expect((await json(path, "PUT", { listed: true }, new Headers())).status).toBe(401);
    expect((await json(path, "PUT", { listed: true })).status).toBe(409);
    const used = crypto.randomUUID();
    await environment.database.db
      .update(apps)
      .set({
        state: "active",
        activeDeploymentId,
        appliedCapabilities: {
          revision: 1,
          grants: { MAIL: { app: used }, DRAFTS: { app: used, entrypoint: "Drafts" } },
        },
      })
      .where(eq(apps.id, app.id));
    expect(await (await json("/catalog", "GET", undefined, outsiderHeaders)).json()).toEqual([]);
    // An app has a page for everyone once it is published; its managers see the page before.
    const page = `/catalog/apps/${app.id}`;
    expect((await json(page, "GET", undefined, new Headers())).status).toBe(401);
    expect((await json(page, "GET", undefined, outsiderHeaders)).status).toBe(404);
    expect((await json(page, "GET")).status).toBe(200);
    expect((await json(path, "PUT", { listed: true }, outsiderHeaders)).status).toBe(404);
    expect((await json(path, "PUT", { listed: "true" })).status).toBe(400);
    expect(await (await json(path, "PUT", { listed: true })).json()).toEqual({ listed: true });

    // People who do not manage the app cannot describe it; its description shows in the catalog.
    const description = `/apps/${app.id}/description`;
    const text = { description: "Counts the stock." };
    expect((await json(description, "PUT", text, outsiderHeaders)).status).toBe(404);
    expect((await json(description, "PUT", { description: "x".repeat(201) })).status).toBe(400);
    expect(
      await (await json(description, "PUT", { description: " Counts the stock. " })).json(),
    ).toEqual(text);

    // A longer text for the app's page is set the same way.
    const about = `/apps/${app.id}/about`;
    const more = { about: "Counts the stock.\n\n- Per shelf" };
    expect((await json(about, "PUT", more, outsiderHeaders)).status).toBe(404);
    expect((await json(about, "PUT", { about: "x".repeat(2001) })).status).toBe(400);
    expect(await (await json(about, "PUT", { about: ` ${more.about} ` })).json()).toEqual(more);

    // The name people see changes the same way; the app's address stays.
    const name = `/apps/${app.id}/name`;
    const renamed = { displayName: "Stock counter" };
    expect((await json(name, "PUT", renamed, outsiderHeaders)).status).toBe(404);
    expect((await json(name, "PUT", { displayName: " " })).status).toBe(400);
    expect(await (await json(name, "PUT", { displayName: " Stock counter " })).json()).toEqual(
      renamed,
    );
    expect(
      z
        .array(contract.catalogEntry)
        .parse(await (await json("/catalog", "GET", undefined, outsiderHeaders)).json()),
    ).toEqual([
      contract.catalogEntry.parse({
        id: app.id,
        ...renamed,
        ...text,
        hostname: app.hostname,
        url: app.url,
        activeDeploymentId,
        connector: false,
        uses: [used],
      }),
    ]);

    // The page adds the longer text, the owner and the apps the deployment may call.
    const [owner] = await environment.database.db
      .select({ name: user.name })
      .from(user)
      .innerJoin(apps, eq(apps.ownerId, user.id))
      .where(eq(apps.id, app.id));

    expect(
      contract.catalogApp.parse(await (await json(page, "GET", undefined, outsiderHeaders)).json()),
    ).toEqual({
      id: app.id,
      ...renamed,
      ...text,
      ...more,
      hostname: app.hostname,
      url: app.url,
      activeDeploymentId,
      owner: owner?.name,
      uses: [used],
      screenshots: [],
      connector: false,
    });
    expect((await json(`/apps/${app.id}`, "GET", undefined, outsiderHeaders)).status).toBe(404);
    expect(await (await json(`/apps/${app.id}/creators/${outsiderId}`, "PUT", {})).json()).toEqual({
      granted: true,
    });
    expect((await json(path, "PUT", { listed: false }, outsiderHeaders)).status).toBe(403);
    // Everyone who manages the app can change its description; an empty text removes it.
    expect(
      await (await json(description, "PUT", { description: "" }, outsiderHeaders)).json(),
    ).toEqual({
      description: null,
    });
    expect(await (await json(about, "PUT", { about: "" }, outsiderHeaders)).json()).toEqual({
      about: null,
    });
    expect(contract.app.parse(await (await json(`/apps/${app.id}`, "GET")).json())).toMatchObject({
      description: null,
      about: null,
    });
    expect(await (await json(path, "PUT", { listed: false })).json()).toEqual({ listed: false });
    expect(await (await json("/catalog", "GET", undefined, outsiderHeaders)).json()).toEqual([]);
  });

  it("serves only accessible active app icons and isolates SVG responses", async () => {
    const app = await createApp("app-icon");
    const path = `/apps/${app.id}/icon`;

    const bytes = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>',
    );

    const hash = hashAsset("/favicon.svg", bytes);
    // The app also carries a screenshot, which is served under the same rules.
    const picture = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const pictureHash = hashAsset("/screenshots/2.png", picture);

    const session = await start(app.id, {
      "/favicon.svg": { hash, size: bytes.length },
      "/screenshots/2.png": { hash: pictureHash, size: picture.length },
    });

    for (const [key, content] of [
      [hash, bytes],
      [pictureHash, picture],
    ] as const)
      expect(
        (
          await storage.put(`apps/${app.id}/assets/${key}`, content, "application/octet-stream")
        ).isOk(),
      ).toBe(true);
    const deployment = contract.deployment.parse(await (await publish(app.id, session.id)).json());

    expect((await json(path, "GET")).status).toBe(404);
    await environment.database.db
      .update(apps)
      .set({ state: "active", activeDeploymentId: deployment.id })
      .where(eq(apps.id, app.id));
    expect((await json(path, "GET", undefined, new Headers())).status).toBe(401);
    expect((await json(path, "GET", undefined, outsiderHeaders)).status).toBe(404);
    const response = await json(path, "GET");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    // Only a URL naming the active deployment is immutable.
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(response.headers.get("content-security-policy")).toContain("sandbox");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(
      (await json(`${path}?deployment=${deployment.id}`, "GET")).headers.get("cache-control"),
    ).toBe("private, max-age=31536000, immutable");

    const screenshots = `/apps/${app.id}/screenshots`;
    const screenshot = await json(`${screenshots}/2`, "GET");
    expect(screenshot.headers.get("content-type")).toBe("image/png");
    expect(screenshot.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await screenshot.arrayBuffer())).toEqual(picture);
    expect((await json(`${screenshots}/1`, "GET")).status).toBe(404);
    expect((await json(`${screenshots}/11`, "GET")).status).toBe(400);
    expect((await json(`${screenshots}/2`, "GET", undefined, outsiderHeaders)).status).toBe(404);
    expect(
      contract.catalogApp.parse(await (await json(`/catalog/apps/${app.id}`, "GET")).json())
        .screenshots,
    ).toEqual([2]);
    // An app without a browser address serves no pictures, so its page names none.
    await environment.database.db
      .update(apps)
      .set({ webEnabled: false })
      .where(eq(apps.id, app.id));
    expect((await json(`${screenshots}/2`, "GET")).status).toBe(404);
    expect(
      contract.catalogApp.parse(await (await json(`/catalog/apps/${app.id}`, "GET")).json())
        .screenshots,
    ).toEqual([]);
    await environment.database.db.update(apps).set({ webEnabled: true }).where(eq(apps.id, app.id));

    // Members see the icons of apps the catalog and My connections list for them.
    await environment.database.db
      .update(apps)
      .set({ catalogListed: true })
      .where(eq(apps.id, app.id));
    expect((await json(path, "GET", undefined, outsiderHeaders)).status).toBe(200);
    expect((await json(`${screenshots}/2`, "GET", undefined, outsiderHeaders)).status).toBe(200);
    await environment.database.db
      .update(apps)
      .set({ catalogListed: false })
      .where(eq(apps.id, app.id));
    await environment.database.db
      .update(artifacts)
      .set({
        metadata: sql`jsonb_set(${artifacts.metadata}, '{entrypoints}', '["UserConnection"]')`,
      })
      .where(eq(artifacts.id, deployment.artifactId));
    expect((await json(path, "GET", undefined, outsiderHeaders)).status).toBe(200);

    // The list of managed apps says which of them are connectors. A service-only app is none,
    // because members connect their accounts through the app's web address.
    const isConnector = async () =>
      z
        .array(contract.appListEntry)
        .parse(await (await json("/apps", "GET")).json())
        .find((record) => record.id === app.id)?.connector;

    expect(await isConnector()).toBe(true);
    await environment.database.db
      .update(apps)
      .set({ webEnabled: false })
      .where(eq(apps.id, app.id));
    expect(await isConnector()).toBe(false);
    await environment.database.db.update(apps).set({ webEnabled: true }).where(eq(apps.id, app.id));
    await environment.database.db
      .update(artifacts)
      .set({ metadata: sql`jsonb_set(${artifacts.metadata}, '{entrypoints}', '["default"]')` })
      .where(eq(artifacts.id, deployment.artifactId));
    expect(await isConnector()).toBe(false);
    expect((await json(path, "GET", undefined, outsiderHeaders)).status).toBe(404);

    const foreignOrganizationId = crypto.randomUUID();
    await environment.database.db.insert(organization).values({
      id: foreignOrganizationId,
      name: "Other tenant",
      slug: foreignOrganizationId,
      createdAt: new Date(),
    });
    await environment.database.db
      .update(apps)
      .set({ organizationId: foreignOrganizationId })
      .where(eq(apps.id, app.id));
    expect((await json(path, "GET")).status).toBe(404);
    await environment.database.db
      .update(apps)
      .set({ organizationId: app.organizationId })
      .where(eq(apps.id, app.id));

    const replacement = await start(app.id);
    const next = contract.deployment.parse(await (await publish(app.id, replacement.id)).json());
    expect((await json(path, "GET")).status).toBe(200);
    await environment.database.db
      .update(apps)
      .set({ activeDeploymentId: next.id })
      .where(eq(apps.id, app.id));
    const uncachedMiss = await json(path, "GET");
    expect(uncachedMiss.status).toBe(404);
    expect(uncachedMiss.headers.get("cache-control")).toBe("private, no-cache");

    // A deployment without an icon keeps its miss as long as an icon; inaccessible apps do not.
    const missing = await json(`${path}?deployment=${next.id}`, "GET");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    const hidden = await json(`${path}?deployment=${next.id}`, "GET", undefined, outsiderHeaders);
    expect(hidden.status).toBe(404);
    expect(hidden.headers.get("cache-control") ?? "").not.toContain("immutable");
    await environment.database.db
      .update(apps)
      .set({ activeDeploymentId: deployment.id, webEnabled: false })
      .where(eq(apps.id, app.id));
    expect((await json(path, "GET")).status).toBe(404);
    await environment.database.db
      .update(apps)
      .set({ webEnabled: true, state: "deleting" })
      .where(eq(apps.id, app.id));
    expect((await json(path, "GET")).status).toBe(404);
  });
});

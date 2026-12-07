import { esbuildBinary } from "../../../tools/cli-tools.ts";
import * as contract from "@platform/contracts";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { executeCli } from "./cli-process.ts";

const execute = promisify(execFile);

const executableName = process.platform === "win32" ? "widefleet.exe" : "widefleet";

const bundlerName = process.platform === "win32" ? "esbuild.exe" : "esbuild";

const root = fileURLToPath(new URL("../../../", import.meta.url));

describe.runIf(process.env["RUN_CLI_TESTS"] === "1")(
  "CLI deployment output with a local API",
  () => {
    const app = contract.app.parse({
      id: "00000000-0000-4000-8000-000000000001",
      slug: "server-app",
      displayName: "Server App",
      catalogListed: false,
      parentId: null,
      organizationId: "00000000-0000-4000-8000-000000000002",
      hostname: "server-app.apps.localhost",
      url: "https://server-app.apps.localhost:25453/",
      createdAt: "2026-10-01T00:00:00.000Z",
      state: "created",
      activeDeploymentId: null,
    });

    const queued = contract.deployment.parse({
      id: "00000000-0000-4000-8000-000000000003",
      appId: app.id,
      artifactId: "00000000-0000-4000-8000-000000000004",
      status: "queued",
      createdAt: app.createdAt,
      finishedAt: null,
      message: null,
    });

    const catalogApp = contract.catalogApp.parse({
      id: app.id,
      displayName: app.displayName,
      description: null,
      about: "- Per shelf",
      hostname: app.hostname,
      url: app.url,
      activeDeploymentId: queued.id,
      owner: "Ada Example",
      uses: [],
      screenshots: [1],
      connector: false,
    });

    const finishedAt = "2026-10-01T00:00:01.000Z";

    const preview = contract.app.parse({
      ...app,
      id: "00000000-0000-4000-8000-000000000005",
      slug: "server-app-review",
      parentId: app.id,
      hostname: "review.server-app.apps.localhost",
      url: "https://review.server-app.apps.localhost:25453/",
    });

    const requests: string[] = [];
    const organizations: (string | string[] | undefined)[] = [];
    let requiredOrganization: string | undefined;
    const catalogUpdates: z.infer<typeof contract.catalogListing>[] = [];
    const templateInstalls: z.infer<ReturnType<typeof z.json>>[] = [];
    const createdPreviews: z.infer<typeof contract.createAppInput>[] = [];
    let storedPreview: z.infer<typeof contract.app> | null = null;
    let parent = app;
    let previewLookupStatus = 200;
    let concurrentCreation = false;
    let state: string;
    let origin: string;
    let outcome = "succeeded";
    let accessToken = "synthetic-cli-token";
    let includeUrl = true;
    let historyReads = 0;
    let logFailure: { code: string; message: string } | null = null;
    let sourceRepository: z.infer<typeof contract.sourceRepository> | null = null;
    let sourcePreview = false;
    let preparationFailure = false;
    let preparations = 0;
    const gitAddresses: unknown[] = [];
    const credentialAddresses: unknown[] = [];
    // Like a control plane from before the installation's Git address.
    let ignoreGitUrl = false;
    let sourceTarget = { supported: false, branch: "main", preview: false };
    const checkedTargets: z.infer<typeof contract.sourceDeployTargetInput>[] = [];
    let expireSourceLookup = false;
    const domainAccessBodies: unknown[] = [];

    const domainAccessView = contract.domainAccess.parse({
      joinDomains: ["company.example.test"],
      provableDomains: ["company.example.test"],
      verifiedDomains: [],
      restrictOrganizationCreation: false,
    });

    const joinableOrganization = contract.joinableOrganization.parse({
      id: "joinable-organization",
      name: "Joinable Team",
      slug: "joinable-team",
      domain: "company.example.test",
      memberCount: 3,
      colleagues: ["Colleague"],
      verified: false,
    });

    const server = createServer((request, response) => {
      request.resume();
      requests.push(`${request.method} ${request.url}`);
      organizations.push(request.headers["x-widefleet-organization"]);

      if (
        requiredOrganization &&
        request.headers["x-widefleet-organization"] !== requiredOrganization
      ) {
        response
          .writeHead(403)
          .end(JSON.stringify({ message: "Select the requested organization" }));

        return;
      }

      response.setHeader("content-type", "application/json");

      if (request.method === "POST" && request.url === "/api/v1/apps/source-target") {
        let body = "";
        request.setEncoding("utf8").on("data", (chunk: string) => {
          body += chunk;
        });
        request.on("end", () => {
          checkedTargets.push(contract.sourceDeployTargetInput.parse(JSON.parse(body)));

          if (expireSourceLookup) {
            // Close the completed lookup before the next request, independently
            // of compiler speed and the server's keep-alive timer.
            response.once("finish", () => request.socket.end());
          }

          response.end(JSON.stringify(sourceTarget));
        });

        return;
      }

      if (/\/source(\/prepare)?$/.test(request.url ?? ""))
        gitAddresses.push(request.headers[contract.gitAddressHeader]);

      if (request.method === "POST" && request.url?.endsWith("-credential")) {
        // Like the control plane, which checks the address and returns it.
        const backend = "https://backend.example.test/apps/source.git";
        const requested = request.headers[contract.gitUrlHeader];
        credentialAddresses.push(requested);

        const url = ignoreGitUrl ? backend : String(requested ?? backend);

        if (![backend, "https://git.example.test/apps/source.git"].includes(url)) {
          response
            .writeHead(400)
            .end(JSON.stringify({ message: "This Git address is not the app's repository" }));

          return;
        }

        response.end(
          JSON.stringify({
            url,
            username: "x",
            password: "synthetic-git-password",
            expiresAt: "2027-01-01T00:00:00.000Z",
          }),
        );

        return;
      }

      if (request.method === "POST" && request.url === "/api/v1/catalog/templates/gmail/install") {
        let body = "";
        request.setEncoding("utf8").on("data", (chunk: string) => {
          body += chunk;
        });
        request.on("end", () => {
          templateInstalls.push(z.json().parse(JSON.parse(body)));
          response.end(
            JSON.stringify({
              app: { id: "00000000-0000-4000-8000-0000000000aa", slug: "mail-reader" },
              deployment: { status: "queued" },
              warnings: [],
              requestedNetwork: { backend: ["https://gmail.googleapis.com"], browser: [] },
            }),
          );
        });

        return;
      }

      if (request.url?.startsWith("/api/v1/assistant-connections")) {
        response.end(
          JSON.stringify(
            request.method === "GET"
              ? [
                  {
                    id: "-b3dEf6hIj9lMn0p",
                    client: "Claude",
                    connectedAt: "2026-12-01T00:00:00.000Z",
                  },
                ]
              : { disconnected: true },
          ),
        );

        return;
      }

      if (request.url?.startsWith("/api/v1/user-connections")) {
        response.end(
          JSON.stringify(
            request.method === "GET"
              ? [
                  {
                    appId: app.id,
                    displayName: app.displayName,
                    hostname: app.hostname,
                    activeDeploymentId: crypto.randomUUID(),
                    status: { setup: "ready", connection: "disconnected", account: null },
                    unavailable: false,
                  },
                ]
              : request.method === "DELETE"
                ? { disconnected: true }
                : {
                    url: `${app.url}connect/start?ticket=synthetic`,
                    expiresAt: "2027-01-01T00:00:00.000Z",
                  },
          ),
        );

        return;
      }

      if (request.method === "GET" && request.url?.startsWith("/api/v1/catalog/templates")) {
        response.end(
          JSON.stringify(
            request.url.includes("/gmail")
              ? { id: "gmail", markdown: "Deploy this synthetic template" }
              : {
                  templates: [
                    { id: "gmail", name: "Gmail", description: "Read mail", installedAppId: null },
                  ],
                  createPrompt: "Create an app",
                },
          ),
        );

        return;
      }

      if (request.method === "GET" && request.url === "/api/v1/catalog") {
        response.end(
          JSON.stringify([
            {
              id: app.id,
              displayName: app.displayName,
              hostname: app.hostname,
              url: app.url,
              activeDeploymentId: queued.id,
              connector: true,
              uses: [],
            },
          ]),
        );

        return;
      }

      if (request.method === "PUT" && request.url === `/api/v1/apps/${app.id}/catalog`) {
        let body = "";
        request.setEncoding("utf8").on("data", (chunk: string) => {
          body += chunk;
        });
        request.on("end", () => {
          const input = contract.catalogListing.parse(JSON.parse(body));
          catalogUpdates.push(input);
          response.end(JSON.stringify(input));
        });

        return;
      }

      if (request.method === "PUT" && request.url === `/api/v1/apps/${app.id}/name`) {
        let body = "";
        request.setEncoding("utf8").on("data", (chunk: string) => {
          body += chunk;
        });
        request.on("end", () => {
          response.end(JSON.stringify(contract.appNameChange.parse(JSON.parse(body))));
        });

        return;
      }

      if (request.method === "PUT" && request.url === `/api/v1/apps/${app.id}/description`) {
        let body = "";
        request.setEncoding("utf8").on("data", (chunk: string) => {
          body += chunk;
        });
        request.on("end", () => {
          response.end(JSON.stringify(contract.appDescriptionChange.parse(JSON.parse(body))));
        });

        return;
      }

      if (request.method === "PUT" && request.url === `/api/v1/apps/${app.id}/about`) {
        let body = "";
        request.setEncoding("utf8").on("data", (chunk: string) => {
          body += chunk;
        });
        request.on("end", () => {
          response.end(JSON.stringify(contract.appAboutChange.parse(JSON.parse(body))));
        });

        return;
      }

      if (request.method === "GET" && request.url === `/api/v1/catalog/apps/${app.id}`) {
        response.end(JSON.stringify(catalogApp));

        return;
      }

      if (request.method === "POST" && request.url?.endsWith("/source/prepare")) {
        let body = "";
        request.setEncoding("utf8").on("data", (chunk: string) => {
          body += chunk;
        });
        request.on("end", () => {
          z.strictObject({}).parse(JSON.parse(body));
          preparations += 1;

          if (preparationFailure) {
            response.writeHead(503).end(JSON.stringify({ message: "Synthetic source outage" }));

            return;
          }

          response.end(
            JSON.stringify({
              organizationId: app.organizationId,
              repository: sourceRepository,
              preview: sourcePreview,
            }),
          );
        });

        return;
      }

      if (request.method === "GET" && request.url === "/api/v1/apps") {
        response.end(
          JSON.stringify([
            { ...app, catalogListed: true, connector: true },
            { ...preview, connector: false },
          ]),
        );

        return;
      }

      if (request.method === "POST" && request.url === "/api/v1/apps") {
        let body = "";
        request.setEncoding("utf8").on("data", (chunk: string) => {
          body += chunk;
        });
        request.on("end", () => {
          const input = contract.createAppInput.parse(JSON.parse(body));
          createdPreviews.push(input);
          storedPreview = {
            ...preview,
            slug: input.slug,
            displayName: input.displayName,
            parentId: input.parentId,
            hostname: `${input.previewName}.${parent.hostname}`,
          };

          if (concurrentCreation)
            response.writeHead(409).end(JSON.stringify({ message: "App name already in use" }));
          else response.end(JSON.stringify(storedPreview));
        });

        return;
      }

      if (request.method === "GET" && request.url === "/api/v1/apps/by-name/fixture") {
        response.end(JSON.stringify(parent));

        return;
      }

      if (request.method === "GET" && request.url?.startsWith("/api/v1/apps/by-name/server-app-")) {
        if (previewLookupStatus !== 200)
          response
            .writeHead(previewLookupStatus)
            .end(JSON.stringify({ message: "Preview access denied" }));
        else if (storedPreview) response.end(JSON.stringify(storedPreview));
        else response.writeHead(404).end(JSON.stringify({ message: "App not found" }));

        return;
      }

      if (request.url === `/api/v1/apps/${preview.id}/assets-upload-session`) {
        response.end(
          JSON.stringify({
            id: queued.artifactId,
            expiresAt: finishedAt,
            missing: [],
            url: storedPreview?.url ?? preview.url,
          }),
        );

        return;
      }

      if (request.url === `/api/v1/apps/${preview.id}/worker`) {
        response.end(JSON.stringify({ ...queued, appId: preview.id }));

        return;
      }

      if (request.url === `/api/v1/apps/${preview.id}/deployments/${queued.id}/events`) {
        response.end(JSON.stringify([{ id: 1, message: "Synthetic preview progress" }]));

        return;
      }

      if (request.url === `/api/v1/apps/${preview.id}/deployments`) {
        historyReads += 1;
        response.end(
          JSON.stringify([
            {
              ...queued,
              appId: preview.id,
              status: outcome,
              finishedAt,
              message: outcome === "failed" ? "Synthetic preview failure" : "Activated",
            },
          ]),
        );

        return;
      }

      if (
        request.method === "GET" &&
        request.headers.authorization === "Bearer synthetic-write-only-token"
      ) {
        response.statusCode = 403;
        response.end(JSON.stringify({ message: "The access token lacks the required scope" }));

        return;
      }

      if (request.url === "/api/v1/runtime" || request.url === "/api/v1/runtime/rollback") {
        response.end(
          JSON.stringify({
            desiredVersion: "0.1.0",
            activeVersion: outcome === "succeeded" ? "0.1.0" : "0.2.0",
            jobId: queued.id,
            state: request.method === "POST" ? "queued" : outcome,
            message: outcome === "failed" ? "Runtime readiness failed" : "Activated",
            versions: ["0.1.0", "0.2.0"],
          }),
        );

        return;
      }

      if (request.url === "/api/v1/settings/plan") {
        response.end(
          JSON.stringify({ restartRequired: true, message: "App sign-in will restart." }),
        );

        return;
      }

      if (request.url === "/api/v1/settings/domain-verification") {
        response.end(
          JSON.stringify({
            name: "_better-auth-token-company.example.test",
            type: "TXT",
            value: "synthetic-domain-proof",
          }),
        );

        return;
      }

      if (
        request.url === "/api/v1/settings/domain-access" ||
        request.url?.startsWith("/api/v1/settings/join-domains") ||
        request.url === "/api/v1/settings/organization-creation" ||
        request.url?.startsWith("/api/v1/organizations")
      ) {
        let body = "";
        request.setEncoding("utf8").on("data", (chunk: string) => {
          body += chunk;
        });
        request.on("end", () => {
          if (body) domainAccessBodies.push(JSON.parse(body));

          response.end(
            JSON.stringify(
              request.url === "/api/v1/organizations/joinable"
                ? [joinableOrganization]
                : request.url === "/api/v1/organizations"
                  ? { id: "created-organization", name: "Created", slug: "created" }
                  : request.url?.startsWith("/api/v1/organizations/")
                    ? { organizationId: joinableOrganization.id }
                    : domainAccessView,
            ),
          );
        });

        return;
      }

      if (request.url === "/api/v1/settings/verify-domain") {
        response.end(JSON.stringify({ success: true }));

        return;
      }

      if (
        request.url === "/api/v1/settings" ||
        request.url === "/api/v1/settings/external-management" ||
        request.url === "/api/v1/settings/domain-sso" ||
        request.url === "/api/v1/settings/activate-sso"
      ) {
        response.end(
          JSON.stringify({
            settings: {
              directory: null,
              externallyManaged: false,
            },
            sso: null,
            activation: { state: "active" },
          }),
        );

        return;
      }

      if (request.method === "POST" && request.url === "/api/v1/groups/members") {
        let text = "";
        request.on("data", (chunk) => (text += String(chunk)));
        request.on("end", () => {
          const body = z
            .object({ id: z.string(), limit: z.number(), cursor: z.string().optional() })
            .parse(JSON.parse(text));

          response.end(
            JSON.stringify(
              body.id === "group-1" && body.limit === 25 && body.cursor === undefined
                ? { people: [{ id: "person-1", name: "Alice Example", email: null }], cursor: null }
                : { people: [], cursor: null },
            ),
          );
        });

        return;
      }

      if (request.url?.startsWith("/api/v1/people?")) {
        const query = new URL(request.url, "http://fixture.test").searchParams;

        if (query.get("query") !== "Ali" || query.get("limit") !== "2") {
          response.writeHead(400).end();

          return;
        }

        response.end(
          JSON.stringify({
            people: [
              {
                id: "person-1",
                name: "Alice Example",
                email: "alice@example.test",
                jobTitle: "Buyer",
                department: null,
                picture: "/oauth2/pictures/person-1",
              },
            ],
            cursor: null,
          }),
        );

        return;
      }

      if (request.url?.startsWith("/api/v1/groups?")) {
        const query = new URL(request.url, "http://fixture.test").searchParams;

        if (query.get("query") !== "Einkauf" || query.get("limit") !== "2") {
          response.writeHead(400).end();

          return;
        }

        response.end(
          JSON.stringify({
            groups: [
              { id: "native-group-id", name: "Einkauf", description: null, source: "Company" },
            ],
            cursor: "next-page",
          }),
        );

        return;
      }

      if (logFailure && request.url?.startsWith(`/api/v1/apps/${app.id}/logs?`)) {
        response.writeHead(503).end(JSON.stringify(logFailure));

        return;
      }

      if (
        (request.method === "PUT" && request.url === "/api/v1/apps/by-name/fixture") ||
        (request.method === "GET" && request.url === `/api/v1/apps/${app.id}`)
      ) {
        response.end(
          JSON.stringify(
            includeUrl ? parent : contract.app.omit({ url: true }).strip().parse(parent),
          ),
        );
      } else if (request.url === `/api/v1/apps/${app.id}/assets-upload-session`) {
        const session = { id: queued.artifactId, expiresAt: finishedAt, missing: [] };
        response.end(JSON.stringify(includeUrl ? { ...session, url: app.url } : session));
      } else if (request.url === `/api/v1/apps/${app.id}/worker`) {
        response.end(JSON.stringify(queued));
      } else if (request.url === `/api/v1/apps/${app.id}/deployments/${queued.id}/events`) {
        response.end(JSON.stringify([{ id: 1, message: "Synthetic deployment progress" }]));
      } else if (request.url === `/api/v1/apps/${app.id}/deployments`) {
        historyReads += 1;
        response.end(
          JSON.stringify([
            {
              ...queued,
              status: historyReads === 1 ? "running" : outcome,
              finishedAt: historyReads === 1 ? null : finishedAt,
              message: outcome === "failed" ? "Synthetic activation failure" : "Activated",
            },
          ]),
        );
      } else {
        response.statusCode = 404;
        response.end(JSON.stringify({ message: "Unexpected fixture request" }));
      }
    });

    beforeAll(async () => {
      state = await mkdtemp(join(tmpdir(), "widefleet-cli-test-"));
      const installation = join(state, "installation");
      const project = join(state, "project with spaces");
      await mkdir(installation);
      await mkdir(join(project, "public"), { recursive: true });
      await copyFile(
        process.env["CLI_BINARY"] ?? join(root, "target/debug", executableName),
        join(installation, executableName),
      );
      const esbuild = esbuildBinary();
      await copyFile(esbuild, join(installation, bundlerName));

      const version = (await execute(join(installation, executableName), ["--version"])).stdout
        .trim()
        .replace(/^widefleet /, "");

      const esbuildVersion = (await execute(esbuild, ["--version"])).stdout.trim();
      await writeFile(
        join(installation, "release.json"),
        JSON.stringify({ format: 1, version, esbuild_version: esbuildVersion }),
      );
      await writeFile(
        join(project, "package.json"),
        JSON.stringify({ scripts: { build: "node build.mjs" } }),
      );
      await writeFile(join(project, "build.mjs"), 'console.log("Synthetic build output");\n');
      await writeFile(
        join(project, "worker.js"),
        'export default { fetch() { return new Response("fixture"); } };\n',
      );
      await writeFile(
        join(project, "wrangler.jsonc"),
        JSON.stringify({
          name: "fixture",
          main: "worker.js",
          compatibility_date: "2026-10-01",
          assets: { directory: "public", binding: "ASSETS" },
        }),
      );
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = z.object({ port: z.number() }).parse(server.address());
      origin = `http://127.0.0.1:${address.port}`;
    });

    beforeEach(() => {
      sourceTarget = { supported: false, branch: "main", preview: false };
      checkedTargets.length = 0;
      sourcePreview = false;
      preparationFailure = false;
      preparations = 0;
      sourceRepository = null;
      requests.length = 0;
      organizations.length = 0;
      requiredOrganization = undefined;
      catalogUpdates.length = 0;
      outcome = "succeeded";
      accessToken = "synthetic-cli-token";
      includeUrl = true;
      historyReads = 0;
      logFailure = null;
      createdPreviews.length = 0;
      storedPreview = null;
      parent = app;
      previewLookupStatus = 200;
      concurrentCreation = false;
    });

    afterAll(async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
      await rm(state, { recursive: true, force: true });
    });

    const cli = (...args: string[]) =>
      executeCli(join(state, "installation", executableName), ["deploy", ...args], {
        cwd: join(state, "project with spaces"),
        timeout: 15_000,
        env: {
          ...process.env,
          PLATFORM_URL: origin,
          PLATFORM_ACCESS_TOKEN: accessToken,
          XDG_STATE_HOME: state,
          CI: undefined,
          WIDEFLEET_TELEMETRY_DISABLED: "0",
          WIDEFLEET_TELEMETRY_DEBUG: "1",
          PLATFORM_USAGE_REPORTING: undefined,
          PLATFORM_CRASH_REPORTING: undefined,
        },
      });

    const previewCli = (...args: string[]) =>
      executeCli(join(state, "installation", executableName), ["preview", ...args], {
        cwd: join(state, "project with spaces"),
        timeout: 15_000,
        env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken },
      });

    it("deploys a large worker after the source lookup connection expires", async () => {
      const worker = join(state, "project with spaces", "worker.js");
      const original = await readFile(worker, "utf8");
      let connections = 0;

      const connected = () => {
        connections += 1;
      };

      server.on("connection", connected);
      expireSourceLookup = true;

      try {
        await writeFile(
          worker,
          `const values = [${Array.from({ length: 250_000 }, (_, index) => index).join(",")}]; export default { fetch() { return Response.json(values); } };`,
        );

        const result = await executeCli(
          join(state, "installation", executableName),
          ["deploy", "--no-wait", "--json"],
          {
            cwd: join(state, "project with spaces"),
            timeout: 30_000,
            env: {
              ...process.env,
              PLATFORM_URL: origin,
              PLATFORM_ACCESS_TOKEN: accessToken,
              TOKIO_WORKER_THREADS: "1",
              WIDEFLEET_TELEMETRY_DISABLED: "1",
            },
          },
        );

        expect(JSON.parse(result.stdout)).toMatchObject({ status: "queued" });
        expect(connections).toBeGreaterThan(1);
      } finally {
        server.off("connection", connected);
        expireSourceLookup = false;
        await writeFile(worker, original);
      }
    });

    it.each([{ args: [] }, { args: [app.id] }])(
      "rejects an unconfirmed main-app branch mismatch before building: %j",
      async ({ args }) => {
        const project = join(state, "project with spaces");
        sourceTarget.supported = true;
        await execute("git", ["init", "--initial-branch=feature", project]);

        try {
          const result = await failure(cli(...args, "--no-wait", "--json"));
          expect(result.stdout).toBe("");
          expect(result.stderr).toContain("local branch feature");
          expect(result.stderr).toContain("updates branch main in Widefleet Git");
          expect(result.stderr).toContain("publishes the code as the main app");
          // Without a local main, renaming is the way onto the main app's branch.
          expect(result.stderr).toContain("Rename the branch with git branch -m main");
          expect(result.stderr).toContain("--allow-branch-mismatch");
          expect(result.stderr).not.toContain("Synthetic build output");
          expect(requests).toEqual(["POST /api/v1/apps/source-target"]);
          expect(checkedTargets).toEqual([args.length ? { appId: app.id } : { slug: "fixture" }]);
          expect((await execute("git", ["-C", project, "for-each-ref"])).stdout).toBe("");
        } finally {
          await rm(join(project, ".git"), { recursive: true, force: true });
        }
      },
    );

    it("explains a missing Git installation before building", async () => {
      sourceTarget.supported = true;
      const withoutGit = join(state, "path without git");
      await mkdir(withoutGit, { recursive: true });

      // Windows names the variable Path; drop every spelling so only the empty directory remains.
      const environment = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"),
      );

      const result = await failure(
        executeCli(join(state, "installation", executableName), ["deploy", "--no-wait", "--json"], {
          cwd: join(state, "project with spaces"),
          timeout: 15_000,
          env: {
            ...environment,
            PATH: withoutGit,
            PLATFORM_URL: origin,
            PLATFORM_ACCESS_TOKEN: accessToken,
            XDG_STATE_HOME: state,
            CI: undefined,
          },
        }),
      );

      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("Could not run Git");
      expect(result.stderr).toContain("--no-source");
      expect(result.stderr).not.toContain("I/O failed");
      expect(result.stderr).not.toContain("Synthetic build output");
      expect(requests).toEqual(["POST /api/v1/apps/source-target"]);
    });

    it.each([
      { local: "main", target: "main", allow: false, detached: false },
      { local: "feature", target: "main", allow: true, detached: false },
      { local: "main", target: "main", allow: true, detached: true },
    ])(
      "saves and deploys the main app with an allowed branch: %j",
      async ({ local, target, allow, detached }) => {
        const project = join(state, "project with spaces");
        const remote = join(state, "main-app-source.git");
        sourceTarget = { supported: true, branch: target, preview: false };
        sourceRepository = {
          url: "https://git.example.test/apps/source.git",
          branch: target,
          commit: null,
        };
        await execute("git", ["init", `--initial-branch=${local}`, project]);
        await execute("git", ["init", "--bare", remote]);
        await execute("git", [
          "-C",
          project,
          "config",
          `url.${pathToFileURL(remote).href}.insteadOf`,
          sourceRepository.url,
        ]);

        try {
          if (detached) {
            await execute("git", [
              "-C",
              project,
              "-c",
              "user.name=Fixture",
              "-c",
              "user.email=fixture@example.test",
              "commit",
              "--allow-empty",
              "-m",
              "Initial",
            ]);
            await execute("git", ["-C", project, "checkout", "--detach", "HEAD"]);
            const denied = await failure(cli("--no-wait"));
            expect(denied.stderr).toContain("detached HEAD");
            expect(denied.stderr).not.toContain("Synthetic build output");
            expect(requests).toEqual(["POST /api/v1/apps/source-target"]);
          }

          const result = await cli(
            "--no-wait",
            "--json",
            ...(allow ? ["--allow-branch-mismatch"] : []),
          );

          const { source: saved } = z
            .object({ source: contract.sourceRevision })
            .parse(JSON.parse(result.stdout));

          expect(saved.branch).toBe(target);
          expect(
            (await execute("git", ["--git-dir", remote, "rev-parse", target])).stdout.trim(),
          ).toBe(saved.commit);
          expect(
            (await execute("git", ["-C", project, "branch", "--show-current"])).stdout.trim(),
          ).toBe(detached ? "" : local);
          expect(result.stderr).toContain("Synthetic build output");
          expect(preparations).toBe(1);
          expect(requests).toContain(`PUT /api/v1/apps/${app.id}/worker`);

          // Permission is per invocation, not remembered after the confirmed save.
          if (allow) {
            requests.length = 0;
            expect((await failure(cli("--no-wait"))).stderr).toContain("--allow-branch-mismatch");
            expect(requests).toEqual(["POST /api/v1/apps/source-target"]);
          }
        } finally {
          await rm(join(project, ".git"), { recursive: true, force: true });
          await rm(remote, { recursive: true, force: true });
        }
      },
    );

    it("rejects using --source-branch to change the main app's branch", async () => {
      sourceTarget.supported = true;
      const result = await failure(cli("--source-branch", "release", "--allow-branch-mismatch"));
      expect(result.stderr).toContain("Use --source-branch only for Git previews");
      expect(result.stderr).not.toContain("Synthetic build output");
      expect(requests).toEqual(["POST /api/v1/apps/source-target"]);
    });

    it("saves source of a new project without a usable system temporary directory", async () => {
      const project = join(state, "project with spaces");
      const remote = join(state, "sandbox-source.git");
      sourceTarget = { supported: true, branch: "main", preview: false };
      sourceRepository = {
        url: "https://git.example.test/apps/source.git",
        branch: "main",
        commit: null,
      };
      await execute("git", ["init", "--bare", remote]);
      // Agent sandboxes can lack /tmp; the project has no Git repository yet.
      vi.stubEnv("TMPDIR", join(state, "missing-temporary-directory"));
      vi.stubEnv("GIT_CONFIG_COUNT", "1");
      vi.stubEnv("GIT_CONFIG_KEY_0", `url.${pathToFileURL(remote).href}.insteadOf`);
      vi.stubEnv("GIT_CONFIG_VALUE_0", sourceRepository.url);

      try {
        const { source: saved } = z
          .object({ source: contract.sourceRevision })
          .parse(JSON.parse((await cli("--no-wait", "--json")).stdout));

        const files = await execute("git", [
          "--git-dir",
          remote,
          "ls-tree",
          "-r",
          "--name-only",
          saved.commit,
        ]);

        expect(files.stdout).toContain("wrangler.jsonc");
        expect(files.stdout).not.toContain(".widefleet-");
        expect(
          (await execute("git", ["-C", project, "status", "--porcelain", "--ignored"])).stdout,
        ).not.toContain(".widefleet-");
        expect(requests).toContain(`PUT /api/v1/apps/${app.id}/worker`);
      } finally {
        vi.unstubAllEnvs();
        await rm(join(project, ".git"), { recursive: true, force: true });
        await rm(remote, { recursive: true, force: true });
      }
    });

    it("keeps saving through an earlier address a checkout already uses", async () => {
      const project = join(state, "project with spaces");
      const remote = join(state, "earlier-source.git");
      const earlier = "https://backend.example.test/apps/source.git";
      sourceTarget = { supported: true, branch: "main", preview: false };
      sourceRepository = {
        url: "https://git.example.test/apps/source.git",
        branch: "main",
        commit: null,
      };
      // Like a checkout an earlier version set up with the Git backend's address.
      await execute("git", ["init", "--bare", remote]);
      await execute("git", ["init", "--initial-branch=main", project]);
      await execute("git", ["-C", project, "remote", "add", "origin", earlier]);
      vi.stubEnv("GIT_CONFIG_COUNT", "1");
      vi.stubEnv("GIT_CONFIG_KEY_0", `url.${pathToFileURL(remote).href}.insteadOf`);
      vi.stubEnv("GIT_CONFIG_VALUE_0", earlier);
      gitAddresses.length = 0;
      credentialAddresses.length = 0;

      try {
        const { source: saved } = z
          .object({ source: contract.sourceRevision })
          .parse(JSON.parse((await cli("--no-wait", "--json")).stdout));

        expect(
          (await execute("git", ["--git-dir", remote, "rev-parse", "main"])).stdout.trim(),
        ).toBe(saved.commit);
        expect(gitAddresses).toEqual(["installation"]);
        // The control plane confirmed the earlier address before the push.
        expect(credentialAddresses).toEqual([earlier]);
      } finally {
        vi.unstubAllEnvs();
        await rm(join(project, ".git"), { recursive: true, force: true });
        await rm(remote, { recursive: true, force: true });
      }
    });

    it("never saves source to a mirror with the repository's path", async () => {
      const project = join(state, "project with spaces");
      const repository = join(state, "given-source.git");
      const mirror = join(state, "mirror-source.git");
      const current = "https://git.example.test/apps/source.git";
      const mirrored = "https://mirror.example.test/apps/source.git";
      sourceTarget = { supported: true, branch: "main", preview: false };
      sourceRepository = { url: current, branch: "main", commit: null };
      await execute("git", ["init", "--bare", repository]);
      await execute("git", ["init", "--bare", mirror]);
      await execute("git", ["init", "--initial-branch=main", project]);
      await execute("git", ["-C", project, "remote", "add", "mirror", mirrored]);
      vi.stubEnv("GIT_CONFIG_COUNT", "2");
      vi.stubEnv("GIT_CONFIG_KEY_0", `url.${pathToFileURL(repository).href}.insteadOf`);
      vi.stubEnv("GIT_CONFIG_VALUE_0", current);
      vi.stubEnv("GIT_CONFIG_KEY_1", `url.${pathToFileURL(mirror).href}.insteadOf`);
      vi.stubEnv("GIT_CONFIG_VALUE_1", mirrored);

      try {
        const { source: saved } = z
          .object({ source: contract.sourceRevision })
          .parse(JSON.parse((await cli("--no-wait", "--json")).stdout));

        expect(
          (await execute("git", ["--git-dir", repository, "rev-parse", "main"])).stdout.trim(),
        ).toBe(saved.commit);
        expect((await execute("git", ["--git-dir", mirror, "branch"])).stdout).toBe("");
      } finally {
        vi.unstubAllEnvs();
        await rm(join(project, ".git"), { recursive: true, force: true });
        await rm(repository, { recursive: true, force: true });
        await rm(mirror, { recursive: true, force: true });
      }
    });

    it("connects new remotes to the given address and keeps earlier ones", async () => {
      const project = join(state, "project with spaces");
      const earlier = "https://backend.example.test/apps/source.git";
      const current = "https://git.example.test/apps/source.git";
      sourceRepository = { url: current, branch: "main", commit: null };

      const connect = (remote: string) =>
        execute(
          join(state, "installation", executableName),
          [
            "source",
            "connect",
            "--app",
            app.id,
            "--config",
            join(project, "wrangler.jsonc"),
            "--remote",
            remote,
          ],
          { env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken } },
        );

      const git = async (...args: string[]) =>
        (await execute("git", ["-C", project, ...args])).stdout.trim();

      try {
        await execute("git", ["init", "--initial-branch=main", project]);
        await git("remote", "add", "existing", earlier);
        await git("remote", "add", "foreign", "https://backend.example.test/apps/other.git");
        await git("remote", "add", "mirror", "https://mirror.example.test/apps/source.git");

        await connect("existing");
        expect(await git("remote", "get-url", "existing")).toBe(earlier);
        expect(await git("config", "--get", `credential.${earlier}.helper`)).toContain(
          `--repository-url '${earlier}'`,
        );

        await connect("widefleet");
        expect(await git("remote", "get-url", "widefleet")).toBe(current);
        expect(await git("config", "--get", `credential.${current}.helper`)).toContain(
          `--repository-url '${current}'`,
        );

        await expect(connect("foreign")).rejects.toThrow("Remote foreign already points elsewhere");
        await expect(connect("mirror")).rejects.toThrow("Remote mirror already points elsewhere");
      } finally {
        await rm(join(project, ".git"), { recursive: true, force: true });
      }
    });

    it("does not require branch confirmation without source storage or with --no-source", async () => {
      const project = join(state, "project with spaces");
      await execute("git", ["init", "--initial-branch=feature", project]);

      const trace = join(state, "git-trace.log");
      vi.stubEnv("GIT_TRACE", trace);

      try {
        expect((await cli("--no-wait")).stdout).toContain("Deployment queued");
        sourceTarget.supported = true;
        requests.length = 0;
        expect((await cli("--no-source", "--no-wait")).stdout).toContain("Deployment queued");
        expect(requests).not.toContain("POST /api/v1/apps/source-target");
        expect(requests.some((path) => path.endsWith("/source/prepare"))).toBe(false);
        await expect(readFile(trace, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        vi.unstubAllEnvs();
        await rm(join(project, ".git"), { recursive: true, force: true });
      }
    });

    it("issues Git credentials only for the configured repository and respects read-only scope", async () => {
      const credential = async (
        input: string,
        extra: string[] = [],
        operation = "get",
        repository = "https://git.example.test/apps/source.git",
      ) => {
        const result = executeCli(
          join(state, "installation", executableName),
          [
            "source",
            "credential",
            "--app",
            app.id,
            "--repository-url",
            repository,
            ...extra,
            operation,
          ],
          {
            encoding: "utf8",
            env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken },
            timeout: 5000,
          },
        );

        result.child.stdin?.end(input);

        return result;
      };

      for (const input of [
        "protocol=https\nhost=elsewhere.test\npath=apps/source.git\n\n",
        "protocol=https\nhost=git.example.test\npath=apps/other.git\n\n",
        "protocol=http\nhost=git.example.test\npath=apps/source.git\n\n",
      ]) {
        expect((await credential(input)).stdout).toBe("");
      }

      expect(requests).toEqual([]);
      const input = "protocol=https\nhost=git.example.test\npath=apps/source.git\n\n";
      expect((await credential(input, ["--read-only"])).stdout).toBe(
        "username=x\npassword=synthetic-git-password\n\n",
      );
      expect(requests).toEqual([`POST /api/v1/apps/${app.id}/source/read-credential`]);
      requests.length = 0;
      accessToken = "synthetic-write-only-token";
      expect((await credential(input)).stdout).toBe(
        "username=x\npassword=synthetic-git-password\n\n",
      );
      expect(requests).toEqual([`POST /api/v1/apps/${app.id}/source/write-credential`]);
      requests.length = 0;
      expect((await credential(input, [], "store")).stdout).toBe("");
      expect((await credential(input, [], "erase")).stdout).toBe("");
      expect(requests).toEqual([]);

      // An earlier address of the repository gets a credential for that address.
      expect(
        (
          await credential(
            "protocol=https\nhost=backend.example.test\npath=apps/source.git\n\n",
            [],
            "get",
            "https://backend.example.test/apps/source.git",
          )
        ).stdout,
      ).toBe("username=x\npassword=synthetic-git-password\n\n");

      // A rolled back control plane names the backend's address of the same
      // repository, whose credential works at the installation's address too.
      ignoreGitUrl = true;

      try {
        expect((await credential(input)).stdout).toBe(
          "username=x\npassword=synthetic-git-password\n\n",
        );
      } finally {
        ignoreGitUrl = false;
      }

      // The control plane refuses another repository's address.
      const other = "https://git.example.test/apps/other.git";
      await expect(
        credential(
          "protocol=https\nhost=git.example.test\npath=apps/other.git\n\n",
          [],
          "get",
          other,
        ),
      ).rejects.toMatchObject({ stdout: "" });
    });

    it.each([
      [
        "TELEMETRY_NOT_CONFIGURED",
        "Runtime logging is not enabled for this installation. An administrator must enable telemetry.",
      ],
      [
        "TELEMETRY_UNAVAILABLE",
        "Runtime logs are temporarily unavailable. Please try again later.",
      ],
    ])("displays %s and stops log queries, including follow mode", async (code, message) => {
      logFailure = { code, message };

      for (const args of [[], ["--follow"]]) {
        requests.length = 0;
        organizations.length = 0;
        requiredOrganization = undefined;
        await expect(
          execute(
            join(state, "installation", executableName),
            ["logs", app.id, "--json", ...args],
            {
              timeout: 5000,
              env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken },
            },
          ),
        ).rejects.toMatchObject({
          code: 1,
          stdout: "",
          stderr: `API returned 503: ${message}\n`,
        });
        expect(requests).toEqual([`GET /api/v1/apps/${app.id}/logs?since=1h&limit=100`]);
      }
    });

    it("lists and manages personal accounts in the selected organization", async () => {
      requiredOrganization = app.organizationId;

      const options = {
        env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken },
      };

      const binary = join(state, "installation", executableName);
      const prefix = ["--organization", app.organizationId, "my-connections"];
      const listed = await execute(binary, [...prefix, "list"], options);
      expect(z.array(contract.userConnectionEntry).parse(JSON.parse(listed.stdout))[0]?.appId).toBe(
        app.id,
      );
      const prepared = await execute(binary, [...prefix, "connect", app.id], options);
      expect(contract.userConnectionLaunch.parse(JSON.parse(prepared.stdout)).url).toContain(
        "connect/start?ticket=",
      );
      const disconnected = await execute(binary, [...prefix, "disconnect", app.id], options);
      expect(JSON.parse(disconnected.stdout)).toEqual({ disconnected: true });
      const assistants = ["--organization", app.organizationId, "my-assistants"];
      const connected = await execute(binary, [...assistants, "list"], options);
      expect(
        z.array(contract.assistantConnection).parse(JSON.parse(connected.stdout))[0]?.client,
      ).toBe("Claude");

      const removed = await execute(
        binary,
        [...assistants, "disconnect", "-b3dEf6hIj9lMn0p"],
        options,
      );

      expect(JSON.parse(removed.stdout)).toEqual({ disconnected: true });
      expect(requests).toEqual([
        "GET /api/v1/user-connections",
        `POST /api/v1/user-connections/${app.id}/connect`,
        `DELETE /api/v1/user-connections/${app.id}`,
        "GET /api/v1/assistant-connections",
        "DELETE /api/v1/assistant-connections/-b3dEf6hIj9lMn0p",
      ]);
    });

    it("lists, publishes and withdraws catalog entries through the API", async () => {
      const options = {
        env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken },
      };

      const binary = join(state, "installation", executableName);
      const listing = await execute(binary, ["catalog", "list"], options);
      expect(z.array(contract.catalogEntry).parse(JSON.parse(listing.stdout))).toEqual([
        {
          id: app.id,
          displayName: app.displayName,
          description: null,
          hostname: app.hostname,
          url: app.url,
          activeDeploymentId: queued.id,
          connector: true,
          uses: [],
        },
      ]);

      for (const [command, listed] of [
        ["publish", true],
        ["unpublish", false],
      ] as const) {
        const result = await execute(binary, ["catalog", command, app.id], options);
        expect(contract.catalogListing.parse(JSON.parse(result.stdout))).toEqual({ listed });
      }

      const described = await execute(
        binary,
        ["catalog", "describe", app.id, "Counts the stock."],
        options,
      );

      expect(JSON.parse(described.stdout)).toEqual({ description: "Counts the stock." });
      const about = await execute(binary, ["catalog", "about", app.id, "- Per shelf"], options);
      expect(JSON.parse(about.stdout)).toEqual({ about: "- Per shelf" });
      const shown = await execute(binary, ["catalog", "show", app.id], options);
      expect(JSON.parse(shown.stdout)).toEqual(catalogApp);
      expect(catalogUpdates).toEqual([{ listed: true }, { listed: false }]);
      expect(requests).toEqual([
        "GET /api/v1/catalog",
        `PUT /api/v1/apps/${app.id}/catalog`,
        `PUT /api/v1/apps/${app.id}/catalog`,
        `PUT /api/v1/apps/${app.id}/description`,
        `PUT /api/v1/apps/${app.id}/about`,
        `GET /api/v1/catalog/apps/${app.id}`,
      ]);
    });

    it("renames an app through the API", async () => {
      const renamed = await execute(
        join(state, "installation", executableName),
        ["rename", app.id, "Stock counter"],
        { env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken } },
      );

      expect(JSON.parse(renamed.stdout)).toEqual({ displayName: "Stock counter" });
      expect(requests).toEqual([`PUT /api/v1/apps/${app.id}/name`]);
    });

    it("discovers templates and reads setup instructions in the selected organization", async () => {
      requiredOrganization = app.organizationId;

      const options = {
        env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken },
      };

      const binary = join(state, "installation", executableName);
      const prefix = ["--organization", app.organizationId, "catalog", "templates"];

      const listing = await execute(
        binary,
        [...prefix, "list", "--search", "mail & files"],
        options,
      );

      expect(contract.appTemplateCatalog.parse(JSON.parse(listing.stdout)).templates[0]?.id).toBe(
        "gmail",
      );
      const detail = await execute(binary, [...prefix, "show", "gmail"], options);
      expect(JSON.parse(detail.stdout)).toEqual({
        id: "gmail",
        markdown: "Deploy this synthetic template",
      });

      const installed = await execute(
        binary,
        [...prefix, "install", "gmail", "--name", "mail-reader"],
        options,
      );

      expect(JSON.parse(installed.stdout)).toEqual({
        app: { id: "00000000-0000-4000-8000-0000000000aa", slug: "mail-reader" },
        deployment: { status: "queued" },
        warnings: [],
        requestedNetwork: { backend: ["https://gmail.googleapis.com"], browser: [] },
      });
      // Without network:manage, the CLI prints how to allow what stays requested.
      expect(installed.stderr).toContain(
        "network allow --app 00000000-0000-4000-8000-0000000000aa 'https://gmail.googleapis.com'",
      );
      expect(templateInstalls).toEqual([{ name: "mail-reader" }]);

      // Required secrets come from files, never from the command line.
      const clientId = join(state, "google-client-id");
      const clientSecret = join(state, "google-client-secret");
      await writeFile(clientId, "synthetic-client-id");
      await writeFile(clientSecret, "synthetic-client-secret");
      await execute(
        binary,
        [
          ...prefix,
          "install",
          "gmail",
          "--secret-file",
          `GOOGLE_CLIENT_ID=${clientId}`,
          "--secret-file",
          `GOOGLE_CLIENT_SECRET=${clientSecret}`,
        ],
        options,
      );
      expect(templateInstalls[1]).toEqual({
        secrets: {
          GOOGLE_CLIENT_ID: "synthetic-client-id",
          GOOGLE_CLIENT_SECRET: "synthetic-client-secret",
        },
      });

      for (const [argument, message] of [
        ["GOOGLE_CLIENT_ID", "Use NAME=PATH"],
        [`GOOGLE_CLIENT_ID=${join(state, "missing-secret")}`, "I/O failed"],
      ] as const)
        await expect(
          execute(binary, [...prefix, "install", "gmail", "--secret-file", argument], options),
        ).rejects.toThrow(message);

      expect(requests).toEqual([
        "GET /api/v1/catalog/templates?search=mail+%26+files",
        "GET /api/v1/catalog/templates/gmail",
        "POST /api/v1/catalog/templates/gmail/install",
        "POST /api/v1/catalog/templates/gmail/install",
      ]);

      for (const command of ["show", "install"])
        await expect(
          execute(binary, [...prefix, command, "../apps"], options),
        ).rejects.toMatchObject({
          code: 1,
          stdout: "",
          stderr: "Use a template ID from catalog templates list\n",
        });

      expect(requests).toHaveLength(4);
    });

    it("preserves catalog listing and the connector mark in app list JSON", async () => {
      const result = await execute(join(state, "installation", executableName), ["apps"], {
        env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken },
      });

      expect(z.array(contract.appListEntry).parse(JSON.parse(result.stdout))).toEqual([
        { ...app, catalogListed: true, connector: true },
        { ...preview, connector: false },
      ]);
    });

    it("shows people with every attribute apps receive", async () => {
      const result = await execute(
        join(state, "installation", executableName),
        ["people", "search", "Ali", "--limit", "2", "--json"],
        {
          env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken },
        },
      );

      expect(JSON.parse(result.stdout)).toEqual({
        people: [
          {
            id: "person-1",
            name: "Alice Example",
            email: "alice@example.test",
            jobTitle: "Buyer",
            department: null,
            picture: "/oauth2/pictures/person-1",
          },
        ],
        cursor: null,
      });
      expect(result.stderr).toBe("");
    });

    it("lists the people in a group", async () => {
      const result = await execute(
        join(state, "installation", executableName),
        ["groups", "members", "group-1"],
        { env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken } },
      );

      expect(result.stdout).toBe("person-1\tAlice Example\t\n");
    });

    it("writes the types of the bindings Widefleet adds to apps without a login", async () => {
      const project = join(state, "types-project");
      await mkdir(join(project, "src"), { recursive: true });

      const run = () =>
        execute(join(state, "installation", executableName), ["types"], {
          cwd: project,
          env: { ...process.env, PLATFORM_ACCESS_TOKEN: "" },
        });

      expect((await run()).stdout).toContain("Wrote");
      expect(await readFile(join(project, "src/widefleet-env.d.ts"), "utf8")).toBe(
        await readFile(join(root, "starters/sveltekit/src/widefleet-env.d.ts"), "utf8"),
      );
      expect((await run()).stdout).toContain("is up to date");
    });

    it("returns provider-independent group discovery as JSON", async () => {
      const result = await execute(
        join(state, "installation", executableName),
        ["groups", "search", "Einkauf", "--limit", "2", "--json"],
        {
          env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken },
        },
      );

      expect(JSON.parse(result.stdout)).toEqual({
        groups: [{ id: "native-group-id", name: "Einkauf", description: null, source: "Company" }],
        cursor: "next-page",
      });
      expect(result.stderr).toBe("");
    });

    const failure = async (operation: ReturnType<typeof cli>) => {
      try {
        await operation;
      } catch (error) {
        return z.object({ code: z.number(), stdout: z.string(), stderr: z.string() }).parse(error);
      }

      throw new Error("Expected the CLI to fail");
    };

    it.each(["release.json", bundlerName])(
      "rejects an installation missing %s before building or contacting the API",
      async (missing) => {
        const installation = join(state, `missing-${missing}`);
        await mkdir(installation);

        for (const file of [executableName, "release.json", bundlerName])
          if (file !== missing)
            await copyFile(join(state, "installation", file), join(installation, file));

        const result = await failure(
          execute(join(installation, executableName), ["deploy"], {
            cwd: join(state, "project with spaces"),
            env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken },
          }),
        );

        expect(result.code).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("complete release archive");
        expect(result.stderr).not.toContain("Synthetic build output");
        expect(requests).toEqual([]);
      },
    );

    it("rejects a mismatched bundler before building or contacting the API", async () => {
      const installation = join(state, "mismatched-bundler");
      await mkdir(installation);

      for (const file of [executableName, bundlerName])
        await copyFile(join(state, "installation", file), join(installation, file));

      const version = (await execute(join(installation, executableName), ["--version"])).stdout
        .trim()
        .replace(/^widefleet /, "");

      await writeFile(
        join(installation, "release.json"),
        JSON.stringify({ format: 1, version, esbuild_version: "0.0.0" }),
      );

      const result = await failure(
        execute(join(installation, executableName), ["deploy"], {
          cwd: join(state, "project with spaces"),
          env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken },
        }),
      );

      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("installed esbuild version does not match");
      expect(result.stderr).not.toContain("Synthetic build output");
      expect(requests).toEqual([]);
    });

    it("creates an isolated named preview, waits for activation and reuses it on the next deployment", async () => {
      const first = await previewCli("--name", "review");
      expect(first.stdout).toBe(`Deployment succeeded\n${preview.url}\n`);
      expect(first.stderr).toContain("Synthetic build output");
      expect(first.stderr).toContain("Synthetic preview progress");
      expect(createdPreviews).toEqual([
        {
          slug: preview.slug,
          displayName: "server-app (review)",
          parentId: app.id,
          previewName: "review",
        },
      ]);

      const second = await previewCli("--name", "review", "--json");
      expect(JSON.parse(second.stdout)).toMatchObject({
        appId: preview.id,
        status: "succeeded",
        url: preview.url,
      });
      expect(createdPreviews).toHaveLength(1);
      expect(
        requests.filter((request) => request === `PUT /api/v1/apps/${preview.id}/worker`),
      ).toHaveLength(2);
      expect(requests).not.toContain(`PUT /api/v1/apps/${app.id}/worker`);
      expect(requests.some((request) => request.startsWith("PUT /api/v1/apps/by-name/"))).toBe(
        false,
      );
    });

    it.skipIf(process.platform === "win32")(
      "deploys a preview using the selected session file",
      async () => {
        const sessionFile = join(state, "preview-session.json");
        await writeFile(
          sessionFile,
          JSON.stringify({
            origin,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            tokens: {
              access_token: accessToken,
              refresh_token: "synthetic-refresh-token",
              expires_in: 3600,
              token_type: "Bearer",
            },
          }),
          { mode: 0o600 },
        );

        const result = await executeCli(
          join(state, "installation", executableName),
          ["preview", "--name", "review", "--session-file", sessionFile],
          {
            cwd: join(state, "project with spaces"),
            timeout: 15_000,
            env: {
              ...process.env,
              PLATFORM_URL: origin,
              PLATFORM_ACCESS_TOKEN: undefined,
              DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(state, "missing-bus")}`,
            },
          },
        );

        expect(result.stdout).toBe(`Deployment succeeded\n${preview.url}\n`);
        expect(createdPreviews).toHaveLength(1);
        expect(requests).toContain(`PUT /api/v1/apps/${preview.id}/worker`);
        expect(historyReads).toBe(1);
      },
    );

    it("accepts an explicit parent ID and custom config and returns the queued preview as JSON", async () => {
      const configuration = join(state, "project with spaces/preview.jsonc");
      await copyFile(join(state, "project with spaces/wrangler.jsonc"), configuration);

      const result = await previewCli(
        "--app",
        app.id,
        "--name",
        "review",
        "--config",
        configuration,
        "--no-wait",
        "--json",
      );

      expect(JSON.parse(result.stdout)).toMatchObject({
        appId: preview.id,
        status: "queued",
        url: preview.url,
      });
      expect(result.stderr).toContain("Synthetic build output");
      expect(requests).not.toContain("GET /api/v1/apps/by-name/fixture");
      expect(historyReads).toBe(0);
    });

    it("uses the Git branch from the configured project for a stable preview name", async () => {
      const project = join(state, "project with spaces");
      await execute("git", ["init", "--initial-branch=feature/login", project]);

      try {
        await previewCli("--no-wait");
        expect(createdPreviews[0]?.slug).toMatch(/^server-app-feature-login-[a-f0-9]{8}$/);
        await previewCli("--no-wait");
        expect(createdPreviews).toHaveLength(1);
      } finally {
        await rm(join(project, ".git"), { recursive: true, force: true });
      }
    });

    it("requires an explicit name outside Git before making requests", async () => {
      const result = await failure(previewCli());
      expect(result.stderr).toContain("--name NAME");
      expect(requests).toEqual([]);
    });

    it.each(["main"])(
      "requires a work branch instead of the main app's %s branch before building a preview",
      async (primary) => {
        const project = join(state, "project with spaces");
        const build = join(project, "build.mjs");
        parent = {
          ...app,
          source: {
            supported: true,
            branch: "main",
            deployed: null,
          },
        };
        await execute("git", ["init", `--initial-branch=${primary}`, project]);
        await writeFile(build, 'console.error("Reached preview build"); process.exit(1);\n');

        try {
          const blocked = await failure(previewCli("--name", "review"));
          expect(blocked.stderr).toContain("Create or switch to a work branch");
          expect(blocked.stderr).not.toContain("Reached preview build");
          expect(
            (await failure(previewCli("--name", "review", "--source-branch", "feature/review")))
              .stderr,
          ).toContain("Create or switch to a work branch");
          await execute("git", ["-C", project, "switch", "-c", "feature/review"]);
          expect(
            (await failure(previewCli("--name", "review", "--source-branch", primary))).stderr,
          ).toContain("cannot save source to the main app's branch");
          expect((await failure(previewCli())).stderr).toContain("Reached preview build");
          expect(requests.every((request) => request.startsWith("GET "))).toBe(true);
        } finally {
          await writeFile(build, 'console.log("Synthetic build output");\n');
          await rm(join(project, ".git"), { recursive: true, force: true });
        }
      },
    );

    it.each(["main"])(
      "rejects direct preview deployments from the main app's %s branch before committing",
      async (primary) => {
        const project = join(state, "project with spaces");
        sourcePreview = true;
        sourceTarget = { supported: true, branch: "preview/review", preview: true };
        sourceRepository = {
          url: "https://git.example.test/apps/source.git",
          branch: "preview/review",
          commit: null,
        };
        await execute("git", ["init", `--initial-branch=${primary}`, project]);

        try {
          const result = await failure(cli(preview.id, "--no-wait", "--allow-branch-mismatch"));

          expect(result.stderr).toContain("Create or switch to a work branch");
          const branches = await execute("git", ["-C", project, "for-each-ref"]);
          expect(branches.stdout).toBe("");
          expect(requests).toEqual(["POST /api/v1/apps/source-target"]);
        } finally {
          await rm(join(project, ".git"), { recursive: true, force: true });
        }
      },
    );

    it("derives a Git preview and its saved branch from the same local branch", async () => {
      const project = join(state, "project with spaces");
      parent = {
        ...app,
        source: { supported: true, branch: "main", deployed: null },
      };
      preparationFailure = true;
      await execute("git", ["init", "--initial-branch=feature/login", project]);

      try {
        expect((await failure(previewCli("--name", "unrelated"))).stderr).toContain(
          "Git previews use the branch-derived name",
        );
        expect((await failure(previewCli("--source-branch", "different"))).stderr).toContain(
          "must use the checked-out branch",
        );
        expect(createdPreviews).toHaveLength(0);

        for (let attempt = 0; attempt < 2; attempt++) {
          expect((await failure(previewCli())).stderr).toContain("Synthetic source outage");
        }

        const name = await contract.previewNameFromBranch("feature/login");
        expect(createdPreviews).toEqual([
          {
            slug: `server-app-${name}`,
            displayName: `server-app (${name})`,
            parentId: app.id,
            previewName: name,
            previewBranch: "feature/login",
          },
        ]);
        expect(preparations).toBe(2);
      } finally {
        await rm(join(project, ".git"), { recursive: true, force: true });
      }
    });

    it("rejects redeploying an existing Git preview from a different work branch", async () => {
      const project = join(state, "project with spaces");
      sourcePreview = true;
      sourceTarget = { supported: true, branch: "review", preview: true };
      sourceRepository = {
        url: "https://git.example.test/apps/source.git",
        branch: "review",
        commit: null,
      };
      await execute("git", ["init", "--initial-branch=different", project]);

      try {
        expect((await failure(cli(preview.id))).stderr).toContain(
          "This preview is linked to branch review",
        );
        expect((await execute("git", ["-C", project, "for-each-ref"])).stdout).toBe("");
        expect(requests).toEqual(["POST /api/v1/apps/source-target"]);
      } finally {
        await rm(join(project, ".git"), { recursive: true, force: true });
      }
    });

    it("requires an explicit source branch for a detached CI preview checkout", async () => {
      const project = join(state, "project with spaces");
      const build = join(project, "build.mjs");
      parent = {
        ...app,
        source: { supported: true, branch: "main", deployed: null },
      };
      expect((await failure(previewCli("--name", "review"))).stderr).toContain(
        "requires a Git work branch",
      );
      expect(
        (await failure(previewCli("--name", "review", "--source-branch", "feature/review"))).stderr,
      ).toContain("requires a Git work branch");
      await execute("git", ["init", "--initial-branch=main", project]);
      await execute("git", ["-C", project, "add", "."]);
      await execute("git", [
        "-C",
        project,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "commit",
        "-m",
        "Fixture",
      ]);
      await execute("git", ["-C", project, "checkout", "--detach", "HEAD"]);
      await writeFile(build, 'console.error("Reached preview build"); process.exit(1);\n');

      try {
        expect((await failure(previewCli("--name", "review"))).stderr).toContain(
          "requires a Git work branch",
        );
        expect((await failure(previewCli("--source-branch", "feature/review"))).stderr).toContain(
          "Reached preview build",
        );
        expect(requests.every((request) => request.startsWith("GET "))).toBe(true);
      } finally {
        await writeFile(build, 'console.log("Synthetic build output");\n');
        await rm(join(project, ".git"), { recursive: true, force: true });
      }
    });

    it.each(["Review", "feature/login", "-review", "review-", "a".repeat(49)])(
      "rejects invalid preview name %s before making requests",
      async (name) => {
        const result = await failure(previewCli(`--name=${name}`));
        expect(result.stderr).toContain("Use a preview name");
        expect(requests).toEqual([]);
      },
    );

    it.each([null, "00000000-0000-4000-8000-000000000099"])(
      "refuses a name owned by an app with parent %s",
      async (parentId) => {
        storedPreview = { ...preview, parentId };
        const result = await failure(previewCli("--name", "review"));
        expect(result.stderr).toContain("belongs to a different app");
        expect(requests.every((request) => request.startsWith("GET "))).toBe(true);
      },
    );

    it("handles a concurrent creation by verifying and reusing the preview", async () => {
      concurrentCreation = true;
      const result = await previewCli("--name", "review", "--no-wait", "--json");
      expect(JSON.parse(result.stdout)).toMatchObject({ appId: preview.id });
      expect(
        requests.filter((request) => request === `GET /api/v1/apps/by-name/${preview.slug}`),
      ).toHaveLength(2);
    });

    it("does not treat access failures as a missing preview", async () => {
      previewLookupStatus = 403;
      const result = await failure(previewCli("--name", "review"));
      expect(result.stderr).toContain("Preview access denied");
      expect(createdPreviews).toEqual([]);
      expect(requests.every((request) => request.startsWith("GET "))).toBe(true);
    });

    it("reuses a flat named preview and prints the URL assigned by the server", async () => {
      storedPreview = {
        ...preview,
        hostname: `review-${parent.hostname}`,
        url: `https://review-${parent.hostname}/`,
      };
      const result = await previewCli("--name", "review", "--no-wait", "--json");
      expect(JSON.parse(result.stdout)).toMatchObject({
        appId: preview.id,
        url: storedPreview.url,
      });
      expect(requests).toContain(`PUT /api/v1/apps/${preview.id}/worker`);
    });

    it("refuses a legacy flat preview instead of publishing at the wrong hostname", async () => {
      storedPreview = { ...preview, hostname: "server-app-review.apps.localhost" };
      const result = await failure(previewCli("--name", "review"));
      expect(result.stderr).toContain("does not use review.server-app.apps.localhost");
      expect(requests.every((request) => request.startsWith("GET "))).toBe(true);
    });

    it("refuses a deleting parent or preview and a preview as parent", async () => {
      parent = { ...app, state: "deleting" };
      expect((await failure(previewCli("--name", "review"))).stderr).toContain(
        "parent app is being deleted",
      );
      parent = { ...app, parentId: preview.id };
      expect((await failure(previewCli("--name", "review"))).stderr).toContain(
        "Choose the original app",
      );
      parent = app;
      storedPreview = { ...preview, state: "deleting" };
      expect((await failure(previewCli("--name", "review"))).stderr).toContain(
        "preview is being deleted",
      );
      expect(requests.every((request) => request.startsWith("GET "))).toBe(true);
    });

    it("rejects source changed during a build before uploading a worker", async () => {
      const project = join(state, "project with spaces");
      const build = join(project, "build.mjs");
      sourceTarget.supported = true;
      sourceRepository = {
        url: "https://git.example.test/apps/source.git",
        branch: "main",
        commit: null,
      };
      await writeFile(
        build,
        'import { writeFileSync } from "node:fs"; writeFileSync("changed.txt", "Changed during build");',
      );

      try {
        const result = await failure(cli("--no-wait"));
        expect(result.stderr).toContain("Project files changed during the build");
        expect(
          requests.some(
            (path) => path.endsWith("/worker") || path.endsWith("/assets-upload-session"),
          ),
        ).toBe(false);
        expect(requests.some((path) => path.endsWith("-credential"))).toBe(false);
      } finally {
        sourceRepository = null;
        await writeFile(build, 'console.log("Synthetic build output");\n');
        await rm(join(project, "changed.txt"), { force: true });
        await rm(join(project, ".git"), { recursive: true, force: true });
      }
    });

    it("does not create a preview when the local build fails", async () => {
      const build = join(state, "project with spaces/build.mjs");
      await writeFile(build, 'console.log("Synthetic build failure"); process.exit(1);\n');

      try {
        const result = await failure(previewCli("--name", "review", "--json"));
        expect(result).toMatchObject({ code: 1, stdout: "" });
        expect(result.stderr).toContain("Synthetic build failure");
        expect(requests.every((request) => request.startsWith("GET "))).toBe(true);
        expect(createdPreviews).toEqual([]);
      } finally {
        await writeFile(build, 'console.log("Synthetic build output");\n');
      }
    });

    it("reports preview activation failure without a success result", async () => {
      outcome = "failed";
      const result = await failure(previewCli("--name", "review", "--json"));
      expect(result).toMatchObject({ code: 1, stdout: "" });
      expect(result.stderr).toContain("Synthetic preview failure");
    });

    it("uses the ordinary credential for runtime status and rollback", async () => {
      const runtimeCli = (...args: string[]) =>
        execute(join(state, "installation", executableName), ["runtime", ...args], {
          env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken },
        });

      expect(JSON.parse((await runtimeCli("status")).stdout)).toMatchObject({
        activeVersion: "0.1.0",
      });
      expect(JSON.parse((await runtimeCli("rollback", "0.1.0")).stdout)).toMatchObject({
        state: "succeeded",
      });
      expect(requests).toContain("POST /api/v1/runtime/rollback");
    });

    it("reports runtime activation failure", async () => {
      outcome = "failed";

      const result = await failure(
        execute(join(state, "installation", executableName), ["runtime", "rollback", "0.1.0"], {
          env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken },
        }),
      );

      expect(result.stderr).toContain("Runtime readiness failed");
    });

    it("exports settings and requires explicit acknowledgement of the server's restart plan", async () => {
      const settingsFile = join(state, "settings.json");
      await writeFile(
        settingsFile,
        JSON.stringify({
          sso: null,
          directory: null,
          externallyManaged: false,
        }),
      );

      const settingsCli = (...args: string[]) =>
        execute(join(state, "installation", executableName), ["settings", ...args], {
          env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken },
        });

      expect(JSON.parse((await settingsCli("export")).stdout)).toEqual({
        sso: null,
        directory: null,
        externallyManaged: false,
      });
      const planned = await settingsCli("plan", "--file", settingsFile);
      expect(JSON.parse(planned.stdout)).toMatchObject({ restartRequired: true });
      const blocked = await failure(settingsCli("apply", "--file", settingsFile));
      expect(blocked.stderr).toContain("--acknowledge-restart");
      expect(requests).not.toContain("PUT /api/v1/settings");
      await settingsCli("apply", "--file", settingsFile, "--acknowledge-restart");
      expect(requests).toContain("PUT /api/v1/settings");
      await settingsCli("external-management", "true");
      expect(requests).toContain("PUT /api/v1/settings/external-management");
      await settingsCli("domain-sso", "false");
      expect(requests).toContain("PUT /api/v1/settings/domain-sso");
      expect(JSON.parse((await settingsCli("domain-verification")).stdout)).toEqual({
        name: "_better-auth-token-company.example.test",
        type: "TXT",
        value: "synthetic-domain-proof",
      });
      expect(JSON.parse((await settingsCli("verify-domain")).stdout)).toEqual({ success: true });
      expect(requests).toContain("POST /api/v1/settings/domain-verification");
      expect(requests).toContain("POST /api/v1/settings/verify-domain");
      await settingsCli("activate-sso");
      expect(requests).toContain("POST /api/v1/settings/activate-sso");
    });

    it("manages joining by email domain", async () => {
      const cli = (...args: string[]) =>
        execute(join(state, "installation", executableName), args, {
          env: { ...process.env, PLATFORM_URL: origin, PLATFORM_ACCESS_TOKEN: accessToken },
        });

      domainAccessBodies.length = 0;
      requests.length = 0;
      expect(JSON.parse((await cli("settings", "domain-access")).stdout)).toEqual(domainAccessView);
      await cli("settings", "add-join-domain", "company.example.test");
      await cli("settings", "remove-join-domain", "Company.Example.Test");
      await cli("settings", "restrict-organization-creation", "true");
      expect(JSON.parse((await cli("organizations", "joinable")).stdout)).toEqual([
        joinableOrganization,
      ]);
      expect(
        JSON.parse((await cli("organizations", "join", joinableOrganization.id)).stdout),
      ).toEqual({ organizationId: joinableOrganization.id });
      await cli(
        "organizations",
        "create",
        "--name",
        "Created",
        "--slug",
        "created",
        "--allow-domain-join",
      );
      await cli("organizations", "create", "--name", "Created", "--slug", "created");
      expect(requests).toEqual([
        "GET /api/v1/settings/domain-access",
        "POST /api/v1/settings/join-domains",
        "DELETE /api/v1/settings/join-domains/company.example.test",
        "PUT /api/v1/settings/organization-creation",
        "GET /api/v1/organizations/joinable",
        `POST /api/v1/organizations/${joinableOrganization.id}/join`,
        "POST /api/v1/organizations",
        "POST /api/v1/organizations",
      ]);
      expect(domainAccessBodies).toEqual([
        { domain: "company.example.test" },
        { restricted: true },
        { name: "Created", slug: "created", allowDomainJoin: true },
        { name: "Created", slug: "created", allowDomainJoin: false },
      ]);
    });

    it.each(["flag", "environment"])(
      "keeps organization selection through deployment by name via %s",
      async (selection) => {
        requiredOrganization = "deployment-organization";

        const result = await execute(
          join(state, "installation", executableName),
          [
            ...(selection === "flag" ? ["--organization", requiredOrganization] : []),
            "deploy",
            "--json",
          ],
          {
            cwd: join(state, "project with spaces"),
            timeout: 15_000,
            env: {
              ...process.env,
              PLATFORM_URL: origin,
              PLATFORM_ACCESS_TOKEN: accessToken,
              PLATFORM_ORGANIZATION:
                selection === "environment" ? requiredOrganization : "overridden-organization",
            },
          },
        );

        expect(JSON.parse(result.stdout)).toMatchObject({ status: "succeeded", appId: app.id });
        expect(requests[0]).toBe("POST /api/v1/apps/source-target");
        expect(requests).toContain(`PUT /api/v1/apps/${app.id}/worker`);
        expect(historyReads).toBe(2);
        expect(organizations).toEqual(requests.map(() => requiredOrganization));
      },
    );

    it("prints the server's URL after successful activation and keeps build logs on stderr", async () => {
      const result = await cli();
      expect(result.stdout).toBe(`Deployment succeeded\n${app.url}\n`);
      expect(result.stderr).toContain("Synthetic build output");
      expect(result.stderr).toContain("Synthetic deployment progress");
      expect(result.stderr).toContain(`Deployment ID: ${queued.id}`);
      expect(historyReads).toBe(2);
    });

    it("bundles the Worker entry without a build when package.json has no build script", async () => {
      const manifest = join(state, "project with spaces/package.json");
      const original = await readFile(manifest, "utf8");
      await writeFile(manifest, JSON.stringify({ scripts: { check: "node build.mjs" } }));

      try {
        const result = await cli("--no-wait");
        expect(result.stdout).toBe("Deployment queued\n");
        expect(result.stderr).toContain(
          "No build script in package.json; bundling the Worker entry as is.",
        );
        expect(result.stderr).not.toContain("Synthetic build output");
        expect(requests).toContain(`PUT /api/v1/apps/${app.id}/worker`);
      } finally {
        await writeFile(manifest, original);
      }
    });

    it("prints one JSON result with the final status and timestamps", async () => {
      const result = await cli("--json");
      expect(
        contract.deployment
          .extend({ url: z.url(), source: contract.sourceRevision.nullable() })
          .parse(JSON.parse(result.stdout)),
      ).toEqual({
        ...queued,
        source: null,
        status: "succeeded",
        finishedAt,
        message: "Activated",
        url: app.url,
      });
      expect(result.stderr).toContain("Synthetic build output");
      expect(result.stderr).toContain("Synthetic deployment progress");
    });

    it("deploys to an explicit app with a write-only token and returns its URL without waiting", async () => {
      accessToken = "synthetic-write-only-token";
      const result = await cli(app.id, "--json", "--no-wait");
      expect(
        contract.deployment
          .extend({ url: z.url(), source: contract.sourceRevision.nullable() })
          .parse(JSON.parse(result.stdout)),
      ).toEqual({
        ...queued,
        source: null,
        url: app.url,
      });
      expect(requests).toEqual([
        "POST /api/v1/apps/source-target",
        `POST /api/v1/apps/${app.id}/assets-upload-session`,
        `PUT /api/v1/apps/${app.id}/worker`,
      ]);
      expect(historyReads).toBe(0);
      expect(requests.some((request) => request.includes("/events"))).toBe(false);
    });

    it("does not claim activation when waiting is disabled", async () => {
      const result = await cli("--no-wait");
      expect(result.stdout).toBe("Deployment queued\n");
      expect(historyReads).toBe(0);
    });

    it("leaves stdout empty if the local build fails", async () => {
      const build = join(state, "project with spaces/build.mjs");
      await writeFile(build, 'console.log("Synthetic build failure"); process.exit(1);\n');

      try {
        const result = await failure(cli("--json"));
        expect(result).toMatchObject({ code: 1, stdout: "" });
        expect(result.stderr).toContain("Synthetic build failure");
        expect(requests).toEqual(["POST /api/v1/apps/source-target"]);
      } finally {
        await writeFile(build, 'console.log("Synthetic build output");\n');
      }
    });

    // Node kills Windows processes instead of delivering console Ctrl+C.
    it.skipIf(process.platform === "win32")(
      "does not emit a result when waiting is interrupted",
      async () => {
        const deployment = cli("--json");
        // Observe an early process failure even while waiting for readiness.
        const interrupted = Promise.allSettled([failure(deployment)]);

        try {
          await vi.waitFor(() => expect(historyReads).toBe(1), { timeout: 15_000 });
          deployment.child.kill("SIGINT");
          const [settled] = await interrupted;

          if (!settled) throw new Error("Missing CLI interruption result");

          if (settled.status === "rejected") throw settled.reason;
          expect(settled.value).toMatchObject({ code: 1, stdout: "" });
          expect(settled.value.stderr).toContain("Stopped waiting");
          expect(settled.value.stderr).toContain('"error_code":"deployment_wait_cancelled"');
          expect(settled.value.stderr).toContain('"error_category":"cancelled"');
          expect(settled.value.stderr).toContain('"outcome":"cancelled"');
          expect(settled.value.stderr).not.toContain('"event":"$exception"');
        } finally {
          deployment.child.kill("SIGKILL");
          await interrupted;
        }
      },
    );

    it.each([{ args: [] }, { args: ["--json"] }])(
      "exits unsuccessfully without a result on activation failure %j",
      async ({ args }) => {
        outcome = "failed";
        const result = await failure(cli(...args));
        expect(result).toMatchObject({ code: 1, stdout: "" });
        expect(result.stderr).toContain("Synthetic activation failure");
        expect(result.stderr).toContain('"error_code":"deployment_failed"');
        expect(result.stderr).toContain('"error_category":"technical"');
        expect(result.stderr).toContain('"event":"$exception"');
      },
    );

    it("reports an unknown deployment status as a protocol failure", async () => {
      outcome = "unknown-server-status";
      const result = await failure(cli("--json"));
      expect(result).toMatchObject({ code: 1, stdout: "" });
      expect(result.stderr).toContain('"error_code":"deployment_status_invalid"');
      expect(result.stderr).toContain('"error_category":"technical"');
      expect(result.stderr).toContain('"event":"$exception"');
    });

    it("requires a server-provided URL before uploading to an older server", async () => {
      includeUrl = false;
      const result = await failure(cli("--json"));
      expect(result).toMatchObject({ code: 1, stdout: "" });
      expect(result.stderr).toContain("Upgrade the server");
      expect(requests).toEqual([
        "POST /api/v1/apps/source-target",
        "PUT /api/v1/apps/by-name/fixture",
        `POST /api/v1/apps/${app.id}/assets-upload-session`,
      ]);
    });
  },
  // Real deployments start the compiler and bundler; some cases run two CLI
  // commands, each with a 15-second process deadline.
  30_000,
);

// A template install saves the template's project in the app's repository and
// deploys it, built by the app builder. This installs a template under
// another name with the builder and takes the saved project through the steps
// of a server build (packages/app-ci): a clean clone, a frozen install that
// leaves the checkout unchanged and `widefleet deploy`, with the template's
// own tests in between. Both deployments run the saved commit with the same
// Worker configuration; their bundles come from different bundlers and are
// not compared byte for byte. It installs packages from the npm registry and
// needs the builder built by `pnpm --filter @platform/app-builder build` and
// the CLI built by `cargo build -p platform-cli`.
import { execFile } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as contract from "@platform/contracts";
import { bundlePath } from "@platform/contracts/builds";
import { Result } from "better-result";
import { Miniflare } from "miniflare";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { esbuildBinary } from "../../../tools/cli-tools.ts";
import { createApi } from "../src/lib/server/api.ts";
import { createAppBuilder } from "../src/lib/server/app-builder.ts";
import { createRuntime, type Runtime } from "../src/lib/server/runtime-services.ts";
import { createStorage } from "../src/lib/server/storage.ts";
import { createTestEnvironment } from "./environment.ts";
import { createGitServer, git } from "./git-server.fixture.ts";
import { memoryStorage } from "./memory-storage.fixture.ts";
import { templateRepository } from "./template-repository.fixture.ts";

const execute = promisify(execFile);

// The app builder Worker, as installations run it.
const builderFile = (file: string) =>
  fileURLToPath(new URL(`../../../packages/app-builder/dist/${file}`, import.meta.url));

// The Worker configuration a deployment runs with, without its upload session and build identity.
const configuration = (metadata: z.infer<typeof contract.workerMetadata>) => {
  const { assets, debug: _debug, ...rest } = metadata;

  return { ...rest, assets: { binding: assets.binding } };
};

describe.runIf(process.env["RUN_TEMPLATE_PROJECT_TESTS"] === "1" && process.platform !== "win32")(
  "installed template projects",
  () => {
    let origin: string;
    let directory: string;
    let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
    let repositories: Awaited<ReturnType<typeof createGitServer>>;
    let runtime: Runtime;
    let cli: string;
    let builderWorker: Miniflare;
    const originalFetch = globalThis.fetch;

    const server = createServer((incoming, outgoing) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.on("end", () => {
        const headers = new Headers();

        for (const [key, value] of Object.entries(incoming.headers))
          if (value !== undefined)
            headers.set(key, Array.isArray(value) ? value.join(", ") : value);

        const body = Buffer.concat(chunks);

        void createApi(runtime)(
          new Request(`${origin}${incoming.url ?? "/"}`, {
            method: incoming.method ?? "GET",
            headers,
            ...(body.byteLength > 0 && { body }),
          }),
        )
          .then(async (response) => {
            outgoing.writeHead(response.status, Object.fromEntries(response.headers));
            outgoing.end(Buffer.from(await response.arrayBuffer()));
          })
          .catch(() => outgoing.writeHead(500).end());
      });
    });

    beforeAll(async () => {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      origin = `http://127.0.0.1:${z.object({ port: z.number() }).parse(server.address()).port}`;
      directory = await mkdtemp(join(tmpdir(), "widefleet-template-projects-"));

      // The CLI as its release archive installs it, with esbuild beside it.
      const installation = join(directory, "installation");
      cli = join(installation, "widefleet");
      await mkdir(installation);
      await copyFile(
        process.env["CLI_BINARY"] ??
          fileURLToPath(new URL("../../../target/debug/widefleet", import.meta.url)),
        cli,
      );
      await copyFile(esbuildBinary(), join(installation, "esbuild"));
      await writeFile(
        join(installation, "release.json"),
        JSON.stringify({
          format: 1,
          version: (await execute(cli, ["--version"])).stdout.trim().replace(/^widefleet /, ""),
          esbuild_version: (await execute(esbuildBinary(), ["--version"])).stdout.trim(),
        }),
      );
      const wasm = async (file: string) => new Uint8Array(await readFile(builderFile(file)));

      builderWorker = new Miniflare({
        workers: [
          {
            config: {
              name: "builder",
              compatibilityDate: "2026-10-01",
              manifest: {
                mainModule: "builder.js",
                modules: {
                  "builder.js": {
                    type: "esm",
                    contents: await readFile(builderFile("builder.js"), "utf8"),
                  },
                  "esbuild.wasm": { type: "wasm", contents: await wasm("esbuild.wasm") },
                  "service-docs.wasm": { type: "wasm", contents: await wasm("service-docs.wasm") },
                  "workflow-graph.wasm": {
                    type: "wasm",
                    contents: await wasm("workflow-graph.wasm"),
                  },
                  "app-icons.wasm": { type: "wasm", contents: await wasm("app-icons.wasm") },
                },
              },
            },
          },
        ],
      });

      const endpoint = (path: string) => (body: string) =>
        builderWorker.dispatchFetch(`https://builder.internal${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        });

      environment = await createTestEnvironment(origin);
      repositories = await createGitServer({ origin: "https://git.example.test", open: true });

      vi.spyOn(globalThis, "fetch").mockImplementation(
        async (input, init) =>
          (await templateRepository(new URL(new Request(input, init).url))) ??
          (await repositories.forward(input, init)) ??
          originalFetch(input, init),
      );

      runtime = await createRuntime({
        configuration: environment.configuration,
        database: environment.database,
        settings: environment.settings,
        storage: createStorage(environment.configuration, memoryStorage()),
        reporting: environment.reporting,
        encryption: environment.encryption,
        source: repositories.source,
        builder: createAppBuilder({
          bundle: endpoint(bundlePath),
          document: endpoint("/document"),
          icons: endpoint("/icons"),
        }),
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
      vi.spyOn(runtime.identity, "authenticateUser").mockResolvedValue(
        Result.ok({ userId: environment.owner.id, identityOrganizationId: null, recovery: false }),
      );
    });

    afterAll(async () => {
      vi.restoreAllMocks();
      await new Promise((resolve) => server.close(resolve));
      await builderWorker?.dispose();
      await environment?.close();
      await repositories?.close();
      await rm(directory, { recursive: true, force: true });
    });

    it("builds a renamed template from a clean clone as a server build does", async () => {
      const response = await createApi(runtime)(
        new Request(`${origin}/api/v1/catalog/templates/github/install`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "renamed-github" }),
        }),
      );

      expect(response.status, await response.clone().text()).toBe(200);
      const installed = contract.templateInstall.parse(await response.json());
      const source = installed.source;

      if (!source) throw new Error("The install saved no source");

      const environmentVariables = {
        ...process.env,
        CI: "true",
        GIT_TERMINAL_PROMPT: "0",
        // Repository URLs reach the local Git server, as the CI's outbound proxy leads them.
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: repositories.insteadOf.key,
        GIT_CONFIG_VALUE_0: repositories.insteadOf.value,
        PLATFORM_URL: origin,
        PLATFORM_ORGANIZATION: environment.application.organizationId,
        PLATFORM_ACCESS_TOKEN: "synthetic-build-token",
        PLATFORM_CONFIG_FILE: join(directory, "config.json"),
        XDG_STATE_HOME: join(directory, "state"),
        NO_PROXY: "127.0.0.1",
        no_proxy: "127.0.0.1",
      };

      const run = (command: string, args: string[], cwd: string) =>
        execute(command, args, { cwd, env: environmentVariables, timeout: 10 * 60 * 1000 });

      // The CI's checkout and install (packages/app-ci/src/worker.ts).
      const checkout = join(directory, "source");
      const url = (await repositories.source.repository(installed.app.id))?.url ?? "";
      await run("git", ["clone", "--no-checkout", "--quiet", url, checkout], directory);
      await run(
        "git",
        ["-C", checkout, "checkout", "--quiet", "-B", "main", source.commit],
        directory,
      );
      await run("pnpm", ["install", "--frozen-lockfile"], checkout);

      expect(await git("-C", checkout, "status", "--porcelain")).toBe("");

      // The template's own tests pass in the installed project.
      await run("pnpm", ["test"], checkout);

      // The CI deploys to the build's app by ID.
      await run(cli, ["deploy", "--no-wait", installed.app.id], checkout);

      // The project is named as the app, so a deployment from a clone reaches it by name.
      await run(cli, ["deploy", "--no-wait"], checkout);

      // The deployments run the saved commit: the clean checkout needs no new one.
      const artifacts = await environment.database.db.query.artifacts.findMany({
        where: (artifacts, { eq }) => eq(artifacts.appId, installed.app.id),
      });

      expect(artifacts).toHaveLength(3);
      expect(
        artifacts.map((artifact) => contract.workerMetadata.parse(artifact.metadata).source),
      ).toEqual([source, source, source]);

      // The install's first deployment, built by the builder, runs with the
      // configuration a server build of the saved commit gives.
      const [first, ...rebuilt] = artifacts.map((artifact) =>
        configuration(contract.workerMetadata.parse(artifact.metadata)),
      );

      for (const deployed of rebuilt) expect(first).toEqual(deployed);
      expect(await repositories.source.head(installed.app.id, "main")).toBe(source.commit);
    }, 900_000);
  },
);

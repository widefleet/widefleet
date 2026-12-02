import { execFile } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";
import { buffer } from "node:stream/consumers";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { cliPlatform } from "../../../tools/cli-platforms.ts";
import { runPnpm } from "../../../tools/cli-tools.ts";
import { startCliRegistry } from "./cli-registry.ts";

const execute = promisify(execFile);

describe.runIf(process.env["RUN_CLI_PACKAGE_TESTS"] === "1")(
  "CLI packages on the native host",
  () => {
    let platform: ReturnType<typeof cliPlatform>;
    let registry: Awaited<ReturnType<typeof startCliRegistry>>;
    let directory: string;
    let origin: string;
    let version: string;
    let environment: NodeJS.ProcessEnv;
    const appId = "00000000-0000-4000-8000-000000000001";
    const deploymentId = "00000000-0000-4000-8000-000000000002";

    const queued = {
      id: deploymentId,
      appId,
      artifactId: deploymentId,
      status: "queued",
      createdAt: "2026-10-01T00:00:00Z",
      finishedAt: null,
      message: null,
    };

    let uploads = 0;
    let uploadedEntrypoints: string[] = [];
    let uploadedMethods: string[] = [];
    let historyReads = 0;

    const respond = async (request: IncomingMessage, response: ServerResponse) => {
      const body = await buffer(request);
      const path = decodeURIComponent(request.url ?? "").slice(1);

      if (path.startsWith("api/")) {
        if (request.headers.authorization !== "Bearer synthetic-package-token") {
          response.writeHead(401).end();

          return;
        }

        response.setHeader("content-type", "application/json");

        if (request.method === "POST" && path === "api/v1/apps/source-target") {
          response.end(JSON.stringify({ supported: false, branch: "main", preview: false }));
        } else if (request.method === "POST" && path === `api/v1/apps/${appId}/source/prepare`) {
          response.end(JSON.stringify({ organizationId: appId, repository: null }));
        } else if (
          request.method === "POST" &&
          path === `api/v1/apps/${appId}/assets-upload-session`
        ) {
          response.end(
            JSON.stringify({
              id: deploymentId,
              expiresAt: "2026-10-01T00:00:00Z",
              missing: [],
              url: "https://fixture.example.test",
            }),
          );
        } else if (request.method === "PUT" && path === `api/v1/apps/${appId}/worker`) {
          const form = await new Response(body, {
            headers: { "content-type": request.headers["content-type"] ?? "" },
          }).formData();

          uploads += 1;
          uploadedEntrypoints = z
            .object({ entrypoints: z.array(z.string()) })
            .parse(JSON.parse(z.string().parse(form.get("metadata")))).entrypoints;
          const documentation = form.get("__widefleet_documentation");

          uploadedMethods =
            documentation instanceof Blob
              ? z
                  .object({
                    entrypoints: z.array(
                      z.object({
                        name: z.string(),
                        methods: z.array(z.object({ name: z.string(), summary: z.string() })),
                      }),
                    ),
                  })
                  .parse(JSON.parse(await documentation.text()))
                  .entrypoints.flatMap((entry) =>
                    entry.methods.map(
                      (method) => `${entry.name}.${method.name}: ${method.summary}`,
                    ),
                  )
              : [];
          response.end(JSON.stringify(queued));
        } else if (path === `api/v1/apps/${appId}/deployments/${deploymentId}/events`) {
          response.end("[]");
        } else if (path === `api/v1/apps/${appId}/deployments`) {
          historyReads += 1;
          response.end(JSON.stringify([queued]));
        } else {
          response.writeHead(404).end("{}");
        }

        return;
      }

      response.writeHead(404).end();
    };

    const server = createServer((request, response) => void respond(request, response));

    beforeAll(async () => {
      platform = cliPlatform(process.platform, process.arch);
      // pnpm compares its stored path literally; macOS aliases /var to /private/var.
      directory = await realpath(await mkdtemp(join(tmpdir(), "widefleet package test ")));
      const source = resolve(process.env["CLI_PACKAGE_DIR"] ?? ".local/releases");
      version = z
        .object({ version: z.string() })
        .parse(JSON.parse(await readFile("package.json", "utf8"))).version;
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      origin = `http://127.0.0.1:${z.object({ port: z.number() }).parse(server.address()).port}`;

      registry = await startCliRegistry(join(source, `widefleet-${version}.tgz`));

      const pnpmHome = join(directory, "pnpm home");

      const searchPath =
        Object.entries(process.env).find(([key]) => key.toUpperCase() === "PATH")?.[1] ?? "";

      await mkdir(join(pnpmHome, "bin"), { recursive: true });
      await writeFile(join(directory, "npmrc"), "\n");
      await writeFile(join(directory, "package.json"), JSON.stringify({ private: true }));
      environment = {
        ...process.env,
        PNPM_HOME: pnpmHome,
        PATH: `${pnpmHome}${delimiter}${join(pnpmHome, "bin")}${delimiter}${searchPath}`,
        NPM_CONFIG_USERCONFIG: join(directory, "npmrc"),
        NPM_CONFIG_ENGINE_STRICT: "true",
        CI: "true",
        WIDEFLEET_TELEMETRY_DISABLED: "1",
        WRANGLER_SEND_METRICS: "false",
      };

      // Avoid duplicate PATH/Path keys when passing an environment on Windows.
      for (const key of Object.keys(environment))
        if (key !== "PATH" && key.toUpperCase() === "PATH") delete environment[key];
    });

    // Removing the isolated pnpm store and native toolchain can exceed the
    // default hook timeout on Windows, even after each app has been removed.
    afterAll(async () => {
      await registry?.close();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      await rm(directory, { recursive: true, force: true });
    }, 60_000);

    it("preserves starter ignore rules through npm exec", async () => {
      const ignored = await readFile(".gitignore", "utf8");

      for (const template of ["sveltekit", "tanstack-start"]) {
        const project = join(directory, `npm ${template} app`);

        await runPnpm(
          [
            "exec",
            "npm",
            "exec",
            "--yes",
            "--ignore-scripts",
            "--registry",
            registry.url,
            "--cache",
            join(directory, "npm cache"),
            "--package",
            `widefleet@${version}`,
            "--",
            "widefleet",
            "init",
            project,
            "--template",
            template,
          ],
          directory,
          environment,
        );
        expect(await readFile(join(project, ".gitignore"), "utf8")).toBe(ignored);
        await expect(readFile(join(project, ".npmignore"))).rejects.toMatchObject({
          code: "ENOENT",
        });
      }
    }, 60_000);

    // Each starter performs its own install/check/build/deploy round trip. A shared
    // timeout made two healthy runs fail together on slower native runners.
    for (const template of ["sveltekit", "tanstack-start"])
      it(`installs only the matching native package without scripts and builds an independent ${template} starter`, async ({
        signal,
      }) => {
        // Keep subprocess progress visible even when the outer test times out.
        // Otherwise a stalled install, check or build only reports this test's name.
        const runPackageCommand = async (args: string[], cwd = directory, env = environment) => {
          console.info(`[cli-package] ${basename(cwd)}: pnpm ${args.join(" ")}`);
          const command = runPnpm(args, cwd, env, signal);
          command.child.stdout?.pipe(process.stdout);
          command.child.stderr?.pipe(process.stderr);

          // An abort rejects before the process exits. Finish termination before
          // the test removes files that its package command could still use.
          const closed = new Promise<void>((resolve) => {
            command.child.once("close", () => resolve());
          });

          try {
            return await command;
          } finally {
            await closed;
          }
        };

        await runPackageCommand(
          [
            `--config.global-dir=${join(directory, "global packages")}`,
            "add",
            "--registry",
            registry.url,
            "--global",
            "--ignore-scripts",
            "--store-dir",
            join(directory, "store"),
            `widefleet@${version}`,
          ],
          directory,
          environment,
        );
        expect([...new Set(registry.downloads)].sort()).toEqual(
          [`widefleet-${version}.tgz`, `widefleet-${platform.name}-${version}.tgz`].sort(),
        );

        const run = (...args: string[]) => runPackageCommand(["exec", "widefleet", ...args]);

        expect((await run("--version")).stdout.trim()).toBe(`widefleet ${version}`);

        const project = join(directory, `${template} app with spaces`);
        const previousUploads = uploads;

        try {
          await run("init", project, ...(template === "sveltekit" ? [] : ["--template", template]));
          expect(await readFile(join(project, ".gitattributes"), "utf8")).toContain("eol=lf");
          expect(await readFile(join(project, ".gitignore"), "utf8")).toContain("node_modules/");
          expect(await readFile(join(project, "pnpm-lock.yaml"), "utf8")).toContain(
            "lockfileVersion:",
          );

          const { packageManager } = z
            .object({ packageManager: z.string().startsWith("pnpm@") })
            .parse(JSON.parse(await readFile(join(project, "package.json"), "utf8")));

          expect((await runPackageCommand(["--version"], project)).stdout.trim()).toBe(
            packageManager.slice("pnpm@".length),
          );
          await runPackageCommand(["install", "--frozen-lockfile"], project);
          await runPackageCommand(["check"], project);

          // Deployment runs the starter's build script before bundling.
          const deployment = await runPackageCommand(
            ["exec", "widefleet", "deploy", appId, "--no-wait", "--json"],
            project,
            {
              ...environment,
              PLATFORM_URL: origin,
              PLATFORM_ACCESS_TOKEN: "synthetic-package-token",
            },
          );

          expect(JSON.parse(deployment.stdout)).toMatchObject({
            appId,
            status: "queued",
            url: "https://fixture.example.test",
          });
          expect(uploads).toBe(previousUploads + 1);
          // The starter's Worker entry publishes its example API next to the app.
          expect(uploadedEntrypoints).toEqual(expect.arrayContaining(["default", "Notes"]));
          expect(uploadedMethods).toContain("Notes.list: Lists the 100 newest notes.");
          expect(
            await readFile(
              join(
                project,
                template === "sveltekit" ? "build/sveltekit.js" : "build/server/index.js",
              ),
              "utf8",
            ),
          ).toBeTruthy();
          await runPackageCommand(["typecheck"], project);
        } finally {
          // Remove each dependency tree here; deleting both can exceed the Windows hook timeout.
          await rm(project, { recursive: true, force: true });
        }

        await expect(
          run("init", join(directory, "invalid template"), "--template", "unknown"),
        ).rejects.toThrow("invalid value");
      }, 180_000);

    // Node's signal API cannot emulate console Ctrl+C on Windows.
    it.skipIf(process.platform === "win32").each(["SIGINT", "SIGTERM"] as const)(
      "forwards %s through the installed launcher and reaps the native child",
      async (signal) => {
        const project = join(directory, `interruption ${signal}`);
        await mkdir(join(project, "public"), { recursive: true });
        await writeFile(join(project, "package.json"), JSON.stringify({ private: true }));
        await writeFile(join(project, "pnpm-workspace.yaml"), "packages: []\n");
        await writeFile(join(project, "worker.js"), "export default { fetch() {} };\n");
        await writeFile(
          join(project, "wrangler.jsonc"),
          JSON.stringify({
            main: "worker.js",
            compatibility_date: "2026-06-01",
            assets: { directory: "public", binding: "ASSETS" },
          }),
        );
        await runPnpm(
          [
            "add",
            "--registry",
            registry.url,
            "--ignore-scripts",
            "--store-dir",
            join(directory, "store"),
            `widefleet@${version}`,
          ],
          project,
          environment,
        );

        const initialReads = historyReads;

        const deployment = execute(
          process.execPath,
          [join(project, "node_modules/widefleet/bin/widefleet.mjs"), "deploy", appId, "--json"],
          {
            cwd: project,
            timeout: 15_000,
            env: {
              ...environment,
              PLATFORM_URL: origin,
              PLATFORM_ACCESS_TOKEN: "synthetic-package-token",
            },
          },
        );

        const interrupted = deployment.then(
          () => null,
          (cause: unknown) =>
            z.object({ code: z.number(), stdout: z.string(), stderr: z.string() }).parse(cause),
        );

        let nativePid: number | undefined;

        try {
          await vi.waitFor(() => expect(historyReads).toBeGreaterThan(initialReads), {
            timeout: 5_000,
          });

          const children = await execute("pgrep", [
            "-P",
            String(z.number().parse(deployment.child.pid)),
          ]);

          const pid = z.coerce.number().int().positive().parse(children.stdout.trim());
          nativePid = pid;
          deployment.child.kill(signal);
          const result = await interrupted;
          expect(result).toMatchObject({ code: signal === "SIGINT" ? 1 : 143, stdout: "" });
          expect(result?.stderr).toContain(`Deployment ID: ${deploymentId}`);

          if (signal === "SIGINT") expect(result?.stderr).toContain("Stopped waiting");
          expect(() => process.kill(pid, 0)).toThrow();
        } finally {
          deployment.child.kill("SIGKILL");

          if (nativePid !== undefined) {
            try {
              process.kill(nativePid, "SIGKILL");
            } catch (cause) {
              expect(z.object({ code: z.string() }).parse(cause).code).toBe("ESRCH");
            }
          }
        }
      },
      30_000,
    );

    it("explains missing optional dependencies without downloading binaries at launch", async () => {
      const source = resolve(process.env["CLI_PACKAGE_DIR"] ?? ".local/releases");
      const extracted = join(directory, "missing dependency");
      const archive = `widefleet-${version}.tgz`;
      await mkdir(extracted);
      // Windows runners may select MSYS tar, which cannot use native absolute paths.
      await copyFile(join(source, archive), join(extracted, archive));
      await execute("tar", ["-xzf", archive], { cwd: extracted });

      const failure = await execute(
        process.execPath,
        [join(extracted, "package/bin/widefleet.mjs"), "--version"],
        { env: environment },
      ).then(
        () => null,
        (cause: unknown) => z.object({ code: z.number(), stderr: z.string() }).parse(cause),
      );

      expect(failure?.code).toBe(1);
      expect(failure?.stderr).toContain(`widefleet-${platform.name} is missing`);
      expect(failure?.stderr).toContain("optional dependencies enabled");
    });
  },
);

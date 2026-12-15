import { runtimeIdentity } from "../runtime-identity.ts";
import { chromium } from "@playwright/test";
import { build } from "esbuild";
import { and, eq } from "drizzle-orm";
import { organizationRuntimes, jobs } from "../../src/lib/server/schema.ts";
import { createHash } from "node:crypto";
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import * as contract from "@platform/contracts";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer as createBridge, connect } from "node:net";
import { createServer, request as upstreamRequest } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiResource } from "../../src/lib/server/auth-options.ts";
import { hashAsset } from "../../src/lib/server/asset-hash.ts";
import { createTestEnvironment } from "../environment.ts";
import { startCliRegistry } from "../cli-registry.ts";

const execute = promisify(execFile);

const root = fileURLToPath(new URL("../../../../", import.meta.url));

const runRuntime = process.env["RUN_RUNTIME_TESTS"] === "1";

// Each local checkout can reserve its own control-plane/proxy ports.
const proxyPort = z.coerce
  .number()
  .int()
  .min(1025)
  .max(65534)
  .parse(process.env["RUNTIME_TEST_PORT"] ?? 25430);

const serverPort = proxyPort + 1;

describe.runIf(runRuntime)("CLI, agent and workerd with persistent D1/R2", () => {
  let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
  let server: ReturnType<typeof spawn>;
  let s3: S3Client;
  const network = `runtime-test-${crypto.randomUUID()}`;
  let state: string;
  let accessToken: string;
  let managementHeaders: Headers;
  let managementUserId: string;
  let agentToken: string;
  let organizationId: string;
  let proxy: ReturnType<typeof createServer>;
  const createdApps: string[] = [];
  const hostnames = new Map<string, string>();
  let serverLogs = "";
  let runtimeOrigin: string;
  let identity: Awaited<ReturnType<typeof runtimeIdentity>>;
  const runtimeControlToken = "runtime-test-auth-proxy-key-never-deploy";
  let rejectCompletion = false;
  let rejectHeartbeat = false;

  const bridge = createBridge((socket) => {
    const upstream = connect(proxyPort, "127.0.0.1");
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
    socket.pipe(upstream).pipe(socket);
  });

  const edgeName = `widefleet-access-test-${crypto.randomUUID()}`;
  let operation: { resolve: () => void; reject: (error: Error) => void } | undefined;
  let lostCompletions = 0;
  let cliExecutable: string;
  let appDirectory: string;
  const telemetryEnabled = false;

  const clientEnvironment = {
    ...process.env,
    // CPU-heavy documentation must not starve the CLI's HTTP connection tasks.
    TOKIO_WORKER_THREADS: "1",
    PATH: (process.env["PATH"] ?? "")
      .split(delimiter)
      .filter((entry) => !entry.startsWith(root))
      .join(delimiter),
    NODE_PATH: "",
  };

  const startServer = async () => {
    server = spawn(process.execPath, ["build"], {
      cwd: join(root, "apps/control-plane"),
      env: {
        ...process.env,
        ...environment.environment,
        NODE_ENV: "production",
        HOST: "127.0.0.1",
        PORT: String(serverPort),
        PROTOCOL_HEADER: "x-forwarded-proto",
        SHUTDOWN_TIMEOUT: "1",
        BODY_SIZE_LIMIT: "100M",
        CLICKHOUSE_URL: telemetryEnabled ? "http://127.0.0.1:25481" : undefined,
        CLICKHOUSE_PASSWORD: "local-reader-only",
        OTEL_COLLECTOR_URL: "http://127.0.0.1:25482",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    server.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      serverLogs += chunk;
    });
    server.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      serverLogs += chunk;
    });
    await vi.waitFor(
      async () => {
        if (server.exitCode !== null) throw new Error(serverLogs);
        expect((await fetch(`${environment.configuration.PLATFORM_URL}/healthz`)).ok).toBe(true);
      },
      { timeout: 15_000 },
    );
  };

  const stopServer = async () => {
    if (server?.exitCode === null) {
      const exited = once(server, "exit");
      const timeout = setTimeout(() => server.kill("SIGKILL"), 5000);
      server.kill("SIGTERM");
      await exited;
      clearTimeout(timeout);
    }
  };

  const request = async <T>(
    path: string,
    method: "GET" | "POST" | "DELETE" | "PATCH",
    body?: T,
  ) => {
    const headers = {
      authorization: `Bearer ${accessToken}`,
      origin: environment.configuration.PLATFORM_URL,
      "x-forwarded-proto": "http",
      "content-type": "application/json",
    };

    const options: RequestInit = { method, headers };

    if (body !== undefined) {
      if (method === "GET") throw new Error("GET cannot have a body");
      options.body = JSON.stringify(body);
    }

    const response = await fetch(
      `${environment.configuration.PLATFORM_URL}/api/v1${path}`,
      options,
    );

    if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);

    return response;
  };

  beforeAll(async () => {
    environment = await createTestEnvironment(`http://localhost:${proxyPort}`);
    state = await mkdtemp(join(tmpdir(), "platform-runtime-test-"));
    await writeFile(join(state, "auth-key"), "runtime-test-auth-proxy-key-never-deploy");
    const bucket = `runtime-test-${crypto.randomUUID()}`;
    await execute("docker", ["network", "create", network]);
    await execute("docker", [
      "run",
      "--name",
      network,
      "--network",
      network,
      "--network-alias",
      "storage",
      "-d",
      "--publish",
      "127.0.0.1::9000",
      "-e",
      "RUSTFS_ACCESS_KEY=local-tests",
      "-e",
      "RUSTFS_SECRET_KEY=local-tests-only",
      "-e",
      "RUSTFS_CONSOLE_ENABLE=false",
      "-e",
      "RUSTFS_ADDRESS=:9000",
      "--tmpfs",
      "/data:uid=10001,gid=10001",
      "--tmpfs",
      "/logs:uid=10001,gid=10001",
      "rustfs/rustfs:1.0.1@sha256:1803faef57627e2d9c2e7d89d655d712ddded5389040054987163043fecb6a3c",
    ]);
    environment.configuration.S3_ENDPOINT =
      "http://" + (await execute("docker", ["port", network, "9000/tcp"])).stdout.trim();
    environment.environment.S3_ENDPOINT = environment.configuration.S3_ENDPOINT;
    environment.configuration.S3_BUCKET = bucket;
    environment.environment.S3_BUCKET = bucket;
    s3 = new S3Client({
      endpoint: environment.configuration.S3_ENDPOINT,
      region: "us-east-1",
      forcePathStyle: true,
      credentials: { accessKeyId: "local-tests", secretAccessKey: "local-tests-only" },
    });
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));

    const person = environment.users.createUser({
      name: "Runtime Test",
      email: "runtime@example.test",
    });

    managementUserId = person.id;
    await environment.users.saveUser(person);
    await environment.linkMicrosoftUser(person.id, z.uuid().parse(environment.ownerSubject));
    managementHeaders = new Headers((await environment.users.login({ userId: person.id })).headers);
    managementHeaders.set("origin", environment.configuration.PLATFORM_URL);
    managementHeaders.set("x-forwarded-proto", "http");
    managementHeaders.set("content-type", "application/json");
    const now = Math.floor(Date.now() / 1000);
    accessToken = (
      await environment.auth.api.signJWT({
        body: {
          payload: {
            sub: person.id,
            reference_id: `user:${person.id}`,
            aud: apiResource(environment.configuration),
            iss: `${environment.configuration.PLATFORM_URL}/api/auth`,
            iat: now,
            exp: now + 900,
            scope: "platform:read platform:write network:manage",
          },
        },
      })
    ).token;
    managementHeaders.delete("cookie");
    managementHeaders.set("authorization", `Bearer ${accessToken}`);
    // A private fixture proxy supplies the same trusted protocol header as Traefik.
    // The real CLI sends only its public Origin and never forges proxy headers.
    proxy = createServer((incoming, outgoing) => {
      // Let the real embedded executor claim one job per test step.
      if (incoming.url?.endsWith("/jobs/claim") && !operation) {
        incoming.resume();
        outgoing.writeHead(200, { "content-type": "application/json" }).end("null");

        return;
      }

      if (rejectHeartbeat && incoming.url?.endsWith("/heartbeat")) {
        incoming.resume();
        outgoing.writeHead(503).end("Synthetic heartbeat failure");

        return;
      }

      if (rejectCompletion && incoming.url?.endsWith("/complete")) {
        incoming.resume();
        outgoing.writeHead(503).end("Synthetic lost completion");

        if (++lostCompletions === 3) operation?.reject(new Error("Lost completion"));

        return;
      }

      const completion = incoming.url?.endsWith("/complete") ? operation : undefined;
      let body = "";

      if (completion)
        incoming.on("data", (chunk: Buffer) => {
          body += chunk.toString();
        });

      const upstream = upstreamRequest(
        {
          hostname: "127.0.0.1",
          port: serverPort,
          path: incoming.url,
          method: incoming.method,
          headers: { ...incoming.headers, "x-forwarded-proto": "http" },
        },
        (response) => {
          outgoing.writeHead(response.statusCode ?? 502, response.headers);

          if (completion && response.statusCode === 200) {
            response.on("end", () => {
              const result = z
                .object({ outcome: z.string(), message: z.string() })
                .parse(JSON.parse(body));

              if (result.outcome === "failed") completion.reject(new Error(result.message));
              else completion.resolve();
            });
          }

          response.pipe(outgoing);
        },
      );

      upstream.on("error", () => outgoing.writeHead(502).end());
      incoming.pipe(upstream);
    });
    proxy.listen(proxyPort, "127.0.0.1");
    await once(proxy, "listening");
    const [execution] = await environment.database.db.select().from(organizationRuntimes);

    if (!execution) throw new Error("Missing execution");
    organizationId = execution.organizationId;
    identity = await runtimeIdentity("apps.localhost", ["finance"], ["engineering"]);
    await mkdir(join(state, organizationId), { recursive: true });
    await writeFile(
      join(state, "installation.json"),
      JSON.stringify({ organizationId, controlToken: runtimeControlToken }),
    );
    await writeFile(
      join(environment.environment.PLATFORM_RUNTIME_DIRECTORY, "control-token"),
      runtimeControlToken,
    );
    // Keep the test API on loopback, including on rootless Docker.
    const primary = `platform-execution-${organizationId}`;
    await mkdir(join(state, "routes"));
    bridge.listen(join(state, "api.sock"));
    await once(bridge, "listening");
    await execute("docker", [
      "run",
      "-d",
      "--name",
      primary + "-api",
      "--network",
      network,
      "--network-alias",
      primary,
      "--publish",
      `127.0.0.1:${proxyPort - 1}:8080`,
      "--volume",
      `${state}/api.sock:/api.sock`,
      "node:26.8.2-bookworm-slim@sha256:cd9f682fa2885cd1056e830424764158570061c59736a1da836bc3d73df095ae",
      "node",
      "-e",
      `const net = require('node:net'); net.createServer(s => {
        const upstream=net.connect('/api.sock');
        s.on('error',()=>upstream.destroy());
        upstream.on('error',()=>s.destroy());
        s.pipe(upstream).pipe(s);
      }).listen(${proxyPort},'127.0.0.1')`,
    ]);
    await startServer();

    const registration = z
      .object({ agent: contract.agent, token: z.string() })
      .parse(await (await request("/agents", "POST", { name: "Runtime fixture agent" })).json());

    agentToken = registration.token;
    await startRuntime();
    await publishIdentity();

    let archive = process.env["CLI_RELEASE_ARCHIVE"];
    const npmPackage = process.env["CLI_NPM_PACKAGE"];

    if (!archive && !npmPackage) {
      const packaged = await execute(
        process.execPath,
        [
          "tools/package-cli.ts",
          "--binary",
          "target/debug/widefleet",
          "--output",
          join(state, "release output"),
        ],
        { cwd: root, maxBuffer: 8 * 1024 * 1024 },
      );

      archive = packaged.stdout.trim();
    }

    if (npmPackage) {
      const pnpmHome = join(state, "pnpm home");
      const bin = join(pnpmHome, "bin");
      await mkdir(bin, { recursive: true });
      const registry = await startCliRegistry(npmPackage);

      try {
        await execute(
          "pnpm",
          [
            `--config.global-dir=${join(state, "global packages")}`,
            "add",
            "--global",
            "--ignore-scripts",
            "--registry",
            registry.url,
            `widefleet@${registry.version}`,
          ],
          {
            cwd: state,
            env: {
              ...clientEnvironment,
              PNPM_HOME: pnpmHome,
              PATH: `${bin}${delimiter}${clientEnvironment.PATH}`,
            },
            maxBuffer: 8 * 1024 * 1024,
          },
        );
      } finally {
        await registry.close();
      }

      cliExecutable = join(bin, "widefleet");
    } else {
      const installed = join(state, "installed CLI");
      await mkdir(installed);
      await execute("tar", [
        "-xzf",
        z.string().parse(archive),
        "-C",
        installed,
        "--strip-components=1",
      ]);
      cliExecutable = join(state, "widefleet-cli");
      await symlink(join(installed, "widefleet"), cliExecutable);
    }
  }, 120_000);

  afterAll(async () => {
    await stopServer();

    bridge.close();
    proxy?.closeAllConnections();

    if (proxy)
      await new Promise<void>((resolve, reject) =>
        proxy.close((error) => (error ? reject(error) : resolve())),
      );

    // Remove only app IDs created by this isolated fixture, including partial failures.
    if (organizationId) {
      const name = `platform-execution-${organizationId}`;
      await execute("docker", ["rm", "-f", name, name + "-api"]).catch(() => undefined);
    }

    if (s3) {
      while (true) {
        const page = await s3.send(
          new ListObjectsV2Command({ Bucket: environment.configuration.S3_BUCKET }),
        );

        const objects = (page.Contents ?? []).flatMap((entry) =>
          entry.Key ? [{ Key: entry.Key }] : [],
        );

        if (objects.length === 0) break;
        await s3.send(
          new DeleteObjectsCommand({
            Bucket: environment.configuration.S3_BUCKET,
            Delete: { Objects: objects },
          }),
        );
      }

      await s3.send(new DeleteBucketCommand({ Bucket: environment.configuration.S3_BUCKET }));
      s3.destroy();
    }

    await execute("docker", ["rm", "-f", network]).catch(() => undefined);
    await execute("docker", ["network", "rm", network]).catch(() => undefined);

    if (state) await rm(state, { recursive: true, force: true });
    await environment?.close();
  });

  const runtimeImage = process.env["PLATFORM_RUNTIME_IMAGE"] ?? "app-platform-runtime:0.1.0";

  const startRuntime = async (peer?: string, deployment = "") => {
    const primary = `platform-execution-${organizationId}`;
    await execute("docker", [
      "run",
      "-d",
      "--name",
      peer ?? primary,
      ...(peer ? ["--env", `PLATFORM_DEPLOYMENT=${deployment}`] : []),
      "--user=0",
      "--network",
      peer ? network : `container:${primary}-api`,
      "--entrypoint",
      "sh",
      ...(peer
        ? []
        : [
            "--volume",
            `${state}/auth-key:/runtime-config/control-token:ro`,
            "--volume",
            `${state}/routes:/routes`,
            "--env",
            `PLATFORM_URL=${environment.configuration.PLATFORM_URL}`,
            "--env",
            `PLATFORM_AGENT_TOKEN=${agentToken}`,
            "--env",
            "PLATFORM_AGENT_POLL_SECONDS=1",
            "--env",
            `PLATFORM_RUNTIME_CONTAINER=${primary}`,
            "--env",
            "PLATFORM_ROUTING_DIRECTORY=/routes",
            "--env",
            "TLS_MODE=cloudflare",
            "--env",
            `PLATFORM_PROXY_URL=https://${edgeName}:8443`,
            "--env",
            "PLATFORM_APP_RUNTIME_URL=http://127.0.0.1:8080",
            "--env",
            "PLATFORM_RUNTIME_PLATFORM_URL=http://telemetry.invalid",
            "--env",
            "PLATFORM_USAGE_REPORTING=false",
            "--env",
            "PLATFORM_CRASH_REPORTING=false",
          ]),
      "--volume",
      `${state}/${peer ?? organizationId}:/state`,
      "--volume",
      `${state}/installation.json:/runtime-config/installation.json:ro`,
      "--env",
      `APP_DOMAIN=${environment.configuration.APP_DOMAIN}`,
      "--env",
      "FLEET_S3_ENDPOINT=http://storage:9000",
      "--env",
      `FLEET_S3_BUCKET=${environment.configuration.S3_BUCKET}`,
      "--env",
      "FLEET_S3_ACCESS_KEY_ID=local-tests",
      "--env",
      "FLEET_S3_SECRET_ACCESS_KEY=local-tests-only",
      runtimeImage,
      "-ec",
      'exec platform-runtime --cluster-addr=0.0.0.0:8081 --cluster-advertise="$(hostname -i):8081"',
    ]);

    if (peer) {
      await vi.waitFor(
        async () => {
          await execute("docker", [
            "exec",
            peer,
            "curl",
            "--fail",
            "--silent",
            "-H",
            `Authorization: Bearer ${runtimeControlToken}`,
            "http://127.0.0.1:8080/.well-known/widefleet/runtime",
          ]);
        },
        { timeout: 45_000 },
      );

      return;
    }

    runtimeOrigin = `http://127.0.0.1:${proxyPort - 1}`;
    await vi.waitFor(
      async () =>
        expect(
          (
            await fetch(`${runtimeOrigin}/.well-known/widefleet/runtime`, {
              headers: { authorization: `Bearer ${runtimeControlToken}` },
            })
          ).status,
        ).toBe(200),
      { timeout: 45_000 },
    );
  };

  const publishIdentity = async () => {
    expect(
      (
        await fetch(
          `${runtimeOrigin}/.well-known/widefleet/auth/organizations/widefleet/configuration`,
          {
            method: "PUT",
            headers: { authorization: `Bearer ${runtimeControlToken}` },
            body: JSON.stringify(identity.configuration),
          },
        )
      ).status,
    ).toBe(204);
  };

  const agent = async () => {
    if (operation) throw new Error("Overlapping fixture jobs");
    const since = new Date().toISOString();
    lostCompletions = 0;
    const timeout = setTimeout(() => operation?.reject(new Error("Executor timed out")), 120_000);

    try {
      await new Promise<void>((resolve, reject) => {
        operation = { resolve, reject };
      });
    } finally {
      clearTimeout(timeout);
      operation = undefined;
    }

    return execute("docker", ["logs", "--since", since, `platform-execution-${organizationId}`]);
  };

  const createApp = async (slug: string, parentId: string | null = null, previewName?: string) => {
    const app = contract.app.parse(
      await (
        await request("/apps", "POST", { slug, displayName: slug, parentId, previewName })
      ).json(),
    );

    createdApps.push(app.id);
    hostnames.set(app.id, app.hostname);

    return app;
  };

  const publish = async (
    appId: string,
    version: string,
    source?: string,
    bindings?: z.infer<typeof contract.workerBinding>[],
  ) => {
    const bytes = Buffer.from("static asset");
    const hash = hashAsset("/note.txt", bytes);

    const session = contract.uploadSession.parse(
      await (
        await request(`/apps/${appId}/assets-upload-session`, "POST", {
          manifest: { "/note.txt": { hash, size: bytes.length } },
        })
      ).json(),
    );

    if (session.missing.length) {
      const response = await fetch(
        `${environment.configuration.PLATFORM_URL}/api/v1/apps/${appId}/assets/${session.id}/${hash}`,
        {
          method: "PUT",
          headers: {
            authorization: `Bearer ${accessToken}`,
            origin: environment.configuration.PLATFORM_URL,
            "x-forwarded-proto": "http",
          },
          body: bytes,
        },
      );

      expect(response.status).toBe(200);
    }

    const code =
      source ??
      `export default { async fetch(request, env) {
      const url = new URL(request.url);
      if (url.pathname === '/note.txt') return env.ASSETS.fetch(request);
      await env.DB.prepare('CREATE TABLE IF NOT EXISTS counter (id INTEGER PRIMARY KEY, value INTEGER NOT NULL)').run();
      if (request.method === 'POST') {
        await env.DB.prepare('INSERT INTO counter (id, value) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET value = value + 1').run();
        await env.FILES.put('photo', 'saved-file');
      }
      const row = await env.DB.prepare('SELECT value FROM counter WHERE id = 1').first();
      const file = await env.FILES.get('photo');
      return Response.json({ version: ${JSON.stringify(version)}, count: row?.value ?? 0, file: file ? await file.text() : null });
    } };`;

    const form = new FormData();
    form.set(
      "metadata",
      JSON.stringify({
        main_module: "worker.js",
        compatibility_date: "2026-10-01",
        compatibility_flags: ["nodejs_als"],
        bindings: bindings ?? [
          {
            type: "d1",
            name: "DB",
            database_name: "notes",
            database_id: "same-logical-id-in-every-fixture-app",
          },
          { type: "r2_bucket", name: "FILES", bucket_name: "files" },
        ],
        assets: { upload_session: session.id, binding: "ASSETS" },
      }),
    );
    form.set("worker.js", new Blob([code], { type: "application/javascript+module" }), "worker.js");

    const response = await fetch(
      `${environment.configuration.PLATFORM_URL}/api/v1/apps/${appId}/worker`,
      {
        method: "PUT",
        headers: {
          authorization: `Bearer ${accessToken}`,
          origin: environment.configuration.PLATFORM_URL,
          "x-forwarded-proto": "http",
          "idempotency-key": crypto.randomUUID(),
        },
        body: form,
      },
    );

    if (!response.ok) throw new Error(await response.text());

    return contract.deployment.parse(await response.json());
  };

  const appRequest = (
    appId: string,
    method = "GET",
    path = "/",
    node = `platform-execution-${organizationId}`,
  ) =>
    execute("docker", [
      "exec",
      node,
      "curl",
      "--silent",
      "--show-error",
      "--fail",
      "--max-time",
      "15",
      "-X",
      method,
      "-H",
      `Host: ${hostnames.get(appId)}`,
      "-H",
      "X-Forwarded-Proto: https",
      "-H",
      `Cookie: ${identity.cookie}`,
      ...(path === "/.well-known/widefleet/ready"
        ? ["-H", `Authorization: Bearer ${runtimeControlToken}`]
        : []),
      `http://127.0.0.1:8080${path}`,
    ]);

  const appState = async (appId: string, method = "GET") =>
    z
      .object({ version: z.string(), count: z.number(), file: z.string().nullable() })
      .parse(JSON.parse((await appRequest(appId, method)).stdout));

  const cli = (...args: string[]) =>
    execute(cliExecutable, args, {
      cwd: appDirectory,
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
      env: {
        ...clientEnvironment,
        PLATFORM_URL: environment.configuration.PLATFORM_URL,
        PLATFORM_ACCESS_TOKEN: accessToken,
      },
    });

  const manageRuntime = async (path: string, body?: z.infer<typeof contract.runtimeRelease>) => {
    const response = await fetch(`${environment.configuration.PLATFORM_URL}/api/v1${path}`, {
      method: body ? "PUT" : "GET",
      headers: managementHeaders,
      body: body ? JSON.stringify(body) : null,
    });

    if (!response.ok) throw new Error(await response.text());

    return z.json().parse(await response.json());
  };

  const bundledRuntime = async () =>
    contract.runtimeRelease.parse(
      JSON.parse(
        await readFile(new URL(import.meta.resolve("@platform/app-runtime/release")), "utf8"),
      ),
    );

  const installed = async () => ({ runtime: await bundledRuntime() });

  const wrappedRuntime = async (version: string, wrapper: string) => {
    const runtime = await bundledRuntime();
    const directory = await mkdtemp(join(state, "wrapped-runtime-"));

    for (const module of runtime.modules)
      await writeFile(
        join(directory, module.name === runtime.main ? "fixture-original.js" : module.name),
        module.source,
      );

    const bundled = await build({
      stdin: { contents: wrapper, resolveDir: directory },
      bundle: true,
      format: "esm",
      platform: "neutral",
      external: ["cloudflare:workers", "cloudflare:workflows", "node:*"],
      write: false,
    });

    const source = bundled.outputFiles[0]?.text;

    if (!source) throw new Error("Missing bundled runtime fixture");

    return {
      ...runtime,
      version,
      modules: [
        { name: runtime.main, source, sha256: createHash("sha256").update(source).digest("hex") },
      ],
    };
  };

  it("rejects a mismatched runtime container before changing the deployment", async () => {
    appDirectory = state;

    const key = {
      Bucket: environment.configuration.S3_BUCKET,
      Key: `organizations/${organizationId}/workerd/current.json`,
    };

    const before = await s3.send(new GetObjectCommand(key));
    const pointer = await before.Body?.transformToString();
    await expect(
      execute("docker", [
        "run",
        "--rm",
        "--network",
        network,
        "--user=0",
        "--volume",
        `${state}/installation.json:/runtime-config/installation.json:ro`,
        "--env",
        "FLEET_S3_ENDPOINT=http://storage:9000",
        "--env",
        `FLEET_S3_BUCKET=${environment.configuration.S3_BUCKET}`,
        "--env",
        "FLEET_S3_ACCESS_KEY_ID=local-tests",
        "--env",
        "FLEET_S3_SECRET_ACCESS_KEY=local-tests-only",
        runtimeImage,
        "--workerd=/bin/true",
      ]),
    ).rejects.toThrow("Installed runtime requires workerd");

    const after = await s3.send(
      new GetObjectCommand({
        Bucket: environment.configuration.S3_BUCKET,
        Key: `organizations/${organizationId}/workerd/current.json`,
      }),
    );

    expect(await after.Body?.transformToString()).toBe(pointer);
    expect(
      (
        await fetch(`${runtimeOrigin}/.well-known/widefleet/runtime`, {
          headers: { authorization: `Bearer ${runtimeControlToken}` },
        })
      ).status,
    ).toBe(200);
  }, 120_000);

  it("activates a runtime without apps and rolls it back through the CLI after replacing the executor", async () => {
    appDirectory = state;
    const original = await bundledRuntime();
    await manageRuntime("/runtime", original);
    await agent();
    expect(await manageRuntime("/runtime")).toMatchObject({
      activeVersion: original.version,
      state: "succeeded",
    });
    expect(createdApps).toHaveLength(0);
    const container = `platform-execution-${organizationId}`;

    const replacement = z
      .object({ agent: contract.agent, token: z.string() })
      .parse(await (await request("/agents", "POST", { name: "Replacement executor" })).json());

    agentToken = replacement.token;
    await execute("docker", ["rm", "-f", container]);
    await startRuntime();
    const first = (await execute("docker", ["inspect", "--format", "{{.Id}}", container])).stdout;
    const version = "0.1.2";

    const next = {
      ...original,
      version,
      modules: original.modules.map((module) => {
        const source = module.source.replaceAll(
          `runtimeVersion: ${JSON.stringify(original.version)}`,
          `runtimeVersion: ${JSON.stringify(version)}`,
        );

        return { ...module, source, sha256: createHash("sha256").update(source).digest("hex") };
      }),
    };

    const peer = `${container}-rollout`;

    const expectVersion = async (version: string) => {
      await vi.waitFor(
        async () => {
          const { stdout } = await execute("docker", [
            "exec",
            peer,
            "curl",
            "--fail",
            "--silent",
            "-H",
            `Authorization: Bearer ${runtimeControlToken}`,
            "http://127.0.0.1:8080/.well-known/widefleet/runtime",
          ]);

          expect(JSON.parse(stdout)).toMatchObject({ runtimeVersion: version });
        },
        { timeout: 45_000, interval: 500 },
      );
    };

    try {
      await startRuntime(peer);
      await expectVersion(original.version);
      await manageRuntime("/runtime", next);
      await agent();
      expect(await manageRuntime("/runtime")).toMatchObject({
        activeVersion: version,
        state: "succeeded",
      });
      expect((await execute("docker", ["inspect", "--format", "{{.Id}}", container])).stdout).toBe(
        first,
      );

      await expectVersion(original.version);

      const key = `organizations/${organizationId}/workerd`;

      const snapshot = await s3.send(
        new GetObjectCommand({
          Bucket: environment.configuration.S3_BUCKET,
          Key: `${key}/current.json`,
        }),
      );

      const body = await snapshot.Body?.transformToByteArray();

      if (!body) throw new Error("Missing runtime deployment");

      const digest = createHash("sha256").update(body).digest("hex");
      await s3.send(
        new PutObjectCommand({
          Bucket: environment.configuration.S3_BUCKET,
          Key: `${key}/deployments/${digest}`,
          Body: body,
        }),
      );
      await execute("docker", ["rm", "-f", peer]);
      await startRuntime(peer, digest);
      await expectVersion(version);

      const rollback = contract.runtimeStatus.parse(
        JSON.parse((await cli("runtime", "rollback", original.version, "--no-wait")).stdout),
      );

      expect(rollback.state).toBe("queued");
      await agent();
      expect(
        contract.runtimeStatus.parse(JSON.parse((await cli("runtime", "status")).stdout)),
      ).toMatchObject({ activeVersion: original.version, state: "succeeded" });
      await execute("docker", ["restart", peer]);
      await expectVersion(version);
      await execute("docker", ["rm", "-f", peer]);
      await startRuntime(peer);
      await expectVersion(original.version);
    } finally {
      await execute("docker", ["rm", "-f", peer]);
    }
  }, 180000);

  it("restores a failed runtime update and restarts from the last serving release without the control plane", async () => {
    const draft = await createApp("runtime-unpublished");
    const healthy = await createApp("runtime-a-healthy");
    const app = await createApp("runtime-z-failure");
    await publish(healthy.id, "healthy");
    await agent();
    await publish(app.id, "before");
    await agent();
    expect(await appState(app.id, "POST")).toMatchObject({ count: 1 });
    const current = await installed();

    // Runtime health and the first app pass, but the second app cannot load.
    // Accepting only the first snapshot would publish a broken execution release.
    const broken = await wrappedRuntime(
      "0.1.99",
      `
      import runtime from './fixture-original.js';
      export * from './fixture-original.js';
      export default { ...runtime, async fetch(request, env, ctx) {
        if (request.headers.get('x-widefleet-candidate')?.startsWith('${app.id}/'))
          return new Response('App loading failed', { status: 500 });
        const response = await runtime.fetch(request, env, ctx);
        if (new URL(request.url).pathname === '/.well-known/widefleet/runtime' && response.ok)
          return Response.json({ runtimeVersion: '0.1.99' });
        return response;
      } };
    `,
    );

    await manageRuntime("/runtime", broken);

    const [activation] = await environment.database.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.organizationId, organizationId), eq(jobs.state, "queued")));

    expect(activation?.appId).toBeNull();
    expect(activation?.kind).toBe("runtime");
    await expect(agent()).rejects.toThrow();
    expect(await appState(healthy.id)).toMatchObject({ version: "healthy" });
    expect(await appState(app.id)).toMatchObject({ version: "before", count: 1 });
    await stopServer();
    await execute("docker", ["restart", `platform-execution-${organizationId}`]);
    await vi.waitFor(
      async () => expect(await appState(app.id)).toMatchObject({ version: "before", count: 1 }),
      { timeout: 45000 },
    );
    await startServer();
    // Deletion must use the serving release, not the failed desired update.
    await request(`/apps/${app.id}`, "DELETE");
    await agent();
    await expect(appRequest(app.id)).rejects.toThrow("404");
    await manageRuntime("/runtime", current.runtime);
    await agent();
    await request(`/apps/${draft.id}`, "DELETE");
    await agent();
    await request(`/apps/${healthy.id}`, "DELETE");
    await agent();
  }, 120000);

  it("adds isolated storage without reloading either node and recovers after losing one node", async () => {
    const primary = `platform-execution-${organizationId}`;
    const peer = `${primary}-peer`;

    const started = async () =>
      (await execute("docker", ["inspect", "--format", "{{.State.StartedAt}}", primary, peer]))
        .stdout;

    const first = await createApp("storage-a");
    await publish(
      first.id,
      "before",
      "export default { fetch() { return new Response('before') } }",
      [],
    );
    await agent();

    try {
      await startRuntime(peer);

      const ingress = async (path: string, ...headers: string[]) =>
        (
          await execute("docker", [
            "exec",
            peer,
            "curl",
            "--silent",
            "--show-error",
            "--unix-socket",
            "/state/public.sock",
            "-H",
            `Host: ${first.hostname}`,
            "-H",
            "X-Forwarded-Proto: https",
            "-H",
            `Cookie: ${identity.cookie}`,
            "-H",
            `Authorization: Bearer ${runtimeControlToken}`,
            "--write-out",
            ":%{http_code}",
            ...headers,
            `http://localhost${path}`,
          ])
        ).stdout;

      expect(await ingress("/.well-known/widefleet/runtime")).toBe(":404");
      expect(await ingress("/", "-H", "X-Widefleet-Candidate: invalid")).toBe(":404");
      expect(await ingress("/")).toBe("before:200");
      const before = await started();

      const source = `export default { async fetch(request, env) {
        const key = "x".repeat(512);
        if (new URL(request.url).pathname === "/oversize") {
          let count = 0;
          try {
            await env.KV.put("large", new ReadableStream({
              pull(controller) {
                if (++count > 27) controller.close();
                else controller.enqueue(new Uint8Array(1024 * 1024));
              },
            }));
          } catch {
            return Response.json({ rejected: true, stored: await env.KV.get("large") });
          }
          return Response.json({ rejected: false });
        }
        if (request.method === "POST") {
          await env.DB.exec("CREATE TABLE sample (value TEXT)");
          await env.DB.prepare("INSERT INTO sample VALUES (?)").bind(env.TAG).run();
          await env.KV.put(key,env.TAG,{metadata:{owner:env.TAG},expirationTtl:3600});
          const upload = await env.FILES.createMultipartUpload("a//b");
          await upload.complete([await upload.uploadPart(1,env.TAG)]);
        }
        if (request.method === "PUT") {
          const value = env.TAG + "-updated";
          await env.DB.prepare("UPDATE sample SET value = ?").bind(value).run();
          await env.KV.put(key, value, {metadata:{owner:value}});
          await env.FILES.put("a//b", value);
        }
        const item = await env.KV.getWithMetadata(key);
        const file = await env.FILES.get("a//b");
        return Response.json([
          await env.DB.prepare("SELECT value FROM sample").first("value"),
          item.value, item.metadata.owner, (await env.KV.get([key])).get(key),
          file.key, await file.text(), (await env.FILES.list({prefix:"a/"})).objects.map(o=>o.key),
          "WIDEFLEET_STORAGE" in env,
        ]);
      }}`;

      const second = await createApp("storage-b");
      const apps = [first, second];

      for (const app of apps) {
        await publish(app.id, "storage", source, [
          { type: "plain_text", name: "TAG", text: app.slug },
          { type: "d1", name: "DB", database_name: "sample" },
          { type: "kv_namespace", name: "KV", id: "sample" },
          { type: "r2_bucket", name: "FILES", bucket_name: "sample" },
        ]);
        const result = await agent();
        expect(result.stdout + result.stderr).not.toContain(
          "Publishing the shared fleet's native configuration",
        );
      }

      await appRequest(first.id, "POST", "/", primary);
      await appRequest(second.id, "POST", "/", peer);

      const verify = async (id: string, value: string, node: string) => {
        const result = await appRequest(id, "GET", "/", node);
        expect(JSON.parse(result.stdout)).toEqual([
          value,
          value,
          value,
          value,
          "a//b",
          value,
          ["a//b"],
          false,
        ]);
      };

      for (const app of apps) {
        await verify(app.id, app.slug, primary);
        await verify(app.id, app.slug, peer);
      }

      const oversized = await appRequest(first.id, "GET", "/oversize");
      expect(JSON.parse(oversized.stdout)).toEqual({ rejected: true, stored: null });

      expect(await started()).toEqual(before);
      // The peer first wrote this app's data. Lose that process without a graceful handoff.
      await execute("docker", ["kill", peer]);
      await vi.waitFor(() => verify(second.id, second.slug, primary), {
        timeout: 65_000,
        interval: 500,
      });
      await appRequest(second.id, "PUT");
      await execute("docker", ["start", peer]);
      await vi.waitFor(() => verify(second.id, second.slug + "-updated", peer), {
        timeout: 45_000,
        interval: 500,
      });
      await verify(first.id, first.slug, peer);

      for (const { id } of apps) {
        await request(`/apps/${id}`, "DELETE");
        await agent();
      }
    } finally {
      await execute("docker", ["rm", "-f", peer]).catch(() => undefined);
    }
  }, 120_000);

  it("installs a release outside the workspace, initializes an independent app, deploys it and saves a note and photo", async () => {
    appDirectory = join(state, "independent app");
    // The installed command must initialize offline, without a platform URL or token.
    await execute(cliExecutable, ["init", appDirectory], {
      cwd: state,
      env: { PATH: clientEnvironment.PATH },
    });
    await expect(execute(cliExecutable, ["init", appDirectory], { cwd: state })).rejects.toThrow(
      "already exists",
    );
    expect(await readFile(join(appDirectory, "package.json"), "utf8")).not.toContain("workspace:");
    expect(await readFile(join(appDirectory, ".gitignore"), "utf8")).toContain("node_modules/");
    await execute("pnpm", ["install", "--frozen-lockfile"], {
      cwd: appDirectory,
      env: clientEnvironment,
      maxBuffer: 8 * 1024 * 1024,
    });
    await execute("pnpm", ["check"], {
      cwd: appDirectory,
      env: clientEnvironment,
      maxBuffer: 8 * 1024 * 1024,
    });

    // Exercise connection closure during type analysis without racing the
    // one-second status polling used by other deployment and migration commands.
    const keepAliveTimeout = proxy.keepAliveTimeout;
    const keepAliveTimeoutBuffer = proxy.keepAliveTimeoutBuffer;
    proxy.keepAliveTimeout = 1000;
    proxy.keepAliveTimeoutBuffer = 0;

    try {
      await cli("deploy", "--no-wait");
    } finally {
      proxy.keepAliveTimeout = keepAliveTimeout;
      proxy.keepAliveTimeoutBuffer = keepAliveTimeoutBuffer;
      proxy.closeIdleConnections();
    }

    const [app] = z.tuple([contract.appListEntry]).parse(JSON.parse((await cli("apps")).stdout));
    createdApps.push(app.id);
    hostnames.set(app.id, app.hostname);
    expect(app.slug).toBe("independent-app");
    expect(app.organizationId).toBe(organizationId);
    await agent();

    const history = z
      .array(contract.deployment)
      .parse(JSON.parse((await cli("history", app.id)).stdout));

    expect(history[0]?.status).toBe("succeeded");

    const curl = (...args: string[]) =>
      execute("docker", [
        "exec",
        `platform-execution-${organizationId}`,
        "curl",
        "--silent",
        "--show-error",
        "--fail-with-body",
        "--max-time",
        "15",
        "-H",
        `Cookie: ${identity.cookie}`,
        "-H",
        "X-Forwarded-Proto: https",
        "-H",
        `Host: ${app.hostname}`,
        "-H",
        `Origin: https://${app.hostname}`,
        ...args,
      ]);

    const initial = await curl("http://127.0.0.1:8080/");
    expect(initial.stdout).toContain("Angemeldet als Example User");

    const pixel = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8J0AAAAASUVORK5CYII=",
      "base64",
    );

    await writeFile(join(state, organizationId, "photo.png"), pixel);

    // The note is shared through the page's remote form, as the browser sends it.
    const form = z.string().parse(/action="\?\/remote=([^"]+)"/.exec(initial.stdout)?.[1]);

    const saved = await curl(
      "--form",
      `message/${form}=Persisted starter note`,
      "--form",
      `photo/${form}=@/state/photo.png;type=image/png`,
      `http://127.0.0.1:8080/_app/remote/${form}`,
    );

    const result = z
      .object({ type: z.literal("result"), data: z.string() })
      .parse(JSON.parse(saved.stdout));

    expect(result.data).not.toContain('"issues"');
    const updated = await curl("http://127.0.0.1:8080/");
    expect(updated.stdout).toContain("Persisted starter note");
    const photo = z.string().parse(/src="(\/photos\/[a-f0-9-]+)"/.exec(updated.stdout)?.[1]);

    const fetched = await curl(
      "-o",
      "/state/saved.png",
      "-w",
      "%{http_code}",
      `http://127.0.0.1:8080${photo}`,
    );

    expect(fetched.stdout).toBe("200");
    expect(await readFile(join(state, organizationId, "saved.png"))).toEqual(pixel);

    // A fresh checkout with the same name updates the same app without a local ID binding.
    const checkout = join(state, "fresh checkout");
    await execute(cliExecutable, ["init", checkout], {
      cwd: state,
      env: { PATH: clientEnvironment.PATH },
    });
    await cp(join(appDirectory, "wrangler.jsonc"), join(checkout, "wrangler.jsonc"));
    await execute("pnpm", ["install", "--frozen-lockfile"], {
      cwd: checkout,
      env: clientEnvironment,
      maxBuffer: 8 * 1024 * 1024,
    });
    appDirectory = checkout;
    await Promise.all([
      cli("deploy"),
      (async () => {
        await vi.waitFor(
          async () => {
            const deployments = z
              .array(contract.deployment)
              .parse(await (await request(`/apps/${app.id}/deployments`, "GET")).json());

            expect(deployments).toHaveLength(2);
            expect(deployments[0]?.status).toBe("queued");
          },
          { timeout: 20_000 },
        );
        await agent();
      })(),
    ]);
    expect((await curl("http://127.0.0.1:8080/")).stdout).toContain("Persisted starter note");
    expect(
      z.array(contract.appListEntry).parse(JSON.parse((await cli("apps")).stdout)),
    ).toHaveLength(1);

    const previewResult = contract.deployment
      .extend({ url: z.url(), source: contract.sourceRevision.nullable() })
      .parse(JSON.parse((await cli("preview", "--name", "review", "--no-wait", "--json")).stdout));

    const preview = contract.app.parse(
      await (await request(`/apps/${previewResult.appId}`, "GET")).json(),
    );

    createdApps.push(preview.id);
    hostnames.set(preview.id, preview.hostname);
    expect(preview.parentId).toBe(app.id);
    expect(preview.hostname).toBe(`review-${app.hostname}`);
    expect(previewResult.url).toBe(preview.url);
    expect(previewResult.source).toBeNull();
    await agent();

    const previewPage = await execute("docker", [
      "exec",
      `platform-execution-${organizationId}`,
      "curl",
      "--silent",
      "--show-error",
      "--fail-with-body",
      "--max-time",
      "15",
      "-H",
      `Host: ${preview.hostname}`,
      "-H",
      "X-Forwarded-Proto: https",
      "-H",
      `Cookie: ${identity.cookie}`,
      "http://127.0.0.1:8080/",
    ]);

    expect(previewPage.stdout).toContain("Angemeldet als Example User");
    expect(previewPage.stdout).not.toContain("Persisted starter note");
    expect(
      JSON.parse(await readFile(join(state, `routes/platform-app-${preview.id}.yaml`), "utf8")),
    ).toHaveProperty(["http", "routers", `platform-app-${preview.id}`, "tls"], {});
    expect((await curl("http://127.0.0.1:8080/")).stdout).toContain("Persisted starter note");
    await cli("delete", preview.id, "--yes");
    await agent();
    await cli("delete", app.id, "--yes");
    await agent();
    expect(
      z.array(contract.appListEntry).parse(JSON.parse((await cli("apps")).stdout)),
    ).toHaveLength(0);
  }, 360_000);

  it("bundles and deploys Node ESM imports, CommonJS builtins and Worker package exports with Node.js compatibility", async () => {
    appDirectory = join(state, "node compat app");
    const dependency = join(appDirectory, "node_modules/compat-fixture");
    await mkdir(dependency, { recursive: true });
    await mkdir(join(appDirectory, "public"));
    await writeFile(
      join(dependency, "package.json"),
      JSON.stringify({
        name: "compat-fixture",
        exports: { workerd: "./worker.cjs", browser: "./wrong.js", default: "./wrong.js" },
      }),
    );
    await writeFile(join(dependency, "wrong.js"), 'throw new Error("Incorrect export condition");');
    await writeFile(
      join(dependency, "worker.cjs"),
      `const { basename } = require("path");
       const { Buffer } = require("node:buffer");
       exports.value = () => Buffer.from(basename("/app/cjs-ok")).toString();
       exports.load = (name) => require(name);`,
    );
    await writeFile(
      join(appDirectory, "worker.js"),
      `import { AsyncLocalStorage } from "node:async_hooks";
       import { createHash } from "node:crypto";
       import { Buffer } from "buffer";
       import { Readable } from "node:stream";
       import { join } from "path/posix";
       import dependency from "compat-fixture";

       const context = new AsyncLocalStorage();
       export default { fetch() {
         return context.run("request-context", async () => {
           let streamed = "";
           for await (const chunk of Readable.from(["node", "-stream"])) streamed += chunk;
           let missingCode;
           try { dependency.load("missing-fixture-module"); }
           catch (error) { missingCode = error.code; }
           return Response.json({
             context: context.getStore(),
             base64: Buffer.from("widefleet").toString("base64"),
             sha256: createHash("sha256").update("abc").digest("hex"),
             path: join("app", "data"),
             commonjs: dependency.value(),
             dynamicBuiltin: dependency.load("node:util").format("%s:%d", "ok", 3),
             globalBuffer: globalThis.Buffer.from("global").toString(),
             missingCode,
             streamed,
           });
         });
       } };`,
    );

    const configure = (flags: string[], date = "2026-10-01") =>
      writeFile(
        join(appDirectory, "wrangler.jsonc"),
        JSON.stringify({
          main: "worker.js",
          compatibility_date: date,
          compatibility_flags: flags,
          assets: { directory: "public", binding: "ASSETS" },
        }),
      );

    const app = await createApp("node-compat");
    // Before 2026-08-04, Node.js compatibility needs the flag, as in Cloudflare Workers.
    await configure(["nodejs_als"], "2026-08-03");
    await expect(cli("deploy", app.id, "--no-wait")).rejects.toThrow("Worker bundling failed");
    await configure(["unsupported_flag"]);
    await expect(cli("deploy", app.id, "--no-wait")).rejects.toThrow(
      "Supported compatibility flags",
    );
    await configure(["nodejs_compat", "nodejs_compat"]);
    await expect(cli("deploy", app.id, "--no-wait")).rejects.toThrow(
      "Compatibility flags must be unique",
    );
    expect(
      z.array(contract.deployment).parse(JSON.parse((await cli("history", app.id)).stdout)),
    ).toHaveLength(0);

    // From 2026-08-04, the compatibility date enables it without the flag.
    await configure([]);
    await cli("deploy", app.id, "--no-wait");
    await agent();
    expect(
      z.array(contract.deployment).parse(JSON.parse((await cli("history", app.id)).stdout))[0]
        ?.status,
    ).toBe("succeeded");
    expect(JSON.parse((await appRequest(app.id)).stdout)).toEqual({
      context: "request-context",
      base64: "d2lkZWZsZWV0",
      sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      path: "app/data",
      commonjs: "cjs-ok",
      dynamicBuiltin: "ok:3",
      globalBuffer: "global",
      missingCode: "MODULE_NOT_FOUND",
      streamed: "node-stream",
    });
    await cli("delete", app.id, "--yes");
    await agent();
  }, 180_000);

  it("keeps staged KV bindings private through an interrupted deployment", async () => {
    const publicationMessage = "Publishing the shared fleet's native configuration";
    appDirectory = join(state, "capabilities app");
    await mkdir(join(appDirectory, "public"), { recursive: true });
    await cp(join(root, "packages/app-runtime/fixtures/app.ts"), join(appDirectory, "worker.ts"));

    const config = {
      main: "worker.ts",
      compatibility_date: "2026-10-01",
      compatibility_flags: ["nodejs_compat"],
      assets: { directory: "public", binding: "ASSETS" },
      d1_databases: [{ binding: "DB", database_name: "fixture" }],
      r2_buckets: [{ binding: "FILES", bucket_name: "fixture" }],
      kv_namespaces: [{ binding: "KV", id: "fixture" }],
    };

    const app = await createApp("capabilities");
    const file = join(appDirectory, "wrangler.jsonc");

    await writeFile(file, JSON.stringify({ ...config, triggers: { crons: ["0 6 * * *"] } }));
    await expect(cli("deploy", app.id, "--no-wait")).rejects.toThrow("Workflow schedules");
    await writeFile(file, JSON.stringify(config));
    await cli("deploy", app.id, "--no-wait");
    const initial = await agent();
    expect(initial.stdout + initial.stderr).not.toContain(publicationMessage);

    const read = async (path: string) =>
      z.json().parse(JSON.parse((await appRequest(app.id, "GET", path)).stdout));

    expect(await read("/?operation=kv")).toMatchObject({
      bytes: [0, 128, 255],
      count: 3,
      bulk: [
        ["stream", "stream"],
        ["delete", null],
        ["__proto__", "ordinary key"],
      ],
      bulkJson: [
        ["json", { value: { ok: true }, metadata: { kind: "fixture" } }],
        ["delete", { value: null, metadata: null }],
      ],
    });

    const currentPackages = await installed();

    const wrapper = `
      import runtime from './fixture-original.js';
      export * from './fixture-original.js';
      export default { ...runtime, async fetch(request, env, ctx) {
        if (request.headers.has('x-widefleet-candidate') && await env.WIDEFLEET_PACKAGES.get('_fixture/hold')) {
          await env.WIDEFLEET_PACKAGES.put('_fixture/waiting', request.headers.get('x-widefleet-candidate'));
          while (await env.WIDEFLEET_PACKAGES.get('_fixture/hold')) await new Promise(resolve => setTimeout(resolve, 25));
        }
        if (new URL(request.url).pathname === '/fixture/pending-resource') {
          const store = env.WIDEFLEET_PACKAGES;
          const waiting = await store.get('_fixture/waiting');
          const candidate = waiting && await (await store.get('versions/' + await waiting.text() + '.json')).json();
          const active = await (await store.get('hosts/${app.hostname}.json')).json();
          return Response.json({
            staged: candidate?.nativeBindings.TEMP ?? null,
            serving: active.nativeBindings.TEMP ?? null,
          });
        }
        const response = await runtime.fetch(request, env, ctx);
        if (new URL(request.url).pathname === '/.well-known/widefleet/runtime' && response.ok) return Response.json({ runtimeVersion: '0.1.98' });
        return response;
      } };
    `;

    await manageRuntime("/runtime", await wrappedRuntime("0.1.98", wrapper));
    await agent();

    const marker = (name: string) =>
      `organizations/${organizationId}/workerd/v1/services/r2/widefleet-packages/_fixture/${name}`;

    const hold = () =>
      s3.send(
        new PutObjectCommand({
          Bucket: environment.configuration.S3_BUCKET,
          Key: marker("hold"),
          Body: "yes",
        }),
      );

    const release = () =>
      s3.send(
        new DeleteObjectsCommand({
          Bucket: environment.configuration.S3_BUCKET,
          Delete: { Objects: ["hold", "waiting"].map((name) => ({ Key: marker(name) })) },
        }),
      );

    const waiting = () =>
      vi.waitFor(
        async () => {
          expect(
            (
              await s3.send(
                new GetObjectCommand({
                  Bucket: environment.configuration.S3_BUCKET,
                  Key: marker("waiting"),
                }),
              )
            ).Body,
          ).toBeDefined();
        },
        { timeout: 15000 },
      );

    config.kv_namespaces = [
      { binding: "KV", id: "fixture" },
      { binding: "TEMP", id: "only-candidate" },
    ];
    await writeFile(file, JSON.stringify(config));
    await hold();
    await cli("deploy", app.id, "--no-wait");
    const interrupted = agent();
    void interrupted.catch(() => undefined);

    try {
      await waiting();
      expect(await read("/fixture/pending-resource")).toEqual({
        staged: `B_r${createHash("sha256").update(`${app.id}/kv/only-candidate`).digest("hex").slice(0, 40)}`,
        serving: null,
      });

      await execute("docker", ["kill", `platform-execution-${organizationId}`]);
      operation?.reject(new Error("Executor interrupted"));
      await expect(interrupted).rejects.toThrow();

      const [job] = await environment.database.db
        .select()
        .from(jobs)
        .where(and(eq(jobs.appId, app.id), eq(jobs.state, "running")));

      if (!job) throw new Error("Missing interrupted job");

      const completed = await fetch(
        `${environment.configuration.PLATFORM_URL}/api/v1/agent/jobs/${job.id}/complete`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${agentToken}`, "content-type": "application/json" },
          body: JSON.stringify({
            leaseToken: job.leaseToken,
            outcome: "failed",
            message: "Synthetic interruption during candidate validation",
          }),
        },
      );

      expect(completed.status).toBe(200);
    } finally {
      await release();
      await interrupted.catch(() => undefined);
      await execute("docker", ["start", `platform-execution-${organizationId}`]);
    }

    config.kv_namespaces = [{ binding: "KV", id: "fixture" }];
    await writeFile(file, JSON.stringify(config));
    await cli("deploy", app.id, "--no-wait");
    const recovered = await agent();
    expect(recovered.stdout + recovered.stderr).not.toContain(publicationMessage);
    expect(await read("/fixture/pending-resource")).toEqual({ staged: null, serving: null });
    await manageRuntime("/runtime", currentPackages.runtime);
    await agent();

    await cli("delete", app.id, "--yes");
    await agent();

    await expect(appRequest(app.id)).rejects.toThrow("404");
  }, 180000);

  it("enforces browser network grants through the deployed app and real Traefik", async () => {
    console.info("browser-network: starting");
    appDirectory = join(state, "browser app");
    await mkdir(join(appDirectory, "public"), { recursive: true });
    await cp(
      join(root, "packages/app-runtime/fixtures/browser.ts"),
      join(appDirectory, "worker.ts"),
    );
    await writeFile(
      join(appDirectory, "public/static.html"),
      "<!doctype html><title>Static network fixture</title><p>Static network fixture</p>",
    );
    await writeFile(
      join(appDirectory, "wrangler.jsonc"),
      JSON.stringify({
        main: "worker.ts",
        compatibility_date: "2026-10-01",
        assets: { directory: "public", binding: "ASSETS" },
      }),
    );
    const app = await createApp("browser-network");
    console.info("browser-network: created");
    await cli("deploy", app.id, "--no-wait");
    console.info("browser-network: deploying");
    await agent();
    console.info("browser-network: deployed");
    const edgeName = `widefleet-browser-test-${crypto.randomUUID()}`;
    const routePath = join(state, "routes/browser-fixture.yaml");
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    await execute("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      join(state, "browser-key.pem"),
      "-out",
      join(state, "browser-cert.pem"),
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
    ]);
    const received: string[] = [];

    // Synthetic external endpoints record requests independently of app storage.
    const resources = createHttpsServer(
      {
        key: await readFile(join(state, "browser-key.pem")),
        cert: await readFile(join(state, "browser-cert.pem")),
      },
      (request, response) => {
        const url = new URL(request.url ?? "/", "https://resources.localhost");

        if (!url.pathname.startsWith("/resource/")) {
          response.writeHead(404).end();

          return;
        }

        const kind = url.pathname.slice("/resource/".length);
        received.push(`${url.searchParams.get("phase")}:${request.headers.host}:${kind}`);
        response.setHeader("access-control-allow-origin", "*");
        response.setHeader("cache-control", "no-store");

        if (kind === "image") {
          response.setHeader("content-type", "image/svg+xml");
          response.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
        } else if (kind === "font") {
          // Request delivery matters here; decoding a real font is unnecessary.
          response.setHeader("content-type", "font/woff2");
          response.end("synthetic font bytes");
        } else response.end("fixture");
      },
    );

    try {
      resources.listen(0, "127.0.0.1");
      await once(resources, "listening");
      const resourcePort = z.object({ port: z.number() }).parse(resources.address()).port;
      // Use a real fixture login for this CSP test.
      await writeFile(
        routePath,
        JSON.stringify({
          http: {
            middlewares: {
              "fixture-host": {
                headers: {
                  customRequestHeaders: {
                    Host: app.hostname,
                    "X-Forwarded-Host": app.hostname,
                    Cookie: identity.cookie,
                  },
                },
              },
            },
            services: {
              "browser-fixture": {
                loadBalancer: {
                  servers: [{ url: `http://platform-execution-${organizationId}:8080` }],
                },
              },
            },
            routers: {
              app: {
                rule: `Host(\`${app.hostname}\`)`,
                priority: 1000,
                middlewares: ["fixture-host"],
                entryPoints: ["websecure"],
                tls: {},
                service: "browser-fixture",
              },
            },
          },
        }),
      );
      await execute("docker", [
        "run",
        "-d",
        "--name",
        edgeName,
        "--network",
        network,
        "--publish",
        "127.0.0.1::8443",
        "--volume",
        `${state}/routes:/routes:ro`,
        "traefik:v3.7.13@sha256:24841fe2de7304c149343d877d2923b4c8800a38ba015dea9174c23b20e344a0",
        "--entrypoints.websecure.address=:8443",
        "--providers.file.directory=/routes",
        "--providers.file.watch=true",
        "--providers.providersThrottleDuration=100ms",
      ]);
      const published = (await execute("docker", ["port", edgeName, "8443/tcp"])).stdout.trim();
      console.info("browser-network: Traefik started");
      const port = new URL(`https://${published}`).port;
      const origin = `https://${app.hostname}:${port}`;

      const destinations = [
        { host: "connect", grant: "connect" },
        { host: "images", grant: "image" },
        { host: "fonts", grant: "font" },
        { host: "denied", grant: "none" },
      ].map((destination) => ({
        ...destination,
        origin: `https://${destination.host}.localhost:${resourcePort}`,
      }));

      browser = await chromium.launch({
        args: ["--host-resolver-rules=MAP *.localhost 127.0.0.1"],
      });
      console.info("browser-network: Chromium started");
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      const page = await context.newPage();
      page.on("console", (message) => console.info("browser-network:", message.text()));
      const resourceEvents: string[] = [];
      page.on("response", (response) => {
        if (new URL(response.url()).pathname.startsWith("/resource/"))
          resourceEvents.push(`${response.status()} ${response.url()}`);
      });
      page.on("requestfailed", (request) => {
        if (new URL(request.url()).pathname.startsWith("/resource/"))
          resourceEvents.push(`${request.failure()?.errorText} ${request.url()}`);
      });
      await vi.waitFor(async () => expect((await page.goto(origin))?.status()).toBe(200), {
        timeout: 20000,
      });
      console.info("browser-network: app loaded");

      const probe = async (phase: string, grants: boolean) => {
        console.info("browser-network: probe", phase);

        const violations = await page.evaluate(
          async ({ destinations, phase }) => {
            const violations: string[] = [];

            const observe = (event: SecurityPolicyViolationEvent) => {
              violations.push(`${event.effectiveDirective}:${event.blockedURI}`);
            };

            document.addEventListener("securitypolicyviolation", observe);

            try {
              await Promise.all(
                destinations.flatMap((destination) =>
                  ["connect", "image", "font"].map(async (kind) => {
                    const url = `${destination.origin}/resource/${kind}?phase=${phase}`;

                    if (kind === "connect") await fetch(url).catch(() => null);
                    else if (kind === "font")
                      await new FontFace(`Fixture-${destination.host}`, `url(${url})`)
                        .load()
                        .catch(() => null);
                    else
                      await new Promise<void>((resolve) => {
                        const image = new Image();
                        image.onload = () => resolve();
                        image.onerror = () => resolve();
                        image.src = url;
                      });
                    console.info("completed resource", phase, destination.host, kind);
                  }),
                ),
              );
              console.info("resources completed", phase);
              await new Promise(requestAnimationFrame);
              console.info("animation completed", phase);

              return violations.sort();
            } finally {
              document.removeEventListener("securitypolicyviolation", observe);
            }
          },
          { destinations, phase },
        );

        const expectedBlocked = destinations.flatMap((destination) =>
          ["connect", "image", "font"].flatMap((kind) =>
            grants && destination.grant !== "none"
              ? []
              : [
                  `${kind === "image" ? "img" : kind}-src:${destination.origin}/resource/${kind}?phase=${phase}`,
                ],
          ),
        );

        expect(violations).toEqual(expectedBlocked.sort());

        expect(
          received.filter((entry) => entry.startsWith(`${phase}:`)).sort(),
          resourceEvents.join("\n"),
        ).toEqual(
          grants
            ? destinations
                .flatMap((destination) =>
                  destination.grant === "none"
                    ? []
                    : ["connect", "image", "font"].map(
                        (kind) => `${phase}:${new URL(destination.origin).host}:${kind}`,
                      ),
                )
                .sort()
            : [],
        );
        console.info("browser-network: probe completed", phase);
      };

      const response = await page.reload();
      const initialCsp = response?.headers()["content-security-policy"];
      expect(initialCsp).toContain("default-src 'self'");
      expect(initialCsp).not.toContain("default-src *");
      await probe("initial", false);

      const browserOrigins = destinations.flatMap((destination) =>
        destination.grant === "none" ? [] : [destination.origin],
      );

      await cli("network", "allow", ...browserOrigins, "--browser", "--app", app.slug, "--no-wait");
      console.info("browser-network: grants queued");
      await agent();
      console.info("browser-network: grants applied");
      await vi.waitFor(
        async () => {
          const response = await page.reload();
          expect(response?.headers()["content-security-policy"]).toContain(
            `connect-src 'self' ${[...browserOrigins].sort().join(" ")};`,
          );
        },
        { timeout: 10000 },
      );
      await probe("granted", true);
      const staticResponse = await page.goto(`${origin}/static`);
      expect(staticResponse?.status()).toBe(200);
      expect(staticResponse?.headers()["content-security-policy"]).toContain("default-src 'self'");
      await probe("static", true);

      await cli(
        "network",
        "allow",
        ...destinations.map((destination) => destination.origin),
        "--app",
        app.slug,
        "--no-wait",
      );
      console.info("browser-network: backend grants queued");
      await agent();
      console.info("browser-network: backend grants applied");
      await cli("network", "deny", ...browserOrigins, "--browser", "--app", app.slug, "--no-wait");
      console.info("browser-network: revocation queued");
      await agent();
      console.info("browser-network: revocation applied");
      await vi.waitFor(
        async () => {
          const response = await page.goto(origin);
          expect(response?.headers()["content-security-policy"]).toBe(initialCsp);
        },
        { timeout: 10000 },
      );
      await probe("revoked", false);
    } finally {
      console.info("browser-network: closing Chromium and Traefik");
      await browser?.close();
      await execute("docker", ["rm", "-f", edgeName]).catch(() => undefined);
      resources.closeAllConnections();

      if (resources.listening)
        await new Promise<void>((resolve, reject) =>
          resources.close((error) => (error ? reject(error) : resolve())),
        );
      console.info("browser-network: Chromium and Traefik closed");
    }

    await cli("delete", app.id, "--yes");
    console.info("browser-network: app deletion queued");
    await agent();
    console.info("browser-network: app deleted");
  }, 180000);

  it("deploys and reloads, isolates preview data, rolls back code, boots without the control plane and removes an app and its previews without deleting unrelated apps", async () => {
    const app = await createApp("runtime-notes");
    const first = await publish(app.id, "one");
    await agent();
    expect(await appState(app.id, "POST")).toEqual({
      version: "one",
      count: 1,
      file: "saved-file",
    });
    expect((await appRequest(app.id, "GET", "/note.txt")).stdout).toBe("static asset");

    const nativeBefore = await s3.send(
      new GetObjectCommand({
        Bucket: environment.configuration.S3_BUCKET,
        Key: `organizations/${organizationId}/workerd/current.json`,
      }),
    );

    const pointerBefore = await nativeBefore.Body?.transformToString();
    await publish(app.id, "two");
    // Queue a permission edit before the new code is active. Its later job must
    // pick up that code, not roll back to the deployment active at edit time.
    await cli("network", "allow", "https://api.example.test", "--app", app.slug, "--no-wait");
    await agent();
    await agent();
    expect(
      contract.networkState.parse(JSON.parse((await cli("network", "--app", app.slug)).stdout)),
    ).toMatchObject({
      state: "active",
      appliedRevision: 1,
      policy: { backend: ["https://api.example.test"] },
    });
    expect(await appState(app.id)).toEqual({ version: "two", count: 1, file: "saved-file" });

    const nativeAfter = await s3.send(
      new GetObjectCommand({
        Bucket: environment.configuration.S3_BUCKET,
        Key: `organizations/${organizationId}/workerd/current.json`,
      }),
    );

    expect(await nativeAfter.Body?.transformToString()).toBe(pointerBefore);
    const preview = await createApp("runtime-preview", app.id, "review");
    expect(preview.hostname).toBe(`review-${app.hostname}`);
    await publish(preview.id, "preview");
    await agent();
    expect(await appState(preview.id)).toEqual({ version: "preview", count: 0, file: null });
    expect(
      contract.networkState.parse(JSON.parse((await cli("network", "--app", preview.slug)).stdout))
        .policy,
    ).toEqual({ backend: [], browser: [] });
    expect(await appState(preview.id, "POST")).toEqual({
      version: "preview",
      count: 1,
      file: "saved-file",
    });

    const rollback = await fetch(
      `${environment.configuration.PLATFORM_URL}/api/v1/apps/${app.id}/rollback`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          origin: environment.configuration.PLATFORM_URL,
          "x-forwarded-proto": "http",
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
        },
        body: JSON.stringify({ artifactId: first.artifactId }),
      },
    );

    expect(rollback.status).toBe(200);
    await agent();
    expect(await appState(app.id)).toEqual({ version: "one", count: 1, file: "saved-file" });
    expect(
      JSON.parse((await appRequest(app.id, "GET", "/.well-known/widefleet/ready")).stdout),
    ).toMatchObject({ networkRevision: 1 });
    expect(
      contract.networkState.parse(JSON.parse((await cli("network", "--app", app.slug)).stdout)),
    ).toMatchObject({
      state: "active",
      revision: 1,
      appliedRevision: 1,
      policy: { backend: ["https://api.example.test"] },
    });
    expect(await readFile(join(state, "routes", `platform-app-${app.id}.yaml`), "utf8")).toContain(
      `http://platform-execution-${organizationId}:8080`,
    );
    await stopServer();
    await execute("docker", ["restart", `platform-execution-${organizationId}`]);
    await expect
      .poll(
        async () => {
          try {
            return await appState(app.id);
          } catch {
            return null;
          }
        },
        { timeout: 45_000 },
      )
      .toEqual({ version: "one", count: 1, file: "saved-file" });
    await startServer();
    // The original R2 bucket must also be cleaned after it is no longer bound.
    await publish(app.id, "new-bucket", undefined, [
      {
        type: "d1",
        name: "DB",
        database_name: "notes",
        database_id: "same-logical-id-in-every-fixture-app",
      },
      { type: "r2_bucket", name: "FILES", bucket_name: "replacement" },
    ]);
    await agent();
    expect(await appState(app.id, "POST")).toMatchObject({ count: 2, file: "saved-file" });
    const unrelated = await createApp("runtime-unrelated");
    await publish(unrelated.id, "unrelated");
    await agent();
    expect(await appState(unrelated.id, "POST")).toEqual({
      version: "unrelated",
      count: 1,
      file: "saved-file",
    });
    // Deletion must not read or parse another app's unrelated deployment history.
    await s3.send(
      new PutObjectCommand({
        Bucket: environment.configuration.S3_BUCKET,
        Key: `organizations/${organizationId}/workerd/v1/services/r2/widefleet-packages/versions/${unrelated.id}/unreadable.json`,
        Body: "unrelated history fixture",
      }),
    );
    await request(`/apps/${app.id}`, "DELETE");

    for (const target of [app, preview]) {
      expect(
        contract.app.parse(await (await request(`/apps/${target.id}`, "GET")).json()).state,
      ).toBe("deleting");
    }

    await agent();
    await expect(request(`/apps/${preview.id}`, "GET")).rejects.toThrow("404");
    expect(contract.app.parse(await (await request(`/apps/${app.id}`, "GET")).json()).state).toBe(
      "deleting",
    );
    await agent();
    const packages = `organizations/${organizationId}/workerd/v1/services/r2/widefleet-packages`;

    for (const target of [app, preview]) {
      for (const prefix of [
        `apps/${target.id}/`,
        `${packages}/hosts/${target.hostname}.json`,
        `${packages}/apps/${target.id}/`,
        `${packages}/versions/${target.id}/`,
        ...["files", "replacement"].map(
          (bucket) =>
            `organizations/${organizationId}/workerd/v1/services/r2/r${createHash("sha256").update(`${target.id}/r2/${bucket}`).digest("hex").slice(0, 40)}/`,
        ),
      ]) {
        expect(
          (
            await s3.send(
              new ListObjectsV2Command({
                Bucket: environment.configuration.S3_BUCKET,
                Prefix: prefix,
              }),
            )
          ).Contents ?? [],
        ).toHaveLength(0);
      }

      await expect(
        readFile(join(state, "routes", `platform-app-${target.id}.yaml`)),
      ).rejects.toThrow("ENOENT");
      await expect(request(`/apps/${target.id}`, "GET")).rejects.toThrow("404");
      await expect(appRequest(target.id)).rejects.toThrow("404");
    }

    const unrelatedHistory = await s3.send(
      new GetObjectCommand({
        Bucket: environment.configuration.S3_BUCKET,
        Key: `${packages}/versions/${unrelated.id}/unreadable.json`,
      }),
    );

    expect(await unrelatedHistory.Body?.transformToString()).toBe("unrelated history fixture");
    expect(await appState(unrelated.id)).toEqual({
      version: "unrelated",
      count: 1,
      file: "saved-file",
    });
  }, 180_000);
  it("runs explicit flat and Drizzle v1 migrations with atomic failures and durable retries", async () => {
    const app = await createApp("migration-runtime");
    const isolated = await createApp("migration-isolated");
    const databaseId = "é".repeat(65);

    const binding = contract.workerBinding.parse({
      type: "d1",
      name: "DB",
      database_name: "notes",
      database_id: databaseId,
    });

    const source = `export default { async fetch(request, env) {
      const tables = (await env.DB.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all()).results.map(row => row.name);
      const items = tables.includes('items') ? (await env.DB.prepare('SELECT id, note FROM items ORDER BY id').all()).results : [];
      const history = tables.includes('d1_migrations') ? (await env.DB.prepare('SELECT name FROM d1_migrations ORDER BY id').all()).results : [];
      return Response.json({ tables, items, history });
    } };`;

    const deployed = await publish(app.id, "migration", source, [binding]);
    await agent();
    await publish(isolated.id, "isolated", source, [binding]);
    await agent();
    const project = join(state, "migration-project");
    await mkdir(join(project, "migrations"), { recursive: true });

    const config = {
      name: app.slug,
      d1_databases: [
        {
          binding: "DB",
          database_name: "notes",
          database_id: databaseId,
          migrations_pattern: "migrations/**/*.sql",
        },
      ],
    };

    await writeFile(join(project, "wrangler.jsonc"), JSON.stringify(config));
    await writeFile(
      join(project, "migrations/2_initial.sql"),
      "CREATE TABLE items (id INTEGER PRIMARY KEY, note TEXT NOT NULL);\nINSERT INTO items VALUES (1, 'initial');",
    );
    await writeFile(
      join(project, "migrations/10_next.sql"),
      "INSERT INTO items VALUES (2, 'next');\n-- trailing comment without a newline",
    );

    const inspect = async (id = app.id) =>
      z
        .object({
          tables: z.array(z.string()),
          items: z.array(z.object({ id: z.number(), note: z.string() })),
          history: z.array(z.object({ name: z.string() })),
        })
        .parse(JSON.parse((await appRequest(id)).stdout));

    const migrate = async (
      action: "list" | "apply",
      options: {
        loseCompletion?: boolean;
        failHeartbeat?: boolean;
        damageArtifact?: "missing" | "truncated" | "oversized" | "modified";
      } = {},
    ) => {
      let commandFailure: Error | undefined;

      const operation = cli(
        "migrations",
        action,
        "DB",
        "--config",
        join(project, "wrangler.jsonc"),
      ).catch((cause: unknown) => {
        commandFailure = cause instanceof Error ? cause : new Error("Migration CLI failed");

        return commandFailure;
      });

      const queued = await vi.waitFor(
        async () => {
          if (commandFailure) throw commandFailure;

          const pending = await environment.database.db
            .select()
            .from(jobs)
            .where(
              and(eq(jobs.appId, app.id), eq(jobs.kind, "migrations"), eq(jobs.state, "queued")),
            );

          expect(pending).toHaveLength(1);
          const [job] = pending;

          if (!job) throw new Error("Missing migration job");

          return job;
        },
        { timeout: 10000 },
      );

      const reference = contract.migrationArtifact.parse(queued.migration);

      const object = {
        Bucket: environment.configuration.S3_BUCKET,
        Key: `apps/${app.id}/migrations/${reference.sha256}`,
      };

      let original: Uint8Array | undefined;

      if (options.damageArtifact) {
        const stored = await s3.send(new GetObjectCommand(object));
        original = await stored.Body?.transformToByteArray();

        if (!original) throw new Error("Missing migration artifact");
        expect(original.byteLength).toBe(reference.size);
        expect(createHash("sha256").update(original).digest("hex")).toBe(reference.sha256);

        if (options.damageArtifact === "missing") {
          await s3.send(
            new DeleteObjectsCommand({
              Bucket: object.Bucket,
              Delete: { Objects: [{ Key: object.Key }] },
            }),
          );
        } else {
          const changed =
            options.damageArtifact === "truncated"
              ? original.subarray(0, original.length - 1)
              : options.damageArtifact === "oversized"
                ? Buffer.concat([original, Buffer.from(" ")])
                : Buffer.from(Buffer.from(original).toString().replace("'initial'", "'altered'"));

          await s3.send(new PutObjectCommand({ ...object, Body: changed }));
        }
      }

      rejectCompletion = options.loseCompletion ?? false;
      rejectHeartbeat = options.failHeartbeat ?? false;

      try {
        await agent().catch(() => undefined);
      } finally {
        rejectCompletion = false;
        rejectHeartbeat = false;

        if (original) await s3.send(new PutObjectCommand({ ...object, Body: original }));
      }

      if (options.loseCompletion) {
        await environment.database.db
          .update(jobs)
          .set({ leaseUntil: new Date(0) })
          .where(eq(jobs.id, queued.id));
        await agent();
      }

      const result = await operation;

      if (result instanceof Error) throw result;

      return contract.migrationOperation.parse(JSON.parse(result.stdout));
    };

    const listed = await migrate("list");
    expect(listed.entries).toEqual([
      { name: "2_initial.sql", applied: false },
      { name: "10_next.sql", applied: false },
    ]);
    expect((await inspect()).tables).not.toContain("d1_migrations");

    for (const [damageArtifact, message] of [
      ["missing", "503"],
      ["truncated", "Artifact download is incomplete"],
      ["oversized", "Artifact download exceeds its declared size"],
      ["modified", "Migration artifact checksum mismatch"],
    ] as const) {
      await expect(migrate("apply", { damageArtifact })).rejects.toThrow(message);
      expect((await inspect()).tables).not.toContain("items");
      expect((await inspect()).tables).not.toContain("d1_migrations");
    }

    // The heartbeat races SQL execution. Any started file may commit before the
    // failure is reported; the separate agent test deterministically holds a
    // Docker command open to verify that completion waits for it.
    const interrupted = await migrate("apply", { failHeartbeat: true }).catch((cause: unknown) =>
      z.instanceof(Error).parse(cause),
    );

    const committed = await inspect();

    const expectedItems = [
      { id: 1, note: "initial" },
      { id: 2, note: "next" },
    ];

    if (interrupted instanceof Error) {
      expect(interrupted.message).toContain("503");
    } else {
      expect(interrupted.entries?.every((entry) => entry.applied)).toBe(true);
      expect(committed.items).toEqual(expectedItems);
    }

    expect(committed.items.length).toBeLessThanOrEqual(expectedItems.length);
    expect(committed.items).toEqual(expectedItems.slice(0, committed.items.length));
    expect(committed.history.map(({ name }) => name)).toEqual(
      ["2_initial.sql", "10_next.sql"].slice(0, committed.items.length),
    );
    expect(committed.tables.includes("items")).toBe(committed.items.length > 0);
    expect(committed.tables.includes("d1_migrations")).toBe(committed.items.length > 0);

    const applied = await migrate("apply", { loseCompletion: true });
    expect(applied.entries?.every((entry) => entry.applied)).toBe(true);
    expect((await inspect()).items).toEqual([
      { id: 1, note: "initial" },
      { id: 2, note: "next" },
    ]);
    await migrate("apply");
    expect((await inspect()).history).toHaveLength(2);
    expect((await inspect(isolated.id)).items).toEqual([]);

    const first = "20261008120000_broken";
    const later = "20261008130000_later";

    for (const folder of [first, later]) {
      await mkdir(join(project, "migrations", folder));
      await writeFile(join(project, "migrations", folder, "snapshot.json"), "{}");
    }

    await writeFile(
      join(project, "migrations", first, "migration.sql"),
      "CREATE TABLE broken (id INTEGER);\n--> statement-breakpoint\nINSERT INTO items VALUES (1, 'duplicate');",
    );
    await writeFile(
      join(project, "migrations", later, "migration.sql"),
      "INSERT INTO items VALUES (3, 'later');",
    );
    await expect(migrate("apply")).rejects.toThrow(first);
    expect((await inspect()).tables).not.toContain("broken");
    expect((await inspect()).history).toHaveLength(2);
    expect((await inspect()).items).toHaveLength(2);
    expect((await migrate("list")).entries?.slice(2)).toEqual([
      { name: `${first}/migration.sql`, applied: false },
      { name: `${later}/migration.sql`, applied: false },
    ]);
    await writeFile(
      join(project, "migrations", first, "migration.sql"),
      "CREATE TABLE broken (id INTEGER);\n--> statement-breakpoint\nINSERT INTO broken VALUES (1); /* trailing comment",
    );
    await migrate("apply");
    expect((await inspect()).history.map(({ name }) => name)).toEqual([
      "2_initial.sql",
      "10_next.sql",
      `${first}/migration.sql`,
      `${later}/migration.sql`,
    ]);
    expect((await inspect()).items).toHaveLength(3);
    await writeFile(
      join(project, "wrangler.jsonc"),
      JSON.stringify({
        ...config,
        d1_databases: config.d1_databases.map((database) => ({
          ...database,
          migrations_table: "D1_MIGRATIONS",
        })),
      }),
    );
    expect((await migrate("list")).entries?.every((entry) => entry.applied)).toBe(true);

    const transaction = "20261008140000_transaction";
    await mkdir(join(project, "migrations", transaction));

    for (const statement of ["BEGIN", "COMMIT", "ROLLBACK"]) {
      await writeFile(
        join(project, "migrations", transaction, "migration.sql"),
        `INSERT INTO items VALUES (4, 'must roll back');\n${statement};\nINSERT INTO missing_table VALUES (1);`,
      );
      await expect(migrate("apply")).rejects.toThrow("To execute a transaction");
      const remaining = await inspect();
      expect(remaining.items).toHaveLength(3);
      expect(remaining.history).toHaveLength(4);
      expect(remaining.history.map(({ name }) => name)).not.toContain(
        `${transaction}/migration.sql`,
      );
    }

    expect(
      contract.app.parse(await (await request(`/apps/${app.id}`, "GET")).json()).activeDeploymentId,
    ).toBe(deployed.id);

    const artifactPrefix = {
      Bucket: environment.configuration.S3_BUCKET,
      Prefix: `apps/${app.id}/migrations/`,
    };

    expect((await s3.send(new ListObjectsV2Command(artifactPrefix))).KeyCount).toBeGreaterThan(0);
    await request(`/apps/${app.id}`, "DELETE");
    await agent();
    expect((await s3.send(new ListObjectsV2Command(artifactPrefix))).KeyCount).toBe(0);
    expect((await inspect(isolated.id)).items).toEqual([]);
  }, 180000);
  // Occurrences take real minutes, so the scheduled app is deployed here and checked
  // after the following tests.
  let scheduledApp: Awaited<ReturnType<typeof createApp>>;
  let scheduledDirectory: string;

  const workflowOperation = async (...args: string[]) => {
    const queued = contract.workflowOperation.parse(
      JSON.parse((await cli("workflows", ...args, "--no-wait")).stdout),
    );

    await agent();

    const result = contract.workflowOperation.parse(
      JSON.parse((await cli("workflows", "operation", queued.id)).stdout),
    );

    expect(result.state, result.message ?? "Workflow job failed").toBe("succeeded");

    return result.result;
  };

  it("deploys the schedules of a Workflow", async () => {
    scheduledDirectory = join(state, "scheduled workflow app");
    appDirectory = scheduledDirectory;
    await mkdir(join(appDirectory, "public"), { recursive: true });
    scheduledApp = await createApp("scheduled-workflow-app");

    const source = `import { WorkflowEntrypoint } from 'cloudflare:workers';
      export class Example extends WorkflowEntrypoint {
        async run(event, step) {
          return step.do('scheduled', async () => ({ schedule: event.schedule ?? null }));
        }
      }
      export default { fetch() { return new Response('scheduled app'); } };`;

    const config = {
      name: scheduledApp.slug,
      main: "worker.js",
      compatibility_date: "2026-10-01",
      assets: { directory: "public", binding: "ASSETS" },
      workflows: [
        { binding: "WORKFLOW", name: "example", class_name: "Example", schedules: "* * * * *" },
      ],
    };

    await writeFile(join(appDirectory, "worker.js"), source);
    await writeFile(join(appDirectory, "wrangler.jsonc"), JSON.stringify(config));
    await cli("deploy", scheduledApp.id, "--no-wait");
    await agent();
    expect(JSON.parse((await cli("workflows", "definitions")).stdout)).toEqual([
      {
        type: "workflow",
        name: "WORKFLOW",
        workflow_name: "example",
        class_name: "Example",
        schedules: ["* * * * *"],
      },
    ]);
  }, 180_000);
  it("confirms access through the real proxy before selecting new code", async () => {
    const app = await createApp("runtime-app-access");
    const first = await publish(app.id, "one");
    await agent();

    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

    try {
      await execute("docker", [
        "run",
        "-d",
        "--name",
        edgeName,
        "--network",
        network,
        "--publish",
        "127.0.0.1::8443",
        "--volume",
        `${state}/routes:/routes:ro`,
        "traefik:v3.7.13@sha256:24841fe2de7304c149343d877d2923b4c8800a38ba015dea9174c23b20e344a0",
        "--entrypoints.websecure.address=:8443",
        "--providers.file.directory=/routes",
        "--providers.file.watch=true",
      ]);
      const published = (await execute("docker", ["port", edgeName, "8443/tcp"])).stdout.trim();
      const edge = { proxy: `https://${published}` };
      let origin = `https://${app.hostname}:${new URL(edge.proxy).port}`;
      browser = await chromium.launch();
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      const path = `/apps/${app.id}/access`;
      expect(
        JSON.parse(
          (await cli("access", "set", "--app", app.id, "--group", "finance", "--no-wait")).stdout,
        ),
      ).toMatchObject({
        state: "pending",
        groups: ["finance"],
      });
      await agent();
      expect(await (await request(path, "GET")).json()).toMatchObject({
        state: "active",
        revision: 1,
        appliedRevision: 1,
      });
      expect(
        (
          await context.request.get(origin, { maxRedirects: 0, headers: { host: app.hostname } })
        ).status(),
      ).toBe(401);

      const allowed = await context.request.get(origin, {
        headers: { host: app.hostname, cookie: identity.cookie },
      });

      expect(allowed.status()).toBe(200);
      expect(await allowed.json()).toMatchObject({ version: "one" });
      expect(
        (
          await context.request.get(`${origin}/note.txt`, {
            headers: { host: app.hostname, cookie: z.string().parse(identity.otherCookie) },
          })
        ).status(),
      ).toBe(403);

      const preview = await createApp("runtime-access-review", app.id, "review");
      await publish(preview.id, "preview");
      await agent();
      let previewOrigin = `https://${preview.hostname}:${new URL(origin).port}`;
      expect(
        (
          await context.request.get(previewOrigin, {
            headers: { host: preview.hostname, cookie: identity.cookie },
          })
        ).status(),
      ).toBe(200);
      expect(
        (
          await context.request.get(previewOrigin, {
            headers: { host: preview.hostname, cookie: z.string().parse(identity.otherCookie) },
          })
        ).status(),
      ).toBe(403);

      await execute("docker", ["stop", edgeName]);
      await publish(app.id, "two");
      await expect(agent()).rejects.toThrow(
        /The auth proxy has not confirmed.*error sending request/s,
      );
      expect(await appState(app.id)).toMatchObject({ version: "one" });
      expect(await (await request(`/apps/${app.id}`, "GET")).json()).toMatchObject({
        activeDeploymentId: first.id,
      });
      await execute("docker", ["start", edgeName]);
      const restarted = (await execute("docker", ["port", edgeName, "8443/tcp"])).stdout.trim();
      edge.proxy = `https://${restarted}`;
      origin = `https://${app.hostname}:${new URL(edge.proxy).port}`;
      previewOrigin = `https://${preview.hostname}:${new URL(origin).port}`;
      const second = await publish(app.id, "two");
      await agent();
      expect(await appState(app.id)).toMatchObject({ version: "two" });
      expect(await (await request(`/apps/${app.id}`, "GET")).json()).toMatchObject({
        activeDeploymentId: second.id,
      });
      await cli("access", "set", "--app", app.id, "--all-authenticated", "--no-wait");
      await agent();
      await agent();
      expect(JSON.parse((await cli("access", "show", "--app", app.id)).stdout)).toMatchObject({
        state: "active",
        revision: 2,
        groups: [],
        previews: [{ appId: preview.id, groups: [], state: "active", revision: 2 }],
      });
      expect(
        (
          await context.request.get(`${origin}/note.txt`, {
            headers: { host: app.hostname, cookie: z.string().parse(identity.otherCookie) },
          })
        ).status(),
      ).toBe(200);
      expect(
        (
          await context.request.get(previewOrigin, {
            headers: { host: preview.hostname, cookie: z.string().parse(identity.otherCookie) },
          })
        ).status(),
      ).toBe(200);
      expect(
        (
          await context.request.get(origin, { maxRedirects: 0, headers: { host: app.hostname } })
        ).status(),
      ).toBe(401);
      expect(
        (
          await context.request.get(previewOrigin, {
            maxRedirects: 0,
            headers: { host: preview.hostname },
          })
        ).status(),
      ).toBe(401);
      await request(`/apps/${preview.id}`, "DELETE");
      await agent();
      await request(`/apps/${app.id}`, "DELETE");
      await agent();
    } finally {
      await browser?.close();
      await execute("docker", ["rm", "-f", edgeName]);
    }
  }, 180000);
  it("deploys and manages standard app Workflows through CLI, agent and runtime", async () => {
    appDirectory = join(state, "workflow app");
    await mkdir(join(appDirectory, "public"), { recursive: true });
    const app = await createApp("workflow-app");

    const source = `import { WorkflowEntrypoint } from 'cloudflare:workers';
      import { NonRetryableError } from 'cloudflare:workflows';
      export class Example extends WorkflowEntrypoint {
        async run(event, step) {
          await step.do('validate', { retries: { limit: 2, delay: 10 } }, async () => {
            if (event.payload?.reject) throw new NonRetryableError('invalid input');
          });
          await step.do('write', async () => {
            await this.env.DB.exec('CREATE TABLE IF NOT EXISTS workflow_records (id TEXT PRIMARY KEY)');
            await this.env.DB.prepare('INSERT INTO workflow_records VALUES (?)').bind(event.instanceId).run();
          });
          await step.waitForEvent('continue', { type: 'continue', timeout: '5 minutes' });
          return step.do('read', async () => ({ id: await this.env.DB.prepare('SELECT id FROM workflow_records WHERE id = ?').bind(event.instanceId).first('id'), version: 'original' }));
        }
      }
      export default { fetch() { return new Response('workflow app'); } };`;

    const config = {
      name: app.slug,
      main: "worker.js",
      compatibility_date: "2026-10-01",
      assets: { directory: "public", binding: "ASSETS" },
      d1_databases: [{ binding: "DB", database_name: "workflow-db" }],
      workflows: [{ binding: "WORKFLOW", name: "example", class_name: "Example" }],
    };

    await writeFile(join(appDirectory, "worker.js"), source);
    await writeFile(join(appDirectory, "wrangler.jsonc"), JSON.stringify(config));
    await cli("deploy", app.id, "--no-wait");
    await agent();
    expect(
      z.array(contract.deployment).parse(JSON.parse((await cli("history", app.id)).stdout))[0]
        ?.status,
    ).toBe("succeeded");
    expect(JSON.parse((await cli("workflows", "definitions")).stdout)).toEqual([
      { type: "workflow", name: "WORKFLOW", workflow_name: "example", class_name: "Example" },
    ]);

    const retainedVersions = {
      Bucket: environment.configuration.S3_BUCKET,
      Prefix: `organizations/${organizationId}/workerd/v1/services/r2/widefleet-packages/workflow-versions/${app.id}/`,
    };

    expect((await s3.send(new ListObjectsV2Command(retainedVersions))).KeyCount).toBe(1);

    const operation = async (...args: string[]) => {
      const queued = contract.workflowOperation.parse(
        JSON.parse((await cli("workflows", ...args, "--no-wait")).stdout),
      );

      expect(queued.state).toBe("queued");
      await agent();

      const result = contract.workflowOperation.parse(
        JSON.parse((await cli("workflows", "operation", queued.id)).stdout),
      );

      expect(result.state, result.message ?? "Workflow job failed").toBe("succeeded");

      return result.result;
    };

    expect(await operation("create", "example", "--id", "retained-instance")).toEqual({
      id: "retained-instance",
    });
    await writeFile(join(appDirectory, "rejected.json"), '{"reject":true}');
    await operation("create", "example", "--id", "rejected-instance", "--params", "rejected.json");
    expect(await operation("status", "example", "rejected-instance")).toMatchObject({
      status: "errored",
      error: { name: "NonRetryableError", message: "invalid input" },
    });
    await operation("delete", "example", "rejected-instance");
    const browser = await chromium.launch();

    try {
      const page = await browser.newPage();
      const login = await environment.users.login({ userId: managementUserId });

      await page.context().addCookies(
        login.cookies.map((cookie) => ({
          ...cookie,
          domain: "localhost",
          sameSite: "Lax",
          secure: false,
        })),
      );

      const appUrl = `${environment.configuration.PLATFORM_URL}/widefleet/apps/${app.id}`;
      const response = await page.goto(appUrl, { waitUntil: "networkidle" });
      expect(response?.status()).toBe(200);
      expect(page.url()).toBe(appUrl);
      await page.getByRole("link", { name: "Workflows", exact: true }).click();
      await page.getByRole("heading", { name: "Workflows", exact: true }).waitFor();
      await page.getByLabel("Action", { exact: true }).selectOption("create");
      await page.getByLabel("Parameters (JSON)").fill('{"message":"draft"}');
      const dialog = page.waitForEvent("dialog");
      const navigation = page.getByRole("link", { name: "Status", exact: true }).click();
      const confirmation = await dialog;
      expect(confirmation.type()).toBe("confirm");
      await confirmation.accept();
      await navigation;
      await page.getByRole("heading", { name: "App address", exact: true }).waitFor();
      await page.getByRole("link", { name: "Workflows", exact: true }).click();
      await page.getByRole("heading", { name: "Workflows", exact: true }).waitFor();
      expect(await page.getByLabel("Action", { exact: true }).inputValue()).toBe("list");
      await page.getByLabel("Action", { exact: true }).selectOption("create");
      expect(await page.getByLabel("Parameters (JSON)").inputValue()).toBe("{}");
      await page.getByLabel("Action", { exact: true }).selectOption("list");
      await page.getByRole("button", { name: "Run action", exact: true }).click();
      await page.getByText("Requested — waiting for the agent.", { exact: true }).waitFor();
      const pendingOperation = await page.getByText("Operation:", { exact: false }).textContent();

      await page.getByRole("link", { name: "Status", exact: true }).click();
      await page.getByRole("heading", { name: "App address", exact: true }).waitFor();
      await page.getByRole("link", { name: "Workflows", exact: true }).click();
      await page.getByText("Requested — waiting for the agent.", { exact: true }).waitFor();
      expect(await page.getByRole("button", { name: "Processing request …" }).isDisabled()).toBe(
        true,
      );
      expect(await page.getByText("Operation:", { exact: false }).textContent()).toBe(
        pendingOperation,
      );
      await agent();
      await page.getByText("Request completed.", { exact: true }).waitFor();
      expect(await page.locator("#workflows pre").textContent()).toContain("retained-instance");
    } finally {
      await browser.close();
    }

    await execute("docker", ["restart", `platform-execution-${organizationId}`]);
    await operation("pause", "example", "retained-instance");
    expect(await operation("status", "example", "retained-instance")).toMatchObject({
      status: "paused",
    });
    await execute("docker", ["rm", "-f", `platform-execution-${organizationId}`]);
    await startRuntime();
    await operation("resume", "example", "retained-instance");
    await writeFile(
      join(appDirectory, "worker.js"),
      "export default { fetch() { return new Response('new code'); } };",
    );
    await writeFile(
      join(appDirectory, "wrangler.jsonc"),
      JSON.stringify({ ...config, workflows: [], d1_databases: [] }),
    );

    // A workerd deployment must not read the pinned-version index, even
    // when the app removes the bindings that an older Workflow still uses.
    const unavailable = {
      Bucket: retainedVersions.Bucket,
      Key: retainedVersions.Prefix + "unavailable.json",
    };

    await s3.send(
      new PutObjectCommand({ ...unavailable, Body: JSON.stringify(crypto.randomUUID()) }),
    );
    await cli("deploy", app.id, "--no-wait");
    const removal = await agent();
    await s3.send(new DeleteObjectCommand(unavailable));
    expect(removal.stdout + removal.stderr).not.toContain(
      "Publishing the shared fleet's native configuration",
    );
    expect((await appRequest(app.id)).stdout).toBe("new code");
    await writeFile(join(appDirectory, "event.json"), "{}");
    await operation(
      "send-event",
      "example",
      "retained-instance",
      "continue",
      "--payload",
      "event.json",
    );
    expect(await operation("status", "example", "retained-instance")).toMatchObject({
      status: "complete",
      output: { id: "retained-instance", version: "original" },
    });
    expect(await operation("list", "example")).toMatchObject({
      instances: [expect.objectContaining({ id: "retained-instance", status: "complete" })],
    });
    await writeFile(
      join(appDirectory, "wrangler.jsonc"),
      JSON.stringify({
        ...config,
        d1_databases: [],
        workflows: [{ binding: "WORKFLOW", name: "example", class_name: "Missing" }],
      }),
    );
    await cli("deploy", app.id, "--no-wait");
    await expect(agent()).rejects.toThrow("does not provide an export named 'Missing'");
    expect(
      z.array(contract.deployment).parse(JSON.parse((await cli("history", app.id)).stdout))[0]
        ?.status,
    ).toBe("failed");
    expect((await appRequest(app.id)).stdout).toBe("new code");
    expect((await s3.send(new ListObjectsV2Command(retainedVersions))).KeyCount).toBe(1);
    await cli("delete", app.id, "--yes");
    await execute("docker", ["restart", `platform-execution-${organizationId}`]);
    await agent();
    await expect(appRequest(app.id)).rejects.toThrow();
    expect((await s3.send(new ListObjectsV2Command(retainedVersions))).KeyCount).toBe(0);
  }, 180_000);
  it("starts an instance for each occurrence of a Workflow schedule", async () => {
    appDirectory = scheduledDirectory;

    const scheduled = async () =>
      z
        .object({ instances: z.array(z.object({ id: z.string(), status: z.string() })) })
        .parse(await workflowOperation("list", "example"))
        .instances.filter((instance) => instance.id.startsWith("scheduled-"));

    // An occurrence lies at most one minute after the deployment.
    await expect
      .poll(scheduled, { timeout: 90_000, interval: 5000 })
      .toContainEqual(expect.objectContaining({ status: "complete" }));
    const completed = (await scheduled()).find((instance) => instance.status === "complete");

    const { output } = z
      .object({
        output: z.strictObject({
          schedule: z.strictObject({ cron: z.literal("* * * * *"), scheduledTime: z.number() }),
        }),
      })
      .parse(await workflowOperation("status", "example", completed?.id ?? ""));

    // The instance ID names the occurrence it started for.
    expect(completed?.id).toContain(
      new Date(output.schedule.scheduledTime).toISOString().slice(0, 16).replace(/[-:]/g, ""),
    );
    await cli("delete", scheduledApp.id, "--yes");
    await agent();
  }, 180_000);
  it("does not retain rejected Workflow versions or block runtime rollback", async () => {
    appDirectory = join(state, "rejected workflow app");
    await mkdir(join(appDirectory, "public"), { recursive: true });
    const app = await createApp("rejected-workflow-app");

    const config = {
      name: app.slug,
      main: "worker.js",
      compatibility_date: "2026-10-01",
      assets: { directory: "public", binding: "ASSETS" },
    };

    await writeFile(
      join(appDirectory, "worker.js"),
      "export default { fetch() { return new Response('plain app'); } };",
    );
    await writeFile(join(appDirectory, "wrangler.jsonc"), JSON.stringify(config));
    await cli("deploy", app.id, "--no-wait");
    await agent();
    await writeFile(
      join(appDirectory, "wrangler.jsonc"),
      JSON.stringify({
        ...config,
        workflows: [{ binding: "WORKFLOW", name: "example", class_name: "Missing" }],
      }),
    );
    await cli("deploy", app.id, "--no-wait");
    await expect(agent()).rejects.toThrow("does not provide an export named 'Missing'");
    expect(
      (
        await s3.send(
          new ListObjectsV2Command({
            Bucket: environment.configuration.S3_BUCKET,
            Prefix: `organizations/${organizationId}/workerd/v1/services/r2/widefleet-packages/workflow-versions/${app.id}/`,
          }),
        )
      ).KeyCount,
    ).toBe(0);
    const original = await bundledRuntime();

    const previous = await wrappedRuntime(
      "0.1.97",
      `
      import runtime from './fixture-original.js';
      export * from './fixture-original.js';
      export default { ...runtime, async fetch(request, env, ctx) {
        const response = await runtime.fetch(request, env, ctx);
        if (new URL(request.url).pathname === '/.well-known/widefleet/runtime' && response.ok)
          return Response.json({ runtimeVersion: '0.1.97' });
        return response;
      } };
    `,
    );

    delete previous.workflows;
    await manageRuntime("/runtime", previous);
    await agent();
    expect(await manageRuntime("/runtime")).toMatchObject({
      activeVersion: "0.1.97",
      state: "succeeded",
    });
    expect((await appRequest(app.id)).stdout).toBe("plain app");
    await manageRuntime("/runtime", original);
    await agent();
    await cli("delete", app.id, "--yes");
    await execute("docker", ["rm", "-f", `platform-execution-${organizationId}`]);
    await startRuntime();
    await agent();
    await expect(appRequest(app.id)).rejects.toThrow();
  }, 180_000);
});

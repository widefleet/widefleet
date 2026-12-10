import { runtimeIdentity } from "../runtime-identity.ts";
import { encodeConfiguration } from "@platform/auth-proxy/publication";
import { appQuestionsPath, pageQuestion } from "@platform/contracts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { applicationSource } from "./workflow-adapter.fixture.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

const observation = z.object({ id: z.string(), label: z.string() });

describe.runIf(process.env["RUN_DYNAMIC_TESTS"] === "1")(
  "Standard Workflow API through a platform adapter on unchanged celld",
  () => {
    let directory: string;
    let appId: string;
    let processHandle: ReturnType<typeof spawn>;
    let observer: ReturnType<typeof createServer>;
    const delayedOrigin = "https://async.fixture";
    let observeOrigin: string;
    let origin: string;
    let runtimeLogs = "";
    let deniedRequests = 0;
    const records: z.infer<typeof observation>[] = [];

    const fetchCounts = new Map<string, number>();

    const listen = async (server: ReturnType<typeof createServer>) => {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");

      return z.object({ port: z.number() }).parse(server.address()).port;
    };

    const stop = async (crash = false) => {
      if (processHandle && processHandle.exitCode === null && processHandle.signalCode === null) {
        const exited = once(processHandle, "exit");
        processHandle.kill(crash ? "SIGKILL" : "SIGTERM");
        const timeout = setTimeout(() => processHandle.kill("SIGKILL"), 15000);
        await exited;
        clearTimeout(timeout);
      }
    };

    const start = async () => {
      const reservation = createServer();
      const port = await listen(reservation);
      await new Promise<void>((resolve, reject) =>
        reservation.close((error) => (error ? reject(error) : resolve())),
      );
      origin = `http://127.0.0.1:${port}`;
      processHandle = spawn(
        join(root, ".tools/celld"),
        ["dev", directory, "--port", String(port), "--no-watch", "--logs"],
        {
          env: { ...process.env, CELLD_SHUTDOWN_TOTAL_MS: "2000" },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      processHandle.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
        runtimeLogs += chunk;
      });
      processHandle.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
        runtimeLogs += chunk;
      });
      await vi.waitFor(
        async () => {
          if (processHandle.exitCode !== null) throw new Error(runtimeLogs);
          expect((await fetch(`${origin}/.well-known/celld/health`)).ok).toBe(true);
        },
        { timeout: 20000 },
      );
    };

    // Every operation goes through a Dynamic Worker's ordinary env.WORKFLOW
    // methods. The test does not call the native Workflow binding directly.
    const call = async (operation: string, id: string, fields: Record<string, string> = {}) => {
      const response = await fetch(
        `${origin}/${operation}?${new URLSearchParams({ id, ...fields })}`,
      );

      const text = await response.text();

      if (!response.ok) throw new Error(text);

      return z.json().parse(JSON.parse(text));
    };

    const create = async (mode: string, fields: Record<string, string> = {}) => {
      const id = crypto.randomUUID();
      expect(await call("create", id, { mode, ...fields })).toEqual({ id });

      return id;
    };

    const status = async (id: string, expected: string) => {
      await vi.waitFor(
        async () => {
          const actual = await call("status", id);
          expect(actual, JSON.stringify(actual)).toMatchObject({ status: expected });
        },
        { timeout: 5000, interval: 20 },
      );

      return call("status", id);
    };

    const labels = (id: string) =>
      records.flatMap((record) => (record.id === id ? [record.label] : []));

    beforeAll(async () => {
      const identity = await runtimeIdentity();
      const authToken = "native-runtime-fixture-control-token-never-deploy";
      const authConfiguration = await encodeConfiguration(authToken, identity.configuration);
      directory = await mkdtemp(join(tmpdir(), "widefleet-workflow-adapter-test-"));
      observer = createServer((request, response) => {
        const url = new URL(request.url ?? "/", "http://observer.fixture");

        if (url.pathname === "/record") {
          const entry = observation.parse(Object.fromEntries(url.searchParams));
          records.push(entry);
          response.setHeader("content-type", "application/json");
          response.end(
            JSON.stringify({
              ok: true,
              count: labels(entry.id).filter((label) => label === entry.label).length,
            }),
          );

          return;
        } else if (url.pathname === "/reorder") {
          const key = `${url.searchParams.get("id")}/${url.searchParams.get("branch")}`;
          const count = (fetchCounts.get(key) ?? 0) + 1;
          fetchCounts.set(key, count);
          response.setHeader("content-type", "application/json");
          response.end(
            JSON.stringify({
              attempt: count,
              first: (url.searchParams.get("branch") === "left") === (count === 1),
            }),
          );

          return;
        } else {
          deniedRequests++;
        }

        response.setHeader("content-type", "application/json");
        response.end('{"ok":true}');
      });
      observeOrigin = `http://127.0.0.1:${await listen(observer)}`;
      appId = crypto.randomUUID();
      const version = crypto.randomUUID();
      const hash = createHash("sha256").update(applicationSource).digest("hex");

      const app = {
        id: crypto.randomUUID(),
        appId,
        version,
        deploymentId: crypto.randomUUID(),
        hostname: "fixture.apps.example.test",
        metadata: {
          main_module: "app.js",
          compatibility_date: "2026-10-01",
          compatibility_flags: ["nodejs_compat"],
          bindings: [
            {
              type: "workflow",
              name: "WORKFLOW",
              workflow_name: "fixture",
              class_name: "AppWorkflow",
            },
            { type: "d1", name: "DB", database_name: "workflow-test" },
            { type: "r2_bucket", name: "FILES", bucket_name: "workflow-test" },
            { type: "kv_namespace", name: "KV", id: "workflow-test" },
          ],
          assets: { binding: "ASSETS", upload_session: crypto.randomUUID() },
          crons: [],
          queue_consumers: [],
        },
        modules: [
          { name: "app.js", type: "esm", sha256: hash, size: Buffer.byteLength(applicationSource) },
        ],
        manifest: {},
        nativeBindings: { DB: "DB", FILES: "FILES", KV: "KV" },
        capabilities: {
          OBSERVE: {
            organizationId: crypto.randomUUID(),
            app: "00000000-0000-4000-8000-000000000099",
            hostname: "service.apps.example.test",
            entrypoint: "default",
          },
        },
        capabilityRevision: 1,
        network: { revision: 1, policy: { backend: [delayedOrigin], browser: [] } },
      };

      await writeFile(
        join(directory, "runtime.js"),
        await readFile(join(root, "packages/app-runtime/dist/loader.js")),
      );
      await writeFile(
        join(directory, "index.js"),
        `
        import runtime, { Gateway as RuntimeGateway } from './runtime.js';
        import { WorkerEntrypoint } from 'cloudflare:workers';
        export * from './runtime.js';
        export class Gateway extends RuntimeGateway {
          async fetch(request) {
            if (new URL(request.url).origin !== ${JSON.stringify(delayedOrigin)}) return super.fetch(request);
            if (['/reorder', '/record'].includes(new URL(request.url).pathname)) return fetch(${JSON.stringify(observeOrigin)} + new URL(request.url).pathname + new URL(request.url).search);
            await new Promise(resolve => setTimeout(resolve, 100));
            return new Response(new ReadableStream({ start(controller) {
              controller.enqueue(new TextEncoder().encode('{"ready":'));
              setTimeout(() => { controller.enqueue(new TextEncoder().encode('true}')); controller.close(); }, 100);
            } }), { headers: { 'content-type': 'application/json' } });
          }
        }
        export class AppService extends WorkerEntrypoint {
          async invoke(method, [id, label], proof) {
            // The delegation a service receives from the calling app: the caller and what bounds it.
            if (method === 'delegation') return proof ? JSON.parse(atob(proof.split('.')[0].replaceAll('-', '+').replaceAll('_', '/'))) : null;
            return (await fetch(${JSON.stringify(observeOrigin)} + '/record?' + new URLSearchParams({ id, label }))).json();
          }
        }
        export default { async fetch(request, env, ctx) {
          const incoming = new URL(request.url);
          incoming.protocol = 'https:'; incoming.hostname = 'fixture.apps.example.test'; incoming.port = '';
          const headers = new Headers(request.headers); headers.set('cookie', ${JSON.stringify(identity.cookie)});
          if (incoming.pathname === '/.well-known/widefleet/ready') headers.set('authorization', 'Bearer ' + env.WIDEFLEET_CONTROL_TOKEN);
          // A browser's WebSocket handshake names the page's origin.
          if (request.headers.get('upgrade')) headers.set('origin', incoming.origin);
          request = new Request(incoming, new Request(request, {headers}));
          const path = new URL(request.url).pathname;
          if (path === '/fixture/init') {
            const app = ${JSON.stringify(app)};
            await env.WIDEFLEET_PACKAGES.put('apps/${appId}/modules/${hash}', ${JSON.stringify(applicationSource)});
            await env.WIDEFLEET_PACKAGES.put('versions/${appId}/${version}.json', JSON.stringify(app));
            await env.WIDEFLEET_PACKAGES.put('hosts/fixture.apps.example.test.json', JSON.stringify(app));
            await env.AUTH_CONFIG.put('organizations/widefleet/configuration', ${JSON.stringify(authConfiguration)});
            for (const hostname of ['fixture.apps.example.test', 'spa.apps.example.test']) await env.AUTH_CONFIG.put('apps/' + hostname, JSON.stringify({organizationId:"widefleet",appId:app.appId,access:{revision:0,groups:[]}}));
            return Response.json({ ok: true });
          }
          if (path === '/fixture/deploy') {
            const previous = await (await env.WIDEFLEET_PACKAGES.get('hosts/fixture.apps.example.test.json')).json();
            const next = { ...previous, version: crypto.randomUUID(), capabilities: {}, capabilityRevision: 2 };
            const source = ${JSON.stringify(applicationSource)}.replace('(a + next.payload.add) * 2', '(a + next.payload.add) * 3');
            const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))), byte => byte.toString(16).padStart(2, '0')).join('');
            next.modules = [{ ...next.modules[0], sha256: hash, size: new TextEncoder().encode(source).length }];
            if (new URL(request.url).searchParams.has('keepService')) next.capabilities = previous.capabilities;
            await env.WIDEFLEET_PACKAGES.put('apps/${appId}/modules/' + hash, source);
            await env.WIDEFLEET_PACKAGES.put('versions/${appId}/' + next.version + '.json', JSON.stringify(next));
            await env.WIDEFLEET_PACKAGES.put('hosts/fixture.apps.example.test.json', JSON.stringify(next));
            return Response.json({ version: next.version });
          }
          return runtime.fetch(request, env, ctx);
        } };
      `,
      );
      await build({
        entryPoints: [join(directory, "index.js")],
        outfile: join(directory, "bundle.js"),
        bundle: true,
        format: "esm",
        platform: "neutral",
        external: ["cloudflare:*", "node:*"],
        logLevel: "silent",
      });
      await writeFile(
        join(directory, "wrangler.json"),
        JSON.stringify({
          name: "adapter-probe",
          main: "bundle.js",
          no_bundle: true,
          compatibility_date: "2026-10-01",
          compatibility_flags: ["nodejs_compat"],
          vars: {
            PLATFORM_SECRET: "synthetic-host-only",
            WIDEFLEET_CONTROL_TOKEN: authToken,
            WIDEFLEET_MANAGEMENT_HTTP: "true",
            WIDEFLEET_CONFIGURATION: '{"crons":{},"queues":{}}',
          },
          worker_loaders: [{ binding: "WIDEFLEET_LOADER" }],
          r2_buckets: [
            { binding: "WIDEFLEET_PACKAGES", bucket_name: "widefleet-packages" },
            { binding: "FILES", bucket_name: "workflow-test" },
          ],
          d1_databases: [
            { binding: "DB", database_name: "workflow-test", database_id: "workflow-test" },
          ],
          kv_namespaces: [
            { binding: "KV", id: "workflow-test" },
            { binding: "AUTH_CONFIG", id: "auth-config" },
          ],
          durable_objects: {
            bindings: [
              { name: "WIDEFLEET_WORKFLOW_CATALOG", class_name: "WidefleetWorkflowCatalog" },
              { name: "WIDEFLEET_APP_QUESTIONS", class_name: "AppQuestions" },
            ],
          },
          services: [
            {
              binding: "WIDEFLEET_WORKFLOW_SESSIONS",
              service: "adapter-probe",
              entrypoint: "WorkflowSessions",
            },
          ],
          workflows: [
            { binding: "WIDEFLEET_WORKFLOWS", name: "widefleet-apps", class_name: "AppWorkflow" },
          ],
        }),
      );
      await start();
      expect((await fetch(`${origin}/fixture/init`)).ok).toBe(true);
    }, 30000);

    afterAll(async () => {
      await stop();

      if (observer) await new Promise<void>((resolve) => observer.close(() => resolve()));

      if (directory) await rm(directory, { recursive: true, force: true });
    });

    const manage = async (
      request: z.infer<ReturnType<typeof z.json>>,
      requestId = crypto.randomUUID(),
    ) => {
      const response = await fetch(`${origin}/.well-known/widefleet/workflows`, {
        method: "POST",
        headers: {
          authorization: "Bearer native-runtime-fixture-control-token-never-deploy",
          "content-type": "application/json",
        },
        body: JSON.stringify({ appId, hostname: "fixture.apps.example.test", requestId, request }),
      });

      const result = z.json().parse(await response.json());

      if (!response.ok) throw new Error(JSON.stringify(result));

      return result;
    };

    it("retains committed steps and receives events after an abrupt process restart", async () => {
      const id = await create("sequential");
      await status(id, "waiting");
      expect(labels(id)).toEqual(["first"]);
      await stop(true);
      await start();
      expect(await call("status", id)).toMatchObject({ status: "waiting" });
      await call("continue", id);
      expect(await status(id, "complete")).toMatchObject({ output: 42 });
      expect(labels(id)).toEqual(["first", "finish"]);
    }, 30000);

    it("supports sleep and sleepUntil without repeating completed callbacks", async () => {
      const started = Date.now();
      const id = await create("sleep");
      expect(await status(id, "complete")).toMatchObject({ output: 40 });
      expect(labels(id)).toEqual(["first", "finish"]);
      expect(Date.now() - started).toBeGreaterThanOrEqual(200);
    });

    it("uses native retries and passes their attempt numbers into app callbacks", async () => {
      const id = await create("retry");
      expect(await status(id, "complete")).toMatchObject({ output: 3 });
      expect(labels(id)).toEqual(["attempt-1", "attempt-2", "attempt-3"]);
    });

    it("preserves catch and NonRetryableError through replay", async () => {
      const id = await create("catch");
      await status(id, "waiting");
      await stop();
      await start();
      await call("continue", id);
      expect(await status(id, "complete")).toMatchObject({
        output: { name: "NonRetryableError", message: "permanent fixture" },
      });
      expect(labels(id)).toEqual(["failure"]);
    }, 30000);

    it("acts for a day for the person whose request created the instance", async () => {
      const id = await create("props");

      // The steps receive the person, and a delegation for the services they call.
      const { output } = z
        .object({
          output: z.looseObject({
            caller: z.looseObject({ id: z.string(), issuer: z.url(), name: z.string() }),
            callerApp: z.null(),
            callerProof: z.string().min(1),
          }),
        })
        .parse(await status(id, "complete"));

      const before = Date.now();
      const delegated = await create("delegation");
      const after = Date.now();

      const { output: delegation } = z
        .object({
          output: z.looseObject({
            caller: z.looseObject({ subject: z.string() }),
            expiresAt: z.number(),
          }),
        })
        .parse(await status(delegated, "complete"));

      // Services called from a step receive the person, marked as a Workflow's delegation.
      expect(delegation).toMatchObject({ appId, workflow: true });
      expect(delegation.caller.subject).toBe(output.caller.id);
      expect(delegation).not.toHaveProperty("run");
      // The day starts when the instance is created.
      expect(delegation.expiresAt).toBeGreaterThanOrEqual(before + 86_400_000);
      expect(delegation.expiresAt).toBeLessThanOrEqual(after + 86_400_000);
    });

    it("starts other instances without a person, like other background events", async () => {
      const parent = await create("child");

      const { output } = z
        .object({ output: z.object({ child: z.string(), delegation: z.json() }) })
        .parse(await status(parent, "complete"));

      // App code outside steps acts for the starter as well.
      expect(output.delegation).toMatchObject({ workflow: true });

      expect(await status(output.child, "complete")).toMatchObject({
        output: { caller: null, callerApp: null },
      });

      const managed = crypto.randomUUID();
      await manage({
        action: "create",
        workflow: "fixture",
        id: managed,
        params: { mode: "props", id: managed },
      });
      expect(await status(managed, "complete")).toMatchObject({
        output: { caller: null, callerApp: null },
      });
    });

    describe("schedules app code creates", () => {
      const schedule = z.object({
        status: z.literal("scheduled"),
        schedule: z.object({
          id: z.string(),
          cron: z.string(),
          person: z.object({ id: z.string(), name: z.string() }).nullable(),
          next: z.iso.datetime(),
        }),
      });

      // The person's open page of the app, which receives Widefleet's questions.
      const page = async () => {
        const address = new URL(`${origin}${appQuestionsPath}`);
        address.protocol = "ws:";
        const socket = new WebSocket(address);
        const questions: z.infer<typeof pageQuestion>[] = [];
        socket.addEventListener("message", (event) =>
          questions.push(pageQuestion.parse(JSON.parse(z.string().parse(event.data)))),
        );
        await new Promise<void>((resolve, reject) => {
          socket.addEventListener("open", () => resolve());
          socket.addEventListener("error", () => reject(new Error("WebSocket failed")));
        });

        const answer = async (action: "accept" | "decline") => {
          await vi.waitFor(() => expect(questions).toHaveLength(1));
          const [question] = questions;

          if (question?.type !== "question") throw new Error("Expected a question");

          socket.send(
            JSON.stringify({
              type: "answer",
              id: question.id,
              inputResponses: { schedule: { action } },
            }),
          );

          return question.inputRequests["schedule"]?.message;
        };

        return { answer, close: () => socket.close() };
      };

      it("works for the person who agreed to it, until it is cancelled", async () => {
        const id = crypto.randomUUID();
        const open = await page();

        try {
          const created = call("schedule", id, { cron: "* * * * *" });
          expect(await open.answer("accept")).toContain("on this schedule");

          const { schedule: entry } = schedule.parse(await created);
          expect(entry).toMatchObject({ id, cron: "* * * * *" });
          expect(entry.person).not.toBeNull();
          expect(await call("schedules", id)).toContainEqual(
            expect.objectContaining({ id, params: { mode: "props", id } }),
          );
          // Management lists them with the person they work for.
          expect(
            z
              .object({ result: z.object({ schedules: z.array(z.json()) }) })
              .parse(await manage({ action: "schedules", workflow: "fixture" })).result.schedules,
          ).toContainEqual({ ...entry, params: { mode: "props", id } });

          // The next occurrence starts its own instance, which works for that person.
          const occurrence = await vi.waitFor(
            async () => {
              const listed = z
                .object({ result: z.object({ instances: z.array(z.object({ id: z.string() })) }) })
                .parse(await manage({ action: "list", workflow: "fixture" }));

              const found = listed.result.instances.find((instance) =>
                instance.id.startsWith("scheduled-"),
              );

              if (!found) throw new Error("No occurrence yet");

              return found.id;
            },
            { timeout: 75_000, interval: 1000 },
          );

          const { output } = z
            .object({ output: z.looseObject({ caller: z.looseObject({ id: z.string() }) }) })
            .parse(await status(occurrence, "complete"));

          expect(output.caller.id).toBe(entry.person?.id);
        } finally {
          open.close();
        }

        expect(await call("cancelSchedule", id)).toEqual({ cancelled: true });
        expect(await call("schedules", id)).not.toContainEqual(expect.objectContaining({ id }));
      }, 90_000);

      it("creates nothing when the person declines or cannot be asked", async () => {
        const id = crypto.randomUUID();
        const open = await page();

        try {
          const created = call("schedule", id, { cron: "0 7 * * MON-FRI" });
          await open.answer("decline");
          expect(await created).toEqual({ status: "declined" });
        } finally {
          open.close();
        }

        await vi.waitFor(async () =>
          expect(await call("schedule", id, { cron: "0 7 * * MON-FRI" })).toEqual({
            status: "approval_required",
          }),
        );
        expect(await call("schedules", id)).not.toContainEqual(expect.objectContaining({ id }));
      });

      it("creates a schedule without a person from a Workflow's steps", async () => {
        const id = await create("schedule");
        const { output } = z.object({ output: schedule }).parse(await status(id, "complete"));
        expect(output.schedule).toMatchObject({ id: `${id}-schedule`, person: null });
        expect(
          await manage({ action: "cancelSchedule", workflow: "fixture", id: `${id}-schedule` }),
        ).toEqual({ result: { cancelled: true } });
        expect(await call("schedules", id)).not.toContainEqual(
          expect.objectContaining({ id: `${id}-schedule` }),
        );
      });
    });

    it("runs parallel callbacks with repeated step names", async () => {
      const id = await create("parallel");
      expect(await status(id, "complete")).toMatchObject({ output: 6 });
      expect(labels(id).sort()).toEqual(["value-1", "value-2", "value-3"]);
    });

    it("finishes an independent branch before the parallel event arrives, including replay", async () => {
      const id = await create("mixed");
      await status(id, "waiting");
      expect(labels(id)).toEqual(["first", "second"]);
      await stop(true);
      await start();
      await call("continue", id);
      expect(await status(id, "complete")).toMatchObject({
        output: [{ payload: { add: 1 }, type: "continue" }, 21],
      });
      expect(labels(id)).toEqual(["first", "second"]);
    }, 30000);

    it("supports control flow with repeated step names in a loop", async () => {
      const id = await create("loop");
      expect(await status(id, "complete")).toMatchObject({ output: 3 });
      expect(labels(id)).toEqual(["loop-0", "loop-1", "loop-2"]);
    });

    it("keeps asynchronous setup before the first step alive and releases canceled timers", async () => {
      const id = await create("before-first", { url: delayedOrigin });
      await status(id, "waiting");
      await call("continue", id);
      expect(await status(id, "complete")).toMatchObject({ output: 23 });
      expect(labels(id)).toEqual(["first"]);
    });

    it.each(["delayed-timer", "delayed-fetch"])(
      "delivers commands after %s while a native event is pending and preserves replay",
      async (mode) => {
        const id = await create(mode, { url: delayedOrigin });
        await vi.waitFor(
          async () =>
            expect(labels(id), JSON.stringify(await call("status", id))).toEqual([
              "first",
              "signal",
            ]),
          { timeout: 5000 },
        );
        await status(id, "waiting");
        await stop(true);
        await start();
        await call("continue", id);
        expect(await status(id, "complete")).toMatchObject({
          output: [{ payload: { ready: true }, type: "signal" }, 21, 22],
        });
        expect(labels(id)).toEqual(["first", "signal"]);
      },
      30000,
    );

    it("preserves callback step names and occurrence counts without checkpoint collisions", async () => {
      const id = await create("context");
      expect(await status(id, "complete")).toMatchObject({
        output: [
          { name: "__bridge_turn_0", count: 1 },
          { name: "__bridge_turn_0", count: 2 },
          { name: "", count: 1 },
        ],
      });
    });

    it.each(["reordered-fetch", "reordered-timer"])(
      "matches replayed results to their steps when %s reverses parallel branches",
      async (mode) => {
        const id = await create(mode, { url: `${delayedOrigin}/reorder` });
        const callbacks = () => labels(id).filter((label) => !label.startsWith("entered:"));
        await status(id, "waiting");
        expect(callbacks()).toEqual(["left", "left-next", "right", "right-next"]);
        await stop(true);
        await start();
        await call("continue", id);
        expect(await status(id, "complete")).toMatchObject({ output: [11, 21] });
        expect(callbacks()).toEqual(["left", "left-next", "right", "right-next", "finish"]);
        expect(
          labels(id)
            .filter((label) => label.startsWith("entered:"))
            .slice(0, 4),
        ).toEqual(["entered:1:left", "entered:1:right", "entered:2:right", "entered:2:left"]);
        expect(fetchCounts.get(`${id}/left`)).toBeGreaterThanOrEqual(2);
        expect(fetchCounts.get(`${id}/right`)).toBeGreaterThanOrEqual(2);
      },
      30000,
    );

    it("preserves structured-clone step results when reconstructing the app after a restart", async () => {
      const id = await create("values");
      await status(id, "waiting");
      await stop(true);
      await start();
      await call("continue", id);
      expect(await status(id, "complete")).toMatchObject({
        output: { date: "2026-01-01T00:00:00.000Z", bytes: [3, 5], map: 7 },
      });
      expect(labels(id)).toEqual(["values"]);
    }, 30000);

    it("keeps concurrent Workflow instance callbacks and results separate", async () => {
      const ids = await Promise.all([create("sequential"), create("sequential")]);
      await Promise.all(ids.map((id) => status(id, "waiting")));
      await Promise.all(ids.map((id) => call("continue", id)));

      for (const id of ids) {
        expect(await status(id, "complete")).toMatchObject({ output: 42 });
        expect(labels(id)).toEqual(["first", "finish"]);
      }
    });

    it("supports pause, buffered events, resume, restart and termination through the app binding", async () => {
      const id = await create("sequential");
      await status(id, "waiting");
      await call("pause", id);
      await status(id, "paused");
      await call("continue", id);
      expect(await call("status", id)).toMatchObject({ status: "paused" });
      expect(labels(id)).toEqual(["first"]);
      await call("resume", id);
      expect(await status(id, "complete")).toMatchObject({ output: 42 });
      await call("restart", id);
      await status(id, "waiting");
      expect(labels(id)).toEqual(["first", "finish", "first"]);
      await call("terminate", id);
      await status(id, "terminated");
      expect(labels(id)).toEqual(["first", "finish", "first"]);
    });

    it("restarts a completed step while retaining earlier results and consumed events", async () => {
      const id = await create("sequential");
      await status(id, "waiting");
      await call("continue", id);
      await status(id, "complete");
      await call("restart", id, { options: JSON.stringify({ from: { name: "finish" } }) });
      expect(await status(id, "complete")).toMatchObject({ output: 42 });
      expect(labels(id)).toEqual(["first", "finish", "finish"]);
    });

    it("selects a repeated step occurrence after an abrupt runtime restart", async () => {
      const id = await create("loop");
      await status(id, "complete");
      await stop(true);
      await start();
      await call("restart", id, {
        options: JSON.stringify({ from: { name: "same-name", count: 2 } }),
      });
      expect(await status(id, "complete")).toMatchObject({ output: 3 });
      expect(labels(id)).toEqual(["loop-0", "loop-1", "loop-2", "loop-1", "loop-2"]);
    }, 30000);

    it("recovers an errored step without repeating earlier callbacks", async () => {
      const id = await create("restart-error");
      await status(id, "errored");
      await call("restart", id, { options: JSON.stringify({ from: { name: "recover" } }) });
      expect(await status(id, "complete")).toMatchObject({ output: 2 });
      expect(labels(id)).toEqual(["first", "recover", "recover"]);
    });

    it("recomputes branches and checkpoints after a selective restart with active asynchronous work", async () => {
      const id = await create("restart-branch");
      expect(await status(id, "complete")).toMatchObject({ output: [1, 99] });
      const firstRun = labels(id);
      expect(firstRun[0]).toBe("first");
      expect(firstRun.filter((label) => label !== "other")).toEqual(["first", "choose", "old"]);
      expect(firstRun).toHaveLength(4);
      await call("restart", id, { options: JSON.stringify({ from: { name: "choose" } }) });
      expect(await status(id, "complete")).toMatchObject({ output: [2, 99] });
      // The independent branch can finish before or after the selected branch.
      const restarted = labels(id).slice(firstRun.length);
      expect(restarted.filter((label) => label !== "other")).toEqual(["choose", "new"]);
      expect(restarted).toHaveLength(3);
    });

    it("retains only earlier parallel steps when restarting a repeated name", async () => {
      const id = await create("parallel");
      await status(id, "complete");
      await call("restart", id, {
        options: JSON.stringify({ from: { name: "same-name", count: 2 } }),
      });
      expect(await status(id, "complete")).toMatchObject({ output: 6 });
      expect(labels(id).sort()).toEqual(["value-1", "value-2", "value-2", "value-3", "value-3"]);
    });

    it.each(["do", "sleep", "waitForEvent"])(
      "disambiguates %s steps sharing a name and waits for fresh events",
      async (type) => {
        const id = await create("restart-types");
        await status(id, "waiting");
        await call("continue", id);
        expect(await status(id, "complete")).toMatchObject({
          output: { name: "shared", count: 3 },
        });
        await call("restart", id, {
          options: JSON.stringify({ from: { name: "shared", type, count: type === "do" ? 2 : 1 } }),
        });
        await status(id, "waiting");
        await vi.waitFor(() =>
          expect(labels(id)).toEqual(
            type === "waitForEvent" ? ["do-1", "do-2", "do-3"] : ["do-1", "do-2", "do-3", "do-2"],
          ),
        );
        await call("continue", id);
        expect(await status(id, "complete")).toMatchObject({
          output: { name: "shared", count: 3 },
        });
      },
    );

    it("recomputes the deadline when restarting a completed sleepUntil", async () => {
      const id = await create("restart-completed-until");
      await status(id, "complete");
      const restarted = Date.now();
      await call("restart", id, {
        options: JSON.stringify({ from: { name: "nap", type: "sleep" } }),
      });
      const result = z.object({ output: z.number() }).parse(await status(id, "complete"));
      expect(result.output).toBeGreaterThanOrEqual(restarted + 300);
      expect(Date.now() - restarted).toBeGreaterThanOrEqual(300);
      expect(labels(id)).toEqual(["first", "finish", "finish"]);
    });

    it("retains a fixed sleepUntil deadline returned by an earlier step", async () => {
      const id = await create("sleep");
      await status(id, "complete");
      await call("restart", id, {
        options: JSON.stringify({ from: { name: "until", type: "sleep" } }),
      });

      const result = z
        .object({ error: z.object({ message: z.string() }) })
        .parse(await status(id, "errored"));

      expect(result.error.message).toContain("needs a future timestamp");
      expect(labels(id)).toEqual(["first", "finish"]);
    });

    it("recomputes retry configuration when restarting an errored step", async () => {
      const id = await create("restart-configuration", { url: `${delayedOrigin}/record` });
      await status(id, "errored");
      expect(labels(id)).toEqual(["first", "configuration", "attempt-1"]);
      await call("restart", id, {
        options: JSON.stringify({ from: { name: "configured" } }),
      });
      expect(await status(id, "complete")).toMatchObject({ output: 2 });
      expect(labels(id).filter((label) => label !== "configuration")).toEqual([
        "first",
        "attempt-1",
        "attempt-1",
        "attempt-2",
      ]);
    });

    it.each([false, true])(
      "refreshes event options only for a selective restart after a crash: %s",
      async (restart) => {
        const id = await create("restart-event-configuration", { url: `${delayedOrigin}/record` });
        await status(id, "waiting");
        await stop(true);
        await start();

        if (restart) {
          await call("restart", id, {
            options: JSON.stringify({ from: { name: "configured", type: "waitForEvent" } }),
          });
        }

        await status(id, "waiting");
        await call("continue", id);

        if (restart) await call("continue", id, { type: "changed" });

        expect(await status(id, "complete")).toMatchObject({
          output: restart ? "changed" : "continue",
        });
        expect(labels(id).filter((label) => label !== "configuration")).toEqual([
          "first",
          "finish",
        ]);
      },
      30000,
    );

    it("selects sleepUntil as a sleep occurrence while the instance is paused", async () => {
      const id = await create("restart-until");
      await vi.waitFor(() => expect(labels(id)).toEqual(["before-until"]));
      await status(id, "waiting");
      await call("pause", id);
      await status(id, "paused");
      await call("restart", id, {
        options: JSON.stringify({ from: { name: "nap", count: 2, type: "sleep" } }),
      });
      await status(id, "waiting");
      expect(labels(id)).toEqual(["before-until"]);
      await call("terminate", id);
      await status(id, "terminated");
    });

    it("restarts a pending event wait without retaining buffered events", async () => {
      const id = await create("sequential");
      await status(id, "waiting");
      await call("pause", id);
      await status(id, "paused");
      await call("continue", id);
      await call("restart", id, {
        options: JSON.stringify({ from: { name: "continue", type: "waitForEvent" } }),
      });
      await status(id, "waiting");
      expect(labels(id)).toEqual(["first"]);
      await call("continue", id);
      expect(await status(id, "complete")).toMatchObject({ output: 42 });
      expect(labels(id)).toEqual(["first", "finish"]);
    });

    it.each(["", "bridge/0", "é/".repeat(128)])(
      "keeps logical step names distinct from internal checkpoints: %s",
      async (name) => {
        const id = await create("restart-name", { name });
        await status(id, "complete");
        await call("restart", id, { options: JSON.stringify({ from: { name } }) });
        expect(await status(id, "complete")).toMatchObject({ output: { count: 2 } });
        expect(labels(id)).toEqual(["first", "named", "named"]);
      },
    );

    it("rejects invalid and absent targets without changing the instance", async () => {
      const id = await create("loop");
      await status(id, "complete");

      for (const from of [
        { name: "missing" },
        { name: "bridge/0" },
        { name: "same-name", count: 4 },
        { name: "same-name", type: "sleep" },
        { name: "same-name", count: 0 },
        { name: "same-name", type: "unknown" },
        { name: "same-name", extra: true },
      ]) {
        await expect(call("restart", id, { options: JSON.stringify({ from }) })).rejects.toThrow();
        expect(await call("status", id)).toMatchObject({ status: "complete", output: 3 });
        expect(labels(id)).toEqual(["loop-0", "loop-1", "loop-2"]);
      }

      await expect(
        call("restart", id, { options: JSON.stringify({ from: { name: "same-name", count: 4 } }) }),
      ).rejects.toThrow('Workflow history has no do step "same-name" occurrence 4');
      await expect(call("restart", id, { options: "null" })).rejects.toThrow();
    });

    it("deduplicates selective management restarts and includes the target in request identity", async () => {
      const id = await create("loop");
      await status(id, "complete");
      const requestId = crypto.randomUUID();

      const request = {
        action: "restart",
        workflow: "fixture",
        id,
        from: { name: "same-name", count: 3 },
      };

      expect(await manage(request, requestId)).toEqual({ result: null });
      await status(id, "complete");
      await stop(true);
      await start();
      expect(await manage(request, requestId)).toEqual({ result: null });
      expect(labels(id)).toEqual(["loop-0", "loop-1", "loop-2", "loop-2"]);
      await expect(
        manage({ ...request, from: { name: "same-name", count: 2 } }, requestId),
      ).rejects.toThrow("already used");
    }, 30000);

    it("keeps ungranted networking and parent secrets inaccessible to app steps", async () => {
      const id = await create("denied", { url: `${observeOrigin}/denied` });

      const result = z
        .object({ output: z.object({ status: z.number(), secret: z.null() }) })
        .parse(await status(id, "complete"));

      expect(result.output.status).toBe(403);
      expect(deniedRequests).toBe(0);
    });

    it("enforces the native step timeout on a callback running inside the Dynamic Worker", async () => {
      const id = await create("timeout");

      const result = z
        .object({ error: z.object({ name: z.string(), message: z.string() }) })
        .parse(await status(id, "errored"));

      expect(result.error.message).toContain("timed out after 20 ms");
    });
    it("uses scoped native storage from Workflow callbacks across a crash", async () => {
      const id = await create("resources");
      await status(id, "waiting");
      await stop(true);
      await start();
      await call("continue", id);
      expect(await status(id, "complete")).toMatchObject({
        output: { row: id, kv: "saved", file: "saved" },
      });
    });

    it("pins code versions while new instances use the newly published code", async () => {
      const old = await create("sequential");
      await status(old, "waiting");
      expect((await fetch(`${origin}/fixture/deploy?keepService=1`)).ok).toBe(true);
      const next = await create("sequential");
      await status(next, "waiting");
      await stop(true);
      await start();
      await call("continue", old);
      await call("continue", next);
      expect(await status(old, "complete")).toMatchObject({ output: 42 });
      expect(await status(next, "complete")).toMatchObject({ output: 63 });
      expect((await fetch(`${origin}/fixture/init`)).ok).toBe(true);
    });

    it("applies app connection revocation when a pinned Workflow resumes", async () => {
      const id = await create("permissions");
      await status(id, "waiting");
      expect((await fetch(`${origin}/fixture/deploy`)).ok).toBe(true);
      await stop(true);
      await start();
      await call("continue", id);
      expect(await status(id, "complete")).toMatchObject({
        output: { connected: false, secret: null },
      });
      expect((await fetch(`${origin}/fixture/init`)).ok).toBe(true);
    });

    it("lists durable instances and deduplicates management requests across restarts", async () => {
      const requestId = crypto.randomUUID();
      const id = crypto.randomUUID();

      const input = {
        action: "create",
        workflow: "fixture",
        id,
        params: { id, mode: "sequential" },
      };

      expect(await manage(input, requestId)).toEqual({ result: { id } });
      await status(id, "waiting");
      await stop(true);
      await start();
      expect(await manage(input, requestId)).toEqual({ result: { id } });

      const listed = z
        .object({ result: z.object({ instances: z.array(z.object({ id: z.string() })) }) })
        .parse(await manage({ action: "list", workflow: "fixture" }));

      expect(listed.result.instances.some((instance) => instance.id === id)).toBe(true);
      await manage({
        action: "sendEvent",
        workflow: "fixture",
        id,
        event: { type: "continue", payload: { add: 1 } },
      });
      expect(await status(id, "complete")).toMatchObject({ output: 42 });
      await expect(manage({ ...input, id: crypto.randomUUID() }, requestId)).rejects.toThrow(
        "already used",
      );
      const response = await fetch(`${origin}/.well-known/widefleet/workflows`, { method: "POST" });
      expect(response.status).toBe(403);
    });

    it("preserves custom NonRetryableError names and rejects nested steps without retrying", async () => {
      const id = await create("custom-error");
      expect(await status(id, "errored")).toMatchObject({
        error: { name: "ApplicationFailure", message: "permanent custom error" },
      });
      expect(labels(id)).toEqual(["custom-error"]);
      expect(await status(await create("nested"), "errored")).toMatchObject({
        error: { message: "Workflow steps cannot be nested" },
      });
    });

    it("supports batch creation, native retention options and batch deletion results", async () => {
      const id = crypto.randomUUID();
      expect(await call("batch", id)).toEqual({ ids: [`${id}-a`, `${id}-b`] });
      await status(`${id}-a`, "complete");
      await status(`${id}-b`, "complete");
      expect(await call("deleteBatch", id)).toEqual({
        deleted: [{ id: `${id}-a` }, { id: `${id}-a` }, { id: `${id}-b` }],
        errors: [
          { id: `${id}-missing`, code: 10400, message: "workflows.api.error.instance.not_found" },
        ],
      });
    });

    it("exposes structured-clone outputs through JSON management queries", async () => {
      const id = await create("output");
      await vi.waitFor(async () => {
        expect(await manage({ action: "status", workflow: "fixture", id })).toMatchObject({
          result: {
            status: "complete",
            output: {
              integer: { $type: "BigInt", value: "42" },
              map: { $type: "Map", entries: [["key", 7]] },
            },
          },
        });
      });
    });

    it.each(["binding", "management"])(
      "deletes expired instances through %s and releases their IDs",
      async (source) => {
        const id = await create("loop", { expire: "1" });
        await vi.waitFor(async () => {
          const listed = z
            .object({
              result: z.object({
                instances: z.array(z.object({ id: z.string(), status: z.string() })),
              }),
            })
            .parse(await manage({ action: "list", workflow: "fixture" }));

          expect(listed.result.instances.find((instance) => instance.id === id)?.status).toBe(
            "expired",
          );
        });

        if (source === "binding") expect(await call("delete", id)).toEqual({ ok: true });
        else
          expect(await manage({ action: "delete", workflow: "fixture", id })).toEqual({
            result: null,
          });
        expect(await call("create", id, { mode: "loop" })).toEqual({ id });
        expect(await status(id, "complete")).toMatchObject({ output: 3 });
      },
    );

    it("purges instances and rejects further creation before app removal", async () => {
      const id = await create("sequential");
      await status(id, "waiting");
      expect(await manage({ action: "purge" })).toEqual({ result: { done: true } });
      await expect(call("create", crypto.randomUUID(), { mode: "sequential" })).rejects.toThrow(
        "being deleted",
      );
    });
  },
);

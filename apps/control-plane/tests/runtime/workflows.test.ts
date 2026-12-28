import { prepareRuntime, startWorkerd } from "./workerd.fixture.ts";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

// Exercise native Workflow execution and the RPC features
// needed to execute an app Workflow inside its existing Dynamic Worker.
describe.runIf(process.env["RUN_DYNAMIC_TESTS"] === "1")(
  "Workflow compatibility on pinned workerd",
  () => {
    let directory: string;
    let runtime: Awaited<ReturnType<typeof startWorkerd>> | undefined;
    let origin: string;

    const stop = async () => runtime?.stop();

    const start = async () => {
      runtime = await startWorkerd(directory, "runtime.capnp");
      origin = runtime.origin;
    };

    const call = async (path: string) => {
      const response = await fetch(`${origin}${path}`);
      expect(response.ok).toBe(true);

      return z.json().parse(await response.json());
    };

    beforeAll(async () => {
      directory = await mkdtemp(join(tmpdir(), "widefleet-workflow-test-"));

      const app = `import { WorkerEntrypoint, WorkflowEntrypoint } from 'cloudflare:workers';
        export class AppWorkflow extends WorkflowEntrypoint {
          async run(event, step) {
            return step.do('value', async () => event.payload.value);
          }
        }
        export class Runner extends WorkerEntrypoint {
          ping() { return 'ready'; }
          double(value) { return value * 2; }
        }
        export default { fetch() { return new Response('ready'); } };`;

      await writeFile(
        join(directory, "index.js"),
        `import { WorkflowEntrypoint } from 'cloudflare:workers';
        function load(env) {
          return env.WIDEFLEET_LOADER.get('synthetic-app', () => ({
            compatibilityDate: '2026-10-01',
            mainModule: 'app.js',
            modules: { 'app.js': ${JSON.stringify(app)} },
            globalOutbound: null,
          }));
        }
        export * from './runtime.js';
        export class AppWorkflow extends WorkflowEntrypoint {
          async run(event, step) {
            if (event.instanceId === 'native') {
              const value = await step.do('value', async () => event.payload.value);
              await step.waitForEvent('continue', { type: 'continue', timeout: '5 minutes' });
              return value;
            }
            if (event.instanceId === 'bridge') return load(this.env).getEntrypoint('AppWorkflow').run(event, step);
            const app = load(this.env).getEntrypoint('Runner');
            const value = await step.do('compute', () => app.double(event.payload.value));
            const next = await step.waitForEvent('continue', { type: 'continue', timeout: '5 minutes' });
            return step.do('finish', () => app.double(value + next.payload.add));
          }
        }
        export default { async fetch(request, env) {
          const url = new URL(request.url);
          if (url.pathname === '/native/create') {
            const instance = await env.WIDEFLEET_WORKFLOWS.create({ id: 'native', params: { value: 42 } });
            return Response.json({ id: instance.id });
          }
          if (url.pathname === '/native/status') return Response.json(await (await env.WIDEFLEET_WORKFLOWS.get('native')).status());
          if (url.pathname === '/native/continue') {
            await (await env.WIDEFLEET_WORKFLOWS.get('native')).sendEvent({ type: 'continue', payload: {} });
            return Response.json({ sent: true });
          }
          if (url.pathname === '/dynamic/ping') return Response.json(await load(env).getEntrypoint('Runner').ping());
          if (url.pathname === '/bridge/create') {
            const instance = await env.WIDEFLEET_WORKFLOWS.create({ id: 'bridge', params: { value: 42 } });
            return Response.json({ id: instance.id });
          }
          if (url.pathname === '/bridge/status') return Response.json(await (await env.WIDEFLEET_WORKFLOWS.get('bridge')).status());
          if (url.pathname === '/orchestrated/create') {
            const instance = await env.WIDEFLEET_WORKFLOWS.create({ id: 'orchestrated', params: { value: 10 } });
            return Response.json({ id: instance.id });
          }
          if (url.pathname === '/orchestrated/status') return Response.json(await (await env.WIDEFLEET_WORKFLOWS.get('orchestrated')).status());
          if (url.pathname === '/orchestrated/continue') {
            await (await env.WIDEFLEET_WORKFLOWS.get('orchestrated')).sendEvent({ type: 'continue', payload: { add: 1 } });
            return Response.json({ sent: true });
          }
          return new Response('Not found', { status: 404 });
        } };`,
      );
      await prepareRuntime(directory, {});
      await start();
    }, 30000);

    afterAll(async () => {
      await stop();

      if (directory) await rm(directory, { recursive: true, force: true });
    });

    it("resumes a native Workflow after restarting the runtime and receiving an event", async () => {
      expect(await call("/native/create")).toEqual({ id: "native" });
      await vi.waitFor(async () =>
        expect(await call("/native/status")).toMatchObject({ status: "waiting" }),
      );
      await stop();
      await start();
      expect(await call("/native/status")).toMatchObject({ status: "waiting" });
      expect(await call("/native/continue")).toEqual({ sent: true });
      await vi.waitFor(async () =>
        expect(await call("/native/status")).toMatchObject({ status: "complete", output: 42 }),
      );
    }, 30000);

    it("passes a native WorkflowStep to a dynamic WorkflowEntrypoint", async () => {
      expect(await call("/dynamic/ping")).toBe("ready");
      expect(await call("/bridge/create")).toEqual({ id: "bridge" });
      await vi.waitFor(async () =>
        expect(await call("/bridge/status")).toMatchObject({ status: "complete", output: 42 }),
      );
    });

    it("orchestrates Dynamic Worker steps through native Workflows across a restart", async () => {
      expect(await call("/orchestrated/create")).toEqual({ id: "orchestrated" });
      await vi.waitFor(async () =>
        expect(await call("/orchestrated/status")).toMatchObject({ status: "waiting" }),
      );
      await stop();
      await start();
      expect(await call("/orchestrated/status")).toMatchObject({ status: "waiting" });
      expect(await call("/orchestrated/continue")).toEqual({ sent: true });
      await vi.waitFor(async () =>
        expect(await call("/orchestrated/status")).toMatchObject({
          status: "complete",
          output: 42,
        }),
      );
    }, 30000);
  },
);

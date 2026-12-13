import { executionRecorder } from "./execution-limits.fixture.ts";

export const appSource = `
import { env as importedEnv, WorkflowEntrypoint } from 'cloudflare:workers';
import { connect } from 'cloudflare:sockets';
import { NonRetryableError } from 'cloudflare:workflows';

export class ExampleWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    if (event.schedule) return step.do('scheduled', async () => ({ schedule: event.schedule, payload: event.payload ?? null }));
    const mode = event.payload.mode;
    const record = async (label, context) => {
      await this.env.DB.exec('CREATE TABLE IF NOT EXISTS workflow_attempts (id TEXT, label TEXT, attempt INTEGER)');
      await this.env.DB.prepare('INSERT INTO workflow_attempts VALUES (?, ?, ?)').bind(event.instanceId, label, context.attempt).run();
      return context;
    };
    if (mode === 'worker-cache') {
      await step.do('started', context => record('started', context));
      if (event.payload.wait) await step.waitForEvent('continue', { type: 'continue', timeout: '5 minutes' });
      return step.do('inspect', async () => {
        console.info('worker-cache:' + event.instanceId);
        return {
          handler: 'example', instanceId: event.instanceId, value: event.payload.value,
          workflowName: event.workflowName, connected: !!this.env.SERVICE,
          network: (await fetch('https://allowed.example.test/ok')).status,
        };
      });
    }
    if (mode === 'fatal' || mode === 'caught') {
      try {
        return await step.do('failure', { retries: { limit: 2, delay: 10 } }, async context => {
          await record('failure', context);
          throw new NonRetryableError('permanent fixture', 'ApplicationFailure');
        });
      } catch (error) {
        if (mode === 'fatal') throw error;
        await this.env.KV.put('caught:' + event.instanceId, JSON.stringify({ name: error.name, message: error.message, permanent: error instanceof NonRetryableError }));
        await step.waitForEvent('continue', { type: 'continue', timeout: '5 minutes' });
        return { name: error.name, message: error.message, permanent: error instanceof NonRetryableError };
      }
    }
    if (mode === 'retry') {
      return step.do('retry', { retries: { limit: 2, delay: 10 } }, async context => {
        await record('retry', context);
        if (context.attempt < 3) throw new Error('temporary fixture');
        return { step: context.step, attempt: context.attempt };
      });
    }
    if (mode === 'parallel') {
      return Promise.all([
        ...[1, 2].map(value => step.do('same', async context => {
          await record('same', context);
          return { value, step: context.step };
        })),
        step.waitForEvent('continue', { type: 'continue', timeout: '5 minutes' }),
      ]);
    }
    if (mode === 'sleep') {
      await step.sleep('nap', 1);
      // Persisting the deadline and crossing Worker RPC boundaries must leave
      // time for native sleepUntil to receive a future timestamp on busy runners.
      const deadline = await step.do('deadline', async () => new Date(Date.now() + 1000));
      await step.sleepUntil('until', deadline);
      return step.do('awake', context => record('awake', context));
    }
    if (mode === 'nested') return step.do('outer', () => step.do('inner', async () => 'invalid'));
    if (mode === 'permissions') {
      await step.waitForEvent('continue', { type: 'continue', timeout: '5 minutes' });
      return step.do('inspect', async () => ({ connected: !!this.env.SERVICE, secret: this.env.PRIVATE_ROOT_SECRET ?? null }));
    }
    if (mode === 'secrets') {
      await step.do('started', context => record('started', context));
      await step.waitForEvent('continue', { type: 'continue', timeout: '5 minutes' });
      return step.do('inspect', async () => ({ secret: await this.env.WIDEFLEET_SECRETS.get('TOKEN').catch(() => null) }));
    }
    if (mode === 'delegation') return step.do('delegation', async () => ({ caller: this.ctx.props.caller, delegation: await this.env.SERVICE.delegation() }));
    if (mode === 'restart') {
      await step.do('first', context => record('first', context));
      return step.do('second', context => record('second', context));
    }
    const value = await step.do('prepare', async () => {
      await this.env.DB.exec('CREATE TABLE IF NOT EXISTS workflow_steps (id TEXT PRIMARY KEY)');
      await this.env.DB.prepare('INSERT INTO workflow_steps VALUES (?)').bind(event.instanceId).run();
      return this.env.SERVICE.add(event.payload.value, 1);
    });
    const next = await step.waitForEvent('continue', { type: 'continue', timeout: '5 minutes' });
    return step.do('finish', () => value + next.payload.add);
  }
}

export class OtherWorkflow extends ExampleWorkflow {
  async run(event, step) { return { ...await super.run(event, step), handler: 'other' }; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/logs') {
      console.info('fixture plain log', { value: 42 });
      console.error(JSON.stringify({ widefleet: 1, source: 'browser', kind: 'error', message: 'older browser', buildId: 'older-build' }));
      return new Response('logged');
    }
    if (url.pathname === '/env') return Response.json({ keys: Object.keys(env), imported: Object.keys(importedEnv) });
    if (url.pathname === '/throw') throw new Error('fixture application failure');
    if (url.pathname === '/service') return Response.json(await env.SERVICE.add(20, 22));
    if (url.pathname === '/secret') return Response.json(await env.WIDEFLEET_SECRETS.get('TOKEN').catch(() => null));
    if (url.pathname === '/resources') {
      await env.DB.exec('CREATE TABLE IF NOT EXISTS records (value TEXT)');
      if (request.method === 'PUT') {
        const value = await request.text();
        await env.DB.prepare('INSERT INTO records VALUES (?)').bind(value).run();
        await env.KV.put('value', value);
        await env.FILES.put('value', value, { httpMetadata: { contentType: 'text/plain' } });
      }
      const file = await env.FILES.get('value');
      return Response.json({
        rows: (await env.DB.prepare('SELECT value FROM records ORDER BY rowid').all()).results,
        kv: await env.KV.get('value'), file: file ? await file.text() : null,
      });
    }
    if (url.pathname === '/fetch') {
      const response = await fetch(url.searchParams.get('url'));
      return Response.json({ status: response.status, body: await response.text() });
    }
    if (url.pathname === '/tcp') {
      try {
        const socket = connect(url.searchParams.get('address'));
        await socket.opened;
        await socket.close();
        return Response.json({ connected: true });
      } catch (error) { return Response.json({ error: String(error) }); }
    }
    if (url.pathname === '/queue') {
      if (request.method === 'POST') await env.JOBS.send({ value: await request.text() });
      return Response.json(await env.KV.get('queue'));
    }
    if (url.pathname === '/cron') return Response.json(await env.KV.get('cron'));
    if (url.pathname === '/workflow') {
      const id = url.searchParams.get('id');
      if (request.method === 'POST') return Response.json({ id: (await env.WORKFLOW.create({ id, params: { value: Number(url.searchParams.get('value') ?? 20), mode: url.searchParams.get('mode'), wait: url.searchParams.get('wait') === 'true' } })).id });
      const instance = await env.WORKFLOW.get(id);
      if (request.method === 'PUT') {
        const action = url.searchParams.get('action');
        if (action === 'pause') await instance.pause();
        else if (action === 'resume') await instance.resume();
        else if (action === 'restart') await instance.restart({ from: { name: 'second', type: 'do', count: 1 } });
        else await instance.sendEvent({ type: 'continue', payload: { add: 21 } });
        return Response.json({ ok: true });
      }
      return Response.json(await instance.status());
    }
    if (url.pathname === '/workflow/steps') return Response.json((await env.DB.prepare('SELECT id FROM workflow_steps ORDER BY id').all()).results);
    if (url.pathname === '/workflow/error') return Response.json(await env.KV.get('caught:' + url.searchParams.get('id'), 'json'));
    if (url.pathname === '/workflow/attempts') {
      await env.DB.exec('CREATE TABLE IF NOT EXISTS workflow_attempts (id TEXT, label TEXT, attempt INTEGER)');
      return Response.json((await env.DB.prepare('SELECT label, attempt FROM workflow_attempts WHERE id = ? ORDER BY rowid').bind(url.searchParams.get('id')).all()).results);
    }
    return env.ASSETS.fetch(request);
  },
  async scheduled(controller, env, ctx) {
    const runs = await env.KV.get('cron-runs', 'json') ?? [];
    ctx.waitUntil(Promise.all([
      env.KV.put('cron', controller.cron),
      env.KV.put('cron-runs', JSON.stringify([...runs, controller.scheduledTime])),
    ]));
  },
  async queue(batch, env, ctx) {
    for (const message of batch.messages) {
      ctx.waitUntil(env.KV.put('queue', message.body.value));
      message.ack();
    }
  },
};
`;

export const parentSource = `
import runtime, { RuntimeManagement as BaseManagement, HostAuthority as RuntimeHostAuthority, CloudflareWorkflowCatalog as RuntimeWorkflowCatalog, CloudflareAppWorkflow as RuntimeAppWorkflow, WorkflowSessions as RuntimeWorkflowSessions } from './runtime.js';
import { WorkerEntrypoint, WorkflowEntrypoint } from 'cloudflare:workers';
import { connect } from 'cloudflare:sockets';
export * from './runtime.js';
${executionRecorder}
export class RuntimeManagement extends BaseManagement {
  constructor(ctx, env) { super(ctx, recordExecution(env)); }
}
const logRecords = [];
const workflowWorkers = [];
const collectorRequests = [];
for (const level of ['log', 'debug', 'info', 'warn', 'error']) {
  const originalLog = console[level];
  console[level] = (...args) => {
    if (args[0]?.widefleetLog === 1) logRecords.push(args[0]);
    else originalLog(...args);
  };
}

export class AppService extends WorkerEntrypoint {
  invoke(method, [a, b], proof) {
    // The delegation a service receives from the calling app: the caller and what bounds it.
    if (method === 'delegation') return proof ? JSON.parse(atob(proof.split('.')[0].replaceAll('-', '+').replaceAll('_', '/'))) : null;
    return a + b;
  }
}

export class CloudflareAppWorkflow extends RuntimeAppWorkflow {
  run(event, step) {
    const record = { instanceId: event.payload.id, key: null, loads: 0 };
    workflowWorkers.push(record);
    const loader = recordExecution(this.env).WIDEFLEET_LOADER;
    return new RuntimeAppWorkflow(this.ctx, {
      ...this.env,
      WIDEFLEET_LOADER: {
        get(key, callback) {
          record.key = key;
          return loader.get(key, () => { record.loads++; return callback(); });
        },
        load(code) { record.loads++; return loader.load(code); },
      },
    }).run(event, step);
  }
}

export class CloudflareWorkflowCatalog extends RuntimeWorkflowCatalog {
  constructor(ctx, env) {
    super(ctx, {
      ...env,
      WIDEFLEET_WORKFLOWS: {
        async create(options) {
          const fault = await ctx.storage.get('creationFault');
          if (fault === 'before') throw new Error('Synthetic Workflow creation failure');
          const instance = await env.WIDEFLEET_WORKFLOWS.create(options);
          if (fault === 'after') throw new Error('Synthetic Workflow response failure');
          return instance;
        },
        async get(id) {
          if (await ctx.storage.get('creationFault') === 'lookup')
            throw new Error('Synthetic Workflow lookup failure');
          return env.WIDEFLEET_WORKFLOWS.get(id);
        },
      },
      AUTH_CONFIG: {
        async get(key, ...args) {
          if (key.endsWith('/http-availability')) {
            const mode = await ctx.storage.get('admissionFault');
            if (mode) {
              const reads = (await ctx.storage.get('admissionReads') ?? 0) + 1;
              await ctx.storage.put('admissionReads', reads);
              if (reads > 1 && mode === 'blocked') return JSON.stringify({ blocked: true });
              if (reads > 1 && mode === 'error') throw new Error('Synthetic admission read failure');
            }
          }
          return env.AUTH_CONFIG.get(key, ...args);
        },
      },
    });
  }
  async admissionFault(mode) {
    await this.ctx.storage.put('admissionFault', mode);
    await this.ctx.storage.put('admissionReads', 0);
  }
  async admissionReads() { return await this.ctx.storage.get('admissionReads') ?? 0; }
  async creationFault(mode) { await this.ctx.storage.put('creationFault', mode); }
  async nativeExists(scope, id) {
    const record = await this.ctx.storage.get('instance/' + scope.workflow + '/' + id);
    if (!record) return false;
    try {
      await this.env.WIDEFLEET_WORKFLOWS.get(record.nativeId);
      return true;
    } catch (error) {
      if (/not.found|does not exist/i.test(error.message)) return false;
      throw error;
    }
  }
  async forgetStart(scope, id) {
    const key = 'instance/' + scope.workflow + '/' + id;
    const record = await this.ctx.storage.get(key);
    if (!record) throw new Error('Missing fixture Workflow record');
    await this.ctx.storage.put(key, { ...record, started: false });
  }
  async seedPending(scope, id) {
    const app = await this.env.WIDEFLEET_HOSTS.getByName(scope.hostname).lookup(scope.hostname);
    await this.ctx.storage.put('instance/' + scope.workflow + '/' + id, {
      id, nativeId: crypto.randomUUID(), createdAt: new Date().toISOString(),
      creation: {}, started: false,
      start: { ...scope, id, version: app.version, params: { mode: 'sleep' } },
    });
  }
}

// Lists what the authority stored.
export class HostAuthority extends RuntimeHostAuthority {
  seed(record) { this.ctx.storage.kv.put('record', record); }
  async storedKeys() {
    return [...this.ctx.storage.kv.list()].map(([key]) => key);
  }
}

export class PauseWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    const key = 'pause:' + event.instanceId;
    try {
      await step.do('started', () => this.env.KV.put(key + ':started', 'true'));
      await step.waitForEvent('continue', { type: 'continue', timeout: '5 minutes' });
      return 'recovered';
    } catch (error) {
      try {
        await step.do('record-failure', () => this.env.KV.put(key + ':failed', 'true'));
      } finally {
        // Observe that the catch has settled before checking for forbidden side effects.
        await this.env.KV.put(key + ':caught', 'true');
      }
      throw error;
    }
  }
}

// Only the parent's final transport is replaced. Child fetches still cross the
// real globalOutbound binding and the unchanged network policy gateway.
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.origin === 'https://collector.example.test') {
    collectorRequests.push({ url: request.url, authorization: request.headers.get('authorization'), body: await request.text() });
    return new Response(null, { status: 204 });
  }
  if (url.origin !== 'https://allowed.example.test') throw new Error('Unapproved fixture transport');
  if (request.redirect !== 'manual') throw new Error('Gateway followed redirects in the parent');
  if (url.pathname === '/redirect') return new Response(null, { status: 302, headers: { location: 'https://denied.example.test/private' } });
  return new Response('allowed fixture');
};

export default {
  ...runtime,
  async fetch(request, env, ctx) {
    env = recordExecution(env);
    const executionPolicy = request.headers.get('x-fixture-execution-policy');
    if (executionPolicy !== null) env.WIDEFLEET_EXECUTION_LIMITS = executionPolicy;
    const url = new URL(request.url);
    url.protocol = "https:";
    url.port = "";
    request = new Request(url, request);
    if (request.headers.get('x-fixture-management') === 'true') {
      request.headers.delete('x-fixture-management');
      return env.RUNTIME_MANAGEMENT.fetch(request);
    }
    if (url.pathname === '/fixture/logs') return Response.json(logRecords);
    if (url.pathname === '/fixture/executions') return Response.json(executions.splice(0));
    if (url.pathname === '/fixture/workflow-workers') return Response.json(workflowWorkers);
    if (url.pathname === '/fixture/collector-requests') return Response.json(collectorRequests);
    if (url.pathname === '/fixture/workflow-session') {
      let loads = 0;
      const loader = env.WIDEFLEET_LOADER;
      const sessions = new RuntimeWorkflowSessions(ctx, {
        ...env,
        WIDEFLEET_LOADER: {
          ...loader,
          load(code) { loads++; return loader.load(code); },
        },
      });
      try {
        const session = await sessions.open(await request.json());
        session.close();
        return Response.json({ loads });
      } catch (error) { return Response.json({ loads, error: error.message }); }
    }
    if (url.pathname === '/fixture/workflow-binding') {
      const { scope, method, id, options, action } = await request.json();
      try {
        if (['seedPending', 'forgetStart', 'admissionFault', 'admissionReads', 'creationFault', 'nativeExists'].includes(method)) {
          const catalog = env.WIDEFLEET_WORKFLOW_CATALOG.get(env.WIDEFLEET_WORKFLOW_CATALOG.idFromName(scope.appId));
          if (method === 'seedPending') await catalog.seedPending(scope, id);
          if (method === 'forgetStart') await catalog.forgetStart(scope, id);
          if (method === 'admissionFault') await catalog.admissionFault(options);
          if (method === 'admissionReads') return Response.json(await catalog.admissionReads());
          if (method === 'creationFault') await catalog.creationFault(options);
          if (method === 'nativeExists') return Response.json(await catalog.nativeExists(scope, id));
          return Response.json({ ok: true });
        }
        const binding = ctx.exports.WorkflowBinding({ props: scope });
        const result = method === 'create' ? await binding.create(options)
          : method === 'createBatch' ? await binding.createBatch(options)
          : method === 'get' ? await binding.get(id)
          : await binding.instance(id, action, options);
        return Response.json(result);
      } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
    }
    if (url.pathname === '/fixture/availability') {
      const { organizationId = 'widefleet', value } = await request.json();
      const key = 'organizations/' + organizationId + '/http-availability';
      if (value === null) await env.AUTH_CONFIG.delete(key);
      else await env.AUTH_CONFIG.put(key, value);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/fixture/auth-route') {
      const { hostname, value } = await request.json();
      if (value === null) await env.AUTH_CONFIG.delete('apps/' + hostname);
      else await env.AUTH_CONFIG.put('apps/' + hostname, value);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/fixture/scheduled') {
      const { time, mode, reset } = await request.json();
      if (reset) await Promise.all([env.KV.delete('cron-runs'), env.PREVIEW_KV.delete('cron-runs')]);
      let error = null;
      try {
        await runtime.scheduled({cron:'* * * * *',scheduledTime:time}, {
          ...env,
          WIDEFLEET_HTTP_AVAILABILITY: mode === 'disabled' ? '' : env.WIDEFLEET_HTTP_AVAILABILITY,
          AUTH_CONFIG: {
            get(key, ...args) {
              if (mode === 'disabled'
                || (mode === 'status-error' && key === 'organizations/widefleet/http-availability')
                || (mode === 'route-error' && key === 'apps/app.example.test'))
                throw new Error('Synthetic cron KV failure');
              return env.AUTH_CONFIG.get(key, ...args);
            },
          },
        }, ctx);
      } catch (cause) { error = cause.message; }
      return Response.json({error, runs: await Promise.all([
        env.KV.get('cron-runs', 'json'), env.PREVIEW_KV.get('cron-runs', 'json'),
      ])});
    }
    if (url.pathname === '/fixture/pause-workflow') {
      const id = url.searchParams.get('id');
      const instance = request.method === 'POST'
        ? await env.PAUSE_WORKFLOW.create({ id })
        : await env.PAUSE_WORKFLOW.get(id);
      if (request.method === 'PUT') {
        if (url.searchParams.get('action') === 'pause') await instance.pause();
        else {
          await instance.resume();
          await instance.sendEvent({ type: 'continue', payload: null });
        }
      }
      const state = await instance.status();
      for (const name of ['started', 'failed', 'caught'])
        state[name] = await env.KV.get('pause:' + id + ':' + name) === 'true';
      return Response.json(state);
    }
    if (url.pathname === '/fixture/tcp') {
      const socket = connect(url.searchParams.get('address'));
      await socket.opened;
      await socket.close();
      return Response.json({ connected: true });
    }
    if (url.pathname === '/fixture/delete-object') {
      await env.WIDEFLEET_PACKAGES.delete(url.searchParams.get('key'));
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/fixture/authority') {
      const { hostname, record, version } = await request.json();
      if (version) await env.WIDEFLEET_PACKAGES.put('versions/' + version.appId + '/' + version.version + '.json', JSON.stringify(version));
      if (record) await env.WIDEFLEET_HOSTS.getByName(hostname).seed(record);
      return new Response(null, {status:204});
    }
    if (url.pathname === '/fixture/legacy-hosts') {
      if (request.method === 'DELETE') {
        await env.WIDEFLEET_PACKAGES.delete('hosts/' + url.searchParams.get('hostname') + '.json');
        return new Response(null, { status: 204 });
      }
      if (request.method === 'PUT') {
        const { hostname, record, sequence } = await request.json();
        await env.WIDEFLEET_PACKAGES.put('hosts/' + hostname + '.json', JSON.stringify(record), { customMetadata: { widefleet_deployment_sequence: String(sequence) } });
        if (!record.deleted) await env.WIDEFLEET_PACKAGES.put('versions/' + record.appId + '/' + record.version + '.json', JSON.stringify(record));
        return new Response(null, { status: 204 });
      }
      if (request.method === 'POST') {
        // An earlier control plane's first publication.
        const { hostname, record } = await request.json();
        const written = await env.WIDEFLEET_PACKAGES.put('hosts/' + hostname + '.json', JSON.stringify(record), { onlyIf: { etagDoesNotMatch: '*' } });
        return Response.json({ written: written !== null });
      }
      const hostname = url.searchParams.get('hostname');
      if (url.searchParams.has('stored'))
        return Response.json(await env.WIDEFLEET_HOSTS.getByName(hostname).storedKeys());
      const object = await env.WIDEFLEET_PACKAGES.get('hosts/' + hostname + '.json');
      return Response.json(object ? { etag: object.etag, body: await object.json() } : null);
    }
    if (url.pathname === '/fixture/publish') {
      const { app, modules, assets } = await request.json();
      for (const module of modules) await env.WIDEFLEET_PACKAGES.put('apps/' + app.appId + '/modules/' + module.hash, module.source);
      for (const asset of assets) await env.WIDEFLEET_PACKAGES.put('apps/' + app.appId + '/assets/' + asset.hash, asset.source);
      await env.WIDEFLEET_PACKAGES.put('versions/' + app.appId + '/' + app.version + '.json', JSON.stringify(app));
      const authority = env.WIDEFLEET_HOSTS.getByName(app.hostname);
      const current = await authority.lookup(app.hostname);
      const published = await authority.commit(app.hostname, current?.generation ?? 0, { state: 'serving', appId: app.appId, version: app.version, deploymentSequence: 0 });
      if (!published.committed) throw new Error('The fixture publication was not committed');
      await env.AUTH_CONFIG.put('apps/' + app.hostname, JSON.stringify({organizationId:"widefleet",appId:app.appId, access:{revision:1,groups:[]}}));
      return new Response(null, { status: 204 });
    }
    const mode = request.headers.get('x-fixture-storage-mode');
    if (!mode) return runtime.fetch(request, env, ctx);
    let hostStarted = false;
    let statusStarted = false;
    const response = await runtime.fetch(request, {
      ...env,
      WIDEFLEET_HTTP_AVAILABILITY: mode === 'disabled' ? '' : env.WIDEFLEET_HTTP_AVAILABILITY,
      WIDEFLEET_HOSTS: {
        getByName(name, options) {
          const authority = env.WIDEFLEET_HOSTS.getByName(name, options);
          return {
            async lookup(hostname) {
              hostStarted = true;
              if (mode === 'host-error') throw new Error('Synthetic host authority failure');
              const record = await authority.lookup(hostname);
              if (mode === 'parallel' && !statusStarted) throw new Error('KV read did not start alongside the host lookup');
              return record;
            },
          };
        },
      },
      // Only immutable versions may be read from storage, and none once cached.
      WIDEFLEET_PACKAGES: new Proxy(env.WIDEFLEET_PACKAGES, {
        get(target, name) {
          if (name === 'get') return async (...args) => {
            if (args[0].startsWith('hosts/') || (mode === 'cached-version' && args[0].startsWith('versions/')))
              throw new Error('Synthetic storage read of ' + args[0]);
            return target.get(...args);
          };
          const value = target[name];
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }),
      AUTH_CONFIG: {
        async get(key, ...args) {
          if (key.endsWith('/http-availability')) {
            statusStarted = true;
            if (mode === 'parallel' && !hostStarted) throw new Error('The host lookup has not started');
            if (mode === 'kv-error' || mode === 'disabled') throw new Error('Synthetic KV failure');
          }
          return env.AUTH_CONFIG.get(key, ...args);
        },
      },
    }, ctx);
    if (mode === 'parallel' && !statusStarted) throw new Error('Missing KV read');
    return response;
  },
};
`;

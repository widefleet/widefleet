import { prepareRuntime, startWorkerd } from "./runtime/workerd.fixture.ts";
import { workloadToken } from "@platform/app-runtime/workload";
import { chromium, expect as expectPage } from "@playwright/test";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import { createServer as createHttpServer } from "node:http";
import { once } from "node:events";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import {
  publishedApp,
  appSecretChange,
  appSecretChangeResult,
  appSecretContext,
  appSecretPreparation,
  appAccessSnapshot,
  serviceDocumentation,
  appSkills,
  runtimeRekeyInput,
  appQuestionsPath,
  pageQuestion,
  assistantConnection,
} from "@platform/contracts";
import { encodeConfiguration } from "@platform/auth-proxy/publication";
import { verifyMcpCliLogin } from "@platform/auth-proxy/mcp-cli-login";
import { mcpManagementAnswer, verifyMcpManagement } from "@platform/auth-proxy/mcp-management";
import { verifyAppDirectory } from "@platform/auth-proxy/app-directory";
import { runtimeIdentity } from "./runtime-identity.ts";
import { hashAsset } from "../src/lib/server/asset-hash.ts";
import { z } from "zod";
import { rekeyRuntime } from "../src/lib/server/runtime-rekey.ts";
import type { TestHarness } from "wrangler";
import { executionProfiles, executionRecorder } from "./cloudflare/execution-limits.fixture.ts";
import { createSealing, parseKeyring, recipientKey, sealFor } from "@platform/contracts/keyring";
import { keySet, keyVersion } from "./keyring.fixture.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));

const hash = (source: string) => createHash("sha256").update(source).digest("hex");

const analyticsEvent = z.object({
  event: z.string(),
  distinct_id: z.string(),
  properties: z.record(z.string(), z.json()),
});

const analyticsBatch = z.object({ batch: z.array(analyticsEvent) });

const sourceId = crypto.randomUUID();

const targetId = crypto.randomUUID();

// The key version the runtime seals with.
const activeKey = keyVersion("test", Buffer.alloc(32, 0xab).toString("base64url"));

// A key version the runtime keeps for reading only; the rewrite moves its values to the active one.
const earlierKey = keyVersion("earlier", Buffer.alloc(32, 0xcd).toString("base64url"));

const identitySourceId = crypto.randomUUID();

const relayId = crypto.randomUUID();

const identityTargetId = crypto.randomUUID();

const connectorId = crypto.randomUUID();

// An app page that shows whom the proxy signed in.
const browserAppId = crypto.randomUUID();

// A connector whose launch URL carries the completion URL and caller it was prepared with.
// Only bob has finished the administrator setup the connector checks.
const connector = `import {WorkerEntrypoint} from 'cloudflare:workers';
export default class Connector extends WorkerEntrypoint { lookup(status, connectUrl) { return {status:status ?? 'connection_required',connectUrl:connectUrl ?? this.env.WIDEFLEET_ORIGIN,data:{connectUrl:this.env.WIDEFLEET_ORIGIN}}; } fetch(request) { return new Response('connector page '+new URL(request.url).pathname); } }
export class UserConnection extends WorkerEntrypoint {
  status() { return {setup:this.ctx.props.caller?.subject==='bob' ? 'ready' : 'required',connection:'disconnected',account:null}; }
  prepare({completionUrl}) { if(completionUrl.endsWith('/broken')) throw new Error('provider token secret'); const url=new URL(this.env.WIDEFLEET_ORIGIN+'/connect/start'); url.searchParams.set('completion',completionUrl); url.searchParams.set('caller',this.ctx.props.caller.subject); return {url:url.href,expiresAt:new Date(Date.now()+120000).toISOString()}; }
  disconnect() { return {disconnected:true}; }
}`;

// Calls the connector and tries to manage the person's connection itself.
const connectorCaller = `export default {async fetch(request, env) {
  const url=new URL(request.url);
  if(url.pathname==='/link') return Response.json(await env.CRM.lookup(url.searchParams.get('status') ?? undefined, url.searchParams.get('url') ?? undefined));
  if(url.pathname==='/disconnect') { try { return Response.json(await env.ACCOUNT.disconnect()); } catch (error) { return new Response(error.message, {status:409}); } }
  return new Response('app page '+url.pathname);
}};`;

const identitySource = (
  handler: "object" | "class",
) => `import {WorkerEntrypoint} from 'cloudflare:workers';
async function handle(request, env, ctx) {
  const path=new URL(request.url).pathname;
  if(path==='/proof') return new Response(ctx.props.callerProof);
  if(path==='/forge') return Response.json(await env.WIDEFLEET_SERVICE_RELAY.invoke('who',[],request.headers.get('test-proof') ?? 'forged'));
  if(path==='/app') return Response.json({app:ctx.props.callerApp});
  if(path==='/fake-caller') { ctx.props.caller={issuer:'https://forged.invalid',subject:'bob',name:'Forged'}; ctx.props.callerApp={id:'forged',origin:'https://forged.invalid'}; }
  if(path==='/fetch') return env.RELAY.fetch(new Request('https://relay.invalid/',{headers:{'x-auth-request-user':'forged','x-widefleet-app-caller':'forged',origin:'https://target.apps.example.test','sec-fetch-site':'same-origin'}}));
  return Response.json(await env.RELAY.who());
}
${handler === "object" ? "export default {fetch:handle};" : "export default class Source extends WorkerEntrypoint {fetch(request){return handle(request,this.env,this.ctx);}}"}`;

const identityRelay = `import {WorkerEntrypoint} from 'cloudflare:workers';
class Base extends WorkerEntrypoint {
  async who() { await new Promise(resolve=>setTimeout(resolve,10)); return {relay:this.ctx.props.caller,relayApp:this.ctx.props.callerApp,final:await this.env.FINAL.who()}; }
  async fetch(request) { const result=await this.env.FINAL.fetch(request); return Response.json({relay:this.ctx.props.caller,relayApp:this.ctx.props.callerApp,final:await result.json()}); }
}
export class Relay extends Base {}`;

const identityTarget = `import {WorkerEntrypoint} from 'cloudflare:workers';
export class Identity extends WorkerEntrypoint {
  #marker='private-field';
  async who() { await new Promise(resolve=>setTimeout(resolve,10)); return {caller:this.ctx.props.caller,app:this.ctx.props.callerApp,marker:this.#marker}; }
  fetch(request) { return Response.json({caller:this.ctx.props.caller,app:this.ctx.props.callerApp,claimed:request.headers.get('x-auth-request-user'),transported:request.headers.get('x-widefleet-app-caller'),origin:request.headers.get('origin'),site:request.headers.get('sec-fetch-site')}); }
}`;

// A page whose button calls a service that asks the person before it sends.
const asker = `export default {async fetch(request, env) {
  if(new URL(request.url).pathname==='/send') return Response.json(await env.TARGET.ask('offer-42'));
  if(new URL(request.url).pathname==='/send-long') return Response.json(await env.TARGET.long());
  return new Response('<!doctype html><html><head><title>Offers</title></head><body><button onclick="fetch(\\'/send\\').then(r=>r.text()).then(t=>{document.querySelector(\\'output\\').textContent=t})">Send offer</button><output></output></body></html>',{headers:{'content-type':'text/html'}});
}};`;

const token = "app-service-test-management-token-never-deploy";

const source = `import {WorkerEntrypoint} from 'cloudflare:workers';
export default class Source extends WorkerEntrypoint {
  read() { return this.env.TARGET.read(); }
  slow() { return this.env.TARGET.slow(); }
  fetch(request) { return this.env.TARGET.fetch(request); }
  secret() { return this.env.WIDEFLEET_SECRETS.get('TOKEN'); }
  ask() { return this.env.TARGET.ask('offer-42'); }
  async askAfterBump() { await this.env.TARGET.bump(); return this.env.TARGET.ask('offer-42'); }
  root() { return this.env.WIDEFLEET_SECRETS_KEYS ?? null; }
  async keys() { const keys=this.env.WIDEFLEET_KEYS; const sealed=await keys.encrypt('tokens','provider-access'); const signature=await keys.sign('cookies','session'); return {prefix:sealed.slice(0,3), opened:new TextDecoder().decode(await keys.decrypt('tokens',sealed)), verified:await keys.verify('cookies','session',signature), forged:await keys.verify('cookies','other',signature), foreign:await this.env.TARGET.open(sealed)}; }
  async directory() { const directory=this.env.WIDEFLEET_DIRECTORY; return {search: await directory.searchPeople({query:'Ali',limit:2}), people: await directory.getPeople({ids:['person-1','unknown']}), groupSearch: await directory.searchGroups({query:'Eink'}), groups: await directory.getGroups({ids:['group-1','unknown']}), members: await directory.getGroupMembers({id:'group-1'})}; }
  async identity() { return {own: await this.env.WIDEFLEET_IDENTITY.getToken('data-api', {appId: '${targetId}', organizationId: 'forged'}), target: await this.env.TARGET.identity(), key: this.env.WIDEFLEET_CONTROL_TOKEN ?? null}; }
}`;

const target = (version: string) => `import {WorkerEntrypoint} from 'cloudflare:workers';
export class Reader extends WorkerEntrypoint {
  identity() { return this.env.WIDEFLEET_IDENTITY.getToken('other-api'); }
  async open(sealed) { try { await this.env.WIDEFLEET_KEYS.decrypt('tokens', sealed); return 'opened'; } catch { return 'rejected'; } }
  async read() { return {version:${JSON.stringify(version)}, secret:await this.env.WIDEFLEET_SECRETS.get('TOKEN')}; }
  async bump() { await this.env.KV.put('bumps', String(Number((await this.env.KV.get('bumps')) ?? 0) + 1)); }
  ask(offerId) {
    const input=this.ctx.props.input;
    if(!input) return {resultType:'input_required',inputRequests:{confirm:{message:'Send '+offerId+'?',requestedSchema:{type:'object',properties:{note:{type:'string'}},required:['note']}}},requestState:{seen:'private-offer-text'}};
    return {offerId,input,caller:this.ctx.props.caller?.subject ?? null};
  }
  // Near the 16 KiB limit. A character outside Latin-1 stores each message with two bytes per
  // character, so the question no longer fits a WebSocket attachment.
  long() {
    const input=this.ctx.props.input;
    if(!input) return {resultType:'input_required',inputRequests:Object.fromEntries(['a','b','c','d'].map(name=>[name,{message:'€'+'x'.repeat(3978)}]))};
    return Object.keys(input.inputResponses);
  }
  picture() { return {contentType:'image/png', base64:'A'.repeat(2 * 1024 * 1024)}; }
  download() { return {status:'connected', data:this.picture()}; }
  async slow() { await this.env.KV.put('started','yes'); while (!await this.env.KV.get('release')) await new Promise(resolve=>setTimeout(resolve,10)); return this.read(); }
  fetch() { return new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode(${JSON.stringify(version)}));controller.close();}})); }
}
`;

const snapshot = (appId: string, source: string, version = "v1") =>
  publishedApp.parse({
    id: crypto.randomUUID(),
    appId,
    organizationId: "widefleet",
    version: crypto.randomUUID(),
    deploymentId: crypto.randomUUID(),
    hostname: `${appId}.apps.example.test`,
    secretRevision: appId === targetId ? (version === "v1" ? 1 : 2) : 0,
    metadata: {
      main_module: "worker.js",
      compatibility_date: "2026-10-01",
      web: false,
      entrypoints: appId === sourceId ? ["default"] : ["Reader"],
      bindings: appId === targetId ? [{ type: "kv_namespace", name: "KV", id: "state" }] : [],
      assets: { binding: "ASSETS", upload_session: crypto.randomUUID() },
    },
    modules: [
      { name: "worker.js", type: "esm", sha256: hash(source), size: Buffer.byteLength(source) },
    ],
    manifest: {},
    nativeBindings: appId === targetId ? { KV: "STATE" } : {},
    capabilities:
      appId === sourceId
        ? {
            TARGET: {
              organizationId: "widefleet",
              app: targetId,
              hostname: `${targetId}.apps.example.test`,
              entrypoint: "Reader",
            },
          }
        : {},
    network: { revision: 1, policy: { backend: [], browser: [] } },
  });

describe.runIf(process.env["RUN_SERVICE_TESTS"] === "1").each(["cloudflare", "workerd"])(
  "App-to-app runtime on %s",
  (backend) => {
    let directory: string;
    let harness: TestHarness | undefined;
    let native: Awaited<ReturnType<typeof startWorkerd>> | undefined;
    let origin: string;
    let identityIssuer: string;
    // The organization's publication with a connected Entra directory, which apps read themselves.
    let entraConfiguration: string;
    let googleConfiguration: string;
    let membersConfiguration: string;
    const analytics: z.infer<typeof analyticsEvent>[] = [];

    // Receives the runtime's PostHog batches instead of the real ingestion endpoint.
    const collector = createHttpServer((incoming, response) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.on("end", () => {
        const bytes = Buffer.concat(chunks);
        const body = incoming.headers["content-encoding"] === "gzip" ? gunzipSync(bytes) : bytes;
        analytics.push(...analyticsBatch.parse(JSON.parse(body.toString())).batch);
        response.writeHead(200).end("{}");
      });
    });

    const request = (
      path: string,
      body?:
        | {
            app: z.infer<typeof publishedApp>;
            source: string;
            assets: Record<string, string>;
            documentation?: z.input<typeof serviceDocumentation> | undefined;
            skills?: z.input<typeof appSkills> | undefined;
          }
        | z.infer<typeof appSecretPreparation>
        | z.infer<typeof appSecretChange>
        | { key: string }
        | { identity: { appId: string; organizationId: string; hostname: string } }
        | { availability: "blocked" | "clear" | "unavailable" }
        | { hostname: string; appId: string; access: z.infer<typeof appAccessSnapshot> }
        | { subject: string; groups: string[]; resource?: string }
        | { hostname: string; refresh: boolean }
        | {
            hostname: string;
            route: {
              organizationId: string;
              appId: string;
              access: z.infer<typeof appAccessSnapshot>;
            };
          }
        | { count: number }
        | { app: string | null }
        | { organizationId: string; issuer: string; subject: string; id?: string }
        | { subject: string; grantId: string }
        | { key: string; value: string }
        | { configuration: string }
        | z.infer<typeof runtimeRekeyInput>,
      headers: Record<string, string> = {},
    ) =>
      (harness ? harness.fetch : fetch)(
        `${origin}${path}`,
        body === undefined ? { headers } : { method: "POST", body: JSON.stringify(body), headers },
      );

    const publish = async (
      appId: string,
      code: string,
      version = "v1",
      changes: Partial<z.infer<typeof publishedApp>> = {},
      assets: Record<string, string> = {},
      documentation?: z.input<typeof serviceDocumentation>,
      skills?: z.input<typeof appSkills>,
    ) => {
      const app = { ...snapshot(appId, code, version), ...changes };

      const response = await request("/seed", {
        app,
        source: code,
        assets,
        documentation,
        skills,
      });

      expect(response.status, await response.clone().text()).toBe(200);

      // Only the browser-facing source is reused across consecutive HTTP tests.
      if (appId === identitySourceId) await new Promise((resolve) => setTimeout(resolve, 1_000));

      return app;
    };

    const secrets = async (revision: number, value: string) => {
      const response = await request("/secrets", {
        appId: targetId,
        revision,
        values: { TOKEN: value },
      });

      expect(response.status, await response.text()).toBe(200);
    };

    beforeAll(async () => {
      directory = await mkdtemp(join(tmpdir(), "widefleet-app-services-"));
      collector.listen(0, "127.0.0.1");
      await once(collector, "listening");
      const analyticsPort = z.object({ port: z.number() }).parse(collector.address()).port;
      const identity = await runtimeIdentity("apps.example.test", [], [], "bob");
      identityIssuer =
        identity.configuration.provider.type === "oidc"
          ? identity.configuration.provider.issuer
          : "";
      // Apps sign in through Widefleet here, so their directory is its members.

      const encrypted = await encodeConfiguration(token, {
        ...identity.configuration,
        organizationSlug: "widefleet",
        directory: { source: "members" },
      });

      membersConfiguration = encrypted;
      entraConfiguration = await encodeConfiguration(token, {
        ...identity.configuration,
        provider: {
          type: "entra",
          tenantId: "00000000-0000-4000-8000-000000000001",
          authority: "https://login.example.test",
          label: "Microsoft",
        },
        directory: {
          source: "entra",
          clientId: "directory",
          clientSecret: "directory-secret",
          fields: [{ name: "personnelNumber", source: "employeeId" }],
        },
      });
      googleConfiguration = await encodeConfiguration(token, {
        ...identity.configuration,
        provider: {
          type: "google",
          issuer: "https://accounts.google.com",
          label: "Google Workspace",
        },
        emailDomains: ["example.test"],
        directory: {
          source: "google",
          clientId: "google-directory",
          clientSecret: "google-directory-secret",
          refreshToken: "admin-refresh",
          account: "admin@example.test",
          customerId: "C0123",
          fields: [{ name: "personnelNumber", source: "externalIds.organization" }],
        },
      });
      await writeFile(
        join(directory, "runtime.js"),
        await readFile(join(root, "packages/app-runtime/dist/loader.js")),
      );
      await build({
        entryPoints: [join(root, "packages/app-runtime/fixtures/mcp-oauth.ts")],
        outfile: join(directory, "mcp-fixture.js"),
        bundle: true,
        format: "esm",
        platform: "neutral",
        conditions: ["workerd"],
        mainFields: ["module", "main"],
        external: ["cloudflare:*", "node:*"],
        logLevel: "silent",
      });
      await writeFile(
        join(directory, "index.js"),
        `
import * as workers from 'cloudflare:workers';
import {mcpFixture} from './mcp-fixture.js';
import runtime, {AppService as Service, WorkloadIdentity as Identity} from './runtime.js'; export * from './runtime.js';
const originalFetch = globalThis.fetch;
// The control plane's management service, which records what the MCP server sends it. Runs can
// call it from another isolate, so the record lives in KV.
let recorded = 0;
const managementDocumentation = {format:3,entrypoints:[{name:'default',summary:'Manage this Widefleet organization',remarks:'',examples:[],http:false,methods:[{name:'apps',summary:'List the apps you can see',remarks:'',examples:[],throws:[],signatures:[{parameters:[],returns:{type:'{ id: string }[]',description:''},uses:[]}]}]}],types:[]};
const management = async (request, url) => {
  const body = request.method === 'POST' ? await request.json() : null;
  await workers.env.STATE.put('management/'+String(Date.now()).padStart(16,'0')+'-'+String(recorded++).padStart(6,'0')+'-'+crypto.randomUUID(), JSON.stringify({method:request.method,path:url.pathname,authorization:request.headers.get('authorization'),body}));
  if (url.pathname === '/api/v1/mcp') return Response.json(managementDocumentation);
  if (url.pathname === '/api/v1/mcp/apps') return Response.json([{id:'managed-app'}]);
  if (url.pathname === '/api/v1/mcp/removeApp') return Response.json(body.answers ? {accepted:true,answers:body.answers} : {resultType:'input_required',inputRequests:{confirm:{message:'Delete this app permanently?'}}});
  return Response.json({code:'FORBIDDEN',message:'Only organization owners and admins can manage members.'},{status:403});
};
// The control plane's directory, which records what the runtime sends it for apps.
const alice = {id:'person-1',name:'Alice Example',email:'alice@example.test',jobTitle:'Engineer',department:null,picture:'/oauth2/pictures/person-1',fields:{personnelNumber:'4711'}};
const purchasing = {id:'group-1',name:'Einkauf',description:null,source:'Microsoft'};
const directory = async (request, url) => {
  const body = await request.json();
  await workers.env.STATE.put('directory/'+String(Date.now()).padStart(16,'0')+'-'+crypto.randomUUID(), JSON.stringify({path:url.pathname,authorization:request.headers.get('authorization'),body}));
  if (url.pathname === '/api/v1/directory/people') return Response.json({people:[alice],cursor:'next-page'});
  if (url.pathname === '/api/v1/directory/people/lookup') return Response.json({people:[alice]});
  if (url.pathname === '/api/v1/directory/groups') return Response.json({groups:[purchasing],cursor:null});
  if (url.pathname === '/api/v1/directory/groups/lookup') return Response.json({groups:[purchasing]});
  if (url.pathname === '/api/v1/directory/groups/members') return Response.json({people:[alice],cursor:null});
  return Response.json({code:'ROUTE_NOT_FOUND',message:'Not found'},{status:404});
};
// Microsoft Entra and Graph for a connected directory, recording what the runtime asks.
const graph = async (request, url) => {
  const body = url.origin === 'https://login.example.test' ? Object.fromEntries(new URLSearchParams(await request.text())) : null;
  await workers.env.STATE.put('graph/'+String(Date.now()).padStart(16,'0')+'-'+crypto.randomUUID(), JSON.stringify({url:url.href,authorization:request.headers.get('authorization'),body}));
  if (url.origin === 'https://login.example.test') return Response.json({access_token:'graph-token',expires_in:3600});
  if (url.pathname === '/v1.0/users') return Response.json({value:[{id:'00000000-0000-4000-8000-000000000021',displayName:'Alice Example',mail:'alice@example.test',jobTitle:'Engineer',department:null,employeeId:'4711'}]});
  return Response.json({value:[{id:'00000000-0000-4000-8000-000000000011',displayName:'Einkauf',description:null}]});
};
// Google's token endpoint, Admin SDK and Cloud Identity API for a connected Workspace directory.
const google = async (request, url) => {
  const body = url.origin === 'https://oauth2.googleapis.com' ? Object.fromEntries(new URLSearchParams(await request.text())) : null;
  await workers.env.STATE.put('graph/'+String(Date.now()).padStart(16,'0')+'-'+crypto.randomUUID(), JSON.stringify({url:url.href,authorization:request.headers.get('authorization'),body}));
  if (url.origin === 'https://oauth2.googleapis.com') return Response.json({access_token:'google-token',expires_in:3600});
  if (url.pathname === '/v1/groups:lookup') return Response.json({error:{code:404}},{status:404});
  if (url.origin === 'https://admin.googleapis.com') return Response.json({users:[{id:'1001',primaryEmail:'alice@example.test',name:{fullName:'Alice Example'},organizations:[{title:'Engineer',primary:true}],externalIds:[{type:'organization',value:'4711'}]}]});
  return Response.json({groups:[{groupKey:{id:'einkauf@example.test'},displayName:'Einkauf'}]});
};
globalThis.fetch = (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.origin === 'https://platform.example.test' && url.pathname === '/healthz') return Promise.resolve(new Response(null, {status: 200}));
  if (url.origin === 'https://platform.example.test' && url.pathname.startsWith('/api/v1/mcp')) return management(request, url);
  if (url.origin === 'https://platform.example.test' && url.pathname.startsWith('/api/v1/directory/')) return directory(request, url);
  if (url.origin === 'https://login.microsoftonline.com') return Promise.resolve(Response.json({error: 'invalid_tenant'}, {status: 400}));
  if (url.origin === 'https://login.example.test' || url.origin === 'https://graph.microsoft.com') return graph(request, url);
  if (['https://oauth2.googleapis.com','https://admin.googleapis.com','https://cloudidentity.googleapis.com'].includes(url.origin)) return google(request, url);
  return originalFetch(url.origin === 'https://eu.i.posthog.com' ? new Request('http://127.0.0.1:${analyticsPort}'+url.pathname, request) : request);
};
${executionRecorder}
// A loader that has dropped the Worker of one app before each call, as the edge does when it
// evicts an idle one. Callers of that app stay loaded.
let droppedApp = null;
const dropping = (loader) => ({get:(name,code)=>loader.get(name+'/'+crypto.randomUUID(),code)});
export class AppService extends Service { constructor(ctx, env) { super(ctx, recordExecution(ctx.props.app === droppedApp ? {...env,WIDEFLEET_LOADER:dropping(env.WIDEFLEET_LOADER)} : env)); } }
export class UnconfiguredIdentity extends Identity { constructor(ctx, env) { super(ctx, {...env,WIDEFLEET_WORKLOAD_ISSUER:undefined}); } }
const refreshIndex = (ctx, hostname) => ctx.exports.RuntimeManagement({props:{}}).fetch(new Request('https://runtime.internal/.well-known/widefleet/service-index',{method:'POST',body:JSON.stringify({organizationId:'widefleet',hostname})}));
let publishDuringScan = null;
export default { async fetch(request, env, ctx) {
  const url = new URL(request.url);
  try {
    const fixture = await mcpFixture(request,env,ctx); if(fixture) return fixture;
    // Requests under /hostname/ reach the MCP server through a further hostname.
    if(url.pathname.startsWith('/hostname/')) return runtime.fetch(new Request('https://widefleet-mcp.example.org'+url.pathname.slice('/hostname'.length),request),env,ctx);
    if(url.pathname === '/mcp' || url.pathname.startsWith('/mcp/') || url.pathname.startsWith('/oauth/') || url.pathname.startsWith('/.well-known/oauth-protected-resource/mcp')) {
      const loader={get:env.WIDEFLEET_LOADER.get.bind(env.WIDEFLEET_LOADER),load(){throw new Error('MCP must not create a dynamic worker for scripts');}};
      let routes=env.AUTH_CONFIG;
      if(publishDuringScan) {
        // Publishes and refreshes a route after the search has listed the routes.
        const {hostname,route}=publishDuringScan; publishDuringScan=null;
        routes={get:env.AUTH_CONFIG.get.bind(env.AUTH_CONFIG),async list(options){const page=await env.AUTH_CONFIG.list(options);await env.AUTH_CONFIG.put('apps/'+hostname,JSON.stringify(route));const indexed=await refreshIndex(ctx,hostname);if(!indexed.ok) throw new Error('refresh '+indexed.status);return page;}};
      }
      return runtime.fetch(new Request('https://mcp.apps.example.test'+url.pathname,request),{...env,WIDEFLEET_LOADER:loader,AUTH_CONFIG:routes},ctx);
    }
    if(url.pathname === '/publish-during-next-scan') { publishDuringScan=await request.json(); return Response.json(true); }
    if(url.pathname === '/auth-configuration') { const {configuration}=await request.json(); await env.AUTH_CONFIG.put('organizations/widefleet/configuration',configuration); return Response.json(true); }
    if(url.pathname === '/graph-requests') { const listed=[]; for(const {name} of (await env.STATE.list({prefix:'graph/'})).keys) { listed.push(JSON.parse(await env.STATE.get(name))); await env.STATE.delete(name); } return Response.json(listed); }
    if(url.pathname === '/directory-requests') { const listed=[]; for(const {name} of (await env.STATE.list({prefix:'directory/'})).keys) { listed.push(JSON.parse(await env.STATE.get(name))); await env.STATE.delete(name); } return Response.json(listed); }
    if(url.pathname === '/management-requests') { const listed=[]; for(const {name} of (await env.STATE.list({prefix:'management/'})).keys) { listed.push(JSON.parse(await env.STATE.get(name))); await env.STATE.delete(name); } return Response.json(listed); }
    if(url.pathname === '/drop-workers') { droppedApp=(await request.json()).app; return Response.json(true); }
    if(url.pathname === '/drop-index') { await env.WIDEFLEET_PACKAGES.delete('service-index/widefleet.json'); return Response.json(true); }
    if(url.pathname === '/expire-index') { const object=await env.WIDEFLEET_PACKAGES.get('service-index/widefleet.json'); await env.WIDEFLEET_PACKAGES.put('service-index/widefleet.json',JSON.stringify({...await object.json(),builtAt:1})); return Response.json(true); }
    if(url.pathname === '/index') { const object=await env.WIDEFLEET_PACKAGES.get('service-index/widefleet.json'); return Response.json(object ? await object.json() : null); }
    if(url.pathname === '/foreign-routes') {
      const {count}=await request.json();
      for(let index=0;index<count;index++) await env.AUTH_CONFIG.put('apps/0-foreign-'+String(index).padStart(4,'0')+'.apps.example.test',JSON.stringify({organizationId:'other',appId:crypto.randomUUID(),access:{revision:1,groups:[]}}));
      return Response.json(true);
    }
    if(url.pathname === '/workload-proof' || url.pathname === '/unconfigured-identity') {
      const {identity}=await request.json();
      const binding=url.pathname === '/workload-proof' ? ctx.exports.WorkloadIdentity : ctx.exports.UnconfiguredIdentity;
      return Response.json(await binding({props:identity}).getToken('data-api'));
    }
    if(url.pathname.startsWith('/workload/')) return runtime.fetch(new Request((url.searchParams.get('origin') ?? 'https://auth.apps.example.test')+url.pathname),env,ctx);
    if(url.pathname === '/executions') return Response.json(executions);
    if(url.pathname === '/seed') {
      const {app,source,assets,documentation,skills} = await request.json();
      await env.WIDEFLEET_PACKAGES.put('apps/'+app.appId+'/modules/'+app.modules[0].sha256,source);
      for(const [path,content] of Object.entries(assets)) await env.WIDEFLEET_PACKAGES.put('apps/'+app.appId+'/assets/'+app.manifest[path].hash,content);
      if(documentation) await env.WIDEFLEET_PACKAGES.put('apps/'+app.appId+'/service-documentation/'+app.id+'.json',JSON.stringify(documentation));
      if(skills) await env.WIDEFLEET_PACKAGES.put('apps/'+app.appId+'/skills/'+app.id+'.json',JSON.stringify(skills));
      await env.WIDEFLEET_PACKAGES.put('hosts/'+app.hostname+'.json',JSON.stringify(app));
      await env.AUTH_CONFIG.put('organizations/widefleet/configuration',${JSON.stringify(encrypted)});
      await env.AUTH_CONFIG.put('apps/'+app.hostname, JSON.stringify({organizationId:'widefleet',appId:app.appId,access:{revision:1,groups:[]}}));
      const indexed=await refreshIndex(ctx,app.hostname);
      if(!indexed.ok) return new Response(indexed.status+' '+await indexed.text(),{status:500});
      return Response.json(true);
    }
    if(url.pathname === '/unpublish') {
      const {hostname,refresh}=await request.json();
      await env.AUTH_CONFIG.delete('apps/'+hostname);
      if(refresh) await refreshIndex(ctx,hostname);
      return Response.json(true);
    }
    if(url.pathname === '/availability') { const {availability}=await request.json(); await env.AUTH_CONFIG.put('organizations/widefleet/http-availability',availability==='unavailable' ? 'invalid' : JSON.stringify({blocked:availability==='blocked'})); return Response.json(true); }
    if(url.pathname === '/secrets') return ctx.exports.RuntimeManagement({props:{}}).fetch(new Request('https://runtime.internal/.well-known/widefleet/app-secrets',request));
    if(url.pathname === '/secret-changes') return ctx.exports.RuntimeManagement({props:{}}).fetch(new Request('https://runtime.internal/.well-known/widefleet/app-secret-changes',request));
    if(url.pathname === '/runtime-status') return ctx.exports.RuntimeManagement({props:{}}).fetch(new Request('https://runtime.internal/.well-known/widefleet/runtime'));
    if(url.pathname.startsWith('/mcp-connections')) return ctx.exports.RuntimeManagement({props:{}}).fetch(new Request('https://runtime.internal/.well-known/widefleet/auth/mcp/connections'+url.pathname.slice('/mcp-connections'.length),request));
    if(url.pathname === '/rekey') return ctx.exports.RuntimeManagement({props:{}}).fetch(new Request('https://runtime.internal/.well-known/widefleet/rekey',request));
    if(url.pathname === '/put-stored') { const {key,value}=await request.json(); await env.WIDEFLEET_PACKAGES.put(key,value); return Response.json(true); }
    if(url.pathname === '/ready') return ctx.exports.RuntimeManagement({props:{}}).fetch(new Request('https://${identitySourceId}.apps.example.test/.well-known/widefleet/ready'));
    if(url.pathname === '/signal') { const input=await request.json(); await env.STATE.put(input.key,'yes'); return Response.json(true); }
    if(url.pathname === '/started') return Response.json(await env.STATE.get('started'));
    if(url.pathname === '/kv') return Response.json(await env.STATE.get(url.searchParams.get('key')));
    if(url.pathname === '/stored-keys') {const result=[];for(const object of (await env.WIDEFLEET_PACKAGES.list({prefix:'app-keys/'})).objects) result.push({key:object.key,value:await (await env.WIDEFLEET_PACKAGES.get(object.key)).json()}); return Response.json(result);}
    if(url.pathname === '/stored') {const result=[];for(const object of (await env.WIDEFLEET_PACKAGES.list({prefix:'app-secrets/'})).objects) result.push(await (await env.WIDEFLEET_PACKAGES.get(object.key)).text()); return Response.json(result);}
    // A browser's request to any address, with the cookies it holds.
    if(url.pathname === '/browser') return runtime.fetch(new Request(url.searchParams.get('url'),{headers:request.headers}),env,ctx);
    if(url.pathname === '/web') {const headers=new Headers({cookie:${JSON.stringify(identity.cookie)}}); return runtime.fetch(new Request('https://${targetId}.apps.example.test/',{headers}),env,ctx);}
    if(url.pathname.startsWith('/identity/')) {
      const headers=new Headers(request.headers);
      headers.set('cookie',url.searchParams.get('user')==='bob' ? ${JSON.stringify(identity.otherCookie)} : ${JSON.stringify(identity.cookie)});
      headers.set('x-auth-request-user','forged');
      const forwarded=new URL('https://'+(url.searchParams.get('host') ?? '${identitySourceId}.apps.example.test')+'/'+url.pathname.slice('/identity/'.length));
      for(const [name,value] of url.searchParams) if(name!=='user'&&name!=='host'&&name!=='origin') forwarded.searchParams.append(name,value);
      // A browser's WebSocket handshake names the page's origin.
      if(request.headers.get('upgrade')) headers.set('origin',url.searchParams.get('origin') ?? forwarded.origin);
      return await runtime.fetch(new Request(forwarded,{headers,method:request.method}),env,ctx);
    }
    if(url.pathname==='/anonymous') return Response.json(await ctx.exports.AppService({props:{sourceAppId:'${identitySourceId}',sourceOrigin:'https://${identitySourceId}.apps.example.test',organizationId:'widefleet',app:'${relayId}',hostname:'${relayId}.apps.example.test',entrypoint:'Relay'}}).invoke('who',[]));
    const service=ctx.exports.AppService({props:{organizationId:'widefleet',app:${JSON.stringify(sourceId)},hostname:'${sourceId}.apps.example.test',entrypoint:'default'}});
    if(url.pathname === '/fetch') return await service.fetch(new Request('https://service.invalid/'));
    return Response.json(await service.invoke(url.pathname.slice(1),[]));
  } catch (cause) { return new Response(String(cause), {status:409}); }
}};`,
      );

      const vars = {
        WIDEFLEET_EXECUTION_LIMITS: JSON.stringify(executionProfiles),
        WIDEFLEET_HTTP_AVAILABILITY: "kv",
        WIDEFLEET_CONTROL_TOKEN: token,
        WIDEFLEET_SECRETS_KEYS: keySet(activeKey, earlierKey),
        WIDEFLEET_WORKLOAD_ISSUER: "https://auth.apps.example.test/workload",
        WIDEFLEET_MCP_ORIGIN: "https://mcp.apps.example.test",
        WIDEFLEET_MCP_HOSTNAMES: JSON.stringify({ "widefleet-mcp.example.org": "widefleet" }),
        POSTHOG_PROJECT_TOKEN: "phc_synthetic_fixture",
        POSTHOG_SCOPE: "fixture",
      };

      if (backend === "cloudflare") {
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
            name: "app-service-test",
            main: "bundle.js",
            no_bundle: true,
            compatibility_date: "2026-10-01",
            compatibility_flags: ["nodejs_compat"],
            vars,
            worker_loaders: [{ binding: "WIDEFLEET_LOADER" }],
            r2_buckets: [{ binding: "WIDEFLEET_PACKAGES", bucket_name: "packages" }],
            kv_namespaces: [
              { binding: "AUTH_CONFIG", id: "auth" },
              { binding: "STATE", id: "state" },
            ],
            durable_objects: {
              bindings: [
                { name: "WIDEFLEET_APP_QUESTIONS", class_name: "AppQuestions" },
                { name: "WIDEFLEET_MCP_RUNNERS", class_name: "McpRunner" },
                { name: "WIDEFLEET_MCP_QUESTIONS", class_name: "McpQuestions" },
                { name: "WIDEFLEET_BROWSER_LOGINS", class_name: "BrowserLogins" },
              ],
            },
            migrations: [
              {
                tag: "v1",
                new_sqlite_classes: ["AppQuestions", "McpRunner", "McpQuestions", "BrowserLogins"],
              },
            ],
          }),
        );

        const { createTestHarness } = await import("wrangler");
        harness = createTestHarness({
          workers: [{ configPath: join(directory, "wrangler.json") }],
        });
        origin = String((await harness.listen()).url).replace(/\/$/, "");
      } else {
        await prepareRuntime(directory, vars);
        native = await startWorkerd(directory, "runtime.capnp");
        origin = native.origin;
      }

      await secrets(1, "synthetic-one");
      await publish(targetId, target("v1"));
      await publish(sourceId, source);
    }, 30000);
    afterAll(async () => {
      await harness?.close();
      collector.close();

      await native?.stop();

      if (directory) await rm(directory, { recursive: true, force: true });
    });

    it("renders the shared Svelte sign-in with bundled styles and images without a control plane", async () => {
      const response = await request("/mcp-sign-in");
      expect(response.status, await response.clone().text()).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(response.headers.get("set-cookie")).toContain("__Host-");
      const html = await response.text();
      expect(html).toContain("Connect to Widefleet");
      expect(html).toContain("Local test client");
      expect(html).toContain('action="/oauth/continue"');
      expect(html).toContain('name="handle"');
      expect(html).toContain("data:image/svg+xml");
      expect(html).toContain("prefers-color-scheme:dark");
      expect(html).not.toContain("<script");
      expect(html).not.toContain('src="/');
      expect(html).not.toContain('<link rel="stylesheet"');
    });

    it.each([
      ["Continue with email", "https://platform.example.test", "guest@unknown.example.test"],
      ["Continue with Widefleet", "https://platform.example.test", ""],
      ["Cancel", "https://client.example.test", ""],
    ])(
      "submits %s in the browser and follows its OAuth redirect",
      async (button, destination, email) => {
        const browser = await chromium.launch();
        const destinationReferrers: (string | undefined)[] = [];

        const destinationServer = createHttpServer((request, response) => {
          destinationReferrers.push(request.headers.referer);
          response.setHeader("content-type", "text/html");
          response.end("OAuth destination reached");
        });

        destinationServer.listen(0, "127.0.0.1");
        await once(destinationServer, "listening");
        const { port } = z.object({ port: z.number() }).parse(destinationServer.address());
        const callback = `http://127.0.0.1:${port}/callback`;

        try {
          const page = await browser.newPage();
          page.setDefaultTimeout(5000);
          const submittedOrigins: (string | undefined)[] = [];
          const redirects: string[] = [];

          await page.route("https://mcp.apps.example.test/**", async (route) => {
            const submitted = route.request();
            const path = new URL(submitted.url()).pathname;

            if (submitted.method() === "POST") submittedOrigins.push(submitted.headers()["origin"]);

            const response =
              path === "/authorize"
                ? await request("/mcp-sign-in")
                : await (harness ? harness.fetch : fetch)(`${origin}${path}`, {
                    method: submitted.method(),
                    headers: submitted.headers(),
                    body: submitted.postData(),
                    redirect: "manual",
                  });

            const headers = new Headers(Object.fromEntries(response.headers));
            const location = headers.get("location");

            if (location) {
              redirects.push(new URL(location).origin);
              // Keep redirects real browser navigations, but never contact an external provider.
              headers.set("location", callback);
            }

            await route.fulfill({
              status: response.status,
              headers: Object.fromEntries(headers),
              body: await response.text(),
            });
          });
          await page.goto("https://mcp.apps.example.test/authorize");

          // A domain without an organization falls back to Widefleet sign-in.
          if (email) await page.getByLabel("Work email").fill(email);

          await page.getByRole("button", { name: button, exact: true }).click();
          await page.waitForURL(callback);
          expect(await page.locator("body").innerText()).toBe("OAuth destination reached");
          expect(submittedOrigins).toEqual(["https://mcp.apps.example.test"]);
          expect(redirects).toEqual([destination]);
          expect(destinationReferrers).toEqual([undefined]);
        } finally {
          await browser.close();
          await new Promise<void>((resolve, reject) =>
            destinationServer.close((error) => (error ? reject(error) : resolve())),
          );
        }
      },
      20000,
    );

    it("serves MCP and interpreted code without a control plane, using app groups and revocation", async () => {
      const access = appAccessSnapshot.parse({ revision: 1, groups: ["readers"] });

      const setup = () =>
        request("/mcp-setup", {
          hostname: `${targetId}.apps.example.test`,
          appId: targetId,
          access,
        });

      const issue = async (
        subject = "alice",
        groups: string[] = subject === "alice" ? ["readers"] : [],
      ) => {
        const response = await request("/mcp-issue", { subject, groups });
        expect(response.status, await response.clone().text()).toBe(200);

        return z.object({ access_token: z.string() }).parse(await response.json()).access_token;
      };

      await setup();
      const accessToken = await issue();

      const send = async (
        method: string,
        params: z.infer<ReturnType<typeof z.json>>,
        bearer = accessToken,
      ) => {
        const response = await (harness ? harness.fetch : fetch)(`${origin}/mcp`, {
          method: "POST",
          headers: {
            authorization: `bEaReR ${bearer}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-11-25",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });

        expect(response.status, await response.clone().text()).toBe(200);
        const body = await response.text();

        const payload = response.headers.get("content-type")?.includes("text/event-stream")
          ? body
              .split("\n")
              .find((line) => line.startsWith("data: "))
              ?.slice(6)
          : body;

        return z.json().parse(JSON.parse(payload ?? "null"));
      };

      const rpc = async (
        name: string,
        args: z.infer<ReturnType<typeof z.json>>,
        bearer = accessToken,
      ) =>
        z
          .object({
            result: z.object({
              isError: z.boolean().optional(),
              content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })),
            }),
          })
          .parse(await send("tools/call", { name, arguments: args }, bearer)).result;

      expect((await request("/mcp")).status).toBe(401);
      expect(
        await (await request("/.well-known/oauth-protected-resource/mcp")).json(),
      ).toMatchObject({
        resource: "https://mcp.apps.example.test/mcp",
        authorization_servers: ["https://mcp.apps.example.test"],
      });

      // The MCP server serves the skills about app code; the CLI workflow comes with the plugin.
      const skill = await readFile(join(root, "skills/apps/SKILL.md"), "utf8");

      const skillUri = "skill://apps/SKILL.md";

      const initialized = z
        .object({
          result: z.object({
            instructions: z.string(),
            capabilities: z.object({ extensions: z.record(z.string(), z.json()) }),
          }),
        })
        .parse(
          await send("initialize", {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          }),
        ).result;

      expect(initialized.instructions).toContain(skillUri);
      expect(initialized.instructions).toContain("skill://connections/SKILL.md");
      expect(initialized.instructions).toContain("https://widefleet.com/SKILL.md");
      expect(initialized.capabilities.extensions).toHaveProperty("io.modelcontextprotocol/skills");

      const listedSkills = z
        .object({ result: z.object({ skills: z.array(z.object({ uri: z.string() })) }) })
        .parse(await send("skills/list", {}))
        .result.skills.map(({ uri }) => uri);

      // Every skill in the repository's skills directory, and nothing else.
      const skillNames = (await readdir(join(root, "skills"), { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map(({ name }) => name)
        .toSorted();

      expect(skillNames).toContain("apps");
      expect(listedSkills.toSorted()).toEqual(skillNames.map((name) => `skill://${name}/SKILL.md`));

      expect(await send("resources/read", { uri: skillUri })).toMatchObject({
        result: { contents: [{ uri: skillUri, text: skill }] },
      });

      expect(
        z
          .object({ skills: z.array(z.object({ name: z.string() })) })
          .parse(JSON.parse((await rpc("skills", {})).content[0]?.text ?? "null"))
          .skills.map(({ name }) => name)
          .toSorted(),
      ).toEqual(skillNames);

      expect(
        JSON.parse((await rpc("skills", { name: "apps" })).content[0]?.text ?? "null"),
      ).toMatchObject({ name: "apps", uri: skillUri, content: skill });

      // The CLI workflow is not served here.
      expect((await rpc("skills", { name: "widefleet" })).isError).toBe(true);
      expect((await rpc("skills", { name: "missing" })).isError).toBe(true);

      const cliLogin = await rpc("cli_login", {});
      expect(cliLogin.isError, cliLogin.content[0]?.text).not.toBe(true);

      const { command } = z
        .object({ command: z.string() })
        .parse(JSON.parse(cliLogin.content[0]?.text ?? "null"));

      const [, loginCode] =
        /^widefleet login --url https:\/\/platform\.example\.test --code (\S+)$/.exec(command) ??
        [];

      expect(await verifyMcpCliLogin(token, z.string().parse(loginCode))).toMatchObject({
        organizationId: "widefleet",
        issuer: identityIssuer,
        subject: "alice",
      });

      // A browser the agent controls signs in to one app as the person, once per link.
      const browser = (url: string, cookie = "") => {
        const headers = cookie ? { accept: "text/html", cookie } : { accept: "text/html" };

        return (harness ? harness.fetch : fetch)(
          `${origin}/browser?url=${encodeURIComponent(url)}`,
          { headers, redirect: "manual" },
        );
      };

      const browserApp =
        "export default {fetch(request){return Response.json({user:request.headers.get('x-auth-request-user'),cookie:request.headers.get('cookie')});}};";

      await publish(browserAppId, browserApp, "v1", {
        metadata: {
          ...snapshot(browserAppId, browserApp).metadata,
          web: true,
          entrypoints: ["default"],
        },
      });
      const browserPage = `https://${browserAppId}.apps.example.test/orders?status=open`;
      const browserLogin = await rpc("browser_login", { url: browserPage });
      expect(browserLogin.isError, browserLogin.content[0]?.text).not.toBe(true);

      const { url: link } = z
        .object({ url: z.url(), expiresInSeconds: z.literal(120) })
        .parse(JSON.parse(browserLogin.content[0]?.text ?? "null"));

      expect(
        link.startsWith(`https://${browserAppId}.apps.example.test/oauth2/browser-login?code=`),
      ).toBe(true);
      expect((await browser(browserPage)).status).toBe(302);

      const signedIn = await browser(link);
      expect(signedIn.status, await signedIn.clone().text()).toBe(302);
      expect(signedIn.headers.get("location")).toBe(browserPage);

      const browserCookie = signedIn.headers
        .getSetCookie()
        .map((cookie) => cookie.split(";")[0] ?? "")
        .join("; ");

      const page = await browser(browserPage, browserCookie);
      expect(page.status, await page.clone().text()).toBe(200);
      // The app sees the person, never the session cookie.
      expect(await page.json()).toEqual({ user: "alice", cookie: null });
      expect((await browser(link)).status).toBe(400);

      // Only a code the MCP server signed reaches the login, and a link works once even when
      // two requests redeem it at the same time.
      const forgedLink = new URL(link);
      forgedLink.searchParams.set("code", `${forgedLink.searchParams.get("code") ?? ""}A`);
      expect((await browser(forgedLink.href)).status).toBe(400);

      const raced = await rpc("browser_login", { url: browserPage });

      const { url: racedLink } = z
        .object({ url: z.url() })
        .parse(JSON.parse(raced.content[0]?.text ?? "null"));

      const redeemed = await Promise.all([browser(racedLink), browser(racedLink)]);
      expect(redeemed.map(({ status }) => status).toSorted((a, b) => a - b)).toEqual([302, 400]);

      // The link names the port apps answer on; another port would reach another service.
      const otherPort = await rpc("browser_login", {
        url: `https://${browserAppId}.apps.example.test:8443/`,
      });

      expect(otherPort.isError).toBe(true);

      // Only people the app's access rules admit get a link.
      const browserRefused = await rpc(
        "browser_login",
        { url: `https://${targetId}.apps.example.test/` },
        await issue("bob"),
      );

      expect(browserRefused.isError).toBe(true);
      expect(browserRefused.content[0]?.text).toContain("You do not have access to this app.");

      // A person the rule names may use the app without membership in its groups.
      await request("/mcp-setup", {
        hostname: `${targetId}.apps.example.test`,
        appId: targetId,
        access: { ...access, people: [{ issuer: identityIssuer, subject: "bob" }] },
      });

      const admitted = await rpc(
        "browser_login",
        { url: `https://${targetId}.apps.example.test/` },
        await issue("bob"),
      );

      expect(admitted.isError, admitted.content[0]?.text).toBeFalsy();
      await setup();

      const foreign = await rpc("browser_login", { url: "https://unknown.apps.example.test/" });
      expect(foreign.isError).toBe(true);

      // An organization's own address names it. Its tokens serve there, including the CLI
      // sign-in, and nowhere else; the shared address's tokens do not serve there.
      const organizationResource = "https://mcp.apps.example.test/mcp/widefleet";

      expect(
        await (await request("/.well-known/oauth-protected-resource/mcp/widefleet")).json(),
      ).toMatchObject({
        resource: organizationResource,
        authorization_servers: ["https://mcp.apps.example.test"],
      });

      const issued = await request("/mcp-issue", {
        subject: "alice",
        groups: ["readers"],
        resource: organizationResource,
      });

      expect(issued.status, await issued.clone().text()).toBe(200);

      const organizationToken = z
        .object({ access_token: z.string() })
        .parse(await issued.json()).access_token;

      const post = (
        path: string,
        bearer: string,
        method: string,
        params: z.infer<ReturnType<typeof z.json>>,
      ) =>
        (harness ? harness.fetch : fetch)(`${origin}${path}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${bearer}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-11-25",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });

      const organizationLogin = await post("/mcp/widefleet", organizationToken, "tools/call", {
        name: "cli_login",
        arguments: {},
      });

      const loginBody = await organizationLogin.text();
      expect(organizationLogin.status, loginBody).toBe(200);
      expect(loginBody).toContain("widefleet login --url https://platform.example.test --code ");
      expect((await post("/mcp", organizationToken, "tools/list", {})).status).toBe(401);
      expect((await post("/mcp/widefleet", accessToken, "tools/list", {})).status).toBe(401);
      expect((await post("/mcp/elsewhere", organizationToken, "tools/list", {})).status).toBe(404);

      // A further hostname serves the same organization's address as its own resource.
      const hostnameResource = "https://widefleet-mcp.example.org/mcp";

      expect(
        await (await request("/hostname/.well-known/oauth-protected-resource/mcp")).json(),
      ).toMatchObject({
        resource: hostnameResource,
        authorization_servers: ["https://mcp.apps.example.test"],
      });

      const challenged = await post("/hostname/mcp", accessToken, "tools/list", {});
      expect(challenged.status).toBe(401);
      expect(challenged.headers.get("www-authenticate")).toContain(
        "https://widefleet-mcp.example.org/.well-known/oauth-protected-resource/mcp",
      );

      const hostnameIssued = await request("/mcp-issue", {
        subject: "alice",
        groups: ["readers"],
        resource: hostnameResource,
      });

      expect(hostnameIssued.status, await hostnameIssued.clone().text()).toBe(200);

      const hostnameToken = z
        .object({ access_token: z.string() })
        .parse(await hostnameIssued.json()).access_token;

      expect((await post("/hostname/mcp", hostnameToken, "tools/list", {})).status).toBe(200);
      expect((await post("/mcp/widefleet", hostnameToken, "tools/list", {})).status).toBe(401);

      // Management is one more service, at the control plane's hostname, called as the person.
      const managementService = { hostname: "platform.example.test", entrypoint: "default" };
      const managementSearch = await rpc("search", { query: "apps you can see" });

      expect(
        z
          .object({ methods: z.array(z.json()) })
          .parse(JSON.parse(managementSearch.content[0]?.text ?? "null")).methods,
      ).toContainEqual({
        ...managementService,
        method: "apps",
        summary: "List the apps you can see",
      });

      const managementDescription = await rpc("describe", {
        ...managementService,
        methods: ["apps"],
      });

      expect(JSON.parse(managementDescription.content[0]?.text ?? "null")).toMatchObject({
        ...managementService,
        documentation: { name: "default", methods: [{ name: "apps" }] },
      });

      const managedApps = await rpc("call", {
        ...managementService,
        method: "apps",
        arguments: [{ limit: 1 }],
      });

      expect(JSON.parse(managedApps.content[0]?.text ?? "null")).toEqual([{ id: "managed-app" }]);

      const refused = await rpc("call", { ...managementService, method: "setRole", arguments: [] });
      expect(refused.isError).toBe(true);
      expect(refused.content[0]?.text).toContain("Only organization owners and admins");

      const elsewhere = await rpc("call", {
        ...managementService,
        entrypoint: "Admin",
        method: "apps",
        arguments: [],
      });

      expect(elsewhere.isError).toBe(true);
      expect(elsewhere.content[0]?.text).toContain("not a documented entrypoint");

      const managedCode = await rpc("execute", {
        code: "return await tools.call({hostname:'platform.example.test',entrypoint:'default',method:'apps',arguments:[]})",
      });

      expect(JSON.parse(managedCode.content[0]?.text ?? "null")).toEqual([{ id: "managed-app" }]);

      const managementRequests = z
        .array(
          z.object({
            method: z.string(),
            path: z.string(),
            authorization: z.string(),
            body: z.json(),
          }),
        )
        .parse(await (await request("/management-requests")).json());

      expect(managementRequests).toContainEqual(
        expect.objectContaining({
          method: "POST",
          path: "/api/v1/mcp/apps",
          body: { input: { limit: 1 } },
        }),
      );

      for (const { authorization } of managementRequests)
        expect(
          await verifyMcpManagement(token, authorization.replace(/^Bearer /u, "")),
        ).toMatchObject({ organizationId: "widefleet", issuer: identityIssuer, subject: "alice" });

      const service = {
        hostname: `${targetId}.apps.example.test`,
        entrypoint: "Reader",
        method: "read",
        arguments: [],
      };

      const docs = serviceDocumentation.parse({
        format: 3,
        entrypoints: [
          {
            name: "Reader",
            summary: "Read inventory records",
            remarks: "",
            examples: [],
            http: true,
            methods: [
              {
                name: "read",
                summary: "Read one record",
                remarks: "",
                examples: [],
                throws: [],
                signatures: [
                  {
                    parameters: [
                      {
                        name: "limit",
                        type: "number",
                        description: "Result limit",
                        optional: true,
                        rest: false,
                      },
                    ],
                    returns: { type: "InventoryRecord", description: "The record" },
                    uses: ["InventoryRecord"],
                  },
                ],
              },
            ],
          },
        ],
        types: [
          {
            name: "InventoryRecord",
            kind: "type",
            definition: "{ version: string; secret: string }",
            summary: "A record",
            remarks: "",
            examples: [],
          },
        ],
      });

      const selection = {
        hostname: service.hostname,
        entrypoint: service.entrypoint,
        methods: [service.method],
      };

      const described = async () => {
        const response = await rpc("describe", selection);

        expect(response.isError, response.content[0]?.text).not.toBe(true);

        return z.json().parse(JSON.parse(response.content[0]?.text ?? "null"));
      };

      const undocumented = await rpc("describe", selection);
      expect(undocumented.isError).toBe(true);
      expect(undocumented.content[0]?.text).toContain("no API documentation");

      const documented = await publish(targetId, target("v1"), "v1", {}, {}, docs);

      await setup();
      expect(await described()).toMatchObject({
        documentation: docs.entrypoints[0],
        types: docs.types,
        omittedTypes: [],
      });

      const named = await rpc("describe", {
        hostname: service.hostname,
        entrypoint: service.entrypoint,
        types: ["InventoryRecord"],
      });

      expect(JSON.parse(named.content[0]?.text ?? "null")).toMatchObject({
        documentation: { name: "Reader", methods: [] },
        types: docs.types,
      });
      const missing = await rpc("describe", { ...selection, types: ["Missing"] });
      expect(missing.isError).toBe(true);
      expect(missing.content[0]?.text).toContain("no documented type Missing");
      const empty = await rpc("describe", { ...selection, methods: [] });
      expect(empty.isError).toBe(true);
      expect(empty.content[0]?.text).toContain("Name at least one method or type");
      const search = await rpc("search", { query: "inventory records" });
      expect(JSON.parse(search.content[0]?.text ?? "null")).toMatchObject({
        methods: [
          {
            hostname: service.hostname,
            entrypoint: "Reader",
            method: "read",
            summary: "Read one record",
          },
        ],
      });
      const unknown = await rpc("describe", { ...selection, methods: ["write"] });
      expect(unknown.isError).toBe(true);
      expect(unknown.content[0]?.text).toContain("Search with this hostname and entrypoint");

      const denied = await rpc("describe", selection, await issue("bob"));

      expect(denied.isError).toBe(true);
      const hidden = await rpc("search", { limit: 50 }, await issue("bob"));
      expect(
        z
          .object({ methods: z.array(z.object({ hostname: z.string() })) })
          .parse(JSON.parse(hidden.content[0]?.text ?? "null"))
          .methods.map((entry) => entry.hostname),
      ).not.toContain(service.hostname);
      expect(
        (
          await rpc(
            "execute",
            {
              code: `return await tools.call(${JSON.stringify(service)});`,
            },
            await issue("bob"),
          )
        ).isError,
      ).toBe(true);

      const nextDocs = {
        ...docs,
        entrypoints: docs.entrypoints.map((entry) => ({ ...entry, summary: "New inventory API" })),
      };

      await publish(targetId, target("v1"), "v1", {}, {}, nextDocs);
      await setup();
      expect(await described()).toMatchObject({ documentation: { summary: "New inventory API" } });
      await request("/seed", {
        app: documented,
        source: target("v1"),
        assets: {},
        documentation: docs,
      });
      await setup();
      expect(await described()).toMatchObject({
        documentation: docs.entrypoints[0],
        types: docs.types,
        omittedTypes: [],
      });

      // An app's skills reach the agents of people who may use the app, from its serving artifact.
      const appSkillUri = `skill://${service.hostname}/count-stock/SKILL.md`;

      const referenceUri = `skill://${service.hostname}/count-stock/references/fields.md`;

      const codesUri = `skill://${service.hostname}/count-stock/references/codes.json`;

      const appSkillText =
        "---\nname: count-stock\ndescription: Counts warehouse stock from inventory records.\n---\nRead each record with Reader.read.\n";

      const skillMatches = z.looseObject({ skills: z.array(z.json()) });

      const skillList = z.looseObject({ appSkills: z.array(z.json()) });

      const parsed = async <T extends z.ZodType>(schema: T, response: ReturnType<typeof rpc>) =>
        schema.parse(JSON.parse((await response).content[0]?.text ?? "null"));

      await publish(targetId, target("v1"), "v1", {}, {}, docs, {
        format: 1,
        skills: [
          { name: "count-stock", description: "Counts warehouse stock from inventory records." },
        ],
        files: {
          "count-stock/SKILL.md": appSkillText,
          "count-stock/references/fields.md": "Each record has a version.",
          "count-stock/references/codes.json": '{"HAM":"Hamburg"}',
        },
      });
      await setup();

      const skillSearch = await parsed(
        skillMatches,
        rpc("search", { query: "count warehouse stock" }),
      );

      expect(skillSearch.skills).toEqual([
        {
          hostname: service.hostname,
          name: "count-stock",
          description: "Counts warehouse stock from inventory records.",
          uri: appSkillUri,
        },
      ]);
      expect(
        (await parsed(skillMatches, rpc("search", { hostname: service.hostname }))).skills,
      ).toEqual(skillSearch.skills);

      const readSkill = await parsed(
        z.strictObject({
          hostname: z.string(),
          uri: z.string(),
          files: z.array(z.string()),
          content: z.string(),
        }),
        rpc("skills", { uri: appSkillUri }),
      );

      expect({ ...readSkill, files: readSkill.files.toSorted() }).toEqual({
        hostname: service.hostname,
        uri: appSkillUri,
        files: [appSkillUri, referenceUri, codesUri].toSorted(),
        content: appSkillText,
      });
      expect(await parsed(z.json(), rpc("skills", { uri: referenceUri }))).toMatchObject({
        content: "Each record has a version.",
      });
      expect((await parsed(skillList, rpc("skills", {}))).appSkills).toMatchObject([
        { hostname: service.hostname, name: "count-stock", uri: appSkillUri },
      ]);
      expect(await parsed(z.json(), rpc("describe", selection))).toMatchObject({
        skills: [{ name: "count-stock", uri: appSkillUri }],
      });
      expect(
        z
          .object({ result: z.object({ skills: z.array(z.object({ uri: z.string() })) }) })
          .parse(await send("skills/list", {}))
          .result.skills.map(({ uri }) => uri),
      ).toContain(appSkillUri);
      expect(await send("resources/read", { uri: referenceUri })).toMatchObject({
        result: {
          contents: [
            { uri: referenceUri, text: "Each record has a version.", mimeType: "text/markdown" },
          ],
        },
      });

      expect(await send("resources/read", { uri: codesUri })).toMatchObject({
        result: { contents: [{ uri: codesUri, mimeType: "application/json" }] },
      });

      // Directory reads list the files of Widefleet's own skills, as before.
      const folder = (uri: string) =>
        send("resources/directory/read", { uri }).then(
          (response) =>
            z
              .object({
                result: z.object({
                  resources: z.array(
                    z.object({ uri: z.string(), name: z.string(), mimeType: z.string() }),
                  ),
                }),
              })
              .parse(response).result.resources,
        );

      expect((await folder("skill://apps")).map(({ uri }) => uri)).toEqual([skillUri]);

      // resources/list keeps naming Widefleet's own skills.
      expect(
        z
          .object({ result: z.object({ resources: z.array(z.object({ uri: z.string() })) }) })
          .parse(await send("resources/list", {}))
          .result.resources.map(({ uri }) => uri),
      ).toContain(skillUri);

      // Someone without access to the app neither finds nor reads its skills.
      const outsider = await issue("bob");

      expect(
        (await parsed(skillMatches, rpc("search", { query: "count warehouse stock" }, outsider)))
          .skills,
      ).toEqual([]);
      expect((await rpc("skills", { uri: appSkillUri }, outsider)).isError).toBe(true);
      expect((await parsed(skillList, rpc("skills", {}, outsider))).appSkills).toEqual([]);
      expect(await send("resources/read", { uri: appSkillUri }, outsider)).toHaveProperty("error");

      // An app without entrypoints, which only holds skills, serves them as well.
      await publish(
        targetId,
        target("v1"),
        "v1",
        { metadata: { ...snapshot(targetId, target("v1")).metadata, entrypoints: [] } },
        {},
        undefined,
        {
          format: 1,
          skills: [
            { name: "count-stock", description: "Counts warehouse stock from inventory records." },
          ],
          files: { "count-stock/SKILL.md": appSkillText },
        },
      );
      await setup();
      expect(
        (await parsed(skillMatches, rpc("search", { query: "count warehouse stock" }))).skills,
      ).toMatchObject([{ uri: appSkillUri }]);
      expect(await parsed(z.json(), rpc("skills", { uri: appSkillUri }))).toMatchObject({
        content: appSkillText,
      });

      // A version without skills takes them away.
      await publish(targetId, target("v1"), "v1", {}, {}, docs);
      await setup();
      expect((await rpc("skills", { uri: appSkillUri })).isError).toBe(true);
      expect(
        (await parsed(skillMatches, rpc("search", { query: "count warehouse stock" }))).skills,
      ).toEqual([]);

      const called = await rpc("call", service);
      expect(called.isError).not.toBe(true);
      expect(JSON.parse(called.content[0]?.text ?? "null")).toMatchObject({ version: "v1" });

      // Protocol revision 2026-07-28 asks through input_required and a retry of the same call.
      const ask = { ...service, method: "ask", arguments: ["offer-42"] };

      const modern = async (
        name: "call" | "execute",
        args: z.infer<ReturnType<typeof z.json>>,
        retry: { requestState?: string; inputResponses?: z.infer<ReturnType<typeof z.json>> },
        bearer = accessToken,
        capabilities: z.infer<ReturnType<typeof z.json>> = { elicitation: { form: {} } },
      ) => {
        const response = await (harness ? harness.fetch : fetch)(`${origin}/mcp`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${bearer}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "tools/call",
            "mcp-name": name,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name,
              arguments: args,
              ...retry,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": capabilities,
                "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
              },
            },
          }),
        });

        const body = await response.text();
        const line = body.split("\n").find((entry) => entry.startsWith("data: "));

        return z.json().parse(JSON.parse(line ? line.slice(6) : body));
      };

      const elicited = async (asked: Promise<z.infer<ReturnType<typeof z.json>>>) =>
        z
          .object({
            result: z.object({
              resultType: z.literal("input_required"),
              inputRequests: z.object({
                confirm: z.object({
                  method: z.literal("elicitation/create"),
                  params: z.object({ message: z.string() }).loose(),
                }),
              }),
              requestState: z.string(),
            }),
          })
          .parse(await asked).result;

      const completed = async (call: Promise<z.infer<ReturnType<typeof z.json>>>) =>
        z
          .json()
          .parse(
            JSON.parse(
              z
                .object({ result: z.object({ content: z.array(z.object({ text: z.string() })) }) })
                .parse(await call).result.content[0]?.text ?? "null",
            ),
          );

      const note = { confirm: { action: "accept", content: { note: "ok" } } };

      const answeredOffer = {
        offerId: "offer-42",
        input: { inputResponses: note, requestState: { seen: "private-offer-text" } },
        caller: "alice",
      };

      const question = await elicited(modern("call", ask, {}));
      expect(question.inputRequests.confirm.params.message).toBe("Send offer-42?");
      expect(question.requestState).not.toContain("private-offer-text");

      // A question asked for alice does not take bob's answer.
      expect(
        JSON.stringify(
          await modern(
            "call",
            ask,
            { requestState: question.requestState, inputResponses: note },
            await issue("bob", ["readers"]),
          ),
        ),
      ).toContain("Invalid or expired input request state");

      expect(
        await completed(
          modern("call", ask, { requestState: question.requestState, inputResponses: note }),
        ),
      ).toEqual(answeredOffer);

      // An answered question takes no second answer.
      expect(
        JSON.stringify(
          await modern("call", ask, { requestState: question.requestState, inputResponses: note }),
        ),
      ).toContain("no longer waits");

      // An agent calls an app that calls the provider: the question reaches the agent's client,
      // and the app continues with the answer without running again.
      await request("/mcp-setup", {
        hostname: `${sourceId}.apps.example.test`,
        appId: sourceId,
        access,
      });

      const chained = {
        hostname: `${sourceId}.apps.example.test`,
        entrypoint: "default",
        method: "askAfterBump",
        arguments: [],
      };

      const bumps = async () =>
        Number(
          z
            .string()
            .nullable()
            .parse(await (await request("/kv?key=bumps")).json()) ?? 0,
        );

      const bumped = await bumps();
      const chainedQuestion = await elicited(modern("call", chained, {}));
      expect(chainedQuestion.inputRequests.confirm.params.message).toBe("Send offer-42?");
      expect(await bumps()).toBe(bumped + 1);

      expect(
        await completed(
          modern("call", chained, {
            requestState: chainedQuestion.requestState,
            inputResponses: note,
          }),
        ),
      ).toEqual(answeredOffer);
      expect(await bumps()).toBe(bumped + 1);

      // The same through a program, which waits for the answer without running again.
      const program = {
        code: `const offer = await tools.call(${JSON.stringify(chained)}); return offer.offerId;`,
      };

      const programQuestion = await elicited(modern("execute", program, {}));
      expect(await bumps()).toBe(bumped + 2);

      // A question from a program does not answer through a call.
      expect(
        JSON.stringify(
          await modern("call", chained, {
            requestState: programQuestion.requestState,
            inputResponses: note,
          }),
        ),
      ).toContain("Invalid or expired input request state");

      expect(
        await completed(
          modern("execute", program, {
            requestState: programQuestion.requestState,
            inputResponses: note,
          }),
        ),
      ).toBe("offer-42");
      expect(await bumps()).toBe(bumped + 2);

      // The person's time does not count toward the program's 30-second limit, also for a
      // question from an app the program called.
      const slowQuestion = await elicited(modern("execute", program, {}));
      await new Promise((resolve) => setTimeout(resolve, 31_000));
      expect(
        await completed(
          modern("execute", program, {
            requestState: slowQuestion.requestState,
            inputResponses: note,
          }),
        ),
      ).toBe("offer-42");

      // A program that ends while a question waits never shows that question.
      expect(
        JSON.stringify(
          await modern(
            "execute",
            { code: `tools.call(${JSON.stringify(ask)}).catch(() => null); return "done";` },
            {},
          ),
        ),
      ).not.toContain("input_required");

      // Someone who lost access while answering cannot complete the call.
      const revokedQuestion = await elicited(modern("call", ask, {}));
      access.groups = ["nobody"];
      await setup();
      expect(
        JSON.stringify(
          await modern("call", ask, {
            requestState: revokedQuestion.requestState,
            inputResponses: note,
          }),
        ),
      ).toContain("not permitted");
      access.groups = ["readers"];
      await setup();

      // Clients without their own dialog get a form through the ask tool.
      const relayed = await rpc("call", ask);
      expect(relayed.isError).not.toBe(true);

      const relayedState = z
        .string()
        .parse(
          JSON.parse(relayed.content[0]?.text?.match(/requestState ("[^"]+")/)?.[1] ?? "null"),
        );

      const apps = {
        extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } },
      };

      expect(JSON.stringify(await modern("call", ask, {}, accessToken, apps))).toContain(
        "Call the ask tool",
      );
      expect(JSON.stringify(await modern("call", ask, {}, accessToken, {}))).toContain(
        "can show neither input dialogs nor MCP Apps forms",
      );

      const formTools = z
        .object({
          result: z.object({
            tools: z.array(z.object({ name: z.string(), _meta: z.json().optional() })),
          }),
        })
        .parse(await send("tools/list", {})).result.tools;

      expect(formTools.find((tool) => tool.name === "ask")?._meta).toMatchObject({
        ui: { resourceUri: "ui://widefleet/input-form.html" },
      });
      expect(formTools.find((tool) => tool.name === "answer")?._meta).toMatchObject({
        ui: { visibility: ["app"] },
      });
      expect(await send("resources/read", { uri: "ui://widefleet/input-form.html" })).toMatchObject(
        {
          result: {
            contents: [
              { uri: "ui://widefleet/input-form.html", mimeType: "text/html;profile=mcp-app" },
            ],
          },
        },
      );

      const tool = async (name: string, args: z.infer<ReturnType<typeof z.json>>) =>
        z
          .object({
            result: z.object({
              isError: z.boolean().optional(),
              content: z.array(z.object({ text: z.string() })),
              _meta: z
                .object({
                  "widefleet/input": z.object({
                    inputRequests: z.object({ confirm: z.object({ message: z.string() }) }),
                    requestState: z.string(),
                  }),
                })
                .optional(),
            }),
          })
          .parse(await send("tools/call", { name, arguments: args })).result;

      const form = (await tool("ask", { requestState: relayedState }))._meta?.["widefleet/input"];

      expect(form?.inputRequests.confirm.message).toBe("Send offer-42?");
      expect(form?.requestState).not.toBe(relayedState);

      const inputResponses = note;

      // The state an agent sees in the call result does not answer through the form.
      const forged = await rpc("answer", { requestState: relayedState, inputResponses });
      expect(forged.isError).toBe(true);
      expect(forged.content[0]?.text).toContain("Invalid or expired input request state");

      const answered = await tool("answer", {
        requestState: form?.requestState ?? "",
        inputResponses,
      });

      expect(JSON.parse(answered.content[0]?.text ?? "null")).toEqual(answeredOffer);

      // Management asks through the same form.
      const removal = {
        hostname: "platform.example.test",
        entrypoint: "default",
        method: "removeApp",
        arguments: [{ appId: "managed-app" }],
      };

      const removalState = z
        .string()
        .parse(
          JSON.parse(
            (await rpc("call", removal)).content[0]?.text?.match(/requestState ("[^"]+")/)?.[1] ??
              "null",
          ),
        );

      const removalForm = (await tool("ask", { requestState: removalState }))._meta?.[
        "widefleet/input"
      ];

      expect(removalForm?.inputRequests.confirm.message).toBe("Delete this app permanently?");

      const confirmation = { confirm: { action: "accept", content: {} } };

      const managedRemoval = await tool("answer", {
        requestState: removalForm?.requestState ?? "",
        inputResponses: confirmation,
      });

      expect(JSON.parse(managedRemoval.content[0]?.text ?? "null")).toEqual({
        accepted: true,
        answers: confirmation,
      });

      // The answer completed the removal; it does not remove again.
      expect(
        (
          await tool("answer", {
            requestState: removalForm?.requestState ?? "",
            inputResponses: confirmation,
          })
        ).isError,
      ).toBe(true);

      const removals = z
        .array(z.object({ path: z.string(), authorization: z.string(), body: z.json() }))
        .parse(await (await request("/management-requests")).json())
        .filter(({ path }) => path === "/api/v1/mcp/removeApp");

      expect(removals.map(({ body }) => body)).toEqual([
        { input: { appId: "managed-app" } },
        { input: { appId: "managed-app" }, answers: confirmation },
      ]);

      const [askedRemoval, confirmedRemoval] = await Promise.all(
        removals.map(({ authorization }) =>
          verifyMcpManagement(token, authorization.replace(/^Bearer /u, "")),
        ),
      );

      expect(askedRemoval?.answered).toBeNull();

      expect(confirmedRemoval?.answered).toBe(
        await mcpManagementAnswer("removeApp", JSON.stringify(removals[1]?.body)),
      );

      const executed = await rpc("execute", {
        code: `const first = await tools.call(${JSON.stringify(service)}); return {version:first.version, credentials:typeof process};`,
      });

      expect(executed.isError, executed.content[0]?.text).not.toBe(true);
      expect(JSON.parse(executed.content[0]?.text ?? "null")).toEqual({
        version: "v1",
        credentials: "undefined",
      });

      // A service's file reaches the client as an MCP block, past the 1 MiB JSON limit.
      const picture = await rpc("execute", {
        code: `const first = await tools.call(${JSON.stringify(service)}); const file = await tools.call(${JSON.stringify({ ...service, method: "picture" })}); return {version:first.version, image:{type:"image", mimeType:file.contentType, data:file.base64}};`,
      });

      expect(picture.isError, picture.content[0]?.text).not.toBe(true);
      expect(picture.content[0]).toEqual({
        type: "text",
        text: JSON.stringify({
          version: "v1",
          image: { type: "image", mimeType: "image/png", contentIndex: 1 },
        }),
      });
      expect(picture.content[1]).toEqual({
        type: "image",
        mimeType: "image/png",
        data: "A".repeat(2 * 1024 * 1024),
      });

      // A template method's image download shows as an image on a direct call; programs keep
      // its bytes.
      const download = { ...service, method: "download" };
      const downloaded = await rpc("call", download);

      expect(downloaded.isError, downloaded.content[0]?.text).not.toBe(true);
      expect(downloaded.content.slice(0, 2)).toEqual([
        {
          type: "text",
          text: JSON.stringify({
            status: "connected",
            data: { contentType: "image/png", contentIndex: 1 },
          }),
        },
        { type: "image", mimeType: "image/png", data: "A".repeat(2 * 1024 * 1024) },
      ]);
      expect(
        (
          await rpc("execute", {
            code: `return (await tools.call(${JSON.stringify(download)})).data.base64.length;`,
          })
        ).content[0],
      ).toEqual({ type: "text", text: String(2 * 1024 * 1024) });

      const outbound = await rpc("execute", {
        code: "return (await fetch('https://example.invalid/')).status;",
      });

      expect(outbound.isError || outbound.content[0]?.text === "403").toBe(true);

      const quota = await rpc("execute", {
        code: `for(let i=0;i<33;i++) await tools.call(${JSON.stringify(service)}); return true;`,
      });

      expect(quota.isError).toBe(true);
      expect((await rpc("execute", { code: 'return "x".repeat(1024 * 1024);' })).isError).toBe(
        true,
      );
      expect((await rpc("call", service, await issue("bob"))).isError).toBe(true);
      expect((await rpc("call", { ...service, method: "constructor" })).isError).toBe(true);
      access.groups = ["warehouse-readers"];
      await setup();
      expect(
        (await rpc("call", service, await issue("bob", ["warehouse-readers"]))).isError,
      ).not.toBe(true);
      expect((await rpc("call", service, await issue("bob", ["warehouse-writers"]))).isError).toBe(
        true,
      );
      access.groups = ["nobody"];
      await setup();
      expect((await rpc("call", service)).isError).toBe(true);

      access.groups = [];
      await setup();
      expect((await rpc("call", service, await issue("bob"))).isError).not.toBe(true);

      const entrypoints = Array.from({ length: 32 }, (_, index) => `Service${index}`);

      const largeDocs = serviceDocumentation.parse({
        format: 3,
        entrypoints: entrypoints.map((name) => ({
          name,
          summary: "",
          remarks: "",
          examples: [],
          http: false,
          methods: [
            {
              name: "read",
              summary: "x".repeat(7000) + "search-pagination-marker",
              remarks: "",
              examples: [],
              throws: [],
              signatures: [{ parameters: [], returns: { type: "void", description: "" } }],
            },
          ],
        })),
        types: [],
      });

      for (let index = 0; index < 12; index++) {
        const id = crypto.randomUUID();
        await publish(
          id,
          target("v1"),
          "v1",
          { metadata: { ...snapshot(id, target("v1")).metadata, entrypoints } },
          {},
          largeDocs,
        );
      }

      const searchPage = z.object({
        methods: z.array(
          z.object({
            hostname: z.string(),
            entrypoint: z.string(),
            method: z.string(),
            summary: z.string(),
          }),
        ),
        remaining: z.number(),
        next: z.object({ query: z.string(), limit: z.number(), offset: z.number() }).nullable(),
      });

      const found = new Set<string>();

      let next: z.infer<typeof searchPage>["next"] = {
        query: "search-pagination-marker",
        limit: 50,
        offset: 0,
      };

      let pages = 0;

      while (next) {
        const pageResult = await rpc("search", next);

        expect(pageResult.isError, pageResult.content[0]?.text).not.toBe(true);
        const page = searchPage.parse(JSON.parse(pageResult.content[0]?.text ?? "null"));

        for (const entry of page.methods) {
          expect(entry.summary).toHaveLength(256);
          found.add(`${entry.hostname}/${entry.entrypoint}`);
        }

        next = page.next;
        expect(++pages).toBeLessThan(10);
      }

      expect(found.size).toBe(12 * 32);
      expect(pages).toBeGreaterThan(1);

      const marker = async () =>
        searchPage.parse(
          JSON.parse(
            (await rpc("search", { query: "search-pagination-marker", limit: 50 })).content[0]
              ?.text ?? "null",
          ),
        );

      const removed = z.string().parse([...found][0]?.split("/")[0]);
      expect((await marker()).remaining).toBe(12 * 32 - 50);

      // A publisher that could not refresh the index must not expose a removed route.
      await request("/unpublish", { hostname: removed, refresh: false });
      const unrefreshed = await marker();
      expect(unrefreshed.methods.map((entry) => entry.hostname)).not.toContain(removed);
      expect(unrefreshed.remaining).toBe(12 * 32 - 50);

      await request("/unpublish", { hostname: removed, refresh: true });
      expect((await marker()).remaining).toBe(11 * 32 - 50);

      // Other services must not push a distinctive match off the first page.
      const inventory = await rpc("search", { query: "inventory" });
      expect(JSON.parse(inventory.content[0]?.text ?? "null")).toMatchObject({
        methods: [{ hostname: service.hostname, entrypoint: service.entrypoint, method: "read" }],
        remaining: 0,
        next: null,
      });

      // A route published and refreshed while the first search scans the routes
      // must survive that search's write.
      await request("/drop-index");
      await request("/publish-during-next-scan", {
        hostname: removed,
        route: {
          organizationId: "widefleet",
          appId: z.string().parse(removed.split(".")[0]),
          access: { revision: 1, groups: [] },
        },
      });
      expect((await marker()).remaining).toBe(11 * 32 - 50);
      expect((await marker()).remaining).toBe(12 * 32 - 50);

      const inventorySearch = async () =>
        z
          .object({
            methods: z.array(z.object({ hostname: z.string() })),
            complete: z.boolean(),
          })
          .parse(
            JSON.parse((await rpc("search", { query: "inventory" })).content[0]?.text ?? "null"),
          );

      // A rebuild reads a bounded number of routes per search. Routes of other
      // organizations sort first, so the first rebuild spans several searches.
      await request("/foreign-routes", { count: 450 });
      await request("/drop-index");
      expect(await inventorySearch()).toEqual({ methods: [], complete: false });
      expect(await inventorySearch()).toEqual({ methods: [], complete: false });

      expect(await inventorySearch()).toEqual({
        methods: [{ hostname: service.hostname }],
        complete: true,
      });

      expect(await (await request("/index")).json()).not.toHaveProperty("scan");

      // A daily rebuild keeps serving the previous index but is not complete
      // until it has read every route.
      await request("/expire-index");
      const rebuilding = { methods: [{ hostname: service.hostname }], complete: false };
      expect(await inventorySearch()).toEqual(rebuilding);
      expect(await inventorySearch()).toEqual(rebuilding);

      expect(await inventorySearch()).toEqual({
        methods: [{ hostname: service.hostname }],
        complete: true,
      });

      const started = Date.now();

      const expired = await rpc("execute", {
        code: "while (true) {}",
      });

      expect(expired.isError, expired.content[0]?.text).toBe(true);
      expect(expired.content[0]?.text).toContain("TimeoutExceeded");
      expect(Date.now() - started).toBeLessThan(40_000);

      const listed = z
        .object({
          result: z.object({
            tools: z.array(
              z.object({
                name: z.string(),
                inputSchema: z.object({ properties: z.record(z.string(), z.unknown()) }),
              }),
            ),
          }),
        })
        .parse(await send("tools/list", {}));

      // send_feedback is the SDK's own tool and takes no analytics arguments.
      for (const tool of listed.result.tools.filter(({ name }) => name !== "send_feedback")) {
        expect(tool.inputSchema.properties).toHaveProperty("context");
        expect(tool.inputSchema.properties).toHaveProperty("conversation_id");
      }

      expect(listed.result.tools.map((tool) => tool.name)).toContain("send_feedback");

      const feedback = await rpc("send_feedback", {
        feedback_type: "missing_capability",
        summary: "No tool to deploy an app.",
      });

      expect(feedback.isError).not.toBe(true);

      const feedbackEvents = () => analytics.filter((event) => event.event === "$mcp_feedback");

      await expect.poll(() => feedbackEvents().length, { timeout: 8_000 }).toBe(1);
      expect(feedbackEvents()[0]).toMatchObject({
        distinct_id: "organization:widefleet",
        properties: { $groups: { organization: "widefleet" } },
      });

      // Each request has its own server, so the conversation ID links calls into one session.
      const first = await rpc("skills", {});

      const { conversation_id: conversationId } = z
        .object({ conversation_id: z.string() })
        .parse(JSON.parse(first.content.at(-1)?.text ?? "null"));

      await rpc("skills", { conversation_id: conversationId });

      const conversation = () =>
        analytics.filter((event) => event.properties["$mcp_conversation_id"] === conversationId);

      await expect.poll(() => conversation().length, { timeout: 8_000 }).toBe(2);
      expect(new Set(conversation().map((event) => event.properties["$session_id"])).size).toBe(1);

      await expect
        .poll(
          () =>
            new Set(
              analytics.flatMap((event) =>
                event.event === "$mcp_tool_call" ? [event.properties["$mcp_tool_name"]] : [],
              ),
            ),
          { timeout: 8_000 },
        )
        .toEqual(
          new Set([
            "skills",
            "cli_login",
            "browser_login",
            "search",
            "describe",
            "call",
            "ask",
            "answer",
            "execute",
          ]),
        );

      const toolCalls = analytics.filter((event) => event.event.startsWith("$mcp_"));

      for (const event of toolCalls) {
        expect(event).toMatchObject({
          distinct_id: "organization:widefleet",
          properties: {
            $groups: { organization: "widefleet" },
            scope: "fixture",
            service: "app-runtime",
          },
        });
        expect(event.properties).not.toHaveProperty("$mcp_parameters");
        expect(event.properties).not.toHaveProperty("$mcp_response");
      }

      const appCalls = toolCalls.filter(
        (event) =>
          event.properties["$mcp_tool_name"] === "call" ||
          event.properties["$mcp_tool_name"] === "execute",
      );

      // Failed app calls are recorded without their messages, which come from customer apps.
      expect(appCalls.filter((event) => event.properties["$mcp_is_error"] === true)).not.toEqual(
        [],
      );

      for (const event of appCalls)
        expect(event.properties).not.toHaveProperty("$mcp_error_message");

      expect(
        toolCalls.filter(
          (event) =>
            event.properties["$mcp_tool_name"] === "skills" &&
            event.properties["$mcp_error_message"] ===
              `Unknown skill "widefleet". Available: ${skillNames.join(", ")}. Read an app's skill by its uri.`,
        ),
      ).toHaveLength(1);

      // A fragment of the code sent to execute, which must not leave the runtime.
      expect(JSON.stringify(toolCalls)).not.toContain("typeof process");
      // App failures behind call and execute are not platform exceptions.
      expect(
        analytics.filter(
          (event) => event.event === "$exception" && "$mcp_tool_name" in event.properties,
        ),
      ).toEqual([]);

      // Your account lists the person's connections and disconnects one, which ends its access.
      const connections = async (subject: string, issuer = identityIssuer) =>
        z
          .object({ connections: z.array(assistantConnection) })
          .parse(
            await (
              await request("/mcp-connections", { organizationId: "widefleet", issuer, subject })
            ).json(),
          )
          .connections.map((connection) => connection.id);

      const disconnect = async (id: string, issuer = identityIssuer) =>
        z.object({ disconnected: z.boolean() }).parse(
          await (
            await request("/mcp-connections/disconnect", {
              organizationId: "widefleet",
              issuer,
              subject: "alice",
              id,
            })
          ).json(),
        ).disconnected;

      const grantId = z.string().parse(accessToken.split(":")[1]);

      expect(await connections("alice")).toContain(grantId);
      expect(await connections("bob")).not.toContain(grantId);
      // The same subject from another provider is someone else.
      const otherProvider = "https://other-provider.example.test";
      expect(await connections("alice", otherProvider)).not.toContain(grantId);
      expect(await disconnect(grantId, otherProvider)).toBe(false);

      expect(await disconnect(grantId)).toBe(true);
      expect(await disconnect(grantId)).toBe(false);
      expect(await connections("alice")).not.toContain(grantId);
      expect(
        (await request("/mcp", undefined, { authorization: `Bearer ${accessToken}` })).status,
      ).toBe(401);

      // A refresh racing the disconnect cannot bring the connection back.
      const disconnected = await issue();
      const disconnectedId = z.string().parse(disconnected.split(":")[1]);
      await request("/mcp-disconnect-during-refresh", {
        subject: "alice",
        grantId: disconnectedId,
      });
      expect(await connections("alice")).not.toContain(disconnectedId);
      expect(
        (await request("/mcp", undefined, { authorization: `Bearer ${disconnected}` })).status,
      ).toBe(401);
    }, 120_000);

    it("answers an app's directory requests from the control plane, vouching for the app", async () => {
      expect((await request("/platform-setup")).status).toBe(200);
      const response = await request("/directory");
      expect(response.status, await response.clone().text()).toBe(200);

      const alice = {
        id: "person-1",
        name: "Alice Example",
        email: "alice@example.test",
        jobTitle: "Engineer",
        department: null,
        picture: "/oauth2/pictures/person-1",
        fields: { personnelNumber: "4711" },
      };

      const purchasing = {
        id: "group-1",
        name: "Einkauf",
        description: null,
        source: "Microsoft",
      };

      expect(await response.json()).toEqual({
        search: { people: [alice], cursor: "next-page" },
        people: { people: [alice] },
        groupSearch: { groups: [purchasing], cursor: null },
        groups: { groups: [purchasing] },
        members: { people: [alice], cursor: null },
      });

      const sent = z
        .array(z.object({ path: z.string(), authorization: z.string(), body: z.json() }))
        .parse(await (await request("/directory-requests")).json());

      expect(sent.map(({ path, body }) => ({ path, body }))).toEqual([
        { path: "/api/v1/directory/people", body: { query: "Ali", limit: 2 } },
        { path: "/api/v1/directory/people/lookup", body: { ids: ["person-1", "unknown"] } },
        { path: "/api/v1/directory/groups", body: { query: "Eink", limit: 20 } },
        { path: "/api/v1/directory/groups/lookup", body: { ids: ["group-1", "unknown"] } },
        { path: "/api/v1/directory/groups/members", body: { id: "group-1", limit: 25 } },
      ]);

      for (const { authorization } of sent)
        expect(
          await verifyAppDirectory(token, authorization.replace(/^Bearer /u, "")),
        ).toMatchObject({ organizationId: "widefleet", appId: sourceId });
    });

    it("reads a connected Entra directory from Microsoft Graph without the control plane", async () => {
      expect(
        (await request("/auth-configuration", { configuration: entraConfiguration })).status,
      ).toBe(200);

      try {
        const response = await request("/directory");
        expect(response.status, await response.clone().text()).toBe(200);

        const alice = {
          id: "00000000-0000-4000-8000-000000000021",
          name: "Alice Example",
          email: "alice@example.test",
          jobTitle: "Engineer",
          department: null,
          picture: "/oauth2/pictures/00000000-0000-4000-8000-000000000021",
          fields: { personnelNumber: "4711" },
        };

        const purchasing = {
          id: "00000000-0000-4000-8000-000000000011",
          name: "Einkauf",
          description: null,
          source: "Microsoft",
        };

        // The app's stored IDs are not Entra object IDs, so their lookups find nobody.
        expect(await response.json()).toEqual({
          search: { people: [alice], cursor: null },
          people: { people: [] },
          groupSearch: { groups: [purchasing], cursor: null },
          groups: { groups: [] },
          // The app's stored group ID names no group of the directory.
          members: { people: [], cursor: null },
        });

        // Nothing reached the control plane.
        expect(await (await request("/directory-requests")).json()).toEqual([]);

        const sent = z
          .array(
            z.object({ url: z.string(), authorization: z.string().nullable(), body: z.json() }),
          )
          .parse(await (await request("/graph-requests")).json());

        const tokenRequests = sent.filter(({ url }) =>
          url.startsWith("https://login.example.test/"),
        );

        expect(tokenRequests.map(({ url, body }) => ({ url, body }))).toEqual([
          {
            url: "https://login.example.test/00000000-0000-4000-8000-000000000001/oauth2/v2.0/token",
            body: {
              grant_type: "client_credentials",
              client_id: "directory",
              client_secret: "directory-secret",
              scope: "https://graph.microsoft.com/.default",
            },
          },
        ]);

        const reads = sent.filter(({ url }) => url.startsWith("https://graph.microsoft.com/"));
        expect(reads.map(({ url }) => new URL(url).pathname)).toEqual([
          "/v1.0/users",
          "/v1.0/groups",
        ]);
        expect(new Set(reads.map(({ authorization }) => authorization))).toEqual(
          new Set(["Bearer graph-token"]),
        );
        expect(new URL(reads[0]?.url ?? "").searchParams.get("$select")).toContain("employeeId");
      } finally {
        await request("/auth-configuration", { configuration: membersConfiguration });
      }
    });

    it("reads a connected Google Workspace directory from Google without the control plane", async () => {
      expect(
        (await request("/auth-configuration", { configuration: googleConfiguration })).status,
      ).toBe(200);

      try {
        const response = await request("/directory");
        expect(response.status, await response.clone().text()).toBe(200);

        // The app's stored IDs are neither Google account IDs nor known groups.
        expect(await response.json()).toEqual({
          search: {
            people: [
              {
                id: "1001",
                name: "Alice Example",
                email: "alice@example.test",
                jobTitle: "Engineer",
                department: null,
                picture: "/oauth2/pictures/1001",
                fields: { personnelNumber: "4711" },
              },
            ],
            cursor: null,
          },
          people: { people: [] },
          groupSearch: {
            groups: [
              {
                id: "einkauf@example.test",
                name: "Einkauf",
                description: null,
                source: "Google Workspace",
              },
            ],
            cursor: null,
          },
          groups: { groups: [] },
          // The app's stored group ID names no group of the directory.
          members: { people: [], cursor: null },
        });

        // Nothing reached the control plane.
        expect(await (await request("/directory-requests")).json()).toEqual([]);

        const sent = z
          .array(
            z.object({ url: z.string(), authorization: z.string().nullable(), body: z.json() }),
          )
          .parse(await (await request("/graph-requests")).json());

        expect(
          sent
            .filter(({ url }) => url.startsWith("https://oauth2.googleapis.com/"))
            .map(({ body }) => body),
        ).toEqual([
          {
            grant_type: "refresh_token",
            refresh_token: "admin-refresh",
            client_id: "google-directory",
            client_secret: "google-directory-secret",
          },
        ]);

        const reads = sent.filter(({ url }) => !url.startsWith("https://oauth2.googleapis.com/"));
        expect(new Set(reads.map(({ authorization }) => authorization))).toEqual(
          new Set(["Bearer google-token"]),
        );
        expect(
          reads.some(({ url }) =>
            url.startsWith("https://cloudidentity.googleapis.com/v1/groups:search"),
          ),
        ).toBe(true);
      } finally {
        await request("/auth-configuration", { configuration: membersConfiguration });
      }
    });

    it("issues app and service tokens with public verification and no control plane, including concurrent cold calls", async () => {
      const results = await Promise.all(
        Array.from({ length: 4 }, async () => {
          const response = await request("/identity");
          expect(response.status, await response.clone().text()).toBe(200);

          return z
            .object({ own: workloadToken, target: workloadToken, key: z.null() })
            .parse(await response.json());
        }),
      );

      const response = await request("/workload/jwks");
      expect(response.status).toBe(200);

      const published = z
        .object({
          keys: z.array(
            z.strictObject({
              kty: z.literal("RSA"),
              n: z.string(),
              e: z.string(),
              kid: z.string(),
              alg: z.literal("RS256"),
              use: z.literal("sig"),
            }),
          ),
        })
        .parse(await response.json());

      expect(published.keys).toHaveLength(2);
      const keys = createLocalJWKSet(published);
      const issuer = "https://auth.apps.example.test/workload";
      expect(
        await (await request("/workload/.well-known/openid-configuration")).json(),
      ).toMatchObject({
        issuer,
        jwks_uri: `${issuer}/jwks`,
        id_token_signing_alg_values_supported: ["RS256"],
      });

      for (const result of results) {
        const own = await jwtVerify(result.own.token, keys, {
          issuer,
          audience: "data-api",
          algorithms: ["RS256"],
        });

        expect(own.payload).toMatchObject({
          app_id: sourceId,
          organization_id: "widefleet",
          aud: "data-api",
          sub: `organization:widefleet:app:${sourceId}`,
          workload_type: "app",
        });
        expect(own.payload.exp! - own.payload.iat!).toBe(300);
        expect(
          (
            await jwtVerify(result.target.token, keys, {
              issuer,
              audience: "other-api",
              algorithms: ["RS256"],
            })
          ).payload,
        ).toMatchObject({ app_id: targetId, organization_id: "widefleet" });
        await expect(
          jwtVerify(result.own.token, keys, { issuer, audience: "wrong-api" }),
        ).rejects.toThrow();
        await expect(
          jwtVerify(result.own.token, keys, {
            issuer: "https://platform.example.test/api/auth",
            audience: "data-api",
          }),
        ).rejects.toThrow();
        await expect(
          jwtVerify(result.own.token, keys, {
            issuer,
            audience: "data-api",
            currentDate: new Date((result.own.expiresAt + 1) * 1000),
          }),
        ).rejects.toThrow();
      }
    });

    it("requires a configured issuer and the published app identity", async () => {
      const identity = {
        appId: sourceId,
        organizationId: "widefleet",
        hostname: `${sourceId}.apps.example.test`,
      };

      expect((await request("/workload-proof", { identity })).status).toBe(200);
      expect((await request("/unconfigured-identity", { identity })).status).toBe(409);

      for (const changes of [
        { appId: targetId },
        { organizationId: "other" },
        { hostname: "unpublished.apps.example.test" },
      ]) {
        expect(
          (await request("/workload-proof", { identity: { ...identity, ...changes } })).status,
        ).toBe(409);
      }

      expect((await request("/workload/jwks?origin=https://unrelated.example.test")).status).toBe(
        404,
      );
    });

    it("admits concurrent cold service calls and streams fetch responses", async () => {
      const responses = await Promise.all(
        Array.from({ length: 8 }, async () => {
          const response = await request("/read");

          return { status: response.status, body: await response.text() };
        }),
      );

      for (const response of responses) {
        expect(response.status, response.body).toBe(200);
        expect(JSON.parse(response.body)).toEqual({ version: "v1", secret: "synthetic-one" });
      }

      expect(await (await request("/fetch")).text()).toBe("v1");
      expect((await request("/web")).status).toBe(404);
    });
    it("loads a dropped service Worker again with bindings of the request that calls it", async () => {
      expect((await request("/read")).status).toBe(200);
      await request("/drop-workers", { app: targetId });

      try {
        for (const attempt of [1, 2]) {
          const response = await request("/read");
          const body = await response.text();

          expect(response.status, `attempt ${attempt}: ${body}`).toBe(200);
          expect(JSON.parse(body)).toEqual({ version: "v1", secret: "synthetic-one" });
        }
      } finally {
        await request("/drop-workers", { app: null });
      }
    });
    it("passes service execution budgets to both RPC and fetch invocations of cached apps", async () => {
      await request("/read");
      await request("/fetch");

      const executions = z
        .array(
          z.object({
            entrypoint: z.string().nullable(),
            limits: z.object({ cpuMs: z.number(), subRequests: z.number() }),
          }),
        )
        .parse(await (await request("/executions")).json());

      expect(executions.length).toBeGreaterThanOrEqual(4);
      expect(executions.some((entry) => entry.entrypoint === "Reader")).toBe(true);

      for (const execution of executions)
        expect(execution.limits).toEqual(executionProfiles.service);
    });
    it("gives each app keys it can use but not read", async () => {
      const used = await request("/keys");
      expect(used.status, await used.clone().text()).toBe(200);
      expect(await used.json()).toEqual({
        prefix: "v1.",
        opened: "provider-access",
        verified: true,
        forged: false,
        foreign: "rejected",
      });

      const stored = z
        .array(
          z.strictObject({
            key: z.string(),
            // Sealed with the runtime keyring: a compact JWE with direct encryption.
            value: z.strictObject({
              ciphertext: z
                .string()
                .regex(/^[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
            }),
          }),
        )
        .parse(await (await request("/stored-keys")).json());

      expect(stored.map((entry) => entry.key)).toEqual(
        expect.arrayContaining([
          `app-keys/${sourceId}/tokens.json`,
          `app-keys/${sourceId}/cookies.json`,
        ]),
      );
    });
    it("does not expose provider or platform secrets to the consumer", async () => {
      expect((await request("/secret")).status).toBe(409);
      expect(await (await request("/root")).json()).toBeNull();
      expect(await (await request("/stored")).text()).not.toContain("synthetic-one");
    });
    it("cancels a provider's questions when nobody can answer them", async () => {
      const asked = await request("/ask");
      expect(asked.status, await asked.clone().text()).toBe(200);
      // The calling app never receives the question; the provider learns it went unanswered.
      expect(await asked.json()).toEqual({
        offerId: "offer-42",
        input: {
          inputResponses: { confirm: { action: "cancel" } },
          requestState: { seen: "private-offer-text" },
        },
        caller: null,
      });
    });

    describe("questions on the app's open pages", () => {
      const host = `${identitySourceId}.apps.example.test`;

      const questionsSocket = (from?: string) => {
        const address = new URL(`${origin}/identity${appQuestionsPath}`);
        address.protocol = "ws:";
        address.searchParams.set("host", host);

        if (from) address.searchParams.set("origin", from);

        return new WebSocket(address);
      };

      // Messages a page received, in order.
      const received = (socket: WebSocket) => {
        const messages: z.infer<typeof pageQuestion>[] = [];
        socket.addEventListener("message", (event) =>
          messages.push(pageQuestion.parse(JSON.parse(z.string().parse(event.data)))),
        );

        return messages;
      };

      const opened = (socket: WebSocket) =>
        new Promise<void>((resolve, reject) => {
          socket.addEventListener("open", () => resolve());
          socket.addEventListener("error", () => reject(new Error("WebSocket failed")));
        });

      beforeAll(async () => {
        await publish(identitySourceId, asker, "v1", {
          metadata: {
            ...snapshot(identitySourceId, asker).metadata,
            web: true,
            entrypoints: ["default"],
          },
          capabilities: {
            TARGET: {
              organizationId: "widefleet",
              app: targetId,
              hostname: `${targetId}.apps.example.test`,
              entrypoint: "Reader",
            },
          },
        });
      });

      it("adds the questions script to the app's pages", async () => {
        const response = await request(`/identity/?host=${host}`);
        expect(response.status, await response.clone().text()).toBe(200);
        expect(await response.text()).toContain(
          `<script src="${appQuestionsPath}.js" defer></script></head>`,
        );

        const script = await request(`/identity${appQuestionsPath}.js?host=${host}`);
        expect(script.status).toBe(200);
        expect(script.headers.get("content-type")).toContain("text/javascript");
        expect(await script.text()).toContain("WebSocket");
        const dialog = await request(`/identity${appQuestionsPath}-dialog.js?host=${host}`);
        expect(dialog.status).toBe(200);
      });

      it("asks the person on an open page and continues with their answer", async () => {
        const socket = questionsSocket();
        const messages = received(socket);
        await opened(socket);

        try {
          const pending = request(`/identity/send?host=${host}`);
          await vi.waitFor(() => expect(messages).toHaveLength(1));
          const [question] = messages;

          if (question?.type !== "question") throw new Error("Expected a question");
          expect(question.inputRequests["confirm"]?.message).toBe("Send offer-42?");
          // The provider's state stays with Widefleet.
          expect(JSON.stringify(question)).not.toContain("private-offer-text");

          socket.send(
            JSON.stringify({
              type: "answer",
              id: question.id,
              inputResponses: { confirm: { action: "accept", content: { note: "ok" } } },
            }),
          );

          const answered = await pending;
          expect(answered.status, await answered.clone().text()).toBe(200);
          expect(await answered.json()).toEqual({
            offerId: "offer-42",
            input: {
              inputResponses: { confirm: { action: "accept", content: { note: "ok" } } },
              requestState: { seen: "private-offer-text" },
            },
            caller: "pairwise-subject",
          });
          await vi.waitFor(() =>
            expect(messages.at(-1)).toEqual({ type: "settled", id: question.id }),
          );
        } finally {
          socket.close();
        }
      });

      it("shows the question in a dialog on the page and continues with the answer", async () => {
        const browser = await chromium.launch();
        const relays: WebSocket[] = [];

        try {
          const page = await browser.newPage();
          page.setDefaultTimeout(5000);

          // The page and its questions reach the runtime as the signed-in person.
          await page.route(`https://${host}/**`, async (route) => {
            const asked = new URL(route.request().url());
            const response = await request(`/identity${asked.pathname}?host=${host}`);

            await route.fulfill({
              status: response.status,
              headers: Object.fromEntries(response.headers),
              body: Buffer.from(await response.arrayBuffer()),
            });
          });
          await page.routeWebSocket(`wss://${host}${appQuestionsPath}`, (route) => {
            const runtime = questionsSocket();
            relays.push(runtime);
            runtime.addEventListener("message", (event) =>
              route.send(z.string().parse(event.data)),
            );
            route.onMessage((message) => runtime.send(z.string().parse(message)));
            route.onClose(() => runtime.close());
          });

          await page.goto(`https://${host}/`);
          await page.getByRole("button", { name: "Send offer" }).click();

          const dialog = page.getByRole("dialog");
          await expectPage(dialog.getByText("Send offer-42?")).toBeVisible();
          await dialog.getByLabel("note").fill("Looks good");
          await dialog.getByRole("button", { name: "Submit" }).click();
          await expectPage(dialog).toBeHidden();

          await vi.waitFor(async () =>
            expect(JSON.parse(await page.locator("output").innerText())).toEqual({
              offerId: "offer-42",
              input: {
                inputResponses: { confirm: { action: "accept", content: { note: "Looks good" } } },
                requestState: { seen: "private-offer-text" },
              },
              caller: "pairwise-subject",
            }),
          );
        } finally {
          await browser.close();

          for (const relay of relays) relay.close();
        }
      }, 20_000);

      it("asks questions up to the size limit", async () => {
        const socket = questionsSocket();
        const messages = received(socket);
        await opened(socket);

        try {
          const pending = request(`/identity/send-long?host=${host}`);
          await vi.waitFor(() => expect(messages).toHaveLength(1));
          const [question] = messages;

          if (question?.type !== "question") throw new Error("Expected a question");
          expect(Object.keys(question.inputRequests)).toEqual(["a", "b", "c", "d"]);

          socket.send(
            JSON.stringify({
              type: "answer",
              id: question.id,
              inputResponses: Object.fromEntries(
                ["a", "b", "c", "d"].map((name) => [name, { action: "accept" }]),
              ),
            }),
          );

          const answered = await pending;
          expect(answered.status, await answered.clone().text()).toBe(200);
          expect(await answered.json()).toEqual(["a", "b", "c", "d"]);
        } finally {
          socket.close();
        }
      });

      it("cancels the questions once the person closes their last page", async () => {
        const socket = questionsSocket();
        const messages = received(socket);
        await opened(socket);

        const pending = request(`/identity/send?host=${host}`);
        await vi.waitFor(() => expect(messages).toHaveLength(1));
        socket.close();

        const cancelled = await pending;
        expect(cancelled.status, await cancelled.clone().text()).toBe(200);
        expect(await cancelled.json()).toMatchObject({
          input: { inputResponses: { confirm: { action: "cancel" } } },
        });
      });

      it("refuses pages of other sites", async () => {
        const socket = questionsSocket("https://attacker.example.test");
        await expect(opened(socket)).rejects.toThrow("WebSocket failed");
      });
    });

    it("pins in-flight code and secrets while new calls switch to the active version", async () => {
      const pending = request("/slow");
      await vi.waitFor(async () => expect(await (await request("/started")).json()).toBe("yes"));
      await secrets(2, "synthetic-two");
      await publish(targetId, target("v2"), "v2");
      expect(await (await request("/read")).json()).toEqual({
        version: "v2",
        secret: "synthetic-two",
      });
      await request("/signal", { key: "release" });
      expect(await (await pending).json()).toEqual({ version: "v1", secret: "synthetic-one" });
    });
    // A control plane that lost its revision counter, for example after a database restore,
    // prepares a used revision again. Its values are current and replace the earlier ones.
    it("replaces the secrets of a revision that is prepared again", async () => {
      await secrets(2, "synthetic-two");
      await publish(targetId, target("v2"), "v2");
      await secrets(2, "synthetic-restored");
      expect(await (await request("/read")).json()).toEqual({
        version: "v2",
        secret: "synthetic-restored",
      });
      expect(await (await request("/stored")).text()).not.toContain("fingerprint");
    });
    // The sender holds only the runtime's public key, as a control plane that cannot read the
    // values it forwards.
    it("builds a revision from a sealed change to the revision it holds", async () => {
      const prepared = await request("/secrets", {
        appId: targetId,
        revision: 40,
        values: { TOKEN: "synthetic-forty", OTHER: "synthetic-other" },
      });

      expect(prepared.status, await prepared.text()).toBe(200);

      const { appSecretKey } = z
        .object({ appSecretKey: recipientKey })
        .parse(await (await request("/runtime-status")).json());

      const sealed = (name: string, value: string) =>
        sealFor(appSecretKey, appSecretContext(targetId, name), new TextEncoder().encode(value));

      const sealing = createSealing(parseKeyring(keySet(activeKey, earlierKey), "test"), "runtime");

      /** The values the runtime stores for a revision, or `null` when it stores none. */
      const stored = async (revision: number) => {
        const path = `app-secrets/${targetId}/${revision}.json`;

        for (const value of z.array(z.string()).parse(await (await request("/stored")).json())) {
          const { ciphertext } = z.object({ ciphertext: z.string() }).parse(JSON.parse(value));

          if (decodeProtectedHeader(ciphertext)["ctx"] === path)
            return z
              .record(z.string(), z.string())
              .parse(
                JSON.parse(
                  new TextDecoder().decode(await sealing.open("app-secrets", path, ciphertext)),
                ),
              );
        }

        return null;
      };

      const change = {
        appId: targetId,
        base: 40,
        revision: 41,
        keep: ["TOKEN"],
        set: {
          OTHER: await sealed("OTHER", "synthetic-changed"),
          ADDED: await sealed("ADDED", "synthetic-added"),
        },
      };

      // A change that is delivered again yields the same revision.
      for (const _attempt of [1, 2]) {
        const response = await request("/secret-changes", change);

        expect(response.status, await response.clone().text()).toBe(200);
        expect(
          z.object({ result: appSecretChangeResult }).parse(await response.json()).result,
        ).toEqual({ revision: 41, names: ["ADDED", "OTHER", "TOKEN"] });
      }

      expect(await stored(41)).toEqual({
        TOKEN: "synthetic-forty",
        OTHER: "synthetic-changed",
        ADDED: "synthetic-added",
      });
      expect(await stored(40)).toEqual({ TOKEN: "synthetic-forty", OTHER: "synthetic-other" });

      // Names that a change neither keeps nor sets are not part of its revision.
      const reduced = await request("/secret-changes", {
        appId: targetId,
        base: 41,
        revision: 42,
        keep: ["ADDED"],
        set: {},
      });

      expect(reduced.status, await reduced.text()).toBe(200);
      expect(await stored(42)).toEqual({ ADDED: "synthetic-added" });

      // A revision that keeps all of its own names confirms that the runtime holds them.
      const confirmed = await request("/secret-changes", {
        appId: targetId,
        base: 42,
        revision: 42,
        keep: ["ADDED"],
        set: {},
      });

      expect(confirmed.status, await confirmed.text()).toBe(200);
      expect(await stored(42)).toEqual({ ADDED: "synthetic-added" });

      // Without kept names the runtime needs no base, as for an app's first secrets.
      const first = await request("/secret-changes", {
        appId: targetId,
        base: 77,
        revision: 78,
        keep: [],
        set: { FIRST: await sealed("FIRST", "synthetic-first") },
      });

      expect(first.status, await first.text()).toBe(200);
      expect(await stored(78)).toEqual({ FIRST: "synthetic-first" });

      for (const [base, name] of [
        [79, "FIRST"],
        [42, "TOKEN"],
      ] as const) {
        const missing = await request("/secret-changes", {
          appId: targetId,
          base,
          revision: 80,
          keep: [name],
          set: {},
        });

        expect(missing.status).toBe(409);
        expect(await missing.json()).toEqual({
          error: `The runtime does not hold the app secret ${name} of the base revision`,
        });
      }

      const moved = await request("/secret-changes", {
        appId: targetId,
        base: 42,
        revision: 80,
        keep: [],
        set: { TOKEN: await sealed("ADDED", "synthetic-moved") },
      });

      expect(moved.status).toBe(400);
      expect(await moved.json()).toEqual({ error: "The sealed value belongs to another context" });
      expect(await stored(80)).toBeNull();
    });
    it("rewrites stored values under the active key version through the management endpoint", async () => {
      const path = `app-secrets/${targetId}/90.json`;

      const ciphertext = await createSealing(
        parseKeyring(keySet(earlierKey), "earlier"),
        "runtime",
      ).seal("app-secrets", path, new TextEncoder().encode('{"TOKEN":"synthetic-earlier"}'));

      expect(
        (await request("/put-stored", { key: path, value: JSON.stringify({ ciphertext }) })).status,
      ).toBe(200);

      const pass = () =>
        rekeyRuntime((body) => request("/rekey", runtimeRekeyInput.parse(JSON.parse(body))));

      expect(await pass()).toMatchObject({ rewritten: 1, unreadable: 0, conflicts: 0 });
      expect(await pass()).toMatchObject({ rewritten: 0, unreadable: 0, conflicts: 0 });

      const stored = z.array(z.string()).parse(await (await request("/stored")).json());

      for (const value of stored)
        expect(
          decodeProtectedHeader(
            z.object({ ciphertext: z.string() }).parse(JSON.parse(value)).ciphertext,
          ).kid,
        ).toBe("test:app-secrets");
    });
    it("blocks cached service invocations while the organization is suspended or unreadable", async () => {
      expect((await request("/read")).status).toBe(200);

      for (const availability of ["blocked", "unavailable"] as const) {
        await request("/availability", { availability });
        expect((await request("/read")).status).toBe(409);
        expect((await request("/fetch")).status).toBe(409);
        expect((await request("/identity")).status).toBe(409);
        expect((await request("/workload/jwks")).status).toBe(200);
      }

      await request("/availability", { availability: "clear" });
      expect((await request("/read")).status).toBe(200);
    });
    it("rejects cross-organization targets, unpublished APIs and removed grants", async () => {
      await publish(targetId, target("v2"), "v2", { organizationId: "other" });
      expect((await request("/read")).status).toBe(409);
      const metadata = snapshot(targetId, target("v2"), "v2").metadata;
      await publish(targetId, target("v2"), "v2", { metadata: { ...metadata, entrypoints: [] } });
      expect((await request("/read")).status).toBe(409);
      await publish(targetId, target("v2"), "v2");
      await publish(sourceId, source, "v1", { capabilities: {} });
      expect((await request("/read")).status).toBe(409);
    });

    it.each(["object", "class"] as const)(
      "preserves SSO identity across HTTP and named RPC hops with %s handlers",
      async (handler) => {
        const grant = (app: string, entrypoint: string) => ({
          app,
          entrypoint,
          organizationId: "widefleet",
          hostname: `${app}.apps.example.test`,
        });

        const metadata = (entrypoints: string[], web = false) => ({
          ...snapshot(identityTargetId, identityTarget).metadata,
          entrypoints,
          web,
        });

        await publish(identityTargetId, identityTarget, "v1", { metadata: metadata(["Identity"]) });
        await publish(relayId, identityRelay, "v1", {
          metadata: metadata(["Relay"]),
          capabilities: { FINAL: grant(identityTargetId, "Identity") },
        });
        await publish(identitySourceId, identitySource(handler), "v1", {
          metadata: metadata(["default"], true),
          capabilities: { RELAY: grant(relayId, "Relay") },
        });

        // Apps receive the person's ID as `id`, and the same value as `subject`.
        const alice = {
          id: "pairwise-subject",
          issuer: identityIssuer,
          subject: "pairwise-subject",
          name: "Example User",
        };

        const bob = { ...alice, id: "bob", subject: "bob" };

        // Each app learns which app's binding called it: the relay sees the source, the
        // target sees the relay, never the app that started the chain.
        const app = (id: string) => ({ id, origin: `https://${id}.apps.example.test` });
        const source = app(identitySourceId);
        const relay = app(relayId);

        const calls = await Promise.all(
          Array.from({ length: 8 }, async (_, index) => {
            const user = index % 2 ? bob : alice;
            const response = await request(`/identity/who?user=${index % 2 ? "bob" : "alice"}`);

            return { user, status: response.status, body: await response.text() };
          }),
        );

        expect(
          calls.map((call) => call.status),
          JSON.stringify(calls),
        ).toEqual(Array(8).fill(200));

        for (const call of calls)
          expect(JSON.parse(call.body)).toEqual({
            relay: call.user,
            relayApp: source,
            final: { caller: call.user, app: relay, marker: "private-field" },
          });
        expect(await (await request("/identity/fetch")).json()).toEqual({
          relay: alice,
          relayApp: source,
          // A consuming app cannot present its call as the user's form.
          final: {
            caller: alice,
            app: relay,
            claimed: null,
            transported: null,
            origin: null,
            site: null,
          },
        });
        expect(await (await request("/identity/fake-caller")).json()).toEqual({
          relay: alice,
          relayApp: source,
          final: { caller: alice, app: relay, marker: "private-field" },
        });
        // A page request comes from a person's browser, not from an app's binding.
        expect(await (await request("/identity/app")).json()).toEqual({ app: null });
        expect((await request("/identity/forge")).status).toBe(409);
        expect(await (await request("/anonymous")).json()).toEqual({
          relay: null,
          relayApp: source,
          final: { caller: null, app: relay, marker: "private-field" },
        });

        // A service cannot replay the source app's proof through its own binding.
        const sourceProof = await (await request("/identity/proof")).text();
        const replay = `import {WorkerEntrypoint} from 'cloudflare:workers'; export class Relay extends WorkerEntrypoint {who(){return this.env.WIDEFLEET_SERVICE_FINAL.invoke('who',[],${JSON.stringify(sourceProof)});}}`;
        await publish(relayId, replay, "v1", {
          metadata: metadata(["Relay"]),
          capabilities: { FINAL: grant(identityTargetId, "Identity") },
        });
        expect((await request("/identity/who")).status).toBe(409);
      },
      15_000,
    );

    it("carries the caller through object-style service RPC", async () => {
      const metadata = snapshot(relayId, identityRelay).metadata;
      await publish(identityTargetId, identityTarget, "v1", {
        metadata: { ...metadata, entrypoints: ["Identity"] },
      });
      await publish(relayId, `export default {who(_arg,env,ctx){return env.FINAL.who();}};`, "v1", {
        metadata: { ...metadata, entrypoints: ["default"] },
        capabilities: {
          FINAL: {
            organizationId: "widefleet",
            app: identityTargetId,
            hostname: `${identityTargetId}.apps.example.test`,
            entrypoint: "Identity",
          },
        },
      });
      await publish(
        identitySourceId,
        identitySource("object").replace("env.RELAY.who()", "env.RELAY.who(null)"),
        "v1",
        {
          metadata: { ...metadata, web: true, entrypoints: ["default"] },
          capabilities: {
            RELAY: {
              organizationId: "widefleet",
              app: relayId,
              hostname: `${relayId}.apps.example.test`,
              entrypoint: "default",
            },
          },
        },
      );
      const response = await request("/identity/who?user=bob");
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await response.json()).toEqual({
        caller: { id: "bob", issuer: identityIssuer, subject: "bob", name: "Example User" },
        app: { id: relayId, origin: `https://${relayId}.apps.example.test` },
        marker: "private-field",
      });
    });
    it("names a missing entrypoint when the app starts and keeps other exported values", async () => {
      const metadata = snapshot(relayId, identityRelay).metadata;
      // A plain exported value next to the API keeps working, as before.
      await publish(identityTargetId, `${identityTarget}\nexport const VERSION = 1;\n`, "v1", {
        metadata: { ...metadata, entrypoints: ["Identity", "VERSION"] },
      });
      await publish(relayId, `export default {who(_arg,env,ctx){return env.FINAL.who();}};`, "v1", {
        metadata: { ...metadata, entrypoints: ["default"] },
        capabilities: {
          FINAL: {
            organizationId: "widefleet",
            app: identityTargetId,
            hostname: `${identityTargetId}.apps.example.test`,
            entrypoint: "Identity",
          },
        },
      });
      await publish(
        identitySourceId,
        identitySource("object").replace("env.RELAY.who()", "env.RELAY.who(null)"),
        "v1",
        {
          metadata: { ...metadata, web: true, entrypoints: ["default"] },
          capabilities: {
            RELAY: {
              organizationId: "widefleet",
              app: relayId,
              hostname: `${relayId}.apps.example.test`,
              entrypoint: "default",
            },
          },
        },
      );
      const response = await request("/identity/who?user=bob");
      expect(response.status, await response.clone().text()).toBe(200);

      // An entrypoint the main module has no value for, such as a renamed class that the entry
      // still re-exports, fails the start with its name.
      await publish(identityTargetId, identityTarget, "v1", {
        metadata: { ...metadata, entrypoints: ["Identity", "Notes"] },
      });
      const missing = await request("/identity/who?user=bob");

      expect(missing.status).not.toBe(200);
      expect(await missing.text()).toContain('no value for the named export "Notes"');

      // The readiness check, which turns into the deployment's failure, names it too.
      const page = "export default {fetch(){return new Response('page');}};";
      await publish(identitySourceId, page, "v1", {
        metadata: { ...metadata, web: true, entrypoints: ["default", "Notes"] },
      });
      const ready = await request("/ready");

      expect(ready.status).toBe(422);
      expect(z.object({ error: z.string() }).parse(await ready.json()).error).toContain(
        'no value for the named export "Notes"',
      );
    });
    it("connects the person's account in a bound connector and returns to the calling app", async () => {
      const metadata = snapshot(connectorId, connector).metadata;
      const connectorHost = `${connectorId}.apps.example.test`;
      const sourceHost = `${identitySourceId}.apps.example.test`;
      await publish(connectorId, connector, "v1", {
        metadata: { ...metadata, web: true, entrypoints: ["default", "UserConnection"] },
      });
      await publish(identitySourceId, connectorCaller, "v1", {
        metadata: { ...metadata, web: true, entrypoints: ["default"] },
        capabilities: {
          CRM: {
            organizationId: "widefleet",
            app: connectorId,
            hostname: connectorHost,
            entrypoint: "default",
          },
          // A grant on the private entrypoint, as the control plane no longer issues one.
          ACCOUNT: {
            organizationId: "widefleet",
            app: connectorId,
            hostname: connectorHost,
            entrypoint: "UserConnection",
          },
        },
      });

      const open = (
        path: string,
        init: { method?: string; headers?: Record<string, string> } = {},
      ) =>
        (harness ? harness.fetch : fetch)(`${origin}/identity${path}`, {
          redirect: "manual",
          ...init,
        });

      const lookup = async (query = "") =>
        z
          .object({ status: z.string(), connectUrl: z.string(), data: z.unknown() })
          .parse(await (await open(`/link?user=bob${query}`)).json());

      // Where the connector links to its own page, the app gets its own link instead.
      const asked = await lookup();
      const link = asked.connectUrl;
      expect(asked).toEqual({
        status: "connection_required",
        connectUrl: `https://${sourceHost}/.widefleet/connect/CRM`,
        data: { connectUrl: `https://${connectorHost}` },
      });
      expect((await lookup("&status=setup_required")).connectUrl).toBe(link);
      expect(
        (await lookup(`&url=${encodeURIComponent(`https://${connectorHost}/settings`)}`))
          .connectUrl,
      ).toBe(link);
      // A link another connector returned passes through.
      expect((await lookup("&url=https%3A%2F%2Fother.example.test")).connectUrl).toBe(
        "https://other.example.test",
      );

      const from = (page: string) => ({ headers: { referer: `https://${sourceHost}${page}` } });
      const started = await open(`${new URL(link).pathname}?user=bob`, from("/orders?id=7#notes"));
      expect(started.status, await started.clone().text()).toBe(303);
      expect(started.headers.get("cache-control")).toBe("no-store");
      expect(started.headers.get("referrer-policy")).toBe("no-referrer");
      const launch = new URL(started.headers.get("location") ?? "");
      expect(launch.origin).toBe(`https://${connectorHost}`);
      // The person returns to the page they came from.
      expect(launch.searchParams.get("completion")).toBe(`https://${sourceHost}/orders?id=7`);
      expect(launch.searchParams.get("caller")).toBe("bob");

      const landed = await open(
        `${launch.pathname}${launch.search}&user=bob&host=${connectorHost}`,
      );

      expect(await landed.text()).toBe("connector page /connect/start");

      const status = async (
        path: string,
        init?: { method?: string; headers?: Record<string, string> },
      ) => {
        const response = await open(path, init);

        return { status: response.status, text: await response.text() };
      };

      const back = async (path: string, init?: { headers?: Record<string, string> }) => {
        const response = await open(path, init);
        expect(response.status, await response.clone().text()).toBe(303);

        return response.headers.get("location");
      };

      const completion = async (init?: { headers?: Record<string, string> }) =>
        new URL((await back("/.widefleet/connect/CRM?user=bob", init)) ?? "").searchParams.get(
          "completion",
        );

      // Another site, a page that browsers read differently or no referrer leads to the start
      // page, and an earlier reason is dropped.
      for (const referer of [
        "https://other.example.test/orders",
        `https://${sourceHost}//other.example.test/`,
        "not a url",
      ])
        expect(await completion({ headers: { referer } }), referer).toBe(`https://${sourceHost}/`);
      expect(await completion()).toBe(`https://${sourceHost}/`);
      expect(await completion(from("/orders?id=7&connectionError=failed"))).toBe(
        `https://${sourceHost}/orders?id=7`,
      );

      // When connecting cannot start, the person returns to the app with the reason.
      expect(await back("/.widefleet/connect/MISSING?user=bob", from("/orders?id=7"))).toBe(
        `https://${sourceHost}/orders?id=7&connectionError=failed`,
      );
      // The connector's error stays out of the address.
      expect(await back("/.widefleet/connect/CRM?user=bob", from("/broken"))).toBe(
        `https://${sourceHost}/broken?connectionError=failed`,
      );

      // The connector's own groups apply, and a request cannot claim groups itself.
      const restricted = await request("/mcp-setup", {
        hostname: connectorHost,
        appId: connectorId,
        access: appAccessSnapshot.parse({ revision: 2, groups: ["staff"] }),
      });

      expect(restricted.status, await restricted.text()).toBe(200);
      expect(
        await back("/.widefleet/connect/CRM?user=bob", {
          headers: { "x-auth-request-groups": "staff" },
        }),
      ).toBe(`https://${sourceHost}/?connectionError=access`);

      const opened = await request("/mcp-setup", {
        hostname: connectorHost,
        appId: connectorId,
        access: appAccessSnapshot.parse({ revision: 3, groups: [] }),
      });

      expect(opened.status, await opened.text()).toBe(200);

      // Only Widefleet manages the person's connection, even with an earlier grant.
      expect(await status("/disconnect?user=bob")).toEqual({
        status: 409,
        text: "App service entrypoint is not available",
      });
      // Other app routes are unchanged.
      expect(await status("/.widefleet?user=bob")).toEqual({
        status: 200,
        text: "app page /.widefleet",
      });

      // An app without a personal connection keeps its own link, which no connect link could serve.
      await publish(connectorId, connector, "v2", {
        metadata: { ...metadata, web: true, entrypoints: ["default"] },
      });
      expect((await lookup()).connectUrl).toBe(`https://${connectorHost}`);
    });
    it("keeps generated helper names and JavaScript keywords available as service exports", async () => {
      const names = ["app", "workers", "callerEntrypoint", "App_Reader", "class"];

      const code = `import {WorkerEntrypoint} from 'cloudflare:workers';
        class Reader extends WorkerEntrypoint {read(){return this.env.WIDEFLEET_ORIGIN;}}
        export {${names.map((name) => `Reader as ${name}`).join(",")}};`;

      const target = await publish(identityTargetId, code, "v1", {
        origin: `https://${identityTargetId}.apps.example.test:25453`,
        metadata: { ...snapshot(identityTargetId, code).metadata, entrypoints: names },
      });

      const bindings = names.map(
        (entrypoint, index) =>
          [
            `SERVICE_${index}`,
            {
              app: target.appId,
              hostname: target.hostname,
              organizationId: "widefleet",
              entrypoint,
            },
          ] as const,
      );

      const reader = `import {WorkerEntrypoint} from 'cloudflare:workers'; export default class extends WorkerEntrypoint {async read(){return Promise.all(${JSON.stringify(bindings.map(([name]) => name))}.map(name=>this.env[name].read()));}}`;
      await publish(sourceId, reader, "v1", { capabilities: Object.fromEntries(bindings) });
      const response = await request("/read");
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await response.json()).toEqual(names.map(() => target.origin));
    });

    it("loads helper function exports alongside HTTP and inherited service entrypoints", async () => {
      const code = `import {WorkerEntrypoint} from 'cloudflare:workers';
        export async function asyncHelper(){return 'async';}
        export const arrowHelper=()=> 'arrow';
        export function syncHelper(){return 'sync';}
        class Base extends WorkerEntrypoint {
          async read(){return [await asyncHelper(),arrowHelper(),syncHelper()];}
        }
        export class Reader extends Base {}
        export default {async fetch(request,env,ctx){return Response.json({values:[await asyncHelper(),arrowHelper(),syncHelper()],caller:ctx.props.caller});}};`;

      const app = await publish(identitySourceId, code, "v1", {
        metadata: {
          ...snapshot(identitySourceId, code).metadata,
          web: true,
          entrypoints: ["Reader", "arrowHelper", "asyncHelper", "default", "syncHelper"],
        },
      });

      const ready = await request("/ready");
      expect(ready.status, await ready.clone().text()).toBe(200);
      expect(await ready.json()).toMatchObject({ deploymentId: app.deploymentId });

      const response = await request("/identity/helpers");
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await response.json()).toEqual({
        values: ["async", "arrow", "sync"],
        caller: {
          id: "pairwise-subject",
          issuer: identityIssuer,
          subject: "pairwise-subject",
          name: "Example User",
        },
      });

      await publish(sourceId, source, "v1", {
        capabilities: {
          TARGET: {
            app: app.appId,
            hostname: app.hostname,
            organizationId: "widefleet",
            entrypoint: "Reader",
          },
        },
      });
      const rpc = await request("/read");
      expect(rpc.status, await rpc.clone().text()).toBe(200);
      expect(await rpc.json()).toEqual(["async", "arrow", "sync"]);
    });

    it("serves static assets and returns 404 for missing assets without a default handler", async () => {
      const code = "export {};";
      const content = "Static app";
      await publish(
        identitySourceId,
        code,
        "v1",
        {
          metadata: { ...snapshot(identitySourceId, code).metadata, web: true, entrypoints: [] },
          manifest: {
            "/present.txt": {
              hash: hashAsset("present.txt", Buffer.from(content)),
              size: Buffer.byteLength(content),
            },
          },
        },
        { "/present.txt": content },
      );
      expect((await request("/ready")).status).toBe(200);
      const present = await request("/identity/present.txt");
      expect(present.status).toBe(200);
      expect(await present.text()).toBe(content);

      for (const method of ["GET", "HEAD", "POST"]) {
        const missing = await (harness ? harness.fetch : fetch)(`${origin}/identity/missing.txt`, {
          method,
        });

        expect(missing.status, `${method}: ${await missing.text()}`).toBe(404);
      }
    });
  },
);

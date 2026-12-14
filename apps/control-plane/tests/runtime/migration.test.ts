import {
  CreateBucketCommand,
  GetObjectCommand,
  DeleteBucketCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { runtimeIdentity } from "../runtime-identity.ts";

const execute = promisify(execFile);

const root = fileURLToPath(new URL("../../../../", import.meta.url));

const port = async () => {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = z.object({ port: z.number() }).parse(server.address());
  server.close();
  await once(server, "close");

  return address.port;
};

const source = `export default {async fetch(req,env){
  const path=new URL(req.url).pathname
  if(path==='/init'){
    await env.DB.prepare('CREATE TABLE entries (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL)').run()
    await env.DB.prepare("INSERT INTO entries VALUES(10,'celld'),(81,'deleted')").run()
    await env.DB.prepare("DELETE FROM entries WHERE id=81").run()
    await env.DB.prepare('CREATE TABLE d1_migrations (name TEXT UNIQUE)').run()
    await env.DB.prepare("INSERT INTO d1_migrations(name) VALUES('0001_entries.sql')").run()
    await env.DB.prepare("CREATE TABLE _litestream_orders(body TEXT, attachment BLOB)").run()
    await env.DB.prepare("INSERT INTO _litestream_orders VALUES(?, zeroblob(600000))").bind('x'.repeat(50000)).run()
    await env.DB.prepare("CREATE VIRTUAL TABLE docs USING fts5(body)").run()
    await env.DB.prepare("INSERT INTO docs(rowid,body) VALUES(7,'find this document')").run()
    await env.KV.put('short','temporary',{expirationTtl:60})
    await env.KV.put('large',new Uint8Array(1100000).fill(141),{metadata:{tag:'large'},expirationTtl:3600})
    await env.FILES.put('Grüße//100%/猫.txt',new Uint8Array([0,255,42]),{customMetadata:{Tag:'Grüße'}})
    await env.FILES.put('a/b','one',{customMetadata:{label:'first'}})
    await env.FILES.put('a//b','two')
    await env.FILES.put('a/!/b','three')
  }
  if(path==='/short')return Response.json(await env.KV.get('short'))
  if(path==='/append')await env.DB.prepare("INSERT INTO entries(value) VALUES('workerd')").run()
  const file=await env.FILES.get('Grüße//100%/猫.txt')
  const large=await env.KV.getWithMetadata('large','arrayBuffer')
  return Response.json({
    rows:(await env.DB.prepare('SELECT * FROM entries ORDER BY id').all()).results,
    order:await env.DB.prepare("SELECT length(body) AS chars,length(attachment) AS bytes FROM _litestream_orders").first(),
    matches:(await env.DB.prepare("SELECT rowid FROM docs WHERE docs MATCH 'document'").all()).results,
    label:(await env.FILES.head('a/b')).customMetadata.label,
    migrations:(await env.DB.prepare('SELECT name FROM d1_migrations').all()).results,
    secret:await env.WIDEFLEET_SECRETS.get('TEST_VALUE'),
    keys:(await env.FILES.list({prefix:'a/'})).objects.map(o=>o.key),
    bytes:Array.from(new Uint8Array(await file.arrayBuffer())),tag:file.customMetadata.Tag,
    size:large.value.byteLength,hash:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',large.value))),
    metadata:large.metadata,expiration:(await env.KV.list({prefix:'large'})).keys[0].expiration
  })
}}`;

it.runIf(process.env["RUN_MIGRATION_TESTS"] === "1")(
  "migrates a stopped celld deployment through RustFS and boots workerd from the bucket",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "wf-import-"));
    const bucket = "migration-" + randomUUID();
    const endpoint = "http://127.0.0.1:25400";
    const credentials = { accessKeyId: "local-tests", secretAccessKey: "local-tests-only" };
    const s3 = new S3Client({ endpoint, region: "us-east-1", credentials, forcePathStyle: true });
    const prefix = "organizations/widefleet/";

    const put = (key: string, Body: string) =>
      s3.send(new PutObjectCommand({ Bucket: bucket, Key: prefix + key, Body }));

    const list = async () =>
      (await s3.send(new ListObjectsV2Command({ Bucket: bucket }))).Contents ?? [];

    const original = async () =>
      (await list())
        .filter((item) => !item.Key?.startsWith(prefix + "workerd/"))
        .map((item) => [item.Key, item.ETag]);

    const token = randomBytes(32).toString("hex");

    const ring = JSON.stringify({
      keys: [{ kty: "oct", kid: "12345678", k: randomBytes(32).toString("base64url") }],
    });

    const hostname = "fixture.apps.example.test";
    const appId = randomUUID();

    const resource = (kind: string) =>
      "r" + createHash("sha256").update(`${appId}/${kind}/fixture`).digest("hex").slice(0, 40);

    const db = resource("d1");
    const files = resource("r2");
    const kv = resource("kv");
    const identity = await runtimeIdentity();
    const hash = createHash("sha256").update(source).digest("hex");

    const app = {
      appId,
      secretRevision: 1,
      version: randomUUID(),
      deploymentId: randomUUID(),
      id: randomUUID(),
      hostname,
      organizationId: "widefleet",
      network: { revision: 1, policy: { backend: [], browser: [] } },
      metadata: {
        crons: [],
        queue_consumers: [],
        main_module: "app.js",
        compatibility_date: "2026-10-01",
        compatibility_flags: [],
        assets: { binding: "ASSETS", upload_session: randomUUID() },
        bindings: [
          { type: "d1", name: "DB", database_name: "fixture" },
          { type: "r2_bucket", name: "FILES", bucket_name: "fixture" },
          { type: "kv_namespace", name: "KV", id: "fixture" },
        ],
      },
      modules: [{ name: "app.js", type: "esm", sha256: hash, size: Buffer.byteLength(source) }],
      nativeBindings: { DB: "B_" + db, FILES: "B_" + files, KV: "B_" + kv },
      manifest: {},
    };

    const celld = join(root, ".tools/celld");
    const runtime = join(root, "target/debug/platform-runtime");
    const old = join(directory, "source");
    const listen = await port();
    const address = "127.0.0.1:" + String(listen);

    const env = {
      PATH: process.env["PATH"],
      AWS_ACCESS_KEY_ID: credentials.accessKeyId,
      AWS_SECRET_ACCESS_KEY: credentials.secretAccessKey,
      AWS_REGION: "us-east-1",
      AWS_ENDPOINT_URL: endpoint,
      CELLD_WATCH: join(old, "cache"),
      FLEET_S3_ENDPOINT: endpoint,
      FLEET_S3_BUCKET: bucket,
      FLEET_S3_ACCESS_KEY_ID: credentials.accessKeyId,
      FLEET_S3_SECRET_ACCESS_KEY: credentials.secretAccessKey,
      WORKERD_BINARY: join(root, ".tools/workerd"),
      PLATFORM_RUNTIME_CONFIGURATION: join(directory, "installation.json"),
      PLATFORM_RUNTIME_RELEASE: join(root, "packages/app-runtime/dist/release.json"),
    };

    const args = [
      "--state",
      join(directory, "state"),
      "--listen",
      address,
      "--cluster-addr",
      "127.0.0.1:0",
    ];

    const legacy = [
      "--bucket",
      "s3://" + bucket + "/organizations/widefleet",
      "--endpoint",
      endpoint,
      "--region",
      "us-east-1",
    ];

    let child: ReturnType<typeof spawn> | undefined;

    const stop = async () => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    };

    const call = async (path: string, method = "GET", body?: string) => {
      const res = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
        const req = request(
          {
            hostname: "127.0.0.1",
            port: listen,
            path,
            method,
            agent: false,
            signal: AbortSignal.timeout(10000),
            headers: {
              host: hostname,
              "x-forwarded-proto": "https",
              "content-type": "application/json",
              ...(path.startsWith("/.well-known")
                ? { authorization: "Bearer " + token }
                : { cookie: identity.cookie }),
            },
          },
          resolve,
        );

        req.on("error", reject);
        req.end(body);
      });

      let text = "";
      res.setEncoding("utf8");

      for await (const part of res) text += String(part);
      expect(res.statusCode, text).toBe(method === "PUT" ? 204 : 200);

      return text;
    };

    const ready = () =>
      vi.waitFor(() => call("/.well-known/widefleet/runtime"), { timeout: 20000, interval: 200 });

    await s3.send(new CreateBucketCommand({ Bucket: bucket }));

    try {
      await mkdir(old);
      await writeFile(
        env.PLATFORM_RUNTIME_CONFIGURATION,
        JSON.stringify({ organizationId: "widefleet", controlToken: token }),
      );
      await copyFile(join(root, "packages/app-runtime/dist/loader.js"), join(old, "loader.js"));
      await writeFile(
        join(old, "wrangler.json"),
        JSON.stringify({
          name: "widefleet",
          main: "loader.js",
          no_bundle: true,
          compatibility_date: "2026-10-01",
          compatibility_flags: ["nodejs_compat"],
          vars: {
            WIDEFLEET_CONTROL_TOKEN: token,
            WIDEFLEET_SECRETS_KEYS: ring,
            WIDEFLEET_MANAGEMENT_HTTP: "true",
            WIDEFLEET_CONFIGURATION: '{"crons":{},"queues":{}}',
          },
          triggers: { crons: ["0 0 31 2 *"] },
          worker_loaders: [{ binding: "WIDEFLEET_LOADER" }],
          d1_databases: [{ binding: app.nativeBindings.DB, database_id: db, database_name: db }],
          r2_buckets: [
            { binding: "WIDEFLEET_PACKAGES", bucket_name: "widefleet-packages" },
            { binding: app.nativeBindings.FILES, bucket_name: files },
          ],
          kv_namespaces: [
            { binding: "AUTH_CONFIG", id: "widefleet-auth" },
            { binding: "USER_PICTURES", id: "widefleet-user-pictures" },
            { binding: app.nativeBindings.KV, id: kv },
          ],
        }),
      );
      await put("control-token", token);
      await put("app-secrets-keyring.json", ring);
      const packages = "r2/widefleet-packages/";
      await put(packages + "apps/" + appId + "/modules/" + hash, source);
      await put(packages + "versions/" + appId + "/" + app.version + ".json", JSON.stringify(app));
      await put(packages + "hosts/" + hostname + ".json", JSON.stringify(app));
      await execute(celld, ["deploy", old, ...legacy], { env });
      const internal = "127.0.0.1:" + String(await port());
      child = spawn(
        celld,
        [
          ...legacy,
          "--listen",
          address,
          "--internal-listen",
          internal,
          "--advertise",
          internal,
          "--trust-forwarded-headers",
        ],
        { env, stdio: "ignore" },
      );
      await ready();
      await call(
        "/.well-known/widefleet/auth/organizations/widefleet/configuration",
        "PUT",
        JSON.stringify(identity.configuration),
      );
      await call(
        "/.well-known/widefleet/auth/apps/" + hostname,
        "PUT",
        JSON.stringify({
          organizationId: "widefleet",
          appId,
          access: { revision: 1, groups: [] },
        }),
      );
      await call(
        "/.well-known/widefleet/app-secrets",
        "POST",
        JSON.stringify({
          appId,
          revision: 1,
          values: { TEST_VALUE: "synthetic" },
        }),
      );
      const before = await call("/init");
      expect(JSON.parse(before)).toMatchObject({
        secret: "synthetic",
        size: 1100000,
        order: { chars: 50000, bytes: 600000 },
        matches: [{ rowid: 7 }],
        label: "first",
        keys: ["a/!/b", "a//b", "a/b"],
        bytes: [0, 255, 42],
      });
      expect(await call("/short")).toBe('"temporary"');
      await expect(execute(runtime, [...args, "migrate"], { env })).rejects.toThrow("Stop celld");
      await stop();
      await rm(old, { recursive: true });
      const host = packages + "hosts/" + hostname + ".json";

      for (const events of [
        { crons: ["0 8 * * *"] },
        { bindings: [{ type: "queue", name: "JOBS", queue: "jobs" }] },
        { queue_consumers: [{ queue: "jobs" }] },
      ]) {
        await put(host, JSON.stringify({ ...app, metadata: { ...app.metadata, ...events } }));
        await vi.waitFor(
          async () => {
            await expect(execute(runtime, [...args, "migrate"], { env })).rejects.toThrow(
              "redeploy on celld before migrating",
            );
          },
          { timeout: 45000, interval: 1000 },
        );
      }

      await put(host, JSON.stringify(app));

      // celld uses an underscore on Azure Blob Storage. Invalid metadata
      // forces the R2 copy to fail after D1 and KV have already been written.
      const writeEnvelope = (envelope: string) =>
        s3.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: prefix + "r2/" + files + "/a/b",
            Body: "one",
            Metadata: { celld_r2: envelope },
          }),
        );

      await writeEnvelope("invalid");
      const originalBeforeFailure = await original();
      await expect(execute(runtime, [...args, "migrate"], { env })).rejects.toThrow(
        "Invalid celld R2 metadata",
      );
      expect(await original()).toEqual(originalBeforeFailure);
      expect((await list()).some((item) => item.Key?.startsWith(prefix + "workerd/"))).toBe(false);
      await writeEnvelope(JSON.stringify({ custom: { label: "first" } }));
      const snapshot = await original();
      await expect(execute(runtime, args, { env, timeout: 5000 })).rejects.toThrow(
        "Existing celld storage",
      );
      await execute(runtime, [...args, "migrate"], { env });
      await expect(execute(runtime, [...args, "migrate"], { env })).rejects.toThrow(
        "already exists",
      );

      const pointer = await s3.send(
        new GetObjectCommand({ Bucket: bucket, Key: prefix + "workerd/current.json" }),
      );

      const installed = z.string().parse(await pointer.Body?.transformToString());
      expect(JSON.parse(installed)).toMatchObject({
        config: {
          r2_buckets: [{ binding: "WIDEFLEET_PACKAGES", bucket_name: "widefleet-packages" }],
          kv_namespaces: [
            { binding: "AUTH_CONFIG", id: "widefleet-auth" },
            { binding: "USER_PICTURES", id: "widefleet-user-pictures" },
          ],
        },
      });

      for (const id of [db, kv, files]) expect(installed).not.toContain(id);

      child = spawn(runtime, args, { env, stdio: "inherit" });
      await ready();
      expect(await call("/short")).toBe("null");
      expect(await call("/")).toBe(before);
      const after = await call("/append");
      expect(JSON.parse(after)).toMatchObject({
        rows: [
          { id: 10, value: "celld" },
          { id: 82, value: "workerd" },
        ],
      });
      await stop();
      await rm(join(directory, "state"), { recursive: true });
      child = spawn(runtime, args, { env, stdio: "inherit" });
      await ready();
      expect(await call("/")).toBe(after);
      expect(await original()).toEqual(snapshot);
    } finally {
      await stop();
      const Objects = (await list()).map(({ Key }) => ({ Key }));

      if (Objects.length)
        await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects } }));
      await s3.send(new DeleteBucketCommand({ Bucket: bucket }));
      s3.destroy();
      await rm(directory, { recursive: true, force: true });
    }
  },
  120000,
);

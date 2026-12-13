import { WorkerEntrypoint } from "cloudflare:workers";
import * as z from "zod";
import type { BindingProperties, Json, ParentEnvironment } from "./types.ts";
import { nativeBinding } from "./native-binding.ts";
import { runtimeExtension } from "#runtime-extension";
import type { KeyValueObservation, WorkerIdentity } from "./runtime-extension.ts";
import { observeSession } from "./d1-observation.ts";

const statement = z.object({
  sql: z.string(),
  parameters: z.array(
    z.union([z.string(), z.number(), z.null(), z.array(z.number().int().min(0).max(255))]),
  ),
});

export type StatementInput = z.infer<typeof statement>;

const databaseRequest = z.discriminatedUnion("method", [
  z.object({ method: z.literal("all"), statement }),
  z.object({ method: z.literal("first"), statement, column: z.string().optional() }),
  z.object({ method: z.literal("raw"), statement, columnNames: z.boolean() }),
  z.object({ method: z.literal("batch"), statements: z.array(statement) }),
  z.object({ method: z.literal("exec"), sql: z.string() }),
]);

export type DatabaseRequest = z.infer<typeof databaseRequest>;

// Native exec runs on a primary-only session that Cloudflare keeps private, where
// no usage can be measured. Like it, this treats each line as one statement, and
// runs them as one batch, which also rolls back together when a statement fails.
const exec = async (session: D1DatabaseSession, sql: string): Promise<D1ExecResult> => {
  const lines = sql.trim().split("\n");

  try {
    const results = await session.batch(lines.map((line) => session.prepare(line)));

    return {
      count: results.length,
      duration: results.reduce((total, result) => total + result.meta.duration, 0),
    };
  } catch (cause) {
    if (!(cause instanceof Error)) throw cause;
    // D1 keeps its unprefixed message in the cause.
    const message = cause.cause instanceof Error ? cause.cause.message : cause.message;

    // Native exec reports the first line, whichever statement failed.
    throw new Error(`D1_EXEC_ERROR: Error in line 1: ${lines[0]}: ${message}`, {
      cause: new Error(message),
    });
  }
};

export class Database extends WorkerEntrypoint<
  ParentEnvironment,
  BindingProperties & { binding: string; identity: WorkerIdentity }
> {
  async query(input: DatabaseRequest, bookmark?: string) {
    const request = databaseRequest.parse(input);
    const nativeDatabase = nativeBinding(this.env, this.ctx.props.name, "d1");
    const observe = runtimeExtension.database;

    const session = nativeDatabase.withSession(bookmark);

    const observation = observe
      ? observeSession(session, this.ctx, (event) =>
          observe(
            { ...event, binding: this.ctx.props.binding, operation: request.method },
            this.ctx.props.identity,
            (name, schema) => schema.parse(this.env[name]),
          ),
        )
      : undefined;

    const prepare = (input: StatementInput) => session.prepare(input.sql).bind(...input.parameters);

    const execute = async () => {
      switch (request.method) {
        case "all":
          return prepare(request.statement).all<Record<string, Json>>();
        case "first":
          return request.column === undefined
            ? prepare(request.statement).first<Record<string, Json>>()
            : prepare(request.statement).first<Json>(request.column);
        case "raw":
          return request.columnNames
            ? prepare(request.statement).raw<Json[]>({ columnNames: true })
            : prepare(request.statement).raw<Json[]>();
        case "batch":
          return session.batch<Record<string, Json>>(request.statements.map(prepare));
        case "exec":
          return exec(session, request.sql);
      }
    };

    const result = await execute();

    observation?.complete();

    return { result, bookmark: session.getBookmark() };
  }
}

const keyValueOperation = z.discriminatedUnion("method", [
  z.strictObject({ method: z.literal("get"), key: z.string(), cacheTtl: z.number().optional() }),
  z.strictObject({
    method: z.literal("put"),
    key: z.string(),
    options: z
      .strictObject({
        expiration: z.number().optional(),
        expirationTtl: z.number().optional(),
        metadata: z.json().optional(),
      })
      .optional(),
  }),
]);

export type KeyValueOperation = z.infer<typeof keyValueOperation>;

export class KeyValue extends WorkerEntrypoint<
  ParentEnvironment,
  BindingProperties & { binding: string; identity: WorkerIdentity }
> {
  async #observe<Value>(
    operation: KeyValueObservation["operation"],
    count: number,
    execute: () => Promise<Value>,
  ) {
    const observe = runtimeExtension.keyValue;

    if (!observe) return execute();

    const timestamp = Date.now();
    let outcome: KeyValueObservation["outcome"] = "error";

    try {
      const result = await execute();
      outcome = "ok";

      return result;
    } finally {
      // Do not await delivery or replace the KV result on rejection. Synchronous
      // callback work still runs in this worker before the caller resumes.
      this.ctx.waitUntil(
        Promise.resolve().then(() =>
          observe(
            { timestamp, binding: this.ctx.props.binding, operation, count, outcome },
            this.ctx.props.identity,
            (name, schema) => schema.parse(this.env[name]),
          ),
        ),
      );
    }
  }

  override async fetch(request: Request) {
    try {
      const input = keyValueOperation.parse(
        JSON.parse(decodeURIComponent(request.headers.get("x-widefleet-kv") ?? "null")),
      );

      const namespace = nativeBinding(this.env, this.ctx.props.name, "kv_namespace");

      if (input.method === "put") {
        const options: KVNamespacePutOptions = {};

        if (input.options?.expiration !== undefined) options.expiration = input.options.expiration;

        if (input.options?.expirationTtl !== undefined)
          options.expirationTtl = input.options.expirationTtl;

        if (input.options?.metadata !== undefined) options.metadata = input.options.metadata;
        // Native KV applies its value-size bound while consuming the body.
        // A complete buffer in the calling app would bypass that early check.
        await this.#observe("write", 1, () =>
          namespace.put(input.key, request.body ?? new Uint8Array(), options),
        );

        return new Response(null, { status: 204 });
      }

      const options: KVNamespaceGetOptions<"stream"> = { type: "stream" };

      if (input.cacheTtl !== undefined) options.cacheTtl = input.cacheTtl;

      const result = await this.#observe("read", 1, () =>
        namespace.getWithMetadata<Json>(input.key, options),
      );

      return new Response(result.value, {
        status: result.value === null ? 404 : 200,
        headers: {
          "x-widefleet-kv": encodeURIComponent(
            JSON.stringify({ metadata: result.metadata, cacheStatus: result.cacheStatus }),
          ),
        },
      });
    } catch (cause) {
      return Response.json({ error: String(cause) }, { status: 400 });
    }
  }
  async getMany(keys: string[], cacheTtl?: number) {
    const options: KVNamespaceGetOptions<"text"> = { type: "text" };

    if (cacheTtl !== undefined) options.cacheTtl = cacheTtl;

    const namespace = nativeBinding(this.env, this.ctx.props.name, "kv_namespace");

    return this.#observe("read", keys.length, async () => {
      const results = await namespace.getWithMetadata<Json>(keys, options);

      // A bulk miss can be a bare null. Some native implementations also
      // omit keys such as "__proto__" when building the response object.
      return Promise.all(
        [...new Set(keys)].map(async (key) => {
          const entry = results.has(key)
            ? results.get(key)
            : await namespace.getWithMetadata<Json>(key, options);

          return [key, entry ?? { value: null, metadata: null, cacheStatus: null }] as const;
        }),
      );
    });
  }
  list(options?: KVNamespaceListOptions) {
    return this.#observe("list", 1, () =>
      nativeBinding(this.env, this.ctx.props.name, "kv_namespace").list<Json>(options),
    );
  }
  delete(key: string) {
    return this.#observe("delete", 1, () =>
      nativeBinding(this.env, this.ctx.props.name, "kv_namespace").delete(key),
    );
  }
}

export class Producer extends WorkerEntrypoint<ParentEnvironment, BindingProperties> {
  send(body: Json | ArrayBuffer, options?: QueueSendOptions) {
    return nativeBinding(this.env, this.ctx.props.name, "queue").send(body, options);
  }
  sendBatch(
    messages: Iterable<MessageSendRequest<Json | ArrayBuffer>>,
    options?: QueueSendBatchOptions,
  ) {
    return nativeBinding(this.env, this.ctx.props.name, "queue").sendBatch(messages, options);
  }
}

import createDatabase from "cloudflare-internal:d1-api";

const database = /** @type {import("./services").DatabaseFactory} */ (createDatabase);

// This wrapped binding is private to the loader. Apps only receive the
// existing Database, KeyValue and Objects entrypoints bound to one resource.
/** @param {import("./services").Storage} bindings */
export default ({ db, kv, objects }) =>
  /**
   * @param {string} kind
   * @param {string} id
   */
  (kind, id) => {
    if (!/^r[0-9a-f]{40}$/.test(id)) throw new Error("Invalid storage ID");

    switch (kind) {
      case "d1":
        return database({
          fetcher: {
            fetch(url, init) {
              const request = new Request(url, init);
              request.headers.set("x-database", id);

              return db.fetch(request);
            },
            query: (query) => db.routedQuery(id, query),
          },
        });
      case "kv_namespace":
        return namespace(kv, id);
      case "r2_bucket":
        return bucket(objects, id + "/");
      default:
        throw new Error("Unknown storage kind");
    }
  };

/**
 * @param {import("@cloudflare/workers-types").R2Bucket} objects
 * @param {string} prefix
 * @returns {import("./services").AppBucket}
 */
function bucket(objects, prefix) {
  return {
    get: (key, options) => objects.get(prefix + key, options),
    head: (key) => objects.head(prefix + key),
    put: (key, value, options) => objects.put(prefix + key, value, options),
    delete(keys) {
      if (!Array.isArray(keys)) return objects.delete(prefix + keys);

      if (keys.length === 0) return Promise.resolve();

      return objects.delete(keys.map((key) => prefix + key));
    },
    async createMultipartUpload(key, options) {
      const { uploadId } = await objects.createMultipartUpload(prefix + key, options);

      return { key, uploadId };
    },
    resumeMultipartUpload: (key, uploadId) => objects.resumeMultipartUpload(prefix + key, uploadId),
    list: (options) => objects.list({ ...options, prefix: prefix + (options?.prefix ?? "") }),
  };
}

// Use the bundled KV worker's HTTP interface. Keep the namespace out of
// the key so apps retain the full 512 bytes, including for bulk reads.
/**
 * @param {import("./services").Storage["kv"]} service
 * @param {string} id
 */
function namespace(service, id) {
  /**
   * @param {string} path
   * @param {string} method
   * @param {Record<string, string | number | undefined>} params
   * @param {BodyInit} [body]
   * @param {unknown} [metadata]
   */
  async function send(path, method, params, body, metadata) {
    const url = new URL("http://kv/" + path);

    for (const [name, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }

    const headers = new Headers({ "x-namespace": id });

    if (metadata !== undefined) headers.set("CF-KV-Metadata", JSON.stringify(metadata));
    const response = await service.fetch(url, { method, headers, body });

    if (!response.ok && !(method === "GET" && path && response.status === 404))
      throw new Error(`KV ${method} failed (${response.status}): ${await response.text()}`);

    return response;
  }

  /** @param {string} key */
  function encode(key) {
    if (!key || key === "." || key === ".." || new TextEncoder().encode(key).length > 512)
      throw new Error("Invalid KV key");

    return encodeURIComponent(key);
  }

  return {
    /**
     * @param {string|string[]} key
     * @param {{type: "text"|"stream", cacheTtl?: number}} options
     */
    async getWithMetadata(key, options) {
      if (Array.isArray(key)) {
        const body = JSON.stringify({
          keys: key,
          type: "text",
          withMetadata: true,
          cacheTtl: options.cacheTtl,
        });

        const response = await send("bulk/get", "POST", {}, body);

        return new Map(
          Object.entries(/** @type {Record<string, unknown>} */ (await response.json())),
        );
      }

      const response = await send(encode(key), "GET", { cache_ttl: options.cacheTtl });

      return {
        value:
          response.status === 404
            ? null
            : options.type === "stream"
              ? response.body
              : await response.text(),
        metadata: /** @type {unknown} */ (
          JSON.parse(response.headers.get("CF-KV-Metadata") ?? "null")
        ),
        cacheStatus: response.headers.get("CF-Cache-Status"),
      };
    },
    /**
     * @param {string} key
     * @param {BodyInit} value
     * @param {import("@cloudflare/workers-types").KVNamespacePutOptions} options
     */
    async put(key, value, options) {
      const params = { expiration: options.expiration, expiration_ttl: options.expirationTtl };
      await send(encode(key), "PUT", params, value, options.metadata);
    },
    /** @param {string} key */
    async delete(key) {
      await send(encode(key), "DELETE", {});
    },
    /** @param {import("@cloudflare/workers-types").KVNamespaceListOptions} options */
    async list(options = {}) {
      const response = await send("", "GET", {
        prefix: options.prefix,
        cursor: options.cursor,
        key_count_limit: options.limit,
      });

      const page = /** @type {{keys: {metadata?: string}[]}} */ (await response.json());

      return {
        ...page,
        keys: page.keys.map((key) =>
          key.metadata === undefined
            ? key
            : {
                ...key,
                metadata: /** @type {unknown} */ (JSON.parse(key.metadata)),
              },
        ),
      };
    },
  };
}

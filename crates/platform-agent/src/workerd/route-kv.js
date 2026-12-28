import bundled from "./kv.js";

export { KVNamespace } from "./kv.js";

const kv = /** @type {import("./services").NamespaceService} */ (bundled);

export default {
  /**
   * @param {Request} request
   * @param {Parameters<import("./services").NamespaceService["fetch"]>[1]} env
   * @param {{props: {namespace: string}}} ctx
   */
  async fetch(request, env, ctx) {
    if (ctx.props?.namespace) return kv.fetch(request, env, ctx);
    const namespace = request.headers.get("x-namespace");

    if (!namespace || !/^r[0-9a-f]{40}$/.test(namespace)) throw new Error("Invalid namespace");

    if (request.method === "PUT" && request.body) {
      // The service buffers the request before validating its size. Enforce
      // the native KV limit while it reads, on this side of the service call
      // so a stream error cannot look like the end of a shorter value.
      let remaining = 25 * 1024 * 1024;

      const body = request.body.pipeThrough(
        new TransformStream({
          transform(chunk, controller) {
            remaining -= chunk.byteLength;

            if (remaining < 0) throw new Error("KV value exceeds 25 MiB");
            controller.enqueue(chunk);
          },
        }),
      );

      const response = await kv.fetch(new Request(request, { method: "PUT", body }), env, {
        props: { namespace },
      });

      return remaining < 0 ? new Response("KV value exceeds 25 MiB", { status: 413 }) : response;
    }

    return kv.fetch(request, env, { props: { namespace } });
  },
};

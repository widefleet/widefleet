import bundled from "./kv.js";

export { KVNamespace } from "./kv.js";

const kv = /** @type {import("./services").NamespaceService} */ (bundled);

export default {
  /**
   * @param {Request} request
   * @param {Parameters<import("./services").NamespaceService["fetch"]>[1]} env
   * @param {{props: {namespace: string}}} ctx
   */
  fetch(request, env, ctx) {
    if (ctx.props?.namespace) return kv.fetch(request, env, ctx);
    const namespace = request.headers.get("x-namespace");

    if (!namespace || !/^r[0-9a-f]{40}$/.test(namespace)) throw new Error("Invalid namespace");

    return kv.fetch(request, env, { props: { namespace } });
  },
};

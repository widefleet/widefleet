// RustFS rejects empty path segments. Prefix every app key segment so even
// "a/b", "a//b" and "a/!/b" remain distinct and sort in the same order.
// The agent reads and publishes Widefleet packages directly in the bucket.
/** @param {string} key */
function encode(key) {
  if (key.startsWith("widefleet-packages/")) return key;

  return key.replaceAll("/", "/!");
}

/** @param {string} key */
const decode = (key) => (key.startsWith("widefleet-packages/") ? key : key.replaceAll("/!", "/"));

export default {
  /**
   * @param {Request} req
   * @param {{RAW: {fetch(request:Request):Promise<Response>}}} env
   */
  async fetch(req, env) {
    const u = new URL(req.url);
    const list = u.searchParams.has("list");

    if (list) {
      for (const field of ["prefix", "start-after"]) {
        const value = u.searchParams.get(field);

        if (value !== null) u.searchParams.set(field, encode(value));
      }
    } else {
      u.pathname = "/" + encodeURIComponent(encode(decodeURIComponent(u.pathname.slice(1))));
    }

    const r = await env.RAW.fetch(new Request(u, req));

    if (!r.ok || !list) return r;
    const page = /** @type {{objects: {key:string}[], prefixes:string[]}} */ (await r.json());

    for (const entry of page.objects) entry.key = decode(entry.key);
    page.prefixes = page.prefixes.map(decode);

    return Response.json(page);
  },
};

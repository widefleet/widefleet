import bundled from "./r2.js";

// Native R2 sends JSON in a header on reads, or a length-prefixed JSON
// frame followed by the object on writes. Strip the trusted routing prefix
// before workerd sees the key so cursors, metadata and stored keys stay native.
/** @param {import("./services").BucketFrame} frame */
function route(frame) {
  let bucket;

  /** @param {string} key */
  const strip = (key) => {
    const match = /^(r[0-9a-f]{40})\//.exec(key);

    if (!match || (bucket && bucket !== match[1])) throw new Error("Invalid bucket");
    bucket = match[1];

    return key.slice(match[0].length);
  };

  if (frame.method === "list") frame.prefix = strip(frame.prefix);
  else if (frame.objects) frame.objects = frame.objects.map(strip);
  else frame.object = strip(frame.object);

  if (!bucket) throw new Error("Missing bucket");

  return { bucket, metadata: JSON.stringify(frame) };
}

const r2 = /** @type {import("./services").BucketService} */ (bundled);

export default {
  /**
   * @param {Request} request
   * @param {Parameters<import("./services").BucketService["fetch"]>[1]} env
   * @param {{props: {bucket: string}}} ctx
   */
  async fetch(request, env, ctx) {
    if (ctx.props?.bucket) return r2.fetch(request, env, ctx);

    const headers = new Headers(request.headers);

    if (request.method === "GET") {
      const { bucket, metadata } = route(
        /** @type {import("./services").BucketFrame} */ (
          JSON.parse(headers.get("CF-R2-Request") ?? "null")
        ),
      );

      headers.set("CF-R2-Request", metadata);

      return r2.fetch({ method: "GET", headers }, env, { props: { bucket } });
    }

    const length = Number(headers.get("CF-R2-Metadata-Size"));

    if (!request.body) throw new Error("Missing R2 request body");

    const reader = /** @type {import("@cloudflare/workers-types").ReadableStreamBYOBReader} */ (
      request.body.getReader({ mode: "byob" })
    );

    const chunk = await reader.readAtLeast(length, new Uint8Array(length));
    reader.releaseLock();

    const { bucket, metadata } = route(
      /** @type {import("./services").BucketFrame} */ (
        JSON.parse(new TextDecoder().decode(chunk.value))
      ),
    );

    const bytes = new TextEncoder().encode(metadata);
    const size = Number(headers.get("Content-Length")) - length;
    headers.set("CF-R2-Metadata-Size", String(bytes.length));
    headers.set("Content-Length", String(bytes.length + size));

    const payload = request.body.getReader();

    const body = new ReadableStream({
      type: "bytes",
      start(controller) {
        controller.enqueue(bytes);
      },
      async pull(controller) {
        const part = await payload.read();

        if (part.done) controller.close();
        else controller.enqueue(part.value);
      },
      cancel(reason) {
        return payload.cancel(reason);
      },
    });

    return r2.fetch({ method: "PUT", headers, body }, env, { props: { bucket } });
  },
};

// Exposed only on the migration process's private Unix socket.
export default {
  /**
   * @param {Request} request
   * @param {Record<string, {put(key: string, value: ReadableStream | Uint8Array, options: object):Promise<unknown>,batch(queries:object[]):Promise<unknown>,prepare(sql:string):{bind(...values:string[]):object}}>} env
   */
  async fetch(request, env) {
    if (request.method === "GET") return Response.json(true);

    try {
      const header = request.headers.get("x-import");

      if (!header) return new Response(null, { status: 400 });

      const { binding, key, options } =
        /** @type {{binding:string,key:string,options:{httpMetadata?:{cacheExpiry?: Date}}}} */ (
          JSON.parse(
            new TextDecoder().decode(Uint8Array.from(atob(header), (c) => c.charCodeAt(0))),
          )
        );

      const resource = env[binding];

      if (!resource) throw new Error("Missing import binding");

      if (new URL(request.url).pathname === "/sql") {
        const statements = /** @type {{sql:string,params:string[]}[]} */ (await request.json());
        await resource.batch(
          statements.map(({ sql, params }) => resource.prepare(sql).bind(...params)),
        );
      } else {
        const http = options.httpMetadata;

        if (http?.cacheExpiry) http.cacheExpiry = new Date(http.cacheExpiry);
        await resource.put(key, request.body ?? new Uint8Array(), options);
      }

      return Response.json(true);
    } catch (error) {
      return new Response(String(error), { status: 500 });
    }
  },
};

// Only available over the runtime's private Unix socket. Database selection
// is an exact lookup among the service bindings generated for this release.
export default {
  /**
   * @param {Request} request
   * @param {Record<string, {fetch(url:string, init?:Request):Promise<Response>}>} env
   */
  async fetch(request, env) {
    const path = new URL(request.url).pathname;

    if (path === "/activate" && request.method === "POST") {
      for (const [name, service] of Object.entries(env)) {
        if (!name.startsWith("queue/")) continue;
        const result = await service.fetch("http://queue/metrics");

        if (!result.ok) return result;
        await result.body?.cancel();
      }

      return Response.json({ ok: true });
    }

    const name = path.slice(1);

    if (request.method !== "POST" || name.includes("/") || !Object.hasOwn(env, name))
      return new Response(null, { status: 404 });

    const database = env[name];

    if (!database) return new Response(null, { status: 404 });

    return database.fetch("http://d1/query", request);
  },
};

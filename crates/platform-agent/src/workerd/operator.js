// Only the agent has this Unix socket. It resolves the active app and D1
// binding before submitting a migration to the resource's physical ID.
export default {
  /**
   * @param {Request} request
   * @param {Record<string, {fetch(url:string, init?:RequestInit):Promise<Response>}>} env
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

    if (request.method !== "POST" || !/^\/r[0-9a-f]{40}$/.test(path))
      return new Response(null, { status: 404 });

    return env.DATABASE.fetch("http://d1/query", {
      method: "POST",
      headers: { "x-database": path.slice(1), "content-type": "application/json" },
      body: request.body,
    });
  },
};

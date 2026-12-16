// Keep the ingress boundary independent of the installed loader version.
export default {
  /**
   * @param {Request} request
   * @param {{RUNTIME: {fetch(request: Request): Promise<Response>}}} env
   */
  fetch(request, env) {
    if (
      new URL(request.url).pathname.startsWith("/.well-known/widefleet/") ||
      request.headers.has("x-widefleet-candidate")
    )
      return new Response(null, { status: 404 });

    return env.RUNTIME.fetch(request);
  },
};

import { runtimeVersion } from "@platform/contracts";
import { z } from "zod";

const reply = z.object({
  id: z.uuid(),
  status: z.int().min(200).max(599),
  body: z.string(),
});

type Call = { id: string; path: string; method: string; body: string | null };

// Only live management requests cross this channel. Never persist secrets or replay
// an interrupted operation (e.g. consuming a single-use login code).
export const createExecutorChannel = (authorize: (token: string) => Promise<boolean>) => {
  let connected: () => void;

  const ready = new Promise<void>((resolve) => {
    connected = resolve;
  });

  const queued = new Map<string, Call>();
  const pending = new Map<string, (response: Response) => void>();
  // A replica holds one long poll. Taking one waiter must leave the others asleep.
  const waiting = new Set<(call: Call | null) => void>();
  // Keep the version visible between requests. Expire it after two missed polls.
  const pollMs = 25_000;
  const lastSeen = new Map<string, number>();

  const versions = () => {
    const cutoff = Date.now() - 2 * pollMs;

    for (const [version, seen] of lastSeen) {
      if (seen <= cutoff) lastSeen.delete(version);
    }

    return [...lastSeen.keys()].sort();
  };

  const dispatch = async (
    path: string,
    method: string,
    body?: string | null,
    signal?: AbortSignal,
  ) => {
    const timeout = AbortSignal.timeout(15_000);
    const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
    stop.throwIfAborted();

    if (pending.size >= 128) throw new Error("Runtime management is busy");
    const id = crypto.randomUUID();

    return new Promise<Response>((resolve, reject) => {
      const cancel = () => {
        pending.delete(id);
        queued.delete(id);
        reject(new Error("Runtime management request aborted", { cause: stop.reason }));
      };

      stop.addEventListener("abort", cancel, { once: true });
      pending.set(id, (response) => {
        stop.removeEventListener("abort", cancel);
        pending.delete(id);
        resolve(response);
      });
      const call = { id, path, method, body: body ?? null };

      const next = waiting.values().next().value;

      if (next) next(call);
      else queued.set(id, call);
    });
  };

  const exchange = async (request: Request) => {
    const authorization = request.headers.get("authorization") ?? "";
    const token = authorization.slice(7);

    if (!authorization.startsWith("Bearer runtime_") || !(await authorize(token)))
      return new Response(null, { status: 401 });

    if (request.method === "PUT") {
      const result = reply.safeParse(await request.json().catch(() => null));

      if (!result.success) return new Response(null, { status: 400 });
      const { id, status, body } = result.data;
      const complete = pending.get(id);

      if (queued.has(id) || !complete) return new Response(null, { status: 404 });
      complete(
        new Response([204, 205, 304].includes(status) ? null : body, {
          status,
          headers: { "content-type": "application/json" },
        }),
      );

      return new Response(null, { status: 204 });
    }

    if (request.method !== "POST") return new Response(null, { status: 405 });
    const version = runtimeVersion.safeParse(request.headers.get("x-widefleet-runtime-version"));

    if (!version.success) return new Response(null, { status: 400 });

    if (request.signal.aborted) return new Response(null, { status: 204 });

    lastSeen.set(version.data, Date.now());
    connected();
    const first = queued.values().next().value;

    if (first) {
      queued.delete(first.id);

      return Response.json(first);
    }

    const stop = AbortSignal.any([request.signal, AbortSignal.timeout(pollMs)]);

    const call = await new Promise<Call | null>((resolve) => {
      const close = () => finish(null);

      const finish = (value: Call | null) => {
        stop.removeEventListener("abort", close);
        waiting.delete(finish);
        resolve(value);
      };

      waiting.add(finish);
      stop.addEventListener("abort", close, { once: true });
    });

    if (!call) return new Response(null, { status: 204 });

    // A replica may have started waiting before its credential was retired.
    if (!(await authorize(token))) {
      pending.get(call.id)?.(new Response(null, { status: 503 }));

      return new Response(null, { status: 401 });
    }

    return pending.has(call.id) ? Response.json(call) : new Response(null, { status: 204 });
  };

  return { dispatch, exchange, ready, versions };
};

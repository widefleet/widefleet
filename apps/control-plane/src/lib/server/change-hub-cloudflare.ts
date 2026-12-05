import { env } from "cloudflare:workers";
import { inJurisdiction } from "@platform/contracts/jurisdiction";
import { changeQueue, type ChangeHub } from "./change-hub.ts";

// Each topic is a Durable Object whose subscribers hold hibernating WebSockets, so a page that
// waits for changes costs nothing between them.
const topics = () => {
  const namespace = env.CHANGE_TOPICS;

  if (!namespace) throw new Error("The change topic Durable Object binding is missing");

  return inJurisdiction(namespace, env.CLOUDFLARE_JURISDICTION);
};

const pause = (milliseconds: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(done, milliseconds);

    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }

    signal.addEventListener("abort", done, { once: true });
  });

export const changeHub: ChangeHub = {
  publish: async (names) => {
    const namespace = topics();

    const results = await Promise.allSettled(
      names.map((name) => namespace.getByName(name).publish()),
    );

    const failed = results.find((result) => result.status === "rejected");

    if (failed) throw failed.reason;
  },
  subscribe: async function* (name, signal) {
    const namespace = topics();

    for (let attempt = 0; !signal.aborted;) {
      let socket;

      try {
        const response = await namespace
          .getByName(name)
          .fetch("https://change-topic.invalid/", { headers: { upgrade: "websocket" } });

        socket = response.webSocket;

        if (!socket) throw new Error(`The change topic answered with HTTP ${response.status}`);
        socket.accept();
        attempt = 0;

        // The subscription ended while the socket opened.
        if (signal.aborted) {
          socket.close();

          return;
        }
      } catch (cause) {
        console.error("Could not subscribe to changes", cause);
        await pause(Math.min(1000 * 2 ** attempt++, 30_000), signal);
        continue;
      }

      // A closed socket, such as after a runtime update, ends this subscription; the next one
      // yields first, since a change may have arrived in between.
      const queue = changeQueue();

      socket.addEventListener("message", queue.notify);
      socket.addEventListener("close", queue.end);
      socket.addEventListener("error", queue.end);
      signal.addEventListener("abort", queue.end, { once: true });

      try {
        yield* queue.changes;
      } finally {
        signal.removeEventListener("abort", queue.end);

        try {
          socket.close();
        } catch {
          // The topic closed it first.
        }
      }
    }
  },
};

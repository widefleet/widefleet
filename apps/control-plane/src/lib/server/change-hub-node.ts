import { EventEmitter } from "node:events";
import { changeQueue, type ChangeHub } from "./change-hub.ts";

// A Node installation runs one control-plane process, which makes every write and holds every
// page's stream.
const topics = new EventEmitter().setMaxListeners(0);

export const changeHub: ChangeHub = {
  publish: async (names) => {
    for (const name of names) topics.emit(name);
  },
  subscribe: async function* (name, signal) {
    const queue = changeQueue();

    topics.on(name, queue.notify);
    signal.addEventListener("abort", queue.end, { once: true });

    if (signal.aborted) queue.end();

    try {
      yield* queue.changes;
    } finally {
      topics.off(name, queue.notify);
      signal.removeEventListener("abort", queue.end);
    }
  },
};

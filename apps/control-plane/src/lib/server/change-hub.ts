// Signals that a topic changed, such as an app, reach the server streams of the pages that show it.
// A signal carries no data: each page reads the new state through its own authorized queries.
export interface ChangeHub {
  publish: (topics: readonly string[]) => Promise<void>;
  /**
   * Yields once the subscription is ready, then after changes until the signal aborts. A change
   * is never lost, but several can arrive as one. After reconnecting, it yields as well, since a
   * change may have arrived in between.
   */
  subscribe: (topic: string, signal: AbortSignal) => AsyncGenerator<void, void>;
}

/** Collects signals for one consumer, which may be busy while they arrive. */
export const changeQueue = () => {
  let pending = true;
  let ended = false;
  let wake: (() => void) | undefined;

  const notify = () => {
    pending = true;
    wake?.();
  };

  const end = () => {
    ended = true;
    wake?.();
  };

  async function* changes() {
    while (true) {
      if (pending) {
        pending = false;
        yield;
      } else if (ended) {
        return;
      } else {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
    }
  }

  return { notify, end, changes: changes() };
};

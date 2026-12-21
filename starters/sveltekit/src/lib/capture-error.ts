import { browser, dev, version } from "$app/env";
import { describeError } from "./errors.ts";

// Reference of each error reported in the current minute, by message and stack.
const recent = new Map<string, string>();

let windowStart = 0;

let sent = 0;

/**
 * Report a handled browser failure. Automatic hooks use this same bounded transport. Returns the
 * report's reference, which `widefleet logs --query` finds, or null when nothing was sent.
 */
export const captureError = (cause: unknown) => {
  if (!browser || dev) return null;

  try {
    const now = Date.now();

    if (now - windowStart >= 60_000) {
      recent.clear();
      windowStart = now;
      sent = 0;
    }

    const details = describeError(cause);
    const key = `${details.message}\n${details.stack}`;
    const reported = recent.get(key);

    if (reported) return reported;

    if (sent >= 20) return null;

    const id = crypto.randomUUID();

    recent.set(key, id);
    sent += 1;

    void fetch("/_widefleet/errors", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id,
        buildId: version,
        route: location.pathname.slice(0, 1024),
        ...details,
      }),
      keepalive: true,
      credentials: "same-origin",
    }).catch(() => {
      // Reporting is best-effort and must never create another unhandled rejection.
    });

    return id;
  } catch {
    // Error handling must not affect application behavior, including during page teardown.
    return null;
  }
};

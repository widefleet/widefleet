import { WorkerEntrypoint } from "cloudflare:workers";
import app from "widefleet:app";
import type { ScheduledInput } from "./types.ts";
import type { AppInvocation } from "./app-context.ts";
import { appContext, withBindings } from "widefleet:bindings";

const background = (context: ExecutionContext) => {
  const pending: Promise<void>[] = [];
  let failure: string | null = null;

  const record = (cause: unknown) => {
    console.error(cause);
    failure ??= String(cause);
  };

  const ctx = {
    waitUntil(promise: Promise<void>) {
      pending.push(Promise.resolve(promise).catch(record));
    },
    passThroughOnException() {
      throw new Error("passThroughOnException is unavailable for background events");
    },
    // Background events have no person or calling app; apps read the same props as for requests.
    props: { caller: null, callerApp: null },
    exports: context.exports,
    tracing: context.tracing,
    abort(reason?: Error) {
      context.abort(reason);
    },
  };

  return {
    ctx,
    record,
    async finish() {
      while (pending.length) await Promise.all(pending.splice(0));

      return failure;
    },
  };
};

export class Events extends WorkerEntrypoint<Cloudflare.Env, AppInvocation> {
  ready() {
    // Resolving this entrypoint evaluates the app module without invoking a handler.
    return true;
  }

  async runScheduled(input: ScheduledInput) {
    let noRetry = false;
    const work = background(this.ctx);

    try {
      const run = appContext(this.ctx.props);

      await run(() => {
        if (!app.scheduled) throw new Error("The app has no scheduled handler");

        return app.scheduled(
          {
            ...input,
            noRetry() {
              noRetry = true;
            },
          },
          withBindings(this.env),
          work.ctx,
        );
      });
    } catch (cause) {
      work.record(cause);
    }

    return { noRetry, error: await work.finish() };
  }
}

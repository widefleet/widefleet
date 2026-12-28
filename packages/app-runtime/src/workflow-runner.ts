import { NonRetryableError } from "cloudflare:workflows";
import { z } from "zod";
import { workflowRestartFrom, workflowStepName } from "@platform/contracts";
import {
  WorkerEntrypoint,
  WorkflowEntrypoint,
  type WorkflowSleepDuration,
  type WorkflowTimeoutDuration,
  type WorkflowStepRollbackOptions,
} from "cloudflare:workers";
import { activity, insideStep } from "./workflow-activity.ts";
import { stepCallback, stepConfig } from "./workflow-step-config.ts";
import ApplicationWorkflow from "widefleet:workflow";
import { withAppCaller, withBindings } from "widefleet:bindings";
import {
  fault,
  restore,
  stepId,
  type WorkflowValue,
  type AppEvent,
  type Command,
  type Reply,
  type ReplayCommand,
  type StepConfig,
  type StepContext,
} from "./workflow-protocol.ts";

type Callback = (context: StepContext) => Promise<WorkflowValue>;

const callbacks = new Map<string, Callback>();

const pending = new Map<
  string,
  { resolve: (value: WorkflowValue) => void; reject: (error: Error) => void }
>();

const commands: Command[] = [];

const counts = new Map<string, number>();

let session: AppEvent | undefined;

let started = false;

const staged = new Map<number, Reply[]>();

let issued = 0;

let applied = 0;

const waiters = new Set<() => void>();

const notify = () => {
  for (const resolve of waiters) resolve();
};

const changed = () =>
  new Promise<void>((resolve) => {
    const complete = () => {
      waiters.delete(complete);
      resolve();
    };

    waiters.add(complete);
  });

const delivering = async <T>(operation: () => Promise<T>) => {
  // Retain one request-owned deadline across notifications from other RPCs.
  let clear = () => {};

  try {
    return await Promise.race([
      new Promise<never>((_resolve, reject) => {
        clear = activity.deadline(() => reject(new Error("Workflow command delivery timed out")));
      }),
      operation(),
    ]);
  } finally {
    clear();
  }
};

activity.observe(() => notify());

const operation = (command: Command) => {
  if (insideStep.getStore()) throw new NonRetryableError("Workflow steps cannot be nested");

  if (!("id" in command)) throw new Error("Expected step command");

  const promise = new Promise<WorkflowValue>((resolve, reject) =>
    pending.set(command.id, { resolve, reject }),
  );

  commands.push(command);
  notify();

  return promise;
};

const identity = (name: string, type: z.infer<typeof workflowRestartFrom>["type"]) => {
  workflowStepName.parse(name);
  const key = JSON.stringify([name, type]);
  const count = (counts.get(key) ?? 0) + 1;
  counts.set(key, count);

  // Parallel branches can register different names in a different order on replay.
  return { id: stepId({ name, type, count }), name, count };
};

export const workflowSteps = {
  do(
    name: string,
    config: StepConfig | Callback,
    callback?: Callback,
    rollback?: WorkflowStepRollbackOptions<WorkflowValue>,
  ) {
    const functionConfig = stepCallback.safeParse(config);

    if (rollback !== undefined || (functionConfig.success && callback !== undefined))
      throw new Error("Workflow rollback is not supported by the self-hosted runtime");
    const invoke = functionConfig.success ? functionConfig.data : callback;

    if (!invoke) throw new Error("A step callback is required");
    const options = functionConfig.success ? {} : stepConfig(config);

    const entry = identity(name, "do");
    callbacks.set(entry.id, invoke);

    return operation({ kind: "do", ...entry, config: options });
  },
  sleep(name: string, duration: number | WorkflowSleepDuration) {
    return operation({ kind: "sleep", ...identity(name, "sleep"), duration });
  },
  sleepUntil(name: string, deadline: Date | number) {
    return operation({ kind: "sleepUntil", ...identity(name, "sleep"), deadline });
  },
  waitForEvent(
    name: string,
    options: { type: string; timeout?: number | WorkflowTimeoutDuration },
  ) {
    return operation({ kind: "waitForEvent", ...identity(name, "waitForEvent"), options });
  },
};

// The delegation of the person who started the instance, while it lasts; see workflowProps.
type Properties = { callerProof?: string };

export class WorkflowRunner extends WorkerEntrypoint<Record<string, WorkflowValue>, Properties> {
  ready() {
    if (!(ApplicationWorkflow.prototype instanceof WorkflowEntrypoint))
      throw new Error("Workflow classes must extend WorkflowEntrypoint");

    return true;
  }
  prepare(event: AppEvent) {
    if (session || started) throw new Error("Workflow session already prepared");
    session = event;

    return true;
  }
  // RPC preserves structured-clone values. Each byte read by the live fetch
  // applies the next staged turn in the context that runs the application.
  stage(results: Reply[]) {
    staged.set(++issued, results);

    return issued;
  }
  override async fetch(request: Request) {
    const event = session;
    session = undefined;

    if (!event || !request.body) throw new Error("Workflow session was not prepared");
    this.ready();

    if (started) throw new Error("Workflow session already started");
    started = true;
    activity.install((operation) => this.ctx.waitUntil(operation));
    const proof = this.ctx.props.callerProof;
    void Promise.resolve()
      .then(() =>
        withAppCaller(proof, () =>
          new ApplicationWorkflow(this.ctx, withBindings(this.env)).run(event, workflowSteps),
        ),
      )
      .then(
        (value) => {
          commands.push({ kind: "complete", value });
          notify();
        },
        (cause: unknown) => {
          commands.push({ kind: "error", error: fault(cause) });
          notify();
        },
      );

    const reader = request.body.getReader();

    try {
      for (;;) {
        const item = await reader.read();

        if (item.done) return new Response(null, { status: 204 });

        if (!(item.value instanceof Uint8Array))
          throw new TypeError("Expected workflow command bytes");

        for (let index = 0; index < item.value.byteLength; index++) {
          const results = staged.get(applied + 1);

          if (!results) throw new Error("Missing staged Workflow turn");
          staged.delete(++applied);

          for (const result of results) {
            const entry = pending.get(result.id);

            if (!entry) throw new Error("Unknown step result");
            pending.delete(result.id);
            callbacks.delete(result.id);

            if (result.error) entry.reject(restore(result.error));
            else entry.resolve(result.value);
          }

          notify();
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
  advance(ticket: number, replay?: ReplayCommand[]) {
    return delivering(async () => {
      while (applied < ticket) await changed();
      await activity.settle();

      if (replay) {
        const recorded: Command[] = [];

        // Hold early commands for their recorded turn, and wait for the exact
        // identities in this turn rather than taking the next N arrivals.
        for (const expected of replay) {
          let index;

          while (
            (index = commands.findIndex((command) =>
              "id" in command ? command.id === expected.id : command.kind === expected.kind,
            )) === -1
          ) {
            if (commands.some((command) => command.kind === "complete" || command.kind === "error"))
              throw new NonRetryableError("Workflow replay command mismatch");
            await changed();
          }

          const [command] = commands.splice(index, 1);

          if (!command || command.kind !== expected.kind)
            throw new NonRetryableError("Workflow replay command mismatch");
          recorded.push(command);
        }

        return { commands: recorded, active: activity.pending() };
      }

      while (commands.length === 0 && pending.size === 0) await changed();

      return { commands: commands.splice(0), active: activity.pending() };
    });
  }
  next() {
    return delivering(async () => {
      if (commands.length === 0 && activity.pending()) await changed();

      return true;
    });
  }
  async execute(id: string, context: StepContext) {
    const callback = callbacks.get(id);

    if (!callback) throw new Error("Missing step callback");

    try {
      return {
        value: await withAppCaller(this.ctx.props.callerProof, () =>
          insideStep.run(true, () => callback(context)),
        ),
      };
    } catch (cause) {
      return { error: fault(cause) };
    }
  }
}

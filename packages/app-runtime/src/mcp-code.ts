import { CodeMode, Tool } from "@opencode/codemode";
import { Effect, Fiber, Schema } from "effect";
import { mcpServiceCall, type InputRequest } from "@platform/contracts";
import { z } from "zod";
import type { ParentEnvironment } from "./types.ts";
import type { McpCredential } from "./mcp-authorization.ts";
import { runMcpService, type McpCallRun } from "./mcp-services.ts";
import { mcpPayloadLimit, mcpResultLimits } from "./mcp-media.ts";

const within = (limit: number, message: string) =>
  z.json().transform((value) => {
    if (new TextEncoder().encode(JSON.stringify(value)).byteLength > limit)
      throw new Error(message);

    return value;
  });

const serviceInput = within(mcpResultLimits.json, "Service input exceeds 1 MiB");

// A service result may carry media the program returns as blocks; the final result is checked
// once they are lifted out.
const serviceResult = within(mcpPayloadLimit, "Service result exceeds 6 MiB; request less data");

/**
 * Runs the agent's program. While a service it calls waits for the person's answer, the program
 * is suspended, so the person's time does not count toward its time limit.
 */
export const executeMcpCode = async (
  environment: ParentEnvironment,
  context: ExecutionContext,
  credential: McpCredential,
  code: string,
  run: McpCallRun,
) => {
  // Service calls outlive a suspended program; it reconnects to them by key when it resumes.
  const calls = new Map<string, Promise<z.infer<ReturnType<typeof z.json>>>>();
  let open = 0;
  let changed = () => {};

  const ask = async (inputRequests: Record<string, InputRequest>) => {
    open += 1;
    changed();

    try {
      return await run.ask(inputRequests);
    } finally {
      open -= 1;
      changed();
    }
  };

  const nextChange = () =>
    new Promise<void>((resolve) => {
      changed = resolve;
    });

  const runtime = CodeMode.make({
    tools: {
      call: Tool.make({
        description: "Invoke a permitted app service with positional JSON arguments.",
        input: Schema.Unknown,
        output: Schema.Unknown,
        execute: Tool.durable({
          start: (input, { key }) =>
            Effect.try(() => {
              const call = runMcpService(
                environment,
                context,
                credential,
                mcpServiceCall.parse(serviceInput.parse(input)),
                { id: run.id, ask },
              ).then((value) => serviceResult.parse(value ?? null));

              // The program receives the outcome when it waits for the call.
              call.catch(() => {});
              calls.set(key, call);

              return { key };
            }),
          wait: ({ key }) =>
            Effect.tryPromise(async () => {
              const call = calls.get(key);

              if (!call) throw new Error("The service call is no longer running");

              return call;
            }),
          cancel: () => Effect.void,
        }),
      }),
    },
    limits: { timeoutMs: 30_000, maxToolCalls: 32, maxOutputBytes: mcpPayloadLimit },
  });

  let program: ReturnType<typeof runtime.resume> = runtime.program(code, undefined, {
    runId: run.id,
  });

  for (;;) {
    const current = program;
    const question = open > 0 ? Promise.resolve() : nextChange();

    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(current.run());

        const asked = yield* Effect.raceFirst(
          Fiber.join(fiber).pipe(Effect.as(false)),
          Effect.promise(() => question).pipe(Effect.as(true)),
        );

        // A call that is still starting refuses the suspend; the program then keeps running.
        if (asked) yield* current.suspend().pipe(Effect.ignore);

        return yield* Fiber.join(fiber);
      }),
    );

    if (outcome.ok !== "suspended") {
      if (!outcome.ok)
        throw new Error(
          `${outcome.error.kind}: ${outcome.error.message}. Completed calls are not rolled back.`,
        );

      if (outcome.truncated) throw new Error("MCP result exceeds 6 MiB; return less data");

      return z.json().parse(outcome.value);
    }

    // Resume once the person has answered every open question.
    while (open > 0) await nextChange();
    program = runtime.resume(outcome.state);
  }
};

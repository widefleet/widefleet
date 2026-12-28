import { NonRetryableError } from "cloudflare:workflows";
import {
  WorkerEntrypoint,
  WorkflowEntrypoint,
  type WorkflowStepRollbackOptions,
} from "cloudflare:workers";
import ApplicationWorkflow from "widefleet:workflow";
import { insideStep } from "./workflow-activity.ts";
import { stepCallback, stepConfig } from "./workflow-step-config.ts";
import {
  restore,
  type AppEvent,
  type StepConfig,
  type StepContext,
  type WorkflowValue,
} from "./workflow-protocol.ts";
import {
  captureWorkflow,
  nativeWorkflowFault,
  NativeWorkflowError,
  type WorkflowResult,
} from "./workflow-cloudflare-errors.ts";
import type { CloudflareWorkflowSteps } from "./workflow-cloudflare.ts";
import { withAppCaller, withBindings } from "widefleet:bindings";

const restoredStepErrors = new WeakSet<Error>();

type Callback = (context: StepContext) => Promise<WorkflowValue>;

const value = async (operation: () => Promise<WorkflowResult>) => {
  if (insideStep.getStore()) throw new NonRetryableError("Workflow steps cannot be nested");
  const result = await operation();

  if (result.error) {
    const error = nativeWorkflowFault(result.error);

    if (error === result.error) throw new NativeWorkflowError(error);
    const restored = restore(error);
    restoredStepErrors.add(restored);

    throw restored;
  }

  return result.value;
};

const captureApp = <T>(operation: () => Promise<T>) =>
  captureWorkflow(async () => {
    try {
      return await operation();
    } catch (cause) {
      if (
        !(cause instanceof NativeWorkflowError) &&
        !(cause instanceof Error && restoredStepErrors.has(cause))
      )
        console.error(cause);
      throw cause;
    }
  });

// The delegation of the person who started the instance, while it lasts; see workflowProps.
type Properties = { callerProof?: string };

export class WorkflowRunner extends WorkerEntrypoint<Record<string, WorkflowValue>, Properties> {
  ready() {
    if (!(ApplicationWorkflow.prototype instanceof WorkflowEntrypoint))
      throw new Error("Workflow classes must extend WorkflowEntrypoint");

    return true;
  }
  run(event: AppEvent, native: Rpc.Stub<CloudflareWorkflowSteps>) {
    const proof = this.ctx.props.callerProof;

    return captureApp(async () => {
      this.ready();

      return withAppCaller(proof, () =>
        new ApplicationWorkflow(this.ctx, withBindings(this.env)).run(event, {
          do(
            name: string,
            config: StepConfig | Callback,
            callback?: Callback,
            rollback?: WorkflowStepRollbackOptions<WorkflowValue>,
          ) {
            const functionConfig = stepCallback.safeParse(config);

            if (rollback !== undefined || (functionConfig.success && callback !== undefined))
              throw new Error("Workflow rollback is not supported");
            const invoke = functionConfig.success ? functionConfig.data : callback;

            if (!invoke) throw new Error("A step callback is required");

            return value(() =>
              native.do(name, functionConfig.success ? {} : stepConfig(config), (context) =>
                captureApp(() =>
                  withAppCaller(proof, () => insideStep.run(true, () => invoke(context))),
                ),
              ),
            );
          },
          sleep: (name, duration) => value(() => native.sleep(name, duration)),
          sleepUntil: (name, deadline) => value(() => native.sleepUntil(name, deadline)),
          waitForEvent: (name, options) => value(() => native.waitForEvent(name, options)),
        }),
      );
    });
  }
}

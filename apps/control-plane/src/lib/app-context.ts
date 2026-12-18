import { createContext } from "svelte";
import type { getAppDetails } from "#lib/apps.remote";
import type { WorkflowQuery, workflowView } from "#lib/workflow-result";
import type { manageWorkflow } from "#lib/workflows.remote";

type Operation = Awaited<ReturnType<typeof manageWorkflow>>;

export type WorkflowActivity = Operation & {
  query: WorkflowQuery | { action: "manage"; workflow: string; createdId?: string };
  view: ReturnType<typeof workflowView> | null;
};

export const [getAppContext, setAppContext] = createContext<{
  readonly data: Awaited<ReturnType<typeof getAppDetails>>;
  readonly search: string;
  readonly requestId: string;
  readonly rollbackPending: boolean;
  readonly workflowOperations: Readonly<Record<string, WorkflowActivity>>;
  rememberWorkflowOperation: (
    appId: string,
    operation: Operation,
    query: WorkflowActivity["query"],
  ) => void;
  submitRollback: (submission: { submit: () => Promise<boolean> }) => Promise<void>;
}>();

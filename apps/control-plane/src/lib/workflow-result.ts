import { z } from "zod";

const timestamp = z.iso.datetime({ offset: true });

const workflowInstances = z.object({
  instances: z.array(
    z.object({
      id: z.string(),
      createdAt: timestamp,
      status: z.string(),
      version: z.string(),
    }),
  ),
  cursor: z.string().nullable(),
});

const workflowStatus = z.object({
  output: z.unknown().optional(),
  status: z.string(),
  error: z.object({ name: z.string(), message: z.string() }).nullish(),
});

export type WorkflowQuery =
  | { action: "list"; workflow: string; cursor?: string | undefined }
  | { action: "status"; workflow: string; id: string };

export const workflowView = (
  query: WorkflowQuery,
  result: z.infer<ReturnType<typeof z.json>>,
  previous: { filter: string; cursor: string | undefined } | null,
) => {
  const page = query.action === "list" ? workflowInstances.safeParse(result).data : undefined;
  const instance = query.action === "status" ? workflowStatus.safeParse(result).data : undefined;

  const cursor = query.action === "list" ? query.cursor : previous?.cursor;

  return { query, result, page, instance, cursor, filter: previous?.filter ?? "" };
};

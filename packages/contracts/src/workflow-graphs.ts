import { z } from "zod";
import { workflowStepName } from "./workflows.ts";

export const workflowGraphPart = "__widefleet_workflow_graphs";

export const workflowGraphMaxBytes = 128 * 1024;

// JSON permits unpaired surrogates, but PostgreSQL jsonb rejects them.
const graphName = workflowStepName.refine((value) => !/\p{Surrogate}/u.test(value));

const step = z
  .strictObject({
    kind: z.enum(["do", "sleep", "sleepUntil", "waitForEvent"]),
    name: graphName.nullable(),
    namePrefix: graphName.min(1).optional(),
  })
  .refine((step) => step.name === null || step.namePrefix === undefined);

const label = z.enum([
  "try",
  "catch",
  "if",
  "else if",
  "else",
  "skip",
  "fallback",
  "loop",
  "exit",
  "parallel",
  "case",
  "default",
]);

const branch = z.strictObject({
  kind: z.literal("branch"),
  paths: z
    .array(
      z.strictObject({
        label,
        nodes: z.array(z.unknown()).max(512),
      }),
    )
    .max(64)
    // A do-while loop has no path that skips its first iteration.
    .refine(
      (paths) => paths.length >= 2 || (paths[0]?.label === "loop" && paths[0].nodes.length > 0),
    ),
});

export type WorkflowNode =
  | z.infer<typeof step>
  | {
      kind: "branch";
      paths: { label: z.infer<typeof label>; nodes: WorkflowNode[] }[];
    };

export const workflowGraphNode = z.discriminatedUnion("kind", [step, branch]);

// Validate one level at a time. Never recurse over an untrusted JSON tree
// before checking its depth and the dashboard's rendering budget.
const diagram = z.custom<WorkflowNode[]>((input) => {
  const root = z.array(z.unknown()).min(1).max(512).safeParse(input);

  if (!root.success) return false;
  const pending = [{ nodes: root.data, depth: 0 }];
  let remaining = 512;
  let hasStep = false;

  while (pending.length) {
    const group = pending.pop();

    if (!group || group.depth > 16) return false;
    remaining -= group.nodes.length;

    if (remaining < 0) return false;

    for (const raw of group.nodes) {
      const parsed = workflowGraphNode.safeParse(raw);

      if (!parsed.success) return false;

      if (parsed.data.kind === "branch") {
        for (const path of parsed.data.paths)
          pending.push({ nodes: path.nodes, depth: group.depth + 1 });
      } else hasStep = true;
    }
  }

  return hasStep;
});

export const workflowGraphs = z
  .strictObject({
    format: z.literal(1),
    workflows: z
      .array(
        z.strictObject({
          class_name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/),
          nodes: diagram,
          partial: z.boolean(),
        }),
      )
      .min(1)
      .max(128)
      .refine(
        (items) => new Set(items.map((item) => item.class_name)).size === items.length,
        "Duplicate workflow class",
      ),
  })
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= workflowGraphMaxBytes,
    "Workflow graphs exceed 128 KiB",
  );

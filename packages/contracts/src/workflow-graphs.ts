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
    duration: graphName.max(128).optional(),
    eventType: graphName.max(128).optional(),
    timeout: graphName.max(128).optional(),
    retries: z.int().nonnegative().max(4294967295).optional(),
    delay: graphName.max(128).optional(),
    backoff: z.enum(["constant", "linear", "exponential"]).optional(),
  })
  .refine((step) => step.name === null || step.namePrefix === undefined);

const children = z.array(z.unknown()).max(512);

const label = z.enum([
  "try",
  "catch",
  "finally",
  "then",
  "if",
  "else",
  "skip",
  "fallback",
  "loop",
  "exit",
  "case",
  "default",
]);

const block = z
  .strictObject({
    kind: z.enum(["if", "switch", "try", "loop", "map", "chain"]),
    condition: graphName.max(64).optional(),
    terminal: z.literal(true).optional(),
    paths: z
      .array(z.strictObject({ label, nodes: children }))
      .min(1)
      .max(64),
  })
  .refine(({ kind, paths }) => {
    const labels = paths.map((p) => p.label).join(" ");

    switch (kind) {
      case "if":
        return ["if else", "if skip", "else skip", "fallback skip"].includes(labels);
      case "switch":
        return (
          paths.length >= 2 && paths.every((p) => ["case", "default", "skip"].includes(p.label))
        );
      case "loop":
      case "map":
        return labels === "loop" || labels === "loop exit";
      case "try":
        return ["try catch", "try finally", "try catch finally"].includes(labels);
      case "chain":
        return ["then", "catch", "finally", "then catch"].includes(labels);
    }
  });

const call = z.strictObject({
  kind: z.literal("call"),
  terminal: z.literal(true).optional(),
  definition: z.int().positive().max(8192),
  name: graphName.max(64).optional(),
  nodes: children.min(1),
});

const reference = call
  .pick({ definition: true, terminal: true })
  .extend({ kind: z.literal("ref") });

const barrier = z.strictObject({ kind: z.literal("barrier") });

const mode = z.enum(["await", "all", "allSettled", "race", "any"]);

const lane = z
  .strictObject({
    mode: mode.or(z.literal("work")),
    starts: z.int().min(0).max(511),
    resolves: z.int().min(1).max(512),
    nodes: children.min(1),
  })
  .refine((l) => l.starts < l.resolves);

const parallel = z.strictObject({
  kind: z.literal("parallel"),
  lanes: z.array(lane).min(1).max(64),
});

const exit = z.strictObject({
  kind: z.literal("exit"),
  action: z.enum(["return", "throw", "break", "continue", "fallthrough"]),
});

const taskId = z.int().positive().max(8192);

const start = z.strictObject({
  kind: z.literal("start"),
  id: taskId,
  nodes: z.array(z.unknown()).min(1).max(512),
});

const wait = z
  .strictObject({
    kind: z.literal("wait"),
    mode,
    ids: z.array(taskId).min(1).max(64),
  })
  .refine((value) => value.mode !== "await" || value.ids.length === 1);

type WithNodes<T> = Omit<T, "nodes"> & { nodes: WorkflowNode[] };

export type WorkflowNode =
  | z.infer<typeof exit | typeof wait | typeof barrier | typeof reference | typeof step>
  | WithNodes<z.infer<typeof start>>
  | WithNodes<z.infer<typeof call>>
  | { kind: "parallel"; lanes: WithNodes<z.infer<typeof lane>>[] }
  | (Omit<z.infer<typeof block>, "paths"> & {
      paths: { label: z.infer<typeof label>; nodes: WorkflowNode[] }[];
    });

export const workflowGraphNode = z.discriminatedUnion("kind", [
  step,
  block,
  exit,
  start,
  wait,
  call,
  reference,
  parallel,
  barrier,
]);

// Validate one level at a time. Never recurse over an untrusted JSON tree
// before checking its depth and the dashboard's rendering budget.
const diagram = z.custom<WorkflowNode[]>((input) => {
  const root = z.array(z.unknown()).min(1).max(512).safeParse(input);

  if (!root.success) return false;
  const pending = [{ nodes: root.data, depth: 0 }];
  let remaining = 512;
  let hasStep = false;
  const starts = new Set<number>();
  const references = new Set<number>();
  const functions = new Map<number, unknown[]>();
  const calls: { definition: number; depth: number }[] = [];
  // Resolve references after collecting definitions. Revisit their bodies
  // under the same depth and node limits, including cycles and fan-out.
  let expanding = false;

  while (pending.length || calls.length) {
    if (!pending.length) {
      expanding = true;
      const call = calls.pop();

      if (!call) return false;
      const body = functions.get(call.definition);

      if (!body) return false;
      pending.push({ nodes: body, depth: call.depth });
    }

    const group = pending.pop();

    if (!group || group.depth > 16) return false;
    remaining -= group.nodes.length;

    if (remaining < 0) return false;

    for (const raw of group.nodes) {
      const parsed = workflowGraphNode.safeParse(raw);

      if (!parsed.success) return false;

      if ("paths" in parsed.data) {
        for (const path of parsed.data.paths)
          pending.push({ nodes: path.nodes, depth: group.depth + 1 });
      } else if (parsed.data.kind === "parallel") {
        for (const lane of parsed.data.lanes)
          pending.push({ nodes: lane.nodes, depth: group.depth + 1 });
      } else if (parsed.data.kind === "ref") {
        calls.push({ definition: parsed.data.definition, depth: group.depth + 1 });
      } else if (parsed.data.kind === "call") {
        if (!expanding) {
          if (functions.has(parsed.data.definition)) return false;
          functions.set(parsed.data.definition, parsed.data.nodes);
        }

        pending.push({ nodes: parsed.data.nodes, depth: group.depth + 1 });
      } else if (parsed.data.kind === "start") {
        // Each start ID belongs to one occurrence. A shared definition
        // containing a start would duplicate it at every reference.
        if (starts.has(parsed.data.id)) return false;
        starts.add(parsed.data.id);
        pending.push({ nodes: parsed.data.nodes, depth: group.depth + 1 });
      } else if (parsed.data.kind === "wait") {
        for (const id of parsed.data.ids) references.add(id);
      } else if (parsed.data.kind !== "exit" && parsed.data.kind !== "barrier") hasStep = true;
    }
  }

  return hasStep && [...references].every((id) => starts.has(id));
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
      .max(32)
      .refine(
        (items) => new Set(items.map((item) => item.class_name)).size === items.length,
        "Duplicate workflow class",
      ),
  })
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= workflowGraphMaxBytes,
    "Workflow graphs exceed 128 KiB",
  );

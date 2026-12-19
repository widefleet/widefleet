import type { WorkflowNode } from "@platform/contracts";

type Branch = Extract<WorkflowNode, { kind: "branch" }>;

export type GraphPath = Branch["paths"][number];

export function ends(nodes: WorkflowNode[]): boolean {
  const last = nodes.at(-1);

  if (last?.kind === "exit" || last?.kind === "start") return true;

  return (
    last?.kind === "branch" &&
    last.paths[0]?.label !== "function" &&
    last.paths.every((path) => ends(path.nodes))
  );
}

// Only collapse adjacent starts consumed together exactly once. A later
// wait, even inside another block, still needs the numbered start it names.
export function workflowLayout(nodes: WorkflowNode[]) {
  const uses = new Map<number, number>();

  function count(steps: WorkflowNode[]) {
    for (const node of steps) {
      if (node.kind === "wait") {
        for (const id of node.ids) uses.set(id, (uses.get(id) ?? 0) + 1);
      } else if (node.kind === "start") count(node.nodes);
      else if (node.kind === "branch") for (const path of node.paths) count(path.nodes);
    }
  }

  count(nodes);

  function layout(steps: WorkflowNode[]): WorkflowNode[] {
    const out: WorkflowNode[] = [];

    for (const step of steps) {
      if (step.kind === "branch") {
        out.push({
          kind: "branch",
          paths: step.paths.map((path) => ({ ...path, nodes: layout(path.nodes) })),
        });
      } else if (step.kind === "start") {
        out.push({ ...step, nodes: layout(step.nodes) });
      } else if (step.kind === "wait") {
        const starts = out.slice(-step.ids.length).filter((node) => node.kind === "start");

        if (
          starts.length !== step.ids.length ||
          (step.mode !== "await" && starts.length === 1) ||
          !starts.every((node) => uses.get(node.id) === 1 && step.ids.includes(node.id))
        ) {
          out.push(step);
          continue;
        }

        out.splice(-starts.length);
        const mode = step.mode;

        if (mode === "await" && starts[0]) out.push(...starts[0].nodes);
        else if (mode !== "await")
          out.push({
            kind: "branch",
            paths: starts.map((node) => ({ label: mode, nodes: node.nodes })),
          });
      } else out.push(step);
    }

    return out;
  }

  // A helper that makes up the entire workflow has no caller continuation.
  const [only] = nodes;

  if (
    nodes.length === 1 &&
    only?.kind === "branch" &&
    only.paths.length === 1 &&
    only.paths[0]?.label === "function"
  ) {
    return layout(only.paths[0].nodes);
  }

  return layout(nodes);
}

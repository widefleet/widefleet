import type { WorkflowNode } from "@platform/contracts";

type Branch = Extract<WorkflowNode, { kind: "branch" }>;

export type GraphPath = Branch["paths"][number] & { ends?: true };

export function singleHandler(paths: GraphPath[]) {
  const [main, side] = paths;

  if (
    paths.length === 2 &&
    main?.label === "try" &&
    side?.label === "catch" &&
    side.nodes.length === 1 &&
    side.nodes[0]?.kind !== "branch"
  ) {
    return { main, side };
  }

  return null;
}

function splitTail(path: GraphPath) {
  const last = path.nodes.at(-1);

  const handler = last?.kind === "branch" && singleHandler(last.paths);

  if (handler && handler.main.nodes.length > 1) {
    const { main, side } = handler;

    const end: GraphPath = { ...side, ends: true };

    const fork: Branch = {
      kind: "branch",
      paths: [{ ...main, nodes: main.nodes.slice(0, -1) }, end],
    };

    return { label: path.label, head: [...path.nodes.slice(0, -1), fork], tail: main.nodes.at(-1) };
  }

  return { label: path.label, head: path.nodes.slice(0, -1), tail: last };
}

// An early return from a helper can repeat the caller's continuation.
// Only fold identical final branches. A catch that skips the continuation
// must keep its own endpoint, so never do this inside a loop or mid-sequence.
export function workflowLayout(nodes: WorkflowNode[]): WorkflowNode[] {
  const last = nodes.at(-1);

  if (last?.kind !== "branch" || last.paths[0]?.label !== "if") return nodes;

  const paths = last.paths.map((path) => ({ ...path, nodes: workflowLayout(path.nodes) }));

  const arms = paths.map(splitTail);

  const tail = arms[0]?.tail;

  const prefix = nodes.slice(0, -1);

  if (tail?.kind === "branch" && arms.some(({ head }) => head.length)) {
    const key = JSON.stringify(tail);

    if (arms.every((arm) => JSON.stringify(arm.tail) === key)) {
      const heads = arms.map(({ label, head }) => ({ label, nodes: head }));

      return [...prefix, { ...last, paths: heads }, tail];
    }
  }

  return [...prefix, { ...last, paths }];
}

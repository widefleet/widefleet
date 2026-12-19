import { describe, expect, it } from "vitest";
import type { WorkflowNode } from "@platform/contracts";
import { workflowLayout } from "../src/lib/workflow-layout.ts";

const step = (name: string): WorkflowNode => ({ kind: "do", name });

const position = (graph: ReturnType<typeof workflowLayout>, name: string) => {
  const tile = graph.tiles.find((t) => t.lines.join("") === name);

  if (!tile) throw new Error("Missing " + name);

  return tile;
};

describe("workflow layout", () => {
  it("aligns independent starts and reuses a column after a wait", () => {
    const graph = workflowLayout([
      {
        kind: "parallel",
        lanes: [
          { starts: 0, resolves: 3, mode: "all", nodes: [step("a")] },
          { starts: 0, resolves: 3, mode: "all", nodes: [step("b")] },
          { starts: 0, resolves: 1, mode: "work", nodes: [step("c")] },
          { starts: 1, resolves: 2, mode: "work", nodes: [step("d")] },
        ],
      },
      step("done"),
    ]);

    const a = position(graph, "a");
    const b = position(graph, "b");
    const c = position(graph, "c");
    const d = position(graph, "d");
    expect(a.y).toBe(b.y);
    expect(b.y).toBe(c.y);
    expect(new Set([a.x, b.x, c.x]).size).toBe(3);
    expect(d.x).toBe(c.x);
    expect(d.y).toBeGreaterThan(c.y);
    expect(position(graph, "done").y).toBeGreaterThan(d.y);
  });
  it("folds a single block without losing its continuation or mutating the graph", () => {
    const group: WorkflowNode = {
      kind: "loop",
      paths: [
        { label: "loop", nodes: [step("read")] },
        { label: "exit", nodes: [] },
      ],
    };

    const nodes = [group, step("write")];
    const folded = workflowLayout(nodes, new Set([group]));
    const all = workflowLayout(nodes);
    expect(position(folded, "write").y).toBeLessThan(position(all, "write").y);
    expect(all.tiles.filter((t) => t.icon)).toHaveLength(2);
    expect(folded.tiles.filter((t) => t.icon)).toHaveLength(1);
  });
  it("expands a shared helper even when the defining call is collapsed", () => {
    const call: WorkflowNode = {
      kind: "call",
      definition: 1,
      name: "check",
      nodes: [step("verify")],
    };

    const nodes: WorkflowNode[] = [call, { kind: "ref", definition: 1 }];

    const visible = (folded: Set<WorkflowNode>) =>
      workflowLayout(nodes, folded).tiles.filter((t) => t.lines.join("") === "verify").length;

    expect(visible(new Set())).toBe(2);
    expect(visible(new Set([call]))).toBe(1);
    expect(visible(new Set(nodes))).toBe(0);
  });

  it("keeps joins distinct and exits local", () => {
    for (const mode of ["all", "any", "allSettled", "race"] as const) {
      const graph = workflowLayout([
        {
          kind: "parallel",
          lanes: ["a", "b"].map((name) => ({ mode, starts: 0, resolves: 1, nodes: [step(name)] })),
        },
      ]);

      expect(position(graph, "Promise." + mode)).toBeDefined();
    }

    const graph = workflowLayout([
      {
        kind: "switch",
        terminal: true,
        paths: [
          { label: "case", nodes: [step("a"), { kind: "exit", action: "return" }] },
          { label: "default", nodes: [step("b"), { kind: "exit", action: "throw" }] },
        ],
      },
    ]);

    expect(graph.dots).toHaveLength(1);
  });
});

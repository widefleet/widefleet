import { describe, expect, it } from "vitest";
import type { WorkflowNode } from "@platform/contracts";
import { workflowLayout } from "../src/lib/workflow-layout.ts";

const step = (name: string): WorkflowNode => ({ kind: "do", name });

const position = (graph: ReturnType<typeof workflowLayout>, name: string) => {
  const tile = graph.tiles.find((t) => t.lines.join("") === name);

  if (!tile) throw new Error("Missing " + name);

  return tile;
};

// Follow actual connector endpoints. A crossing or a tile in the same
// column does not imply a dependency.
function connected(graph: ReturnType<typeof workflowLayout>, from: string, to: string) {
  const a = position(graph, from);
  const b = position(graph, to);
  const pending = [[a.x, a.y + a.height]];
  const seen = new Set<string>();

  while (pending.length) {
    const point = pending.pop();

    if (!point || seen.has(point.join())) continue;

    if (point[0] === b.x && point[1] === b.y) return true;
    seen.add(point.join());

    for (const edge of graph.edges)
      if (edge.from[0] === point[0] && edge.from[1] === point[1]) pending.push(edge.to);
  }

  return false;
}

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
  it("joins only the awaited inputs before starting the next step", () => {
    for (const mode of ["all", "race"] as const) {
      const graph = workflowLayout([
        {
          kind: "parallel",
          lanes: [
            { starts: 0, resolves: 1, mode, nodes: [step("a")] },
            { starts: 0, resolves: 1, mode, nodes: [step("b")] },
            { starts: 0, resolves: 3, mode: "await", nodes: [step("c")] },
            { starts: 1, resolves: 2, mode: "work", nodes: [step("d")] },
          ],
        },
        step("done"),
      ]);

      const join = "Promise." + mode;
      expect(connected(graph, "a", join)).toBe(true);
      expect(connected(graph, "b", join)).toBe(true);
      expect(connected(graph, "c", join)).toBe(false);
      expect(connected(graph, join, "d")).toBe(true);
      expect(connected(graph, "c", "Await")).toBe(true);
      expect(connected(graph, "d", "Await")).toBe(true);
      expect(connected(graph, "Await", "done")).toBe(true);
    }
  });

  it("preserves wait order for every ordering of up to five simultaneous starts", () => {
    const modes = ["all", "race", "await", "any", "allSettled"] as const;
    const label = (mode: string) => (mode === "await" ? "Await" : "Promise." + mode);

    function check(order: (typeof modes)[number][]) {
      const waits = modes.filter((mode) => order.includes(mode));

      if (order.length > 1) {
        const lanes = order.map((mode) => ({
          mode,
          starts: 0,
          resolves: waits.indexOf(mode) + 1,
          nodes: [step(mode)],
        }));

        const graph = workflowLayout([{ kind: "parallel", lanes }, step("done")]);

        for (const [i, input] of waits.entries()) {
          for (const wait of waits)
            expect(connected(graph, input, label(wait))).toBe(input === wait);
          const next = waits[i + 1];
          expect(connected(graph, label(input), next ? label(next) : "done")).toBe(true);
        }
      }

      for (const mode of modes) if (!order.includes(mode)) check([...order, mode]);
    }

    check([]);
  });

  it("routes both exits through cleanup before terminating", () => {
    const graph = workflowLayout([
      {
        kind: "try",
        terminal: true,
        paths: [
          { label: "try", nodes: [step("a"), { kind: "exit", action: "return" }] },
          { label: "catch", nodes: [step("b"), { kind: "exit", action: "throw" }] },
          { label: "finally", nodes: [step("cleanup")] },
        ],
      },
    ]);

    expect(connected(graph, "return", "finally")).toBe(true);
    expect(connected(graph, "throw", "finally")).toBe(true);
    expect(connected(graph, "finally", "cleanup")).toBe(true);
    expect(graph.dots).toHaveLength(1);
  });

  it("folds nested blocks per occurrence and keeps the heading stable", () => {
    const nodes: WorkflowNode[] = [
      {
        kind: "call",
        definition: 1,
        name: "check",
        nodes: [
          {
            kind: "parallel",
            lanes: ["verify", "notify"].map((name) => ({
              mode: "all",
              starts: 0,
              resolves: 1,
              nodes: [step(name)],
            })),
          },
        ],
      },
      { kind: "ref", definition: 1 },
    ];

    const controls = workflowLayout(nodes).controls;
    const key = position(workflowLayout(nodes), "Promise.all").toggle;

    if (!key) throw new Error("Missing toggle");
    const graph = workflowLayout(nodes, new Set([key]));
    expect(graph.controls).toEqual(controls);
    expect(graph.tiles.filter((t) => t.lines[0] === "Promise.all")).toHaveLength(2);
    expect(graph.tiles.filter((t) => t.lines[0] === "verify")).toHaveLength(1);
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
    const all = workflowLayout(nodes);
    const folded = workflowLayout(nodes, new Set(all.controls));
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

    const [first, second] = workflowLayout(nodes).controls;

    if (!first || !second) throw new Error("Missing helper controls");

    const visible = (folded: Set<string>) =>
      workflowLayout(nodes, folded).tiles.filter((t) => t.lines.join("") === "verify").length;

    expect(visible(new Set())).toBe(2);
    expect(visible(new Set([first]))).toBe(1);
    expect(visible(new Set([first, second]))).toBe(0);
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

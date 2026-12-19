import { describe, expect, it } from "vitest";
import type { WorkflowNode } from "@platform/contracts";
import { ends, workflowLayout } from "../src/lib/workflow-layout.ts";

const step = (name: string): WorkflowNode => ({ kind: "do", name });

const start = (id: number, name: string): WorkflowNode => ({
  kind: "start",
  id,
  nodes: [step(name)],
});

const wait = (id: number): WorkflowNode => ({ kind: "wait", mode: "await", ids: [id] });

describe("workflow layout", () => {
  it("only groups the starts consumed together and preserves the join mode", () => {
    for (const mode of ["all", "allSettled", "race", "any"] as const) {
      expect(
        workflowLayout([
          start(4, "a"),
          start(6, "b"),
          { kind: "wait", mode, ids: [6, 4] },
          step("finish"),
        ]),
      ).toEqual([
        {
          kind: "branch",
          paths: [
            { label: mode, nodes: [step("a")] },
            { label: mode, nodes: [step("b")] },
          ],
        },
        step("finish"),
      ]);
    }

    expect(workflowLayout([start(1, "a"), wait(1)])).toEqual([step("a")]);
  });

  it("leaves staggered, repeated and missing waits explicit", () => {
    for (const source of [
      [start(1, "a"), start(2, "b"), wait(1), step("c"), wait(2)],
      [start(1, "a"), wait(1), { kind: "branch", paths: [{ label: "loop", nodes: [wait(1)] }] }],
      [start(1, "a"), start(2, "b"), step("c")],
    ] satisfies WorkflowNode[][]) {
      expect(workflowLayout(source)).toEqual(source);
    }
  });

  it("keeps exits local and never folds identical looking steps from different arms", () => {
    const stop: WorkflowNode = { kind: "exit", action: "return" };

    const choice: WorkflowNode = {
      kind: "branch",
      paths: [
        { label: "if", nodes: [step("save"), stop] },
        { label: "else", nodes: [step("save")] },
      ],
    };

    expect(workflowLayout([choice, step("publish")])).toEqual([choice, step("publish")]);
    expect(ends([stop])).toBe(true);
    expect(ends([choice])).toBe(false);
    expect(ends([{ kind: "branch", paths: [{ label: "function", nodes: [stop] }] }])).toBe(false);
  });
});

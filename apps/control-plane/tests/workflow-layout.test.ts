import { describe, expect, it } from "vitest";
import type { WorkflowNode } from "@platform/contracts";
import { type GraphPath, workflowLayout } from "../src/lib/workflow-layout.ts";

const step = (name: string): WorkflowNode => ({ kind: "do", name });

const decision = (yes: WorkflowNode[], no: WorkflowNode[]): WorkflowNode => ({
  kind: "branch",
  paths: [
    { label: "if", nodes: yes },
    { label: "else", nodes: no },
  ],
});

const notify = () => decision([step("notify")], []);

const publish = (): WorkflowNode => ({
  kind: "branch",
  paths: [
    { label: "try", nodes: [step("publish"), notify()] },
    { label: "catch", nodes: [step("failed")] },
  ],
});

describe("workflow layout", () => {
  it("draws the continuation of several helper returns once and ends the catch separately", () => {
    const source = [decision([notify()], [step("fetch"), decision([notify()], [publish()])])];

    const before = structuredClone(source);

    const failure: GraphPath = { label: "catch", nodes: [step("failed")], ends: true };

    expect(workflowLayout(source)).toEqual([
      decision(
        [],
        [
          step("fetch"),
          decision(
            [],
            [
              {
                kind: "branch",
                paths: [{ label: "try", nodes: [step("publish")] }, failure],
              },
            ],
          ),
        ],
      ),
      notify(),
    ]);
    expect(source).toEqual(before);
  });

  it("keeps differing paths, parallel work, and catches with a following step intact", () => {
    const other = decision([step("notify")], [step("retry")]);

    const parallel: WorkflowNode = {
      kind: "branch",
      paths: [
        { label: "parallel", nodes: [notify()] },
        { label: "parallel", nodes: [publish()] },
      ],
    };

    for (const nodes of [
      [decision([other], [publish()])],
      [decision([notify()], [publish()]), step("finish")],
      [parallel],
    ]) {
      expect(workflowLayout(nodes)).toEqual(nodes);
    }
  });
});

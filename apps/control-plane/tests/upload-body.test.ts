import * as contract from "@platform/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseWorkerUpload } from "../src/lib/server/upload-body.ts";

const source = "export default { fetch() { return new Response('fixture'); } };";

const metadata = () => ({
  main_module: "worker.js",
  compatibility_date: "2026-10-01",
  assets: { upload_session: crypto.randomUUID() },
});

describe("App multipart upload", () => {
  const read = (request: Request) => parseWorkerUpload(request, contract.workerMetadata);

  const form = () => {
    const value = new FormData();
    value.set(
      "worker.js",
      new Blob([source], { type: "application/javascript+module" }),
      "worker.js",
    );

    value.set(
      "metadata",
      JSON.stringify({
        main_module: "worker.js",
        compatibility_date: "2026-10-01",
        assets: { upload_session: crypto.randomUUID() },
      }),
    );

    return value;
  };

  const request = (body: FormData) =>
    new Request("https://fixture.test/upload", { method: "PUT", body });

  it("accepts metadata as JSON text or a JSON file, with unchanged module bytes", async () => {
    const body = form();
    const text = (await read(request(body))).unwrap();
    body.set(
      "metadata",
      new Blob([z.string().parse(body.get("metadata"))], { type: "application/json" }),
      "metadata.json",
    );
    const file = (await read(request(body))).unwrap();
    expect(file).toEqual(text);
    expect(file.modules).toEqual([expect.objectContaining({ name: "worker.js", type: "esm" })]);
    expect(new TextDecoder().decode(file.modules[0]?.bytes)).toBe(source);
  });

  it("reads API documentation from its own part, separate from the module list", async () => {
    const documentation = {
      format: 3,
      entrypoints: [],
      types: Array.from({ length: 2 }, (_, index) => ({
        name: `Large${index}`,
        kind: "type",
        definition: "x".repeat(200_000),
        summary: "",
        remarks: "",
        examples: [],
      })),
    };

    const part = (value: typeof documentation | { format: number }) =>
      new Blob([JSON.stringify(value)], { type: "application/json" });

    const body = form();
    expect((await read(request(body))).unwrap().documentation).toBeNull();
    body.set(contract.serviceDocumentationPart, part(documentation), "documentation.json");
    const upload = (await read(request(body))).unwrap();
    expect(upload.documentation).toEqual(contract.serviceDocumentation.parse(documentation));
    expect(upload.modules.map((module) => module.name)).toEqual(["worker.js"]);
    body.append(contract.serviceDocumentationPart, part(documentation), "documentation.json");
    expect((await read(request(body))).isErr()).toBe(true);
    body.set(contract.serviceDocumentationPart, part({ format: 3 }), "documentation.json");
    expect((await read(request(body))).isErr()).toBe(true);
  });

  it("validates optional versioned workflow graphs before storing them", async () => {
    const body = form();

    const file = (graph: { format: number; workflows: object[] }) =>
      new Blob([JSON.stringify(graph)], { type: "application/json" });

    const graphs = {
      format: 1,
      workflows: [
        { class_name: "Example", nodes: [{ kind: "do", name: "build" }], partial: false },
      ],
    };

    body.set(contract.workflowGraphPart, file(graphs), "graphs.json");
    const result = (await read(request(body))).unwrap();
    expect(result.graphs).toEqual(graphs);
    expect(result.modules).toHaveLength(1);
    body.append(contract.workflowGraphPart, file(graphs), "again.json");
    expect((await read(request(body))).isErr()).toBe(true);
    body.set(
      contract.workflowGraphPart,
      new Blob([new Uint8Array(contract.workflowGraphMaxBytes + 1)]),
      "graphs.json",
    );
    expect((await read(request(body))).isErr()).toBe(true);
    body.set(contract.workflowGraphPart, new Blob(["{"]), "graphs.json");
    expect((await read(request(body))).unwrap().graphs).toBeUndefined();
    let deep: contract.WorkflowNode = { kind: "do", name: "test" };

    for (let i = 0; i < 80; i++)
      deep = {
        kind: "if",
        paths: [
          { label: "if", nodes: [deep] },
          { label: "else", nodes: [] },
        ],
      };

    for (const invalid of [
      { ...graphs, format: 2 },
      { ...graphs, workflows: [...graphs.workflows, ...graphs.workflows] },
      ...[
        deep,
        { kind: "do", name: null, namePrefix: "a\udcff" },
        { kind: "do", name: "ok", source: "private" },
        { kind: "do", name: "ok", namePrefix: "conflicting" },
        { kind: "unknown", name: "oops" },
      ].map((item) => ({
        format: 1,
        workflows: [{ class_name: "Example", nodes: [item], partial: false }],
      })),
    ]) {
      body.set(contract.workflowGraphPart, file(invalid), "graphs.json");
      expect(contract.workflowGraphs.safeParse(invalid).success).toBe(false);
      const worker = (await read(request(body))).unwrap();
      expect(worker.graphs).toBeUndefined();
      expect(worker.modules).toEqual(result.modules);
    }
  });

  it("bounds workflow diagrams by node count, path count and encoded size", () => {
    const valid = (nodes: object[]) =>
      contract.workflowGraphs.safeParse({
        format: 1,
        workflows: [{ class_name: "Example", nodes, partial: false }],
      }).success;

    const steps = (count: number, name = "🚀") =>
      Array.from({ length: count }, () => ({ kind: "do", name }));

    const branch = (count: number, nodes: object[]) => ({
      kind: "switch",
      paths: Array.from({ length: count }, () => ({ label: "case", nodes })),
    });

    const start = { kind: "start", id: 1, nodes: steps(1) };
    const wait = { kind: "wait", mode: "await", ids: [1] };
    const exit = { kind: "exit", action: "throw" };
    expect(valid([start, wait, exit])).toBe(true);
    expect(valid([exit])).toBe(false);
    expect(valid([start, { ...wait, ids: [1, 1] }])).toBe(false);
    expect(valid([start, start])).toBe(false);
    expect(valid([start, { ...wait, ids: [2] }])).toBe(false);
    expect(valid([start, { ...exit, action: "arbitrary" }])).toBe(false);
    expect(valid([{ ...start, nodes: steps(512) }])).toBe(false);
    const ref = { kind: "ref", definition: 1 };
    const call = { kind: "call", definition: 1, nodes: steps(2) };
    expect(valid([call, ref])).toBe(true);
    expect(
      valid([
        { ...call, terminal: true },
        { ...ref, terminal: true },
      ]),
    ).toBe(true);
    expect(valid([{ ...call, nodes: [start] }, ref])).toBe(false);
    expect(valid([call, call])).toBe(false);
    expect(valid([ref, ...steps(1)])).toBe(false);
    expect(valid([{ ...call, nodes: [ref, ...steps(1)] }])).toBe(false);
    expect(valid([{ ...call, nodes: steps(256) }, ref])).toBe(false);
    const lane = { starts: 0, resolves: 1, mode: "all", nodes: steps(1) };
    expect(valid([{ kind: "parallel", lanes: [lane] }])).toBe(true);
    expect(valid([{ kind: "parallel", lanes: [{ ...lane, resolves: 0 }] }])).toBe(false);
    expect(valid([{ kind: "parallel", lanes: [{ ...lane, nodes: steps(512) }] }])).toBe(false);
    expect(valid(steps(512))).toBe(true);
    expect(valid(steps(513))).toBe(false);
    expect(valid(steps(512, "🚀".repeat(100)))).toBe(false);
    expect(valid([branch(1, steps(1))])).toBe(false);
    expect(valid([{ kind: "loop", paths: [{ label: "loop", nodes: steps(1) }] }])).toBe(true);
    expect(valid([branch(64, steps(1))])).toBe(true);
    expect(valid([branch(65, steps(1))])).toBe(false);
    expect(valid([branch(2, [])])).toBe(false);
    expect(valid([branch(64, steps(8))])).toBe(false);
  });

  it("rejects JSON bodies, repeated or oversized metadata and non-file modules", async () => {
    expect(
      (
        await read(
          new Request("https://fixture.test/upload", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(metadata()),
          }),
        )
      ).isErr(),
    ).toBe(true);
    const duplicate = form();
    duplicate.append("metadata", z.string().parse(duplicate.get("metadata")));
    expect((await read(request(duplicate))).isErr()).toBe(true);
    const oversized = form();
    // Valid leading JSON whitespace is still part of the metadata byte limit.
    oversized.set("metadata", " ".repeat(64 * 1024) + z.string().parse(oversized.get("metadata")));
    expect((await read(request(oversized))).isErr()).toBe(true);
    const string = form();
    string.set("worker.js", "export default {}");
    expect((await read(request(string))).isErr()).toBe(true);
    const largeFile = form();
    largeFile.set(
      "worker.js",
      new Blob([new Uint8Array(20 * 1024 * 1024 + 1)], { type: "application/javascript+module" }),
      "worker.js",
    );
    expect((await read(request(largeFile))).isErr()).toBe(true);
  });
});

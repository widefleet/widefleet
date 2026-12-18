import { workflowGraphs } from "@platform/contracts";
import { z } from "zod";
import graphModule from "./workflow-graph.wasm";
import { exportedFunction, instantiate } from "./wasm.ts";

const exportsSchema = z.object({
  memory: z.instanceof(WebAssembly.Memory),
  graph_input: exportedFunction,
  graph_run: exportedFunction,
  graph_output: exportedFunction,
});

export const graphWorkflows = (source: string, classes: string[]) => {
  if (!classes.length || source.length > 4 * 1024 * 1024) return undefined;

  try {
    const encoder = new TextEncoder();
    const names = encoder.encode(classes.join("\0"));
    const bytes = encoder.encode(source);
    const module = exportsSchema.parse(instantiate(graphModule));
    const input = module.graph_input(names.length + bytes.length);
    const buffer = new Uint8Array(module.memory.buffer, input, names.length + bytes.length);
    buffer.set(names);
    buffer.set(bytes, names.length);
    const length = module.graph_run(names.length);

    if (!length) return undefined;
    const output = new Uint8Array(module.memory.buffer, module.graph_output(), length);

    return workflowGraphs.parse(JSON.parse(new TextDecoder().decode(output)));
  } catch {
    // A module that exceeds the analysis memory budget can still be deployed.
    return undefined;
  }
};

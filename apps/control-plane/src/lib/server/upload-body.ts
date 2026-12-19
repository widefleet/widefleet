import {
  moduleName,
  serviceDocumentation,
  serviceDocumentationMaxBytes,
  serviceDocumentationPart,
  workflowGraphPart,
  workflowGraphMaxBytes,
  workflowGraphs,
} from "@platform/contracts";
import { Result } from "better-result";
import { z } from "zod";
import { InvalidOperation } from "./errors.ts";
import type { WorkerModule } from "./worker-modules.ts";

const encoder = new TextEncoder();

// Keep multipart limits strict. A diagram from a different analyzer
// version can be unusable even when the worker is valid.
function optionalGraph(text: string) {
  try {
    return workflowGraphs.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

export const readBody = (request: Request | Response, limit: number) =>
  Result.tryPromise({
    try: async () => {
      if (!request.body) return new Uint8Array();
      const reader = request.body.getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;

      try {
        while (true) {
          const { done, value } = await reader.read();

          if (done) break;
          length += value.byteLength;

          if (length > limit) {
            await reader.cancel();
            throw new Error("Request exceeds the upload limit");
          }

          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }

      const bytes = new Uint8Array(length);
      let offset = 0;

      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }

      return bytes;
    },
    catch: () =>
      new InvalidOperation({
        code: "BAD_REQUEST",
        message: "Upload body is incomplete or exceeds the size limit",
      }),
  });

const moduleType = z
  .enum([
    "application/javascript+module",
    "application/wasm",
    "text/plain",
    "application/octet-stream",
    "application/source-map+json",
  ])
  .transform((type) => {
    switch (type) {
      case "application/javascript+module":
        return "esm";
      case "application/wasm":
        return "wasm";
      case "text/plain":
        return "text";
      case "application/octet-stream":
        return "data";
      case "application/source-map+json":
        return "sourcemap";
    }
  });

export const parseWorkerUpload = <T>(request: Request, metadataSchema: z.ZodType<T>) =>
  Result.gen(async function* () {
    const bytes = yield* Result.await(readBody(request, 100 * 1024 * 1024));

    return Result.tryPromise({
      try: async () => {
        if (
          request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
          "multipart/form-data"
        )
          throw new Error("Worker uploads require multipart/form-data");

        const form = await new Response(bytes, {
          headers: { "content-type": request.headers.get("content-type") ?? "" },
        }).formData();

        const metadataPart = form.getAll("metadata");

        if (metadataPart.length !== 1) throw new Error("Exactly one metadata part is required");
        const value = metadataPart[0];
        const metadataText = value instanceof File ? await value.text() : z.string().parse(value);

        if (encoder.encode(metadataText).byteLength > 64 * 1024)
          throw new Error("Metadata is too large");
        const metadata = metadataSchema.parse(JSON.parse(metadataText));
        const documentationParts = form.getAll(serviceDocumentationPart);

        if (documentationParts.length > 1)
          throw new Error("At most one documentation part is allowed");
        const documentationPart = documentationParts[0];

        if (
          documentationPart !== undefined &&
          (!(documentationPart instanceof File) ||
            documentationPart.size > serviceDocumentationMaxBytes)
        )
          throw new Error("Documentation must be a file within the documentation limit");

        const documentation = documentationPart
          ? serviceDocumentation.parse(JSON.parse(await documentationPart.text()))
          : null;

        const graphParts = form.getAll(workflowGraphPart);
        const graphPart = graphParts[0];

        if (
          graphParts.length > 1 ||
          (graphPart !== undefined &&
            (!(graphPart instanceof File) || graphPart.size > workflowGraphMaxBytes))
        )
          throw new Error("Invalid workflow graph file");

        const graphs = graphPart ? optionalGraph(await graphPart.text()) : undefined;

        const modules: WorkerModule[] = [];

        for (const [name, part] of form.entries()) {
          if (
            name === "metadata" ||
            name === serviceDocumentationPart ||
            name === workflowGraphPart
          )
            continue;

          if (!(part instanceof File)) throw new Error("Worker modules must be file parts");

          if (part.size > 20 * 1024 * 1024 || modules.length >= 532)
            throw new Error("Worker module limit exceeded");
          modules.push({
            name: moduleName.parse(name),
            type: moduleType.parse(part.type),
            bytes: new Uint8Array(await part.arrayBuffer()),
          });
        }

        if (modules.filter((module) => module.type !== "sourcemap").length > 32)
          throw new Error("Too many runtime modules");

        if (modules.filter((module) => module.type === "sourcemap").length > 500)
          throw new Error("Too many source maps");

        return { metadata, documentation, modules, graphs };
      },
      catch: () =>
        new InvalidOperation({ code: "BAD_REQUEST", message: "Invalid worker multipart upload" }),
    });
  });

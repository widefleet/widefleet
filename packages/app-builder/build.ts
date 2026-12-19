// Builds the app builder Worker: dist/builder.js and the WebAssembly modules it
// imports. The service documentation, workflow graph and app icon modules come from
// `cargo build --profile wasm -p platform-service-docs-wasm -p platform-app-icons-wasm -p platform-workflow-graph-wasm --target wasm32-wasip1`.
import { build } from "esbuild";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseJsonc } from "./src/configuration.ts";

const directory = new URL("dist/", import.meta.url);

const path = (file: string) => fileURLToPath(new URL(file, directory).href);

await mkdir(path("."), { recursive: true });

await build({
  entryPoints: [new URL("src/worker.ts", import.meta.url).pathname],
  outfile: path("builder.js"),
  bundle: true,
  format: "esm",
  platform: "neutral",
  conditions: ["workerd", "worker", "browser"],
  mainFields: ["module", "main"],
  target: "es2023",
  // The Worker imports its WebAssembly modules as compiled modules.
  external: ["cloudflare:*", "node:*", "*.wasm"],
  legalComments: "eof",
  logLevel: "warning",
});

await Promise.all([
  // The bundler imports esbuild's module next to its own entry.
  copyFile(
    fileURLToPath(new URL("esbuild.wasm", import.meta.resolve("@cloudflare/worker-bundler")).href),
    path("esbuild.wasm"),
  ),
  copyFile(
    fileURLToPath(
      new URL("../../target/wasm32-wasip1/wasm/platform_service_docs_wasm.wasm", import.meta.url)
        .href,
    ),
    path("service-docs.wasm"),
  ),
  copyFile(
    fileURLToPath(
      new URL("../../target/wasm32-wasip1/wasm/platform_app_icons_wasm.wasm", import.meta.url).href,
    ),
    path("app-icons.wasm"),
  ),
  copyFile(
    fileURLToPath(
      new URL("../../target/wasm32-wasip1/wasm/platform_workflow_graph_wasm.wasm", import.meta.url)
        .href,
    ),
    path("workflow-graph.wasm"),
  ),
]);

const { compatibility_date } = z
  .object({ compatibility_date: z.iso.date() })
  .parse(
    parseJsonc(
      await readFile(fileURLToPath(new URL("wrangler.jsonc", import.meta.url).href), "utf8"),
      "wrangler.jsonc",
    ),
  );

await writeFile(
  path("builder.capnp"),
  `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "builder", worker = (
    compatibilityDate = "${compatibility_date}",
    modules = [
      (name = "builder.js", esModule = embed "builder.js"),
      (name = "esbuild.wasm", wasm = embed "esbuild.wasm"),
      (name = "service-docs.wasm", wasm = embed "service-docs.wasm"),
      (name = "workflow-graph.wasm", wasm = embed "workflow-graph.wasm"),
      (name = "app-icons.wasm", wasm = embed "app-icons.wasm"),
    ],
  ))],
  sockets = [(name = "http", address = "0.0.0.0:8080", http = (), service = "builder")],
);
`,
);

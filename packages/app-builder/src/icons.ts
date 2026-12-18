// Renders PNG app icons with crates/platform-app-icons-wasm. The module renders
// bytes in memory; its WASI imports for files and the environment report that
// nothing is available.
import { generatedAppIcons } from "@platform/contracts";
import { decodeBase64, encodeBase64 } from "@platform/contracts/builds";
import { z } from "zod";
import appIcons from "./app-icons.wasm";
import { BuildError } from "./configuration.ts";
import { exportedFunction, instantiate } from "./wasm.ts";

const moduleExports = z.object({
  memory: z.instanceof(WebAssembly.Memory),
  icons_input: exportedFunction,
  icons_run: exportedFunction,
  icons_output: exportedFunction,
  icons_output_len: exportedFunction,
});

export const renderIcons = (svg: string) => {
  const source = decodeBase64(svg);
  const module = moduleExports.parse(instantiate(appIcons));

  // Allocating the input can grow memory, which detaches earlier views.
  const pointer = module.icons_input(source.byteLength);

  new Uint8Array(module.memory.buffer).set(source, pointer);

  return {
    icons: generatedAppIcons.map(({ path, size, opaque }) => {
      const status = module.icons_run(size, opaque ? 1 : 0);

      const output = new Uint8Array(
        module.memory.buffer,
        module.icons_output(),
        module.icons_output_len(),
      ).slice();

      if (status !== 0) throw new BuildError(new TextDecoder().decode(output));

      return { path, png: encodeBase64(output) };
    }),
  };
};

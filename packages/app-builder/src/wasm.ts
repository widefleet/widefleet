import { z } from "zod";

const errnoSuccess = 0;

const errnoBadDescriptor = 8;

const errnoNotImplemented = 52;

// The ABI's exports take and return i32 values.
export const exportedFunction = z.custom<(...args: number[]) => number>(
  (value) => z.function().safeParse(value).success,
);

export const instantiate = (module: WebAssembly.Module) => {
  let memory: WebAssembly.Memory | undefined;

  const buffer = () => {
    if (!memory) throw new Error("The module has no memory yet");

    return memory.buffer;
  };

  const wasi = new Map<string, (...args: number[]) => number>([
    [
      "random_get",
      (pointer = 0, length = 0) => {
        crypto.getRandomValues(new Uint8Array(buffer(), pointer, length));

        return errnoSuccess;
      },
    ],
    [
      "environ_sizes_get",
      (count = 0, size = 0) => {
        new DataView(buffer()).setUint32(count, 0, true);
        new DataView(buffer()).setUint32(size, 0, true);

        return errnoSuccess;
      },
    ],
    ["environ_get", () => errnoSuccess],
    // No preopened directories.
    ["fd_prestat_get", () => errnoBadDescriptor],
    [
      "proc_exit",
      (code = 0) => {
        throw new Error(`WebAssembly module exited with status ${code}`);
      },
    ],
  ]);

  const system = Object.fromEntries(
    WebAssembly.Module.imports(module)
      .filter((entry) => entry.module === "wasi_snapshot_preview1")
      .map((entry) => [entry.name, wasi.get(entry.name) ?? (() => errnoNotImplemented)]),
  );

  const instance = new WebAssembly.Instance(module, { wasi_snapshot_preview1: system }).exports;

  memory = z.instanceof(WebAssembly.Memory).parse(instance["memory"]);

  return instance;
};

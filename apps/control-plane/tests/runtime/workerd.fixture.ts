import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { z } from "zod";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

export const prepareRuntime = async (directory: string, vars: Record<string, string>) => {
  await cp(join(root, "crates/platform-agent/src/workerd"), directory, { recursive: true });
  await cp(join(root, "packages/app-runtime/dist/loader.js"), join(directory, "runtime.js"));
  await build({
    entryPoints: [join(directory, "index.js")],
    outfile: join(directory, "loader.js"),
    bundle: true,
    format: "esm",
    platform: "neutral",
    external: ["cloudflare:*", "node:*"],
    logLevel: "silent",
  });

  const bindings = [
    String.raw`(name = "WIDEFLEET_PACKAGES", r2Bucket = (name = "r2", props = (json = "{\"bucket\":\"widefleet-packages\"}"))),`,
    ...["AUTH_CONFIG", "STATE", "KV"].map(
      (name) =>
        String.raw`(name = "${name}", kvNamespace = (name = "kv", props = (json = "{\"namespace\":\"${name}\"}"))),`,
    ),
    ...Object.entries(vars).map(
      ([name, value]) => `(name = "${name}", text = ${JSON.stringify(value)}),`,
    ),
  ];

  const path = join(directory, "runtime.capnp");
  const template = await readFile(path, "utf8");
  const storage = await readFile(join(directory, "storage.capnp"), "utf8");
  // Use the agent's services with private on-disk buckets for each test suite.
  await writeFile(
    path,
    template
      .replace("@bindings@", () => bindings.join("\n"))
      .replace("@storage@", () => storage)
      .replaceAll("bucket = (path =", 'bucket = (localDisk = "do-storage", path ='),
  );
};

export const startWorkerd = async (
  directory: string,
  config = "wrangler.json",
  onLog?: (chunk: string) => void,
) => {
  const args = [
    "serve",
    "--experimental",
    config,
    "--socket-addr=http=127.0.0.1:0",
    "--control-fd=3",
  ];

  if (config === "runtime.capnp") {
    await mkdir(join(directory, "disk"), { recursive: true });
    args.push("-d", "do-storage=disk");

    for (const socket of ["operator", "management", "public"]) {
      await rm(join(directory, `${socket}.sock`), { force: true });
      args.push("-s", `${socket}=unix:${socket}.sock`);
    }
  }

  const child = spawn(join(root, ".tools/workerd"), args, {
    cwd: directory,
    env: { PATH: process.env["PATH"] },
    stdio: ["ignore", "pipe", "pipe", "pipe"],
  });

  const stop = async (crash = false) => {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    const exited = once(child, "exit");
    child.kill(crash ? "SIGKILL" : "SIGTERM");
    const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
    await exited;
    clearTimeout(timeout);
  };

  let logs = "";

  for (const stream of [child.stdout, child.stderr])
    stream?.setEncoding("utf8").on("data", (chunk: string) => {
      logs = (logs + chunk).slice(-4096);
      onLog?.(chunk);
    });
  const control = child.stdio[3];

  if (!(control instanceof Readable)) throw new Error("Missing workerd control pipe");
  child.on("error", (error) => control.destroy(error));
  const timeout = setTimeout(() => child.kill("SIGKILL"), 15000);

  try {
    for await (const line of createInterface({ input: control })) {
      const event = z
        .object({ event: z.literal("listen"), socket: z.literal("http"), port: z.number() })
        .safeParse(JSON.parse(line));

      if (event.success) return { origin: `http://127.0.0.1:${event.data.port}`, stop };
    }

    throw new Error(`workerd failed to start\n${logs}`);
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
};

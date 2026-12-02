import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

const read = (path: string) => readFile(join(here, path), "utf8");

// The bindings widefleet-env.d.ts gives every app's env.
const declared = async () => {
  const source = await read("../types/widefleet-bindings.d.ts");
  const block = source.slice(source.indexOf("interface WidefleetEnv {"));

  return [...block.matchAll(/^\s+(WIDEFLEET_[A-Z_]+)\??:/gmu)].map((match) => match[1]);
};

describe("the bindings Widefleet adds to apps", () => {
  it("declares only bindings the runtime injects", async () => {
    const injected = (await read("worker.ts")) + (await read("app-bindings.ts"));
    const names = await declared();

    expect(names).toEqual(
      expect.arrayContaining(["WIDEFLEET_DIRECTORY", "WIDEFLEET_IDENTITY", "WIDEFLEET_SECRETS"]),
    );

    for (const name of names) expect(injected, name).toContain(`"${name}"`);
  });

  it.each(["sveltekit", "tanstack-start"])(
    "ships the runtime's declaration in the %s starter",
    async (starter) => {
      expect(await read(`../../../starters/${starter}/src/widefleet-env.d.ts`)).toBe(
        `${await read("../types/widefleet-bindings.d.ts")}\n${await read("../types/cloudflare-env.d.ts")}`,
      );
    },
  );
});

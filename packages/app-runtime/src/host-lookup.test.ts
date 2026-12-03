import { describe, expect, it } from "vitest";
import { authority, type HostEnvironment } from "./host-lookup.ts";

// Records where the runtime addresses a hostname's authority.
const hosts = () => {
  type Options = { locationHint?: string };

  const calls: { jurisdiction: string | null; name: string; options: Options }[] = [];

  const namespace = (jurisdiction: string | null) => ({
    jurisdiction: (name: string) => namespace(name),
    getByName: (name: string, options: Options) => {
      calls.push({ jurisdiction, name, options });

      return {};
    },
  });

  return { calls, namespace: namespace(null) };
};

const lookUp = (environment: Partial<HostEnvironment>) => {
  const { calls, namespace } = hosts();

  // SAFETY: authority only calls jurisdiction() and getByName() on the namespace.
  authority(namespace as never, environment as HostEnvironment, "app.example.test");

  return calls;
};

describe("host authority placement", () => {
  it("places a hostname's authority by its hint, in Western Europe by default", () => {
    expect(lookUp({})).toEqual([
      { jurisdiction: null, name: "app.example.test", options: { locationHint: "weur" } },
    ]);
    expect(lookUp({ WIDEFLEET_HOST_LOCATION: "enam" })).toEqual([
      { jurisdiction: null, name: "app.example.test", options: { locationHint: "enam" } },
    ]);
  });

  it("keeps the authority in the installation's jurisdiction without a default hint", () => {
    expect(lookUp({ WIDEFLEET_JURISDICTION: "us" })).toEqual([
      { jurisdiction: "us", name: "app.example.test", options: {} },
    ]);
    expect(lookUp({ WIDEFLEET_JURISDICTION: "eu", WIDEFLEET_HOST_LOCATION: "eeur" })).toEqual([
      { jurisdiction: "eu", name: "app.example.test", options: { locationHint: "eeur" } },
    ]);
  });
});

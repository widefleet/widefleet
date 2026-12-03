import { describe, expect, it } from "vitest";
import { inJurisdiction, type jurisdiction } from "./jurisdiction.ts";
import type { z } from "zod";

interface Namespace {
  restricted?: string | undefined;
  jurisdiction(name: z.infer<typeof jurisdiction>): Namespace;
}

const namespace = (restricted?: string): Namespace => ({
  restricted,
  jurisdiction: (name) => namespace(name),
});

describe("inJurisdiction", () => {
  it("addresses objects in the configured jurisdiction", () => {
    expect(inJurisdiction(namespace(), "eu").restricted).toBe("eu");
  });

  it("keeps the namespace without a jurisdiction", () => {
    const objects = namespace();

    expect(inJurisdiction(objects, undefined)).toBe(objects);
    expect(inJurisdiction(objects, "")).toBe(objects);
  });

  it("rejects a jurisdiction Cloudflare does not offer", () => {
    expect(() => inJurisdiction(namespace(), "de")).toThrow();
  });
});

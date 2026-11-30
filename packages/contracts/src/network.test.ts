import { describe, expect, it } from "vitest";
import { networkChange, networkOriginInput } from "./network.ts";

describe("network origin input", () => {
  it.each([
    ["https://api.example.com", "https://api.example.com"],
    ["api.example.com", "https://api.example.com"],
    ["api.example.com:8443", "https://api.example.com:8443"],
  ])("accepts %s as %s", (input, origin) => {
    expect(networkOriginInput.parse(input)).toBe(origin);
  });

  it.each([
    "http://api.example.com",
    "api.example.com/v1",
    "*.example.com",
    "https://<scrubbed-url-domain>",
    "user@api.example.com",
  ])("rejects %s", (input) => {
    expect(networkOriginInput.safeParse(input).success).toBe(false);
  });

  it("stores hosts of a change as origins", () => {
    expect(
      networkChange.parse({ target: "backend", action: "allow", origins: ["api.example.com"] }),
    ).toEqual({ target: "backend", action: "allow", origins: ["https://api.example.com"] });
  });
});

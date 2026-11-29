import { describe, expect, it } from "vitest";
import { connectionReturn } from "./user-connections.ts";

const origin = "https://orders.apps.example.test";

describe("connection return", () => {
  it("keeps a path and query of the app and drops the fragment", () => {
    expect(connectionReturn(origin, "/orders?id=7#notes")?.href).toBe(
      "https://orders.apps.example.test/orders?id=7",
    );
    expect(connectionReturn(origin, "/")?.href).toBe("https://orders.apps.example.test/");
    expect(connectionReturn(origin, "/%2F%2Fother.example.test")?.origin).toBe(origin);
  });

  it("drops the reason an earlier attempt did not finish", () => {
    expect(connectionReturn(origin, "/orders?id=7&connectionError=failed")?.href).toBe(
      "https://orders.apps.example.test/orders?id=7",
    );
  });

  it("refuses addresses that leave the app or that browsers read differently", () => {
    for (const path of [
      "https://other.example.test/",
      "//other.example.test/",
      "/\\other.example.test/",
      "\\\\other.example.test/",
      "/\t/other.example.test/",
      "/\n/other.example.test/",
      "/\u007f",
      "orders",
      "",
      "javascript:alert(1)",
    ])
      expect(connectionReturn(origin, path), path).toBeNull();
  });
});

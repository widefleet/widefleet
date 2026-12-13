import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recentReads } from "./recent-reads.ts";

// A hostname's publication as R2 holds it: a version, or null when nothing is served.
const store = () => {
  let current: string | null = "first";
  let reads = 0;
  let failing = false;

  return {
    get reads() {
      return reads;
    },
    publish(value: string | null) {
      current = value;
    },
    fail(value: boolean) {
      failing = value;
    },
    async read() {
      reads++;

      if (failing) throw new Error("R2 is unavailable");

      return current;
    },
  };
};

describe("recentReads", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-12-01T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads a key once within its lifetime", async () => {
    const hosts = store();
    const read = recentReads<string | null>(1_000);

    expect(await read("app.example.test", () => hosts.read())).toBe("first");
    hosts.publish("second");
    vi.advanceTimersByTime(999);
    expect(await read("app.example.test", () => hosts.read())).toBe("first");
    expect(hosts.reads).toBe(1);
  });

  it("returns a new value, including none, once the lifetime has passed", async () => {
    const hosts = store();
    const read = recentReads<string | null>(1_000);

    await read("app.example.test", () => hosts.read());
    hosts.publish("second");
    vi.advanceTimersByTime(1_000);
    expect(await read("app.example.test", () => hosts.read())).toBe("second");

    hosts.publish(null);
    vi.advanceTimersByTime(1_000);
    expect(await read("app.example.test", () => hosts.read())).toBeNull();
    expect(hosts.reads).toBe(3);
  });

  it("keeps each key separately", async () => {
    const first = store();
    const second = store();
    second.publish("other");
    const read = recentReads<string | null>(1_000);

    expect(await read("first.example.test", () => first.read())).toBe("first");
    expect(await read("second.example.test", () => second.read())).toBe("other");
  });

  it("does not replace a newer read when an earlier request finishes late", async () => {
    const read = recentReads<string>(1_000);

    const pending = read(
      "host",
      () => new Promise<string>((resolve) => setTimeout(() => resolve("old"), 20)),
    );

    vi.advanceTimersByTime(10);
    expect(await read("host", async () => "new")).toBe("new");
    vi.advanceTimersByTime(10);
    expect(await pending).toBe("old");
    expect(await read("host", async () => "unexpected")).toBe("new");
  });

  it("counts time spent reading towards the lifetime", async () => {
    const read = recentReads<string>(1_000);
    const pending = read("host", async () => "old");

    vi.advanceTimersByTime(1_000);
    expect(await pending).toBe("old");
    expect(await read("host", async () => "new")).toBe("new");
  });

  it("reads again after a failed read", async () => {
    const hosts = store();
    const read = recentReads<string | null>(1_000);

    hosts.fail(true);
    await expect(read("app.example.test", () => hosts.read())).rejects.toThrow("R2 is unavailable");
    hosts.fail(false);
    expect(await read("app.example.test", () => hosts.read())).toBe("first");
    expect(hosts.reads).toBe(2);
  });
});

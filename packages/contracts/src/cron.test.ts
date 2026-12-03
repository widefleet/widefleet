import { describe, expect, it } from "vitest";
import { CronError, nextCronOccurrence, parseCron } from "./cron.ts";

const next = (expression: string, after: string) => {
  const occurrence = nextCronOccurrence(parseCron(expression), Date.parse(after));

  return occurrence === null ? null : new Date(occurrence).toISOString();
};

describe("Cron expressions", () => {
  it("numbers weekdays from Sunday, as Cloudflare does", () => {
    // Thursday 2026-12-03: 1-5 is Sunday to Thursday, so Friday and Saturday are skipped.
    expect(next("0 5,6 * * 1-5", "2026-12-03T06:00:00Z")).toBe("2026-12-06T05:00:00.000Z");
    expect(next("0 5,6 * * MON-FRI", "2026-12-03T06:00:00Z")).toBe("2026-12-04T05:00:00.000Z");
    expect(next("0 7 * * mon", "2026-12-03T00:00:00Z")).toBe("2026-12-07T07:00:00.000Z");
    expect(next("0 0 * * L", "2026-12-03T00:00:00Z")).toBe("2026-12-05T00:00:00.000Z");
  });

  it("returns the first occurrence strictly after the given time", () => {
    expect(next("*/5 * * * *", "2026-12-03T12:02:30Z")).toBe("2026-12-03T12:05:00.000Z");
    expect(next("*/5 * * * *", "2026-12-03T12:05:00Z")).toBe("2026-12-03T12:10:00.000Z");
    expect(next("30/15 * * * *", "2026-12-03T12:46:00Z")).toBe("2026-12-03T13:30:00.000Z");
    expect(next("0 0 1 JAN *", "2026-12-03T00:00:00Z")).toBe("2027-01-01T00:00:00.000Z");
  });

  it("unites restricted day-of-month and day-of-week fields", () => {
    expect(next("0 0 1 * MON", "2026-12-01T00:00:00Z")).toBe("2026-12-07T00:00:00.000Z");
    expect(next("0 0 1 * MON", "2026-12-28T00:00:00Z")).toBe("2027-01-01T00:00:00.000Z");
    expect(next("0 0 */10 * MON", "2026-12-07T00:00:00Z")).toBe("2026-12-11T00:00:00.000Z");
  });

  it("supports the month-dependent L, W and # forms", () => {
    expect(next("0 0 L * *", "2028-02-01T00:00:00Z")).toBe("2028-02-29T00:00:00.000Z");
    expect(next("0 0 L-2 * *", "2026-12-01T00:00:00Z")).toBe("2026-12-29T00:00:00.000Z");
    // 2026-05-31 is a Sunday and 2026-01-31 a Saturday.
    expect(next("0 0 LW * *", "2026-05-01T00:00:00Z")).toBe("2026-05-29T00:00:00.000Z");
    expect(next("0 0 LW * *", "2026-01-01T00:00:00Z")).toBe("2026-01-30T00:00:00.000Z");
    // 2026-11-15 is a Sunday; 2026-08-01 is a Saturday, and W stays inside the month.
    expect(next("0 0 15W * *", "2026-11-01T00:00:00Z")).toBe("2026-11-16T00:00:00.000Z");
    expect(next("0 0 1W * *", "2026-07-31T00:00:00Z")).toBe("2026-08-03T00:00:00.000Z");
    expect(next("0 0 * * 6#3", "2026-12-01T00:00:00Z")).toBe("2026-12-18T00:00:00.000Z");
    expect(next("0 0 * * FRIL", "2026-12-01T00:00:00Z")).toBe("2026-12-25T00:00:00.000Z");
  });

  it("finds rare occurrences and reports expressions that never match", () => {
    expect(next("0 0 29 2 *", "2096-03-01T00:00:00Z")).toBe("2104-02-29T00:00:00.000Z");
    expect(next("0 0 30 2 *", "2026-12-03T00:00:00Z")).toBeNull();
  });

  it.each([
    ["0 0 * *", /Expected 5 fields/],
    ["0 0 * * 0", /day of week field has 0 outside 1-7/],
    ["0 0 * * SAT-SUN", /descending range/],
    ["1,* * * * *", /inside a list/],
    ["*/60 * * * *", /step outside 1-59/],
    ["0 24 * * *", /hour field has 24/],
    ["0 0 L-31 * *", /outside 1-30/],
    ["0 0 * * MON#6", /outside 1-5/],
    ["0 0 ? * *", /unreadable value/],
  ])("refuses %s", (expression, message) => {
    expect(() => parseCron(expression)).toThrow(CronError);
    expect(() => parseCron(expression)).toThrow(message);
  });
});

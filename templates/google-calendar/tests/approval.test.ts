import { describe, expect, it } from "vitest";
import { changeQuestion } from "../src/approval.ts";

const message = (input: Parameters<typeof changeQuestion>[3]) =>
  changeQuestion("Google Calendar", "eventsInsert", "send", input, null).inputRequests.approve
    .message;

// The approval runtime is shared by every generated template; it is tested once here.
describe("Approval questions", () => {
  it("shows the input as readable lines without JSON syntax", () => {
    expect(
      message({
        calendarId: "primary",
        sendUpdates: "all",
        body: {
          summary: "Review",
          description: "First line\nSecond line",
          start: { dateTime: "2026-12-02T10:00:00", timeZone: "Europe/Berlin" },
          attendees: [{ email: "a@example.test", optional: true }, { email: "b@example.test" }],
          guestsCanModify: false,
          location: null,
          recurrence: [],
          reminderMinutes: [10, 30],
          html_url: "",
        },
      }),
    ).toBe(
      [
        "Run this Google Calendar action? Creates an event.\nIt can send something to other people.",
        "",
        "Input:",
        "Calendar ID: primary",
        "Send updates: all",
        "Summary: Review",
        "Description: First line",
        "  Second line",
        "Start:",
        "  Date time: 2026-12-02T10:00:00",
        "  Time zone: Europe/Berlin",
        "Attendees:",
        "  - Email: a@example.test",
        "    Optional: yes",
        "  - Email: b@example.test",
        "Guests can modify: no",
        "Location: none",
        "Recurrence: none",
        "Reminder minutes: 10, 30",
        "HTML URL: (empty)",
      ].join("\n"),
    );
  });

  it("lists rows of cells and texts that contain commas one per line", () => {
    expect(
      message({
        values: [
          [1, "a"],
          [2, "b"],
        ],
        tags: ["x, y", "z"],
      }),
    ).toBe(
      [
        "Run this Google Calendar action? Creates an event.\nIt can send something to other people.",
        "",
        "Input:",
        "Values:",
        "  - 1, a",
        "  - 2, b",
        "Tags:",
        "  - x, y",
        "  - z",
      ].join("\n"),
    );
  });

  it("asks without details when the change has no input", () => {
    expect(message({})).toBe(
      "Run this Google Calendar action? Creates an event.\nIt can send something to other people.",
    );
  });

  it("shortens long texts when the input does not fit", () => {
    const text = "x".repeat(5000);
    const asked = message({ body: { content: text } });

    expect(asked).toContain(
      "The input is shortened for review. Approving runs the change with the complete input.",
    );
    expect(asked).toContain(`Content: ${"x".repeat(200)}… (5000 characters)`);
    expect(asked.length).toBeLessThanOrEqual(4096);
  });

  it("gives each value of a long list its own line", () => {
    const ids = Array.from({ length: 250 }, (_, index) => String(1800000000000000 + index));
    const lines = message({ userId: "me", body: { ids } }).split("\n");

    expect(lines).toContain("  - 1800000000000000");
    expect(lines.at(-1)).toMatch(/^… \d+ more lines not shown\.$/);
  });

  it("shows whole lines and counts those that do not fit", () => {
    const asked = message({ values: Array.from({ length: 400 }, (_, row) => [`Row ${row}`, row]) });
    const lines = asked.split("\n");

    expect(asked.length).toBeLessThanOrEqual(4096);
    expect(lines.at(-2)).toMatch(/^  - Row \d+, \d+$/);
    expect(lines.at(-1)).toMatch(/^… \d+ more lines not shown\.$/);
  });

  it("keeps the body apart when its fields share a name with another input", () => {
    expect(message({ range: "Sheet1!A1", body: { range: "Sheet1!B1", values: [[1]] } })).toBe(
      [
        "Run this Google Calendar action? Creates an event.",
        "It can send something to other people.",
        "",
        "Input:",
        "Range: Sheet1!A1",
        "Body:",
        "  Range: Sheet1!B1",
        "  Values:",
        "    - 1",
        "",
      ]
        .join("\n")
        .trimEnd(),
    );
  });
});

import { describe, expect, it } from "vitest";
import { messageParts } from "./message.ts";

describe("question messages", () => {
  it("separates a change's input from the question", () => {
    const input = "Calendar ID: primary\nStart:\n  Date time: 2026-12-02T10:00:00";

    expect(messageParts(`Run this action? Creates an event.\n\nInput:\n${input}`)).toEqual([
      { type: "text", text: "Run this action? Creates an event." },
      { type: "input", text: input, code: false },
    ]);
  });

  it("shows JSON input as code", () => {
    const json = JSON.stringify({ listId: "Leads", body: { Status: "Won" } }, null, 2);

    expect(messageParts(`Run it?\n\nInput:\n${json}`)).toEqual([
      { type: "text", text: "Run it?" },
      { type: "input", text: json, code: true },
    ]);
  });

  it("keeps prose as text", () => {
    expect(messageParts("Ask less?\n\nNow: Always ask\nNew: Never ask")).toEqual([
      { type: "text", text: "Ask less?" },
      { type: "text", text: "Now: Always ask\nNew: Never ask" },
    ]);
    expect(
      messageParts("Send this offer?\n\nDear purchasing team:\nDelivery is included."),
    ).toEqual([
      { type: "text", text: "Send this offer?" },
      { type: "text", text: "Dear purchasing team:\nDelivery is included." },
    ]);
  });
});

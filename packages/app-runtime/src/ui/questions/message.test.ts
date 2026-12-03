import { describe, expect, it } from "vitest";
import { messageParts } from "./message.ts";

describe("question messages", () => {
  it("separates a change's input from the question", () => {
    const json = JSON.stringify({ listId: "Leads", body: { Status: "Won" } }, null, 2);

    expect(
      messageParts(`Run the change "update"? It changes existing data.\n\nInput:\n${json}`),
    ).toEqual([
      { type: "text", text: 'Run the change "update"? It changes existing data.' },
      { type: "json", label: "Input", json },
    ]);
  });

  it("keeps prose and cut-off JSON as text", () => {
    expect(messageParts("Ask less?\n\nNow: Always ask\nNew: Never ask")).toEqual([
      { type: "text", text: "Ask less?" },
      { type: "text", text: "Now: Always ask\nNew: Never ask" },
    ]);
    expect(messageParts('Run it?\n\nInput:\n{ "name": "Rep')).toEqual([
      { type: "text", text: "Run it?" },
      { type: "text", text: 'Input:\n{ "name": "Rep' },
    ]);
  });
});

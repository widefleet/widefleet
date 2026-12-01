import { describe, expect, it } from "vitest";
import { inputResponse } from "@platform/contracts";
import type { z } from "zod";
import { answeredInput, requestedInput } from "./service-input.ts";

const question = requestedInput({
  resultType: "input_required",
  inputRequests: {
    confirm: {
      message: "Send offer 42?",
      requestedSchema: {
        type: "object",
        properties: {
          note: { type: "string", maxLength: 20 },
          priority: { type: "string", enum: ["low", "high"] },
          copies: { type: "integer", minimum: 1 },
        },
        required: ["priority"],
      },
    },
  },
  requestState: { text: "Offer text the person saw" },
});

const answered = (response: z.input<typeof inputResponse>) => {
  if (!question) throw new Error("Expected an input request");

  return answeredInput(
    question.inputRequests,
    { confirm: inputResponse.parse(response) },
    question.requestState,
  );
};

describe("Service input requests", () => {
  it("recognizes questions and leaves other results alone", () => {
    expect(question?.inputRequests["confirm"]?.message).toBe("Send offer 42?");
    expect(requestedInput({ resultType: "complete" })).toBeUndefined();
    expect(requestedInput(null)).toBeUndefined();
    expect(() => requestedInput({ resultType: "input_required", inputRequests: {} })).toThrow(
      "Invalid input request",
    );
  });

  it("returns the provider's state with answers that fit the form", () => {
    expect(answered({ action: "accept", content: { priority: "high", copies: 2 } })).toEqual({
      inputResponses: { confirm: { action: "accept", content: { priority: "high", copies: 2 } } },
      requestState: { text: "Offer text the person saw" },
    });
  });

  it.each([
    {},
    { priority: "urgent" },
    { priority: "low", copies: 0 },
    { priority: "low", note: "x".repeat(21) },
    { priority: "low", extra: true },
  ])("treats an answer that does not fit the form as unanswered: %j", (content) => {
    expect(answered({ action: "accept", content })).toEqual({
      inputResponses: {},
      requestState: { text: "Offer text the person saw" },
    });
  });

  it("passes declines and cancellations through", () => {
    for (const action of ["decline", "cancel"] as const)
      expect(answered({ action })).toMatchObject({ inputResponses: { confirm: { action } } });
  });
});

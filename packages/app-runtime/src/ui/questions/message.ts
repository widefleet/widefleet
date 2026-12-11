/**
 * A question's message in parts the dialog shows differently: prose, and the
 * paragraph a line `Input:` introduces, such as a change's input. Input that is
 * valid JSON shows as code.
 */
export type MessagePart =
  | { type: "text"; text: string }
  | { type: "input"; text: string; code: boolean };

const json = (text: string) => {
  try {
    JSON.parse(text);
  } catch {
    return false;
  }

  return true;
};

export const messageParts = (message: string): MessagePart[] =>
  message.split("\n\n").map((paragraph) => {
    const text = paragraph.startsWith("Input:\n") ? paragraph.slice("Input:\n".length) : "";

    if (!text) return { type: "text", text: paragraph };

    return { type: "input", text, code: json(text) };
  });

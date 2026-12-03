/**
 * A question's message in parts the dialog shows differently: prose, and JSON a
 * paragraph introduces with a line ending in a colon, such as a change's input.
 * Anything that is not valid JSON stays prose, so a shortened message reads as
 * the provider wrote it.
 */
export type MessagePart =
  | { type: "text"; text: string }
  | { type: "json"; label: string; json: string };

const introduced = /^([^\n]+):\n([[{][\s\S]*)$/;

export const messageParts = (message: string): MessagePart[] =>
  message.split("\n\n").map((paragraph) => {
    const match = introduced.exec(paragraph);

    if (!match?.[1] || !match[2]) return { type: "text", text: paragraph };

    try {
      JSON.parse(match[2]);
    } catch {
      return { type: "text", text: paragraph };
    }

    return { type: "json", label: match[1], json: match[2] };
  });

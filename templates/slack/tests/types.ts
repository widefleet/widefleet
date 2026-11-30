// Compiled by `pnpm typecheck`: the results a consuming app sees.
import type Slack from "../src/app.ts";

declare const slack: Slack;

export const examples = async () => {
  const history = await slack.conversationsHistory({ channel: "C0123456789", limit: 50 });

  if (history.status === "connected") {
    for (const message of history.data.messages) {
      const text: string | undefined = message.text;
      void text;
    }

    // A later page continues at the earlier answer's cursor.
    const cursor = history.data.response_metadata?.next_cursor;

    if (cursor) await slack.conversationsHistory({ channel: "C0123456789", cursor });
  }

  const sent = await slack.chatPostMessage({ body: { channel: "C0123456789", text: "Hi" } });

  if (sent.status === "connected") void sent.data.ts;

  if (sent.status === "slack_error") void sent.error.error;

  if (sent.resultType === "input_required") void sent.inputRequests.approve.message;

  // A JSON body takes Block Kit blocks as JSON.
  await slack.chatPostMessage({
    body: {
      channel: "C0123456789",
      blocks: [{ type: "section", text: { type: "mrkdwn", text: "*Hi*" } }],
    },
  });

  // A file's details give the address its content downloads from.
  const info = await slack.filesInfo({ file: "F0123456789" });

  if (info.status === "connected" && info.data.file.url_private_download)
    await slack.downloadFile({ url: info.data.file.url_private_download });

  // @ts-expect-error A message needs its channel.
  await slack.chatPostMessage({ body: { text: "Hi" } });
  // @ts-expect-error Limits are numbers.
  await slack.conversationsList({ limit: "10" });

  const file = await slack.downloadFile({ url: "https://files.slack.com/files-pri/T0-F0/a.png" });

  if (file.status === "connected" && "base64" in file.data) void file.data.base64;
};

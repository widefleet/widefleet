// When this app asks before a change runs: the levels its page and its
// setApprovalLevel method offer, from most to least careful.
import type { Level } from "./approval.ts";

export const approvalLevels = [
  "all_changes",
  "updates_and_deletions",
  "none",
] as const satisfies readonly Level[];

export const defaultApprovalLevel: (typeof approvalLevels)[number] = "updates_and_deletions";

/** What the page says above the levels. */
export const approvalIntro =
  "When apps and agents change your Slack workspace with your account. Reading and searching never ask.";

/** Each level's name and what it asks about, as the page and questions show them. */
export const levelTexts = {
  all_changes: {
    title: "Always ask",
    detail:
      "Every new channel, canvas, List item, reaction, reminder and upload asks first, and so do sending, changing and deleting.",
  },
  updates_and_deletions: {
    title: "Ask except for new content",
    detail:
      "New channels, canvases, List items, reactions, reminders and uploads are created at once. Sending messages and invitations, changing and deleting ask first.",
  },
  none: {
    title: "Never ask",
    detail: "Messages are sent, and content is created, changed and deleted, at once.",
  },
} satisfies Record<(typeof approvalLevels)[number], { title: string; detail: string }>;

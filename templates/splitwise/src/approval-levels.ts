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
  "When apps and agents change your Splitwise account. Reading never asks.";

/** Each level's name and what it asks about, as the page and questions show them. */
export const levelTexts = {
  all_changes: {
    title: "Always ask",
    detail:
      "Every new expense, group, friend and comment asks first, and so do changing, restoring and deleting.",
  },
  updates_and_deletions: {
    title: "Ask except for new entries",
    detail:
      "New expenses, groups, friends and comments are added at once. Changing, restoring and deleting ask first.",
  },
  none: {
    title: "Never ask",
    detail: "Entries are added, changed, restored and deleted at once.",
  },
} satisfies Record<(typeof approvalLevels)[number], { title: string; detail: string }>;

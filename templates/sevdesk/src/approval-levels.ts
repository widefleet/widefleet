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
  "When apps and agents change your sevdesk account with your API token. Reading never asks, except for documents' PDFs and DATEV exports, which can mark documents as sent or enshrine them.";

/** Each level's name and what it asks about, as the page and questions show them. */
export const levelTexts = {
  all_changes: {
    title: "Always ask",
    detail:
      "Every new contact, transaction, part and tag asks first, and so do saving documents, sending, booking, enshrining, changing and deleting.",
  },
  updates_and_deletions: {
    title: "Ask except for new records",
    detail:
      "New contacts, addresses, transactions, parts, tags and documents created from others are created at once. Saving documents, sending, booking, enshrining, changing and deleting ask first.",
  },
  none: {
    title: "Never ask",
    detail:
      "Documents are saved, sent, booked and enshrined, and records are changed and deleted, at once.",
  },
} satisfies Record<(typeof approvalLevels)[number], { title: string; detail: string }>;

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
  "When apps and agents change your Lexware organization with your key. Reading never asks.";

/** Each level's name and what it asks about, as the page and questions show them. */
export const levelTexts = {
  all_changes: {
    title: "Always ask",
    detail:
      "Every new contact, article, draft, voucher, file and webhook asks first, and so do finalizing, changing and deleting.",
  },
  updates_and_deletions: {
    title: "Ask except for new items and drafts",
    detail:
      "New contacts, articles, draft sales vouchers, bookkeeping vouchers, files and webhooks are created at once. Finalized sales vouchers, changes and deletions ask first.",
  },
  none: {
    title: "Never ask",
    detail:
      "Everything runs at once, also finalized invoices and other sales vouchers, which Lexware cannot delete.",
  },
} satisfies Record<(typeof approvalLevels)[number], { title: string; detail: string }>;

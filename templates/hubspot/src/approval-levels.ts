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
  "When apps and agents change your HubSpot records with your account. Reading and searching never ask.";

/** Each level's name and what it asks about, as the page and questions show them. */
export const levelTexts = {
  all_changes: {
    title: "Always ask",
    detail:
      "Every new record, association, property and template asks first, and so do changing, archiving, merging and sending.",
  },
  updates_and_deletions: {
    title: "Ask except for new records",
    detail:
      "New records, associations, properties and templates are created at once. Changing, archiving, merging, enrolling contacts in sequences and booking meetings ask first.",
  },
  none: {
    title: "Never ask",
    detail:
      "Records are created, changed, archived and merged, and emails and invitations sent, at once.",
  },
} satisfies Record<(typeof approvalLevels)[number], { title: string; detail: string }>;

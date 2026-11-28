import type { ApprovalLevel } from "./approval.ts";
import { approvalForm } from "./approval-page.ts";
import { escapeHtml, heading, page } from "./layout.ts";

/** The user's saved key, as the connection page describes it. */
export type KeyState =
  | { status: "none" }
  | { status: "connected" | "rejected"; companyName: string | null; savedAt: number };

/** Why the last key could not be saved. */
export type SaveError = "rejected" | "unavailable";

const day = (time: number) => new Date(time).toISOString().slice(0, 10);

const errors: Record<SaveError, string> = {
  rejected:
    "Lexware did not accept this key. Check that you copied the whole key, or create a new one.",
  unavailable: "Lexware could not be reached to check the key. Try again.",
};

/** The app's page: the key form, then the organization and approvals once a key is saved. */
export const connectionPage = (
  key: KeyState,
  ticket: string | null,
  error: SaveError | null,
  level: ApprovalLevel,
) => {
  const form = `<form method="post" action="/connect" class="card"><label class="field" for="key">${key.status === "none" ? "Public API key" : "New Public API key"}</label><input id="key" name="key" type="password" autocomplete="off" spellcheck="false" required>${ticket ? `<input type="hidden" name="ticket" value="${escapeHtml(ticket)}">` : ""}<button class="${key.status === "connected" ? "outline" : "primary"}">${key.status === "none" ? "Connect Lexware" : "Replace key"}</button></form>
<p class="muted small note">Create a key on the <a href="https://app.lexware.de/addons/public-api">Public API page</a> of Lexware Office and choose what apps may read and change. Lexware shows it only once. The key is stored encrypted and never shown again.</p>`;

  const account =
    key.status === "none"
      ? ""
      : `<section><h2>Organization</h2>
<div class="card row"><div class="status">${key.status === "connected" ? '<span class="dot" aria-hidden="true"></span>' : ""}<div><strong>${escapeHtml(key.companyName ?? "Lexware organization")}</strong><p class="muted small">${key.status === "connected" ? `Connected with the key saved on ${day(key.savedAt)}` : `The key saved on ${day(key.savedAt)} no longer works`}</p></div></div>
<form method="post" action="/disconnect"><button class="ghost">Disconnect</button></form></div>
<p class="muted small note">Disconnecting removes your key from this app. The key keeps working until you revoke it in Lexware Office.</p></section>`;

  return page(
    "Lexware",
    `${heading("Lexware", "Read and write contacts, articles, invoices, quotations and other sales vouchers, bookkeeping vouchers and files.")}
${error ? `<p class="alert" role="alert">${errors[error]}</p>` : key.status === "rejected" ? `<p class="alert" role="alert">Lexware no longer accepts the key you saved on ${day(key.savedAt)}. It expired or was revoked. Create a new key and save it here.</p>` : ""}
${account}
<section>${key.status === "connected" ? "<h2>Replace key</h2>" : key.status === "none" ? "<p>Connect your Lexware organization with a Public API key so apps and agents can use Lexware for you.</p>" : "<h2>New key</h2>"}${form}</section>
${key.status === "connected" ? approvalForm(level) : ""}`,
  );
};

/** Ends a saved connection on this app's page and navigates back to Widefleet. */
export const returnPage = (destination: string) => {
  const url = escapeHtml(destination);

  return page(
    "Lexware",
    `<meta http-equiv="refresh" content="0;url=${url}"><p>Your Lexware organization is connected. <a href="${url}">Return to Widefleet</a></p>`,
  );
};

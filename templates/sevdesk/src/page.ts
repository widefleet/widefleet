import type { ApprovalLevel } from "./approval.ts";
import { approvalForm } from "./approval-page.ts";
import { escapeHtml, heading, page } from "./layout.ts";

/** The user's saved token, as the connection page describes it. */
export type SavedTokenState =
  | { status: "none" }
  | { status: "connected"; savedAt: number }
  | { status: "rejected"; savedAt: number };

/** Why the last token could not be saved. */
export type SaveError = "rejected" | "unavailable";

const day = (time: number) => new Date(time).toISOString().slice(0, 10);

const errors: Record<SaveError, string> = {
  rejected:
    "sevdesk did not accept this API token. Check that you copied the whole token from your settings in sevdesk.",
  unavailable: "sevdesk could not be reached to check the token. Try again.",
};

export const connectionPage = (
  token: SavedTokenState,
  level: ApprovalLevel,
  ticket: string | null,
  error: SaveError | null,
) => {
  const returning = ticket
    ? `<input type="hidden" name="ticket" value="${escapeHtml(ticket)}">`
    : "";

  // On the way back to a calling page, the person can leave without a token.
  const cancel = ticket
    ? `<p class="small note"><a href="/connect/complete?ticket=${escapeHtml(ticket)}&amp;error=cancelled">Cancel and go back</a></p>`
    : "";

  const form = `<form method="post" action="/connect" class="card"><label class="field" for="token">${token.status === "none" ? "API token" : "New API token"}</label><input id="token" name="token" type="password" autocomplete="off" spellcheck="false" required>${returning}<button class="${token.status === "connected" ? "outline" : "primary"}">${token.status === "none" ? "Connect sevdesk" : "Replace token"}</button></form>
<p class="muted small note">Copy your API token from your settings in sevdesk. sevdesk gives one to each administrator from the Buchhaltung Pro plan. The token is stored encrypted and never shown again.</p>`;

  const account =
    token.status === "none"
      ? ""
      : `<section><h2>Account</h2>
<div class="card row"><div class="status">${token.status === "connected" ? '<span class="dot" aria-hidden="true"></span>' : ""}<div><strong>sevdesk account</strong><p class="muted small">${token.status === "connected" ? `Connected with the token saved on ${day(token.savedAt)}` : `The token saved on ${day(token.savedAt)} no longer works`}</p></div></div>
<form method="post" action="/disconnect"><button class="ghost">Disconnect</button></form></div>
${token.status === "connected" ? '<p class="muted small note">Disconnecting removes your token from this app. It keeps working in sevdesk until you generate a new one there.</p>' : ""}</section>`;

  return page(
    "sevdesk",
    `${heading("sevdesk", "Work with contacts, invoices, orders, credit notes, vouchers, bank transactions, parts and DATEV exports.")}
${error ? `<p class="alert" role="alert">${errors[error]}</p>` : token.status === "rejected" ? `<p class="alert" role="alert">sevdesk no longer accepts the token you saved on ${day(token.savedAt)}. A new token was generated or the user was removed. Save your current token here.</p>` : ""}
${account}
<section>${token.status === "connected" ? "<h2>Replace token</h2>" : token.status === "none" ? "<p>Connect your sevdesk account with your API token so apps and agents can work in sevdesk for you.</p>" : "<h2>New token</h2>"}${form}</section>${cancel}
${token.status === "connected" ? approvalForm(level) : ""}`,
  );
};

/** Ends a saved connection on this app's page and navigates back to the calling page. */
export const returnPage = (destination: string) => {
  const url = escapeHtml(destination);

  return page(
    "sevdesk",
    `<meta http-equiv="refresh" content="0;url=${url}"><p>Your sevdesk account is connected. <a href="${url}">Continue</a></p>`,
  );
};

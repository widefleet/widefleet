import type { ApprovalLevel } from "./approval.ts";
import { approvalForm } from "./approval-page.ts";
import {
  authorizationPage as continuePage,
  copyable,
  escapeHtml,
  heading,
  page,
  secretNames,
} from "./layout.ts";

/** The app's page: setup until the OAuth client is set, then the account and approvals. */
export const connectionPage = (
  account: string | null,
  missing: string[],
  origin: string,
  failed: boolean,
  level: ApprovalLevel,
) => {
  const setup = `<section><h2>Finish setup</h2>
<p class="muted">An administrator registers a Splitwise app for this app before anyone can connect.</p>
<ol class="card steps">
<li><a href="https://secure.splitwise.com/apps" target="_blank" rel="noreferrer">Register an app with Splitwise</a> from an account with an active Splitwise Pro subscription. If the subscription lapses, everyone loses access through the app until it is renewed. The organization that registers it accepts Splitwise's API Terms of Use for it.</li>
<li>Enter this callback URL: ${copyable(`${origin}/auth/callback/splitwise`)}</li>
<li>Set its consumer key and consumer secret as ${secretNames(missing)} on this app's Secrets page in Widefleet.</li>
</ol></section>`;

  const connected = (name: string) => `<section><h2>Account</h2>
<div class="card row"><div class="status"><span class="dot" aria-hidden="true"></span><div><strong>${escapeHtml(name)}</strong><p class="muted small">Connected Splitwise account</p></div></div>
<div class="actions">${missing.length ? "" : '<form method="post" action="/connect"><button class="outline">Reconnect</button></form>'}<form method="post" action="/disconnect"><button class="ghost">Disconnect</button></form></div></div></section>
${approvalForm(level)}`;

  const disconnected = `<section><div class="card stack"><p>Connect your Splitwise account so apps and agents can use Splitwise for you.</p>
<form method="post" action="/connect"><button class="primary">Connect Splitwise</button></form></div></section>`;

  return page(
    "Splitwise",
    `${heading("Splitwise", "Read and change your expenses, groups, friends and comments.")}
${failed ? '<p class="alert" role="alert">The connection could not be completed. Try again. To switch accounts, disconnect the current account first.</p>' : ""}
${missing.length ? setup : ""}
${account ? connected(account) : missing.length ? "" : disconnected}`,
  );
};

export const authorizationPage = (destination: string, cookies: string[]) =>
  continuePage("Splitwise", destination, cookies);

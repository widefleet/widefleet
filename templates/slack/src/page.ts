import type { ApprovalChoices } from "./approval.ts";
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
  approval: ApprovalChoices,
) => {
  const setup = `<section><h2>Finish setup</h2>
<p class="muted">An administrator creates a Slack app for this app before anyone can connect.</p>
<ol class="card steps">
<li>In <a href="https://api.slack.com/apps?new_app=1" target="_blank" rel="noopener">Slack's app settings</a>, create an app from the manifest in this app's template description, in the workspace your people use.</li>
<li>Add this redirect URL under <strong>OAuth &amp; Permissions</strong>: ${copyable(`${origin}/auth/callback/slack`)}</li>
<li>Set ${secretNames(missing)} on this app's Secrets page in Widefleet, from the Slack app's <strong>Basic Information</strong>.</li>
</ol></section>`;

  const connected = (name: string) => `<section><h2>Account</h2>
<div class="card row"><div class="status"><span class="dot" aria-hidden="true"></span><div><strong>${escapeHtml(name)}</strong><p class="muted small">Connected Slack account</p></div></div>
<div class="actions">${missing.length ? "" : '<form method="post" action="/connect"><button class="outline">Reconnect</button></form>'}<form method="post" action="/disconnect"><button class="ghost">Disconnect</button></form></div></div></section>
${approvalForm(approval)}`;

  const disconnected = `<section><div class="card stack"><p>Connect your Slack account so apps and agents can use Slack for you.</p>
<form method="post" action="/connect"><button class="primary">Connect Slack</button></form></div></section>`;

  return page(
    "Slack",
    `${heading("Slack", "Read and send messages, search, and work with channels, files, canvases and Lists as yourself.")}
${failed ? '<p class="alert" role="alert">The connection could not be completed. Try again. To switch accounts, disconnect the current account first.</p>' : ""}
${missing.length ? setup : ""}
${account ? connected(account) : missing.length ? "" : disconnected}`,
  );
};

export const authorizationPage = (destination: string, cookies: string[]) =>
  continuePage("Slack", destination, cookies);

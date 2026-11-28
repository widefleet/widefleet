import type { ApprovalLevel } from "./approval.ts";
import { approvalForm } from "./approval-page.ts";
import {
  authorizationPage as continuePage,
  escapeHtml,
  heading,
  page,
  secretNames,
} from "./layout.ts";

/** The app's page: setup until the OAuth app is set, then the account and approvals. */
export const connectionPage = (
  account: string | null,
  missing: string[],
  failed: boolean,
  level: ApprovalLevel,
) => {
  const setup = `<section><h2>Finish setup</h2>
<p class="muted">An administrator creates your organization's HubSpot app before anyone can connect. It needs the HubSpot CLI and the Developer tools access permission in HubSpot.</p>
<ol class="card steps">
<li>Install the HubSpot CLI and sign in to your HubSpot account with <code>npm install -g @hubspot/cli</code> and <code>hs account auth</code>.</li>
<li>Download <a href="/setup/hsproject.json" download>hsproject.json</a> into a new folder and <a href="/setup/app-hsmeta.json" download>app-hsmeta.json</a> into its <code>src/app</code> folder. Then run <code>hs project upload</code> in the folder.</li>
<li>In HubSpot, open <strong>Development</strong>, then the <strong>widefleet-hubspot</strong> project and its <strong>Widefleet</strong> app. On the <strong>Distribution</strong> tab, add your HubSpot account as an approved account.</li>
<li>On the <strong>Auth</strong> tab, copy the client ID and client secret and set ${secretNames(missing)} on this app's Secrets page in Widefleet.</li>
</ol></section>`;

  const connected = (name: string) => `<section><h2>Account</h2>
<div class="card row"><div class="status"><span class="dot" aria-hidden="true"></span><div><strong>${escapeHtml(name)}</strong><p class="muted small">Connected HubSpot user</p></div></div>
<div class="actions">${missing.length ? "" : '<form method="post" action="/connect"><button class="outline">Reconnect</button></form>'}<form method="post" action="/disconnect"><button class="ghost">Disconnect</button></form></div></div></section>
${approvalForm(level)}`;

  const disconnected = `<section><div class="card stack"><p>Connect your HubSpot user so apps and agents can use HubSpot for you, with your HubSpot permissions.</p>
<form method="post" action="/connect"><button class="primary">Connect HubSpot</button></form></div></section>`;

  return page(
    "HubSpot",
    `${heading("HubSpot", "Work with contacts, companies, deals, tickets and the rest of your CRM, notes, tasks, calls, emails and meetings, properties, pipelines, sequences, email templates and workflows.")}
${failed ? '<p class="alert" role="alert">The connection could not be completed. Try again. To switch accounts, disconnect the current account first.</p>' : ""}
${missing.length ? setup : ""}
${account ? connected(account) : missing.length ? "" : disconnected}`,
  );
};

export const authorizationPage = (destination: string, cookies: string[]) =>
  continuePage("HubSpot", destination, cookies);

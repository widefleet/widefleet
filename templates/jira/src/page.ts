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
<p class="muted">An administrator creates an Atlassian OAuth 2.0 app for this app before anyone can connect.</p>
<ol class="card steps">
<li>In Atlassian's developer console, create an OAuth 2.0 integration.</li>
<li>Under Permissions, add the Jira API with every classic scope, the User identity API, and the Jira Software scopes for boards, sprints, epics and issues.</li>
<li>Under Authorization, set this callback URL: ${copyable(`${origin}/auth/callback/atlassian`)}</li>
<li>Under Distribution, turn on sharing so people outside your developer account can connect.</li>
<li>Set ${secretNames(missing)} on this app's Secrets page in Widefleet.</li>
</ol></section>`;

  const connected = (name: string) => `<section><h2>Account</h2>
<div class="card row"><div class="status"><span class="dot" aria-hidden="true"></span><div><strong>${escapeHtml(name)}</strong><p class="muted small">Connected Atlassian account</p></div></div>
<div class="actions">${missing.length ? "" : '<form method="post" action="/connect"><button class="outline">Add a site</button></form>'}<form method="post" action="/disconnect"><button class="ghost">Disconnect</button></form></div></div></section>
${approvalForm(approval)}`;

  const disconnected = `<section><div class="card stack"><p>Connect your Atlassian account so apps and agents can use Jira for you. Atlassian then asks which site to connect.</p>
<form method="post" action="/connect"><button class="primary">Connect Jira</button></form></div></section>`;

  return page(
    "Jira",
    `${heading("Jira", "Work with issues, projects, boards, sprints and Jira's settings.")}
${failed ? '<p class="alert" role="alert">The connection could not be completed. Try again. To switch accounts, disconnect the current account first.</p>' : ""}
${missing.length ? setup : ""}
${account ? connected(account) : missing.length ? "" : disconnected}`,
  );
};

export const authorizationPage = (destination: string, cookies: string[]) =>
  continuePage("Jira", destination, cookies);

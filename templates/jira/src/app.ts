import { WorkerEntrypoint } from "cloudflare:workers";
import { JiraApi } from "./api.ts";
import type { ApprovalLevel } from "./approval.ts";
import { changeApprovalLevel, readApprovalLevel, approvalPageRequest } from "./approval-methods.ts";
import { accountConnection } from "./connection.ts";
import type { Environment, Properties } from "./context.ts";

/**
 * Use the current user's Jira sites through Jira's REST API: the Jira platform
 * API and the Jira Software API for boards, sprints, epics and the backlog.
 * Each offered operation is a method. Reading never asks; methods that create,
 * change, delete or send ask the user first according to their approval level.
 *
 * @remarks
 * Every method takes the site's `cloudId`: `listSites` lists the sites the
 * person connected, with each site's `id`, `name` and `url`. Atlassian's
 * consent screen adds one site at a time; the person adds another site by
 * connecting again. Jira's own permissions decide what the person may see and
 * change there.
 *
 * Inputs and results keep Jira's field names, in version 3 of the platform API,
 * where rich text such as an issue's `description` or a comment's `body` is an
 * Atlassian Document Format object (`{ type: "doc", version: 1, content: [...] }`).
 * Search issues with `searchAndReconsileIssuesUsingJql` (`/rest/api/3/search/jql`),
 * which pages with `nextPageToken`; most other lists page with `startAt` and
 * `maxResults` and answer `isLast` or `total`. Fields are read and set by their
 * ID, such as `summary` or `customfield_10016`; `getFields` lists them.
 * `getAgileIssue` and `getBoardConfiguration` are Jira Software's own
 * `getIssue` and `getConfiguration`.
 *
 * Attachments upload with `addAttachment` as files of the field `file`
 * (`{ mimeType, base64 }`), and `getAttachmentContent` with `redirect: false`
 * answers the file itself. Avatars upload as an image (`{ mimeType, base64 }`).
 * Plan changes take a JSON Patch as text with `contentType`
 * `application/json-patch+json`. Operations that start a task answer with the
 * task, whose progress `getTask` reads.
 *
 * A result with a `connectUrl`, such as `connection_required`, means the user
 * still has to connect, reconnect or set up their account. Show `connectUrl` as
 * a link: they connect there and come back to your app.
 *
 * @example
 * ```ts
 * const sites = await env.JIRA.listSites();
 * if (sites.status === "connected" && sites.data[0]) {
 *   const found = await env.JIRA.searchAndReconsileIssuesUsingJql({
 *     cloudId: sites.data[0].id,
 *     jql: "assignee = currentUser() AND statusCategory != Done",
 *     fields: ["summary", "status"],
 *   });
 *   if (found.status === "connected")
 *     for (const issue of found.data.issues ?? []) console.log(issue.key);
 * } else if ("connectUrl" in sites) {
 *   // Show sites.connectUrl as a link to connect the account.
 * }
 * ```
 */
export default class Jira extends JiraApi {
  /** Check account setup and linking. Connect the Atlassian account on this app's page. */
  async connectionStatus() {
    return accountConnection(this.env, this.ctx.props).status();
  }

  /**
   * The Jira sites the person connected, with the `id` every method takes as
   * `cloudId`, the site's `name` and `url`, and the scopes granted there.
   */
  async listSites() {
    return accountConnection(this.env, this.ctx.props).sites();
  }

  /** The current user's approval level, which decides when changes ask first. */
  async approvalLevel() {
    return readApprovalLevel(this.env, this.ctx.props);
  }

  /**
   * Set when the current user is asked before changes run. Asking more takes
   * effect at once; asking less asks the user to confirm.
   */
  async setApprovalLevel(input: { level: ApprovalLevel }) {
    return changeApprovalLevel("Jira", this.env, this.ctx.props, input);
  }

  override async fetch(request: Request) {
    return (
      (await approvalPageRequest(this.env, this.ctx.props, request)) ??
      accountConnection(this.env, this.ctx.props).fetch(request)
    );
  }
}

/** Personal account controls used by Widefleet's My connections page. */
export class UserConnection extends WorkerEntrypoint<Environment, Properties> {
  async status() {
    return accountConnection(this.env, this.ctx.props).personalStatus();
  }

  async prepare(input: { completionUrl: string }) {
    return accountConnection(this.env, this.ctx.props).prepare(input);
  }

  async disconnect() {
    return accountConnection(this.env, this.ctx.props).disconnect();
  }
}

import { WorkerEntrypoint } from "cloudflare:workers";
import { GoogleSearchConsoleApi } from "./api.ts";
import type { ApprovalLevel } from "./approval.ts";
import { changeApprovalLevel, readApprovalLevel, approvalPageRequest } from "./approval-methods.ts";
import { accountConnection } from "./connection.ts";
import type { Environment, Properties } from "./context.ts";

/**
 * Use the current user's Google Search Console account through the Google Search
 * Console API. Each method of the API is a method here. Reading never asks;
 * methods that add, change or remove properties and sitemaps ask the user first
 * according to their approval level.
 *
 * @remarks
 * Methods that return data take the fields to return as a selection, which
 * becomes Google's `fields` parameter; the result has exactly those fields.
 * `siteUrl` names a property as Search Console lists it: `https://example.com/`
 * for a URL-prefix property or `sc-domain:example.com` for a domain property.
 * Pass it as it is; the app encodes it for the request.
 *
 * A result with a `connectUrl`, such as `connection_required`, means the user
 * still has to connect, reconnect or set up their account. Show `connectUrl` as
 * a link: they connect there and come back to your app.
 *
 * @example
 * ```ts
 * const report = await env.SEARCH_CONSOLE.searchanalyticsQuery(
 *   {
 *     siteUrl: "sc-domain:example.com",
 *     body: { startDate: "2026-11-01", endDate: "2026-11-27", dimensions: ["query"], rowLimit: 10 },
 *   },
 *   { rows: { keys: true, clicks: true, impressions: true, position: true } },
 * );
 * if (report.status === "connected") {
 *   for (const row of report.data.rows ?? []) console.log(row.keys?.[0], row.clicks);
 * } else if ("connectUrl" in report) {
 *   // Show report.connectUrl as a link to connect the account.
 * }
 * ```
 */
export default class GoogleSearchConsole extends GoogleSearchConsoleApi {
  /** Check account setup and linking. Connect the Google Search Console account on this app's page. */
  async connectionStatus() {
    return accountConnection(this.env, this.ctx.props).status();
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
    return changeApprovalLevel("Google Search Console", this.env, this.ctx.props, input);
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

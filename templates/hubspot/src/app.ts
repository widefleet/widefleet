import { WorkerEntrypoint } from "cloudflare:workers";
import { HubSpotApi } from "./api.ts";
import type { ApprovalLevel } from "./approval.ts";
import { changeApprovalLevel, readApprovalLevel, approvalPageRequest } from "./approval-methods.ts";
import { accountConnection } from "./connection.ts";
import type { Environment, Properties } from "./context.ts";

/**
 * Use the current user's HubSpot account through HubSpot's API, with the
 * user's own HubSpot permissions. Each offered operation is a method. Reading
 * and searching never ask; methods that change records ask the user first
 * according to their approval level.
 *
 * @remarks
 * Inputs and results keep HubSpot's field names. A record has an `id` and
 * `properties`, whose values are strings; name the `properties` to return,
 * since HubSpot returns only a few by default. `listProperties` names an
 * object type's properties. Lists take `limit` and `after`, the next page's
 * `paging.next.after`. Searches take `filterGroups`, `sorts`, `properties`,
 * `limit` and `after`, `"0"` for the first page.
 *
 * CRM objects have their own methods, such as `searchDeals` and
 * `createNote`. The `Object` methods, such as `getObject`, take any object
 * type by name or ID, such as `contacts`, `0-3` or a custom object's
 * `2-12345`. `createDefaultAssociation` and `createAssociation` associate two
 * records.
 *
 * A `hubspot_error` keeps HubSpot's `category`, such as `OBJECT_NOT_FOUND`
 * or `VALIDATION_ERROR`. `MISSING_SCOPES` means the user's HubSpot permissions
 * or the account's subscription do not allow the call.
 *
 * A result with a `connectUrl`, such as `connection_required`, means the user
 * still has to connect, reconnect or set up their account. Show `connectUrl` as
 * a link: they connect there and come back to your app.
 *
 * @example
 * ```ts
 * const found = await env.HUBSPOT.searchContacts({
 *   body: {
 *     filterGroups: [{ filters: [{ propertyName: "email", operator: "EQ", value: "ada@example.com" }] }],
 *     properties: ["firstname", "lastname", "email"],
 *     sorts: [],
 *     limit: 10,
 *     after: "0",
 *   },
 * });
 * if (found.status === "connected") {
 *   for (const contact of found.data.results) {
 *     console.log(contact.id, contact.properties["firstname"]);
 *   }
 * } else if ("connectUrl" in found) {
 *   // Show found.connectUrl as a link to connect the account.
 * }
 * ```
 */
export default class HubSpot extends HubSpotApi {
  /** Check account setup and linking. Connect the HubSpot account on this app's page. */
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
    return changeApprovalLevel("HubSpot", this.env, this.ctx.props, input);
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

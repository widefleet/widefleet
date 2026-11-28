import { WorkerEntrypoint } from "cloudflare:workers";
import { LexwareApi } from "./api.ts";
import type { ApprovalLevel } from "./approval.ts";
import { changeApprovalLevel, readApprovalLevel, saveApprovalLevel } from "./approval-methods.ts";
import { keyConnection } from "./connection.ts";
import type { Environment, Properties } from "./context.ts";

/**
 * Use the current user's Lexware Office organization through the Lexware API:
 * contacts, articles, quotations, order confirmations, delivery notes,
 * invoices, credit notes, dunnings, bookkeeping vouchers, files, payments and
 * event subscriptions. Each operation of Lexware's API reference is a method.
 * Reading never asks; changes ask the user first according to their approval
 * level.
 *
 * @remarks
 * Inputs and results keep Lexware's field names. Sales vouchers are created
 * as drafts; `finalize: true` creates them open, which enters them in the
 * books, so it asks unless the approval level is `none`. Updates send the
 * resource's current `version`, and an outdated one answers 409. Paged lists
 * take `page` (from 0) and `size`, and answer with `content` and `totalPages`.
 * Lexware allows about two requests per second and answers `rate_limited`
 * beyond that.
 *
 * Downloads such as `downloadInvoiceFile` return the file with its
 * `contentType`; `accept: "application/xml"` returns an XRechnung's XML.
 * Uploads such as `uploadFile` take `{ mimeType, base64 }`. The key's scopes,
 * chosen when the person created it, decide what it reaches: a method outside
 * them returns `permission_required`.
 *
 * @example
 * ```ts
 * const open = await env.LEXWARE.getVoucherlist({
 *   voucherType: "invoice",
 *   voucherStatus: "open,overdue",
 *   size: 50,
 * });
 * if (open.status === "connected") {
 *   for (const voucher of open.data.content ?? []) {
 *     console.log(voucher.voucherNumber, voucher.contactName, voucher.openAmount);
 *   }
 * }
 * ```
 */
export default class Lexware extends LexwareApi {
  /** Check whether the user saved a Public API key. Save it on this app's page. */
  async connectionStatus() {
    return keyConnection(this.env, this.ctx.props).status();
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
    return changeApprovalLevel("Lexware", this.env, this.ctx.props, input);
  }

  override async fetch(request: Request) {
    return (
      (await saveApprovalLevel(this.env, this.ctx.props, request)) ??
      keyConnection(this.env, this.ctx.props).fetch(request)
    );
  }
}

/** Personal account controls used by Widefleet's My connections page. */
export class UserConnection extends WorkerEntrypoint<Environment, Properties> {
  async status() {
    return keyConnection(this.env, this.ctx.props).personalStatus();
  }

  async prepare(input: { completionUrl: string }) {
    return keyConnection(this.env, this.ctx.props).prepare(input);
  }

  async disconnect() {
    return keyConnection(this.env, this.ctx.props).disconnect();
  }
}

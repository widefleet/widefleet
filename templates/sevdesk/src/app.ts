import { WorkerEntrypoint } from "cloudflare:workers";
import { SevdeskApi } from "./api.ts";
import type { ApprovalLevel } from "./approval.ts";
import { changeApprovalLevel, readApprovalLevel, saveApprovalLevel } from "./approval-methods.ts";
import { tokenConnection } from "./connection.ts";
import type { Environment, Properties } from "./context.ts";

/**
 * Use the current user's sevdesk account through the sevdesk API: contacts,
 * invoices, orders, credit notes, vouchers, bank accounts and transactions,
 * parts, tags, receipt guidance, and CSV and DATEV exports. Each offered
 * operation is a method. Reading never asks; changes ask the user first
 * according to their approval level.
 *
 * @remarks
 * Inputs and results keep sevdesk's field names, and results come in sevdesk's
 * envelope: `data.objects` holds the object or the list. Related objects are
 * named by ID and model, such as `{ id: 12, objectName: "Contact" }`, and
 * `embed`, such as `["contact"]`, returns them in full. Lists take `limit`
 * (up to 1000) and `offset`; `countAll: true` adds `total`, the number of all
 * matching entries, as a string.
 *
 * Documents are created and updated with `saveInvoice`, `saveOrder`,
 * `saveCreditNote` and `saveVoucher`, which take the document with its
 * positions. Invoices and credit notes start as drafts; sending, booking and
 * resetting change their status, and enshrining cannot be undone. With
 * sevdesk-Update 2.0, which `getBookkeepingSystemVersion` reports, documents use
 * `taxRule` instead of `taxType`, and the receipt guidance names the accounts,
 * tax rules and rates a voucher may use. `getNextSequenceNumber` returns the next
 * invoice or credit note number.
 *
 * PDFs and exports return their file's content in base64. Reading an order's
 * PDF commits the order, and an invoice's or credit note's PDF can mark it as
 * sent unless `preventSendBy` is true, so reading a PDF asks like a change. `uploadVoucherFile` takes `{ mimeType, base64
 * }` and returns the file name `saveVoucher` attaches.
 *
 * @example
 * ```ts
 * const invoices = await env.SEVDESK.listInvoices({ status: 200, limit: 50 });
 * if (invoices.status === "connected") {
 *   for (const invoice of invoices.data.objects ?? []) {
 *     console.log(invoice.invoiceNumber, invoice.invoiceDate, invoice.sumGross);
 *   }
 * }
 * ```
 */
export default class Sevdesk extends SevdeskApi {
  /** Check whether the user saved an API token sevdesk accepts. Save it on this app's page. */
  async connectionStatus() {
    return tokenConnection(this.env, this.ctx.props).status();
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
    return changeApprovalLevel("sevdesk", this.env, this.ctx.props, input);
  }

  override async fetch(request: Request) {
    return (
      (await saveApprovalLevel(this.env, this.ctx.props, request)) ??
      tokenConnection(this.env, this.ctx.props).fetch(request)
    );
  }
}

/** Personal account controls used by Widefleet's My connections page. */
export class UserConnection extends WorkerEntrypoint<Environment, Properties> {
  async status() {
    return tokenConnection(this.env, this.ctx.props).personalStatus();
  }

  async prepare(input: { completionUrl: string }) {
    return tokenConnection(this.env, this.ctx.props).prepare(input);
  }

  async disconnect() {
    return tokenConnection(this.env, this.ctx.props).disconnect();
  }
}

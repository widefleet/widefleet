// How the template generator offers the Lexware API: every operation of
// Lexware's API reference, which a Public API key reaches with the scopes the
// person chose for it. The reference gives the operations no IDs, so each is
// listed by its method and path, with its method name and, for changes, the
// change it makes.
import { docsPage, download } from "./openapi.ts";

/** Where the generator reads the API, and the names of the generated code. */
export const generator = {
  kind: "openapi",
  source: docsPage,
  service: {
    name: "Lexware",
    className: "LexwareApi",
    result: "LexwareResult",
    properties: "LexwareProperties",
  },
} as const;

// Lexware publishes its reference as an HTML page, which scripts/openapi.ts reads.
export { download };

// Downloads answer with the file as the media type the person asks for.
const accept = {
  accept: {
    name: "Accept",
    description:
      "The media type of the file: `*/*` for the default representation, `application/pdf`, or `application/xml` for an XRechnung's XML. Bookkeeping vouchers also offer `image/png` and `image/jpeg`.",
  },
};

export const operations = {
  // Articles
  "POST /v1/articles": { name: "createArticle", change: "create" },
  "GET /v1/articles/{id}": { name: "getArticle" },
  "PUT /v1/articles/{id}": { name: "updateArticle", change: "update" },
  "DELETE /v1/articles/{id}": { name: "deleteArticle", change: "delete" },
  "GET /v1/articles": { name: "listArticles" },

  // Contacts
  "POST /v1/contacts": { name: "createContact", change: "create" },
  "GET /v1/contacts/{id}": { name: "getContact" },
  "PUT /v1/contacts/{id}": { name: "updateContact", change: "update" },
  "GET /v1/contacts": { name: "listContacts" },

  // Countries, payment conditions, posting categories, print layouts and the profile
  "GET /v1/countries": { name: "listCountries" },
  "GET /v1/payment-conditions": { name: "listPaymentConditions" },
  "GET /v1/posting-categories": { name: "listPostingCategories" },
  "GET /v1/print-layouts": { name: "listPrintLayouts" },
  "GET /v1/profile": { name: "getProfile" },

  // Credit notes
  "POST /v1/credit-notes": { name: "createCreditNote", change: "create" },
  "GET /v1/credit-notes/{id}": { name: "getCreditNote" },
  "GET /v1/credit-notes/{id}/document": { name: "renderCreditNoteDocument" },
  "GET /v1/credit-notes/{id}/file": { name: "downloadCreditNoteFile", headers: accept },

  // Delivery notes
  "POST /v1/delivery-notes": { name: "createDeliveryNote", change: "create" },
  "GET /v1/delivery-notes/{id}": { name: "getDeliveryNote" },
  "GET /v1/delivery-notes/{id}/document": { name: "renderDeliveryNoteDocument" },
  "GET /v1/delivery-notes/{id}/file": { name: "downloadDeliveryNoteFile", headers: accept },

  // Dunnings
  "POST /v1/dunnings": { name: "createDunning", change: "create" },
  "GET /v1/dunnings/{id}": { name: "getDunning" },
  "GET /v1/dunnings/{id}/document": { name: "renderDunningDocument" },
  "GET /v1/dunnings/{id}/file": { name: "downloadDunningFile", headers: accept },

  // Down payment invoices
  "GET /v1/down-payment-invoices/{id}": { name: "getDownPaymentInvoice" },
  "GET /v1/down-payment-invoices/{id}/file": {
    name: "downloadDownPaymentInvoiceFile",
    headers: accept,
  },

  // Event subscriptions
  "POST /v1/event-subscriptions": { name: "createEventSubscription", change: "create" },
  "GET /v1/event-subscriptions/{subscriptionId}": { name: "getEventSubscription" },
  "GET /v1/event-subscriptions": { name: "listEventSubscriptions" },
  "DELETE /v1/event-subscriptions/{subscriptionId}": {
    name: "deleteEventSubscription",
    change: "delete",
  },

  // Files
  "POST /v1/files": { name: "uploadFile", change: "create" },
  "GET /v1/files/{id}": { name: "downloadFile", headers: accept },

  // Invoices
  "POST /v1/invoices": { name: "createInvoice", change: "create" },
  "GET /v1/invoices/{id}": { name: "getInvoice" },
  "GET /v1/invoices/{id}/document": { name: "renderInvoiceDocument" },
  "GET /v1/invoices/{id}/file": { name: "downloadInvoiceFile", headers: accept },

  // Order confirmations
  "POST /v1/order-confirmations": { name: "createOrderConfirmation", change: "create" },
  "GET /v1/order-confirmations/{id}": { name: "getOrderConfirmation" },
  "GET /v1/order-confirmations/{id}/document": { name: "renderOrderConfirmationDocument" },
  "GET /v1/order-confirmations/{id}/file": {
    name: "downloadOrderConfirmationFile",
    headers: accept,
  },

  // Payments
  "GET /v1/payments/{voucherId}": { name: "getPayments" },

  // Quotations
  "POST /v1/quotations": { name: "createQuotation", change: "create" },
  "GET /v1/quotations/{id}": { name: "getQuotation" },
  "GET /v1/quotations/{id}/document": { name: "renderQuotationDocument" },
  "GET /v1/quotations/{id}/file": { name: "downloadQuotationFile", headers: accept },

  // Recurring templates
  "GET /v1/recurring-templates/{id}": { name: "getRecurringTemplate" },
  "GET /v1/recurring-templates": { name: "listRecurringTemplates" },

  // Voucher list and bookkeeping vouchers
  "GET /v1/voucherlist": { name: "getVoucherlist" },
  "POST /v1/vouchers": { name: "createVoucher", change: "create" },
  "GET /v1/vouchers/{id}": { name: "getVoucher" },
  "PUT /v1/vouchers/{id}": { name: "updateVoucher", change: "update" },
  "GET /v1/vouchers": { name: "filterVouchers" },
  // A receipt attached to a voucher changes the voucher.
  "POST /v1/vouchers/{id}/files": { name: "uploadVoucherFile", change: "update" },
};

// How the template generator offers the sevdesk API: the connected user's
// contacts, invoices, orders, credit notes, vouchers, banking, parts, tags and
// exports. This file lists the operations the template offers, by operation ID,
// with their method names. Operations that change data name the change they
// make, which decides when they ask the user first (see src/approval.ts). Some
// reads can change data too: an order's PDF commits the order, an invoice's or
// credit note's PDF can mark it as sent unless `preventSendBy` is true, and a
// DATEV export can enshrine what it exports, so they ask like changes.
//
// sevdesk documents more query parameters in its reference's text than in the
// operations: pagination, `countAll` and `embed` for lists, `embed` for single
// objects, and the filters of contacts, invoices, orders, credit notes and
// vouchers. They are added here from that text. Exports and reports take their
// query as `sevQuery[...]` parameters, which are listed one by one.
//
// sevdesk's description also gets some things wrong that its reference's text
// gets right; `patches` corrects them, see there.
//
// Not offered: the deprecated DATEV export, which `startDatevCsvExport`
// replaces. The `download` flag of PDFs, exports and reports is left out: the
// answer then is the file instead of JSON, and the JSON answer already holds
// the file's content in base64.

/** Where the generator reads the API, and the names of the generated code. */
export const generator = {
  kind: "openapi",
  // The YAML file sevdesk's reference pages at api.sevdesk.de render.
  source: "https://api.sevdesk.de/openapi.yaml",
  service: {
    name: "sevdesk",
    className: "SevdeskApi",
    result: "SevdeskResult",
    properties: "SevdeskProperties",
  },
} as const;

export type Change = "create" | "update" | "delete" | "send";

// The OpenAPI schemas the added parameters use.
type Value = {
  type: "string" | "integer" | "number" | "boolean";
  format?: string;
  enum?: readonly string[];
  description?: string;
  minimum?: number;
  maximum?: number;
};

type List = { type: "array"; description?: string; items: Value };

type Schema = Value | List;

const query = (name: string, description: string, schema: Schema, required = false) => ({
  name,
  in: "query",
  description,
  required,
  schema,
});

const text: Value = { type: "string" };

const integer: Value = { type: "integer" };

const flag: Value = { type: "boolean" };

const timestamp: Value = { type: "integer", description: "A Unix timestamp in seconds." };

const sortOrder: Value = { type: "string", enum: ["ASC", "DESC"] };

// sevdesk names a related object by its ID and model name, as `contact[id]`
// and `contact[objectName]`. A model that varies, such as an origin's, has no
// fixed name.
const reference = (name: string, description: string, model: string | null) => [
  query(`${name}[id]`, description, integer),
  query(
    `${name}[objectName]`,
    model ? `The model name, which is \`${model}\`.` : "The model name of the object.",
    model ? { type: "string", enum: [model] } : text,
  ),
];

// Nested resources are named with commas, such as `embed=contact,category`.
const embed = {
  name: "embed",
  in: "query",
  style: "form",
  explode: false,
  description:
    "Nested resources to return in full instead of as their ID and model name, such as `contact` or `category`.",
  schema: { type: "array", items: text },
};

// Every list pages with `limit` and `offset`, and `countAll` adds the number
// of all matching entries as `total`.
const list = [
  query("limit", "The most entries to return, from 1 to 1000.", {
    type: "integer",
    minimum: 1,
    maximum: 1000,
  }),
  query("offset", "How many entries to skip before the first one returned.", {
    type: "integer",
    minimum: 0,
  }),
  query(
    "countAll",
    "Whether the answer also holds `total`, the number of all matching entries.",
    flag,
  ),
  embed,
];

const single = [embed];

// The filters sevdesk's reference text lists, without those an operation
// declares itself, whose declared types stay.
const undeclared = <T extends { name: string }>(declared: readonly string[], filters: T[]) =>
  filters.filter(({ name }) => !declared.includes(name));

const dated = ["startDate", "endDate", "contact[id]", "contact[objectName]"];

// Tags filter as a list of related objects: `tags[0][id]`, `tags[0][objectName]`,
// `tags[1][id]` and so on, each sent as given.
const tags = {
  name: "tags",
  in: "query",
  style: "form",
  explode: true,
  description:
    'Only entries with these tags, by parameter name, such as `{ "tags[0][id]": "12", "tags[0][objectName]": "Tag" }`. Add more indexes for more tags.',
  schema: { type: "object", additionalProperties: text },
};

const changes = (noun: string) => [
  query("createBefore", `Only ${noun} created before this time.`, timestamp),
  query("createAfter", `Only ${noun} created after this time.`, timestamp),
  query("updateBefore", `Only ${noun} last updated before this time.`, timestamp),
  query("updateAfter", `Only ${noun} last updated after this time.`, timestamp),
];

const contactFilters = [
  query("depth", "`1` returns organizations and persons; without it, only organizations.", {
    type: "string",
    enum: ["0", "1"],
  }),
  ...reference("category", "Only contacts in this category.", "Category"),
  query("city", "Only contacts in this city.", text),
  tags,
  query("customerNumber", "Only contacts with this customer number.", text),
  ...reference("parent", "Only contacts of this parent organization.", "Contact"),
  query("name", "Only contacts with this name, surname or family name.", text),
  query("zip", "Only contacts with this zip code.", text),
  ...reference("country", "Only contacts in this country.", "StaticCountry"),
  ...changes("contacts"),
  query("orderByCustomerNumber", "Order the contacts by customer number.", sortOrder),
];

const documentFilters = (noun: string, date: string) => [
  tags,
  query("status", `Only ${noun} with this status.`, integer),
  query("delinquent", `Only delinquent (due) ${noun}.`, flag),
  query("notdelinquent", `Only ${noun} that are not delinquent (due).`, flag),
  query("customerIntenalNote", `Only ${noun} with this customer internal note.`, text),
  ...reference("origin", `Only ${noun} with this origin.`, null),
  ...reference("costCentre", `Only ${noun} with this cost centre.`, "CostCentre"),
  ...reference("contact", `Only ${noun} of this contact.`, "Contact"),
  query("startDate", `Only ${noun} whose ${date} is after this time.`, timestamp),
  query("endDate", `Only ${noun} whose ${date} is before this time.`, timestamp),
  query("day", `Only ${noun} whose ${date} falls on the day of this time.`, timestamp),
  ...reference("paymentMethod", `Only ${noun} with this payment method.`, "PaymentMethod"),
  query("headerOrNumber", `Only ${noun} whose header or number is like this text.`, text),
  query("headerStartsWith", `Only ${noun} whose header starts with this text.`, text),
  query("partiallyPaid", `Only partially paid ${noun}.`, flag),
  query("orderByDueDate", `Order the ${noun} by due date.`, flag),
  query("orderByDueTime", `Order the ${noun} by due time.`, flag),
  query("orderByDebit", `Order the ${noun} by debit.`, flag),
];

const amounts = (noun: string) => [
  query("startAmount", `Only ${noun} whose net or gross sum is at least this amount.`, {
    type: "number",
  }),
  query("endAmount", `Only ${noun} whose net or gross sum is at most this amount.`, {
    type: "number",
  }),
];

const creditNoteFilters = [
  query("creditNoteNumber", "Only credit notes with this number.", text),
  query("onlyEnshrined", "Only enshrined credit notes.", flag),
  ...documentFilters("credit notes", "credit note date"),
  query("orderByCreditNoteNumber", "Order the credit notes by number.", sortOrder),
  query("creditNoteNumberGreater", "Only credit notes with a higher number.", text),
  query("creditNoteNumberNumberSmaller", "Only credit notes with a lower number.", text),
  ...amounts("credit notes"),
];

const invoiceFilters = [
  query("showAll", "Invoices of all types.", flag),
  query("invoiceNumber", "Only invoices with this number.", text),
  ...documentFilters("invoices", "invoice date"),
  ...changes("invoices"),
  query("onlyDunned", "Only dunned invoices.", flag),
  query("showWkr", "`all` returns recurring invoices.", text),
  query("showMa", "`all` returns payment reminders.", text),
  query("invoiceType", "Only invoices of this type, such as `RE`.", text),
  query("orderByInvoiceNumber", "Order the invoices by number.", sortOrder),
  query("invoiceNumberGreater", "Only invoices with a higher number.", text),
  query("invoiceNumberSmaller", "Only invoices with a lower number.", text),
  query("sendType", "Only invoices sent this way, such as `VM` for email.", text),
  query("fulltextSearch", "Search invoices, their positions and contacts for this text.", text),
];

const orderFilters = [
  query("orderNumber", "Only orders with this number.", text),
  tags,
  query("status", "Only orders with this status.", integer),
  ...changes("orders"),
  ...reference("contact", "Only orders of this contact.", "Contact"),
  query("startDate", "Only orders whose order date is after this time.", timestamp),
  query("endDate", "Only orders whose order date is before this time.", timestamp),
  query("orderType", "Only orders of this type: `AN`, `AB` or `LI`.", text),
  query("orderByOrderNumber", "Order the orders by number.", sortOrder),
  query("orderNumberGreater", "Only orders with a higher number.", text),
  query("orderNumberNumberSmaller", "Only orders with a lower number.", text),
  ...amounts("orders"),
];

const voucherFilters = [
  ...reference(
    "accountingType",
    "Only vouchers with a position on this accounting type.",
    "AccountingType",
  ),
  query("withoutCatering", "All vouchers except catering vouchers.", flag),
  query("year", "Only vouchers dated in this year.", integer),
  query("month", "Only vouchers dated in this month; combines with `year`.", integer),
  query("descriptionLike", "Only vouchers whose description contains this text.", text),
  query("creditDebit", "`C` returns credit vouchers, `D` debit vouchers.", {
    type: "string",
    enum: ["C", "D"],
  }),
  query("supplierName", "Only vouchers of a supplier with a name like this.", text),
  query("commentLike", "Only vouchers with a position comment like this text.", text),
  query(
    "searchCommentOrDescription",
    "Only vouchers with a position comment or a description like this text.",
    text,
  ),
  ...reference("contact", "Only vouchers of this contact.", "Contact"),
  ...changes("vouchers"),
  query("startDate", "Only vouchers whose voucher date is after this time.", timestamp),
  query("endDate", "Only vouchers whose voucher date is before this time.", timestamp),
  ...reference("object", "Only vouchers linked to this object.", null),
  query("startPayDate", "Only vouchers whose pay date is after this time.", timestamp),
  query("endPayDate", "Only vouchers whose pay date is before this time.", timestamp),
  query("status", "Only vouchers with this status.", integer),
  query("orderByDebit", "Order the vouchers by debit.", flag),
  ...reference("costCentre", "Only vouchers with this cost centre.", "CostCentre"),
  query("voucherType", "Only vouchers of this type: `VOU` or `RV`.", text),
  ...reference("origin", "Only vouchers with this origin.", null),
  ...reference("contactOrObject", "Only vouchers linked to this object or contact.", null),
  query("orderByVoucherNumber", "Order the vouchers by number.", sortOrder),
  query("delinquent", "Only delinquent (due) vouchers.", flag),
  query("hasDocument", "Only vouchers with an attached document.", flag),
  query("noRv", "Only vouchers that are not recurring.", flag),
  tags,
  query(
    "startAmount",
    "Only vouchers with a larger sum; a negative amount returns those with a smaller sum.",
    { type: "number" },
  ),
  query(
    "endAmount",
    "Only vouchers with a smaller sum; a negative amount returns those with a larger sum.",
    { type: "number" },
  ),
  query("fulltextSearch", "Search vouchers, their positions and contacts for this text.", text),
  query(
    "fulltextSearchObjects",
    "The objects `fulltextSearch` searches, separated by commas.",
    text,
  ),
];

// The answer is the file itself with `download`; without it, JSON with the
// file's content in base64.
const withoutDownload = { name: "download", in: "query", deprecated: true, schema: flag };

const preventSendBy = (noun: string) =>
  query(
    "preventSendBy",
    `Whether sevdesk leaves the ${noun}'s status as it is. Without it, sevdesk may mark the ${noun} as sent.`,
    flag,
  );

// An export's or report's query, as sevdesk reads it: `sevQuery[modelName]`,
// `sevQuery[filter][startDate]` and so on. Related objects take their ID and
// model name, and lists repeat their parameter with `[]`.
// A filter of an export's query: a value, a list, or a related object by model.
type Filter = { schema: Value | (List & { description: string }) } | { model: string };

const sevQuery = (model: string, filters: Record<string, Filter>) => [
  { name: "sevQuery", in: "query", deprecated: true, schema: text },
  query(
    "sevQuery[modelName]",
    `The model to export, which is \`${model}\`.`,
    {
      type: "string",
      enum: [model],
    },
    true,
  ),
  query(
    "sevQuery[objectName]",
    "The query's model name, which is `SevQuery`.",
    {
      type: "string",
      enum: ["SevQuery"],
    },
    true,
  ),
  query("sevQuery[limit]", "The most entries to export.", integer),
  ...Object.entries(filters).flatMap(([name, filter]) =>
    "model" in filter
      ? reference(`sevQuery[filter][${name}]`, `Only entries of this ${name}.`, filter.model)
      : [
          query(
            `sevQuery[filter][${name}]${filter.schema.type === "array" ? "[]" : ""}`,
            filter.schema.description ?? "",
            filter.schema,
          ),
        ],
  ),
];

const value = (type: Value["type"], description: string): Filter => ({
  schema: { type, description },
});

const dateTime = (description: string): Filter => ({
  schema: { type: "string", format: "date-time", description },
});

const related = (model: string): Filter => ({ model });

const range = (noun: string) => ({
  startDate: dateTime(`Only ${noun} dated from this time.`),
  endDate: dateTime(`Only ${noun} dated until this time.`),
});

const amountRange = (noun: string) => ({
  startAmount: value("integer", `Only ${noun} with at least this amount.`),
  endAmount: value("integer", `Only ${noun} with at most this amount.`),
});

const invoiceQuery = {
  invoiceType: {
    schema: {
      type: "array",
      description:
        "Only invoices of these types: `RE` normal, `SR` cancellation, `TR` partial, `AR` advance, `ER` final, `WKR` recurring and `MA` reminder invoices. sevdesk's description spells normal invoices `Re`.",
      items: { type: "string", enum: ["RE", "Re", "SR", "TR", "AR", "ER", "WKR", "MA"] },
    },
  },
  ...range("invoices"),
  contact: related("Contact"),
  ...amountRange("invoices"),
} satisfies Record<string, Filter>;

const creditNoteQuery = {
  ...range("credit notes"),
  contact: related("Contact"),
  ...amountRange("credit notes"),
};

const voucherQuery = {
  ...range("vouchers"),
  startPayDate: dateTime("Only vouchers paid from this time."),
  endPayDate: dateTime("Only vouchers paid until this time."),
  contact: related("Contact"),
  ...amountRange("vouchers"),
};

const contactQuery = {
  zip: value("integer", "Only contacts with this zip code."),
  city: value("string", "Only contacts in this city."),
  country: related("StaticCountry"),
  depth: value("boolean", "Only organizations."),
  onlyPeople: value("boolean", "Only persons."),
};

const transactionQuery = {
  paymtPurpose: value("string", "Only transactions with this payment purpose."),
  name: value("string", "Only transactions of a payee or payer with this name."),
  ...range("transactions"),
  ...amountRange("transactions"),
  checkAccount: related("CheckAccount"),
};

const orderQuery = {
  orderType: {
    schema: {
      type: "string",
      enum: ["AN", "AB", "LI"],
      description:
        "Only orders of this type: `AN` estimates, `AB` confirmations, `LI` delivery notes.",
    },
  },
  ...range("orders"),
  contact: related("Contact"),
  ...amountRange("orders"),
} satisfies Record<string, Filter>;

export const operations = {
  // Basics and numbering
  bookkeepingSystemVersion: { name: "getBookkeepingSystemVersion" },
  sevSequenceGetByType: { name: "getNextSequenceNumber" },

  // Check accounts
  getCheckAccounts: { name: "listCheckAccounts", parameters: list },
  createFileImportAccount: { name: "createFileImportAccount", change: "create" },
  createClearingAccount: { name: "createClearingAccount", change: "create" },
  getCheckAccountById: { name: "getCheckAccount", parameters: single },
  updateCheckAccount: { name: "updateCheckAccount", change: "update" },
  deleteCheckAccount: { name: "deleteCheckAccount", change: "delete" },
  getBalanceAtDate: { name: "getCheckAccountBalance" },

  // Transactions and private transaction rules
  getTransactions: { name: "listTransactions", parameters: list },
  createTransaction: { name: "createTransaction", change: "create" },
  getCheckAccountTransactionById: { name: "getTransaction", parameters: single },
  updateCheckAccountTransaction: { name: "updateTransaction", change: "update" },
  deleteCheckAccountTransaction: { name: "deleteTransaction", change: "delete" },
  checkAccountTransactionEnshrine: { name: "enshrineTransaction", change: "update" },
  listPrivateTransactionRules: { name: "listPrivateTransactionRules", parameters: list },
  createPrivateTransactionRule: { name: "createPrivateTransactionRule", change: "create" },
  deletePrivateTransactionRule: { name: "deletePrivateTransactionRule", change: "delete" },

  // Contacts
  getContacts: {
    name: "listContacts",
    parameters: [...list, ...undeclared(["depth", "customerNumber"], contactFilters)],
  },
  getContactById: { name: "getContact", parameters: single },
  createContact: { name: "createContact", change: "create" },
  updateContact: { name: "updateContact", change: "update" },
  deleteContact: { name: "deleteContact", change: "delete" },
  getNextCustomerNumber: { name: "getNextCustomerNumber" },
  contactCustomerNumberAvailabilityCheck: { name: "checkCustomerNumberAvailability" },
  findContactsByCustomFieldValue: { name: "findContactsByCustomFieldValue", parameters: list },
  getContactTabsItemCountById: { name: "getContactItemCounts" },

  // Contact addresses, communication ways and accounting contacts
  getContactAddresses: { name: "listContactAddresses", parameters: list },
  contactAddressId: { name: "getContactAddress", parameters: single },
  createContactAddress: { name: "createContactAddress", change: "create" },
  updateContactAddress: { name: "updateContactAddress", change: "update" },
  deleteContactAddress: { name: "deleteContactAddress", change: "delete" },
  getCommunicationWays: { name: "listCommunicationWays", parameters: list },
  getCommunicationWayById: { name: "getCommunicationWay", parameters: single },
  createCommunicationWay: { name: "createCommunicationWay", change: "create" },
  UpdateCommunicationWay: { name: "updateCommunicationWay", change: "update" },
  deleteCommunicationWay: { name: "deleteCommunicationWay", change: "delete" },
  getCommunicationWayKeys: { name: "listCommunicationWayKeys", parameters: list },
  getAccountingContact: { name: "listAccountingContacts", parameters: list },
  getAccountingContactById: { name: "getAccountingContact", parameters: single },
  createAccountingContact: { name: "createAccountingContact", change: "create" },
  updateAccountingContact: { name: "updateAccountingContact", change: "update" },
  deleteAccountingContact: { name: "deleteAccountingContact", change: "delete" },

  // Contact fields, their settings and text placeholders
  getContactFields: { name: "listContactFields", parameters: list },
  getContactFieldsById: { name: "getContactField", parameters: single },
  createContactField: { name: "createContactField", change: "create" },
  updateContactfield: { name: "updateContactField", change: "update" },
  deleteContactCustomFieldId: { name: "deleteContactField", change: "delete" },
  getContactFieldSettings: { name: "listContactFieldSettings", parameters: list },
  getContactFieldSettingById: { name: "getContactFieldSetting", parameters: single },
  createContactFieldSetting: { name: "createContactFieldSetting", change: "create" },
  updateContactFieldSetting: { name: "updateContactFieldSetting", change: "update" },
  deleteContactFieldSetting: { name: "deleteContactFieldSetting", change: "delete" },
  getReferenceCount: { name: "getContactFieldSettingReferenceCount" },
  getPlaceholder: { name: "listPlaceholders" },

  // Parts
  getParts: { name: "listParts", parameters: list },
  getPartById: { name: "getPart", parameters: single },
  createPart: { name: "createPart", change: "create" },
  updatePart: { name: "updatePart", change: "update" },
  partGetStock: { name: "getPartStock" },

  // Invoices. Saving also updates an invoice and deletes its positions, and
  // cancelling creates a cancellation invoice.
  getInvoices: {
    name: "listInvoices",
    parameters: [...list, ...undeclared(["status", "invoiceNumber", ...dated], invoiceFilters)],
  },
  getInvoiceById: { name: "getInvoice", parameters: single },
  getInvoicePositionsById: { name: "getInvoicePositions", parameters: list },
  createInvoiceByFactory: { name: "saveInvoice", change: "update", requiredBody: true },
  createInvoiceFromOrder: { name: "createInvoiceFromOrder", change: "create" },
  createInvoiceReminder: { name: "createInvoiceReminder", change: "create" },
  getIsInvoicePartiallyPaid: { name: "isInvoicePartiallyPaid" },
  cancelInvoice: { name: "cancelInvoice", change: "update" },
  invoiceRender: { name: "renderInvoice", change: "update" },
  sendInvoiceViaEMail: { name: "sendInvoiceViaEmail", change: "send" },
  invoiceGetPdf: {
    name: "getInvoicePdf",
    change: "update",
    parameters: [withoutDownload, preventSendBy("invoice")],
  },
  invoiceGetXml: { name: "getInvoiceXml" },
  invoiceSendBy: { name: "markInvoiceSent", change: "update" },
  invoiceEnshrine: { name: "enshrineInvoice", change: "update" },
  bookInvoice: { name: "bookInvoice", change: "update" },
  invoiceResetToOpen: { name: "resetInvoiceToOpen", change: "update" },
  invoiceResetToDraft: { name: "resetInvoiceToDraft", change: "update" },
  updateInvoiceTemplate: { name: "updateInvoiceTemplate", change: "update" },
  getInvoicePos: { name: "listInvoicePositions", parameters: list },

  // Orders: estimates, order confirmations and delivery notes
  getOrders: {
    name: "listOrders",
    parameters: [...list, ...undeclared(["status", "orderNumber", ...dated], orderFilters)],
  },
  getOrderById: { name: "getOrder", parameters: single },
  createOrder: { name: "saveOrder", change: "update", requiredBody: true },
  updateOrder: { name: "updateOrder", change: "update" },
  deleteOrder: { name: "deleteOrder", change: "delete" },
  getOrderPositionsById: { name: "getOrderPositions", parameters: list },
  getDiscounts: { name: "getOrderDiscounts", parameters: list },
  getRelatedObjects: { name: "getOrderRelatedObjects", parameters: list },
  sendorderViaEMail: { name: "sendOrderViaEmail", change: "send" },
  createPackingListFromOrder: { name: "createPackingListFromOrder", change: "create" },
  createContractNoteFromOrder: { name: "createContractNoteFromOrder", change: "create" },
  orderGetPdf: {
    name: "getOrderPdf",
    change: "update",
    parameters: [withoutDownload, preventSendBy("order")],
  },
  orderSendBy: { name: "markOrderSent", change: "update" },
  updateOrderTemplate: { name: "updateOrderTemplate", change: "update" },
  getOrderPositions: { name: "listOrderPositions", parameters: list },
  getOrderPositionById: { name: "getOrderPosition", parameters: single },
  updateOrderPosition: { name: "updateOrderPosition", change: "update" },
  deleteOrderPos: { name: "deleteOrderPosition", change: "delete" },

  // Credit notes
  getCreditNotes: {
    name: "listCreditNotes",
    parameters: [
      ...list,
      ...undeclared(["status", "creditNoteNumber", ...dated], creditNoteFilters),
    ],
  },
  getcreditNoteById: { name: "getCreditNote", parameters: single },
  createcreditNote: { name: "saveCreditNote", change: "update", requiredBody: true },
  createCreditNoteFromInvoice: { name: "createCreditNoteFromInvoice", change: "create" },
  createCreditNoteFromVoucher: { name: "createCreditNoteFromVoucher", change: "create" },
  updatecreditNote: { name: "updateCreditNote", change: "update" },
  deletecreditNote: { name: "deleteCreditNote", change: "delete" },
  sendCreditNoteByPrinting: { name: "sendCreditNoteByPrinting", change: "update" },
  creditNoteSendBy: { name: "markCreditNoteSent", change: "update" },
  creditNoteEnshrine: { name: "enshrineCreditNote", change: "update" },
  creditNoteGetPdf: {
    name: "getCreditNotePdf",
    change: "update",
    parameters: [withoutDownload, preventSendBy("credit note")],
  },
  sendCreditNoteViaEMail: { name: "sendCreditNoteViaEmail", change: "send" },
  bookCreditNote: { name: "bookCreditNote", change: "update" },
  creditNoteResetToOpen: { name: "resetCreditNoteToOpen", change: "update" },
  creditNoteResetToDraft: { name: "resetCreditNoteToDraft", change: "update" },
  updateCreditNoteTemplate: { name: "updateCreditNoteTemplate", change: "update" },
  getcreditNotePositions: { name: "listCreditNotePositions", parameters: list },

  // Vouchers (receipts) and receipt guidance. Saving also updates a draft
  // voucher and deletes its positions.
  getVouchers: {
    name: "listVouchers",
    parameters: [
      ...list,
      ...undeclared(["status", "creditDebit", "descriptionLike", ...dated], voucherFilters),
    ],
  },
  getVoucherById: { name: "getVoucher", parameters: single },
  voucherFactorySaveVoucher: { name: "saveVoucher", change: "update", requiredBody: true },
  // The upload needs its file, which the description leaves optional.
  voucherUploadFile: {
    name: "uploadVoucherFile",
    change: "create",
    form: {
      type: "object",
      description: "The file to upload.",
      required: ["file"],
      properties: {
        file: {
          type: "string",
          format: "binary",
          description: "The receipt to upload, such as a PDF, an image or an e-invoice's XML.",
        },
      },
    },
    requiredBody: true,
  },
  updateVoucher: { name: "updateVoucher", change: "update" },
  voucherEnshrine: { name: "enshrineVoucher", change: "update" },
  bookVoucher: { name: "bookVoucher", change: "update" },
  voucherResetToOpen: { name: "resetVoucherToOpen", change: "update" },
  voucherResetToDraft: { name: "resetVoucherToDraft", change: "update" },
  getVoucherPositions: { name: "listVoucherPositions", parameters: list },
  getAccountingTypes: { name: "listAccountingTypes", parameters: list },
  forAllAccounts: { name: "getReceiptGuidance" },
  forAccountNumber: { name: "getReceiptGuidanceForAccount" },
  forTaxRule: { name: "getReceiptGuidanceForTaxRule" },
  forRevenue: { name: "getReceiptGuidanceForRevenue" },
  forExpense: { name: "getReceiptGuidanceForExpense" },

  // Layouts and letterpapers
  getLetterpapersWithThumb: { name: "listLetterpapers" },
  getTemplates: { name: "listDocumentTemplates" },

  // Tags
  getTags: { name: "listTags", parameters: list },
  getTagById: { name: "getTag", parameters: single },
  createTag: { name: "createTag", change: "create" },
  updateTag: { name: "updateTag", change: "update" },
  deleteTag: { name: "deleteTag", change: "delete" },
  getTagRelations: { name: "listTagRelations", parameters: list },

  // DATEV and CSV exports. A DATEV export can enshrine what it exports and
  // records which documents it exported, so it asks like a change.
  updateExportConfig: { name: "updateExportConfig", change: "update" },
  exportDatevCSV: { name: "startDatevCsvExport", change: "update" },
  exportDatevXML: { name: "startDatevXmlExport", change: "update" },
  generateDownloadHash: { name: "getExportProgressHash" },
  getProgress: { name: "getExportProgress" },
  jobDownloadInfo: { name: "getExportDownload" },
  exportInvoice: {
    name: "exportInvoicesCsv",
    parameters: [withoutDownload, ...sevQuery("Invoice", invoiceQuery)],
  },
  exportInvoiceZip: {
    name: "exportInvoicesZip",
    parameters: [withoutDownload, ...sevQuery("Invoice", invoiceQuery)],
  },
  exportCreditNote: {
    name: "exportCreditNotesCsv",
    parameters: [withoutDownload, ...sevQuery("CreditNote", creditNoteQuery)],
  },
  exportVoucher: {
    name: "exportVouchersCsv",
    parameters: [withoutDownload, ...sevQuery("Voucher", voucherQuery)],
  },
  exportVoucherZip: {
    name: "exportVouchersZip",
    parameters: [withoutDownload, ...sevQuery("Voucher", voucherQuery)],
  },
  exportTransactions: {
    name: "exportTransactionsCsv",
    parameters: [withoutDownload, ...sevQuery("CheckAccountTransaction", transactionQuery)],
  },
  exportContact: {
    name: "exportContactsCsv",
    parameters: [withoutDownload, ...sevQuery("Contact", contactQuery)],
  },

  // Reports as PDF lists
  reportInvoice: {
    name: "reportInvoices",
    parameters: [withoutDownload, ...sevQuery("Invoice", invoiceQuery)],
  },
  reportOrder: {
    name: "reportOrders",
    parameters: [withoutDownload, ...sevQuery("Order", orderQuery)],
  },
  reportContact: {
    name: "reportContacts",
    parameters: [withoutDownload, ...sevQuery("Contact", contactQuery)],
  },
  reportVoucher: {
    name: "reportVouchers",
    parameters: [withoutDownload, ...sevQuery("Voucher", voucherQuery)],
  },
} satisfies Record<
  string,
  {
    name: string;
    change?: Change | "read";
    description?: string;
    parameters?: readonly object[];
    form?: object;
    requiredBody?: boolean;
  }
>;

// A JSON pointer to the member these keys name in sevdesk's description.
const at = (...keys: string[]) =>
  keys.map((key) => `/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");

// A schema's required fields without some, after checking sevdesk still requires these.
const unrequire = (schema: string, required: string[], optional: string[]) => [
  { op: "test", path: at("components", "schemas", schema, "required"), value: required },
  {
    op: "replace",
    path: at("components", "schemas", schema, "required"),
    value: required.filter((name) => !optional.includes(name)),
  },
];

// Documents and vouchers take `taxType` in sevdesk-Update 1.0 and `taxRule` in
// sevdesk-Update 2.0, which sevdesk is still rolling out, so neither field is
// required on its own. The types allow leaving out both; sevdesk then refuses.
const taxFields = ["taxType", "taxRule"];

// The voucher tax rules of sevdesk-Update 2.0, from the reference's tables:
// revenue (1 to 5, 17), expenses (8 to 10, 12 to 14) and, for small business
// owners, 11. The description lists only the revenue rules.
const voucherTaxRule = (schema: string) => {
  const id = ["components", "schemas", schema, "properties", "taxRule", "properties", "id"];

  return [
    { op: "test", path: at(...id, "enum"), value: ["1", "2", "3", "4", "5", "11"] },
    {
      op: "replace",
      path: at(...id, "enum"),
      value: ["1", "2", "3", "4", "5", "8", "9", "10", "11", "12", "13", "14", "17"],
    },
    {
      op: "replace",
      path: at(...id, "description"),
      value: [
        "The VAT rule of the voucher in sevdesk-Update 2.0. The receipt guidance names the rules an account allows.",
        "",
        "Revenue: `1` Umsatzsteuerpflichtige Umsätze, `2` Ausfuhren, `3` Innergemeinschaftliche Lieferungen, `4` Steuerfreie Umsätze §4 UStG, `5` Reverse Charge gem. §13b UStG, `17` Nicht im Inland steuerbare Leistung.",
        "",
        "Expenses: `8` Innergemeinschaftliche Erwerbe, `9` Vorsteuerabziehbare Aufwendungen, `10` Nicht vorsteuerabziehbare Aufwendungen, `12` Reverse Charge gem. §13b Abs. 2 UStG mit Vorsteuerabzug, `13` Reverse Charge gem. §13b UStG ohne Vorsteuerabzug, `14` Reverse Charge gem. §13b Abs. 1 EU Umsätze.",
        "",
        "Small business owners: `11` Steuer nicht erhoben nach §19 UStG for revenue, `10` or `13` for expenses.",
      ].join("\n"),
    },
  ];
};

// `countAll=true` adds the number of all matching entries to a list's answer.
const total = {
  type: "string",
  description: "The number of all matching entries, as a string, when `countAll` is true.",
};

// The lists that take `countAll`, by path.
const counted = [
  "/CheckAccount",
  "/CheckAccountTransaction",
  "/PrivateTransactionRule",
  "/Contact",
  "/Contact/Factory/findContactsByCustomFieldValue",
  "/ContactAddress",
  "/CommunicationWay",
  "/CommunicationWayKey",
  "/AccountingContact",
  "/ContactCustomField",
  "/ContactCustomFieldSetting",
  "/Part",
  "/Invoice",
  "/Invoice/{invoiceId}/getPositions",
  "/InvoicePos",
  "/Order",
  "/Order/{orderId}/getPositions",
  "/Order/{orderId}/getDiscounts",
  "/Order/{orderId}/getRelatedObjects",
  "/OrderPos",
  "/CreditNote",
  "/CreditNotePos",
  "/Voucher",
  "/VoucherPos",
  "/Tag",
  "/TagRelation",
];

// What an answer holds in `objects`: one result, or a list of them.
type Objects =
  | { description: string }
  | { type: "array"; items: { type: "object"; additionalProperties: true } };

// An answer in sevdesk's envelope, which holds the result in `objects` and,
// for a list, the number of all entries in `total`.
const answer = (objects: Objects) => ({
  "200": {
    description: "Successful operation",
    content: {
      "application/json": {
        schema: {
          type: "object",
          properties: "type" in objects ? { objects, total } : { objects },
        },
      },
    },
  },
  "401": { description: "Authentication required" },
});

const flagField = (description: string) => ({ type: "boolean", description });

const takeDefaultAddress = flagField(
  "Whether the address is taken from the contact's first address, so it need not be given.",
);

const upload = ["paths", "/Voucher/Factory/uploadTempFile", "post", "requestBody", "content"];

/**
 * Corrections to sevdesk's description, which the generator applies before
 * reading it. Each checks what it corrects, so regenerating fails once sevdesk
 * changes it.
 */
export const patches = [
  ...unrequire(
    "Model_Invoice",
    [
      "invoiceDate",
      "contact",
      "discount",
      "status",
      "addressCountry",
      "contactPerson",
      "taxRate",
      "taxRule",
      "taxText",
      "taxType",
      "invoiceType",
      "currency",
      "mapAll",
    ],
    taxFields,
  ),
  ...unrequire(
    "Model_Order",
    [
      "orderNumber",
      "orderDate",
      "contact",
      "status",
      "addressCountry",
      "contactPerson",
      "taxRate",
      "taxRule",
      "taxText",
      "taxType",
      "currency",
      "header",
      "version",
      "mapAll",
    ],
    taxFields,
  ),
  ...unrequire(
    "Model_creditNote",
    [
      "creditNoteNumber",
      "creditNoteDate",
      "contact",
      "status",
      "deliveryDate",
      "addressCountry",
      "contactPerson",
      "taxRate",
      "taxRule",
      "taxText",
      "taxType",
      "bookingCategory",
      "invoiceType",
      "currency",
      "header",
      "mapAll",
      "objectName",
    ],
    taxFields,
  ),
  ...unrequire(
    "Model_Voucher",
    ["creditDebit", "taxType", "taxRule", "status", "voucherType", "mapAll", "objectName"],
    taxFields,
  ),
  ...voucherTaxRule("Model_Voucher"),
  ...voucherTaxRule("Model_VoucherUpdate"),
  ...voucherTaxRule("Model_VoucherResponse"),
  // A voucher position books on an account Datev (sevdesk-Update 2.0) or an
  // accounting type (1.0) and takes `sumNet` or `sumGross`, as `net` says, or
  // `sum`. Its voucher is the one saved with it; sevdesk returns it.
  ...unrequire(
    "Model_VoucherPos",
    [
      "accountDatev",
      "accountingType",
      "voucher",
      "taxRate",
      "sumGross",
      "sumNet",
      "net",
      "mapAll",
      "objectName",
    ],
    ["accountDatev", "accountingType", "voucher", "sumGross", "sumNet"],
  ),
  {
    op: "add",
    path: at("components", "schemas", "Model_VoucherPos", "properties", "sum"),
    value: {
      type: "number",
      description:
        "The sum of the position when neither `sumNet` nor `sumGross` is given, net or gross as `net` says.",
    },
  },
  // The documents' factories take arguments their reference text describes.
  {
    op: "add",
    path: at("components", "schemas", "saveInvoice", "properties", "takeDefaultAddress"),
    value: takeDefaultAddress,
  },
  {
    op: "add",
    path: at("components", "schemas", "saveCreditNote", "properties", "takeDefaultAddress"),
    value: takeDefaultAddress,
  },
  {
    op: "add",
    path: at("components", "schemas", "saveCreditNote", "properties", "forCashRegister"),
    value: flagField("Whether the credit note is booked on the cash register."),
  },
  // The voucher upload names its media type `form-data`; sevdesk reads it as
  // `multipart/form-data`, which the generator sends files with.
  { op: "move", from: at(...upload, "form-data"), path: at(...upload, "multipart/form-data") },
  ...counted.map((path) => ({
    op: "add",
    path: at(
      "paths",
      path,
      "get",
      "responses",
      "200",
      "content",
      "application/json",
      "schema",
      "properties",
      "total",
    ),
    value: total,
  })),
  // Two endpoints the reference describes only in its text: the next number of
  // a document type, which the invoice and credit note pages point to, and the
  // accounting types of sevdesk-Update 1.0, which the voucher page points to.
  {
    op: "add",
    path: at("paths", "/SevSequence/Factory/getByType"),
    value: {
      get: {
        tags: ["Basics"],
        summary: "Get the next number of a document type",
        description:
          "Returns the next number of a document type, such as `objectType=Invoice&type=RE` for the next invoice number or `objectType=CreditNote&type=CN` for the next credit note number, so numbers stay in sequence.",
        operationId: "sevSequenceGetByType",
        parameters: [
          query(
            "objectType",
            "The kind of document, such as `Invoice`, `CreditNote` or `Order`.",
            text,
            true,
          ),
          query(
            "type",
            "The document's type, such as `RE` for normal invoices or `CN` for credit notes.",
            text,
            true,
          ),
        ],
        responses: answer({ description: "The next number and the sequence it belongs to." }),
      },
    },
  },
  {
    op: "add",
    path: at("paths", "/AccountingType"),
    value: {
      get: {
        tags: ["Voucher"],
        summary: "Retrieve accounting types",
        description:
          "Retrieve the accounting types, the booking accounts of voucher positions in sevdesk-Update 1.0. With sevdesk-Update 2.0, choose an account Datev with the receipt guidance instead.",
        operationId: "getAccountingTypes",
        responses: answer({ type: "array", items: { type: "object", additionalProperties: true } }),
      },
    },
  },
];

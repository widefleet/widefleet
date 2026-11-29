// How the template generator offers HubSpot's API to the person who connects
// their HubSpot user. The template connects through an app with user-level
// access, so each call has the person's own HubSpot permissions. It offers the
// operations HubSpot marks as supporting user-level access
// (`x-hubspot-user-level-auth`): CRM records and activities, associations,
// properties, custom object schemas, owners, pipelines, reporting, sequences,
// email templates, workflows and the meetings scheduler. HubSpot names the
// supported APIs at
// https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/user-level-apps.
// The pipeline operations HubSpot lists there as supported, which its
// descriptions do not mark, are offered too.
//
// This file lists the offered operations by method and path, with their method
// names. Operations that change data name the change they make, which decides
// when they ask the user first (see src/approval.ts). Merging records removes
// one of them, so it counts as `delete`. Setting a labeled association
// replaces the labels two records already have, so it counts as `update`.
// Enrolling a contact in a sequence, creating a workflow, which can run and
// email at once, exporting a dashboard or report, and booking or creating a
// meeting send email or calendar invitations, so they count as `send`.
//
// Not offered, because they cannot work with a user-level token: creating and
// changing custom object schemas, whose scope `crm.schemas.custom.write`
// user-level apps cannot have; HubSpot's other APIs, such as CMS, marketing,
// files, lists, CRM imports and exports, settings and conversations, which take an
// app with account-level access; and the OAuth endpoints, webhooks and app
// settings, which take the app's own credentials or developer key.
import { download, index } from "./openapi.ts";

/** Where the generator reads the API, and the names of the generated code. */
export const generator = {
  kind: "openapi",
  source: index,
  service: {
    name: "HubSpot",
    className: "HubSpotApi",
    result: "HubSpotResult",
    properties: "HubSpotProperties",
  },
} as const;

// HubSpot publishes one description per API.
export { download };

export type Change = "create" | "update" | "delete" | "send";

export const operations = {
  // Calls
  "DELETE /crm/objects/2026-09/calls/{callId}": { name: "archiveCall", change: "delete" },
  "POST /crm/objects/2026-09/calls/batch/archive": { name: "batchArchiveCalls", change: "delete" },
  "POST /crm/objects/2026-09/calls/batch/create": { name: "batchCreateCalls", change: "create" },
  "POST /crm/objects/2026-09/calls/batch/read": { name: "batchReadCalls", change: "read" },
  "POST /crm/objects/2026-09/calls/batch/update": { name: "batchUpdateCalls", change: "update" },
  "POST /crm/objects/2026-09/calls/batch/upsert": { name: "batchUpsertCalls", change: "update" },
  "POST /crm/objects/2026-09/calls": { name: "createCall", change: "create" },
  "GET /crm/objects/2026-09/calls/{callId}": { name: "getCall" },
  "GET /crm/objects/2026-09/calls/{callId}/associations/{toObjectType}": {
    name: "listCallAssociations",
  },
  "GET /crm/objects/2026-09/calls": { name: "listCalls" },
  "POST /crm/objects/2026-09/calls/merge": { name: "mergeCalls", change: "delete" },
  "POST /crm/objects/2026-09/calls/search": { name: "searchCalls", change: "read" },
  "PATCH /crm/objects/2026-09/calls/{callId}": { name: "updateCall", change: "update" },

  // Carts
  "DELETE /crm/objects/2026-09/carts/{cartId}": { name: "archiveCart", change: "delete" },
  "POST /crm/objects/2026-09/carts/batch/archive": { name: "batchArchiveCarts", change: "delete" },
  "POST /crm/objects/2026-09/carts/batch/create": { name: "batchCreateCarts", change: "create" },
  "POST /crm/objects/2026-09/carts/batch/read": { name: "batchReadCarts", change: "read" },
  "POST /crm/objects/2026-09/carts/batch/update": { name: "batchUpdateCarts", change: "update" },
  "POST /crm/objects/2026-09/carts/batch/upsert": { name: "batchUpsertCarts", change: "update" },
  "POST /crm/objects/2026-09/carts": { name: "createCart", change: "create" },
  "GET /crm/objects/2026-09/carts/{cartId}": { name: "getCart" },
  "GET /crm/objects/2026-09/carts/{cartId}/associations/{toObjectType}": {
    name: "listCartAssociations",
  },
  "GET /crm/objects/2026-09/carts": { name: "listCarts" },
  "POST /crm/objects/2026-09/carts/merge": { name: "mergeCarts", change: "delete" },
  "POST /crm/objects/2026-09/carts/search": { name: "searchCarts", change: "read" },
  "PATCH /crm/objects/2026-09/carts/{cartId}": { name: "updateCart", change: "update" },

  // Commerce payments
  "DELETE /crm/objects/2026-09/commerce_payments/{commercePaymentId}": {
    name: "archiveCommercePayment",
    change: "delete",
  },
  "POST /crm/objects/2026-09/commerce_payments/batch/archive": {
    name: "batchArchiveCommercePayments",
    change: "delete",
  },
  "POST /crm/objects/2026-09/commerce_payments/batch/create": {
    name: "batchCreateCommercePayments",
    change: "create",
  },
  "POST /crm/objects/2026-09/commerce_payments/batch/read": {
    name: "batchReadCommercePayments",
    change: "read",
  },
  "POST /crm/objects/2026-09/commerce_payments/batch/update": {
    name: "batchUpdateCommercePayments",
    change: "update",
  },
  "POST /crm/objects/2026-09/commerce_payments/batch/upsert": {
    name: "batchUpsertCommercePayments",
    change: "update",
  },
  "POST /crm/objects/2026-09/commerce_payments": {
    name: "createCommercePayment",
    change: "create",
  },
  "GET /crm/objects/2026-09/commerce_payments/{commercePaymentId}": { name: "getCommercePayment" },
  "GET /crm/objects/2026-09/commerce_payments/{commercePaymentId}/associations/{toObjectType}": {
    name: "listCommercePaymentAssociations",
  },
  "GET /crm/objects/2026-09/commerce_payments": { name: "listCommercePayments" },
  "POST /crm/objects/2026-09/commerce_payments/merge": {
    name: "mergeCommercePayments",
    change: "delete",
  },
  "POST /crm/objects/2026-09/commerce_payments/search": {
    name: "searchCommercePayments",
    change: "read",
  },
  "PATCH /crm/objects/2026-09/commerce_payments/{commercePaymentId}": {
    name: "updateCommercePayment",
    change: "update",
  },

  // Communications
  "DELETE /crm/objects/2026-09/communications/{communicationId}": {
    name: "archiveCommunication",
    change: "delete",
  },
  "POST /crm/objects/2026-09/communications/batch/archive": {
    name: "batchArchiveCommunications",
    change: "delete",
  },
  "POST /crm/objects/2026-09/communications/batch/create": {
    name: "batchCreateCommunications",
    change: "create",
  },
  "POST /crm/objects/2026-09/communications/batch/read": {
    name: "batchReadCommunications",
    change: "read",
  },
  "POST /crm/objects/2026-09/communications/batch/update": {
    name: "batchUpdateCommunications",
    change: "update",
  },
  "POST /crm/objects/2026-09/communications/batch/upsert": {
    name: "batchUpsertCommunications",
    change: "update",
  },
  "POST /crm/objects/2026-09/communications": { name: "createCommunication", change: "create" },
  "GET /crm/objects/2026-09/communications/{communicationId}": { name: "getCommunication" },
  "GET /crm/objects/2026-09/communications/{communicationId}/associations/{toObjectType}": {
    name: "listCommunicationAssociations",
  },
  "GET /crm/objects/2026-09/communications": { name: "listCommunications" },
  "POST /crm/objects/2026-09/communications/merge": {
    name: "mergeCommunications",
    change: "delete",
  },
  "POST /crm/objects/2026-09/communications/search": {
    name: "searchCommunications",
    change: "read",
  },
  "PATCH /crm/objects/2026-09/communications/{communicationId}": {
    name: "updateCommunication",
    change: "update",
  },

  // Companies
  "DELETE /crm/objects/2026-09/companies/{companyId}": { name: "archiveCompany", change: "delete" },
  "POST /crm/objects/2026-09/companies/batch/archive": {
    name: "batchArchiveCompanies",
    change: "delete",
  },
  "POST /crm/objects/2026-09/companies/batch/create": {
    name: "batchCreateCompanies",
    change: "create",
  },
  "POST /crm/objects/2026-09/companies/batch/read": { name: "batchReadCompanies", change: "read" },
  "POST /crm/objects/2026-09/companies/batch/update": {
    name: "batchUpdateCompanies",
    change: "update",
  },
  "POST /crm/objects/2026-09/companies/batch/upsert": {
    name: "batchUpsertCompanies",
    change: "update",
  },
  "POST /crm/objects/2026-09/companies": { name: "createCompany", change: "create" },
  "GET /crm/objects/2026-09/companies/{companyId}": { name: "getCompany" },
  "GET /crm/objects/2026-09/companies": { name: "listCompanies" },
  "GET /crm/objects/2026-09/companies/{companyId}/associations/{toObjectType}": {
    name: "listCompanyAssociations",
  },
  "POST /crm/objects/2026-09/companies/merge": { name: "mergeCompanies", change: "delete" },
  "POST /crm/objects/2026-09/companies/search": { name: "searchCompanies", change: "read" },
  "PATCH /crm/objects/2026-09/companies/{companyId}": { name: "updateCompany", change: "update" },

  // Contacts
  "DELETE /crm/objects/2026-09/contacts/{contactId}": { name: "archiveContact", change: "delete" },
  "POST /crm/objects/2026-09/contacts/batch/archive": {
    name: "batchArchiveContacts",
    change: "delete",
  },
  "POST /crm/objects/2026-09/contacts/batch/create": {
    name: "batchCreateContacts",
    change: "create",
  },
  "POST /crm/objects/2026-09/contacts/batch/read": { name: "batchReadContacts", change: "read" },
  "POST /crm/objects/2026-09/contacts/batch/update": {
    name: "batchUpdateContacts",
    change: "update",
  },
  "POST /crm/objects/2026-09/contacts/batch/upsert": {
    name: "batchUpsertContacts",
    change: "update",
  },
  "POST /crm/objects/2026-09/contacts": { name: "createContact", change: "create" },
  "GET /crm/objects/2026-09/contacts/{contactId}": { name: "getContact" },
  "GET /crm/objects/2026-09/contacts/{contactId}/associations/{toObjectType}": {
    name: "listContactAssociations",
  },
  "GET /crm/objects/2026-09/contacts": { name: "listContacts" },
  "POST /crm/objects/2026-09/contacts/merge": { name: "mergeContacts", change: "delete" },
  "POST /crm/objects/2026-09/contacts/search": { name: "searchContacts", change: "read" },
  "PATCH /crm/objects/2026-09/contacts/{contactId}": { name: "updateContact", change: "update" },

  // Contracts
  "DELETE /crm/objects/2026-09/contracts/{contractId}": {
    name: "archiveContract",
    change: "delete",
  },
  "POST /crm/objects/2026-09/contracts/batch/archive": {
    name: "batchArchiveContracts",
    change: "delete",
  },
  "POST /crm/objects/2026-09/contracts/batch/create": {
    name: "batchCreateContracts",
    change: "create",
  },
  "POST /crm/objects/2026-09/contracts/batch/read": { name: "batchReadContracts", change: "read" },
  "POST /crm/objects/2026-09/contracts/batch/update": {
    name: "batchUpdateContracts",
    change: "update",
  },
  "POST /crm/objects/2026-09/contracts/batch/upsert": {
    name: "batchUpsertContracts",
    change: "update",
  },
  "POST /crm/objects/2026-09/contracts": { name: "createContract", change: "create" },
  "GET /crm/objects/2026-09/contracts/{contractId}": { name: "getContract" },
  "GET /crm/objects/2026-09/contracts/{contractId}/associations/{toObjectType}": {
    name: "listContractAssociations",
  },
  "GET /crm/objects/2026-09/contracts": { name: "listContracts" },
  "POST /crm/objects/2026-09/contracts/merge": { name: "mergeContracts", change: "delete" },
  "POST /crm/objects/2026-09/contracts/search": { name: "searchContracts", change: "read" },
  "PATCH /crm/objects/2026-09/contracts/{contractId}": { name: "updateContract", change: "update" },

  // Courses
  "DELETE /crm/objects/2026-09/0-410/{courseId}": { name: "archiveCourse", change: "delete" },
  "POST /crm/objects/2026-09/0-410/batch/archive": {
    name: "batchArchiveCourses",
    change: "delete",
  },
  "POST /crm/objects/2026-09/0-410/batch/create": { name: "batchCreateCourses", change: "create" },
  "POST /crm/objects/2026-09/0-410/batch/read": { name: "batchReadCourses", change: "read" },
  "POST /crm/objects/2026-09/0-410/batch/update": { name: "batchUpdateCourses", change: "update" },
  "POST /crm/objects/2026-09/0-410/batch/upsert": { name: "batchUpsertCourses", change: "update" },
  "POST /crm/objects/2026-09/0-410": { name: "createCourse", change: "create" },
  "GET /crm/objects/2026-09/0-410/{courseId}": { name: "getCourse" },
  "GET /crm/objects/2026-09/courses/{courseId}/associations/{toObjectType}": {
    name: "listCourseAssociations",
  },
  "GET /crm/objects/2026-09/0-410": { name: "listCourses" },
  "POST /crm/objects/2026-09/courses/merge": { name: "mergeCourses", change: "delete" },
  "POST /crm/objects/2026-09/0-410/search": { name: "searchCourses", change: "read" },
  "PATCH /crm/objects/2026-09/0-410/{courseId}": { name: "updateCourse", change: "update" },

  // Deals
  "DELETE /crm/objects/2026-09/0-3/{dealId}": { name: "archiveDeal", change: "delete" },
  "POST /crm/objects/2026-09/0-3/batch/archive": { name: "batchArchiveDeals", change: "delete" },
  "POST /crm/objects/2026-09/0-3/batch/create": { name: "batchCreateDeals", change: "create" },
  "POST /crm/objects/2026-09/0-3/batch/read": { name: "batchReadDeals", change: "read" },
  "POST /crm/objects/2026-09/0-3/batch/update": { name: "batchUpdateDeals", change: "update" },
  "POST /crm/objects/2026-09/0-3/batch/upsert": { name: "batchUpsertDeals", change: "update" },
  "POST /crm/objects/2026-09/0-3": { name: "createDeal", change: "create" },
  "GET /crm/objects/2026-09/0-3/{dealId}": { name: "getDeal" },
  "GET /crm/objects/2026-09/0-3/{dealId}/associations/{toObjectType}": {
    name: "listDealAssociations",
  },
  "GET /crm/objects/2026-09/0-3": { name: "listDeals" },
  "POST /crm/objects/2026-09/0-3/merge": { name: "mergeDeals", change: "delete" },
  "POST /crm/objects/2026-09/0-3/search": { name: "searchDeals", change: "read" },
  "PATCH /crm/objects/2026-09/0-3/{dealId}": { name: "updateDeal", change: "update" },

  // Discounts
  "DELETE /crm/objects/2026-09/discounts/{discountId}": {
    name: "archiveDiscount",
    change: "delete",
  },
  "POST /crm/objects/2026-09/discounts/batch/archive": {
    name: "batchArchiveDiscounts",
    change: "delete",
  },
  "POST /crm/objects/2026-09/discounts/batch/create": {
    name: "batchCreateDiscounts",
    change: "create",
  },
  "POST /crm/objects/2026-09/discounts/batch/read": { name: "batchReadDiscounts", change: "read" },
  "POST /crm/objects/2026-09/discounts/batch/update": {
    name: "batchUpdateDiscounts",
    change: "update",
  },
  "POST /crm/objects/2026-09/discounts/batch/upsert": {
    name: "batchUpsertDiscounts",
    change: "update",
  },
  "POST /crm/objects/2026-09/discounts": { name: "createDiscount", change: "create" },
  "GET /crm/objects/2026-09/discounts/{discountId}": { name: "getDiscount" },
  "GET /crm/objects/2026-09/discounts/{discountId}/associations/{toObjectType}": {
    name: "listDiscountAssociations",
  },
  "GET /crm/objects/2026-09/discounts": { name: "listDiscounts" },
  "POST /crm/objects/2026-09/discounts/merge": { name: "mergeDiscounts", change: "delete" },
  "POST /crm/objects/2026-09/discounts/search": { name: "searchDiscounts", change: "read" },
  "PATCH /crm/objects/2026-09/discounts/{discountId}": { name: "updateDiscount", change: "update" },

  // Emails
  "DELETE /crm/objects/2026-09/emails/{emailId}": { name: "archiveEmail", change: "delete" },
  "POST /crm/objects/2026-09/emails/batch/archive": {
    name: "batchArchiveEmails",
    change: "delete",
  },
  "POST /crm/objects/2026-09/emails/batch/create": { name: "batchCreateEmails", change: "create" },
  "POST /crm/objects/2026-09/emails/batch/read": { name: "batchReadEmails", change: "read" },
  "POST /crm/objects/2026-09/emails/batch/update": { name: "batchUpdateEmails", change: "update" },
  "POST /crm/objects/2026-09/emails/batch/upsert": { name: "batchUpsertEmails", change: "update" },
  "POST /crm/objects/2026-09/emails": { name: "createEmail", change: "create" },
  "GET /crm/objects/2026-09/emails/{emailId}": { name: "getEmail" },
  "GET /crm/objects/2026-09/emails/{emailId}/associations/{toObjectType}": {
    name: "listEmailAssociations",
  },
  "GET /crm/objects/2026-09/emails": { name: "listEmails" },
  "POST /crm/objects/2026-09/emails/merge": { name: "mergeEmails", change: "delete" },
  "POST /crm/objects/2026-09/emails/search": { name: "searchEmails", change: "read" },
  "PATCH /crm/objects/2026-09/emails/{emailId}": { name: "updateEmail", change: "update" },

  // Feedback submissions
  "DELETE /crm/objects/2026-09/feedback_submissions/{feedbackSubmissionId}": {
    name: "archiveFeedbackSubmission",
    change: "delete",
  },
  "POST /crm/objects/2026-09/feedback_submissions/batch/archive": {
    name: "batchArchiveFeedbackSubmissions",
    change: "delete",
  },
  "POST /crm/objects/2026-09/feedback_submissions/batch/create": {
    name: "batchCreateFeedbackSubmissions",
    change: "create",
  },
  "POST /crm/objects/2026-09/feedback_submissions/batch/read": {
    name: "batchReadFeedbackSubmissions",
    change: "read",
  },
  "POST /crm/objects/2026-09/feedback_submissions/batch/update": {
    name: "batchUpdateFeedbackSubmissions",
    change: "update",
  },
  "POST /crm/objects/2026-09/feedback_submissions/batch/upsert": {
    name: "batchUpsertFeedbackSubmissions",
    change: "update",
  },
  "POST /crm/objects/2026-09/feedback_submissions": {
    name: "createFeedbackSubmission",
    change: "create",
  },
  "GET /crm/objects/2026-09/feedback_submissions/{feedbackSubmissionId}": {
    name: "getFeedbackSubmission",
  },
  "GET /crm/objects/2026-09/feedback_submissions/{feedbackSubmissionId}/associations/{toObjectType}":
    { name: "listFeedbackSubmissionAssociations" },
  "GET /crm/objects/2026-09/feedback_submissions": { name: "listFeedbackSubmissions" },
  "POST /crm/objects/2026-09/feedback_submissions/merge": {
    name: "mergeFeedbackSubmissions",
    change: "delete",
  },
  "POST /crm/objects/2026-09/feedback_submissions/search": {
    name: "searchFeedbackSubmissions",
    change: "read",
  },
  "PATCH /crm/objects/2026-09/feedback_submissions/{feedbackSubmissionId}": {
    name: "updateFeedbackSubmission",
    change: "update",
  },

  // Fees
  "DELETE /crm/objects/2026-09/fees/{feeId}": { name: "archiveFee", change: "delete" },
  "POST /crm/objects/2026-09/fees/batch/archive": { name: "batchArchiveFees", change: "delete" },
  "POST /crm/objects/2026-09/fees/batch/create": { name: "batchCreateFees", change: "create" },
  "POST /crm/objects/2026-09/fees/batch/read": { name: "batchReadFees", change: "read" },
  "POST /crm/objects/2026-09/fees/batch/update": { name: "batchUpdateFees", change: "update" },
  "POST /crm/objects/2026-09/fees/batch/upsert": { name: "batchUpsertFees", change: "update" },
  "POST /crm/objects/2026-09/fees": { name: "createFee", change: "create" },
  "GET /crm/objects/2026-09/fees/{feeId}": { name: "getFee" },
  "GET /crm/objects/2026-09/fees/{feeId}/associations/{toObjectType}": {
    name: "listFeeAssociations",
  },
  "GET /crm/objects/2026-09/fees": { name: "listFees" },
  "POST /crm/objects/2026-09/fees/merge": { name: "mergeFees", change: "delete" },
  "POST /crm/objects/2026-09/fees/search": { name: "searchFees", change: "read" },
  "PATCH /crm/objects/2026-09/fees/{feeId}": { name: "updateFee", change: "update" },

  // Goal targets
  "DELETE /crm/objects/2026-09/goal_targets/{goalTargetId}": {
    name: "archiveGoalTarget",
    change: "delete",
  },
  "POST /crm/objects/2026-09/goal_targets/batch/archive": {
    name: "batchArchiveGoalTargets",
    change: "delete",
  },
  "POST /crm/objects/2026-09/goal_targets/batch/create": {
    name: "batchCreateGoalTargets",
    change: "create",
  },
  "POST /crm/objects/2026-09/goal_targets/batch/read": {
    name: "batchReadGoalTargets",
    change: "read",
  },
  "POST /crm/objects/2026-09/goal_targets/batch/update": {
    name: "batchUpdateGoalTargets",
    change: "update",
  },
  "POST /crm/objects/2026-09/goal_targets/batch/upsert": {
    name: "batchUpsertGoalTargets",
    change: "update",
  },
  "POST /crm/objects/2026-09/goal_targets": { name: "createGoalTarget", change: "create" },
  "GET /crm/objects/2026-09/goal_targets/{goalTargetId}": { name: "getGoalTarget" },
  "GET /crm/objects/2026-09/goal_targets/{goalTargetId}/associations/{toObjectType}": {
    name: "listGoalTargetAssociations",
  },
  "GET /crm/objects/2026-09/goal_targets": { name: "listGoalTargets" },
  "POST /crm/objects/2026-09/goal_targets/merge": { name: "mergeGoalTargets", change: "delete" },
  "POST /crm/objects/2026-09/goal_targets/search": { name: "searchGoalTargets", change: "read" },
  "PATCH /crm/objects/2026-09/goal_targets/{goalTargetId}": {
    name: "updateGoalTarget",
    change: "update",
  },

  // Invoices
  "DELETE /crm/objects/2026-09/invoices/{invoiceId}": { name: "archiveInvoice", change: "delete" },
  "POST /crm/objects/2026-09/invoices/batch/archive": {
    name: "batchArchiveInvoices",
    change: "delete",
  },
  "POST /crm/objects/2026-09/invoices/batch/create": {
    name: "batchCreateInvoices",
    change: "create",
  },
  "POST /crm/objects/2026-09/invoices/batch/read": { name: "batchReadInvoices", change: "read" },
  "POST /crm/objects/2026-09/invoices/batch/update": {
    name: "batchUpdateInvoices",
    change: "update",
  },
  "POST /crm/objects/2026-09/invoices/batch/upsert": {
    name: "batchUpsertInvoices",
    change: "update",
  },
  "POST /crm/objects/2026-09/invoices": { name: "createInvoice", change: "create" },
  "GET /crm/objects/2026-09/invoices/{invoiceId}": { name: "getInvoice" },
  "GET /crm/objects/2026-09/invoices/{invoiceId}/associations/{toObjectType}": {
    name: "listInvoiceAssociations",
  },
  "GET /crm/objects/2026-09/invoices": { name: "listInvoices" },
  "POST /crm/objects/2026-09/invoices/merge": { name: "mergeInvoices", change: "delete" },
  "POST /crm/objects/2026-09/invoices/search": { name: "searchInvoices", change: "read" },
  "PATCH /crm/objects/2026-09/invoices/{invoiceId}": { name: "updateInvoice", change: "update" },

  // Leads
  "DELETE /crm/objects/2026-09/leads/{leadsId}": { name: "archiveLead", change: "delete" },
  "POST /crm/objects/2026-09/leads/batch/archive": { name: "batchArchiveLeads", change: "delete" },
  "POST /crm/objects/2026-09/leads/batch/create": { name: "batchCreateLeads", change: "create" },
  "POST /crm/objects/2026-09/leads/batch/read": { name: "batchReadLeads", change: "read" },
  "POST /crm/objects/2026-09/leads/batch/update": { name: "batchUpdateLeads", change: "update" },
  "POST /crm/objects/2026-09/leads/batch/upsert": { name: "batchUpsertLeads", change: "update" },
  "POST /crm/objects/2026-09/leads": { name: "createLead", change: "create" },
  "GET /crm/objects/2026-09/leads/{leadsId}": { name: "getLead" },
  "GET /crm/objects/2026-09/leads/{leadsId}/associations/{toObjectType}": {
    name: "listLeadAssociations",
  },
  "GET /crm/objects/2026-09/leads": { name: "listLeads" },
  "POST /crm/objects/2026-09/leads/merge": { name: "mergeLeads", change: "delete" },
  "POST /crm/objects/2026-09/leads/search": { name: "searchLeads", change: "read" },
  "PATCH /crm/objects/2026-09/leads/{leadsId}": { name: "updateLead", change: "update" },

  // Line items
  "DELETE /crm/objects/2026-09/line_items/{lineItemId}": {
    name: "archiveLineItem",
    change: "delete",
  },
  "POST /crm/objects/2026-09/line_items/batch/archive": {
    name: "batchArchiveLineItems",
    change: "delete",
  },
  "POST /crm/objects/2026-09/line_items/batch/create": {
    name: "batchCreateLineItems",
    change: "create",
  },
  "POST /crm/objects/2026-09/line_items/batch/read": { name: "batchReadLineItems", change: "read" },
  "POST /crm/objects/2026-09/line_items/batch/update": {
    name: "batchUpdateLineItems",
    change: "update",
  },
  "POST /crm/objects/2026-09/line_items/batch/upsert": {
    name: "batchUpsertLineItems",
    change: "update",
  },
  "POST /crm/objects/2026-09/line_items": { name: "createLineItem", change: "create" },
  "GET /crm/objects/2026-09/line_items/{lineItemId}": { name: "getLineItem" },
  "GET /crm/objects/2026-09/line_items/{lineItemId}/associations/{toObjectType}": {
    name: "listLineItemAssociations",
  },
  "GET /crm/objects/2026-09/line_items": { name: "listLineItems" },
  "POST /crm/objects/2026-09/line_items/merge": { name: "mergeLineItems", change: "delete" },
  "POST /crm/objects/2026-09/line_items/search": { name: "searchLineItems", change: "read" },
  "PATCH /crm/objects/2026-09/line_items/{lineItemId}": {
    name: "updateLineItem",
    change: "update",
  },

  // Listings
  "DELETE /crm/objects/2026-09/0-420/{listingId}": { name: "archiveListing", change: "delete" },
  "POST /crm/objects/2026-09/0-420/batch/archive": {
    name: "batchArchiveListings",
    change: "delete",
  },
  "POST /crm/objects/2026-09/0-420/batch/create": { name: "batchCreateListings", change: "create" },
  "POST /crm/objects/2026-09/0-420/batch/read": { name: "batchReadListings", change: "read" },
  "POST /crm/objects/2026-09/0-420/batch/update": { name: "batchUpdateListings", change: "update" },
  "POST /crm/objects/2026-09/0-420/batch/upsert": { name: "batchUpsertListings", change: "update" },
  "POST /crm/objects/2026-09/0-420": { name: "createListing", change: "create" },
  "GET /crm/objects/2026-09/0-420/{listingId}": { name: "getListing" },
  "GET /crm/objects/2026-09/listings/{listingId}/associations/{toObjectType}": {
    name: "listListingAssociations",
  },
  "GET /crm/objects/2026-09/0-420": { name: "listListings" },
  "POST /crm/objects/2026-09/listings/merge": { name: "mergeListings", change: "delete" },
  "POST /crm/objects/2026-09/0-420/search": { name: "searchListings", change: "read" },
  "PATCH /crm/objects/2026-09/0-420/{listingId}": { name: "updateListing", change: "update" },

  // Meetings
  "DELETE /crm/objects/2026-09/meetings/{meetingId}": { name: "archiveMeeting", change: "delete" },
  "POST /crm/objects/2026-09/meetings/batch/archive": {
    name: "batchArchiveMeetings",
    change: "delete",
  },
  "POST /crm/objects/2026-09/meetings/batch/create": {
    name: "batchCreateMeetings",
    change: "create",
  },
  "POST /crm/objects/2026-09/meetings/batch/read": { name: "batchReadMeetings", change: "read" },
  "POST /crm/objects/2026-09/meetings/batch/update": {
    name: "batchUpdateMeetings",
    change: "update",
  },
  "POST /crm/objects/2026-09/meetings/batch/upsert": {
    name: "batchUpsertMeetings",
    change: "update",
  },
  "POST /crm/objects/2026-09/meetings": { name: "createMeeting", change: "create" },
  "GET /crm/objects/2026-09/meetings/{meetingId}": { name: "getMeeting" },
  "GET /crm/objects/2026-09/meetings/{meetingId}/associations/{toObjectType}": {
    name: "listMeetingAssociations",
  },
  "GET /crm/objects/2026-09/meetings": { name: "listMeetings" },
  "POST /crm/objects/2026-09/meetings/merge": { name: "mergeMeetings", change: "delete" },
  "POST /crm/objects/2026-09/meetings/search": { name: "searchMeetings", change: "read" },
  "PATCH /crm/objects/2026-09/meetings/{meetingId}": { name: "updateMeeting", change: "update" },

  // Notes
  "DELETE /crm/objects/2026-09/notes/{noteId}": { name: "archiveNote", change: "delete" },
  "POST /crm/objects/2026-09/notes/batch/archive": { name: "batchArchiveNotes", change: "delete" },
  "POST /crm/objects/2026-09/notes/batch/create": { name: "batchCreateNotes", change: "create" },
  "POST /crm/objects/2026-09/notes/batch/read": { name: "batchReadNotes", change: "read" },
  "POST /crm/objects/2026-09/notes/batch/update": { name: "batchUpdateNotes", change: "update" },
  "POST /crm/objects/2026-09/notes/batch/upsert": { name: "batchUpsertNotes", change: "update" },
  "POST /crm/objects/2026-09/notes": { name: "createNote", change: "create" },
  "GET /crm/objects/2026-09/notes/{noteId}": { name: "getNote" },
  "GET /crm/objects/2026-09/notes/{noteId}/associations/{toObjectType}": {
    name: "listNoteAssociations",
  },
  "GET /crm/objects/2026-09/notes": { name: "listNotes" },
  "POST /crm/objects/2026-09/notes/merge": { name: "mergeNotes", change: "delete" },
  "POST /crm/objects/2026-09/notes/search": { name: "searchNotes", change: "read" },
  "PATCH /crm/objects/2026-09/notes/{noteId}": { name: "updateNote", change: "update" },

  // Orders
  "DELETE /crm/objects/2026-09/orders/{orderId}": { name: "archiveOrder", change: "delete" },
  "POST /crm/objects/2026-09/orders/batch/archive": {
    name: "batchArchiveOrders",
    change: "delete",
  },
  "POST /crm/objects/2026-09/orders/batch/create": { name: "batchCreateOrders", change: "create" },
  "POST /crm/objects/2026-09/orders/batch/read": { name: "batchReadOrders", change: "read" },
  "POST /crm/objects/2026-09/orders/batch/update": { name: "batchUpdateOrders", change: "update" },
  "POST /crm/objects/2026-09/orders/batch/upsert": { name: "batchUpsertOrders", change: "update" },
  "POST /crm/objects/2026-09/orders": { name: "createOrder", change: "create" },
  "GET /crm/objects/2026-09/orders/{orderId}": { name: "getOrder" },
  "GET /crm/objects/2026-09/orders/{orderId}/associations/{toObjectType}": {
    name: "listOrderAssociations",
  },
  "GET /crm/objects/2026-09/orders": { name: "listOrders" },
  "POST /crm/objects/2026-09/orders/merge": { name: "mergeOrders", change: "delete" },
  "POST /crm/objects/2026-09/orders/search": { name: "searchOrders", change: "read" },
  "PATCH /crm/objects/2026-09/orders/{orderId}": { name: "updateOrder", change: "update" },

  // Partner clients
  "DELETE /crm/objects/2026-09/partner_clients/{partnerClientId}": {
    name: "archivePartnerClient",
    change: "delete",
  },
  "POST /crm/objects/2026-09/partner_clients/batch/archive": {
    name: "batchArchivePartnerClients",
    change: "delete",
  },
  "POST /crm/objects/2026-09/partner_clients/batch/create": {
    name: "batchCreatePartnerClients",
    change: "create",
  },
  "POST /crm/objects/2026-09/partner_clients/batch/read": {
    name: "batchReadPartnerClients",
    change: "read",
  },
  "POST /crm/objects/2026-09/partner_clients/batch/update": {
    name: "batchUpdatePartnerClients",
    change: "update",
  },
  "POST /crm/objects/2026-09/partner_clients/batch/upsert": {
    name: "batchUpsertPartnerClients",
    change: "update",
  },
  "POST /crm/objects/2026-09/partner_clients": { name: "createPartnerClient", change: "create" },
  "GET /crm/objects/2026-09/partner_clients/{partnerClientId}": { name: "getPartnerClient" },
  "GET /crm/objects/2026-09/partner_clients/{partnerClientId}/associations/{toObjectType}": {
    name: "listPartnerClientAssociations",
  },
  "GET /crm/objects/2026-09/partner_clients": { name: "listPartnerClients" },
  "POST /crm/objects/2026-09/partner_clients/merge": {
    name: "mergePartnerClients",
    change: "delete",
  },
  "POST /crm/objects/2026-09/partner_clients/search": {
    name: "searchPartnerClients",
    change: "read",
  },
  "PATCH /crm/objects/2026-09/partner_clients/{partnerClientId}": {
    name: "updatePartnerClient",
    change: "update",
  },

  // Partner services
  "DELETE /crm/objects/2026-09/partner_services/{partnerServiceId}": {
    name: "archivePartnerService",
    change: "delete",
  },
  "POST /crm/objects/2026-09/partner_services/batch/archive": {
    name: "batchArchivePartnerServices",
    change: "delete",
  },
  "POST /crm/objects/2026-09/partner_services/batch/create": {
    name: "batchCreatePartnerServices",
    change: "create",
  },
  "POST /crm/objects/2026-09/partner_services/batch/read": {
    name: "batchReadPartnerServices",
    change: "read",
  },
  "POST /crm/objects/2026-09/partner_services/batch/update": {
    name: "batchUpdatePartnerServices",
    change: "update",
  },
  "POST /crm/objects/2026-09/partner_services/batch/upsert": {
    name: "batchUpsertPartnerServices",
    change: "update",
  },
  "POST /crm/objects/2026-09/partner_services": { name: "createPartnerService", change: "create" },
  "GET /crm/objects/2026-09/partner_services/{partnerServiceId}": { name: "getPartnerService" },
  "GET /crm/objects/2026-09/partner_services/{partnerServiceId}/associations/{toObjectType}": {
    name: "listPartnerServiceAssociations",
  },
  "GET /crm/objects/2026-09/partner_services": { name: "listPartnerServices" },
  "POST /crm/objects/2026-09/partner_services/merge": {
    name: "mergePartnerServices",
    change: "delete",
  },
  "POST /crm/objects/2026-09/partner_services/search": {
    name: "searchPartnerServices",
    change: "read",
  },
  "PATCH /crm/objects/2026-09/partner_services/{partnerServiceId}": {
    name: "updatePartnerService",
    change: "update",
  },

  // Postal mail
  "DELETE /crm/objects/2026-09/postal_mail/{postalMailId}": {
    name: "archivePostalMail",
    change: "delete",
  },
  "POST /crm/objects/2026-09/postal_mail/batch/archive": {
    name: "batchArchivePostalMail",
    change: "delete",
  },
  "POST /crm/objects/2026-09/postal_mail/batch/create": {
    name: "batchCreatePostalMail",
    change: "create",
  },
  "POST /crm/objects/2026-09/postal_mail/batch/read": {
    name: "batchReadPostalMail",
    change: "read",
  },
  "POST /crm/objects/2026-09/postal_mail/batch/update": {
    name: "batchUpdatePostalMail",
    change: "update",
  },
  "POST /crm/objects/2026-09/postal_mail/batch/upsert": {
    name: "batchUpsertPostalMail",
    change: "update",
  },
  "POST /crm/objects/2026-09/postal_mail": { name: "createPostalMail", change: "create" },
  "GET /crm/objects/2026-09/postal_mail/{postalMailId}": { name: "getPostalMail" },
  "GET /crm/objects/2026-09/postal_mail": { name: "listPostalMail" },
  "GET /crm/objects/2026-09/postal_mail/{postalMailId}/associations/{toObjectType}": {
    name: "listPostalMailAssociations",
  },
  "POST /crm/objects/2026-09/postal_mail/merge": { name: "mergePostalMail", change: "delete" },
  "POST /crm/objects/2026-09/postal_mail/search": { name: "searchPostalMail", change: "read" },
  "PATCH /crm/objects/2026-09/postal_mail/{postalMailId}": {
    name: "updatePostalMail",
    change: "update",
  },

  // Products
  "DELETE /crm/objects/2026-09/products/{productId}": { name: "archiveProduct", change: "delete" },
  "POST /crm/objects/2026-09/products/batch/archive": {
    name: "batchArchiveProducts",
    change: "delete",
  },
  "POST /crm/objects/2026-09/products/batch/create": {
    name: "batchCreateProducts",
    change: "create",
  },
  "POST /crm/objects/2026-09/products/batch/read": { name: "batchReadProducts", change: "read" },
  "POST /crm/objects/2026-09/products/batch/update": {
    name: "batchUpdateProducts",
    change: "update",
  },
  "POST /crm/objects/2026-09/products/batch/upsert": {
    name: "batchUpsertProducts",
    change: "update",
  },
  "POST /crm/objects/2026-09/products": { name: "createProduct", change: "create" },
  "GET /crm/objects/2026-09/products/{productId}": { name: "getProduct" },
  "GET /crm/objects/2026-09/products/{productId}/associations/{toObjectType}": {
    name: "listProductAssociations",
  },
  "GET /crm/objects/2026-09/products": { name: "listProducts" },
  "POST /crm/objects/2026-09/products/merge": { name: "mergeProducts", change: "delete" },
  "POST /crm/objects/2026-09/products/search": { name: "searchProducts", change: "read" },
  "PATCH /crm/objects/2026-09/products/{productId}": { name: "updateProduct", change: "update" },

  // Projects
  "DELETE /crm/objects/2026-09/projects/{projectId}": { name: "archiveProject", change: "delete" },
  "POST /crm/objects/2026-09/projects/batch/archive": {
    name: "batchArchiveProjects",
    change: "delete",
  },
  "POST /crm/objects/2026-09/projects/batch/create": {
    name: "batchCreateProjects",
    change: "create",
  },
  "POST /crm/objects/2026-09/projects/batch/read": { name: "batchReadProjects", change: "read" },
  "POST /crm/objects/2026-09/projects/batch/update": {
    name: "batchUpdateProjects",
    change: "update",
  },
  "POST /crm/objects/2026-09/projects/batch/upsert": {
    name: "batchUpsertProjects",
    change: "update",
  },
  "POST /crm/objects/2026-09/projects": { name: "createProject", change: "create" },
  "GET /crm/objects/2026-09/projects/{projectId}": { name: "getProject" },
  "GET /crm/objects/2026-09/projects/{projectId}/associations/{toObjectType}": {
    name: "listProjectAssociations",
  },
  "GET /crm/objects/2026-09/projects": { name: "listProjects" },
  "POST /crm/objects/2026-09/projects/merge": { name: "mergeProjects", change: "delete" },
  "POST /crm/objects/2026-09/projects/search": { name: "searchProjects", change: "read" },
  "PATCH /crm/objects/2026-09/projects/{projectId}": { name: "updateProject", change: "update" },

  // Quotes
  "DELETE /crm/objects/2026-09/quotes/{quoteId}": { name: "archiveQuote", change: "delete" },
  "POST /crm/objects/2026-09/quotes/batch/archive": {
    name: "batchArchiveQuotes",
    change: "delete",
  },
  "POST /crm/objects/2026-09/quotes/batch/create": { name: "batchCreateQuotes", change: "create" },
  "POST /crm/objects/2026-09/quotes/batch/read": { name: "batchReadQuotes", change: "read" },
  "POST /crm/objects/2026-09/quotes/batch/update": { name: "batchUpdateQuotes", change: "update" },
  "POST /crm/objects/2026-09/quotes/batch/upsert": { name: "batchUpsertQuotes", change: "update" },
  "POST /crm/objects/2026-09/quotes": { name: "createQuote", change: "create" },
  "GET /crm/objects/2026-09/quotes/{quoteId}": { name: "getQuote" },
  "GET /crm/objects/2026-09/quotes/{quoteId}/associations/{toObjectType}": {
    name: "listQuoteAssociations",
  },
  "GET /crm/objects/2026-09/quotes": { name: "listQuotes" },
  "POST /crm/objects/2026-09/quotes/merge": { name: "mergeQuotes", change: "delete" },
  "POST /crm/objects/2026-09/quotes/search": { name: "searchQuotes", change: "read" },
  "PATCH /crm/objects/2026-09/quotes/{quoteId}": { name: "updateQuote", change: "update" },

  // Services
  "DELETE /crm/objects/2026-09/0-162/{serviceId}": { name: "archiveService", change: "delete" },
  "POST /crm/objects/2026-09/0-162/batch/archive": {
    name: "batchArchiveServices",
    change: "delete",
  },
  "POST /crm/objects/2026-09/0-162/batch/create": { name: "batchCreateServices", change: "create" },
  "POST /crm/objects/2026-09/0-162/batch/read": { name: "batchReadServices", change: "read" },
  "POST /crm/objects/2026-09/0-162/batch/update": { name: "batchUpdateServices", change: "update" },
  "POST /crm/objects/2026-09/0-162/batch/upsert": { name: "batchUpsertServices", change: "update" },
  "POST /crm/objects/2026-09/0-162": { name: "createService", change: "create" },
  "GET /crm/objects/2026-09/0-162/{serviceId}": { name: "getService" },
  "GET /crm/objects/2026-09/services/{serviceId}/associations/{toObjectType}": {
    name: "listServiceAssociations",
  },
  "GET /crm/objects/2026-09/0-162": { name: "listServices" },
  "POST /crm/objects/2026-09/services/merge": { name: "mergeServices", change: "delete" },
  "POST /crm/objects/2026-09/0-162/search": { name: "searchServices", change: "read" },
  "PATCH /crm/objects/2026-09/0-162/{serviceId}": { name: "updateService", change: "update" },

  // Subscriptions
  "DELETE /crm/objects/2026-09/subscriptions/{subscriptionId}": {
    name: "archiveSubscription",
    change: "delete",
  },
  "POST /crm/objects/2026-09/subscriptions/batch/archive": {
    name: "batchArchiveSubscriptions",
    change: "delete",
  },
  "POST /crm/objects/2026-09/subscriptions/batch/create": {
    name: "batchCreateSubscriptions",
    change: "create",
  },
  "POST /crm/objects/2026-09/subscriptions/batch/read": {
    name: "batchReadSubscriptions",
    change: "read",
  },
  "POST /crm/objects/2026-09/subscriptions/batch/update": {
    name: "batchUpdateSubscriptions",
    change: "update",
  },
  "POST /crm/objects/2026-09/subscriptions/batch/upsert": {
    name: "batchUpsertSubscriptions",
    change: "update",
  },
  "POST /crm/objects/2026-09/subscriptions": { name: "createSubscription", change: "create" },
  "GET /crm/objects/2026-09/subscriptions/{subscriptionId}": { name: "getSubscription" },
  "GET /crm/objects/2026-09/subscriptions/{subscriptionId}/associations/{toObjectType}": {
    name: "listSubscriptionAssociations",
  },
  "GET /crm/objects/2026-09/subscriptions": { name: "listSubscriptions" },
  "POST /crm/objects/2026-09/subscriptions/merge": { name: "mergeSubscriptions", change: "delete" },
  "POST /crm/objects/2026-09/subscriptions/search": { name: "searchSubscriptions", change: "read" },
  "PATCH /crm/objects/2026-09/subscriptions/{subscriptionId}": {
    name: "updateSubscription",
    change: "update",
  },

  // Tasks
  "DELETE /crm/objects/2026-09/tasks/{taskId}": { name: "archiveTask", change: "delete" },
  "POST /crm/objects/2026-09/tasks/batch/archive": { name: "batchArchiveTasks", change: "delete" },
  "POST /crm/objects/2026-09/tasks/batch/create": { name: "batchCreateTasks", change: "create" },
  "POST /crm/objects/2026-09/tasks/batch/read": { name: "batchReadTasks", change: "read" },
  "POST /crm/objects/2026-09/tasks/batch/update": { name: "batchUpdateTasks", change: "update" },
  "POST /crm/objects/2026-09/tasks/batch/upsert": { name: "batchUpsertTasks", change: "update" },
  "POST /crm/objects/2026-09/tasks": { name: "createTask", change: "create" },
  "GET /crm/objects/2026-09/tasks/{taskId}": { name: "getTask" },
  "GET /crm/objects/2026-09/tasks/{taskId}/associations/{toObjectType}": {
    name: "listTaskAssociations",
  },
  "GET /crm/objects/2026-09/tasks": { name: "listTasks" },
  "POST /crm/objects/2026-09/tasks/merge": { name: "mergeTasks", change: "delete" },
  "POST /crm/objects/2026-09/tasks/search": { name: "searchTasks", change: "read" },
  "PATCH /crm/objects/2026-09/tasks/{taskId}": { name: "updateTask", change: "update" },

  // Taxes
  "DELETE /crm/objects/2026-09/taxes/{taxId}": { name: "archiveTax", change: "delete" },
  "POST /crm/objects/2026-09/taxes/batch/archive": { name: "batchArchiveTaxes", change: "delete" },
  "POST /crm/objects/2026-09/taxes/batch/create": { name: "batchCreateTaxes", change: "create" },
  "POST /crm/objects/2026-09/taxes/batch/read": { name: "batchReadTaxes", change: "read" },
  "POST /crm/objects/2026-09/taxes/batch/update": { name: "batchUpdateTaxes", change: "update" },
  "POST /crm/objects/2026-09/taxes/batch/upsert": { name: "batchUpsertTaxes", change: "update" },
  "POST /crm/objects/2026-09/taxes": { name: "createTax", change: "create" },
  "GET /crm/objects/2026-09/taxes/{taxId}": { name: "getTax" },
  "GET /crm/objects/2026-09/taxes/{taxId}/associations/{toObjectType}": {
    name: "listTaxAssociations",
  },
  "GET /crm/objects/2026-09/taxes": { name: "listTaxes" },
  "POST /crm/objects/2026-09/taxes/merge": { name: "mergeTaxes", change: "delete" },
  "POST /crm/objects/2026-09/taxes/search": { name: "searchTaxes", change: "read" },
  "PATCH /crm/objects/2026-09/taxes/{taxId}": { name: "updateTax", change: "update" },

  // Tickets
  "DELETE /crm/objects/2026-09/tickets/{ticketId}": { name: "archiveTicket", change: "delete" },
  "POST /crm/objects/2026-09/tickets/batch/archive": {
    name: "batchArchiveTickets",
    change: "delete",
  },
  "POST /crm/objects/2026-09/tickets/batch/create": {
    name: "batchCreateTickets",
    change: "create",
  },
  "POST /crm/objects/2026-09/tickets/batch/read": { name: "batchReadTickets", change: "read" },
  "POST /crm/objects/2026-09/tickets/batch/update": {
    name: "batchUpdateTickets",
    change: "update",
  },
  "POST /crm/objects/2026-09/tickets/batch/upsert": {
    name: "batchUpsertTickets",
    change: "update",
  },
  "POST /crm/objects/2026-09/tickets": { name: "createTicket", change: "create" },
  "GET /crm/objects/2026-09/tickets/{ticketId}": { name: "getTicket" },
  "GET /crm/objects/2026-09/tickets/{ticketId}/associations/{toObjectType}": {
    name: "listTicketAssociations",
  },
  "GET /crm/objects/2026-09/tickets": { name: "listTickets" },
  "POST /crm/objects/2026-09/tickets/merge": { name: "mergeTickets", change: "delete" },
  "POST /crm/objects/2026-09/tickets/search": { name: "searchTickets", change: "read" },
  "PATCH /crm/objects/2026-09/tickets/{ticketId}": { name: "updateTicket", change: "update" },

  // Users
  "DELETE /crm/objects/2026-09/users/{userId}": { name: "archiveUser", change: "delete" },
  "POST /crm/objects/2026-09/users/batch/archive": { name: "batchArchiveUsers", change: "delete" },
  "POST /crm/objects/2026-09/users/batch/create": { name: "batchCreateUsers", change: "create" },
  "POST /crm/objects/2026-09/users/batch/read": { name: "batchReadUsers", change: "read" },
  "POST /crm/objects/2026-09/users/batch/update": { name: "batchUpdateUsers", change: "update" },
  "POST /crm/objects/2026-09/users/batch/upsert": { name: "batchUpsertUsers", change: "update" },
  "POST /crm/objects/2026-09/users": { name: "createUser", change: "create" },
  "GET /crm/objects/2026-09/users/{userId}": { name: "getUser" },
  "GET /crm/objects/2026-09/users/{userId}/associations/{toObjectType}": {
    name: "listUserAssociations",
  },
  "GET /crm/objects/2026-09/users": { name: "listUsers" },
  "POST /crm/objects/2026-09/users/merge": { name: "mergeUsers", change: "delete" },
  "POST /crm/objects/2026-09/users/search": { name: "searchUsers", change: "read" },
  "PATCH /crm/objects/2026-09/users/{userId}": { name: "updateUser", change: "update" },

  // Account and owners
  "GET /account-info/2026-09/details": { name: "getAccountDetails" },
  "GET /crm/owners/2026-09": { name: "listOwners" },

  // Any CRM object by its type, and associations between records
  "DELETE /crm/objects/2026-09/{objectType}/{objectId}": {
    name: "archiveObject",
    change: "delete",
  },
  "POST /crm/objects/2026-09/{objectType}/batch/archive": {
    name: "batchArchiveObjects",
    change: "delete",
  },
  "POST /crm/objects/2026-09/{objectType}/batch/create": {
    name: "batchCreateObjects",
    change: "create",
  },
  "POST /crm/objects/2026-09/{objectType}/batch/read": { name: "batchReadObjects", change: "read" },
  "POST /crm/objects/2026-09/{objectType}/batch/update": {
    name: "batchUpdateObjects",
    change: "update",
  },
  "POST /crm/objects/2026-09/{objectType}/batch/upsert": {
    name: "batchUpsertObjects",
    change: "update",
  },
  "PUT /crm/objects/2026-09/{objectType}/{objectId}/associations/{toObjectType}/{toObjectId}": {
    name: "createAssociation",
    change: "update",
  },
  "PUT /crm/objects/2026-09/{fromObjectType}/{fromObjectId}/associations/default/{toObjectType}/{toObjectId}":
    { name: "createDefaultAssociation", change: "create" },
  "POST /crm/objects/2026-09/{objectType}": { name: "createObject", change: "create" },
  "GET /crm/objects/2026-09/{objectType}/{objectId}": { name: "getObject" },
  "GET /crm/objects/2026-09/{objectType}/{objectId}/associations/{toObjectType}": {
    name: "listObjectAssociations",
  },
  "GET /crm/objects/2026-09/{objectType}": { name: "listObjects" },
  "POST /crm/objects/2026-09/{objectType}/merge": { name: "mergeObjects", change: "delete" },
  "POST /crm/objects/2026-09/{objectType}/search": { name: "searchObjects", change: "read" },
  "PATCH /crm/objects/2026-09/{objectType}/{objectId}": { name: "updateObject", change: "update" },

  // Custom object schemas
  "POST /crm-object-schemas/2026-09/schemas/batch/read": {
    name: "batchReadSchemas",
    change: "read",
  },
  "GET /crm-object-schemas/2026-09/schemas/{objectType}": { name: "getSchema" },
  "GET /crm-object-schemas/2026-09/schemas": { name: "listSchemas" },

  // Email templates
  "POST /automation/email-templates/2026-09": { name: "createEmailTemplate", change: "create" },
  "GET /automation/email-templates/2026-09/{templateId}": { name: "getEmailTemplate" },
  "GET /automation/email-templates/2026-09/folders": { name: "listEmailTemplateFolders" },
  "GET /automation/email-templates/2026-09": { name: "listEmailTemplates" },
  "PATCH /automation/email-templates/2026-09/{templateId}": {
    name: "updateEmailTemplate",
    change: "update",
  },

  // Meetings scheduler
  "POST /scheduler/2026-09/meetings/meeting-links/book": { name: "bookMeeting", change: "send" },
  "POST /scheduler/2026-09/meetings/calendar": { name: "createCalendarMeeting", change: "send" },
  "GET /scheduler/2026-09/meetings/meeting-links/book/availability-page/{slug}": {
    name: "getMeetingLinkAvailability",
  },
  "GET /scheduler/2026-09/meetings/meeting-links/book/{slug}": {
    name: "getMeetingLinkBookingInfo",
  },
  "GET /scheduler/2026-09/meetings/meeting-links": { name: "listMeetingLinks" },

  // Pipelines and their stages
  "GET /crm/pipelines/2026-09/{objectType}/{pipelineId}": { name: "getPipeline" },
  "GET /crm/pipelines/2026-09/{objectType}/{pipelineId}/audit": { name: "getPipelineAudit" },
  "GET /crm/pipelines/2026-09/{objectType}/{pipelineId}/stages/{stageId}": {
    name: "getPipelineStage",
  },
  "GET /crm/pipelines/2026-09/{objectType}/{pipelineId}/stages/{stageId}/audit": {
    name: "getPipelineStageAudit",
  },
  "GET /crm/pipelines/2026-09/{objectType}/{pipelineId}/stages": { name: "listPipelineStages" },
  "GET /crm/pipelines/2026-09/{objectType}": { name: "listPipelines" },

  // Properties and property groups
  "POST /crm/properties/2026-09/{objectType}/batch/create": {
    name: "batchCreateProperties",
    change: "create",
  },
  "POST /crm/properties/2026-09/{objectType}/batch/read": {
    name: "batchReadProperties",
    change: "read",
  },
  "POST /crm/properties/2026-09/{objectType}": { name: "createProperty", change: "create" },
  "POST /crm/properties/2026-09/{objectType}/groups": {
    name: "createPropertyGroup",
    change: "create",
  },
  "GET /crm/properties/2026-09/{objectType}/{propertyName}": { name: "getProperty" },
  "GET /crm/properties/2026-09/{objectType}/groups/{groupName}": { name: "getPropertyGroup" },
  "GET /crm/properties/2026-09/{objectType}": { name: "listProperties" },
  "GET /crm/properties/2026-09/{objectType}/groups": { name: "listPropertyGroups" },
  "PATCH /crm/properties/2026-09/{objectType}/{propertyName}": {
    name: "updateProperty",
    change: "update",
  },
  "PATCH /crm/properties/2026-09/{objectType}/groups/{groupName}": {
    name: "updatePropertyGroup",
    change: "update",
  },

  // Reporting: dashboards, reports, their exports, favorites and tags. Exports
  // email the dashboard or report, so they count as `send`.
  "GET /analytics/reporting/2027-03-beta/dashboards": { name: "searchDashboards" },
  "POST /analytics/reporting/2027-03-beta/dashboards": {
    name: "createDashboard",
    change: "create",
  },
  "POST /analytics/reporting/2027-03-beta/dashboards/batch/archive": {
    name: "batchArchiveDashboards",
    change: "delete",
  },
  "POST /analytics/reporting/2027-03-beta/dashboards/batch/restore": {
    name: "batchRestoreDashboards",
    change: "update",
  },
  "POST /analytics/reporting/2027-03-beta/dashboards/business-units/batch/update": {
    name: "batchUpdateDashboardBusinessUnits",
    change: "update",
  },
  "POST /analytics/reporting/2027-03-beta/dashboards/owners/batch/update": {
    name: "batchUpdateDashboardOwners",
    change: "update",
  },
  "POST /analytics/reporting/2027-03-beta/dashboards/permissions/batch/update": {
    name: "batchUpdateDashboardPermissions",
    change: "update",
  },
  "GET /analytics/reporting/2027-03-beta/dashboards/{dashboardId}": { name: "getDashboard" },
  "PATCH /analytics/reporting/2027-03-beta/dashboards/{dashboardId}": {
    name: "updateDashboard",
    change: "update",
  },
  "POST /analytics/reporting/2027-03-beta/dashboards/{dashboardId}/batch/widgets": {
    name: "batchAddDashboardReports",
    change: "create",
  },
  "POST /analytics/reporting/2027-03-beta/dashboards/{dashboardId}/clone": {
    name: "cloneDashboard",
    change: "create",
  },
  "POST /analytics/reporting/2027-03-beta/dashboards/{dashboardId}/export": {
    name: "exportDashboard",
    change: "send",
  },
  "PUT /analytics/reporting/2027-03-beta/dashboards/{dashboardId}/widgets/{reportId}": {
    name: "addDashboardReport",
    change: "create",
  },
  "DELETE /analytics/reporting/2027-03-beta/dashboards/{dashboardId}/widgets/{reportId}": {
    name: "removeDashboardReport",
    change: "delete",
  },
  "GET /analytics/reporting/2027-03-beta/favorites": { name: "listFavorites" },
  "POST /analytics/reporting/2027-03-beta/favorites": { name: "addFavorite", change: "create" },
  "POST /analytics/reporting/2027-03-beta/favorites/batch/replace": {
    name: "replaceFavorites",
    change: "update",
  },
  "DELETE /analytics/reporting/2027-03-beta/favorites/{objectType}/{objectId}": {
    name: "removeFavorite",
    change: "delete",
  },
  "POST /analytics/reporting/2027-03-beta/recurring-dashboard-exports": {
    name: "createRecurringDashboardExport",
    change: "send",
  },
  "POST /analytics/reporting/2027-03-beta/recurring-dashboard-exports/batch/purge": {
    name: "batchDeleteRecurringDashboardExports",
    change: "delete",
  },
  "POST /analytics/reporting/2027-03-beta/recurring-dashboard-exports/owners/batch/update": {
    name: "batchUpdateRecurringDashboardExportOwners",
    change: "update",
  },
  "GET /analytics/reporting/2027-03-beta/recurring-dashboard-exports/search": {
    name: "searchRecurringDashboardExports",
  },
  "GET /analytics/reporting/2027-03-beta/recurring-dashboard-exports/{recurringDashboardExportId}":
    { name: "getRecurringDashboardExport" },
  "DELETE /analytics/reporting/2027-03-beta/recurring-dashboard-exports/{recurringDashboardExportId}":
    { name: "deleteRecurringDashboardExport", change: "delete" },
  "PATCH /analytics/reporting/2027-03-beta/recurring-dashboard-exports/{recurringDashboardExportId}":
    { name: "updateRecurringDashboardExport", change: "update" },
  "POST /analytics/reporting/2027-03-beta/recurring-report-exports": {
    name: "createRecurringReportExport",
    change: "send",
  },
  "POST /analytics/reporting/2027-03-beta/recurring-report-exports/batch/purge": {
    name: "batchDeleteRecurringReportExports",
    change: "delete",
  },
  "POST /analytics/reporting/2027-03-beta/recurring-report-exports/owners/batch/update": {
    name: "batchUpdateRecurringReportExportOwners",
    change: "update",
  },
  "GET /analytics/reporting/2027-03-beta/recurring-report-exports/search": {
    name: "searchRecurringReportExports",
  },
  "GET /analytics/reporting/2027-03-beta/recurring-report-exports/{recurringReportExportId}": {
    name: "getRecurringReportExport",
  },
  "DELETE /analytics/reporting/2027-03-beta/recurring-report-exports/{recurringReportExportId}": {
    name: "deleteRecurringReportExport",
    change: "delete",
  },
  "PATCH /analytics/reporting/2027-03-beta/recurring-report-exports/{recurringReportExportId}": {
    name: "updateRecurringReportExport",
    change: "update",
  },
  "GET /analytics/reporting/2027-03-beta/reports": { name: "searchReports" },
  "POST /analytics/reporting/2027-03-beta/reports/batch/archive": {
    name: "batchArchiveReports",
    change: "delete",
  },
  "POST /analytics/reporting/2027-03-beta/reports/batch/restore": {
    name: "batchRestoreReports",
    change: "update",
  },
  "POST /analytics/reporting/2027-03-beta/reports/business-units/batch/update": {
    name: "batchUpdateReportBusinessUnits",
    change: "update",
  },
  "POST /analytics/reporting/2027-03-beta/reports/owners/batch/update": {
    name: "batchUpdateReportOwners",
    change: "update",
  },
  "POST /analytics/reporting/2027-03-beta/reports/permissions/batch/update": {
    name: "batchUpdateReportPermissions",
    change: "update",
  },
  "GET /analytics/reporting/2027-03-beta/reports/{reportId}": { name: "getReport" },
  "PATCH /analytics/reporting/2027-03-beta/reports/{reportId}": {
    name: "updateReport",
    change: "update",
  },
  "POST /analytics/reporting/2027-03-beta/reports/{reportId}/clone": {
    name: "cloneReport",
    change: "create",
  },
  "POST /analytics/reporting/2027-03-beta/reports/{reportId}/export": {
    name: "exportReport",
    change: "send",
  },
  "GET /analytics/reporting/2027-03-beta/tags": { name: "listReportingTags" },
  "POST /analytics/reporting/2027-03-beta/tags": { name: "createReportingTag", change: "create" },
  "POST /analytics/reporting/2027-03-beta/tags/associations/batch/create": {
    name: "batchCreateReportingTagAssociations",
    change: "create",
  },
  "POST /analytics/reporting/2027-03-beta/tags/associations/batch/purge": {
    name: "batchDeleteReportingTagAssociations",
    change: "delete",
  },
  "DELETE /analytics/reporting/2027-03-beta/tags/{tagId}": {
    name: "deleteReportingTag",
    change: "delete",
  },
  "PATCH /analytics/reporting/2027-03-beta/tags/{tagId}": {
    name: "updateReportingTag",
    change: "update",
  },

  // Sequences; enrolling a contact starts sending the sequence's emails
  "POST /automation/sequences/2026-09/serviceaccounts/sequences": {
    name: "createSequence",
    change: "create",
  },
  "DELETE /automation/sequences/2026-09/serviceaccounts/sequences/{sequenceId}": {
    name: "deleteSequence",
    change: "delete",
  },
  "POST /automation/sequences/2026-09/serviceaccounts/enrollments": {
    name: "enrollInSequence",
    change: "send",
  },
  "GET /automation/sequences/2026-09/serviceaccounts/sequences/{sequenceId}": {
    name: "getSequence",
  },
  "GET /automation/sequences/2026-09/serviceaccounts/sequences/{sequenceId}/performance": {
    name: "getSequencePerformance",
  },
  "GET /automation/sequences/2026-09/serviceaccounts/sequences": { name: "listSequences" },
  "PUT /automation/sequences/2026-09/serviceaccounts/sequences/{sequenceId}": {
    name: "updateSequence",
    change: "update",
  },

  // Workflows
  "POST /automation/v4/workflow-id-mappings/batch/read": {
    name: "batchReadWorkflowIdMappings",
    change: "read",
  },
  "POST /automation/v4/flows/batch/read": { name: "batchReadWorkflows", change: "read" },
  "POST /automation/v4/flows": { name: "createWorkflow", change: "send" },
  "DELETE /automation/v4/flows/{flowId}": { name: "deleteWorkflow", change: "delete" },
  "GET /automation/v4/flows/{flowId}": { name: "getWorkflow" },
  "GET /automation/v4/flows": { name: "listWorkflows" },
  "PUT /automation/v4/flows/{flowId}": { name: "updateWorkflow", change: "update" },
} satisfies Record<string, { name: string; change?: Change | "read" }>;

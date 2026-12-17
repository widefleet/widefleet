---
name: sevdesk
description: Work with contacts, invoices, orders, credit notes, vouchers, bank transactions, parts and DATEV exports in sevdesk, with typed results and approval before changes.
---

Work with contacts, invoices, orders, credit notes, vouchers, bank transactions,
parts, tags and exports in sevdesk from your agents and apps. Each person connects
their own sevdesk user with its API token and acts with that user's rights.

## Set up

Install the template. Then each person connects their account:

1. In sevdesk, copy your API token from your settings. sevdesk offers the API from
   the Buchhaltung Pro plan and gives each administrator one token.
2. Open the app, paste the token and select **Connect sevdesk**.

The token does not expire. When you generate a new one in sevdesk, the old one
stops working; save the new token on the app's page.

## Use it

Ask your agent, for example "List last month's unpaid invoices with their
customers". To call it from your own app, connect it from the app's directory:

```sh
widefleet connect sevdesk --as SEVDESK
```

Each sevdesk API operation is a method, such as `listInvoices`, `saveInvoice`,
`sendInvoiceViaEmail`, `saveVoucher` and `startDatevCsvExport`. See [using a
template app](https://widefleet.com/docs/guides/app-templates#use-from-agents-and-apps)
for calls, approvals and results.

Reading never asks. Changes ask first as each person's approval level on the app's
page says. Reading a document's PDF and starting a DATEV export ask too, because
sevdesk can mark the document as sent or enshrine what it exports.

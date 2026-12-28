---
name: Lexware
description: Read and write Lexware Office contacts, articles, invoices, quotations and other sales vouchers, bookkeeping vouchers and files through the Lexware API, with typed results.
---

Work with contacts and articles, create quotations, order confirmations, delivery
notes, invoices, credit notes and dunnings, download their PDF and XRechnung files,
and record bookkeeping vouchers with their receipts from your agents and apps. Each
person connects their Lexware Office organization with their own Public API key.

## Set up

Install the template. Then each person connects their organization:

1. Open the [Public API page](https://app.lexware.de/addons/public-api) in Lexware
   Office, create a key and choose what apps may read and change. Copy the key.
2. Open the app, paste the key and select **Connect**.

A key reaches only the areas chosen for it. To allow more, create a new key and save
it on the app's page.

## Use it

Ask your agent, for example "Which invoices are overdue, and by how much?". To call
it from your own app, connect it from the app's directory:

```sh
widefleet connect lexware --as LEXWARE
```

Each Lexware API operation is a method, such as `getVoucherlist`, `createInvoice`
and `downloadInvoiceFile`. See [using a template
app](https://widefleet.com/docs/guides/app-templates#use-from-agents-and-apps) for
calls, approvals and results.

Sales vouchers are created as drafts. Creating one finalized, which enters it in the
books, asks the person first unless their approval level is **Never ask**.

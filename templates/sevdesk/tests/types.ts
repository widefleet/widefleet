// Compiled by `pnpm typecheck`: the results a consuming app sees.
import type Sevdesk from "../src/app.ts";

declare const sevdesk: Sevdesk;

export const examples = async () => {
  const invoices = await sevdesk.listInvoices({ status: 200, limit: 50, countAll: true });

  if (invoices.status === "connected") {
    const total: string | undefined = invoices.data.total;
    void total;
  }

  if (invoices.status === "connected")
    for (const invoice of invoices.data.objects ?? []) {
      const number: string | undefined = invoice.invoiceNumber;
      const gross: string | undefined = invoice.sumGross;
      void [number, gross];
    }

  if (invoices.status === "connection_required" || invoices.status === "reconnect_required")
    void invoices.connectUrl;

  if (invoices.status === "sevdesk_error") void invoices.error.message;

  const pdf = await sevdesk.getInvoicePdf({ invoiceId: 101, preventSendBy: true });

  if (pdf.resultType === "input_required") void pdf.inputRequests.approve.message;
  else if (pdf.status === "connected") void pdf.data.content;

  const upload = await sevdesk.uploadVoucherFile({
    body: { file: { mimeType: "application/pdf", base64: "JVBERi0=" } },
  });

  if (upload.status === "connected") void upload.data.objects?.filename;

  // An expense voucher in sevdesk-Update 2.0: a tax rule and an account Datev,
  // without the taxType and accounting type of 1.0.
  await sevdesk.saveVoucher({
    body: {
      voucher: {
        objectName: "Voucher",
        mapAll: true,
        status: 50,
        taxRule: { id: "9", objectName: "TaxRule" },
        creditDebit: "C",
        voucherType: "VOU",
      },
      voucherPosSave: [
        {
          objectName: "VoucherPos",
          mapAll: true,
          accountDatev: { id: 2, objectName: "AccountDatev" },
          taxRate: 19,
          net: true,
          sumNet: 100,
        },
      ],
    },
  });

  // @ts-expect-error An invoice needs its ID.
  await sevdesk.getInvoice({});
  // @ts-expect-error Only one of sevdesk's sort orders.
  await sevdesk.listContacts({ orderByCustomerNumber: "UP" });
};

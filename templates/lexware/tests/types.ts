// Compiled by `pnpm typecheck`: the results a consuming app sees.
import type Lexware from "../src/app.ts";

declare const lexware: Lexware;

export const examples = async () => {
  const open = await lexware.getVoucherlist({
    voucherType: "invoice",
    voucherStatus: "open,overdue",
    size: 50,
  });

  if (open.status === "connected")
    for (const voucher of open.data.content ?? []) {
      const number: string | undefined = voucher.voucherNumber;
      const amount: number | undefined = voucher.openAmount;
      void [number, amount];
    }

  const created = await lexware.createInvoice({
    body: {
      voucherDate: "2026-11-28T00:00:00.000+01:00",
      address: { contactId: "be0b5a7e-0b4e-4f43-8f5e-4f2a4cbd4c37" },
      lineItems: [
        {
          type: "custom",
          name: "Beratung",
          quantity: 1,
          unitName: "Stunde",
          unitPrice: { currency: "EUR", netAmount: 95, taxRatePercentage: 19 },
        },
      ],
      totalPrice: { currency: "EUR" },
      taxConditions: { taxType: "net" },
      shippingConditions: { shippingType: "none" },
    },
  });

  // A change may ask the user first.
  if (created.resultType === "input_required") void created.inputRequests.approve.message;
  else if (created.status === "connected") void created.data.id;
  else if (created.status === "lexware_error") void created.error.body;

  const file = await lexware.downloadInvoiceFile({ id: "invoice-1", accept: "application/xml" });

  if (file.status === "connected" && "text" in file.data) void file.data.text;

  const contact = await lexware.getContact({ id: "contact-1" });

  if (contact.status === "connected") {
    const name: string | undefined = contact.data.company?.name;
    const billing: string | undefined = contact.data.addresses?.billing?.[0]?.city;
    void [name, billing];
  }

  if (contact.status === "permission_required" || contact.status === "reconnect_required")
    void contact.connectUrl;

  // @ts-expect-error A contact needs its ID.
  await lexware.getContact({});
  // @ts-expect-error Paging takes numbers.
  await lexware.listArticles({ page: "0" });
};

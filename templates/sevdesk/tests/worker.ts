import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import App, { UserConnection } from "../src/app.ts";
import type { Environment, Properties } from "../src/context.ts";
import { receipt } from "./fixtures.ts";

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("./worker.ts");
    }
  }
}

type TestEnvironment = Omit<Environment, "WIDEFLEET_KEYS">;

const encoder = new TextEncoder();

// Stands in for the runtime's key binding with a fixed synthetic key.
const testKey = () =>
  crypto.subtle.importKey(
    "raw",
    encoder.encode("synthetic-key-of-thirty-two-byte"),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );

const keys: Environment["WIDEFLEET_KEYS"] = {
  encrypt: async (name, data) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));

    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode(name) },
      await testKey(),
      encoder.encode(data),
    );

    return `v1.${btoa(String.fromCharCode(...iv, ...new Uint8Array(sealed)))}`;
  },
  decrypt: async (name, ciphertext) => {
    const bytes = Uint8Array.from(atob(ciphertext.slice(3)), (character) =>
      character.charCodeAt(0),
    );

    return new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: encoder.encode(name) },
        await testKey(),
        bytes.slice(12),
      ),
    );
  },
};

const testEnvironment = (env: TestEnvironment): Environment => ({ ...env, WIDEFLEET_KEYS: keys });

export class TestApp extends App {
  constructor(ctx: ExecutionContext<Properties>, env: TestEnvironment) {
    super(ctx, testEnvironment(env));
  }
}

export class TestUserConnection extends UserConnection {
  constructor(ctx: ExecutionContext<Properties>, env: TestEnvironment) {
    super(ctx, testEnvironment(env));
  }
}

// The methods these tests call, as a consuming app declares them. Cloudflare's
// RPC types for the loopback binding fail on recursive JSON results (TS2589,
// cloudflare/workerd#3063).
type Binding = Pick<
  TestApp,
  | "connectionStatus"
  | "approvalLevel"
  | "setApprovalLevel"
  | "listInvoices"
  | "getInvoicePdf"
  | "createContact"
  | "deleteContact"
  | "uploadVoucherFile"
  | "saveVoucher"
  | "exportInvoicesCsv"
  | "getNextSequenceNumber"
  | "fetch"
>;

// Widefleet supplies these props after verifying the signed-in caller, and the
// user's answer when it calls a method again after a question.
export default class Host extends WorkerEntrypoint<TestEnvironment> {
  override async fetch(request: Request) {
    const subject = request.headers.get("test-subject");
    const answer = request.headers.get("test-answer");

    const caller = subject
      ? {
          issuer: request.headers.get("test-issuer") ?? "https://identity.example.test",
          subject,
          name: subject,
        }
      : null;

    const input = answer
      ? {
          inputResponses: { approve: { action: z.enum(["accept", "decline"]).parse(answer) } },
        }
      : undefined;

    const stub: unknown = this.ctx.exports.TestApp(
      input ? { props: { caller, input } } : { props: { caller } },
    );

    // SAFETY: TestApp implements every Binding method; the loopback stub calls
    // them over RPC with the same arguments and results.
    const app = stub as Binding;
    const connection = this.ctx.exports.TestUserConnection({ props: { caller } });
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/rpc/personal/status") return Response.json(await connection.status());

    if (path === "/rpc/personal/prepare")
      return Response.json(
        await connection.prepare(z.object({ completionUrl: z.url() }).parse(await request.json())),
      );

    if (path === "/rpc/personal/disconnect") return Response.json(await connection.disconnect());

    if (path === "/rpc/status") return Response.json(await app.connectionStatus());

    if (path === "/rpc/level") return Response.json(await app.approvalLevel());

    if (path === "/rpc/set-level")
      return Response.json(
        await app.setApprovalLevel({
          level: z
            .enum(["all_changes", "updates_and_deletions", "none"])
            .parse(url.searchParams.get("level")),
        }),
      );

    if (path === "/rpc/invoices")
      return Response.json(
        await app.listInvoices({
          status: 200,
          "contact[id]": 12,
          "contact[objectName]": "Contact",
          tags: { "tags[0][id]": "5", "tags[0][objectName]": "Tag" },
          embed: ["contact", "tags"],
          fulltextSearch: "Bäckerei & Café",
          limit: 50,
          countAll: true,
        }),
      );

    if (path === "/rpc/pdf")
      return Response.json(await app.getInvoicePdf({ invoiceId: 101, preventSendBy: true }));

    if (path === "/rpc/create-contact")
      return Response.json(
        await app.createContact({
          body: {
            name: url.searchParams.get("name") ?? "Müller & Söhne GmbH",
            status: 100,
            category: { id: 3, objectName: "Category" },
          },
        }),
      );

    if (path === "/rpc/delete-contact")
      return Response.json(await app.deleteContact({ contactId: 12 }));

    if (path === "/rpc/upload")
      return Response.json(
        await app.uploadVoucherFile({
          body: {
            file: {
              mimeType: "image/png",
              base64: btoa(String.fromCharCode(...receipt)),
            },
          },
        }),
      );

    if (path === "/rpc/save-voucher")
      return Response.json(
        await app.saveVoucher({
          body: {
            voucher: {
              objectName: "Voucher",
              mapAll: true,
              voucherDate: "2026-11-20",
              supplierName: "Bäckerei Kühne",
              description: "Brötchen für das Team ☕",
              status: 50,
              // Vorsteuerabziehbare Aufwendungen, as sevdesk-Update 2.0 books expenses.
              taxRule: { id: "9", objectName: "TaxRule" },
              creditDebit: "C",
              voucherType: "VOU",
            },
            voucherPosSave: [
              {
                objectName: "VoucherPos",
                mapAll: true,
                accountDatev: { id: 2, objectName: "AccountDatev" },
                taxRate: 7,
                net: false,
                sumGross: 12.6,
              },
            ],
            filename: "f019bec36c65f5a0e7d2c63cc33f0681.png",
          },
        }),
      );

    if (path === "/rpc/export")
      return Response.json(
        await app.exportInvoicesCsv({
          "sevQuery[modelName]": "Invoice",
          "sevQuery[objectName]": "SevQuery",
          "sevQuery[filter][invoiceType][]": ["RE", "SR"],
          "sevQuery[filter][startDate]": "2026-11-01T00:00:00+01:00",
          "sevQuery[filter][contact][id]": 12,
          "sevQuery[filter][contact][objectName]": "Contact",
        }),
      );

    if (path === "/rpc/next-number")
      return Response.json(await app.getNextSequenceNumber({ objectType: "Invoice", type: "RE" }));

    if (path === "/rpc/invalid")
      return Response.json(
        // @ts-expect-error Unknown arguments are rejected before anything is sent.
        await app.listInvoices({ status: 200, contactId: 12 }),
      );

    return app.fetch(request);
  }
}

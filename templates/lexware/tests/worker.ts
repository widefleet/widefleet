import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import App, { UserConnection } from "../src/app.ts";
import type { Environment, Properties } from "../src/context.ts";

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
  | "listContacts"
  | "createInvoice"
  | "deleteArticle"
  | "downloadInvoiceFile"
  | "uploadFile"
  | "uploadVoucherFile"
  | "getVoucherlist"
  | "fetch"
>;

// The invoice method as a caller sees it that sends finalize as text.
interface Untyped {
  createInvoice(input: { body: object; finalize: string }): Promise<object>;
}

const invoice = (name: string) => ({
  voucherDate: "2026-11-28T00:00:00.000+01:00",
  address: { name, countryCode: "DE" },
  lineItems: [
    {
      type: "custom",
      name: "Beratung für Grünflächen ✓",
      quantity: 2,
      unitName: "Stunde",
      unitPrice: { currency: "EUR", netAmount: 95.5, taxRatePercentage: 19 },
    },
  ],
  totalPrice: { currency: "EUR" },
  taxConditions: { taxType: "net" },
  shippingConditions: { shippingType: "none" },
});

// Widefleet supplies these props after verifying the signed-in caller, and the
// user's answer when it calls again after a question.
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

    // SAFETY: the same stub, as a caller without the generated types sees it;
    // RPC passes any JSON to the method.
    const untyped = stub as Untyped;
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

    if (path === "/rpc/contacts")
      return Response.json(await app.listContacts({ name: "Müller", customer: true, page: 0 }));

    if (path === "/rpc/invoice") {
      const input: Parameters<Binding["createInvoice"]>[0] = {
        body: invoice(url.searchParams.get("name") ?? "Müller & Söhne GmbH"),
      };

      if (url.searchParams.has("finalize")) input.finalize = true;

      // A caller without the generated types may send finalize as text.
      if (url.searchParams.get("finalize") === "text")
        return Response.json(await untyped.createInvoice({ ...input, finalize: "true" }));

      return Response.json(await app.createInvoice(input));
    }

    if (path === "/rpc/delete-article")
      return Response.json(await app.deleteArticle({ id: "eb46d328-e1dc-11ee-8444-2fadfc15a567" }));

    if (path === "/rpc/download") {
      const accept = url.searchParams.get("accept");

      const input: Parameters<Binding["downloadInvoiceFile"]>[0] = {
        id: "66196c43-baf3-4335-bfee-d610367059db",
      };

      if (accept) input.accept = accept;

      return Response.json(await app.downloadInvoiceFile(input));
    }

    if (path === "/rpc/upload")
      return Response.json(
        await app.uploadFile({
          body: {
            file: {
              mimeType: "application/pdf",
              base64: z.string().parse(url.searchParams.get("base64")),
            },
            type: "voucher",
          },
        }),
      );

    if (path === "/rpc/upload-voucher")
      return Response.json(
        await app.uploadVoucherFile({
          id: "1deeb1c1-47d6-43f9-9512-c18dd37826fe",
          body: { file: { mimeType: "application/pdf", base64: btoa("%PDF") } },
        }),
      );

    if (path === "/rpc/voucherlist")
      return Response.json(
        await app.getVoucherlist({
          voucherType: "invoice",
          voucherStatus: "open,overdue",
          size: 50,
        }),
      );

    if (path === "/rpc/invalid")
      return Response.json(
        // @ts-expect-error Unknown arguments are rejected before anything is sent.
        await app.listContacts({ name: "Müller", pageSize: 5 }),
      );

    return app.fetch(request);
  }
}

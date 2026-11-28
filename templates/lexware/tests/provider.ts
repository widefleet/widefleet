import { Request, Response } from "miniflare";
import { z } from "zod";

type Answer = { status: number; body: object | null; headers: Record<string, string> };

type State = {
  // An answer that replaces the next API response.
  answer: Answer | null;
  // Answers the profile with this status, as for a key without its scope.
  profileStatus: number | null;
  // Whether requests fail before reaching Lexware, as during a network outage.
  offline: boolean;
};

const api = "https://api.lexware.io";

// A synthetic PDF's first bytes, which are not valid UTF-8 text.
export const invoiceFile = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0xff, 0xfe, 0x00, 0x01]);

/** A stand-in for the Lexware API: Public API keys, the profile and some resources. */
export const provider = () => {
  // The organization of each Public API key.
  const keys = new Map<string, { organizationId: string; companyName: string }>();

  const calls: { method: string; url: string; accept: string | null; body: string | null }[] = [];

  const uploads: { type: string; bytes: number[]; uploadType: string | null }[] = [];

  const state: State = { answer: null, profileStatus: null, offline: false };

  return {
    state,
    calls,
    uploads,
    /** Creates a key for an organization, as the Public API page of Lexware Office does. */
    createKey: (companyName: string) => {
      const key = `synthetic-key-${crypto.randomUUID()}`;
      keys.set(key, { organizationId: crypto.randomUUID(), companyName });

      return key;
    },
    /** Revokes a key. */
    revokeKey: (key: string) => keys.delete(key),
    fetch: async (request: Request) => {
      const url = new URL(request.url);
      const path = `${url.origin}${url.pathname}`;

      if (state.offline) throw new Error("Lexware cannot be reached");

      const organization = keys.get(
        (request.headers.get("authorization") ?? "").replace(/^Bearer /, ""),
      );

      if (!organization) return Response.json({ message: "Unauthorized" }, { status: 401 });
      const type = request.headers.get("content-type") ?? "";
      let body: string | null = null;

      if (type.startsWith("multipart/form-data")) {
        const form = await request.formData();
        const file = form.get("file");

        if (!(file instanceof File)) throw new Error("The upload needs a file part");

        uploads.push({
          type: file.type,
          bytes: [...new Uint8Array(await file.arrayBuffer())],
          uploadType: z.string().nullable().parse(form.get("type")),
        });
      } else if (request.method !== "GET") body = await request.text();

      calls.push({
        method: request.method,
        url: url.href,
        accept: request.headers.get("accept"),
        body,
      });

      if (path === `${api}/v1/profile`) {
        if (state.profileStatus)
          return Response.json({ message: "Forbidden" }, { status: state.profileStatus });

        return Response.json({
          ...organization,
          created: { userName: "Erika Musterfrau", userEmail: "erika@example.test" },
          connectionId: crypto.randomUUID(),
          businessFeatures: ["INVOICING", "BOOKKEEPING"],
          taxType: "net",
          smallBusiness: false,
        });
      }

      if (state.answer) {
        const { status, body: answer, headers } = state.answer;
        state.answer = null;

        return answer === null
          ? new Response(null, { status, headers })
          : Response.json(answer, { status, headers });
      }

      if (path === `${api}/v1/contacts` && request.method === "GET")
        return Response.json({
          content: [
            {
              id: "be0b5a7e-0b4e-4f43-8f5e-4f2a4cbd4c37",
              version: 3,
              roles: { customer: { number: 10001 } },
              company: { name: "Müller & Söhne GmbH" },
            },
          ],
          first: true,
          last: true,
          totalPages: 1,
          totalElements: 1,
          numberOfElements: 1,
          size: 25,
          number: 0,
        });

      if (path === `${api}/v1/invoices` && request.method === "POST")
        return Response.json(
          {
            id: "66196c43-baf3-4335-bfee-d610367059db",
            resourceUri: `${api}/v1/invoices/66196c43-baf3-4335-bfee-d610367059db`,
            createdDate: "2026-11-28T10:00:00.000+01:00",
            updatedDate: "2026-11-28T10:00:00.000+01:00",
            version: 1,
          },
          { status: 201 },
        );

      if (
        path === `${api}/v1/articles/eb46d328-e1dc-11ee-8444-2fadfc15a567` &&
        request.method === "DELETE"
      )
        return new Response(null, { status: 204 });

      if (path === `${api}/v1/invoices/66196c43-baf3-4335-bfee-d610367059db/file`)
        return request.headers.get("accept") === "application/xml"
          ? new Response('<?xml version="1.0"?><Invoice>Müller ✓</Invoice>', {
              headers: { "content-type": "application/xml" },
            })
          : new Response(invoiceFile, { headers: { "content-type": "application/pdf" } });

      if (path === `${api}/v1/files` && request.method === "POST")
        return Response.json(
          {
            id: "8118c402-1c70-4da1-a9f1-a22f480cc623",
            voucherId: "1deeb1c1-47d6-43f9-9512-c18dd37826fe",
          },
          { status: 202 },
        );

      if (path === `${api}/v1/voucherlist`)
        return Response.json({
          content: [
            {
              id: "f3d3ae48-30d9-4b56-973a-b3159cbe743c",
              voucherType: "invoice",
              voucherStatus: "open",
              voucherNumber: "RE1012",
              contactName: "Müller & Söhne GmbH",
              openAmount: 74.8,
            },
          ],
          totalPages: 1,
        });

      throw new Error(`Unexpected outbound request: ${request.method} ${url.href}`);
    },
  };
};

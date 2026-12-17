import { Request, Response } from "miniflare";
import { z } from "zod";

type Answer = { status: number; body: object | null; headers: Record<string, string> };

type State = { answer: Answer | null; offline: boolean };

type Call = {
  method: string;
  url: string;
  authorization: string | null;
  userAgent: string | null;
  type: string | null;
  body: string | null;
};

const api = "https://my.sevdesk.de/api/v1";

/** A stand-in for the sevdesk API: API tokens by user and some of its operations. */
export const provider = () => {
  // API tokens by user, as each sevdesk user has one.
  const tokens = new Map<string, string>();
  const calls: Call[] = [];
  const uploads: { name: string; type: string; bytes: number[] }[] = [];

  // An answer that replaces the next API response, and whether requests fail
  // before reaching sevdesk, as during a network outage.
  const state: State = { answer: null, offline: false };

  return {
    state,
    calls,
    uploads,
    /** Shows a user's API token, as sevdesk's user settings do. */
    createToken: (user: string) => {
      const token = crypto.randomUUID().replaceAll("-", "");
      tokens.set(token, user);

      return token;
    },
    /** Generates a new token for the user, which invalidates the old one. */
    revokeToken: (token: string) => tokens.delete(token),
    fetch: async (request: Request) => {
      const url = new URL(request.url);
      const path = url.pathname.replace(/^\/api\/v1/, "");

      if (state.offline) throw new Error("sevdesk cannot be reached");

      if (!url.href.startsWith(`${api}/`))
        throw new Error(`Unexpected outbound request: ${url.origin}${url.pathname}`);

      // sevdesk reads the token itself from the Authorization header, without a scheme.
      const user = tokens.get(request.headers.get("authorization") ?? "");

      if (!user)
        return Response.json(
          { objects: null, error: { message: "Authentication required", code: null } },
          { status: 401 },
        );
      const type = request.headers.get("content-type");
      let body: string | null = null;

      if (type?.startsWith("multipart/form-data")) {
        const form = await request.formData();
        const file = form.get("file");

        if (!(file instanceof File)) throw new Error("The upload needs a file part");
        uploads.push({
          name: file.name,
          type: file.type,
          bytes: [...new Uint8Array(await file.arrayBuffer())],
        });
      } else if (request.method !== "GET") body = await request.text();

      calls.push({
        method: request.method,
        url: url.href,
        authorization: request.headers.get("authorization"),
        userAgent: request.headers.get("user-agent"),
        type,
        body,
      });

      if (state.answer) {
        const { status, body: answer, headers } = state.answer;
        state.answer = null;

        return answer === null
          ? new Response(null, { status, headers })
          : Response.json(answer, { status, headers });
      }

      if (path === "/Tools/bookkeepingSystemVersion")
        return Response.json({ objects: { version: "2.0" } });

      if (path === "/Invoice")
        return Response.json({
          objects: [
            {
              id: "101",
              objectName: "Invoice",
              invoiceNumber: "RE-1001",
              status: "200",
              sumGross: "119.00",
              contact: { id: "12", objectName: "Contact", name: `${user}'s Bäckerei` },
            },
          ],
          total: "1",
        });

      if (path === "/Invoice/101/getPdf")
        return Response.json({
          objects: {
            filename: "RE-1001.pdf",
            mimeType: "application/pdf",
            base64encoded: true,
            content: "JVBERi0=",
          },
        });

      if (path === "/Contact" && request.method === "POST")
        return Response.json(
          {
            objects: {
              id: "13",
              objectName: "Contact",
              ...z.record(z.string(), z.json()).parse(JSON.parse(body ?? "{}")),
            },
          },
          { status: 201 },
        );

      if (path === "/Contact/12" && request.method === "DELETE")
        return Response.json({ objects: [null] });

      if (path === "/Voucher/Factory/uploadTempFile")
        return Response.json(
          {
            objects: {
              pages: 1,
              mimeType: "image/png",
              originMimeType: "image/png",
              filename: "f019bec36c65f5a0e7d2c63cc33f0681.png",
              contentHash: "1998dea8",
              content: [],
            },
          },
          { status: 201 },
        );

      if (path === "/Voucher/Factory/saveVoucher")
        return Response.json(
          { objects: { voucher: { id: "301", objectName: "Voucher" }, voucherPos: [] } },
          { status: 201 },
        );

      if (path === "/Export/invoiceCsv")
        return Response.json({
          objects: {
            filename: "Rechnungen.csv",
            mimetype: "text/csv",
            base64Encoded: true,
            content: "UmU=",
          },
        });

      if (path === "/SevSequence/Factory/getByType")
        return Response.json({ objects: { nextSequence: "RE-1002" } });

      throw new Error(`Unexpected outbound request: ${request.method} ${url.pathname}`);
    },
  };
};

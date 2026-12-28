import { createHash } from "node:crypto";
import { Request, Response } from "miniflare";
import { z } from "zod";

type Answer = { status: number; body: object | null; headers: Record<string, string> };

type State = {
  // An answer that replaces the next API response.
  answer: Answer | null;
};

const api = "https://secure.splitwise.com/api/v3.0";

// A synthetic Splitwise: its OAuth endpoints and the API operations the tests call.
export const provider = () => {
  const codes = new Map<string, { user: string; challenge: string; redirect: string }>();
  const access = new Map<string, string>();
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const state: State = { answer: null };

  return {
    state,
    calls,
    // Ends every token of a person's grant, as removing the app in Splitwise does.
    revoke: (user: string) => {
      for (const [key, owner] of access) if (owner === user) access.delete(key);
    },
    authorize: (location: string, user: string) => {
      const url = new URL(location);

      if (url.origin + url.pathname !== "https://secure.splitwise.com/oauth/authorize")
        throw new Error(`Unexpected authorization at ${url.href}`);

      if (url.searchParams.get("client_id") !== "test-splitwise-client")
        throw new Error("Unknown client");

      if (url.searchParams.get("response_type") !== "code")
        throw new Error("Unexpected response type");
      const oauthState = z.string().min(8).parse(url.searchParams.get("state"));
      const redirect = z.url().parse(url.searchParams.get("redirect_uri"));
      const challenge = z.string().min(1).parse(url.searchParams.get("code_challenge"));

      if (url.searchParams.get("code_challenge_method") !== "S256") throw new Error("Missing PKCE");
      const code = crypto.randomUUID();
      codes.set(code, { user, challenge, redirect });
      const callback = new URL(redirect);
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", oauthState);

      return callback.href;
    },
    fetch: async (request: Request) => {
      const url = new URL(request.url);

      if (url.href === "https://secure.splitwise.com/oauth/token") {
        const form = new URLSearchParams(await request.text());

        if (
          form.get("client_id") !== "test-splitwise-client" ||
          form.get("client_secret") !== "test-splitwise-secret"
        )
          return Response.json({ error: "invalid_client" }, { status: 401 });
        const code = form.get("code") ?? "";
        const saved = codes.get(code);
        codes.delete(code);

        const challenge = createHash("sha256")
          .update(form.get("code_verifier") ?? "")
          .digest("base64url");

        if (
          form.get("grant_type") !== "authorization_code" ||
          !saved ||
          saved.challenge !== challenge ||
          saved.redirect !== form.get("redirect_uri")
        )
          return Response.json({ error: "invalid_grant" }, { status: 400 });

        // Splitwise's access tokens do not expire and come without a refresh token.
        const accessToken = `synthetic-access-${crypto.randomUUID()}`;
        access.set(accessToken, saved.user);

        return Response.json({ access_token: accessToken, token_type: "bearer" });
      }

      const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
      const user = access.get(token);

      if (!user)
        return Response.json(
          { error: "Invalid API request: you are not logged in" },
          { status: 401 },
        );
      const text = await request.text();
      const call: (typeof calls)[number] = { method: request.method, url: url.href };

      if (text)
        call.body = {
          type: request.headers.get("content-type"),
          json: z.json().parse(JSON.parse(text)),
        };
      calls.push(call);

      if (state.answer) {
        const { status, body, headers } = state.answer;
        state.answer = null;

        return body === null
          ? new Response(null, { status, headers })
          : Response.json(body, { status, headers });
      }

      const path = `${url.origin}${url.pathname}`;

      if (path === `${api}/get_current_user`)
        return Response.json({
          user: {
            id: Number(user),
            first_name: "Ada",
            last_name: "Test",
            email: `person${user}@example.test`,
            registration_status: "confirmed",
            default_currency: "EUR",
          },
        });

      if (path === `${api}/get_expenses`)
        return Response.json({
          expenses: [{ id: 51023, group_id: 1234, description: "Groceries", cost: "25.00" }].slice(
            Number(url.searchParams.get("offset") ?? "0"),
          ),
        });

      if (path === `${api}/create_expense` && request.method === "POST") {
        const input = z
          .object({ cost: z.string(), description: z.string(), group_id: z.number() })
          .parse(JSON.parse(text));

        return Response.json({ expenses: [{ id: 51024, ...input }], errors: {} });
      }

      if (path === `${api}/delete_expense/51023` && request.method === "POST")
        return Response.json({ success: true });

      throw new Error(`Unexpected outbound request: ${url.origin}${url.pathname}`);
    },
  };
};

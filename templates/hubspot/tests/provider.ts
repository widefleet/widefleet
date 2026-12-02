import { Request, Response } from "miniflare";
import { z } from "zod";

// An answer carries a JSON body, no body, or raw text such as an HTML error page.
type Answer = { status: number; headers: Record<string, string> } & (
  | { body: object | null }
  | { text: string }
);

type State = {
  refreshes: number;
  unavailable: boolean;
  // An answer that replaces the next API response.
  answer: Answer | null;
};

const api = "https://api.hubapi.com";

/** The scopes the synthetic consent grants: the person's HubSpot permissions allow only these. */
export const grantedScopes = ["oauth", "crm.objects.contacts.read", "crm.objects.contacts.write"];

// The PKCE S256 challenge of a code verifier.
const challengeOf = async (verifier: string) =>
  btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    ),
  )
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const contact = (id: string, firstname: string) => ({
  id,
  properties: { firstname, email: `${firstname.toLowerCase()}@example.com` },
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-02T10:00:00.000Z",
  archived: false,
});

// A synthetic HubSpot: its OAuth endpoints and the API operations the tests call.
// Each user is a HubSpot user in account 123456.
export const provider = () => {
  const codes = new Map<string, { user: string; redirect: string; challenge: string }>();
  const access = new Map<string, string>();
  const refresh = new Map<string, string>();
  const revoked: string[] = [];

  const calls: { method: string; url: string; body: string | null; type: string | null }[] = [];

  const state: State = { refreshes: 0, unavailable: false, answer: null };

  const tokens = (user: string) => {
    const accessToken = `synthetic-access-${crypto.randomUUID()}`;
    const refreshToken = `synthetic-refresh-${crypto.randomUUID()}`;
    access.set(accessToken, user);
    refresh.set(refreshToken, user);

    // HubSpot's token answer names neither the scopes nor the user.
    return Response.json({
      token_type: "bearer",
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: 1800,
    });
  };

  const client = (form: URLSearchParams) =>
    form.get("client_id") === "test-hubspot-client" &&
    form.get("client_secret") === "test-hubspot-secret";

  const oauthError = (status: number) =>
    Response.json(
      { status: "BAD_REFRESH_TOKEN", message: "missing or invalid refresh token" },
      { status },
    );

  return {
    state,
    calls,
    revoked,
    /** Ends a user's grant in HubSpot, as when they uninstall the app there. */
    endGrant: (user: string) => {
      for (const [token, owner] of refresh) if (owner === user) refresh.delete(token);

      for (const [token, owner] of access) if (owner === user) access.delete(token);
    },
    /** HubSpot's consent for a user of account 123456. */
    authorize: (location: string, user: string) => {
      const url = new URL(location);

      if (url.origin + url.pathname !== "https://app.hubspot.com/oauth/authorize")
        throw new Error(`Unexpected authorization at ${url.href}`);

      if (url.searchParams.get("client_id") !== "test-hubspot-client")
        throw new Error("Unknown client");

      if (url.searchParams.get("scope") !== "oauth") throw new Error("Unexpected required scopes");

      if (!url.searchParams.get("optional_scope")?.split(" ").includes("crm.objects.notes.write"))
        throw new Error("Missing optional scopes");
      const redirect = z.url().parse(url.searchParams.get("redirect_uri"));
      const oauthState = z.string().min(1).parse(url.searchParams.get("state"));
      const code = crypto.randomUUID();

      if (url.searchParams.get("code_challenge_method") !== "S256")
        throw new Error("Expected an S256 code challenge");
      codes.set(code, {
        user,
        redirect,
        challenge: z.string().min(43).parse(url.searchParams.get("code_challenge")),
      });
      const callback = new URL(redirect);
      callback.searchParams.set("state", oauthState);
      callback.searchParams.set("code", code);

      return callback.href;
    },
    fetch: async (request: Request) => {
      const url = new URL(request.url);
      const path = `${url.origin}${url.pathname}`;

      if (path.startsWith(`${api}/oauth/`) && request.method === "POST") {
        if (request.headers.has("authorization"))
          throw new Error("HubSpot takes no Basic credentials");
        const form = new URLSearchParams(await request.text());

        if (!client(form)) return Response.json({ status: "BAD_CLIENT_ID" }, { status: 400 });

        if (path === `${api}/oauth/2026-09/token`) {
          if (form.get("grant_type") === "authorization_code") {
            const code = form.get("code") ?? "";
            const saved = codes.get(code);
            codes.delete(code);

            if (
              !saved ||
              saved.redirect !== form.get("redirect_uri") ||
              (await challengeOf(form.get("code_verifier") ?? "")) !== saved.challenge
            )
              return Response.json({ status: "BAD_AUTH_CODE" }, { status: 400 });

            return tokens(saved.user);
          }

          if (form.get("grant_type") === "refresh_token") {
            state.refreshes++;

            if (state.unavailable)
              return Response.json({ message: "Unavailable" }, { status: 503 });
            const user = refresh.get(form.get("refresh_token") ?? "");

            if (!user) return oauthError(400);

            return tokens(user);
          }
        }

        if (path === `${api}/oauth/2026-09/token/introspect`) {
          const user = access.get(form.get("token") ?? "");

          if (!user) return Response.json({ active: false });

          return Response.json({
            active: true,
            token_use: "access_token",
            user_id: Number(user),
            user: `user${user}@example.com`,
            hub_id: 123456,
            hub_domain: "example-123456.com",
            app_id: 42,
            client_id: "test-hubspot-client",
            scopes: grantedScopes,
          });
        }

        if (path === `${api}/oauth/2026-09/token/revoke`) {
          const token = form.get("token") ?? "";
          const user = refresh.get(token);

          if (!user) return oauthError(400);
          revoked.push(token);
          refresh.delete(token);

          for (const [accessToken, owner] of access) if (owner === user) access.delete(accessToken);

          return new Response(null, { status: 200 });
        }

        throw new Error(`Unexpected OAuth request: ${path}`);
      }

      const user = access.get((request.headers.get("authorization") ?? "").replace(/^Bearer /, ""));

      if (!user)
        return Response.json(
          {
            status: "error",
            message: "Authentication credentials not found.",
            correlationId: "b7f0c1d2-0000-4000-8000-000000000001",
            category: "INVALID_AUTHENTICATION",
          },
          { status: 401 },
        );

      calls.push({
        method: request.method,
        url: url.href,
        body: (await request.text()) || null,
        type: request.headers.get("content-type"),
      });

      if (state.answer) {
        const answer = state.answer;
        const { status, headers } = answer;
        state.answer = null;

        if ("text" in answer) return new Response(answer.text, { status, headers });

        return answer.body === null
          ? new Response(null, { status, headers })
          : Response.json(answer.body, { status, headers });
      }

      if (path === `${api}/crm/objects/2026-09/contacts` && request.method === "GET")
        return Response.json({
          results: [contact(`${user}01`, "Ada")],
          paging: { next: { after: "2", link: `${api}/crm/objects/2026-09/contacts?after=2` } },
        });

      if (path === `${api}/crm/objects/2026-09/contacts/search` && request.method === "POST")
        return Response.json({ total: 1, results: [contact("501", "Zoë")] });

      if (path === `${api}/crm/objects/2026-09/contacts` && request.method === "POST")
        return Response.json(contact("601", "Grace"), { status: 201 });

      if (path === `${api}/crm/objects/2026-09/contacts/601` && request.method === "PATCH")
        return Response.json(contact("601", "Grace Hopper"));

      if (path === `${api}/crm/objects/2026-09/contacts/601` && request.method === "DELETE")
        return new Response(null, { status: 204 });

      if (path === `${api}/crm/objects/2026-09/0-3/701` && request.method === "GET")
        return Response.json({ id: "701", properties: { dealname: "Renewal" }, archived: false });

      if (path === `${api}/crm/objects/2026-09/2-12345/801` && request.method === "GET")
        return Response.json({ id: "801", properties: { name: "Custom" }, archived: false });

      throw new Error(`Unexpected outbound request: ${path}`);
    },
  };
};

import { Request, Response } from "miniflare";
import { z } from "zod";

type Answer = { status: number; body: object | null; headers: Record<string, string> };

type State = {
  // The scopes a grant gets; tests narrow them to check reauthorization.
  scope: string;
  // An answer that replaces the next API response.
  answer: Answer | null;
  revoked: number;
};

const api = "https://slack.com/api";

// A synthetic Slack: its user OAuth flow and the Web API methods the tests call.
export const provider = () => {
  const codes = new Map<string, { user: string; redirect: string }>();
  const access = new Map<string, string>();
  const uploads = new Map<string, { bytes: Uint8Array; type: string }>();
  const calls: { method: string; url: string; type: string | null; body: string }[] = [];

  const state: State = {
    scope: "",
    answer: null,
    revoked: 0,
  };

  return {
    state,
    calls,
    uploads,
    authorize: (location: string, user: string) => {
      const url = new URL(location);

      if (url.origin + url.pathname !== "https://slack.com/oauth/v2_user/authorize")
        throw new Error(`Unexpected authorization at ${url.href}`);

      if (url.searchParams.get("client_id") !== "1111.2222") throw new Error("Unknown client");

      // Slack takes user scopes separated by commas, and PKCE only from apps
      // that opted into it.
      state.scope ||= z
        .string()
        .regex(/^[\w.:]+(?:,[\w.:]+)*$/)
        .parse(url.searchParams.get("scope"));

      if (url.searchParams.has("code_challenge")) throw new Error("PKCE is not enabled");
      const oauthState = z.string().min(1).parse(url.searchParams.get("state"));
      const redirect = z.url().parse(url.searchParams.get("redirect_uri"));
      const code = crypto.randomUUID();
      codes.set(code, { user, redirect });
      const callback = new URL(redirect);
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", oauthState);

      return callback.href;
    },
    fetch: async (request: Request) => {
      const url = new URL(request.url);
      const type = request.headers.get("content-type");

      if (url.href === `${api}/oauth.v2.user.access`) {
        const form = new URLSearchParams(await request.text());

        if (form.get("client_id") !== "1111.2222" || form.get("client_secret") !== "test-secret")
          return Response.json({ ok: false, error: "invalid_client_id" });

        if (form.has("code_verifier"))
          return Response.json({ ok: false, error: "pkce_not_allowed" });
        const code = form.get("code") ?? "";
        const saved = codes.get(code);
        codes.delete(code);

        if (!saved || saved.redirect !== form.get("redirect_uri"))
          return Response.json({ ok: false, error: "invalid_code" });
        const token = `xoxp-synthetic-${crypto.randomUUID()}`;
        access.set(token, saved.user);

        // As Slack's example answer: the grant's scopes only under `authed_user`.
        return Response.json({
          ok: true,
          access_token: token,
          token_type: "user",
          authed_user: { id: saved.user, scope: state.scope },
          team: { id: "T0SYNTH01" },
        });
      }

      // A signed upload address takes the bytes without a token.
      if (url.host === "files.slack.com" && url.pathname.startsWith("/upload/v1/")) {
        uploads.set(url.pathname, {
          bytes: new Uint8Array(await request.arrayBuffer()),
          type: type ?? "",
        });

        return new Response("OK - 3", { status: 200 });
      }

      const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
      const user = access.get(token);
      const body = request.method === "GET" ? "" : await request.text();
      calls.push({ method: request.method, url: url.href, type, body });

      if (url.host === "files.slack.com" && url.pathname.startsWith("/files-pri/")) {
        if (!user)
          return new Response("<html>sign in</html>", { headers: { "content-type": "text/html" } });

        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]), {
          headers: { "content-type": "image/png" },
        });
      }

      if (!user) return Response.json({ ok: false, error: "invalid_auth" });

      if (state.answer) {
        const { status, body, headers } = state.answer;
        state.answer = null;

        return body === null
          ? new Response(null, { status, headers })
          : Response.json(body, { status, headers });
      }

      const path = `${url.origin}${url.pathname}`;

      if (path === `${api}/auth.test`)
        return Response.json({
          ok: true,
          url: "https://synthetic.slack.com/",
          team: "Synthetic Ünïcode",
          user: "ada",
          team_id: "T0SYNTH01",
          user_id: user,
        });

      if (path === `${api}/users.info`)
        return Response.json({
          ok: true,
          user: {
            id: url.searchParams.get("user"),
            name: "ada",
            real_name: "Ada Tëst",
            profile: { email: `${user.toLowerCase()}@example.test` },
          },
        });

      if (path === `${api}/auth.revoke`) {
        access.delete(token);
        state.revoked++;

        return Response.json({ ok: true, revoked: true });
      }

      if (path === `${api}/conversations.history`)
        return Response.json(
          url.searchParams.get("cursor") === "bmV4dA=="
            ? {
                ok: true,
                messages: [{ type: "message", ts: "1.000001", text: "älter" }],
                has_more: false,
              }
            : {
                ok: true,
                messages: [{ type: "message", user, ts: "2.000002", text: "Grüße 👋" }],
                has_more: true,
                response_metadata: { next_cursor: "bmV4dA==" },
              },
        );

      if (path === `${api}/chat.postMessage`) {
        const sent = z
          .object({ channel: z.string(), text: z.string().optional() })
          .parse(JSON.parse(body));

        if (sent.channel === "C0MISSING")
          return Response.json({ ok: false, error: "channel_not_found" });

        return Response.json({
          ok: true,
          channel: sent.channel,
          ts: "3.000003",
          message: { type: "message", user, text: sent.text, ts: "3.000003" },
        });
      }

      if (path === `${api}/files.getUploadURLExternal`) {
        const form = new URLSearchParams(body);

        return Response.json({
          ok: true,
          upload_url: `https://files.slack.com/upload/v1/synthetic-${form.get("length")}`,
          file_id: "F0SYNTH01",
        });
      }

      if (path === `${api}/files.completeUploadExternal`)
        return Response.json({ ok: true, files: [{ id: "F0SYNTH01", title: "Bericht" }] });

      if (path === `${api}/conversations.invite`)
        return Response.json({ ok: true, channel: { id: "C0SYNTH01" } });

      throw new Error(`Unexpected outbound request: ${url.origin}${url.pathname}`);
    },
  };
};

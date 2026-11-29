import { Request, Response } from "miniflare";
import { z } from "zod";
import { jiraScopes } from "../src/oauth.ts";

type Answer = { status: number; body: object | null; headers: Record<string, string> };

type State = {
  // An answer that replaces the next API response.
  answer: Answer | null;
};

const auth = "https://auth.atlassian.com";

const gateway = "https://api.atlassian.com";

export const cloudId = "1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d";

const site = {
  id: cloudId,
  name: "Synthetic Jira",
  url: "https://synthetic.atlassian.net",
  scopes: [...jiraScopes].filter((scope) => scope !== "read:me" && scope !== "offline_access"),
  avatarUrl: "https://site-admin-avatar-cdn.prod.public.atl-paas.net/avatars/240/rocket.png",
};

// An Atlassian account, as `GET /me` names it.
const person = (account: string) => ({
  account_type: "atlassian",
  account_id: account,
  email: `${account}@example.test`,
  name: `Person ${account}`,
  picture: "https://avatar-management.example.test/default.png",
  account_status: "active",
  nickname: account,
  zoneinfo: "Europe/Berlin",
  locale: "de-DE",
});

// Jira's error, with messages for the request and for single fields.
const error = (status: number, messages: string[], fields: Record<string, string> = {}) => ({
  status,
  body: { errorMessages: messages, errors: fields },
  headers: {},
});

const issue = (key: string, summary: string) => ({
  id: "10001",
  key,
  self: `${gateway}/ex/jira/${cloudId}/rest/api/3/issue/10001`,
  fields: { summary, status: { name: "In Arbeit" } },
});

export const provider = () => {
  const codes = new Map<string, { account: string; redirect: string }>();
  const access = new Map<string, string>();
  const refresh = new Map<string, string>();

  const calls: {
    method: string;
    url: string;
    body: string | null;
    type: string | null;
    token: string | null;
  }[] = [];

  const uploads: { name: string; type: string; bytes: number[] }[] = [];
  const refreshes: string[] = [];
  const state: State = { answer: null };

  // Atlassian rotates refresh tokens: each refresh disables the one it used.
  const tokens = (account: string) => {
    const accessToken = `synthetic-access-${crypto.randomUUID()}`;
    const refreshToken = `synthetic-refresh-${crypto.randomUUID()}`;
    access.set(accessToken, account);
    refresh.set(refreshToken, account);

    return Response.json({
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: 3600,
      token_type: "Bearer",
      scope: jiraScopes.join(" "),
    });
  };

  const challenge = async (verifier: string) =>
    btoa(
      String.fromCharCode(
        ...new Uint8Array(
          await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
        ),
      ),
    )
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");

  const challenges = new Map<string, string>();

  return {
    state,
    calls,
    uploads,
    refreshes,
    authorize: (location: string, account: string) => {
      const url = new URL(location);

      if (`${url.origin}${url.pathname}` !== `${auth}/authorize`)
        throw new Error(`Unexpected authorization address ${url.href}`);

      if (url.searchParams.get("audience") !== "api.atlassian.com")
        throw new Error("Atlassian needs audience=api.atlassian.com");

      if (url.searchParams.get("prompt") !== "consent")
        throw new Error("Atlassian shows its consent screen only with prompt=consent");

      if (url.searchParams.get("response_type") !== "code") throw new Error("Code flow expected");

      if (url.searchParams.get("scope") !== jiraScopes.join(" "))
        throw new Error(`Unexpected scopes ${url.searchParams.get("scope")}`);
      const redirect = z.url().parse(url.searchParams.get("redirect_uri"));
      const oauthState = z.string().min(1).parse(url.searchParams.get("state"));
      const code = crypto.randomUUID();
      challenges.set(code, z.string().min(43).parse(url.searchParams.get("code_challenge")));
      codes.set(code, { account, redirect });
      const callback = new URL(redirect);
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", oauthState);

      return callback.href;
    },
    fetch: async (request: Request) => {
      const url = new URL(request.url);

      if (url.href === `${auth}/oauth/token`) {
        const form = new URLSearchParams(await request.text());

        if (
          form.get("client_id") !== "test-jira-client" ||
          form.get("client_secret") !== "test-jira-secret"
        )
          return Response.json({ error: "access_denied" }, { status: 401 });

        if (form.get("grant_type") === "refresh_token") {
          const token = form.get("refresh_token") ?? "";
          const account = refresh.get(token);
          refresh.delete(token);
          refreshes.push(token);

          if (!account)
            return Response.json(
              { error: "invalid_grant", error_description: "Unknown or invalid refresh token." },
              { status: 403 },
            );

          return tokens(account);
        }

        if (form.get("grant_type") !== "authorization_code")
          return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
        const code = form.get("code") ?? "";
        const saved = codes.get(code);
        codes.delete(code);

        if (
          !saved ||
          saved.redirect !== form.get("redirect_uri") ||
          challenges.get(code) !== (await challenge(form.get("code_verifier") ?? ""))
        )
          return Response.json({ error: "invalid_grant" }, { status: 403 });

        return tokens(saved.account);
      }

      const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
      const account = access.get(token);

      if (!account) return Response.json({ code: 401, message: "Unauthorized" }, { status: 401 });

      if (url.href === `${gateway}/me`) return Response.json(person(account));

      if (url.href === `${gateway}/oauth/token/accessible-resources`) return Response.json([site]);

      const type = request.headers.get("content-type");

      if (type?.startsWith("multipart/form-data")) {
        if (request.headers.get("x-atlassian-token") !== "no-check")
          return Response.json({ message: "XSRF check failed" }, { status: 403 });
        const form = await request.formData();

        for (const file of form.getAll("file")) {
          if (!(file instanceof File)) throw new Error("Each attachment needs a file part");
          uploads.push({
            name: file.name,
            type: file.type,
            bytes: [...new Uint8Array(await file.arrayBuffer())],
          });
        }

        calls.push({ method: request.method, url: url.href, body: null, type, token });
      } else
        calls.push({
          method: request.method,
          url: url.href,
          body: (await request.text()) || null,
          type,
          token,
        });

      if (state.answer) {
        const { status, body, headers } = state.answer;
        state.answer = null;

        return body === null
          ? new Response(null, { status, headers })
          : Response.json(body, { status, headers });
      }

      const prefix = `${gateway}/ex/jira/${cloudId}`;
      const path = `${url.origin}${url.pathname}`;

      if (!path.startsWith(`${prefix}/`))
        return Response.json(
          { code: 404, message: "Site not found or app not installed" },
          { status: 404 },
        );
      const route = `${request.method} ${path.slice(prefix.length)}`;

      if (route === "GET /rest/api/3/search/jql")
        return Response.json({
          issues: [issue("WF-1", `Angebot für ${account} prüfen`)],
          isLast: true,
        });

      if (route === "POST /rest/api/3/issue")
        return Response.json(
          { id: "10002", key: "WF-2", self: `${prefix}/rest/api/3/issue/10002` },
          { status: 201 },
        );

      if (route === "DELETE /rest/api/3/issue/WF-1") return new Response(null, { status: 204 });

      if (route === "POST /rest/api/3/issue/WF-1/notify")
        return new Response(null, { status: 204 });

      if (route === "POST /rest/api/3/issue/WF-1/attachments")
        return Response.json(
          uploads.map((upload, index) => ({
            id: String(10_100 + index),
            filename: upload.name,
            mimeType: upload.type,
            size: upload.bytes.length,
          })),
        );

      if (route === "GET /rest/api/3/attachment/content/10100") {
        if (url.searchParams.get("redirect") === "false")
          return new Response(new Uint8Array([0, 255, 128, 10, 0xc3, 0x28]), {
            headers: { "content-type": "application/octet-stream" },
          });

        return new Response(null, {
          status: 303,
          headers: { location: "https://api.media.atlassian.com/file/synthetic/binary" },
        });
      }

      if (route === "GET /rest/agile/1.0/board")
        return Response.json({
          maxResults: 50,
          startAt: 0,
          isLast: true,
          values: [{ id: 1, name: "WF board", type: "scrum" }],
        });

      if (route === "GET /rest/agile/1.0/issue/WF-1")
        return Response.json(issue("WF-1", "Sprint für Jürgen planen"));

      if (route === "POST /rest/api/3/project/WF/delete")
        return Response.json(
          {
            self: `${prefix}/rest/api/3/task/10010`,
            id: "10010",
            status: "ENQUEUED",
            elapsedRuntime: 0,
            lastUpdate: 0,
            progress: 0,
            submitted: 0,
            submittedBy: 0,
          },
          { status: 303, headers: { location: `${prefix}/rest/api/3/task/10010` } },
        );

      throw new Error(`Unexpected outbound request: ${route}`);
    },
  };
};

export { error };

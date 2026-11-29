import { z } from "zod";
import { betterAuth } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { validateAuthorizationCode } from "better-auth/oauth2";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import type { Caller, Environment } from "./context.ts";
import { ensureUser } from "./database.ts";

/**
 * The user scopes the offered methods need, which the person grants when
 * connecting. The organization's Slack app lists the same user scopes.
 */
export const scopes = [
  "bookmarks:read",
  "bookmarks:write",
  "calls:read",
  "calls:write",
  "canvases:read",
  "canvases:write",
  "channels:history",
  "channels:read",
  "channels:write",
  "channels:write.invites",
  "channels:write.topic",
  "chat:write",
  "dnd:read",
  "dnd:write",
  "emoji:read",
  "files:read",
  "files:write",
  "groups:history",
  "groups:read",
  "groups:write",
  "groups:write.invites",
  "groups:write.topic",
  "im:history",
  "im:read",
  "im:write",
  "im:write.topic",
  "lists:read",
  "lists:write",
  "mpim:history",
  "mpim:read",
  "mpim:write",
  "mpim:write.topic",
  "pins:read",
  "pins:write",
  "reactions:read",
  "reactions:write",
  "reminders:read",
  "reminders:write",
  "remote_files:read",
  "remote_files:share",
  "search:read",
  "search:read.files",
  "search:read.im",
  "search:read.mpim",
  "search:read.private",
  "search:read.public",
  "search:read.users",
  "skills:read",
  "skills:write",
  "team.billing:read",
  "team.preferences:read",
  "team:read",
  "tokens.basic",
  "usergroups:read",
  "usergroups:write",
  "users.profile:read",
  "users.profile:write",
  "users:read",
  "users:read.email",
  "users:write",
] as const;

/** The organization's own Slack app. */
export type OAuthCredentials = { clientId: string; clientSecret: string };

// Who authorized: `auth.test` names the user and their workspace, and
// `users.info` their email address and name.
const authorized = z.object({
  ok: z.literal(true),
  user_id: z.string().min(1),
  team_id: z.string().min(1),
  team: z.string(),
});

const profile = z.object({
  ok: z.literal(true),
  user: z.object({
    real_name: z.string().optional(),
    name: z.string(),
    profile: z.object({ email: z.string().optional() }).optional(),
  }),
});

const tokenEndpoint = "https://slack.com/api/oauth.v2.user.access";

// The user token's grant, as Slack's token answer names it.
const grant = z.object({ authed_user: z.object({ scope: z.string().min(1) }) });

const slack = async (method: string, token: string, query = "") => {
  const response = await fetch(`https://slack.com/api/${method}${query}`, {
    headers: { authorization: `Bearer ${token}` },
  });

  return response.ok ? await response.json<unknown>() : null;
};

export const authentication = (
  environment: Environment,
  identity: Caller,
  id: string,
  credentials: OAuthCredentials,
) =>
  betterAuth({
    database: environment.DB,
    // Cookies are signed and saved tokens encrypted with the app's keys.
    keys: {
      sign: (value) => environment.WIDEFLEET_KEYS.sign("cookies", value),
      verify: (value, signature) => environment.WIDEFLEET_KEYS.verify("cookies", value, signature),
      encrypt: (value) => environment.WIDEFLEET_KEYS.encrypt("tokens", value),
      decrypt: async (value) =>
        new TextDecoder().decode(await environment.WIDEFLEET_KEYS.decrypt("tokens", value)),
    },
    baseURL: environment.WIDEFLEET_ORIGIN,
    basePath: "/auth",
    trustedOrigins: [environment.WIDEFLEET_ORIGIN],
    session: { expiresIn: 600, disableSessionRefresh: true },
    user: {
      additionalFields: { providerEmail: { type: "string", required: false } },
      validateUserInfo: async ({ user, source }) => {
        if (
          source.action !== "link-account" ||
          user.id !== id ||
          source.oauth?.providerId !== "slack"
        )
          return { error: "invalid_linking_user" };

        const accountId = z.object({ id: z.string().min(1) }).parse(source.oauth.profile).id;

        const saved = await environment.DB.prepare(
          "SELECT accountId FROM account WHERE userId = ? AND providerId = ?",
        )
          .bind(id, "slack")
          .first<string>("accountId");

        if (saved && saved !== accountId) return { error: "disconnect_before_switching_accounts" };

        return;
      },
    },
    account: {
      encryptOAuthTokens: true,
      storeAccountCookie: false,
      storeStateStrategy: "database",
      accountLinking: {
        enabled: true,
        disableImplicitLinking: true,
        allowDifferentEmails: true,
        allowUnlinkingAll: true,
        updateUserInfoOnLink: true,
        trustedProviders: ["slack"],
      },
    },
    advanced: { cookiePrefix: "account_slack" },
    plugins: [
      // Better Auth's Slack provider is Sign in with Slack, whose tokens only
      // read the person's identity. Slack's user flow issues user tokens for
      // the Web API, as standard OAuth 2.0 answers.
      genericOAuth({
        config: [
          {
            providerId: "slack",
            name: "Slack",
            clientId: credentials.clientId,
            clientSecret: credentials.clientSecret,
            authorizationUrl: "https://slack.com/oauth/v2_user/authorize",
            tokenUrl: tokenEndpoint,
            // Slack takes the scopes separated by commas.
            scopes: [scopes.join(",")],
            // Slack's user token endpoint takes the client's credentials in the form.
            authentication: "post",
            // The app is a confidential client; Slack answers `pkce_not_allowed`
            // to apps that did not opt into PKCE, which makes them public clients.
            pkce: false,
            // Slack may name the granted scopes only in `authed_user.scope`.
            getToken: async ({ code, redirectURI }) => {
              const tokens = await validateAuthorizationCode({
                code,
                redirectURI,
                options: credentials,
                tokenEndpoint,
                authentication: "post",
              });

              const nested = grant.safeParse(tokens.raw);

              return tokens.scopes?.length || !nested.success
                ? tokens
                : { ...tokens, scopes: nested.data.authed_user.scope.split(",") };
            },
            disableSignUp: true,
            getUserInfo: async (tokens) => {
              const token = tokens.accessToken ?? "";
              const tested = authorized.safeParse(await slack("auth.test", token));

              if (!tested.success) return null;
              const { user_id, team_id, team } = tested.data;

              const person = profile.safeParse(
                await slack("users.info", token, `?user=${encodeURIComponent(user_id)}`),
              );

              const user = person.success ? person.data.user : null;
              const email = user?.profile?.email;

              return {
                // A user ID is unique within its workspace.
                id: `${team_id}:${user_id}`,
                name: user?.real_name || user?.name || user_id,
                email: email ?? `${user_id}@${team_id}.slack.invalid`,
                emailVerified: false,
                label: email ? `${email} (${team})` : `${user?.name ?? user_id} (${team})`,
              };
            },
            mapProfileToUser: (member) => ({ providerEmail: z.string().parse(member["label"]) }),
          },
        ],
      }),
      {
        id: "widefleet-caller",
        endpoints: {
          establishSession: createAuthEndpoint(
            "/widefleet-session",
            { method: "POST" },
            async (ctx) => {
              // Only called by app code using the platform-verified caller. The synthetic
              // email satisfies Better Auth's schema and is never used for account linking.
              await ensureUser(environment.DB, id, identity.name);
              const user = await ctx.context.internalAdapter.findUserById(id);
              const session = await ctx.context.internalAdapter.createSession(id);

              if (!user || !session) throw ctx.error("INTERNAL_SERVER_ERROR");
              await setSessionCookie(ctx, { user, session });

              return ctx.json({ established: true });
            },
          ),
        },
      },
    ],
  });

import { z } from "zod";
import { betterAuth } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { validateAuthorizationCode } from "better-auth/oauth2";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import type { Caller, Environment } from "./context.ts";
import { ensureUser } from "./database.ts";

/**
 * The scopes the offered methods need, which the app requests as optional
 * scopes besides the required `oauth`. HubSpot grants each person the ones their
 * HubSpot permissions and their account's subscription allow, such as the
 * Sensitive Data scopes, which only Enterprise accounts have.
 */
export const scopes = [
  "automation.email_templates.read",
  "automation.email_templates.write",
  "automation.sequences.create",
  "automation.sequences.delete",
  "automation.sequences.edit",
  "automation.sequences.enrollments.write",
  "automation.sequences.read",
  "cpq.price_books.read",
  "crm.objects.appointments.read",
  "crm.objects.appointments.sensitive.read",
  "crm.objects.appointments.sensitive.write",
  "crm.objects.appointments.write",
  "crm.objects.calls.read",
  "crm.objects.calls.write",
  "crm.objects.carts.read",
  "crm.objects.carts.write",
  "crm.objects.commercepayments.read",
  "crm.objects.commercepayments.write",
  "crm.objects.companies.highly_sensitive.read",
  "crm.objects.companies.highly_sensitive.write",
  "crm.objects.companies.read",
  "crm.objects.companies.sensitive.read",
  "crm.objects.companies.sensitive.write",
  "crm.objects.companies.write",
  "crm.objects.contacts.highly_sensitive.read",
  "crm.objects.contacts.highly_sensitive.write",
  "crm.objects.contacts.read",
  "crm.objects.contacts.sensitive.read",
  "crm.objects.contacts.sensitive.write",
  "crm.objects.contacts.write",
  "crm.objects.contracts.read",
  "crm.objects.courses.read",
  "crm.objects.courses.write",
  "crm.objects.custom.highly_sensitive.read",
  "crm.objects.custom.highly_sensitive.write",
  "crm.objects.custom.read",
  "crm.objects.custom.sensitive.read",
  "crm.objects.custom.sensitive.write",
  "crm.objects.custom.write",
  "crm.objects.deals.highly_sensitive.read",
  "crm.objects.deals.highly_sensitive.write",
  "crm.objects.deals.read",
  "crm.objects.deals.sensitive.read",
  "crm.objects.deals.sensitive.write",
  "crm.objects.deals.write",
  "crm.objects.emails.read",
  "crm.objects.emails.write",
  "crm.objects.feedback_submissions.read",
  "crm.objects.forecasts.read",
  "crm.objects.goals.read",
  "crm.objects.goals.write",
  "crm.objects.invoices.read",
  "crm.objects.invoices.write",
  "crm.objects.leads.read",
  "crm.objects.leads.write",
  "crm.objects.line_items.read",
  "crm.objects.line_items.write",
  "crm.objects.listings.read",
  "crm.objects.listings.write",
  "crm.objects.marketing_events.read",
  "crm.objects.marketing_events.write",
  "crm.objects.meetings.read",
  "crm.objects.meetings.write",
  "crm.objects.notes.read",
  "crm.objects.notes.write",
  "crm.objects.orders.read",
  "crm.objects.orders.write",
  "crm.objects.owners.read",
  "crm.objects.partner-clients.read",
  "crm.objects.partner-clients.write",
  "crm.objects.partner-services.read",
  "crm.objects.partner-services.write",
  "crm.objects.products.read",
  "crm.objects.products.write",
  "crm.objects.projects.highly_sensitive.read",
  "crm.objects.projects.highly_sensitive.write",
  "crm.objects.projects.read",
  "crm.objects.projects.sensitive.read",
  "crm.objects.projects.sensitive.write",
  "crm.objects.projects.write",
  "crm.objects.quotes.read",
  "crm.objects.quotes.write",
  "crm.objects.services.read",
  "crm.objects.services.write",
  "crm.objects.subscriptions.read",
  "crm.objects.subscriptions.write",
  "crm.objects.tasks.read",
  "crm.objects.tasks.write",
  "crm.objects.tickets.highly_sensitive.read",
  "crm.objects.tickets.highly_sensitive.write",
  "crm.objects.tickets.read",
  "crm.objects.tickets.sensitive.read",
  "crm.objects.tickets.sensitive.write",
  "crm.objects.tickets.write",
  "crm.schemas.appointments.write",
  "crm.schemas.calls.read",
  "crm.schemas.calls.write",
  "crm.schemas.carts.read",
  "crm.schemas.carts.write",
  "crm.schemas.commercepayments.read",
  "crm.schemas.commercepayments.write",
  "crm.schemas.companies.read",
  "crm.schemas.companies.write",
  "crm.schemas.contacts.read",
  "crm.schemas.contacts.write",
  "crm.schemas.contracts.read",
  "crm.schemas.contracts.write",
  "crm.schemas.courses.read",
  "crm.schemas.courses.write",
  "crm.schemas.custom.read",
  "crm.schemas.deals.read",
  "crm.schemas.deals.write",
  "crm.schemas.emails.read",
  "crm.schemas.emails.write",
  "crm.schemas.forecasts.read",
  "crm.schemas.invoices.read",
  "crm.schemas.invoices.write",
  "crm.schemas.line_items.read",
  "crm.schemas.listings.read",
  "crm.schemas.listings.write",
  "crm.schemas.meetings.read",
  "crm.schemas.meetings.write",
  "crm.schemas.notes.read",
  "crm.schemas.notes.write",
  "crm.schemas.orders.read",
  "crm.schemas.orders.write",
  "crm.schemas.projects.read",
  "crm.schemas.projects.write",
  "crm.schemas.quotes.read",
  "crm.schemas.quotes.write",
  "crm.schemas.services.read",
  "crm.schemas.services.write",
  "crm.schemas.tasks.read",
  "crm.schemas.tasks.write",
  "crm.schemas.tickets.read",
  "crm.schemas.tickets.write",
  "reporting.full.admin",
  "reporting.full.edit",
  "reporting.full.read",
  "reporting.full.write",
  "scheduler.meetings.meeting-link.read",
  "workflows.delete",
  "workflows.publish",
  "workflows.read",
  "workflows.trigger",
  "workflows.write",
] as const;

/** The organization's own HubSpot app. */
export type OAuthCredentials = { clientId: string; clientSecret: string };

const api = "https://api.hubapi.com";

const tokenEndpoint = `${api}/oauth/2026-09/token`;

// HubSpot describes a token by introspection: the HubSpot user and account it
// belongs to and the scopes it was granted.
const introspection = z.object({
  active: z.literal(true),
  user_id: z.coerce.string().min(1),
  user: z.string().nullish(),
  hub_id: z.coerce.string().min(1),
  hub_domain: z.string().nullish(),
  scopes: z.array(z.string()),
});

export type Introspection = z.infer<typeof introspection>;

/** Sends a form request to HubSpot's OAuth endpoints with the app's credentials. */
const oauthForm = (path: string, credentials: OAuthCredentials, fields: Record<string, string>) =>
  fetch(`${api}/oauth/2026-09/${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    // HubSpot takes the client's credentials only in the form body.
    body: new URLSearchParams({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      ...fields,
    }),
  });

export const introspect = async (credentials: OAuthCredentials, token: string) => {
  const response = await oauthForm("token/introspect", credentials, {
    token,
    token_type_hint: "access_token",
  });

  if (!response.ok) throw new Error(`HubSpot token introspection failed (HTTP ${response.status})`);

  return introspection.parse(await response.json());
};

/**
 * Revokes a refresh token and the access tokens issued with it. The app stays
 * installed for the account's other users.
 */
export const revoke = async (credentials: OAuthCredentials, refreshToken: string) => {
  const response = await oauthForm("token/revoke", credentials, {
    token: refreshToken,
    token_type_hint: "refresh_token",
  });

  if (!response.ok) throw new Error(`HubSpot token revocation failed (HTTP ${response.status})`);
};

/** The account ID a connection is saved under: the HubSpot user in one HubSpot account. */
export const accountIdOf = (info: Introspection) => `${info.hub_id}:${info.user_id}`;

/** Better Auth for one Widefleet user. */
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
      additionalFields: { providerName: { type: "string", required: false } },
      validateUserInfo: async ({ user, source }) => {
        if (
          source.action !== "link-account" ||
          user.id !== id ||
          source.oauth?.providerId !== "hubspot"
        )
          return { error: "invalid_linking_user" };

        const accountId = z.object({ id: z.string().min(1) }).parse(source.oauth.profile).id;

        const saved = await environment.DB.prepare(
          "SELECT accountId FROM account WHERE userId = ? AND providerId = ?",
        )
          .bind(id, "hubspot")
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
        trustedProviders: ["hubspot"],
      },
    },
    advanced: { cookiePrefix: "account_hubspot" },
    plugins: [
      // Better Auth's HubSpot helper uses the token endpoint HubSpot retires in
      // February 2027; the template uses the current one.
      genericOAuth({
        config: [
          {
            providerId: "hubspot",
            name: "HubSpot",
            clientId: credentials.clientId,
            clientSecret: credentials.clientSecret,
            authorizationUrl: "https://app.hubspot.com/oauth/authorize",
            tokenUrl: tokenEndpoint,
            authentication: "post",
            scopes: ["oauth"],
            authorizationUrlParams: { optional_scope: scopes.join(" ") },
            disableSignUp: true,
            // The granted scopes and the HubSpot user come from introspection;
            // HubSpot's token answer names neither.
            getToken: async ({ code, redirectURI, codeVerifier }) => {
              const tokens = await validateAuthorizationCode({
                code,
                codeVerifier,
                redirectURI,
                options: { clientId: credentials.clientId, clientSecret: credentials.clientSecret },
                tokenEndpoint,
                authentication: "post",
              });

              if (!tokens.accessToken) throw new Error("HubSpot answered without an access token");
              const info = await introspect(credentials, tokens.accessToken);

              return {
                ...tokens,
                scopes: info.scopes,
                raw: { ...tokens.raw, introspection: info },
              };
            },
            getUserInfo: async (tokens) => {
              const info = introspection.parse(
                z.object({ introspection: z.unknown() }).parse(tokens.raw).introspection,
              );

              return {
                id: accountIdOf(info),
                name: info.user ?? undefined,
                emailVerified: false,
                hubDomain: info.hub_domain,
              };
            },
            mapProfileToUser: (profile) => {
              const domain = z.string().nullish().parse(profile["hubDomain"]);

              return {
                providerName: [profile.name, domain].filter(Boolean).join(" · ") || undefined,
              };
            },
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

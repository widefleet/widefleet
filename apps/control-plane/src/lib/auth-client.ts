import { authClientExtension } from "#auth-client-extension";
import {
  oauthDeviceAuthorizationClient,
  oauthProviderClient,
} from "@better-auth/oauth-provider/client";
import { passkeyClient } from "@better-auth/passkey/client";
import { ssoClient } from "@better-auth/sso/client";
import { createAuthClient } from "better-auth/svelte";
import {
  organizationClient,
  oneTimeTokenClient,
  emailOTPClient,
  lastLoginMethodClient,
} from "better-auth/client/plugins";
import { organizationAccess, organizationRoles } from "./organization.ts";

export const authClient = createAuthClient({
  plugins: [
    ...(authClientExtension.plugins ?? []),
    ssoClient({ domainVerification: { enabled: true } }),
    emailOTPClient(),
    passkeyClient(),
    lastLoginMethodClient({ cookieName: "platform.last_used_login_method" }),
    oauthProviderClient(),
    oauthDeviceAuthorizationClient(),
    oneTimeTokenClient(),
    organizationClient({ ac: organizationAccess, roles: organizationRoles }),
  ],
});

// Keep an explicit sign-out from immediately prompting for the same passkey.
export const signedOutUrl = () =>
  authClient.isLastUsedLoginMethod("passkey") ? "/sign-in#signed-out" : "/sign-in";

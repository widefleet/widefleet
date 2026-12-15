---
title: Show apps in Microsoft Teams
description: Embed published apps in a Teams tab or your own portal so colleagues use them without signing in again.
lastModified: 2026-12-15
---

Show your published apps inside a Microsoft Teams tab or another page your
colleagues already use. Widefleet signs them in with the Microsoft account they
use on that page and applies the same app access rules as everywhere else.

You need an Owner or Admin account in Widefleet and active
[company sign-in with Microsoft Entra](/guides/company-sign-in#microsoft-entra).
The page that shows your apps must get its Microsoft sign-in token from the same
Entra app registration that Widefleet uses for company sign-in. For a Teams
tab, this is the registration named in the Teams app's single sign-on settings.

## Prepare the app registration

Teams requests the token for an API exposed by the registration.

1. In the Microsoft Entra admin center, open the Widefleet registration under
   **App registrations → Expose an API**.
2. Set the **Application ID URI** and add the delegated scope `access_as_user`.
3. Add the Teams clients as authorized client applications, as described in
   Microsoft's [tab single sign-on guide](https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/authentication/tab-sso-register-aad).
4. Under **Manifest**, set `requestedAccessTokenVersion` to `2`.
5. In the Teams app manifest, set `webApplicationInfo.id` to the registration's
   Application (client) ID and `webApplicationInfo.resource` to its
   Application ID URI.

## Allow the embedding pages

1. In Widefleet, open **Settings → Company sign-in**.
2. Under **Embedded apps**, choose **Add host** for each page that contains the
   app frame, directly or through another frame. For Teams, add:
   - `https://teams.microsoft.com`
   - `https://*.teams.microsoft.com`
   - `https://*.cloud.microsoft`
3. If your Teams tab shows your own page, which in turn shows the app, also add
   that page's origin, such as `https://portal.example.com`.

Administrators using the CLI or API set the same list as
[`embeddingOrigins`](/reference/company-sign-in#embedding-hosts).

## Choose what to embed

To let colleagues search and open apps, embed **Home**. Run
`widefleet organizations list` and use the organization ID in
`https://workspace.example.com/organizations/ORGANIZATION_ID/embed`.
Replace `https://workspace.example.com` with your Widefleet control plane
origin. Home lists [published apps](/guides/applications#make-the-app-discoverable)
that the signed-in person can open. Choose **Apps** to return to the search.

Home accepts the same hosts you allowed above. If you configured embedding
before installing Embedded Home, save the embedding settings again. This
allows the HTTPS workspace origin to frame the app inside the portal.

Signing in through Home can create
a Widefleet account and add the person to the organization as a **Member**.
Existing members keep their roles. The embedded session works only for the
catalog. Managing apps requires a separate workspace sign-in.

To open one app directly, use its launch URL and the sign-in origin
`https://auth.apps.example.com`, replacing `apps.example.com` with your app domain.

## Answer sign-in requests

Add an empty `<iframe id="widefleet" title="Apps"></iframe>` to the tab.
Register the listener before setting the frame address. The example opens a single app.
Keep both addresses in trusted configuration because the recipient gets
a Microsoft access token.

```js
import { app, authentication } from "@microsoft/teams-js";

const frame = document.querySelector("#widefleet");
const address = "https://ledger.apps.example.com/";
const recipient = "https://auth.apps.example.com";

await app.initialize();

addEventListener("message", async (event) => {
  if (event.origin !== recipient || event.source !== frame.contentWindow) return;
  if (event.data?.type !== "widefleet:host-token-request" || event.data.version !== 1) return;

  const response = { type: "widefleet:host-token", version: 1 };
  try {
    const token = await authentication.getAuthToken();
    frame.contentWindow.postMessage({ ...response, token }, recipient);
  } catch {
    frame.contentWindow.postMessage({ ...response, error: "unavailable" }, recipient);
  }
});

frame.src = address;
```

For Embedded Home, replace the two addresses with the catalog URL and the
control plane origin. The rest of the listener stays the same.

```js
const address = "https://workspace.example.com/organizations/ORGANIZATION_ID/embed";
const recipient = "https://workspace.example.com";
```

Keep the listener active while the frame is shown. Home may request another
token when a colleague opens an app.

## Check the result

1. Open the Teams tab with an account that can use a published app. In Home,
   search for the app and open it. A direct app opens immediately.
2. Repeat with an account outside the app's allowed groups and individual
   grants. Home omits the app and a direct link denies access.

Next, [choose who may open each app](/guides/company-sign-in#check-app-access).

## If the app does not appear

| What you see                                                      | What to do                                                                                                                              |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| The frame stays empty or reports that the page refused to connect | Add every page that contains the frame under **Embedded apps**, including the Teams hosts.                                              |
| An administrator must approve this app for your organization      | Grant administrator consent for the Widefleet registration in Entra, including Microsoft Graph's **User.Read** permission.              |
| Sign-in failed                                                    | Check that the token comes from the Widefleet registration in your organization's tenant and that `requestedAccessTokenVersion` is `2`. |
| The browser blocks sign-in inside embedded pages                  | Choose **Open the app in a new tab** to continue with company sign-in.                                                                  |

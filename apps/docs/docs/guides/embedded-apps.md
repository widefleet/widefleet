---
title: Show apps in Microsoft Teams
description: Embed Home or a single app in a Teams tab or your own portal so colleagues use their apps without signing in again.
lastModified: 2026-12-28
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

| Embed          | Colleagues can                                                                                           | Frame address                                                       | Sign-in origin                  |
| -------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------- |
| **Home**       | Search and open all [published apps](/guides/applications#make-the-app-discoverable) they have access to | `https://workspace.example.com/organizations/ORGANIZATION_ID/embed` | `https://workspace.example.com` |
| **Single app** | Start directly in the app                                                                                | The app's launch URL, such as `https://ledger.apps.example.com/`    | `https://auth.apps.example.com` |

Replace `workspace.example.com` with your Widefleet address and `apps.example.com`
with your app domain. `widefleet organizations list` shows your organization ID.

New colleagues can start right in the tab. Their first sign-in through Home adds
them to your organization as a **Member**.

## Answer sign-in requests

Add an empty `<iframe id="widefleet" title="Apps"></iframe>` to your page. When a
colleague needs to sign in, Widefleet asks your page for a token. Register the
listener before you set the frame's address and answer with a token from Teams.
This example embeds Home:

```js
import { app, authentication } from "@microsoft/teams-js";

const address = "https://workspace.example.com/organizations/ORGANIZATION_ID/embed";
const signInOrigin = "https://workspace.example.com";
const frame = document.querySelector("#widefleet");

await app.initialize();

addEventListener("message", async (event) => {
  if (event.origin !== signInOrigin || event.source !== frame.contentWindow) return;
  if (event.data?.type !== "widefleet:host-token-request") return;

  const response = { type: "widefleet:host-token", version: 1 };
  try {
    const token = await authentication.getAuthToken();
    frame.contentWindow.postMessage({ ...response, token }, signInOrigin);
  } catch {
    frame.contentWindow.postMessage({ ...response, error: "unavailable" }, signInOrigin);
  }
});

frame.src = address;
```

To embed a single app, set `address` and `signInOrigin` to its values from the table.
Keep the listener active while the frame is shown.

## Check the result

1. Open the Teams tab with an account that can open a published app. Search for the
   app in Home and open it. A single app opens directly.
2. Repeat with an account outside the app's allowed people and groups. Home leaves
   the app out, and the app's own address shows that the account has no access.

Next, [choose who may open each app](/guides/company-sign-in#check-app-access).

## If the app does not appear

| What you see                                                      | What to do                                                                                                                              |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| The frame stays empty or reports that the page refused to connect | Add every page that contains the frame under **Embedded apps**, including the Teams hosts.                                              |
| An administrator must approve this app for your organization      | Grant administrator consent for the Widefleet registration in Entra, including Microsoft Graph's **User.Read** permission.              |
| Sign-in failed                                                    | Check that the token comes from the Widefleet registration in your organization's tenant and that `requestedAccessTokenVersion` is `2`. |
| The browser blocks sign-in inside embedded pages                  | Choose **Open the app in a new tab** to continue with company sign-in.                                                                  |

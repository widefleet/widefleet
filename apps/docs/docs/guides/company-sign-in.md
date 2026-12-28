---
title: Set up company sign-in
description: Connect Microsoft Entra, Google Workspace or another identity provider, then check that colleagues can sign in and open the right apps.
lastModified: 2026-12-04
---

Connect your company's login so colleagues can use their work accounts for
Widefleet and its apps. You configure the connection once for your organization.

You need an Owner or Admin account in Widefleet, access to your identity
provider's administration console, and permission to add a DNS record for your
company email domain. Have a published app and two test accounts ready: one
that should be allowed to open it and one that should not.

## Start in Widefleet

1. Open **Settings → Company sign-in** and choose **Set up company SSO**.
2. Choose your provider. Widefleet shows the **Workspace redirect URI** and
   **App redirect URI**; your provider needs both.
3. Follow the section for [Microsoft Entra](#microsoft-entra),
   [Google Workspace](#google-workspace) or [another OpenID Connect provider](#another-openid-connect-provider).

If the settings are read-only, your organization manages them externally. Use
the [CLI or settings API](/reference/company-sign-in) through that process.

## Microsoft Entra

### Register Widefleet

1. In the Microsoft Entra admin center, open **App registrations → New registration**.
   Name it **Widefleet** and select accounts in your organizational directory.
2. Add a **Web** platform under **Authentication**. Add both redirect URIs copied
   from Widefleet to the same registration.
3. Under **Certificates & secrets**, create a client secret. Keep its **Value**
   for the next step; the secret's ID is not the value Widefleet needs.
4. Under **API permissions**, ensure Microsoft Graph's delegated **User.Read**
   permission is present. Grant consent according to your tenant's policy.
5. In Widefleet, enter these values and your **Company email domain**, then
   choose **Save and continue**.

| Widefleet field | Value from Entra                                                                                         |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| Issuer URL      | `https://login.microsoftonline.com/TENANT_ID/v2.0`, replacing `TENANT_ID` with the Directory (tenant) ID |
| Client ID       | Application (client) ID                                                                                  |
| Client secret   | The secret's Value                                                                                       |

Widefleet reads group memberships from Entra, including membership through
nested groups. You do not need to add a groups claim under Token configuration.
See Microsoft's [registration guide](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app)
and [membership permissions](https://learn.microsoft.com/en-us/graph/api/user-list-transitivememberof?view=graph-rest-1.0)
for provider-side details.

### Choose who may sign in

In **Enterprise applications**, open the Widefleet application. To limit access
to selected colleagues, require user assignment and assign the intended users
under **Users and groups**, including your administrator test account. Follow
Microsoft's [assignment guide](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/assign-user-or-group-access-portal).

People admitted by this application can join your Widefleet organization as
Members. You will choose who may open each published app separately.

### Connect the Entra directory

Connect the directory so apps can find colleagues and groups, for example to
assign tasks, and app owners choose groups by name.

1. Choose an app registration in the same tenant; you can use the Widefleet
   registration above. Add Microsoft Graph's **User.Read.All** and
   **GroupMember.Read.All** application permissions and grant administrator consent.
2. Create a client secret for that registration.
3. In Widefleet, open **Advanced settings**, find **Directory** and enable
   **Connect Microsoft Graph**.
4. Enter its **Directory client ID** and **Directory client secret**, then **Save**.

Apps receive each person's name, email address, job title and department. To add
more, such as a personnel number, choose **Add field** under **Person fields** and
enter the name apps use and the Microsoft Graph user property, such as `employeeId`.

Continue with [verify and activate](#verify-and-activate).

## Google Workspace

You need a Google Cloud project belonging to your Workspace organization and
permission to create an OAuth client. Personal Gmail accounts cannot use this
connection.

### Set up Google sign-in

1. In your Google Cloud project, configure **Google Auth platform** with the
   Widefleet app name and support contact. Choose an **Internal** audience for
   your Workspace organization. See Google's [consent setup](https://developers.google.com/workspace/guides/configure-oauth-consent).
2. Under **Clients**, create a **Web application** client. Add both redirect URIs
   from Widefleet under **Authorized redirect URIs**.
3. In Widefleet, enter the OAuth client's **Client ID** and **Client secret** and
   your Workspace's primary domain as **Company email domain**, then choose
   **Save and continue**.

### Connect the Google Workspace directory

Connect the directory so apps can find colleagues and groups, and app owners
choose groups by name. You need a Workspace account that can read users and
groups.

1. In the OAuth client's Google Cloud project, enable the **Admin SDK API** and
   the **Cloud Identity API** under **APIs & Services → Library**.
2. In Widefleet, choose **Edit configuration**, open **Advanced settings** and
   enable **Connect Google Workspace directory**.
3. Under **Google Auth platform → Clients**, create another **Web application**
   client. Add the **Directory redirect URI** that Widefleet shows under
   **Authorized redirect URIs**.
4. Enter the new client's ID and secret in Widefleet and choose **Save**.
5. Sign in at Google with the account that can read users and groups and allow
   access.

Widefleet shows **Connected as** that account. Person fields work as with Entra,
with a Workspace property such as `externalIds.organization`.

### Allow app access by Google group

Complete this optional step when you want to restrict an app to particular groups.
You need permission to enable an API in your Google Cloud project and to change
the relevant groups' settings. No service account or private key is needed.

1. In the OAuth client's Google Cloud project, enable the **Cloud Identity API**
   under **APIs & Services → Library**.
2. In **Google Auth platform → Data Access**, add this scope to the app's requested
   permissions:

   ```text
   https://www.googleapis.com/auth/cloud-identity.groups.readonly
   ```

3. In Widefleet, add the same scope to **OAuth scopes**, separated from the existing
   scopes by a space. Choose **Save**. Existing app users will sign in again after
   the updated configuration becomes active.
4. In Google Groups, open each group you want to use. Under **Group settings →
   Who can view members**, allow **Group members** to view the membership list.
   If you cannot change that setting, ask a group owner or Workspace administrator.
   See Google's [group permissions guide](https://support.google.com/groups/answer/2464975).
5. Add the intended users **directly** to that group. Choose it by name in the
   app's allowed groups, or enter its primary email address, such as
   `finance@example.com`.

At sign-in, users may be asked to allow Widefleet to read their Google groups.
If your organization blocks that request, a Workspace administrator needs to
approve the OAuth app and scope under its API access policy. If a user declines,
Widefleet can still check individual access and organization membership.
To grant access through a Google group, ask the user to sign in again and
allow the request.

Widefleet checks the user's direct memberships using that permission. A nested
group does not grant access, and a group hidden from the user is not returned.
For example, if the app allows Finance, add the person to Finance itself and
allow Finance members to view its membership list.

Continue with [verify and activate](#verify-and-activate).

## Another OpenID Connect provider

1. Register Widefleet as a web client with your provider. Add both redirect URIs
   shown in Widefleet and allow the `openid`, `profile`, `email` and
   `offline_access` scopes.
2. Enable refresh tokens so people can stay signed in. Check the
   [provider requirements](/reference/company-sign-in#openid-connect-requirements)
   with your identity administrator.
3. In Widefleet, enter the provider's issuer URL, client ID, client secret and
   your company email domain.
4. To restrict apps by group, configure the provider to include groups in ID
   tokens. Under **Claim mappings → App groups**, enter that field's name;
   the default is `groups`. Adjust **Name** and **Email** only if your provider
   uses different fields.
5. Choose **Save and continue**.

## Verify and activate

1. Under **Verify email domain**, add the displayed TXT record at your DNS provider
   and choose **Verify**.
2. Choose **Test company sign-in** and sign in with the company account that has
   your Widefleet administrator's email. Widefleet reports **Company sign-in and
   administrator access verified successfully**.
3. Choose **Activate company SSO**.

Members now sign in with their company account. Existing accounts with matching
verified company email addresses keep their memberships and roles. Colleagues who
use the CLI run `widefleet login` again.

Addresses on your verified domains sign in with company SSO everywhere in
Widefleet, also in other organizations they belong to. To let them use other
sign-in methods in other organizations, turn off **Company addresses use SSO only**
on the **Company sign-in** page.

### Add more email domains

If people sign in with addresses on several domains, choose **Add domain** under
**Email domains** on the **Company sign-in** page for each one, then add its TXT
record and choose **Verify domain**.

## Check app access

1. Restrict a published app to a test group, as
   [Choose who can open it](/guides/applications#choose-who-can-open-it) shows.
2. Open the app's launch URL in a separate browser profile with an account in that
   group. It should open after company sign-in.
3. Use another browser profile for an account outside the group. It should be
   denied access.

Setup is complete when company sign-in works and both access checks produce the
expected result. Next, [share the app with colleagues](/guides/applications).

## If setup fails

| What you see                                         | What to do                                                                                                                                                                                      |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Redirect URI mismatch                                | Copy both redirect URIs from Widefleet again and register them exactly, including the path, on the same provider client.                                                                        |
| Domain verification fails                            | Check the displayed DNS name and TXT value. Allow the DNS change to propagate, then choose **Verify domain** again.                                                                             |
| Domain is already verified by another organization   | Each domain belongs to one organization. Ask that organization's administrator to remove it, then verify it again.                                                                              |
| Google group access is unavailable                   | Check that Cloud Identity API is enabled in the OAuth client's project, the group scope is configured, and your organization permits it.                                                        |
| Google sign-in works, but group access is denied     | Check the group's primary email address, direct membership and **Who can view members** setting. If the user declined group permission, repeat sign-in in a fresh browser profile and allow it. |
| Sign-in works, but a colleague cannot open the app   | Check the app's allowed people and groups and the colleague's membership. Repeat the test in a fresh browser profile.                                                                           |
| Settings are saved, but app sign-in activation fails | Check the activation error in Settings. Ask the installation operator to resolve it, then save again and repeat the app test.                                                                   |

If company sign-in locks you out of a self-hosted installation, use
[administrator recovery](/self-hosting/installation#secrets-and-administrator-recovery).
For credential changes and automated configuration, see the
[company sign-in reference](/reference/company-sign-in).

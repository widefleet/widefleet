---
title: Members and app sign-in
description: Sign in with a passkey or company account, join a team and open shared apps. Owners and admins can invite members and manage access.
lastModified: 2026-12-28
---

Use your work account to join your organization and open apps shared with you.
If your company has connected its sign-in provider, you can join on your first
company sign-in when that provider allows access. If your organization is open to
your email domain, [join it directly](#join-with-your-company-email). Otherwise,
ask an Owner or Admin for an invitation.

Administrators connecting a provider for the first time should follow
[Set up company sign-in](/guides/company-sign-in).

## Sign in with a passkey

Use your fingerprint, face, device PIN or security key to sign in to Widefleet.
You can also use your passkey when the CLI opens your browser.

1. Sign in with your personal Widefleet account and open **Your account**.
2. Under **Passkeys**, choose **Add passkey** and follow your device's prompts.
3. Check that the new passkey appears in the list. Choose **Rename** to give it
   a name you recognize, such as “Work laptop”.

To check the new passkey, open Widefleet in a private window. If passkeys
are your only sign-in option, your browser opens the passkey picker. You can
also choose **Use a passkey** on the sign-in page.

If you also sign in by email, select your passkey from the browser's
suggestions in the email field. If your organization requires company
sign-in, use its provider.

Once you have signed in with the new passkey, you can remove the old one under **Your account → Passkeys**.

**Moving to a new Widefleet hostname?** Passkeys only work on the original
hostname. Test another sign-in method before the move, then use it to sign in
on the new site and add a new passkey.

## Join with your company email

Sign in with your work email. Organizations open to your email domain appear on
the organization page. Choose **Join**.

```sh
widefleet organizations joinable
widefleet organizations join ORGANIZATION_ID
```

## Accept an invitation

1. Open the invitation link and sign in with the email address that received it.
2. Use [Google or Microsoft](/reference/social-sign-in) when offered, or enter the
   six-digit email code. Codes expire after five minutes and allow three attempts.
   With active company SSO, use that
   organization's provider instead; an email-code login cannot accept its invitations.
3. Review the organization and role, then accept.

If repeated sign-in attempts temporarily block access, wait before requesting another code.

The organization is now available in the workspace. Invitations expire after 48
hours. An expired or canceled invitation needs a new invitation from an administrator.
Company SSO must return the invited email, and your account's email must be verified.

With one available organization, app commands work without an explicit selection.
With several, use [organization selection](/reference/cli-configuration#select-an-organization).
You can now [deploy an app](/guides/deployments) or open a shared app from Home.

## Opening published apps

Open an app from **Home** or follow the link a colleague shared with you.
Sign in with your company account when prompted. If your organization does not
use company SSO, you can use your Widefleet passkey as soon as you're a
member. You don't need an email code to open an app. Until you verify your
email address, apps can identify you by your user ID but don't receive
your address.

You stay signed in as you use apps, while Widefleet automatically checks that
you still have access. You may need to sign in again after seven days without
using an app, after your company revokes the login, or when your company's
sign-in policy requires it.

With Google Workspace, your organization may ask you to allow Widefleet to read
your groups during sign-in. Widefleet uses it to check access granted through a group.
If you declined it, sign in again in a fresh browser profile and allow it, or
contact your administrator if Google blocks the request.

Permission to manage an app does not automatically let you use it. If access is
denied, check that you chose the correct work account, then ask the app owner
to check your individual and group access. If the app is temporarily unavailable
because sign-in cannot be checked, try again later. Contact your administrator
if the problem continues.

## Invite and manage members

Owners and administrators use **Members** to invite people, cancel pending invitations,
change roles and remove members. Only owners can grant or change the owner role, and
the last owner cannot be removed or demoted. Owner and admin roles in the installation's
`widefleet` organization also grant installation administration. In other organizations,
these roles grant administration only within that organization.

Existing invitations stay valid after their inviter is removed or changes role, until
accepted, expired or explicitly canceled. Inviting the same address again without choosing
**Resend invitation** returns an error. Resending a pending invitation keeps its link and
assigned role and renews its 48-hour expiry. To change the invited role, cancel the invitation
and create a replacement. Each organization supports up to 100 members and 100 pending invitations.

**Invitation saved** confirms that the invitation exists, not that its email was delivered.
If the email does not arrive, check the address and choose **Resend invitation** under
**Pending invitations**. Delivery errors are recorded in the control-plane logs; the pending
invitation remains available for another send attempt.

The same operations are available in the CLI:

```sh
widefleet members list
widefleet invitations invite teammate@example.com --role member
widefleet invitations list
widefleet invitations invite teammate@example.com --role member --resend
```

Use the IDs returned by these commands for `widefleet members role MEMBER_ID admin`,
`widefleet members remove MEMBER_ID` or `widefleet invitations cancel INVITATION_ID`.
Recipients can use `widefleet invitations show INVITATION_ID` and
`widefleet invitations accept INVITATION_ID` after authenticating
with their verified email. These commands require the normal read/write login scopes.

## Let colleagues join by email domain

Owners and Admins can let everyone with an address on the company email domain
join without an invitation. Sign in with Google Workspace or a Microsoft work
account on that domain, then choose **Let anyone with a @example.com address join**
under **Join by email domain** on **Members**. New organizations offer the same as
**Enable access for example.com**.

After you [verify your company domain](/guides/company-sign-in#verify-and-activate),
**Reserve new organizations for administrators** lets only your Owners and Admins
create organizations for addresses on that domain.

```sh
widefleet settings add-join-domain example.com
widefleet settings restrict-organization-creation true
```

## Activate company SSO

Owners and administrators can connect Microsoft Entra, Google Workspace or
another supported provider. Follow [Set up company sign-in](/guides/company-sign-in)
to register Widefleet, verify your domain and test access before activating it.
For automated configuration, use the [CLI and API reference](/reference/company-sign-in).

## Remove someone's access

Owners and administrators can remove a person under **Members**. How you block
future access depends on how the organization signs in:

- **Widefleet sign-in:** remove their organization membership. Existing app access ends
  at the next membership check. If [joining by email domain](#let-colleagues-join-by-email-domain)
  is enabled, someone with a verified address on that domain can join again.
- **Company sign-in:** revoke their access to Widefleet at the company provider,
  then remove their Widefleet membership. Removing the membership alone allows
  a person still admitted by the provider to join again and open apps.
- **One app only:** open [App access](/guides/applications#choose-who-can-open-it)
  and keep only the people and groups who should have access. Check that the
  person is also outside every allowed group. Clearing the list opens the app
  to everyone who can sign in to the organization.

Cancel any pending invitation as well; removing its sender does not cancel it.
Directory changes apply when Widefleet next checks membership and can be delayed
by the company provider. See [when membership changes take effect](/reference/app-access#when-membership-changes-take-effect)
when verifying a removal. A fresh browser profile lets you check a new sign-in
without reusing an existing app login.

To give colleagues access to a new app, continue with
[sharing an app](/guides/applications).

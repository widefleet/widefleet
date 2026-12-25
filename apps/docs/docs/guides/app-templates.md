---
title: Use an app template
description: Install a ready-made app, connect accounts and use it from agents and other apps.
lastModified: 2026-12-26
---

App templates are ready-made apps for the tools your team already uses, such as
Gmail, GitHub, Linear or Outlook. Install one into your organization, connect your
account and use it from your agents and apps.

Sign in to the organization where you want the app. Installing needs permission to
create apps in it.

## Install from the catalog

1. Open **Manage** and choose **Create app**.
2. Choose a template and read its setup steps.
3. Enter any required secrets, such as an OAuth client ID, and select **Install**.

The template page lists the external services the app connects to. Installing
allows them and deploys the app. Choose **Open** to go to the installed app.

To let your AI assistant do the setup, copy the prompt under **Set up with your AI
assistant** and paste it into your assistant. It installs the template with the
CLI, reuses a suitable existing app and guides you through the remaining steps.

## Install from GitHub

Apps can also come from their publisher's own GitHub repository. Follow the
install link in the repository's README, choose your organization and select
**Install**. The page names the repository. Install apps from publishers you
trust: they run in your organization like an app you deployed yourself.

To share an app of your own this way, see
[Publish an app on GitHub](/guides/publish-apps).

## Install from the CLI

```sh
widefleet catalog templates list --search mail
widefleet catalog templates show gmail
widefleet catalog templates install gmail \
  --secret-file GOOGLE_CLIENT_ID=./client-id \
  --secret-file GOOGLE_CLIENT_SECRET=./client-secret
```

`show` returns the template's setup steps and the secrets it requires in
`requiredSecrets`. `install` saves each secret from its file, deploys the app and
prints the app as JSON. Use `--name` to install a template a second time under
another name. For an app in a GitHub repository, use `github/OWNER/REPOSITORY` in
place of the template's name. If your login cannot change network permissions, the CLI prints the
`widefleet network allow` command an administrator runs to finish the setup.

Use `--organization ID` when you work across organizations. See
[organization selection](/reference/cli-configuration#select-an-organization).

## Connect your account

Open the app's URL and connect your account with the service. Each person
connects their own account, so the app acts with that person's permissions.
Disconnect on the same page at any time.

When the service asks for more permissions than an account granted, the app asks
the person to connect again.

## Use from agents and apps

Agents in [MCP clients](/guides/mcp) find the app's methods through Widefleet and
call them for the signed-in person. Ask for what you need, such as "Show my
unread emails from today".

To use the app from your own app, connect it from the calling app's directory. A
new app that has not been deployed yet is created first, under the `name` in its
`wrangler.jsonc`:

```sh
widefleet create my-app --name "My app"
widefleet connect gmail --as GMAIL
```

Call the binding while handling a signed-in person's request. Widefleet forwards
their identity, and the template uses their connected account. Each method follows
the service's API. Methods of GraphQL and Google APIs take the fields to return,
and the result contains exactly those fields:

```ts
const page = await env.GMAIL.messagesList(
  { q: "is:unread newer_than:1d", maxResults: 10 },
  { messages: { id: true, threadId: true }, nextPageToken: true },
);

if (page.status === "connected") {
  for (const message of page.data.messages ?? []) console.log(message.id);
}
```

A selection names a field with `true`, or with a nested selection for an object.
In GraphQL APIs, `$args` passes a field's arguments, such as
`{ comments: { $args: { first: 5 }, nodes: { body: true } } }`, and `$on` selects
fields per type. Fields the service has no value for are `undefined`.

**App APIs** in the control plane documents every method, its input and the
service's description. See [Connect apps](/guides/app-services) for connection
permissions.

### Results

Every method returns a `status`:

| Status                                         | Meaning                                                              |
| ---------------------------------------------- | -------------------------------------------------------------------- |
| `connected`                                    | `data` holds the result.                                             |
| `connection_required`, `reconnect_required`    | The person connects or reconnects their account at `connectUrl`.     |
| `permission_required`                          | The account granted fewer permissions than the app needs; reconnect. |
| `setup_required`                               | The app is missing the secrets listed in the result.                 |
| `authentication_required`                      | The call has no signed-in person.                                    |
| `rate_limited`                                 | Retry after `retryAfter`, as the service sent it.                    |
| `refresh_failed`                               | The service was unavailable while renewing access; retry later.      |
| `too_large`                                    | The response exceeds 8 MiB; select fewer fields or items.            |
| `declined`                                     | The person declined the change; nothing ran.                         |
| an error of the service, such as `gmail_error` | The service's own error message and details.                         |

Show `connectUrl` as a link, such as `<a href={result.connectUrl}>Connect Gmail</a>`.
The person connects their account and comes back to the page they started on. If
connecting did not finish, that page receives `connectionError=access` when the
person may not use the template, or `connectionError=failed`.

Inputs and selections are checked against the service's schema before anything
is sent.

## Approve changes

Reading never asks. Methods that change data ask the person first, according to
their approval level on the app's page:

- **Always ask**
- **Ask except for** what the template creates at once, such as
  **Ask except for drafts and labels** in Gmail (default)
- **Never ask**

Widefleet asks the person where they work: in their AI client, or in a dialog on
the calling app's open page. The app receives the method's result once they
answered, as described in
[Ask the user before continuing](/guides/app-services#ask-the-user-before-continuing).

When an app you use changes data through a template, its question also offers to
let that app change the service without asking. Approve with it ticked, and that
app's changes run at once for you from then on. Remove the app on the template's
page to be asked again.

## Customize a template

An installed template app keeps the template's project as its source. Clone it,
change it and deploy. The app keeps its secrets and connected accounts:

```sh
widefleet source clone APP_UUID my-gmail
cd my-gmail
pnpm install
pnpm test
widefleet deploy
```

To build a new app from a template, open **View source** on the template page and
copy the template's directory, including `pnpm-workspace.yaml` and `patches/`. Set
the app's name in `wrangler.jsonc`, such as
`my-gmail`. Then create the app and save the secrets the template requires, from
files outside the project:

```sh
widefleet create my-gmail --name "My Gmail"
widefleet secret put GOOGLE_CLIENT_ID --file /secure/path/client-id
widefleet secret put GOOGLE_CLIENT_SECRET --file /secure/path/client-secret
widefleet deploy
```

See [saving and recovering source code](/guides/source-code)
to continue from another session or machine.

## Create an app for another use case

Copy the prompt under **Build it with your AI assistant** above the templates and
describe what you need. Your assistant can also read this prompt from
`widefleet catalog templates list` as `createPrompt`.

The [app development guide](/guides/app-development) covers building and
deploying your own app.

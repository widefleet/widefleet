---
name: connections
description: Connect a Widefleet app to other apps, company systems and outside services such as Gmail, Outlook or Dataverse. Covers calling an installed template or another app through its binding, people who have not connected their account yet, changes a person has to approve, calling APIs with the app's own identity, and API keys as secrets. Use whenever an app reads or writes data in another system.
---

# Connecting a Widefleet app

## Templates and other apps

Ready-made apps for services such as Gmail, Outlook, GitHub or Dataverse are templates.
When the app needs such a service, call the installed template through a binding
instead of writing the integration yourself. Company systems that IT connected work the
same way. Adding the binding is part of building the app: with the Widefleet CLI it is
`widefleet connect`, and over Widefleet's MCP server it is the `bind` method of
Widefleet's own service, which `search` finds.

A binding exposes the other app's methods directly, such as
`env.GMAIL.messagesList(...)` or `env.ERP.listCustomers()`. There is no generic
invocation API. Call the binding while handling a signed-in person's request: Widefleet
forwards their identity, and a template uses their own connected account. A Workflow
instance created in that request keeps the person for a day. For an automation that runs
on a schedule with the person's accounts, create the schedule in code while handling their
request: `env.WORKFLOW.schedule("0 7 * * MON-FRI", { id, params })`. Widefleet asks them
first, and each occurrence works for them. Schedules in `wrangler.jsonc`, crons and queues
run without a person.

A template's methods return a `status`:

- `connected`: `data` holds the result.
- `connection_required`, `reconnect_required` or `permission_required`: the person has
  not connected their account yet, or must connect it again or grant more access. They
  connect at `connectUrl` and come back to the same page. When the page cannot work
  without the connection, send the browser there with `location.replace(connectUrl)`;
  otherwise show `connectUrl` as a link where the data would appear. When connecting did
  not finish, the page comes back with `connectionError` in its URL: `failed`, or
  `access` when the person may not use the other app. Then show the link with the
  reason instead of sending the browser there again.
- `declined`: the method changes data, Widefleet asked the person to approve it, and
  they declined, so nothing ran.
- `approval_required`: in a Workflow, the change needs the person's approval and nobody
  could be asked.

Widefleet asks for such approvals itself, on the person's open pages of the app; the
app only receives the final result. The person can let the app change data without
asking from then on, so an app needs no confirmation step of its own.

Details: https://widefleet.com/docs/guides/app-templates.md#use-from-agents-and-apps and
https://widefleet.com/docs/guides/app-services.md

## Other APIs

- `WIDEFLEET_IDENTITY.getToken(audience)` returns `{ token, expiresAt }`, a short-lived
  token signed by Widefleet that names this app and its organization. Use it for APIs
  that verify Widefleet's identity, such as cloud providers with workload identity
  federation; no stored key is needed. Details:
  https://widefleet.com/docs/guides/workload-identity.md
- `WIDEFLEET_SECRETS.get(name)` returns a secret's value; a missing secret rejects. Use
  secrets for API keys of services without such federation, and never put keys in the
  code. The user sets secrets in the app's **Secrets** tab or with the CLI.
  Details: https://widefleet.com/docs/guides/app-services.md#secrets

## Templates for new services

When you build a template for a service yourself, `WIDEFLEET_OAUTH` connects each
person's own account through a managed OAuth client of the installation. Its `request`
method takes an `action`: `configuration`, `authorize`, `exchange`, `refresh` or
`revoke`. The binding is missing when the installation offers no managed OAuth, and
`request({ action: "configuration", client })` returns `null` when it offers none for
that service; fall back to the user's own OAuth client in secrets then. Ordinary apps
call the template instead.

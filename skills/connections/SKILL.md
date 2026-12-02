---
name: connections
description: Connect a Widefleet app to other apps, company systems and outside services such as Gmail, Outlook or Dataverse. Covers calling an installed template or another app through its binding, people who have not connected their account yet, changes a person has to approve, calling APIs with the app's own identity, and API keys as secrets. Use whenever an app reads or writes data in another system.
---

# Connecting a Widefleet app

## Templates and other apps

Ready-made apps for services such as Gmail, Outlook, GitHub or Dataverse are templates.
When the app needs such a service, call the installed template through a binding
instead of writing the integration yourself. Company systems that IT connected work the
same way. Adding the binding is part of building the app; with the Widefleet CLI it is
`widefleet connect`.

A binding exposes the other app's methods directly, such as
`env.GMAIL.messagesList(...)` or `env.ERP.listCustomers()`. There is no generic
invocation API. Call the binding while handling a signed-in person's request: Widefleet
forwards their identity, and a template uses their own connected account.

A template's methods return a `status`:

- `connected`: `data` holds the result.
- `connection_required` or `reconnect_required`: the person has not connected their
  account yet. Show `connectUrl` as a link instead of an error; the person connects
  there and comes back to the app.

A method that changes data can ask the person first and return
`resultType: "input_required"` instead. Show its `inputRequests` in the app, then call
the same method again with the answers and the unchanged `requestState`:
`env.GMAIL.withInput({ inputResponses, requestState }).messagesSend(...)`.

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
person's own account through the installation's managed OAuth client. It is present
only when the installation offers one; check for it before use. Its `request` method
takes an `action`: `configuration`, `authorize`, `exchange`, `refresh` or `revoke`.
Ordinary apps call the template instead.

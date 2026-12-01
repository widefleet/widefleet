---
name: HubSpot
description: Work with HubSpot contacts, companies, deals, tickets, activities, properties, pipeline stages, reports, sequences and workflows with each person's own HubSpot permissions, with typed results.
secretHelp:
  HUBSPOT_CLIENT_ID: >-
    In HubSpot, open Development, your project and its app, and copy the Client ID from the app's Auth tab.
  HUBSPOT_CLIENT_SECRET: >-
    Copy the Client secret from the same app's Auth tab in HubSpot.
---

Work with contacts, companies, deals, tickets and the rest of your CRM, notes,
tasks, calls, emails and meetings, properties, pipeline stages, dashboards and
reports, sequences and workflows from your agents and apps. Each person
connects their own HubSpot user and acts with their HubSpot permissions.

## Set up

Install the template and open the app. Its page guides an administrator through
creating your organization's HubSpot app:

1. Install the [HubSpot CLI](https://developers.hubspot.com/docs/developer-tooling/local-development/hubspot-cli/install-the-cli)
   and sign in to your HubSpot account with `hs account auth`. You need the
   Developer tools access permission in HubSpot.
2. Download the two project files from the app's page and run
   `hs project upload`. This creates a privately distributed app with user-level
   access, so each person has only their own HubSpot permissions.
3. In HubSpot, open **Development** and the app. Copy the client ID and client
   secret from the **Auth** tab and save them as
   `HUBSPOT_CLIENT_ID` and `HUBSPOT_CLIENT_SECRET` on the app's **Secrets** page.

Then each person opens the app and connects their HubSpot user.

## Use it

Ask your agent, for example "Which of my deals close this month?". To call it
from your own app, connect it from the app's directory:

```sh
widefleet connect hubspot --as HUBSPOT
```

Each operation HubSpot serves to apps with user-level access is a method, such
as `searchContacts`, `createNote`, `batchUpsertDeals` and `listProperties`.
HubSpot's CMS, marketing, files, lists, imports and settings APIs take
account-level access and are not offered, and neither are quote changes and
the Sensitive Data scopes, which need HubSpot's approval. See [using a template
app](https://widefleet.com/docs/guides/app-templates#use-from-agents-and-apps) for
calls, approvals and results.

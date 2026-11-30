---
name: SharePoint
description: Work with SharePoint sites, lists, document libraries and pages through Microsoft Graph, with typed results.
---

Read and change SharePoint from your agents and apps: sites, lists and their items,
columns and content types, files in document libraries, site pages and sharing.
Each person connects their own work or school Microsoft account and
reaches the sites their SharePoint permissions allow.

## Set up

Install the template, open the app and connect your Microsoft account.

If the app asks for `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET`, your
installation uses your own Microsoft Entra application:

1. Register an application for **Accounts in any organizational directory**.
2. Add `https://YOUR-APP-HOST/auth/callback/microsoft` as a **Web** redirect URI and
   add the delegated Microsoft Graph permissions `Sites.ReadWrite.All` and
   `Sites.Manage.All`.
3. Create a client secret and save the application's client ID and the secret's
   **value** as `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET` on the app's
   **Secrets** page.

## Use it

Ask your agent, for example "Add Contoso to the Leads list on the Sales site". To
call it from your own app, connect it from the app's directory:

```sh
widefleet connect sharepoint --as SHAREPOINT
```

Each SharePoint operation of Microsoft Graph is a method, such as `getSiteByPath`,
`listItems` and `createItem`. See [using a template
app](https://widefleet.com/docs/guides/app-templates#use-from-agents-and-apps) for
calls, approvals and results.

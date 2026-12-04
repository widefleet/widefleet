---
title: Connect AI clients with MCP
description: Use your organization's app services and manage Widefleet from Claude and other MCP clients.
lastModified: 2026-12-04
---

Connect an AI client such as Claude to Widefleet. The client can then find the
app services available to you, read their documentation and call them for you.
It can also manage your organization and build apps with you. You sign in with
your company account, and each app's existing access rules apply.

You need an MCP client that supports remote servers with OAuth sign-in.
Self-hosted installations need Widefleet **0.7.6 or newer** with
[the matching app runtime active](/reference/runtime#versions-and-updates).

## Connect your client

In Widefleet, open **Connect your AI assistant**. It shows the steps for Claude,
ChatGPT, Claude Code, Codex, Cursor and VS Code with your organization's address,
and a prompt that builds and publishes a first app with you.

Any other client works the same way. Add a remote MCP server with your
organization's address:

| Installation    | Server address                                                                          |
| --------------- | --------------------------------------------------------------------------------------- |
| Widefleet Cloud | `https://mcp.widefleet.app/mcp/ORGANIZATION`                                            |
| Self-hosted     | `https://mcp.APP_DOMAIN/mcp/ORGANIZATION`, e.g. `https://mcp.apps.example.com/mcp/acme` |

`ORGANIZATION` is the name that starts your organization's Widefleet address, such
as `acme` in `/acme/apps`. The client opens your organization's connection page.
Choose **Continue with** your organization's sign-in and sign in with your company
account.

The address without an organization, such as `https://mcp.widefleet.app/mcp`,
lets you choose one when you connect:

- Choose an organization you are signed in to or connected before.
- Or enter your work email and choose **Continue with email** to open your company
  sign-in.
- As a guest, or when your organization signs in with Widefleet, choose
  **Continue with Widefleet**.

The client then shows Widefleet as connected. Ask it which Widefleet services are
available to you to check the connection.

## Use app services

The client gets these tools:

| Tool        | Purpose                                                  |
| ----------- | -------------------------------------------------------- |
| `search`    | Find methods of the services available to you.           |
| `describe`  | Read the signatures, documentation and types of methods. |
| `call`      | Call a service method.                                   |
| `execute`   | Combine several calls in a short JavaScript script.      |
| `skills`    | Read the skills about writing an app's code.             |
| `cli_login` | Sign in the Widefleet CLI in the client's shell as you.  |

A client typically searches for a method, describes it and then calls it. Search
with a service's hostname and entrypoint to list all of its methods. For a service
with a `Reader.status()` method, the `call` arguments are:

```json
{
  "hostname": "inventory.apps.example.com",
  "entrypoint": "Reader",
  "method": "status",
  "arguments": []
}
```

Arguments and results are JSON. The method documentation comes from the
service's [TSDoc comments](/guides/app-services#document-service-methods) and is
published with every deployment. Each call carries your identity, so the service
can apply its own permissions to individual records.

A service can [ask you to confirm](/guides/app-services#ask-the-user-before-continuing)
an action or fill in a short form before it continues. Clients on protocol revision
2026-07-28 that support input dialogs, such as Claude Code and claude.ai,
show the question in their own dialog. Clients that render MCP Apps, such as
ChatGPT and Microsoft 365 Copilot, show it as a form in the conversation. The
agent cannot answer in your place: the answer comes only from the dialog or the
form. Other clients report that the service needs input they cannot ask for.

### Combine calls

`execute` runs a script that calls several services and returns one result. This
saves round trips when the client needs data from more than one service:

```js
const status = await tools.call({
  hostname: "inventory.apps.example.com",
  entrypoint: "Reader",
  method: "status",
  arguments: [],
});
return { configured: status.configured };
```

Scripts use `async`/`await`, loops and data transformations, and reach services
through `tools.call`. A script can make up to 32 calls, run for 30 seconds and
return up to 1 MiB of JSON. Calls that completed before an error keep their
effects, so check them before running a script again.

### Build apps

Clients create and deploy apps with the [CLI](/reference/cli), following the
workflow at https://widefleet.com/SKILL.md, which the Widefleet plugin also brings.
Before writing an app's code, they read the `apps` skill for sign-in, people and
groups, bindings and pages for phones, and the `connections` skill for other apps
and services. Clients read both through the `skills` tool or as the
`skill://apps/SKILL.md` and `skill://connections/SKILL.md` resources; the docs
publish them at `/docs/.well-known/agent-skills/`.

When the CLI has no session, for example in a new sandbox, the client calls
`cli_login` and runs the command it returns:

```sh
widefleet login --url https://app.widefleet.com --code CODE
```

The CLI signs in as you for the organization you connected, without opening a
browser. Each code works once within two minutes.

## Manage your organization

The same tools manage Widefleet itself. `search` lists the management methods
next to app services, at your installation's Widefleet address, such as
`widefleet.example.com`. Ask the client, for example:

- "Why did the last deployment of the inventory app fail?"
- "Show the inventory app's errors from the last hour."
- "Let the warehouse-readers group use the inventory app."
- "Roll the inventory app back to yesterday's deployment."

The methods follow the CLI commands:

| Area         | Methods                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------- |
| Apps         | `apps`, `app`, `findApp`, `rename`, `setDescription`, `setAbout`, `source`, `removeApp`           |
| Deployments  | `history`, `events`, `logs`, `build`, `builds`, `buildDetails`, `rollback`                        |
| Access       | `access`, `setAccess`, `grant`, `revoke`, `network`, `changeNetwork`                              |
| People       | `searchPeople`, `getPeople`, `searchGroups`, `getGroups`, `getGroupMembers`                       |
| Members      | `members`, `setRole`, `removeMember`, `invitations`, `invite`, `cancelInvitation`                 |
| Connections  | `connections`, `bindings`, `bind`, `unbind`, `secrets`, `deleteSecret`                            |
| Workflows    | `workflows`, `queryWorkflows`, `manageWorkflows`, `workflowOperation`                             |
| Catalog      | `catalog`, `catalogApp`, `setListing`, `templates`, `template`, `installTemplate`                 |
| Organization | `settings`, `domainAccess`, `addDomain`, `verifyDomain`, `activateSso`, `addJoinDomain`, and more |
| You          | `whoami`, `account`, `myConnections`, `connectMyAccount`, `disconnectMyAccount`                   |
| Installation | `agents`, `disableAgent`, `runtime`, `rollbackRuntime`, `reporting`, `setReporting`               |

Each call acts as you, so your [role](/guides/members) decides what succeeds, as
in the CLI. Before a change that deletes something, changes who has access,
switches what is live or changes how people sign in, the client shows you the
change to confirm, in the same dialog or form as a service's question.

Set secret values and install templates that need them in Widefleet or with the
CLI. Deploy your own code with the CLI.

## Choose who can use an app's services

MCP follows each app's **Access → App access** rules. Everyone who may open an
app can use all of its published service methods, including methods that change
data. To limit an app's services to specific people, restrict its groups:

```sh
widefleet access set --app inventory --group warehouse-readers
```

[App access](/reference/app-access) describes group IDs and activation.

## Troubleshooting

- **A service is missing:** check that you connected the right organization and
  that the app's access groups include you.
- **A service has no method documentation:** redeploy it with the current CLI.
  See [missing API documentation](/guides/app-services#missing-api-documentation).
- **Widefleet sign-in is unavailable:** open one of your organization's apps in
  the same browser and sign in, then choose **Check again**.
- **`cli_login` reports that no account matches:** sign in to Widefleet in your
  browser once, then ask the client to run `cli_login` again.
- **The client asks you to sign in again:** reconnect Widefleet in the client.

Next, [publish a service](/guides/app-services#publish-a-service) to make your
own app available to AI clients.

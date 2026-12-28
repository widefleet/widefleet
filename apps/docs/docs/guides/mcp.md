---
title: Connect AI clients with MCP
description: Use your organization's app services and manage Widefleet from Claude and other MCP clients.
lastModified: 2026-12-28
---

Connect an AI client such as Claude to Widefleet. The client can then find the
app services available to you, read their documentation and call them for you.
It can also manage your organization and build apps with you. You sign in with
your company account, and each app's existing access rules apply.

You need an MCP client that supports remote servers with OAuth sign-in.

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

The client opens your organization's connection page. Choose **Continue with**
your organization's sign-in and sign in with your company account.

The address without an organization, such as `https://mcp.widefleet.app/mcp`,
finds your organization from your work email when you connect.

The client then shows Widefleet as connected. Ask it which Widefleet services are
available to you to check the connection.

**Your account** lists the AI assistants you connected. Choose **Connect** to add
another one or **Disconnect** to remove one. You can do the same in the CLI:

```sh
widefleet my-assistants list
widefleet my-assistants disconnect ID
```

## Use app services

The client gets these tools:

| Tool            | Purpose                                                  |
| --------------- | -------------------------------------------------------- |
| `search`        | Find methods of the services available to you.           |
| `describe`      | Read the signatures, documentation and types of methods. |
| `call`          | Call a service method.                                   |
| `execute`       | Combine several calls in a short JavaScript script.      |
| `skills`        | Read Widefleet's skills and the skills of your apps.     |
| `cli_login`     | Sign in the Widefleet CLI in the client's shell as you.  |
| `browser_login` | Sign in the client's browser to one of your apps as you. |

A client typically searches for a method, describes it and then calls it. For a service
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

When an app [publishes skills](/guides/app-services#publish-skills-for-agents), search
also returns the ones that match the task.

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

### Return images and files

A result can hold images and files as MCP blocks, such as
`{ type: "image", mimeType, data }` with base64 `data`, or
`{ type: "resource", resource: { uri, mimeType, blob } }` for a file. The model sees
images directly. A result carries up to 1 MiB of JSON plus 5 MiB of base64-encoded images and files.

### Build apps

Clients build and deploy apps with the [CLI](/reference/cli), following
https://widefleet.com/SKILL.md. For the app's code, the `skills` tool gives them
the `apps` and `connections` skills.

When the CLI has no session, the client calls `cli_login` and runs the command it
returns:

```sh
widefleet login --url https://app.widefleet.com --code CODE
```

The CLI is then signed in as you, without a browser.

### Check apps in a browser

A client with its own browser, such as ChatGPT, can open your apps and previews as
you and check their pages. Ask it, for example, "Open the inventory preview and check
the orders page." The client uses `browser_login` to sign its browser in to that app
for as long as your company sign-in lasts.

## Manage your organization

The same tools manage Widefleet itself. Ask the client, for example:

- "Why did the last deployment of the inventory app fail?"
- "Show the inventory app's errors from the last hour."
- "Let the warehouse-readers group use the inventory app."
- "Roll the inventory app back to yesterday's deployment."

The client can do what the CLI does, as you and with your
[role](/guides/members). Before changes such as deleting, changing access or
rolling back, it asks you to confirm.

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

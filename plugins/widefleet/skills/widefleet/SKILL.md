---
name: widefleet
description: Build, change, preview and deploy apps on Widefleet, or continue work on an existing Widefleet app. Use whenever the user wants to create an app or internal tool, publish or update an app, or find out why a deployment failed.
---

# Widefleet

Apps are built and deployed with the Widefleet CLI in your shell. The Widefleet MCP
tools only use apps that are already running; they cannot create or deploy apps.
If you have a shell, use it. Do not tell the user that deployment is unavailable.

Install the CLI with
`pnpm add --global widefleet@latest --config.minimum-release-age=0` (install pnpm
first if it is missing), then sign in. The flag lets pnpm install a release
published within the last day; run the same command to update. With the
Widefleet MCP tools connected, run the command that the `cli_login` tool returns;
it needs no browser. Otherwise run
`widefleet login` and share the printed link with the user.
If your sandbox keeps only the working directory between commands, first set
`PLATFORM_SESSION_FILE` to a file there, outside the app project, and keep it set.

Before creating an app, check what the organization already has:

- `widefleet apps` lists existing apps. Change one when it already does most of what
  the user wants.
- `widefleet catalog templates list --search TEXT` finds ready-made apps for services
  such as Gmail, GitHub, Linear or Outlook. When the app needs one of these services,
  suggest the template to the user, install it and call it from your app with
  `widefleet connect` instead of writing the integration yourself.

If a command fails, fix the cause or retry it. Do not deploy with `--no-source`
as a workaround; the app's source code would not be saved.

Read the documentation before acting, and follow it over your memory:
https://widefleet.com/docs/llms.txt

Start with:

- Installation and login: https://widefleet.com/docs/getting-started/installation.md
- Deployments: https://widefleet.com/docs/guides/deployments.md
- Source code from earlier sessions: https://widefleet.com/docs/guides/source-code.md
- App templates: https://widefleet.com/docs/guides/app-templates.md

A new web app is finished only when its page says what it is for. After
`widefleet deploy --json`, set one sentence with `widefleet catalog describe APP_UUID "..."`,
using `deployment.appId` from the result. Then run `widefleet catalog show APP_UUID`
and check that `description` is set. Details:
https://widefleet.com/docs/guides/applications.md#show-what-the-app-is-for

Every app opens only after the organization's sign-in, which Widefleet provides. Do not
ask the user for an identity provider, domain or login setup. Restrict an app to company
groups only when the user asks for it.

Server code receives the signed-in person's ID and group IDs. To let people choose
colleagues or groups in the app, for example to assign a task or share a view with a
team, search them with `WIDEFLEET_DIRECTORY` and store each `id`. First run
`widefleet people search --json` or `widefleet groups search --json`: they return exactly
what the app will receive, or the reason the organization cannot list them, which you
tell the user instead of building the picker. When the user names the group for part of
the app, find its ID with `widefleet groups search` and put it in the code. To show who
is in a group, list its people with `getGroupMembers`. Either way, check the person's
groups in server code for every protected action, not only by hiding pages. Details:
https://widefleet.com/docs/guides/app-development.md#people-and-groups

`src/widefleet-env.d.ts` in the app types the bindings Widefleet adds, such as
`WIDEFLEET_DIRECTORY`. If one is missing there, run `widefleet types` instead of writing
your own declaration.

Every app is a web app that colleagues can also install on iPhone, iPad, Android, Mac
and Windows, where it opens from its own icon. When the user wants a mobile or desktop
app, build a Widefleet app with pages that work on small screens instead of proposing a
native app with a separate backend:
https://widefleet.com/docs/guides/install-apps.md

Ask the user before deleting anything or changing access, secrets or data.

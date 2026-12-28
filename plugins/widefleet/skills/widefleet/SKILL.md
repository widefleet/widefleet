---
name: widefleet
description: Build, change, preview and deploy apps on Widefleet, or continue work on an existing Widefleet app. Use whenever the user wants to create an app or internal tool, publish or update an app, or find out why a deployment failed.
---

# Widefleet

Match the user's vocabulary and level of technical detail. When unsure, use
plain language. In progress updates, questions and final answers, focus on
the user's goal, what changed and what happens next. If something fails,
explain how it affects the user and what you or they can do next.

Skip details about Git, commits, pushes, shell commands, frameworks and
deployments unless the user uses those terms or asks for details. For example,
once an update is live, say "You can now filter orders by date."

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

To check a deployed app or preview in a browser you control, open the link that
the Widefleet MCP `browser_login` tool returns for the app's address. It signs that
browser in to the app as the user.

Before writing the app's code, read Widefleet's app skills: `apps` for sign-in, people
and groups, bindings and pages that work on phones, and `connections` for other apps,
company systems and outside services. Read them with the Widefleet MCP's `skills` tool,
or without it at https://widefleet.com/docs/.well-known/agent-skills/apps/SKILL.md and
https://widefleet.com/docs/.well-known/agent-skills/connections/SKILL.md.

Before building a picker for colleagues or groups, run `widefleet people search --json`
or `widefleet groups search --json`. They return exactly what the app will receive, or
the reason the organization cannot list them, which you tell the user instead of
building the picker. When the user names a group, find its ID with
`widefleet groups search`.

`src/widefleet-env.d.ts` in the app types the bindings Widefleet adds, such as
`WIDEFLEET_DIRECTORY`. If one is missing there, run `widefleet types` instead of writing
your own declaration.

Ask the user before deleting anything or changing access, secrets or data.

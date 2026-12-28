---
name: apps
description: Write the code of a Widefleet app. Covers company sign-in, the organization's people and groups, permission checks, the bindings Widefleet adds to every app and how server code reads them, encryption keys, and pages that work on phones. Use whenever you write or change an app's server code or pages.
---

# Widefleet app code

Every app opens only after the organization's sign-in, which Widefleet provides. Do not
ask the user for an identity provider, domain or login setup. Restrict an app to company
groups only when the user asks for it.

## Bindings

Widefleet adds bindings to every deployed app; do not declare them in `wrangler.jsonc`.
Read them in server code from the `env` of `cloudflare:workers`:

```ts
import { env } from "cloudflare:workers";

const { people, cursor } = await env.WIDEFLEET_DIRECTORY.searchPeople({ query, limit: 25 });
```

SvelteKit's Cloudflare adapter passes no `platform` to requests, so never read bindings
from `platform.env`, even when an older `src/app.d.ts` declares them there.
When the app has `src/widefleet-env.d.ts`, it declares their exact types.

- `WIDEFLEET_DIRECTORY`: the organization's people and groups, described below.
- `WIDEFLEET_KEYS`: keys that only this app can use, chosen by name.
  `encrypt(name, data, additionalData?)` returns a string to store, such as a sensitive
  field; `decrypt(name, ciphertext, additionalData?)` returns the bytes.
  `sign(name, data)` and `verify(name, data, signature)` protect links and tokens the app
  hands out. `additionalData` binds a ciphertext to a context, such as a record ID.
- `WIDEFLEET_ORIGIN` is the app's origin, such as `https://tasks.example.com`, and
  `WIDEFLEET_DEPLOYMENT_ID` the deployment serving the request.

To read or change data in other apps, company systems or outside services, read the
`connections` skill.

## People and groups

Server code receives the signed-in person's ID and the IDs of their groups. The
directory uses the same IDs. A call to the app's API carries the person as
`this.ctx.props.caller`, or `null` without one. `caller.id` is the same ID as the user's
`id` in the pages, so data a page stored for a person is found with it. A call through
another app's binding also carries that app as `this.ctx.props.callerApp` with its `id`
and `origin`, or `null` for pages, MCP calls and background events; key per-app usage
or limits on `callerApp.id`. Type the class as
`WorkerEntrypoint<Cloudflare.Env, WidefleetProps>`; an app created before these types gets
them with `widefleet types`.

- To let people choose colleagues or groups, for example to assign a task or share a
  view with a team, search them with `searchPeople({ query?, limit?, cursor? })` or
  `searchGroups({ query?, limit?, cursor? })` and store each `id`.
- Show stored people and groups again with `getPeople({ ids })` and
  `getGroups({ ids })`. Unknown IDs are left out.
- `getGroupMembers({ id, limit?, cursor? })` lists the people in a group, for example
  everyone in the team a ticket is assigned to.
- A person has `id`, `name`, `email`, `jobTitle`, `department`, `picture`, a path on the
  app's own host, and `fields`, the person fields the organization's administrators
  set up. Lists return a `cursor` for the next page, or `null` on the last one.
- When the organization's directory is not available, the methods reject with the
  reason. Tell the user the reason instead of building a picker. Agents connected to
  Widefleet's MCP server can call `searchPeople` and `searchGroups` there before
  building; they return exactly what the app will receive.
- When the user names the group for part of the app, find its ID with `searchGroups`
  and put it in the code.
- Check the person's groups in server code for every protected action, not only by
  hiding pages. Changed group memberships reach the app when Widefleet next checks the
  person's sign-in, at the latest when their provider's token expires.

Details: https://widefleet.com/docs/guides/app-development.md#people-and-groups

## Skills for agents

When agents use the app's API, add skills that explain tasks combining several of its
methods, such as which method to call first. Put each in its own folder under
`.well-known/agent-skills/` of the app's static assets, such as
`static/.well-known/agent-skills/` in SvelteKit or `public/.well-known/agent-skills/`
elsewhere, with a `SKILL.md` whose frontmatter `name` is the folder name and whose
`description` says when to use it. Reference files can sit next to it. `widefleet deploy`
publishes them with the app, and agents of the people who may use the app find them
through search: https://widefleet.com/docs/guides/app-services.md#publish-skills-for-agents

## Phones and desktops

Every app with pages is a web app that colleagues can also install on iPhone, iPad,
Android, Mac and Windows, where it opens from its own icon. When the user wants a mobile
or desktop app, build a Widefleet app with pages that work on small screens instead of
proposing a native app with a separate backend:
https://widefleet.com/docs/guides/install-apps.md

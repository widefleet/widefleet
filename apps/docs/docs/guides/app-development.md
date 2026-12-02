---
title: App development
description: Develop an independent app with identity, storage and platform integrations.
lastModified: 2026-12-01
---

Start with an [installed CLI and a generated app](/getting-started/installation). SvelteKit is the default; the [CLI template option](/reference/cli#create-a-project) also supports TanStack Start for React. Both starters are independent projects with no workspace dependencies and include D1 notes, private R2 photos and platform error reporting.

Every deployed app runs in the browser and installs on iPhone, iPad, Android, Mac and Windows from the same deployment. See [Install apps on phones and computers](/guides/install-apps).

Run `pnpm dev` for local development with a synthetic identity. Deployed requests receive the verified company identity:

| Starter        | Identity in server code                                      |
| -------------- | ------------------------------------------------------------ |
| SvelteKit      | `locals.user` in server loads, actions and handlers          |
| TanStack Start | `context.user` in server functions and server route handlers |

For example, a TanStack Start server function can return the current user:

```ts
import { createServerFn } from "@tanstack/react-start";

export const getCurrentUser = createServerFn().handler(({ context }) => context.user);
```

## People and groups

The verified identity carries the person's `id` and the IDs of their `groups`. To let people choose colleagues, for example to assign a task, search the organization's people with the `WIDEFLEET_DIRECTORY` binding in server code. Every deployed app has it; do not declare it in `wrangler.jsonc`.

```ts
const { people, cursor } = await env.WIDEFLEET_DIRECTORY.searchPeople({ query: "Ali", limit: 25 });
const { people: assignees } = await env.WIDEFLEET_DIRECTORY.getPeople({ ids: ["PERSON_ID"] });
```

Each person has `id`, `name`, `email`, `jobTitle`, `department`, `picture` and the [person fields](/guides/company-sign-in#give-apps-more-person-fields) your administrators set up. `picture` is a path on the app's own host for an `<img>`; show initials when it does not load. Store the `id`: it is the `id` the same person has when they open the app. Without `query`, `searchPeople` lists everyone; pass the returned `cursor` with the same query to read the next page. `getPeople` returns current names for stored IDs. With Microsoft Entra, people come from the [directory connection](/guides/company-sign-in#connect-the-directory); with Widefleet sign-in, they are the organization's members. Cron jobs, queues and workflows can use the binding too.

Apps can let people choose groups the same way, for example to share a view with a team. `searchGroups` lists or searches the organization's groups a page at a time, and `getGroups` returns current names for stored group IDs:

```ts
const { groups, cursor } = await env.WIDEFLEET_DIRECTORY.searchGroups({ query: "Purch" });
const { groups: sharedWith } = await env.WIDEFLEET_DIRECTORY.getGroups({ ids: ["GROUP_ID"] });
```

Each group has `id`, `name`, `description` and `source`. Store the `id`: members of the group carry it in their `groups`. To list a group's members, for example to notify a team, pass its `id` as `group` to `searchPeople`. Each `searchPeople` result also has `total`, the number of matches on all pages; with Google Workspace it is `null`. With Microsoft Entra, groups come from the [directory connection](/guides/company-sign-in#connect-the-directory).

Agents use the same directory while they build: `widefleet people search --json` and `widefleet groups search --json` in the CLI, and `searchPeople`, `getPeople`, `searchGroups` and `getGroups` on the Widefleet MCP server, return exactly what the app receives.

When the app itself decides which group may use a part, list the organization's groups and their IDs with `widefleet groups search`, or add a name to narrow the list, and put the ID in the code. Either way, check the group in server code for every protected action, not only by hiding pages:

```ts
if (!locals.user.groups.includes("GROUP_ID")) error(403, "Only purchasing can approve orders");
```

Preserve the generated authentication and error hooks. In TanStack Start, keep the CSRF middleware in `src/start.ts`; the verified identity comes from `src/server.ts`. App SSO strips request cookies and response `Set-Cookie` headers, so apps cannot use their own server-side cookie sessions.

Run `pnpm check` before deployment. In TanStack Start, `pnpm types` regenerates route and Worker binding types after adding routes or changing configuration. Use `pnpm build` for production builds so browser and Worker errors share the deployment's build version; do not invoke Vite's build directly. JavaScript must be enabled to submit the TanStack example's note form.

Declare resources in `wrangler.jsonc`; deploys preserve resource IDs and names inside the app's fleet. Use `widefleet migrations list DB` and `widefleet migrations apply DB` for explicit app-schema migrations. See [D1 migrations](/guides/migrations) for SQL files and Drizzle configuration. Code rollback does not restore older database or file contents.

Starters enable `"compatibility_flags": ["nodejs_compat"]`. This exposes celld's partial Node API surface; see the [Node.js compatibility](/reference/runtime-compatibility#nodejs-compatibility) for supported imports and runtime limits.

Create a work branch and run `widefleet preview` from the app project to build and deploy an isolated preview. With source storage, the branch determines the preview's name and saved code. When source storage is disabled or unavailable, use `widefleet preview --name review` to choose a name. The CLI accepts the same `--config`, `--skip-build`, `--no-wait` and `--json` flags as `deploy`; `--app NAME_OR_UUID` selects another parent. See [previews](/reference/previews) for naming, TLS setup and isolated resources.

Use `widefleet rollback APP_UUID ARTIFACT_UUID` to restore retained code and `widefleet delete APP_UUID --yes` to remove an app and its published versions. See [app removal](/reference/runtime#app-removal) for the cleanup process and remaining native storage cells.

External requests need [network permissions](/guides/network). For IT-managed system access, use [app services](/guides/app-services). Apps can also declare [Workflows](/guides/workflows) with a compatible deployment agent and runtime.

Use [workload identity](/guides/workload-identity) to authenticate an app or service
to an external API with a short-lived token, without storing an API key in the app.

---
title: App development
description: Develop an independent app with identity, storage and platform integrations.
lastModified: 2026-12-04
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

Preserve the generated authentication and error hooks. In TanStack Start, keep the CSRF middleware in `src/start.ts`; the verified identity comes from `src/server.ts`. Apps can set cookies for their own host. Widefleet filters out company sign-in cookies.

## People and groups

Use the signed-in person's `id` to associate records with their account. The starters also expose `name`,
`picture`, `groups` and `email`. With Widefleet sign-in, `email` is `null` until
the member verifies their address.

To let people choose colleagues or teams, for example to assign a task,
use the `WIDEFLEET_DIRECTORY` binding in server code. Every app has it:

```ts
const { people } = await env.WIDEFLEET_DIRECTORY.searchPeople({ query: "Ali" });
const { groups } = await env.WIDEFLEET_DIRECTORY.searchGroups({ query: "Purch" });
```

Store a person's or group's `id`. `getPeople` and `getGroups` return current names
for stored IDs, and `getGroupMembers` lists a group's people. Each person also has
`jobTitle`, `department` and the [person fields](/guides/company-sign-in#connect-the-entra-directory)
your administrators add. Show `picture` in an `<img>`.

Check groups in server code for every protected action:

```ts
if (!locals.user.groups.includes("GROUP_ID")) error(403, "Only purchasing can approve orders");
```

`widefleet people search --json` and `widefleet groups search --json` show what
apps receive.

Run `pnpm check` before deployment. In TanStack Start, `pnpm types` regenerates route and Worker binding types after adding routes or changing configuration. Use `pnpm build` for production builds so browser and Worker errors share the deployment's build version; do not invoke Vite's build directly. JavaScript must be enabled to submit the TanStack example's note form.

Declare resources in `wrangler.jsonc`; deploys preserve resource IDs and names inside the app's fleet. Use `widefleet migrations list DB` and `widefleet migrations apply DB` for explicit app-schema migrations. See [D1 migrations](/guides/migrations) for SQL files and Drizzle configuration. Code rollback does not restore older database or file contents.

Apps with a compatibility date from `2026-08-04`, such as the starters, use Node.js built-ins such as `node:crypto` without extra configuration. See [Node.js compatibility](/reference/runtime-compatibility#nodejs-compatibility) for the supported APIs.

Create a work branch and run `widefleet preview` from the app project to build and deploy an isolated preview. With source storage, the branch determines the preview's name and saved code. When source storage is disabled or unavailable, use `widefleet preview --name review` to choose a name. The CLI accepts the same `--config`, `--no-wait` and `--json` flags as `deploy`; `--app NAME_OR_UUID` selects another parent. See [previews](/reference/previews) for naming, TLS setup and isolated resources.

Use `widefleet rollback APP_UUID ARTIFACT_UUID` to restore retained code and `widefleet delete APP_UUID --yes` to remove an app and its published versions. See [app removal](/reference/runtime#app-removal) for the cleanup process and remaining native storage cells.

External requests need [network permissions](/guides/network). For IT-managed system access, use [app services](/guides/app-services). Apps can also declare [Workflows](/guides/workflows) with a compatible deployment agent and runtime.

Use [workload identity](/guides/workload-identity) to authenticate an app or service
to an external API with a short-lived token, without storing an API key in the app.

---
title: Connect apps without sharing API keys
sidebar:
  label: Connect apps
description: Let one app call another, check the signed-in user's access and expose selected methods to AI assistants through MCP.
lastModified: 2026-12-30
---

Let an orders app check an inventory service without copying the inventory
API token into the orders app. In this example you deploy `inventory-api`,
connect it to a caller and check that the caller gets `{"configured":true}`.
The secret stays in the service.

Use two app projects in the same organization. You need permission to deploy
the service and manage the caller. People can also use published methods
through [MCP](/guides/mcp) with their own app access.

## Publish a service

In the inventory project, create `src/worker.ts`. This service needs no browser UI.

````ts
import { WorkerEntrypoint } from "cloudflare:workers";

type Environment = {
  WIDEFLEET_SECRETS: { get(name: string): Promise<string> };
};

export class Reader extends WorkerEntrypoint<Environment> {
  /**
   * Check whether this provider has an API token.
   * @returns An object with `configured` set to true for a non-empty token.
   * @throws If `API_TOKEN` has not been set.
   * @example
   * ```ts
   * const status = await env.INVENTORY.status();
   * ```
   */
  async status() {
    const token = await this.env.WIDEFLEET_SECRETS.get("API_TOKEN");
    return { configured: token.length > 0 };
  }
}
````

Configure `wrangler.jsonc`:

```jsonc
{
  "name": "inventory-api",
  "main": "src/worker.ts",
  "compatibility_date": "2026-12-01",
}
```

Deploy the app and set its secret. Widefleet finds the service from your exports.

```sh
widefleet deploy
widefleet secret put API_TOKEN --file /secure/path/api-token
widefleet services
```

The secret file contains only the value. Keep it outside the project. The secret
command also accepts redirected standard input. `widefleet services` now lists
`inventory-api` and its `Reader` entrypoint.

A service can run on its own or be part of a web app. Add a default export or static
assets to give it pages in the browser. To publish an HTTP API, export it as a named
`WorkerEntrypoint` or add a TSDoc comment to the default export. It then appears
under **App APIs** and in `widefleet services`.

## Document service methods

Add TSDoc comments to your exported `WorkerEntrypoint` classes and methods so
callers and agents can understand how to use the API. Widefleet publishes the
comments and TypeScript parameter and return types when you deploy the app.
The `status()` example above includes a return description and a usage example.

Start with a short description of what the method does. Add details as needed:

| Tag                         | What to describe                                      |
| --------------------------- | ----------------------------------------------------- |
| `@param name - Description` | What an argument means and which values are accepted. |
| `@returns`                  | What the caller receives.                             |
| `@throws`                   | When the call can fail.                               |
| `@example`                  | A call using the binding, in a fenced code block.     |
| `@remarks`                  | Additional usage requirements.                        |
| `@deprecated`               | What callers should use instead.                      |

Keep types in TypeScript signatures. You can also document interfaces and their
properties to explain the data your API accepts and returns.

After deploying, open the provider app's **API** tab to read its documentation. To
list the API's methods as JSON, run:

```sh
widefleet services describe inventory-api
```

To read selected methods with their parameter and return types, descriptions,
examples and the types they use, name the entrypoint and the methods:

```sh
widefleet services describe inventory-api --entrypoint Reader --method status
```

The command accepts an app slug or UUID and reads the active deployment. Redeploy
after editing comments; rolling back the app also restores its API documentation.

## Publish skills for agents

A skill teaches agents a task that uses several methods, such as which method to
call first and which fields to trust. Search returns matching skills next to the
methods, so agents can follow your steps from the start.

Add one folder per skill to the app's static assets, under
`static/.well-known/agent-skills/` in a SvelteKit app or
`public/.well-known/agent-skills/` in a TanStack Start app or a template:

```text
static/.well-known/agent-skills/
  find-stock/
    SKILL.md
```

Start `SKILL.md` with the folder's name and a description of when to use the skill.
Agents find it by the words of this description:

```md
---
name: find-stock
description: Find which warehouse has an item in stock and how many are reserved.
---

1. Call `Reader.findItems` with the item name or SKU.
2. Pick the item whose `sku` matches exactly; names repeat across suppliers.
3. Read `available`, not `onHand`: reserved units are already promised to orders.
```

Put longer details in other text files in the folder and link them from `SKILL.md`. An app can
publish 16 skills with 32 files each. Each file can hold 256 KiB, and all skills
together 1 MiB.

`widefleet deploy` checks the skills and publishes them with the app. Open the app's
**API** tab to see them, or run:

```sh
widefleet services describe inventory-api
```

Everyone who can open the app can use its skills through
[MCP](/guides/mcp#use-app-services).

## Connect a caller

An owner or collaborator of the caller connects it to an API whose app
[they can open](/reference/app-access). Administrators need that access too.
In the orders project, run the following commands. For a new project,
[create the app first](#activation-and-updates).

```sh
widefleet connect inventory-api --as INVENTORY --entrypoint Reader
widefleet connections
```

Use `--app CALLER` to select a caller by slug or UUID outside its project. The
target accepts an app slug or UUID, including unlisted apps. Leave out `--entrypoint`
to use the provider's default export.

In the UI, open the caller's **Connections** tab, choose **Browse app APIs** and
then **Connect** beside the provider. Select the API entrypoint, enter a binding
name and choose **Connect API**.

Generate the binding's types from the provider's API documentation:

```sh
widefleet services types inventory-api --entrypoint Reader --as INVENTORY --output src/inventory.d.ts
```

Add `--check` in CI to catch a provider change. Call the binding from server-side
app code:

```ts
import type { INVENTORY } from "./inventory.d.ts";

type Environment = { INVENTORY: INVENTORY };

export default {
  async fetch(_request: Request, env: Environment) {
    return Response.json(await env.INVENTORY.status());
  },
};
```

Deploy the caller and request its authenticated app URL. The response is
`{"configured":true}` and the token stays in the service. When the service calls an
external system, allow that address in its own [network permissions](/guides/network).

## User identity

When a person uses your app in the browser or through [MCP](/guides/mcp),
read their verified identity from `ctx.props.caller` in a handler or
`this.ctx.props.caller` in a service method. Apps calling each other through
RPC or `fetch()` pass that identity along.

`caller.id` identifies the person, with the same ID as on the app's pages and in
the directory. A call through another app's binding also carries that app in
`ctx.props.callerApp`, with its `id` and `origin`, for example to count usage per
app.

Always use this verified caller for permission checks, rather than a user ID from a
header or method argument. The identity from a request stays valid for five minutes
across all service calls in a chain.

A [fixed Workflow schedule](/guides/workflows#run-a-workflow-on-a-schedule) runs for
the app itself, so the service receives `caller: null`. For tasks that need a
person's connected account, use a
[personal schedule](/guides/workflows#give-each-person-their-own-schedule) or a
[Workflow the person starts](/guides/workflows#work-for-the-person-who-started-it).

Your app can also run its own OAuth flow with an external provider. Build the callback
URL from `env.WIDEFLEET_ORIGIN`, the app's public address, and check the OAuth state
and the signed-in person in the callback. Widefleet passes your app's cookies through
and keeps company sign-in cookies out of app code.

Find ready-made integrations in [App templates](/guides/app-templates), then
connect the deployed app using the same flow.

## Check access to a record

Suppose two reviewers can [open the expenses app](/reference/app-access).
A reviewer should be able to look up a claim by ID only if it is assigned to
them. Store the assigned reviewer's [ID](#user-identity) as `reviewer_id`. For a D1
binding named `DB` and a table `claims(id, reviewer_id, amount_cents)`, check
both IDs in the query.

```ts
import { WorkerEntrypoint } from "cloudflare:workers";

export class Claims extends WorkerEntrypoint<{ DB: D1Database }, WidefleetProps> {
  /** Return an expense assigned to the signed-in reviewer. */
  async getClaim(id: string) {
    const caller = this.ctx.props.caller;
    if (!caller) throw new Error("Sign in to view an expense");
    return this.env.DB.prepare(
      "SELECT id, amount_cents FROM claims WHERE id = ? AND reviewer_id = ?",
    )
      .bind(id, caller.id)
      .first<{ id: string; amount_cents: number }>();
  }
}
```

Use the same query when someone opens a claim by URL. For a claim assigned to
another reviewer, the method returns `null`, just as it would for an unknown ID.

## Ask the user before continuing

A service method can ask the person behind a call to confirm an action or fill in
a short form, then continue with the answer.

Return the question instead of a result. `requestState` holds values the method
needs again, such as text the person is about to approve:

```ts
import { WorkerEntrypoint } from "cloudflare:workers";

export class Offers extends WorkerEntrypoint<Cloudflare.Env, WidefleetProps<{ text: string }>> {
  async send(offerId: string) {
    const input = this.ctx.props.input;

    if (!input) {
      const text = await this.writeOffer(offerId);
      return {
        resultType: "input_required",
        inputRequests: {
          confirm: {
            message: `Send this offer?\n\n${text}`,
            requestedSchema: { type: "object", properties: { note: { type: "string" } } },
          },
        },
        requestState: { text },
      };
    }

    if (input.inputResponses["confirm"]?.action !== "accept") return { sent: false };
    await this.deliver(offerId, input.requestState.text);
    return { sent: true };
  }
}
```

The method is called again with the same arguments, and `ctx.props.input` holds
the answers and the `requestState` it returned:

- [MCP clients](/guides/mcp) show the question to the person and send the answers
  back on their own. The agent cannot answer in their place.
- When another app calls the method, Widefleet asks the person in their AI client
  or in a dialog on the calling app's open page. The calling app receives the
  result once they answered:

```ts
const result = await env.OFFERS.send(offerId);
```

Without an answer, the method is called with the questions cancelled
(`action: "cancel"`). A call from a
[Workflow a person started](/guides/workflows#work-for-the-person-who-started-it)
returns `{ status: "approval_required" }` instead, so the Workflow can ask again later.

Widefleet keeps `requestState` private to the service. Answers reach only the same
method with the same arguments, for the same caller, and accepted content matches
the requested form. Make the confirmed action idempotent, for example by recording
that the offer was sent, so a repeated answer has no second effect.

- A call asks up to 8 questions. Each form has up to 32 `string`, `number`,
  `integer` or `boolean` fields, the primitive subset of MCP form elicitation.
  Strings support `enum`, `format`, length limits and defaults.
- Questions take up to 16 KiB and `requestState` up to 8 KiB of JSON.

## Disconnect a caller

On the caller's **Connections** tab, expand a binding and choose **Disconnect**, or
use `widefleet disconnect INVENTORY --app CALLER` for a caller you manage.

## Activation and updates

Connections can be saved before the caller's first deployment. Create the caller
first, with `widefleet create SLUG --name NAME` using the `name` from its
`wrangler.jsonc`, then connect it. For a deployed caller, the CLI waits until the
connection is **active**. Check it at any time with `widefleet connections`. To retry a
failed change, expand the binding on the caller's **Connections** tab and choose
**Retry connection**, or repeat the `widefleet connect` command.

When you update the service, callers use the new version right away without a
redeploy. Rolling back an app's code keeps its connections and secrets. Set up
connections and secrets separately for each [preview](/reference/previews), for
example with a test service.

Connections run in one direction between apps of the same organization. Before you
remove an entrypoint or delete a service, disconnect its callers:

```sh
widefleet disconnect INVENTORY
widefleet connections
```

## Secrets

To replace the token, open the inventory app's **Secrets** tab or run the following in
its project.

```sh
widefleet secret put API_TOKEN --file /secure/path/api-token
widefleet secret list
```

To retire a secret, remove the code that uses it first. Then run `widefleet secret delete API_TOKEN` in the provider project.

App code reads a secret with `await env.WIDEFLEET_SECRETS.get(NAME)`. Saved values stay
private, and `widefleet secret list` shows each name and whether it is active. The new
value applies as soon as the command finishes, without a code change. Your app keeps
running with the previous value until then.

An app can have 128 variables and secrets, with up to 5,000 bytes per secret. Names
starting with `WIDEFLEET_` are reserved.

## Troubleshooting

RPC methods accept and return values such as objects, arrays, dates, maps, sets and
byte arrays. Use a `fetch()` handler for HTTP bodies.

| Symptom                                   | Check                                                                                                                                                                                                            |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INVENTORY` is missing                    | Run `widefleet connections` in the orders project. Check the binding name and activation state.                                                                                                                  |
| `Reader` is missing                       | Run `widefleet services` in the same organization. Check that the deployed inventory app exports `Reader`.                                                                                                       |
| The method fails                          | Check `API_TOKEN` on `inventory-api`. For HTTP failures, inspect `widefleet logs inventory-api --level error`.                                                                                                   |
| The service cannot reach its upstream API | Check [backend permissions](/guides/network) on the inventory app. On Cloudflare, check the [service execution budget](/reference/configuration#dynamic-worker-execution-limits) if the call exceeds its limits. |

### Missing API documentation

Redeploy the app to publish its API documentation. If documentation is still
missing, check the deploy command's warnings for missing source files or
documentation that is too large to publish.

For custom builds, enable source maps with embedded source content and keep each
map at the location referenced by the generated Worker's `sourceMappingURL`.
The supplied starters already preserve these maps. If parameter or return types
are incomplete, check the project's TypeScript configuration and installed
dependencies.

## API

All routes use normal OAuth authentication and the selected organization.

| Action                                           | Route                                                                                                 |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Discover available apps and entrypoints          | `GET /api/v1/app-services`                                                                            |
| Read an active API description                   | `GET /api/v1/app-services/{slugOrAppId}`                                                              |
| Inspect resources and active/desired connections | `GET /api/v1/apps/{appId}/connections`                                                                |
| Inspect grants                                   | `GET /api/v1/apps/{appId}/bindings`                                                                   |
| Grant one binding                                | `PUT /api/v1/apps/{appId}/bindings/{binding}` with `{ "app": "TARGET_UUID", "entrypoint": "Reader" }` |
| Revoke one binding                               | `DELETE /api/v1/apps/{appId}/bindings/{binding}`                                                      |
| List secret names and activation status          | `GET /api/v1/apps/{appId}/secrets`                                                                    |
| Set a secret                                     | `PUT /api/v1/apps/{appId}/secrets/{secret}` with `{ "value": "..." }`                                 |
| Delete a secret                                  | `DELETE /api/v1/apps/{appId}/secrets/{secret}`                                                        |

See the authenticated [OpenAPI document](/reference/api) for response schemas.

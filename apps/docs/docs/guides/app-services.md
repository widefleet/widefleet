---
title: Connect apps without sharing API keys
sidebar:
  label: Connect apps
description: Let one app call another, check the signed-in user's access and expose selected methods to AI assistants through MCP.
lastModified: 2026-12-28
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

Publish through the usual CLI. It runs the project's `build` script when
package.json defines one, bundles the source entry and discovers service
entrypoints from the module exports.
Classes declared in the standard `workflows` configuration remain Workflow entrypoints.

```sh
widefleet deploy
widefleet secret put API_TOKEN --file /secure/path/api-token
widefleet services
```

The secret file contains only the value. Keep it outside the project. The secret
command also accepts redirected standard input. `widefleet services` now lists
`inventory-api` and its `Reader` entrypoint; secret status should show matching
desired and applied revisions.

An app with only named service exports and no static assets has no browser launch
link and returns `404` for browser requests. Named service entrypoints still support
RPC and `fetch()`. A default export or configured static assets enables the app URL;
web apps can expose named service entrypoints alongside their browser UI.
**App APIs** and `widefleet services` list named entrypoints. They list a default export
when it has RPC methods or a TSDoc comment. A default export with only an undocumented
`fetch()` handler serves the app itself and is not listed; `widefleet connect` can still
bind it explicitly. To publish an HTTP API, describe it in a TSDoc comment on the default
export or export it as a named `WorkerEntrypoint`.
No Widefleet-specific properties belong in `wrangler.jsonc`.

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

## Connect a caller

An owner or collaborator of the caller connects it to any API in the organization.
Switch to the orders project. If you have not registered it yet, [create the caller first](#activation-and-updates). Then run the following commands.

```sh
widefleet connect inventory-api --as INVENTORY --entrypoint Reader
widefleet connections
```

Use `--app CALLER` to select a caller by slug or UUID outside its project. The
target accepts an app slug or UUID, including apps that the catalog does not list. Bindings default to the `default`
entrypoint; the provider must export a default Worker handler or `WorkerEntrypoint` class.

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
`{"configured":true}`; the caller receives the result, not `API_TOKEN`.
Use the provider's own [network permissions](/guides/network) for outbound
requests to an external system. Each app keeps its own D1, R2 and KV resources.

## User identity

When a person uses your app in the browser or through [MCP](/guides/mcp),
read their verified identity from `ctx.props.caller` in a handler or
`this.ctx.props.caller` in a service method. Apps calling each other through
RPC or `fetch()` pass that identity along.

`caller.id` identifies the person, with the same ID as on the app's pages and in
the directory. A call through another app's binding also carries that app in
`ctx.props.callerApp`, with its `id` and `origin`, for example to count usage per
app.

Use the verified caller for permission checks. A user ID supplied in a header
or method argument is just input. When a call has no verified
person, such as a [fixed Workflow schedule](/guides/workflows#run-a-workflow-on-a-schedule),
the service receives `caller: null`. Use a
[personal schedule](/guides/workflows#give-each-person-their-own-schedule) for
tasks that need a person's connected account.

Delegation lasts five minutes across all service calls in a chain. Start a new
authenticated request for later user actions.

Apps with a browser UI can manage provider OAuth on their own HTTPS URL.
`env.WIDEFLEET_ORIGIN` contains that canonical origin. App cookies are forwarded,
but company sign-in cookies are filtered. App responses can set only host-scoped
cookies and cannot overwrite company sign-in cookies. Keep OAuth state, callback
user checks and CSRF protection in the app. A `fetch()` call from another app
arrives without `Origin` and `Sec-Fetch-*` headers, so a check that a form's
`Origin` is the app's own accepts only forms the user sent from the app's pages.

Find ready-made integrations in [App templates](/guides/app-templates), then
connect the deployed app using the same flow.

## Check access to a record

Suppose two reviewers can [open the expenses app](/reference/app-access).
A reviewer should be able to look up a claim by ID only if it is assigned to
them. Store the assigned reviewer's [directory ID](/guides/app-services#user-identity) as `reviewer_id`. For a D1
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

Use the same query when someone opens a claim by URL. To test it, assign a
sample claim to one reviewer. As that person, open the claim and ask your AI
assistant to call `Claims.getClaim` with its ID. Both should show the same amount.
Repeat with a second reviewer who can open the app. The page should hide the
claim and the method should return `null`, just as it would for an unknown ID.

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
(`action: "cancel"`).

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
`wrangler.jsonc`, then connect it. For a deployed caller, the CLI waits for
activation unless `--no-wait` is set. **Saved**, **pending**,
**active** and **failed** describe grant activation independently of code updates.
Retry a failed change by submitting it again and inspect `widefleet connections`.
On the caller's **Connections** tab, expand the binding and choose
**Retry connection**, or repeat the original `widefleet connect` command.

Each new call resolves the provider's active app version. Calls already running
retain their selected code and secret snapshot. A caller does not need to be
redeployed after a provider update. Code rollback preserves current connection
grants and desired secrets. Previews start without inherited connections or secrets.

Widefleet rejects cross-organization grants and connection cycles. Disconnect
consumers and wait for activation before removing an entrypoint or deleting its app:

```sh
widefleet disconnect INVENTORY
widefleet connections
```

## Secrets

Open the inventory app’s **Secrets** tab or run the following in its project to replace the token and check activation.

```sh
widefleet secret put API_TOKEN --file /secure/path/api-token
widefleet secret list
```

To retire a secret, remove the code that uses it first. Then run `widefleet secret delete API_TOKEN` in the provider project.

You can inspect names and activation status while saved values stay private. Values contain
1–5000 UTF-8 bytes. Variables and secrets together have a limit of 128 entries;
`WIDEFLEET_` names are reserved. App code reads secrets asynchronously through
`env.WIDEFLEET_SECRETS.get(NAME)`. Missing secrets reject the read.

A secret edit triggers a normal deployment using the latest accepted code
selection, or waits for the first deployment if no artifact exists. Confirm
activation before relying on the new value. Failed changes leave the previous
serving snapshot intact; repeat the edit to retry.

`widefleet secret list` returns names and activation status immediately. Secret
changes wait for activation unless `--no-wait` is set and report known activation
failures with a nonzero exit status. Resumed workflows use the current secrets
while retaining their pinned code version.

## Runtime limits and troubleshooting

Use RPC for values such as arrays, dates, maps, sets and byte arrays. Use a
`fetch()` handler for HTTP bodies. Keep callbacks and live objects inside the app
that owns them.

Check the connection from the caller's project. Check the deployment and
logs on the service that handles the request.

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

---
name: Splitwise
description: Read and change Splitwise expenses, groups, friends and comments, with typed results.
secretHelp:
  SPLITWISE_CLIENT_ID: >-
    Open the app you [registered with Splitwise](https://secure.splitwise.com/apps) and copy its consumer key.
  SPLITWISE_CLIENT_SECRET: >-
    Use the consumer secret of the same app you [registered with Splitwise](https://secure.splitwise.com/apps).
---

Read and change Splitwise expenses, groups, friends and comments from your agents
and apps. Each person connects their own Splitwise account.

## Set up

1. [Register an app with Splitwise](https://secure.splitwise.com/apps) with
   `https://YOUR-APP-HOST/auth/callback/splitwise` as its callback URL. Registering
   needs an active Splitwise Pro subscription on the registering account; when it
   lapses, everyone loses access through the app until it is renewed.
2. Enter its consumer key and consumer secret as `SPLITWISE_CLIENT_ID` and
   `SPLITWISE_CLIENT_SECRET` and install the template.

Then open the app and connect your Splitwise account.

## Use it

Ask your agent, for example "Add 25 € for groceries to our flat's group, split
equally". To call it from your own app, connect it from the app's directory:

```sh
widefleet connect splitwise --as SPLITWISE
```

Each Splitwise operation is a method, such as `listExpenses`, `createExpense` and
`getGroup`. See [using a template
app](https://widefleet.com/docs/guides/app-templates#use-from-agents-and-apps) for
calls, approvals and results.

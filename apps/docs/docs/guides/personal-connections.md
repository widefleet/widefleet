---
title: Connect your accounts
description: Connect your own accounts, such as Gmail, GitHub or OneDrive, so apps work with them as you.
lastModified: 2026-12-04
---

**My connections** lists the services in your organization that work with your own
account, such as Gmail, GitHub or OneDrive. Connect an account once, and every app
that uses the service works with it as you.

## Connect an account

1. Open **My connections**.
2. Choose **Connect** beside a service and sign in with your account.

**My connections** then shows the connected account. Choose **Reconnect** to grant
new permissions or switch accounts, or **Disconnect account** to remove it.

A service appears here once an administrator [installs its template](/guides/app-templates).

## Use the CLI

```sh
widefleet my-connections list
widefleet my-connections connect APP_UUID
widefleet my-connections disconnect APP_UUID
```

`connect` prints a link to open in your browser.

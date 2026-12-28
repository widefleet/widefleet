---
title: Network permissions
description: Choose which HTTPS origins an app can reach from its backend and the browser.
lastModified: 2026-12-28
---

App owners and administrators choose which external services an app can reach.
Requests from the app's backend and from the browser have separate permissions.
D1, R2, KV and bundled assets work without one.

## Request origins from your app

List the origins your app needs in `widefleet.jsonc` beside `wrangler.jsonc`:

```jsonc
{
  "network": {
    "backend": ["https://api.example.com"],
    "browser": ["https://assets.example.com"],
  },
}
```

This file requests access. The app owner or an administrator reviews the
origins under **Connections → Network permissions**. Use **Add origin** to
allow a destination directly. You can also grant access from the CLI.

## CLI

From the app project, sign in with `network:manage` and inspect the current
permissions. Include the usual platform scopes because `--scope` replaces
the defaults.

```sh
widefleet login --scope platform:read platform:write network:manage
widefleet network
```

Allow an API on the backend and an image host in the browser:

```sh
widefleet network allow https://api.example.com
widefleet network allow https://assets.example.com --browser
widefleet network
```

The change applies once it is `active`. If the app has not been deployed,
`saved` means the rules will apply at first deployment.

To remove a destination, use `widefleet network deny https://api.example.com`.
Include `--browser` when removing a browser grant. Both commands accept
multiple origins and leave other grants unchanged.

For another app, use `widefleet network show --app inventory` or select a
configuration with `--config PATH`. Changes wait for activation unless you
pass `--no-wait`. Check `widefleet network --json` for `pending` or `failed`
and the reported reason. After correcting a failure, repeat the change.
For automation, supply `PLATFORM_ACCESS_TOKEN` with `platform:read` to inspect
the policy and `network:manage` to change it as an owner or administrator.

## Destinations

Enter an exact HTTPS origin such as `https://api.example.com` or `https://erp.example.com:8443`. Leave out paths, credentials, wildcards and trailing slashes.

**Backend requests.** Widefleet also checks redirects and removes credentials when a redirect leads to another origin. If a request returns `403`, allow the destination and any origins it redirects to. For uploads over 1 MiB, use the final URL directly.

**Browser requests.** A browser grant allows connections, scripts, styles, images, fonts, media and forms from that origin. When only the server calls the API, backend access is enough. Reload open pages to apply a change.

## Activation and API

`GET /api/v1/apps/{appId}/network` reads the policy and activation state. `PATCH` makes an atomic incremental change:

```json
{
  "target": "backend",
  "action": "allow",
  "origins": ["https://api.example.com"]
}
```

Use `target: "browser"` to edit browser permissions and `action: "deny"` to remove origins. Each change applies only to the listed origins.

New requests use the updated rules as soon as the change is active. Until then, the previous rules apply. Rolling back app code keeps the current network permissions. Set permissions separately for each preview, for example to use a test API.

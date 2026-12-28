---
title: Network permissions
description: Choose which HTTPS origins an app can reach from its backend and the browser.
lastModified: 2026-12-28
---

App owners and administrators choose which external services an app can reach.
For example, an orders app can look up a shipment on the server and display a
product image in the browser. Grant each destination only where the app uses it.

| What the app needs                                | Permission                            |
| ------------------------------------------------- | ------------------------------------- |
| Fetch an order from an external API on the server | Backend access to the API origin      |
| Load images directly in the browser               | Browser access to the image host      |
| Read D1, R2, KV or bundled assets                 | No external network permission needed |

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

For the order lookup above, allow the API on the backend. Grant the image
host separately in the browser.

```sh
widefleet network allow https://api.example.com
widefleet network allow https://assets.example.com --browser
widefleet network
```

Check for `active`, reload the page and open an order. Verify the order
details and the product image separately. If the app has not been deployed,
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

## Destinations and enforcement

Enter an exact HTTPS origin such as `https://api.example.com` or `https://erp.example.com:8443`. Leave out paths, credentials, wildcards and trailing slashes.

**Backend requests.** Widefleet checks each redirect. If a request returns `403`, check the destination and any redirect origins against the backend list. Credentials are stripped when the origin changes. For uploads over 1 MiB, use the final URL directly to avoid replaying the upload on a redirect.

**Browser requests.** A browser grant allows connections, scripts, styles, images, fonts, media and forms from that origin. Grant backend access alone when only the server calls the API. Reload open pages to apply a changed browser policy.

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

Once a change is active, new requests use the updated rules. If activation fails, the previous rules stay in effect. Rolling back app code preserves network permissions. Set permissions separately for each preview.

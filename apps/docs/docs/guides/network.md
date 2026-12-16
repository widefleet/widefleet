---
title: Network permissions
description: Choose which HTTPS origins an app can reach from its backend and the browser.
lastModified: 2026-12-16
---

Grant access where the request starts. For example, if your server looks up an
order, allow the API origin on the backend. If the browser loads product images
directly, allow the image host in the browser. D1, R2, KV and static assets
work without external permissions.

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

The app's owner or an administrator allows them on the app's **Connections** tab
under **Network permissions**, where **Add origin** allows further ones.

## CLI

Use one ordinary login with the scopes needed by your work:

```sh
widefleet login --scope platform:read platform:write network:manage
widefleet network
widefleet network allow https://api.example.com
widefleet network deny https://api.example.com
widefleet network allow https://assets.example.com --browser
widefleet network show --app inventory
```

Select an existing app using `name` from the current `wrangler.jsonc`, or an explicit `--app NAME`. `--config PATH` selects another project file. Without `--scope`, login requests `platform:read platform:write`; explicit scopes replace that default and can be repeated or comma-separated. Identity and refresh scopes are added automatically. The approval page shows the requested scopes. API access requires the signed-in user's current app permissions.

`allow` and `deny` accept multiple origins and update the selected entries. Repeating an already applied change has no effect. Backend and browser permissions are independent: `--browser` changes the browser list, otherwise the backend list is selected.

Changes wait for activation by default. `--no-wait` returns after saving. `widefleet network` shows `saved` before the first deployment, `pending` during activation, `active` after acknowledgment, or `failed` with the reason. A failed activation returns a nonzero exit status; repeating the change retries it. If another change supersedes a waiting command, it stops with an explicit message. `--json` returns the full state; redirected output is JSON by default. Automation can use the same API token via `PLATFORM_ACCESS_TOKEN`.

Only the app owner or an administrator may change network permissions. A token additionally needs `network:manage`; reading requires `platform:read`. These scopes can coexist with deployment permissions in one token.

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

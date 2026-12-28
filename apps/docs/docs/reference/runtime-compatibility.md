---
title: Runtime compatibility
description: Supported app bindings, service entrypoints and scheduling on self-hosted Widefleet.
lastModified: 2026-12-28
---

Self-hosted Widefleet runs apps on `workerd`. The [app configuration](/reference/configuration)
defines the Worker entry point, static assets, D1, R2 and KV bindings.

## Widefleet implementation limits

- Use [Workflows](/guides/workflows#run-a-workflow-on-a-schedule) for scheduled
  jobs on self-hosted installations. Declare schedules in `workflows[].schedules`.
- The CLI does not accept `queues` or `durable_objects` bindings in `wrangler.jsonc`.
- [App services](/guides/app-services) expose Worker entrypoints. Service calls
  transfer values. Use `fetch()` for HTTP bodies. Callbacks, returned RPC objects
  and custom RPC streams are outside the common contract.
- Cloudflare installations support [CPU and subrequest budgets](/reference/configuration#dynamic-worker-execution-limits)
  for Dynamic Workers.

## Browser isolation comparison

The following observations refer to the Cloudflare OS gadget interface at commit
`9c2b76a067e9b34013de78f82a2dc9c4c627d763`.

| Area                | Cloudflare OS gadget                                                                      | Widefleet                                           |
| ------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Embedding           | `srcDoc` in an iframe without `allow-same-origin`                                         | Separate app URL without an iframe                  |
| Browser connections | `connect-src 'none'`; backend calls use Cap'n Web RPC through `postMessage` to the parent | Own origin and explicit `browser` origins           |
| Images              | `data:` only                                                                              | Own origin, `data:`, `blob:` and `browser` origins  |
| Fonts               | No dedicated grant; `default-src 'none'` applies                                          | Own origin, `data:` and `browser` origins           |
| JavaScript/CSS      | Embedded or `data:`; inline code allowed                                                  | Own origin, inline code and granted browser origins |

The Cloudflare OS iframe allows popups to leave its sandbox.
Widefleet uses one browser-origin list for connections and resources, separate from
backend grants. The trusted loader enforces this policy on app responses.
See [network permissions and limits](/guides/network).

Sources: [gadget CSP](https://github.com/cloudflare/cloudflare-os/blob/9c2b76a067e9b34013de78f82a2dc9c4c627d763/packages/workshop-frontend/src/GadgetUI.tsx#L105),
[iframe](https://github.com/cloudflare/cloudflare-os/blob/9c2b76a067e9b34013de78f82a2dc9c4c627d763/packages/workshop-frontend/src/GadgetUI.tsx#L507),
[sandbox model](https://github.com/cloudflare/cloudflare-os/blob/9c2b76a067e9b34013de78f82a2dc9c4c627d763/README.md#security).

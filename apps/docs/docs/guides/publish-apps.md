---
title: Publish an app on GitHub
description: Let other organizations install your app from its GitHub repository with one click.
lastModified: 2026-12-26
---

Share an app you built by publishing its code on GitHub. Your README links to an
install page, and anyone with a Widefleet organization gets their own copy of the
app, with its own data and settings.

You need a public GitHub repository with an app that builds with `pnpm build` and
lists `wrangler` in its `devDependencies`.

## Describe the app

Add a `template.md` next to `wrangler.jsonc`. The install page shows its name, its
description and the text below as setup steps:

```md
---
name: Lunch orders
description: Collects lunch orders for the team.
secretHelp:
  MENU_API_KEY: Create a key in your [menu account](https://menu.example.com/keys).
---

## Set up

Open `https://YOUR-APP-HOST` and add today's menu.
```

- `YOUR-APP-HOST` becomes the address of the installed app.
- `secretHelp` explains the secrets that `secrets.required` lists in
  `wrangler.jsonc`. The install page asks for their values.
- The page also names the services the app
  [connects to](/guides/network) according to `widefleet.jsonc`.

Keep keys, personal data and other values of your own organization out of the
repository.

## Release a build

Add this workflow as `.github/workflows/release.yml`. It builds the app for every
version tag and attaches the build to a GitHub release:

```yaml
name: Release
on:
  push:
    tags: ["v*"]
permissions:
  contents: write
jobs:
  release:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v6
        with:
          node-version: 24
      - run: pnpm install --frozen-lockfile
      - run: pnpm build
      - run: pnpm exec wrangler deploy --dry-run --config wrangler.jsonc --outdir dist-worker
      - run: tar -czf widefleet.tar.gz dist-worker build/public
      - run: gh release create "$GITHUB_REF_NAME" widefleet.tar.gz --generate-notes
        env:
          GH_TOKEN: ${{ github.token }}
```

Replace `build/public` with the `assets.directory` from your `wrangler.jsonc`, or
leave it out for an app without static assets. The source and the build can
unpack to 32 MiB together. Then push a tag:

```sh
git tag v1.0.0
git push origin v1.0.0
```

The release appears with `widefleet.tar.gz` attached once the workflow finishes.

## Link to the install page

Add the link to your README, with your GitHub account and repository:

```md
[Install on Widefleet](https://app.widefleet.com/install/github/OWNER/REPOSITORY)
```

Open the link yourself to check the page. It opens in your organization, or asks
which one to use. **Install** deploys the latest release. If something is missing
in the repository or its release, the page names it.

People with their own Widefleet installation use its address instead of
`app.widefleet.com`, or the CLI:

```sh
widefleet catalog templates install github/OWNER/REPOSITORY
```

## Release a new version

Push another tag. New installs use the latest release. Installed apps keep the
version they have, and their owners can [change the source](/guides/app-templates#customize-a-template)
of their copy.

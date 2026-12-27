<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/docs/public/favicon-dark.svg">
  <img src="apps/docs/public/favicon.svg" alt="Widefleet" width="96" height="96">
</picture>

# Widefleet

**Open-source platform for internal tools your team builds with ChatGPT, Claude, Copilot or a coding agent.**

The AI writes the tool and deploys it to Widefleet. Every tool gets company sign-in, access groups, its own database and file storage, logs and rollback. MIT-licensed with every feature included, SSO too.

[Try it locally](#try-it-locally) · [Deploy your first app](#deploy-your-first-app) · [Self-host](https://widefleet.com/docs/self-hosting/installation) · [Documentation](https://widefleet.com/docs)

[![Deploy to AWS](.github/assets/deploy-aws.svg)](https://eu-north-1.console.aws.amazon.com/cloudformation/home?region=eu-north-1#/stacks/create/review?stackName=Widefleet&templateURL=https%3A%2F%2Fs3.eu-north-1.amazonaws.com%2Fwidefleet-releases-templates-xtvqemg0gmim%2Fcloudformation%2Fv0.10.0%2Fwidefleet-aws.yaml)
[![Deploy to Azure](.github/assets/deploy-azure.svg)](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2Fwidefleet%2Fwidefleet%2Fv0.10.0%2Finfra%2Fcloud%2Fazure%2Fazuredeploy.json)
[![Deploy to Google Cloud](.github/assets/deploy-google-cloud.svg)](https://shell.cloud.google.com/cloudshell/editor?cloudshell_image=europe-west3-docker.pkg.dev%2Fwidefleet-cloud%2Fwidefleet-shell-probe%2Finstaller%3Av0.10.0)

Your cloud provider bills you for the resources you create.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/apps-dark.png">
  <img src=".github/assets/apps-light.png" alt="Widefleet management showing apps, deployment status and an isolated preview">
</picture>

_The management workspace with synthetic example apps._

## What you can do

- **Build with your own tools.** Connect ChatGPT, Claude or Microsoft 365 Copilot through [MCP](https://widefleet.com/docs/guides/mcp), or start with SvelteKit by default or TanStack Start for React, edit the independent project with your coding agent and deploy through the [CLI](https://widefleet.com/docs/getting-started/installation).
- **Give colleagues access.** Use company SSO, manage [app access groups](https://widefleet.com/docs/reference/app-access) and make apps discoverable in the shared catalog.
- **Keep app data together.** Declare databases, file storage and key-value bindings. [Configure app storage](https://widefleet.com/docs/reference/configuration#resources).
- **Control system access.** Grant specific external destinations through [network permissions](https://widefleet.com/docs/guides/network) and expose IT-managed services through [app services](https://widefleet.com/docs/guides/app-services).
- **Run background work.** Use durable [Workflows](https://widefleet.com/docs/guides/workflows), including schedules, retries and waits for events.
- **Operate your apps.** Publish [previews](https://widefleet.com/docs/reference/previews), inspect deployment history, roll back code and query [app logs](https://widefleet.com/docs/self-hosting/runtime-logs) from the CLI.

## Try it locally

Use **Linux x86-64**, **Docker Engine 29.8.1**, Docker Compose **2.20.0 or newer**, Bash, Git and an internet connection. Rootless Docker is supported. Keep ports `25450`, `25452` and `25453` available. No local Node.js, pnpm, Rust, company identity provider or DNS setup is needed.

```sh
git clone https://github.com/widefleet/widefleet.git
cd widefleet
./dev up
```

1. Open **http://localhost:25450**, choose **Sign in with Microsoft** and select **admin@example.test** in the local identity provider.
2. Open **Team Notes** from management and sign in with the same account.
3. Add a note and a photo to try the app's database and private file storage.

On the first visit, accept the local self-signed certificate exception for **https://auth.apps.localhost:25453** and **https://team-notes.apps.localhost:25453**. These hosts resolve to your machine; the demo does not install a system certificate.

```sh
./dev down # Stop the demo and keep its data; run ./dev up to resume
```

The demo uses synthetic identities and local-only credentials. `./dev deploy` rebuilds the example, `./dev logs` shows its logs and `./dev reset --yes` removes all demo data. For a company installation, follow [self-hosting](https://widefleet.com/docs/self-hosting/installation).

## Deploy your first app

For an existing Widefleet installation, [install the CLI](https://widefleet.com/docs/getting-started/installation), Node.js 22.18 or newer and pnpm 10.34.5 or newer. Create your app outside the platform checkout:

```sh
widefleet init my-app
cd my-app
pnpm install --frozen-lockfile
pnpm check
widefleet login
widefleet deploy
```

The CLI uses your company's configuration or asks for your work email or company domain. Approve the device code in your browser; the CLI remembers the installation. `widefleet deploy` builds locally, creates the app on its first deployment and prints its URL after activation. Later deployments update the same app.

Use `pnpm dev` to develop locally with your coding agent. Run `widefleet preview` to publish an isolated preview, then `widefleet deploy` when ready. See the [app development guide](https://widefleet.com/docs/guides/app-development) for identity, data bindings and migrations.

## How it works

```mermaid
flowchart LR
    Project["Your app project"] -->|"CLI: build and upload"| Management["Management UI and API"]
    Runtime["App runtime"] -->|"Fetch deployment jobs"| Management
    Team["Your team"] -->|"Company SSO"| Runtime
    Runtime --> Data["App databases and files"]
    Runtime --> Systems["Approved systems and app services"]
```

Use the management UI, CLI or API to deploy apps and manage access. Each app and preview runs in its own Worker with its own data. Your team signs in with a company account and uses the app directly through the runtime. See the [architecture principles](ARCHITECTURE.md).

## Self-hosting

Start on one Linux server with [Docker Compose](https://widefleet.com/docs/self-hosting/installation) or use [Kubernetes](https://widefleet.com/docs/self-hosting/kubernetes) to spread app traffic across nodes. You can [connect your own PostgreSQL database and object storage](https://widefleet.com/docs/self-hosting/external-services).

## Documentation

The [documentation website](https://widefleet.com/docs) is the home for app creators and installation operators. Repository documentation covers contributing to Widefleet itself:

| Task                            | Guide                                                                                                                                                                                                                                                                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build and deploy apps           | [CLI and app development](https://widefleet.com/docs/getting-started/installation), [previews](https://widefleet.com/docs/reference/previews), [migrations](https://widefleet.com/docs/guides/migrations), [Workflows](https://widefleet.com/docs/guides/workflows)                                              |
| Control access and integrations | [App access](https://widefleet.com/docs/reference/app-access), [network permissions](https://widefleet.com/docs/guides/network), [app services](https://widefleet.com/docs/guides/app-services)                                                                                                                  |
| Install and operate Widefleet   | [Self-hosting](https://widefleet.com/docs/self-hosting), [storage](https://widefleet.com/docs/self-hosting/storage), [Compose updates](https://widefleet.com/docs/self-hosting/installation#versions-and-updates), [Kubernetes operations](https://widefleet.com/docs/self-hosting/kubernetes#scale-and-operate) |
| Inspect app logs                | [App logs](https://widefleet.com/docs/self-hosting/runtime-logs)                                                                                                                                                                                                                                                 |
| Understand the platform         | [App configuration](https://widefleet.com/docs/reference/configuration), [API and uploads](https://widefleet.com/docs/reference/api)                                                                                                                                                                             |
| Work on this repository         | [Architecture principles](ARCHITECTURE.md), [contributor rules](AGENTS.md)                                                                                                                                                                                                                                       |

## Contributing and support

Use [GitHub Issues](https://github.com/widefleet/widefleet/issues) for bugs, questions and feature requests. Include the relevant version and a minimal reproduction with synthetic data.

## License

All Widefleet functionality is available under the [MIT license](LICENSE),
including the platform, CLI and app starter. Third-party components retain their
own licenses and notices.

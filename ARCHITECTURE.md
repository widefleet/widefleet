# Architecture

These principles apply to every deployment and every implementation of Widefleet. Changing one is a product decision, not a refactor.

## The control plane and the runtime are independent

Published apps, MCP and sign-in through a company identity provider keep working while the control plane is down. The runtime never needs the control plane to serve a request.

The control plane never calls into a runtime either. A runtime fetches its jobs from the control plane, so it can run in a network the control plane cannot reach. An unavailable runtime affects only management actions for that runtime.

## Three deployment models

- **Self-hosted:** a company runs the control plane and its runtimes.
- **Cloud:** Widefleet runs the control plane and the runtimes for many organizations in one installation.
- **Hybrid:** Widefleet runs the control plane; the company runs its runtimes.

An organization's apps run in one place only. In hybrid, customer values such as app secrets stay in the company's runtime, so a leak of the control plane's database or backups exposes none of them.

## Every deployment model behaves the same

A feature works the same in each model. Differences exist only where a runtime technically cannot do otherwise.

## Apps are standard Cloudflare Workers

An app is a Worker with standard Wrangler configuration. Widefleet adds no framework or adapter of its own; any framework that runs on Workers runs on Widefleet.

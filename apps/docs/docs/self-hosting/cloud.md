---
title: Install Widefleet in your cloud account
description: Compare the AWS, Azure and Google Cloud installers, including domain requirements, costs, data storage and who can open your apps.
sidebar:
  label: Compare cloud installers
lastModified: 2026-12-28
---

Choose the provider where you want to run Widefleet. The installer provisions a new Kubernetes cluster, private PostgreSQL database, object storage and HTTPS endpoints in your account. You can deploy multiple apps without creating a cluster for each one.

Already have a cluster? [Install with Helm](/self-hosting/kubernetes) to use your own networking and data services.

## Which provider should I choose?

| Installation                               | What you need before you start                                                                      | What the installer creates                          |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| [AWS](/self-hosting/aws)                   | A public Route 53 zone in the same AWS account                                                      | EKS Auto Mode, RDS for PostgreSQL and S3            |
| [Azure](/self-hosting/azure)               | A subscription with AKS Default Domain enabled. You can evaluate Widefleet without buying a domain. | AKS, Azure Database for PostgreSQL and Blob Storage |
| [Google Cloud](/self-hosting/google-cloud) | A project with billing, a public Cloud DNS zone and permission to manage IAM                        | GKE Autopilot, Cloud SQL and Cloud Storage          |

Use AWS or Google Cloud for a domain you own. The Azure template uses a [preview feature](https://learn.microsoft.com/en-us/azure/aks/app-routing-default-domain). For production on Azure, use Helm with your own domain and certificate.

## Who can reach the installation?

The cloud installers expose management and app addresses over the public internet. The database uses private networking. For a private network, install with Helm behind an internal ingress controller.

Give Widefleet a dedicated set of hostnames. For example, on AWS or Google Cloud your team could manage apps at `apps.example.com` and open a notes app at `notes.apps.example.com`. Keep unrelated services off the wildcard domain.

Cloud permissions control who can create and administer infrastructure. [Company sign-in](/guides/company-sign-in) and [app access rules](/guides/applications#choose-who-can-open-it) control who can use an app.

## What will I pay for?

Your provider starts billing as it creates resources. Budget for the cluster and compute, PostgreSQL, disks, object storage, load balancing, outbound networking and backups. Some resources incur charges even when no one uses an app or a deployment fails.

Each provider guide lists the starting configuration for [Widefleet v0.10.0](https://github.com/widefleet/widefleet/releases/tag/v0.10.0) and links to the provider's calculator. Choose the target region before estimating costs.

## Can apps stay online during an update?

The cloud installers use the Widefleet Helm chart with two runtime replicas. During a rolling update, Kubernetes starts a replacement before retiring a runtime pod. Leave room for one extra pod. The control plane and builder each run as a single pod, so a restart can interrupt sign-in or new deployments. See [scaling and updates](/self-hosting/kubernetes#scale-and-operate).

## How do I verify the installation?

1. **Claim the first owner account.** Open the private setup link from your deployment and select **Create passkey**. Save the passkey on a device you control. The link can be used once and stays valid until claimed. Anyone who obtains it first can become the owner.
2. **Check sign-in.** Bookmark the management address without the setup token. Open it in a new browser session and sign in with your passkey.
3. **Publish a test app.** On **Home**, [connect your AI assistant](/guides/mcp#connect-your-client) and ask it to build a notes app that saves notes and photos. Or [deploy the starter app with the CLI](/self-hosting/installation#deploy-your-first-app). Open the app, save a note with a photo and reload. Both should still be there.
4. **Check access.** Connect [company sign-in](/guides/company-sign-in) and [grant app access](/guides/applications#choose-who-can-open-it) to a test group. Verify that a member can open it and that someone outside the group cannot.

Before inviting more people, [configure team access](/self-hosting/company-setup) and [back up the installation](/self-hosting/kubernetes#back-up-your-installation). Include the cloud deployment configuration and version so you can recreate the infrastructure.

---
title: Install Widefleet in your cloud account
description: Compare the AWS, Azure and Google Cloud installers, including domain requirements, costs, data storage and who can open your apps.
sidebar:
  label: Compare cloud installers
lastModified: 2026-12-28
---

Each installer creates a new Kubernetes cluster, a private PostgreSQL database, object storage and HTTPS endpoints in your cloud account. One cluster serves all your team's apps. See [how Widefleet uses these services](/self-hosting#architecture).

If you already operate a cluster or need private app addresses, [install with Helm](/self-hosting/kubernetes) and configure your own ingress.

The first owner signs in with a passkey. For team access, you will need a company identity provider, access to its admin console and permission to add a DNS record for your email domain.

## Compare installers

| Provider                                   | Where you start                           | Account and domain                                                                                   | Infrastructure                                      |
| ------------------------------------------ | ----------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| [AWS](/self-hosting/aws)                   | AWS CloudFormation                        | Choose a hostname in a public Route 53 zone in the same account.                                     | EKS Auto Mode, RDS for PostgreSQL and S3            |
| [Azure](/self-hosting/azure)               | Azure portal                              | Enable AKS Default Domain for an `aksapp.io` address.                                                | AKS, Azure Database for PostgreSQL and Blob Storage |
| [Google Cloud](/self-hosting/google-cloud) | Widefleet installer in Google Cloud Shell | Use a billed project with IAM permissions and a public Cloud DNS zone. The address is `apps.<zone>`. | GKE Autopilot, Cloud SQL and Cloud Storage          |

The Azure template is for evaluation because [AKS Default Domain is in preview](https://learn.microsoft.com/en-us/azure/aks/app-routing-default-domain). For production on AKS, [use Helm with your own domain](/self-hosting/kubernetes#use-azure-workload-identity-on-aks).

## Network access

The cloud installers expose management and app addresses over the public internet. PostgreSQL uses private networking.

Give Widefleet a dedicated set of hostnames. For example, on AWS or Google Cloud your team could manage apps at `apps.example.com` and open a notes app at `notes.apps.example.com`. Keep unrelated services off the wildcard domain.

Cloud permissions control who can create and administer infrastructure. [Company sign-in](/guides/company-sign-in) and [app access rules](/guides/applications#choose-who-can-open-it) control who can use an app.

## Estimate costs

Your provider starts billing as it creates resources. Budget for the cluster and compute, PostgreSQL, disks, object storage, load balancing, outbound networking and backups. Some resources incur charges even when no one uses an app or a deployment fails.

Each provider guide lists the starting configuration for [Widefleet v0.10.0](https://github.com/widefleet/widefleet/releases/tag/v0.10.0) and links to the provider's calculator. Choose the target region before estimating costs.

## Availability and upgrades

The installers run two copies of the app runtime. Each installation has a single control plane pod and a single PostgreSQL instance. The templates do not configure database failover. See [what stays available during a control plane restart](/self-hosting/kubernetes#control-plane-restarts).

Keep the deployment inputs and release version with your backups. The installers supply their own Helm settings for storage, networking and identity. Manage changes through the original CloudFormation stack, Azure template or Infrastructure Manager deployment. Applying the standalone Helm example would replace those settings.

## Finish setup

1. **Claim the owner account.** Open the private setup link from your deployment and choose **Create passkey**. Anyone with the link can claim the account until you register the passkey. If you cancel, reopen the link.
2. **Check sign-in.** Open the management address in a new browser session and sign in with the passkey. Bookmark the management address. The setup link works only once.
3. **Verify the runtime and storage.** [Deploy the starter app and check that it saves a note and photo](/self-hosting/kubernetes#verify-the-first-deployment). Use your management address for CLI sign-in.
4. **Connect your team.** [Set up company sign-in](/guides/company-sign-in) and verify access with a second account.

Before using the installation for work, [back up the cluster's data and keys](/self-hosting/kubernetes#back-up-your-installation). If you lose your only passkey, follow [administrator recovery](/self-hosting/kubernetes#recover-an-administrator-passkey).

---
title: Install Widefleet in your cloud account
description: Compare the AWS, Azure and Google Cloud installers, including domain requirements, data storage and who can open your apps.
sidebar:
  label: Compare cloud installers
lastModified: 2026-12-28
---

Choose a provider to run Widefleet in your cloud account. The installer sets up Kubernetes, private PostgreSQL, object storage and HTTPS for your team's apps.

Already have a cluster or need private app addresses? [Use Helm with your own ingress](/self-hosting/kubernetes).

## Compare installers

| Provider                                   | Start in       | Address                                                       | Services                                            |
| ------------------------------------------ | -------------- | ------------------------------------------------------------- | --------------------------------------------------- |
| [AWS](/self-hosting/aws)                   | CloudFormation | Choose a hostname in a public Route 53 zone in your account.  | EKS Auto Mode, RDS and S3                           |
| [Azure](/self-hosting/azure)               | Azure portal   | Enable AKS Default Domain to get an `aksapp.io` address.      | AKS, Azure Database for PostgreSQL and Blob Storage |
| [Google Cloud](/self-hosting/google-cloud) | Cloud Shell    | Use `apps.<zone>` in a public Cloud DNS zone in your project. | GKE Autopilot, Cloud SQL and Cloud Storage          |

Azure's [AKS Default Domain](https://learn.microsoft.com/en-us/azure/aks/app-routing-default-domain) lets you evaluate Widefleet without registering a domain. For production on AKS, [use Helm with your own domain](/self-hosting/kubernetes#prepare-the-cluster).

## Network access

The installers create public HTTPS addresses for management and apps. PostgreSQL uses private networking. [Company sign-in](/guides/company-sign-in) and [app access rules](/guides/applications#choose-who-can-open-it) determine who can open an app.

For example, on AWS or Google Cloud you can manage Widefleet at `apps.example.com` and open a notes app at `notes.apps.example.com`. Reserve the wildcard `*.apps.example.com` for Widefleet.

## Finish setup

1. **Create your passkey.** Open the setup link from your deployment and select **Create passkey**. Keep this one-time link private because it grants ownership.
2. **Check sign-in.** Bookmark the management address. Open it in a new browser session and sign in with your passkey.
3. **Deploy a notes app.** [Connect your AI assistant](/guides/mcp#connect-your-client) and ask it to “Build and deploy a notes app where I can attach a photo to each note.” You can also [deploy the starter with the CLI](/self-hosting/kubernetes#verify-the-first-deployment).
4. **Verify storage.** Save a note with a photo and reload the app. Both should reappear.
5. **Connect your team.** [Set up company sign-in](/guides/company-sign-in) and test with a second account. You need access to your identity provider's admin console and DNS for your email domain.

## Availability and upgrades

Two runtime replicas serve your apps during rolling updates. Each installer provisions one control plane and one PostgreSQL instance without automatic database failover. See [how control plane restarts affect sign-in](/self-hosting/kubernetes#control-plane-restarts).

Manage changes through the original CloudFormation stack, Azure template or Infrastructure Manager deployment to preserve the provider's storage, networking and identity settings. Keep the deployment inputs and version with your [backups](/self-hosting/kubernetes#back-up-your-installation).

If you lose your only passkey, follow [administrator recovery](/self-hosting/kubernetes#recover-an-administrator-passkey).

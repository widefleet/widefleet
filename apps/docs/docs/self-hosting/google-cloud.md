---
title: Deploy Widefleet on Google Cloud
description: Use the browser installer in Cloud Shell to configure a GKE Autopilot deployment. Review IAM changes, set up the first owner and remove a test installation.
sidebar:
  label: Google Cloud
lastModified: 2026-12-28
---

Install Widefleet from a browser form in Google Cloud Shell. Choose your project and region, review permissions and let the installer create the service accounts for you.

<div class="cloud-launch" data-provider="google-cloud">

[Install on Google Cloud](https://shell.cloud.google.com/cloudshell/editor?cloudshell_image=europe-west3-docker.pkg.dev%2Fwidefleet-cloud%2Fwidefleet-shell-probe%2Finstaller%3Av0.10.3)
[Review the installer](https://github.com/widefleet/widefleet/tree/v0.10.3/infra/cloud/gcp-installer)
[Review Terraform configuration](https://github.com/widefleet/widefleet/tree/v0.10.3/infra/cloud/gcp)

</div>

## Prepare a project and domain

Use a dedicated project with billing enabled. Sign in with an account that can enable APIs, create Infrastructure Manager deployments, manage service accounts and custom roles, and update project IAM policies. Restrict access to Terraform state and Kubernetes Secrets. They contain the private owner setup link.

Create a [public Cloud DNS zone](https://console.cloud.google.com/net-services/dns/zones) in that project. Point the domain to the zone's nameservers at your registrar or delegate a subdomain from its parent zone. For a zone named `team.example.com`, reserve these names.

| Name                                    | Used for               |
| --------------------------------------- | ---------------------- |
| `apps.team.example.com`                 | Widefleet management   |
| `*.apps.team.example.com`               | Apps and previews      |
| `_acme-challenge.apps.team.example.com` | Certificate validation |

**Estimate costs.** In the [Google Cloud Pricing Calculator](https://cloud.google.com/products/calculator), include GKE Autopilot workloads, Cloud SQL for PostgreSQL 17 (`db-custom-2-7680`), Cloud Storage, persistent disks, load balancing, Cloud NAT, DNS and network traffic.

## Install from Cloud Shell

1. Open **Install on Google Cloud** above. Check that the custom image matches the link in the [Widefleet release](https://github.com/widefleet/widefleet/releases/tag/v0.10.3) before trusting it. Authorize Cloud Shell when Google asks.
2. Select **Open the Widefleet installer** in the tutorial. If the panel is missing, open the private installer link shown in the terminal. Keep the Cloud Shell tab open until you have the setup link.
3. Choose the project. If prompted, enable Cloud DNS and IAM so the installer can list zones and accounts. This step enables APIs immediately.
4. Choose the region and Widefleet address. Enter the first administrator's email. Leave **Advanced settings → Deployment service account** set to **Create automatically**.
5. Select **Review installation**. Check the project and address, then expand **Review permissions** and **APIs to enable**. Reviewing makes no changes.
6. Select **Install Widefleet** to create resources. When the installer confirms the HTTPS endpoint is ready, select **Set up Widefleet**. [Create the owner passkey and test an app](/self-hosting/cloud#finish-setup).

## Installer permissions

By default, the installer creates three service accounts and three custom roles. Google Infrastructure Manager uses the deployment account to manage infrastructure, DNS, certificates and IAM grants. It keeps these permissions for updates and removal.

To use your own [deployment service account](https://docs.cloud.google.com/infrastructure-manager/docs/configure-service-account), select it in **Advanced settings**. You need **Service Account User** on that account. The installer preserves its roles, so grant it access to manage the resources and IAM bindings in the Terraform configuration first.

## If setup stops

| What you see                                | What to check                                                                                                                                                                                                                                   |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloud Shell cannot start or reports a limit | Check **Usage Quota** in Cloud Shell and retry when a session is available.                                                                                                                                                                     |
| Google credentials are unavailable          | If the session is marked **Untrusted**, reopen the release link, review the image source and authorize the session only if you trust it.                                                                                                        |
| No address is available                     | Check that the public zone is in the selected project, then choose **Check again**. If DNS records already exist at one of the reserved names, choose another zone.                                                                             |
| The tab closed or deployment failed         | In [Infrastructure Manager](https://console.cloud.google.com/infra-manager), find `widefleet` in the selected project and region. Inspect its latest revision. If there is no deployment, check for service accounts and roles before retrying. |
| Widefleet resources already exist           | Check the previous deployment in Infrastructure Manager. For a separate installation, use a new project.                                                                                                                                        |
| Deployment completed but HTTPS is pending   | Check the domain delegation and the DNS authorization record in Certificate Manager. Wait for the certificate and gateway before opening the setup link.                                                                                        |

If the deployment succeeded and you lost the setup link, open **Kubernetes Engine → Secrets & ConfigMaps**. In the `widefleet` namespace, open `wf-bootstrap` and reveal `setup-url` privately.

## Remove a test installation

1. [Back up the database, app bucket, control disk and Secrets](/self-hosting/kubernetes#back-up-your-installation). Keep the deployment account available until deletion finishes.
2. In Infrastructure Manager, update the deployment with `deletion_protection=false`. Keep the same release, service account and other inputs, including `bootstrap_control_uid` and `bootstrap_node_uid` if present. Wait for the update to succeed. This allows removal of the cluster, database and control volume claim, and lets Terraform empty the bucket.
3. Delete the deployment **with its resources**. If the private service connection is still in use after Cloud SQL deletion, [Cloud SQL can keep the connection in use for four days](https://docs.cloud.google.com/vpc/docs/configure-private-services-access). Retry deletion after Google releases it.
4. Check for remaining resources and charges. The public zone, automatically created deployment account and custom roles remain. Review their IAM bindings and remove any resources and permissions you no longer need.

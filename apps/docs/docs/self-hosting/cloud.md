---
title: Install Widefleet on AWS, Azure or Google Cloud
description: Create a Widefleet installation in your cloud account, open your team workspace and publish a first app.
sidebar:
  label: AWS, Azure and Google Cloud
lastModified: 2026-12-17
---

Give your team one address to publish internal apps. The templates create a
Kubernetes cluster, a private PostgreSQL database and object storage in your
cloud account. Colleagues sign in to Widefleet without needing cloud accounts.
If you have a cluster already, [install with Helm](/self-hosting/kubernetes).

## Before you start

Choose an email address for the first administrator. On AWS and Google Cloud,
dedicate a subdomain to Widefleet. For example, your team opens `apps.example.com`
and a notes app runs at `notes.apps.example.com`. Keep unrelated services outside
this subdomain because apps share sign-in cookies. Azure can provide a domain
and certificate for you.

Use an account that can provision the services below, assign permissions
and manage DNS on AWS or Google Cloud. Review the resources before creating them. Your provider
charges for the cluster, networking, database and storage while they exist.

| Provider                      | Where data lives                               | What to bring                                            |
| ----------------------------- | ---------------------------------------------- | -------------------------------------------------------- |
| [AWS](#aws)                   | RDS and S3                                     | A public Route 53 zone in the same account               |
| [Azure](#azure)               | Azure Database for PostgreSQL and Blob Storage | An Azure subscription with AKS Default Domain enabled    |
| [Google Cloud](#google-cloud) | Cloud SQL and Cloud Storage                    | A public Cloud DNS zone and a deployment service account |

## AWS

1. Download the source archive from the [Widefleet release](https://github.com/widefleet/widefleet/releases/latest) and extract it.
2. In [CloudFormation](https://console.aws.amazon.com/cloudformation/home), choose a region that supports EKS Auto Mode. Create a stack and upload `infra/cloud/aws/stack.yaml`.
3. Set **Version** to the release number without the leading `v`. Choose your **HostedZone**, set **PlatformHost** to a dedicated subdomain such as `apps.example.com` and set **OwnerEmail**.
4. Review the IAM roles and create the stack. AWS Certificate Manager validates both addresses through Route 53.

When the stack reaches `CREATE_COMPLETE`, open **Outputs → Widefleet** and [sign in](#sign-in-and-publish-an-app). If the installation fails, check **Events** for the first failed resource. For a failed **Release**, open the CodeBuild run named in the event.

## Azure

To try Widefleet without setting up DNS, use the
[AKS managed default domain](https://learn.microsoft.com/en-us/azure/aks/app-routing-default-domain).
Choose a supported region. AKS creates the domain and renews the certificate.
For production with your own domain, [install with Helm](/self-hosting/kubernetes).

In Azure Cloud Shell, select the target subscription. Register the feature once
and wait for the second command to return `Registered`.

```sh
az feature register --namespace Microsoft.ContainerService --name DefaultDomainPreview
az feature show --namespace Microsoft.ContainerService --name DefaultDomainPreview --query properties.state -o tsv
```

Refresh the provider registration.

```sh
az provider register --namespace Microsoft.ContainerService --wait
```

1. [Deploy to Azure](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fgithub.com%2Fwidefleet%2Fwidefleet%2Freleases%2Flatest%2Fdownload%2Fazuredeploy.json) and choose a resource group in the supported region. You can also load `azuredeploy.json` from the [release](https://github.com/widefleet/widefleet/releases/latest) under **Deploy a custom template**.
2. Enter the owner email. Generate a unique PostgreSQL administrator password of at least 16 characters and save it in your password manager.
3. Choose **Review + create** and confirm the deployment.

Open **Outputs → platformUrl** and [sign in](#sign-in-and-publish-an-app).
For a cluster domain of `<id>.westeurope.aksapp.io`, Widefleet opens at
`apps.<id>.westeurope.aksapp.io` and your notes app at `notes.<id>.westeurope.aksapp.io`.

## Google Cloud

Use a project with billing and the Infrastructure Manager API enabled.
The [deployment service account](https://cloud.google.com/infrastructure-manager/docs/deploy-resources)
needs permission to enable services, create the network, GKE cluster, database,
bucket and certificates, and manage IAM and DNS. Limit access to deployment
state to administrators because it contains credentials.

1. In [Infrastructure Manager](https://console.cloud.google.com/infra-manager), choose **Create new deployment**. Select a region and the deployment service account.
2. Choose **Git**. Enter `https://github.com/widefleet/widefleet.git`, directory `infra/cloud/gcp` and the [release tag](https://github.com/widefleet/widefleet/releases/latest) including the leading `v`.
3. Set `project_id`, `region`, `owner_email` and `dns_zone`. Use the Cloud DNS managed zone name for `dns_zone`, for example `company-public` for the domain `example.com`. This reserves `apps.example.com` and its subdomains for Widefleet.
4. Preview the changes, then deploy. Google Certificate Manager uses Cloud DNS to validate both addresses.

Open the `platform_url` output once the certificate is active. If it stays pending, check the DNS authorization records in Certificate Manager against the public zone.

## Sign in and publish an app

The first sign-in code goes to the control plane log. Use your provider's
Cloud Shell with an account that can read pod logs. Keep access to these
logs private.

Set `CLUSTER` to the new cluster name shown in the Kubernetes console.
Run the command for your provider, using the region or resource group you
chose during installation.

| Provider     | Connect Cloud Shell                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------- |
| AWS          | `aws eks update-kubeconfig --region "$REGION" --name "$CLUSTER"`                                  |
| Azure        | `az aks get-credentials --resource-group "$GROUP" --name "$CLUSTER"`                              |
| Google Cloud | `gcloud container clusters get-credentials "$CLUSTER" --region "$REGION" --project "$PROJECT_ID"` |

At the Widefleet address, request a code with the owner email you provided.
Read it in Cloud Shell.

```sh
kubectl -n widefleet logs deploy/wf-control -c control --since=5m
```

Sign in and check **Settings → Agents** for a recent **Last seen** time.
[Deploy the starter app](/self-hosting/installation#deploy-your-first-app)
and reopen a saved note with a photo to verify storage and the app address.
Then [connect company sign-in](/guides/company-sign-in) so colleagues can
use their work accounts.

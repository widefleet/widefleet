---
title: Install Widefleet on AWS, Azure or Google Cloud
description: Create a Widefleet installation in your cloud account, open your team workspace and publish a first app.
sidebar:
  label: AWS, Azure and Google Cloud
lastModified: 2026-12-27
---

Give your team one address to publish internal apps. The templates create a
Kubernetes cluster, a private PostgreSQL database and object storage in your
cloud account. Colleagues sign in to Widefleet without needing cloud accounts.
Each installer downloads the matching [Helm chart from Docker Hub](https://hub.docker.com/r/widefleet/widefleet).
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

**Keep the setup link private.** Anyone who can read deployment outputs or the
bootstrap Secret can claim the first owner account until you complete setup.
Restrict access before deploying. The link works once and has no time limit.

## AWS

1. In the [Widefleet release](https://github.com/widefleet/widefleet/releases/latest), choose **Launch on AWS**. Sign in to the AWS account where you want Widefleet to run.
2. Check the region in CloudFormation. Choose a region that supports EKS Auto Mode.
3. Choose your **HostedZone**, set **PlatformHost** to a dedicated subdomain such as `apps.example.com` and enter **OwnerEmail**.
4. Review the IAM roles and create the stack. AWS Certificate Manager validates both addresses through Route 53.

You can use the parent zone (`example.com`) or a delegated zone that matches
`PlatformHost` (`apps.example.com`). EKS uses [standard support](https://docs.aws.amazon.com/eks/latest/userguide/view-upgrade-policy.html).
AWS automatically upgrades the cluster to the next Kubernetes version when standard support ends.

If the release has no launch link, download `widefleet-aws.yaml` from its assets.
In [CloudFormation](https://console.aws.amazon.com/cloudformation/home), create a stack,
upload the file and use the same settings.

When the stack reaches `CREATE_COMPLETE`, open **Outputs → SetupUrl** and [set up your passkey](#sign-in-and-publish-an-app). Keep **Widefleet** for subsequent visits.
If the installation fails, check **Events** for the first failed resource. For a failed **Release**, open the CodeBuild run named in the event.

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

1. Open the [latest release](https://github.com/widefleet/widefleet/releases/latest) and choose **Deploy to Azure**. If the portal cannot load the template, download `azuredeploy.json` from the same release and open it under **Deploy a custom template**.
2. Create a dedicated resource group in a supported region. Widefleet uses the group's region for the cluster, database and storage.
3. Enter the owner email, choose **Review + create** and confirm the deployment.

If PostgreSQL reports `RegionalAllocationFailed`, check the resource group for
resources that Azure already created. To try another region, create a new group
there. Delete the failed group when you no longer need its contents.

Open **Deployments** in the resource group and select the successful deployment.
Open **Outputs → setupUrl** and [set up your passkey](#sign-in-and-publish-an-app). Keep **platformUrl** for subsequent visits.
For a cluster domain of `<id>.westeurope.aksapp.io`, Widefleet opens at
`apps.<id>.westeurope.aksapp.io` and your notes app at `notes.<id>.westeurope.aksapp.io`.

## Google Cloud

Use a project with billing and the Infrastructure Manager API enabled.
The [deployment service account](https://cloud.google.com/infrastructure-manager/docs/deploy-resources)
needs permission to enable services, create the network, GKE cluster, database,
bucket and certificates, and manage IAM and DNS. It also needs Cloud SQL IAM login and `cloudsql.instances.executesql` to grant the application database permissions. Limit access to deployment
state to administrators because it contains credentials.

1. In [Infrastructure Manager](https://console.cloud.google.com/infra-manager), choose **Create new deployment**. Select a region and the deployment service account.
2. Choose **Git**. Enter `https://github.com/widefleet/widefleet.git`, directory `infra/cloud/gcp` and the [release tag](https://github.com/widefleet/widefleet/releases/latest) including the leading `v`.
3. Set `project_id`, `region`, `owner_email` and `dns_zone`. Use the Cloud DNS managed zone name for `dns_zone`, for example `company-public` for the domain `example.com`. This reserves `apps.example.com` and its subdomains for Widefleet.
4. Preview the changes, then deploy. Google Certificate Manager uses Cloud DNS to validate both addresses.

The `setup_url` Terraform output is sensitive. If it is hidden, open **Kubernetes Engine → Secrets & ConfigMaps**, select `wf-bootstrap` in the `widefleet` namespace and reveal `setup-url`. Use `platform_url` for subsequent visits.

If the certificate stays pending, check the DNS authorization records in Certificate Manager against the public zone.

### Remove a Google Cloud installation

Back up the database and bucket before deleting the deployment. GKE and Cloud SQL
have deletion protection enabled by default. Update the deployment with
`deletion_protection=false` and wait for the update to succeed. Empty the
Widefleet bucket after saving any data you need, then delete the deployment
and its resources in Infrastructure Manager.

## Sign in and publish an app

Open the setup link on a device where you can save a passkey. Follow
the browser prompt to create your passkey.
If DNS or HTTPS is still pending, wait for the public address to work and reopen the same link.
It is valid until the first successful setup. Changing the email in the template
after installation does not issue another link.

Sign in and [deploy the starter app](/self-hosting/installation#deploy-your-first-app).
Save a note with a photo and reopen it at the app address to verify storage.
Then [connect company sign-in](/guides/company-sign-in) so colleagues can
use their work accounts.

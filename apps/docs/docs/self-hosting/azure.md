---
title: Deploy Widefleet on Azure
description: Deploy Widefleet from the Azure portal with an AKS default domain, automatic HTTPS and a private PostgreSQL database.
sidebar:
  label: Azure
lastModified: 2026-12-28
---

Evaluate Widefleet with an `aksapp.io` address and automatic certificate renewal through [AKS Default Domain](https://learn.microsoft.com/en-us/azure/aks/app-routing-default-domain). For production, [install with Helm on AKS](/self-hosting/kubernetes#prepare-the-cluster) using your own domain and certificate.

<div class="cloud-launch" data-provider="azure">

[Deploy to Azure](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2Fwidefleet%2Fwidefleet%2Fv0.10.2%2Finfra%2Fcloud%2Fazure%2Fazuredeploy.json)
[Review the Azure template](https://github.com/widefleet/widefleet/blob/v0.10.2/infra/cloud/azure/azuredeploy.json)

</div>

## Prepare the subscription

Use a subscription where you can create resources, managed identities and role assignments. Pick a region that supports AKS Default Domain and the compute and database sizes below. The **resource group's region** determines where Widefleet runs.

**Estimate costs.** In the [Azure Pricing Calculator](https://azure.microsoft.com/en-us/pricing/calculator/), include two `Standard_D4s_v5` AKS nodes, Azure Database for PostgreSQL 16 Flexible Server (`Standard_B2s`, 32 GiB), Blob Storage, disks, load balancing and data transfer.

### Enable AKS Default Domain

In your subscription, open [Preview features](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/preview-features) and look for `DefaultDomainPreview`. If it is registered and the provider registration has been refreshed, skip to [deployment](#deploy-widefleet).

If the feature is missing from the list or still needs registration, have a subscription administrator select the target subscription in Azure Cloud Shell and run the [one-time registration](https://learn.microsoft.com/en-us/azure/aks/app-routing-default-domain#register-the-default-domain-feature-flag).

```sh
az feature register --namespace Microsoft.ContainerService --name DefaultDomainPreview
az feature show --namespace Microsoft.ContainerService --name DefaultDomainPreview --query properties.state -o tsv
```

Repeat the second command until it returns `Registered`. Then refresh the resource provider.

```sh
az provider register --namespace Microsoft.ContainerService --wait
```

## Deploy Widefleet

1. Open **Deploy to Azure** above. Check the subscription and create a dedicated resource group in the target region. Restrict access to deployment outputs, which contain the private owner link.
2. Enter **Owner Email**, choose **Review + create**, check the region and select **Create**.
3. In the resource group, open **Deployments** and select the successful deployment. Under **Outputs**, save **platformUrl** for everyday sign-in. Open **setupUrl** privately and [create the owner passkey and test an app](/self-hosting/cloud#finish-setup).

If AKS assigns `<id>.westeurope.aksapp.io`, management runs at `apps.<id>.westeurope.aksapp.io`. An app named `notes` runs at `notes.<id>.westeurope.aksapp.io`.

## If setup stops

- **The portal cannot load the template.** Download [azuredeploy.json](https://github.com/widefleet/widefleet/releases/download/v0.10.2/azuredeploy.json) and load it in **Deploy a custom template**.
- **PostgreSQL reports a conflict.** Check **Error details** for `RegionalAllocationFailed`. If Azure has no capacity for that size, review the resources already created and retry in a new resource group in another region.
- **The deployment succeeded but the setup link is missing.** Open **Outputs** on the parent deployment in the resource group.

## Remove a test installation

[Back up any data you want to keep](/self-hosting/kubernetes#back-up-your-installation). Check that the group contains only the test installation. Deleting the resource group also deletes its database and storage account. After deletion, verify that Azure removed the AKS node resource group and check for remaining disks and public IPs.

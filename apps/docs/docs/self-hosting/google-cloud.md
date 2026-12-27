---
title: Install Widefleet with Google Cloud Shell
description: Choose a project, review the access granted to Infrastructure Manager and create the first administrator passkey.
lastModified: 2026-12-27
---

Use the Widefleet installer in Google Cloud Shell to deploy Widefleet in your
own Google Cloud project. You can complete the installation in your browser.
Google bills the project for GKE Autopilot, Cloud SQL for PostgreSQL, storage,
networking and related services.

## Prepare a project and domain

Use a dedicated project with billing enabled. Sign in with a Google account
that can enable APIs, create Infrastructure Manager deployments, create and
use service accounts, create custom roles and update IAM policies in the project.

In [Cloud DNS](https://console.cloud.google.com/net-services/dns/zones), create
a public zone for a domain or subdomain you control. Point the domain to the
zone's Google nameservers at your registrar or delegate the subdomain from its
parent zone. For a zone named `team.example.com`, reserve these names for Widefleet:

- `apps.team.example.com` for the management interface
- `*.apps.team.example.com` for published apps
- `_acme-challenge.apps.team.example.com` for certificate validation

The installer checks for conflicting records. If another service uses any of
these names, choose a different zone.

## Review and install

1. Open your [Widefleet release](https://github.com/widefleet/widefleet/releases) and select **Install on Google Cloud**.
   Verify the image source before trusting it and authorize Cloud Shell when Google prompts you.
2. Select **Open the Widefleet installer** in the tutorial. If the panel is missing,
   open the private installer link shown in Cloud Shell. Keep the Cloud Shell tab open.
3. Choose your project. If prompted, enable Cloud DNS and IAM so the installer can
   list zones and accounts. This action changes the enabled APIs in the project.
4. Choose the region and Widefleet address, then enter the first administrator's email.
   Under **Advanced settings**, leave **Create automatically** selected. If your
   organization already provides a [deployment service account](https://docs.cloud.google.com/infrastructure-manager/docs/configure-service-account),
   you can select it here. The installer leaves its roles unchanged.
5. Select **Review installation**. Expand **Review permissions** for an automatic
   account and **APIs to enable** to inspect the proposed changes. Reviewing makes
   no changes.
6. Select **Install Widefleet**. With automatic setup, the installer creates a
   deployment account, three custom roles and two runtime accounts. Infrastructure
   Manager uses the deployment account to provision and manage the installation.
7. Once Widefleet responds over HTTPS, select **Set up Widefleet** and create
   your passkey. Keep the setup link private. Restrict access to the deployment
   state because it contains that link.

After signing in, [configure access for your team](/self-hosting/company-setup).

## If installation stops

Open [Infrastructure Manager](https://console.cloud.google.com/infra-manager)
in the selected project and region. Look for the `widefleet` deployment and
inspect its latest revision before you retry. Resources can incur charges even
after a failed deployment. If the deployment is missing, check for service
accounts and custom roles created before the failure.

If the installer reports that the release cannot create accounts automatically,
open an installer whose matching release supports automatic account creation.

## Remove an installation

Back up the database, app bucket and control disk first. In Infrastructure
Manager, update the deployment with `deletion_protection` set to `false`.
Keep the same release, service account and all other inputs, including the
runtime account IDs. Apply the update before deleting the deployment.

This allows deletion of the cluster and database, removal of the control
volume claim and emptying of the app bucket. Delete the deployment with its
resources and verify that removal succeeds. Keep the deployment account
available until cleanup finishes.

The public zone, automatic deployment account and custom roles remain.
Review their IAM bindings and remove any access and resources you no longer need.

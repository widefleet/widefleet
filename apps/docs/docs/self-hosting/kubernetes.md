---
title: Install Widefleet on Kubernetes
description: Install Widefleet with Helm on an existing Kubernetes cluster. Connect managed PostgreSQL and object storage on EKS, AKS or GKE.
sidebar:
  label: Kubernetes (Helm)
lastModified: 2026-12-28
---

Install Widefleet on an existing cluster with your own ingress, TLS, PostgreSQL and object storage. One Helm release serves all your team's apps. This example uses two runtime pods for rolling updates.

To use managed PostgreSQL and object storage without storing passwords or access keys, follow the example for [EKS](#use-eks-pod-identity-for-rds-and-s3), [AKS](#use-azure-workload-identity-on-aks) or [GKE](#use-workload-identity-federation-on-gke).

If you need a new cluster, [compare the cloud installers](/self-hosting/cloud). They also provision the database, storage and HTTPS.

## Prepare the cluster

Use Helm 3.8 or later and `kubectl`. The examples use the [Widefleet v0.10.2 chart](https://hub.docker.com/r/widefleet/widefleet).

| Prepare                       | What the example uses                                                                                                                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cluster                       | Kubernetes 1.33 or later, Linux x86-64 nodes, IPv4, a default storage class and a network plugin that enforces NetworkPolicy                                                                          |
| Management data               | An empty PostgreSQL database and a role with [migration permissions](#prepare-postgresql). The chart requests a persistent volume for the control plane.                                              |
| App data and deployment files | A dedicated S3-compatible bucket, Azure Blob container or Google Cloud Storage bucket with permission to list, read, write and delete objects. S3-compatible storage must support conditional writes. |
| DNS and TLS                   | `platform.example.test` and `*.apps.example.test` pointing at your ingress controller, with a certificate covering both names                                                                         |

Replace the example hosts with your own. The ingress controller must preserve
the `Host` header and set `X-Forwarded-Proto` to `https`.

Check `kubectl config current-context` before creating resources. Restrict
access to setup until you create the owner account.

### Prepare PostgreSQL

On first startup, the control plane creates a schema for migrations and tables in `public`.
If the role needs these permissions, connect to the database as its owner and run
the following SQL. Replace `widefleet` with your database name and `widefleet_control`
with the control plane’s PostgreSQL username.

```sql
GRANT CONNECT, CREATE ON DATABASE widefleet TO "widefleet_control";
GRANT USAGE, CREATE ON SCHEMA public TO "widefleet_control";
```

## Install

### Create the namespace and secrets

Use your certificate chain and private key in the TLS command.

```sh
kubectl create namespace widefleet
kubectl -n widefleet create secret tls widefleet-tls --cert=fullchain.pem --key=privkey.pem
```

For PostgreSQL and S3 with static credentials, set `DATABASE_URL`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` in your shell. Skip this Secret if you use [workload identity for both PostgreSQL and storage](#alternative-configurations).

```sh
kubectl -n widefleet create secret generic widefleet-credentials \
  --from-literal=DATABASE_URL="${DATABASE_URL:?}" \
  --from-literal=S3_ACCESS_KEY_ID="${S3_ACCESS_KEY_ID:?}" \
  --from-literal=S3_SECRET_ACCESS_KEY="${S3_SECRET_ACCESS_KEY:?}"
```

For GitOps, [prepare stable credentials](#use-gitops-without-rotating-credentials) before the first sync.

### Configure the Helm release

Create `values.yaml` with your hostnames, storage endpoint, region, owner email and bucket names. This example uses one bucket for deployments and app data. To manage them separately, set `artifacts` to the
deployment bucket and `fleets` to the runtime bucket.

Set `ingress.className` if your controller requires an explicit class. For private access, select an internal ingress controller.

```yaml
platformHost: platform.example.test
appDomain: apps.example.test
ingress:
  tlsSecret: widefleet-tls
storage:
  endpoint: https://storage.example.test
  region: us-east-1
  artifacts: widefleet
  fleets: widefleet
ownerEmail: owner@example.com
runtimeReplicas: 2
```

For [workload identity](#alternative-configurations), replace the storage settings with your provider’s example before installing.

### Start Widefleet

```sh
VERSION=0.10.2
helm upgrade --install wf oci://registry-1.docker.io/widefleet/widefleet \
  --version "${VERSION:?}" -n widefleet -f values.yaml --wait
kubectl -n widefleet get pods -o wide
```

Check that `wf-control`, `wf-builder` and two `wf-runtime` pods are ready.

### Sign in as the owner

Read the one-time setup link in a private terminal. Anyone with the link can claim the owner account.

```sh
kubectl -n widefleet get secret wf-bootstrap -o jsonpath='{.data.setup-url}' | base64 -d
echo
```

Open the link and choose **Create passkey**. Follow your device's prompts. You can reopen the link until you register the passkey.

## Verify the first deployment

[Install the CLI and create the starter app](/getting-started/installation#install-the-cli). At **Connect and deploy**, run these commands from the starter project. Replace the example address with your management URL.

```sh
widefleet login --url https://platform.example.test
pnpm check
widefleet deploy
```

Open the app URL printed by the CLI and save a note with a photo. Reload the page. If both reappear, the app can read its database and file storage.

For team access, [connect your identity provider](/guides/company-sign-in). You need access to its admin console and DNS for your email domain.

## Alternative configurations

### Use Azure Workload Identity on AKS

To use Azure Blob Storage and Microsoft Entra authentication for PostgreSQL, keep the hostnames, ingress, owner and replica settings from [the example](#configure-the-helm-release). Replace its `storage` block with the settings below.

- Enable the [AKS OIDC issuer and Workload Identity](https://learn.microsoft.com/en-us/azure/aks/workload-identity-deploy-cluster). Federate two managed identities with the `widefleet-control` and `widefleet-storage` service accounts in the `widefleet` namespace.
- Create a Blob container and grant both identities **Storage Blob Data Contributor** on it.
- Enable Microsoft Entra authentication on PostgreSQL Flexible Server. Map the control identity to a database role and grant it the [migration permissions](#prepare-postgresql).

Replace the sample storage account, container, managed identity client IDs and PostgreSQL URL. The URL uses the mapped role and contains no password.

```yaml
createServiceAccounts: true
controlPlane:
  serviceAccountName: widefleet-control
  serviceAccountAnnotations:
    azure.workload.identity/client-id: "00000000-0000-0000-0000-000000000001"
database:
  auth: azure
  url: postgres://widefleet@example.postgres.database.azure.com/widefleet
storage:
  provider: azure
  initialize: false
  azureAccount: examplestorage
  artifacts: widefleet
  fleets: widefleet
  serviceAccountName: widefleet-storage
  serviceAccountAnnotations:
    azure.workload.identity/client-id: "00000000-0000-0000-0000-000000000002"
```

Continue with [Start Widefleet](#start-widefleet).

### Use EKS Pod Identity for RDS and S3

Create the `widefleet-control` and `widefleet-storage` Kubernetes service accounts in the `widefleet` namespace. [Associate each account with its own IAM role](https://docs.aws.amazon.com/eks/latest/userguide/pod-id-association.html).

- Create an S3 bucket. Allow both roles `s3:ListBucket` on the bucket and `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` and `s3:AbortMultipartUpload` on its objects.
- Enable [IAM database authentication](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.IAMDBAuth.DBAccounts.html) on RDS. Grant the PostgreSQL user `rds_iam` and the [migration permissions](#prepare-postgresql). Grant only the control role `rds-db:connect` for that user.
- Download the [RDS CA bundle](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html) for the database region. Mount it for certificate verification using a ConfigMap:

```sh
kubectl -n widefleet create configmap widefleet-rds-ca --from-file=postgres-ca.pem=us-east-1-bundle.pem
```

Replace the example's `storage` block with the following settings. Use your RDS region in `AWS_REGION`, your instance endpoint in the database URL and your bucket's region in both S3 fields.

```yaml
controlPlane:
  serviceAccountName: widefleet-control
  env:
    AWS_REGION: us-east-1
database:
  auth: aws
  caConfigMap: widefleet-rds-ca
  url: postgres://widefleet@db.example.us-east-1.rds.amazonaws.com/widefleet?sslrootcert=/etc/widefleet/database/postgres-ca.pem
storage:
  provider: s3
  initialize: false
  serviceAccountName: widefleet-storage
  region: us-east-1
  endpoint: https://s3.us-east-1.amazonaws.com
  artifacts: example-widefleet
  fleets: example-widefleet
```

Continue with [Start Widefleet](#start-widefleet).

### Use Workload Identity Federation on GKE

Create the `widefleet-control` and `widefleet-storage` Kubernetes service accounts in the `widefleet` namespace. [Link each to a separate Google service account](https://cloud.google.com/kubernetes-engine/docs/how-to/workload-identity).

- Create a Cloud Storage bucket and grant both identities **Storage Object User** and `storage.buckets.get` on that bucket.
- Enable [IAM database authentication](https://cloud.google.com/sql/docs/postgres/iam-logins) on Cloud SQL for PostgreSQL. Give the control identity **Cloud SQL Client** and **Cloud SQL Instance User**. Add it as an IAM database user and grant it the [migration permissions](#prepare-postgresql). Use the database username in SQL, for example `"widefleet-control@example.iam"`.
- Check that the cluster can reach the instance's private IP. Widefleet uses the Cloud SQL connector for TLS.

Replace the example's `storage` block with the following settings. Use your bucket and instance connection name. For a service account such as `widefleet-control@example.iam.gserviceaccount.com`, omit `.gserviceaccount.com` and encode `@` as `%40` in the URL. Keep `cloudsql` as the host.

```yaml
controlPlane:
  serviceAccountName: widefleet-control
database:
  auth: gcp
  instance: example:us-central1:mydb
  url: postgres://widefleet-control%40example.iam@cloudsql/widefleet
storage:
  provider: gcs
  initialize: false
  serviceAccountName: widefleet-storage
  artifacts: example-widefleet
  fleets: example-widefleet
```

Continue with [Start Widefleet](#start-widefleet).

### Use GitOps without rotating credentials

When Helm can read the cluster, it reuses the connection and bootstrap Secrets on upgrade. An offline `helm template` run generates new values each time. Supply stable Secrets through your secret manager before the first sync.

- Set `connectionSecret` to a Secret with a `runtime-token` key. Generate its value once with `printf 'runtime_widefleet.%s' "$(openssl rand -hex 32)"`. Keep the token out of Git.
- For a new installation, render the bootstrap Secret once with `ownerEmail` in your values file. Run the command below in a private terminal with the same release name, chart version and hostnames you will deploy.

```sh
helm template wf oci://registry-1.docker.io/widefleet/widefleet \
  --version 0.10.2 -n widefleet -f values.yaml --show-only templates/bootstrap.tpl
```

Store the rendered Secret securely outside Git. Have your secret manager provision it in the `widefleet` namespace. Replace `ownerEmail` with `bootstrapSecret: wf-bootstrap` before syncing. Use the [owner link](#sign-in-as-the-owner) from that Secret.

To rotate the connection token, update the Secret and restart both deployments with `kubectl -n widefleet rollout restart deployment/wf-control deployment/wf-runtime`. Keep the current token on rollback.

## Scale and operate

The Helm commands below assume you installed Widefleet with your own `values.yaml`. For installations created by a [cloud installer](/self-hosting/cloud#availability-and-upgrades), keep using the provider's deployment configuration.

### Add capacity

To double the number of pods serving your apps, change `runtimeReplicas` from
`2` to `4` in `values.yaml`. Keep `VERSION` at the installed version, apply the change and check the placement.

```sh
helm upgrade wf oci://registry-1.docker.io/widefleet/widefleet \
  --version "${VERSION:?}" -n widefleet -f values.yaml --wait
kubectl -n widefleet get pods -l app=wf-runtime -o wide
```

Look for four pods with `1/1` in the **READY** column. The **NODE** column shows
how they are distributed. Reopen the starter app and check that the note
and photo are still there. Scaling applies to all published apps at once.

### Control plane restarts

The runtime pods keep serving published apps. People using company sign-in
can authenticate directly with your identity provider. With Widefleet sign-in,
new logins and membership checks resume when the control plane is ready.

Once the control plane is ready, you can manage apps and start deployments again.

### Upgrade a Helm installation

[Back up the installation](#back-up-your-installation) and check the [release notes](https://github.com/widefleet/widefleet/releases). Keep the existing storage names and Secrets. Set `VERSION` to the target release number without the leading `v`. Remove the `images` overrides from `values.yaml` so the chart selects matching images, or pin both images to digests from the target release.

When upgrading from v0.9.0 to v0.10.x, remove `runtimeSecret` and `agentSecret` from your values.

Allow room for one extra runtime pod so
Kubernetes can bring its replacement online before retiring an existing pod.

```sh
helm upgrade wf oci://registry-1.docker.io/widefleet/widefleet \
  --version "${VERSION:?}" -n widefleet -f values.yaml --wait
kubectl -n widefleet rollout status deployment/wf-runtime
widefleet runtime status
```

To return to a compatible version, check the release notes for database and
storage changes. Helm restores the chart and its configuration. Data migrations
have their own recovery steps. Choose a revision from the history and replace
`REVISION` with its number.

```sh
helm history wf -n widefleet
helm rollback wf REVISION -n widefleet --wait
```

### Back up your installation

Schedule a maintenance window. Pause new deployments and incoming traffic, let active jobs finish and stop writes before capturing the following data together.

| Back up                                                | What you recover                                                           |
| ------------------------------------------------------ | -------------------------------------------------------------------------- |
| PostgreSQL                                             | Users, configuration and deployment records                                |
| Every [object storage location](/self-hosting/storage) | App code, databases, files and the secrets keyring                         |
| Control plane volume                                   | Signing and encryption keys                                                |
| Installation Secrets and release configuration         | Credentials, addresses and the settings needed to reconnect the components |

Record the version and your Helm values or cloud deployment inputs. Encrypt the backup and restrict access. Test the complete set in an isolated environment with the same version. Verify sign-in and reopen a saved note and its photo.

By default, Helm retains the control plane volume claim on uninstall. To reuse it, set
`controlPlane.existingClaim` to the retained claim name.

### Recover an administrator passkey

If passkeys are the only sign-in method configured, use a private terminal with access to the cluster. Confirm the cluster with `kubectl config current-context`. Replace the email with the existing administrator's address.

```sh
kubectl -n widefleet exec deploy/wf-control -c control -- node tools/recover.ts owner@example.com
```

Open the one-use link privately and choose **Create new passkey** within ten minutes. Sign in with the replacement and remove the lost key under **Your account → Passkeys**.

### Troubleshoot setup

| Symptom                           | What to check                                                                                                                             |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime pods share a node         | Check how many nodes can schedule these pods. Inspect pending pods with `kubectl -n widefleet describe pods -l app=wf-runtime`.           |
| A pod or setup job fails to start | Run `kubectl -n widefleet get jobs,pods` and inspect the logs of the affected job or container.                                           |
| Deployments stay queued           | Check that the runtime pods are ready. Run `kubectl -n widefleet logs -l app=wf-runtime --prefix` and check connectivity to `wf-control`. |

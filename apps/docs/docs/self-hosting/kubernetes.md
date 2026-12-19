---
title: Install Widefleet on Kubernetes
description: Use Helm to run Widefleet across Kubernetes nodes, deploy a first app and scale the pods that serve it.
lastModified: 2026-12-19
---

One Helm release serves all your team's apps. You manage the cluster and
storage. Colleagues sign in to Widefleet and publish apps without a Kubernetes
account or a Helm release per app.

The example runs two copies of the app runtime. With two eligible nodes,
Kubernetes places one on each. If a pod fails, the other ready pod can
serve the same apps and read their data while Kubernetes replaces it.

## Prepare the cluster

Use Helm 3, `kubectl`, OpenSSL and a checkout of the [Widefleet release](https://github.com/widefleet/widefleet/releases)
you plan to install. Run the commands from the repository root.

| Prepare                       | What the example uses                                                                                                         |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Cluster                       | Kubernetes 1.33 or later, Linux x86-64 nodes, IPv4, a default storage class and a network plugin that enforces NetworkPolicy  |
| Management data               | An empty PostgreSQL database and a persistent volume for the control plane                                                    |
| App data and deployment files | A dedicated S3-compatible bucket with read, write, conditional write, list and delete access                                  |
| DNS and TLS                   | `platform.example.test` and `*.apps.example.test` pointing at your ingress controller, with a certificate covering both names |

Replace the example hosts with your own. The ingress controller must preserve
the `Host` header and set `X-Forwarded-Proto` to `https`. Runtime pods need to
reach the app URLs to verify changes to app access.

Check `kubectl config current-context` before creating resources. Restrict
access to setup until you create the owner account.

## Install

### Create the namespace and secrets

For password authentication, set `DATABASE_URL` in your shell. To [use a cloud identity](#connect-to-postgresql-without-a-stored-password), omit the `--from-literal=DATABASE_URL` line below.
Set `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` in your shell.
Use your certificate chain and private key in the TLS command.

```sh
kubectl create namespace widefleet
kubectl -n widefleet create secret tls widefleet-tls --cert=fullchain.pem --key=privkey.pem
kubectl -n widefleet create secret generic widefleet-credentials \
  --from-literal=DATABASE_URL="${DATABASE_URL:?}" \
  --from-literal=S3_ACCESS_KEY_ID="${S3_ACCESS_KEY_ID:?}" \
  --from-literal=S3_SECRET_ACCESS_KEY="${S3_SECRET_ACCESS_KEY:?}"

key=$(openssl rand -hex 32)
kubectl -n widefleet create secret generic widefleet-runtime \
  --from-literal=control-token="$key" \
  --from-literal=installation.json="{\"organizationId\":\"widefleet\",\"controlToken\":\"$key\"}"
unset key
```

Keep the `widefleet-runtime` Secret with this installation. Use the same
Secret when you update the chart or restore the data.

### Configure the Helm release

[Verify the image manifest](/self-hosting/installation#pull-the-release-images)
and copy the two image references including their digests from `release-images.env`
into `values.yaml`. Use the names of the buckets you prepared. The example uses
one bucket for both purposes. To manage them separately, set `artifacts` to the
deployment bucket and `fleets` to the runtime bucket.

If your cluster has several ingress controllers, set `ingress.className` to the
one that serves your hosts.

```yaml
images:
  controlPlane: "<PLATFORM_CONTROL_PLANE_IMAGE>"
  runtime: "<PLATFORM_RUNTIME_IMAGE>"
platformHost: platform.example.test
appDomain: apps.example.test
ingress:
  tlsSecret: widefleet-tls
storage:
  endpoint: https://storage.example.test
  region: us-east-1
  artifacts: widefleet
  fleets: widefleet
controlPlane:
  env:
    LOGIN_CODE_DELIVERY: console
runtimeReplicas: 2
```

### Start Widefleet

```sh
helm upgrade --install wf infra/helm/widefleet -n widefleet -f values.yaml --wait
kubectl -n widefleet get pods -o wide
```

Check that `wf-control`, `wf-builder` and two `wf-runtime` pods are ready.
Open `https://platform.example.test` using your management hostname and
create the owner account. Enter your organization, name and email address,
then request a sign-in code. This example sends codes to the control plane
log. Limit log access to administrators.

```sh
kubectl -n widefleet logs deploy/wf-control -c control --since=5m
```

Enter the code to finish setup.

## Enable deployments

Register one agent in **Settings → Agents**. All runtime pods use this registration,
including replicas you add later. Copy the token into `PLATFORM_AGENT_TOKEN` in your shell.

```sh
kubectl -n widefleet create secret generic widefleet-agent \
  --from-literal=PLATFORM_AGENT_TOKEN="${PLATFORM_AGENT_TOKEN:?}"
unset PLATFORM_AGENT_TOKEN
```

Add `agentSecret: widefleet-agent` at the top level of `values.yaml` and
keep the setting for future upgrades.

```sh
helm upgrade wf infra/helm/widefleet -n widefleet -f values.yaml --wait
```

Refresh **Settings → Agents** and check for a recent **Last seen** time.

## Verify the first deployment

[Create the starter app](/self-hosting/installation#deploy-your-first-app)
on your computer using the same management URL. Once you can reopen a saved
note and its photo, [connect company sign-in](/guides/company-sign-in) and
[share the app](/guides/applications#choose-who-can-open-it) with a colleague.

The wildcard DNS record and certificate also cover [previews](/reference/previews)
such as `review-notes.apps.example.test`.

## Connect to PostgreSQL without a stored password

On EKS, AKS or GKE, Widefleet can sign in to PostgreSQL with the control
plane's cloud identity. Use this option in place of the `DATABASE_URL` key
in `widefleet-credentials`. Keep any keys you use for object storage.

Create a Kubernetes ServiceAccount named `widefleet-control` in the
`widefleet` namespace. Link it to a dedicated cloud identity with access to
deployment artifacts. Give its database user permission to create and update
tables and indexes in the Widefleet database.

Use a separate identity for the runtime pods and storage setup job. If you
store deployment artifacts separately from app data, give the storage
identity permission to check that the artifact bucket or container exists.
It doesn't need to read the artifacts.

Add the settings for your provider to the [Helm values](#configure-the-helm-release).
Merge the `controlPlane` entries with your existing settings.

### Amazon RDS for PostgreSQL

Enable [IAM database authentication](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.IAMDBAuth.DBAccounts.html)
and grant `rds_iam` to the PostgreSQL user. Give the EKS Pod Identity role
`rds-db:connect` for that user. Use the RDS endpoint and region for your instance.
Download the [RDS CA bundle](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html)
for that region and mount it for certificate verification.

```sh
kubectl -n widefleet create configmap widefleet-rds-ca --from-file=postgres-ca.pem=us-east-1-bundle.pem
```

```yaml
controlPlane:
  serviceAccountName: widefleet-control
  env:
    AWS_REGION: us-east-1
database:
  auth: aws
  caConfigMap: widefleet-rds-ca
  url: postgres://widefleet@db.example.us-east-1.rds.amazonaws.com/widefleet?sslrootcert=/etc/widefleet/database/postgres-ca.pem
```

### Azure Database for PostgreSQL

Use AKS Workload Identity and [create a PostgreSQL role for your managed identity](https://learn.microsoft.com/en-us/azure/postgresql/security/security-connect-with-managed-identity).
Use that role name as the username in the URL.

```yaml
controlPlane:
  serviceAccountName: widefleet-control
database:
  auth: azure
  url: postgres://widefleet-control@myserver.postgres.database.azure.com/widefleet
```

### Google Cloud SQL for PostgreSQL

Enable [IAM database authentication](https://docs.cloud.google.com/sql/docs/postgres/iam-logins)
and add the Google service account as a database user. Give it the Cloud SQL
Client and Cloud SQL Instance User roles. The cluster needs access to the
instance's private IP. Widefleet uses the Cloud SQL connector for TLS.

For `widefleet-control@example.iam.gserviceaccount.com`, omit
`.gserviceaccount.com` and encode `@` as `%40`. Keep `cloudsql` as the URL
host and set `instance` to your instance connection name.

```yaml
controlPlane:
  serviceAccountName: widefleet-control
database:
  auth: gcp
  instance: example:us-central1:mydb
  url: postgres://widefleet-control%40example.iam@cloudsql/widefleet
```

### Verify the connection

[Start Widefleet](#start-widefleet) and check that `wf-control` becomes ready.
If it stays unavailable, run `kubectl -n widefleet logs deploy/wf-control -c control`.
For a login error, check the database username and the identity linked to
`widefleet-control`. For a schema permission error, check the role's grants
in the target database.

## Scale and operate

### Add capacity

To double the number of pods serving your apps, change `runtimeReplicas` from
`2` to `4` in `values.yaml`. Apply the change and check the placement.

```sh
helm upgrade wf infra/helm/widefleet -n widefleet -f values.yaml --wait
kubectl -n widefleet get pods -l app=wf-runtime -o wide
```

Look for four pods with `1/1` in the **READY** column. The **NODE** column shows
how they are distributed. Reopen the starter app and check that the note
and photo are still there. Scaling applies to all published apps at once.

### What happens during a control plane restart?

The runtime pods keep serving published apps. People using company sign-in
can authenticate directly with your identity provider. With Widefleet sign-in,
new logins and membership checks resume when the control plane is ready.

The chart runs one control plane pod and one builder pod. Wait for the
control plane to be ready before managing apps or starting a deployment.

### Update the runtime

Back up the installation and check the release notes. Keep the existing storage
names and Secrets. Use the chart and both image digests from the target release. Allow room for one extra runtime pod so
Kubernetes can bring its replacement online before retiring an existing pod.

```sh
helm upgrade wf infra/helm/widefleet -n widefleet -f values.yaml --wait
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

Save `values.yaml` and the release version alongside a consistent backup of
PostgreSQL, every configured bucket, the control plane volume and the installation Secrets. Keep the original `widefleet-runtime` Secret with the backup.
Helm retains the control plane volume claim on uninstall. To reuse it, set
`controlPlane.existingClaim` to the retained claim name.

### Troubleshoot setup

| Symptom                                      | What to check                                                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Runtime pods share a node                    | Check how many nodes can schedule these pods. Inspect pending pods with `kubectl -n widefleet describe pods -l app=wf-runtime`. |
| A pod or setup job fails to start            | Run `kubectl -n widefleet get jobs,pods` and inspect the logs of the affected job or container.                                 |
| Deployments stay queued                      | Check the token in `widefleet-agent` and run `kubectl -n widefleet logs -l app=wf-runtime --prefix`.                            |
| The runtime reports a control token mismatch | Restore the original `widefleet-runtime` Secret for the storage you are using.                                                  |

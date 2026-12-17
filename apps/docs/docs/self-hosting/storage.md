---
title: Where Widefleet stores your data
description: Choose object storage for a self-hosted installation and identify the data and keys you need for a restore.
lastModified: 2026-12-17
---

A deployment and the data people create in an app have different lifetimes.
For example, rolling back a notes app changes its code. The notes in D1 and
photos in R2 stay in place.

| What to preserve                                                      | Where to find it                                                         |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Management settings, users and deployment records                     | PostgreSQL                                                               |
| Uploaded code, assets and private source maps                         | Deployment storage (`S3_BUCKET` in Compose, `storage.artifacts` in Helm) |
| Published apps, their D1, KV and R2 data, and the app secrets keyring | Runtime storage (`FLEET_S3_BUCKET` in Compose, `storage.fleets` in Helm) |
| Sign-in and encryption keys                                           | The control plane volume and any keys you supply separately              |

## Choose object storage

[Docker Compose](/self-hosting/installation) includes RustFS and creates the
buckets on your server. To use your own service, follow
[External services](/self-hosting/external-services#object-storage).
On [Kubernetes](/self-hosting/kubernetes), choose S3-compatible storage with
access keys or [use a service account](#use-a-kubernetes-service-account)
to access Amazon S3, Azure Blob Storage or Google Cloud Storage.

For a new S3 installation, set both names to the same dedicated bucket or use
two buckets to manage backups separately. Both configurations use the same
credentials. Grant access to read, list, write and delete objects and support
conditional writes. Pre-create the buckets or allow Widefleet to create them.

Replacing a container or pod does not require new buckets. Keep the existing
names and endpoint. Changing a name points Widefleet at a different location
without moving the data. Include all locations in a consistent
[Compose backup](/self-hosting/installation#whole-installation-backup-and-restore)
or [Kubernetes backup](/self-hosting/kubernetes#back-up-your-installation).

## Use a Kubernetes service account

On EKS, AKS and GKE, Widefleet can use your cluster's identity provider to
access storage. You can add runtime pods without copying or rotating storage
keys yourself.

Create a dedicated bucket or container. In the namespace you prepared for
Widefleet, create a service account before running Helm.

```sh
kubectl -n widefleet create serviceaccount widefleet-storage
```

Use the matching `storage` block in `values.yaml`. Replace the example names
with your own. Grant access only to the bucket or container you use. If you
use separate locations for deployment files and app data, grant access to both.

### Amazon S3 on EKS

[Associate an IAM role with the service account](https://docs.aws.amazon.com/eks/latest/userguide/pod-id-association.html)
using EKS Pod Identity. Allow `s3:ListBucket` on the bucket and `s3:GetObject`,
`s3:PutObject`, `s3:DeleteObject` and `s3:AbortMultipartUpload` on its objects.
Use the bucket's region in `region` and `endpoint`.

```yaml
storage:
  provider: s3
  serviceAccountName: widefleet-storage
  region: eu-central-1
  endpoint: https://s3.eu-central-1.amazonaws.com
  artifacts: example-widefleet
  fleets: example-widefleet
```

### Azure Blob Storage on AKS

[Connect the service account to a managed identity](https://learn.microsoft.com/en-us/azure/aks/workload-identity-deploy-cluster)
using Microsoft Entra Workload ID. Grant that identity **Storage Blob Data
Contributor** on the container. Set `azureAccount` to the storage account name.

```yaml
storage:
  provider: azure
  serviceAccountName: widefleet-storage
  azureAccount: examplecompany
  artifacts: widefleet
  fleets: widefleet
```

### Cloud Storage on GKE

[Set up Workload Identity Federation for GKE](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/workload-identity).
Grant the service account **Storage Object User** on the bucket and
`storage.buckets.get` so Widefleet can verify the bucket during installation.

```yaml
storage:
  provider: gcs
  serviceAccountName: widefleet-storage
  artifacts: example-widefleet
  fleets: example-widefleet
```

### Verify storage access

[Start Widefleet](/self-hosting/kubernetes#start-widefleet) and
[deploy your first app](/self-hosting/kubernetes#verify-the-first-deployment).
If Helm reports a storage job failure, check `kubectl -n widefleet logs job/wf-storage`
and verify the names and access grants for both storage locations.

## Control plane configuration

The following environment settings are for Compose and custom deployments. Helm sets the storage variables from `values.yaml`.

Compose sets `ARTIFACT_STORAGE_PROVIDER` and `FLEET_STORAGE_PROVIDER` from the files you select. Use the same provider for both. For Azure and Google Cloud, create the containers or buckets first.

| Provider       | Required settings                                                      | Optional settings                                               |
| -------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------- |
| `s3` (default) | `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | `S3_REGION` (default `us-east-1`)                               |
| `azure`        | `AZURE_STORAGE_ACCOUNT_NAME`, `AZURE_STORAGE_CONTAINER`                | Azure credentials described below                               |
| `gcs`          | `GCS_BUCKET`                                                           | `GOOGLE_APPLICATION_CREDENTIALS`: absolute credential file path |

Azure supports the public Azure cloud. Authentication uses exactly one of:

- An account key in `AZURE_STORAGE_ACCESS_KEY`.
- Managed identity, with optional `AZURE_CLIENT_ID` to select a user-assigned identity.
- Workload identity, with all three of `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and `AZURE_FEDERATED_TOKEN_FILE`.

For Google Cloud Storage, use Application Default Credentials. Supply a service account JSON file in `GOOGLE_APPLICATION_CREDENTIALS` or attach a service account to the VM.

## Runtime configuration

Compose supplies these settings to the runtime from the [selected storage configuration](/self-hosting/external-services#object-storage). For a custom deployment, set `FLEET_STORAGE_PROVIDER` to `s3`, `azure` or `gcs`. The default is `s3`.

| Provider | Required settings                                                                              | Optional settings                       |
| -------- | ---------------------------------------------------------------------------------------------- | --------------------------------------- |
| `s3`     | `FLEET_S3_ENDPOINT`, `FLEET_S3_BUCKET`, `FLEET_S3_ACCESS_KEY_ID`, `FLEET_S3_SECRET_ACCESS_KEY` | `FLEET_S3_REGION` (default `us-east-1`) |
| `azure`  | `AZURE_STORAGE_ACCOUNT_NAME`, `FLEET_AZURE_CONTAINER`                                          | Workload identity or account key        |
| `gcs`    | `FLEET_GCS_BUCKET`                                                                             | `GOOGLE_APPLICATION_CREDENTIALS`        |

For Azure runtime storage, choose workload identity or an account key even if the control plane uses VM managed identity. For an attached Google Cloud service account, give both services access to the metadata endpoint.

If you use `AZURE_FEDERATED_TOKEN_FILE` or `GOOGLE_APPLICATION_CREDENTIALS`, set `FLEET_CREDENTIAL_HOST_FILE` to the absolute path on the Docker host. The Compose credential overlay mounts the file at `/run/widefleet/storage-credential`. Recreate the affected containers when you replace the file.

Verify the storage connection by [deploying the starter app](/self-hosting/installation#deploy-your-first-app)
and reopening a saved note and photo. If the deployment fails, check the
permissions on deployment storage as well as runtime storage.

## Rotate the runtime encryption key

Widefleet creates a key for app secrets during setup. To rotate it, add a new
key to the existing keyring, then re-encrypt stored values. The
[control plane keys](/self-hosting/maintenance#rotate-encryption-keys) are separate.

### Prepare the new key

Take a backup first. Use your storage client to download
`organizations/widefleet/app-secrets-keyring.json` from the **runtime** bucket
or container into a private directory outside the checkout. For bundled RustFS,
use an S3 client on the Compose management network at `http://storage:9000`.

In that directory, run this Python 3 example once. It creates two copies of
the keyring with the same new key. The first key in each file encrypts new
values. All listed keys can read existing values.

```sh
umask 077
python3 - <<'PY'
import json, secrets

with open("app-secrets-keyring.json") as source:
    keys = json.load(source)["keys"]
if not keys:
    raise SystemExit("Check the original keyring before continuing")

new = {"kty": "oct", "kid": secrets.token_hex(8), "k": secrets.token_urlsafe(32)}
with open("prepared.json", "x") as output:
    json.dump({"keys": [*keys, new]}, output)
with open("active.json", "x") as output:
    json.dump({"keys": [new, *keys]}, output)
PY
```

### Activate the key

Use your storage client to overwrite the original object at the same path
in a single upload. Keep the original file in your encrypted backup.

**Docker Compose** — Upload `active.json`. From the release checkout, restart
the runtime and wait for it to report `healthy`.

```sh
docker compose --env-file release-images.env --env-file "$WF_ENV" restart runtime
docker compose --env-file release-images.env --env-file "$WF_ENV" ps runtime
```

**Kubernetes** — Upload `prepared.json` first. Run the following commands
and wait for the rollout to finish. Every pod can now read the new key
before any pod starts using it for writes.

```sh
kubectl -n widefleet rollout restart deployment/wf-runtime
kubectl -n widefleet rollout status deployment/wf-runtime
```

Upload `active.json` to the same path and run both commands again. Wait for
the second rollout to finish before proceeding.

### Re-encrypt runtime storage

Run the command for your installation once against the shared storage.

```sh
# Docker Compose
docker compose --env-file release-images.env --env-file "$WF_ENV" exec runtime platform-runtime rekey
```

```sh
# Kubernetes
kubectl -n widefleet exec deploy/wf-runtime -- platform-runtime rekey
```

Check for `0 unreadable, 0 conflicts`. Run the command again to confirm
`0 rewritten`. If a value is unreadable, check that the keyring still contains
the earlier keys. For conflicts, retry after concurrent writes finish.
Back up the active keyring with your data and remove the local working copies.

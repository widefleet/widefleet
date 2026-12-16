---
title: Storage backends
description: "Configure storage for a self-hosted Widefleet installation: S3-compatible storage, Azure Blob Storage or Google Cloud Storage, credentials and existing data."
lastModified: 2026-12-16
---

Docker Compose includes RustFS. To use your own storage, choose [an external service](/self-hosting/external-services) and prepare two buckets or containers.

- **App files** hold uploaded code, assets and private source maps.
- **Runtime storage** holds published apps and their D1, KV and R2 data. All replicas share this storage. Each app has its own resources, even when two apps use the same binding name.

Use the same provider for both locations in Compose. Include both locations in your [installation backup](/self-hosting/installation#whole-installation-backup-and-restore).

## Control plane configuration

Set `ARTIFACT_STORAGE_PROVIDER` to `s3`, `azure` or `gcs`. Configure only the selected backend. These variables supplement the existing database, authentication and platform settings.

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

## Agent and runtime configuration

Compose supplies these settings to the runtime from the [selected storage configuration](/self-hosting/external-services#object-storage). For a custom deployment, set `FLEET_STORAGE_PROVIDER` to `s3`, `azure` or `gcs`. The default is `s3`.

| Provider | Required settings                                                                              | Optional settings                       |
| -------- | ---------------------------------------------------------------------------------------------- | --------------------------------------- |
| `s3`     | `FLEET_S3_ENDPOINT`, `FLEET_S3_BUCKET`, `FLEET_S3_ACCESS_KEY_ID`, `FLEET_S3_SECRET_ACCESS_KEY` | `FLEET_S3_REGION` (default `us-east-1`) |
| `azure`  | `AZURE_STORAGE_ACCOUNT_NAME`, `FLEET_AZURE_CONTAINER`                                          | Workload identity or account key        |
| `gcs`    | `FLEET_GCS_BUCKET`                                                                             | `GOOGLE_APPLICATION_CREDENTIALS`        |

For Azure runtime storage, choose workload identity or an account key even if the control plane uses VM managed identity. For an attached Google Cloud service account, give both services access to the metadata endpoint.

If you use `AZURE_FEDERATED_TOKEN_FILE` or `GOOGLE_APPLICATION_CREDENTIALS`, set `FLEET_CREDENTIAL_HOST_FILE` to the absolute path on the Docker host. The Compose credential overlay mounts the file at `/run/widefleet/storage-credential`. Recreate the affected containers when you replace the file.

## Initialization and existing data

Give the control plane access to both locations for setup. Compose can create missing S3 buckets with the appropriate permissions. For Azure and Google Cloud, create both containers or buckets before starting Compose.

When replacing a runtime, keep its provider, endpoint, account and storage names. To move data to a new location, transfer the data before changing these settings. Review [app removal](/reference/runtime#app-removal) when setting retention rules for object versions and backups.

## Re-encrypt runtime storage

After rotating the app storage key, restart all replicas with the same keyring and the new key first. Keep earlier keys available. Run `platform-runtime rekey` inside one running runtime container. For example, with the [Kubernetes installation](/self-hosting/kubernetes), run the following command.

```sh
kubectl -n widefleet exec deploy/wf-runtime -- platform-runtime rekey
```

Check for zero unreadable values and zero conflicts. If the command fails, keep the old keys, resolve the reported problem and rerun it. Retain the keys required to restore older backups. The [control plane keyring](/self-hosting/installation#secrets-and-administrator-recovery) is separate.

For installation checks, follow [start and verify](/self-hosting/external-services#start-and-verify).

---
title: Storage backends
description: "Configure storage for a self-hosted Widefleet installation: S3-compatible storage, Azure Blob Storage or Google Cloud Storage, credentials and existing data."
lastModified: 2026-12-15
---

The control plane and app runtime support S3-compatible storage, Azure Blob Storage and Google Cloud Storage. S3 remains the default when the provider variables are omitted. The default Compose installation uses RustFS. Maintained [Compose service selections](/self-hosting/external-services) connect the same installation to existing external S3, Azure Blob or GCS resources. See [initialization and existing data](#initialization-and-existing-data) when changing storage.

| Backend              | Control plane            | Fleet runtime                  |
| -------------------- | ------------------------ | ------------------------------ |
| S3 / RustFS          | AWS S3 SDK               | Native `s3://` through workerd |
| Azure Blob           | Azure Blob SDK           | Native `az://` through workerd |
| Google Cloud Storage | Google Cloud Storage SDK | Native `gs://` through workerd |

The control plane stores uploaded modules and assets under `apps/<app-id>/`. The runtime publishes app snapshots to a separate fleet bucket or container, where workerd also persists D1, KV and R2 data. Runtime state uses `organizations/<organization-id>/` independently of agent registration. App-owned resource identities include the app UUID, so equal resource names in two apps stay separate. PostgreSQL and local runtime state still require their own storage.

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

Account keys cannot be combined with identity settings. The SDK uses the selected identity directly; it does not fall back to a developer's Azure CLI login. SAS URLs, arbitrary Blob endpoints and sovereign Azure authorities are outside this configuration contract.

GCS uses Application Default Credentials (ADC). For a portable file-based configuration, supply a service-account JSON file through `GOOGLE_APPLICATION_CREDENTIALS`. Without an explicit file, ADC resolves in each process's environment, including an attached VM service account where available. Ensure the control plane and runtime have their intended identities. The current Rust clients do not support every ADC credential-file type; external-account / Workload Identity Federation files are not a supported fleet configuration.

## Agent and runtime configuration

Set `FLEET_STORAGE_PROVIDER` independently to `s3`, `azure` or `gcs`; it also defaults to `s3`.

| Provider | Required settings                                                                                       | Optional settings                       |
| -------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `s3`     | Existing `FLEET_S3_ENDPOINT`, `FLEET_S3_BUCKET`, `FLEET_S3_ACCESS_KEY_ID`, `FLEET_S3_SECRET_ACCESS_KEY` | `FLEET_S3_REGION` (default `us-east-1`) |
| `azure`  | `AZURE_STORAGE_ACCOUNT_NAME`, `FLEET_AZURE_CONTAINER`                                                   | Workload identity or account key        |
| `gcs`    | `FLEET_GCS_BUCKET`                                                                                      | `GOOGLE_APPLICATION_CREDENTIALS`        |

All replicas use the same fleet storage settings. Leave settings for other providers unset. For Azure, use workload identity or an account key. VM managed identity alone cannot authenticate workerd.

When authentication uses `AZURE_FEDERATED_TOKEN_FILE` or `GOOGLE_APPLICATION_CREDENTIALS`, also set `FLEET_CREDENTIAL_HOST_FILE` to the absolute path of that same file on the Docker host. The Compose credential overlay mounts the host file read-only at `/run/widefleet/storage-credential` in the shared runtime and the services that need storage access. The file is not copied into an artifact or Docker image. Credential refresh must preserve the mounted file's inode; replacing the host file atomically requires recreating the affected containers. Container recreation for credential rotation is an operator procedure, not automated here.

For an attached Google Cloud service account, allow both management and the runtime to reach the metadata endpoint. App bindings use separate resource IDs within the shared fleet.

## Initialization and existing data

Artifact uploads are create-only. Writing an existing key preserves its original bytes. The runtime image supplies the loader and workerd executable.

The Compose `initialize` service creates missing S3 buckets. In Azure/GCS mode it only checks existing artifact and fleet containers/buckets; missing resources are an error. It does not create storage accounts, cloud buckets, identities or IAM bindings. This tool expects matching artifact/fleet providers and access to both locations using the control plane's credentials. The fleet name comes from `FLEET_AZURE_CONTAINER` or `FLEET_GCS_BUCKET`.

Keep the same provider, endpoint, account and bucket when replacing the runtime. Changing those settings does not move your data.

Object versions, snapshots, soft-deleted objects and retention policies are managed by the storage operator. App deletion removes routes, app snapshots, artifact files and declared R2 objects. D1 and KV data may remain in shared storage. Do not delete live storage files manually. Provider-retained historical versions also remain governed by the storage provider. Cloud replication and soft deletion do not replace a coordinated backup of PostgreSQL, fleet storage and local runtime state.

## Re-encrypt runtime storage

After rotating the app storage key, restart all replicas with the same keyring and the new key first. Keep earlier keys available. Run `platform-runtime rekey` inside one running runtime container. For example, with the [Kubernetes installation](/self-hosting/kubernetes), run the following command.

```sh
kubectl -n widefleet exec deploy/wf-runtime -- platform-runtime rekey
```

Check for zero unreadable values and zero conflicts. If the command fails, keep the old keys, resolve the reported problem and rerun it. Retain the keys required to restore older backups. The [control plane keyring](/self-hosting/installation#secrets-and-administrator-recovery) is separate.

For installation checks, follow [start and verify](/self-hosting/external-services#start-and-verify).

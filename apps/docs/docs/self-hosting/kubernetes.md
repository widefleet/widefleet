---
title: Kubernetes installation
description: Install Widefleet with Helm and scale app traffic across workerd replicas.
lastModified: 2026-12-15
---

Use this guide for a new installation. Helm runs the control plane and app builder in separate pods. Two runtime pods serve apps and process deployment jobs by default. Management and deployments still depend on the single control plane.

## Prepare the cluster

Use the chart in `infra/helm/widefleet` from the Widefleet release you are installing. You need Helm 3, kubectl, OpenSSL and an IPv4 Kubernetes cluster running version 1.33 or later with Linux x86-64 nodes. Provide a default storage class for the control plane and a network plugin that enforces NetworkPolicy.

Prepare an empty PostgreSQL database and dedicated S3-compatible storage. The chart initializes the buckets if they are missing. Allow conditional writes and read, write, list and delete access to both buckets.

Point your management hostname and wildcard app domain at an HTTPS ingress controller. It must preserve the Host header and set `X-Forwarded-Proto` to `https`. Each runtime pod must be able to reach the HTTPS app URLs to verify access changes. Restrict initial access to the installing administrator. The first person to finish setup becomes the owner.

## Install

Check the selected cluster with `kubectl config current-context`. Set `DATABASE_URL`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` in your shell. Supply a certificate covering both hostnames in the example, or change the names to match your certificate.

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

Save the following as `values.yaml`. Set both images to the matching control plane and runtime references from your release's image manifest. Replace the example domains and storage endpoint. Use distinct bucket names for each installation.

```yaml
images:
  controlPlane: docker.io/widefleet/control-plane:0.8.0
  runtime: docker.io/widefleet/runtime:0.8.0
platformHost: platform.example.test
appDomain: apps.example.test
ingress:
  tlsSecret: widefleet-tls
storage:
  endpoint: https://storage.example.test
  region: us-east-1
  artifacts: widefleet-artifacts
  fleets: widefleet-fleets
controlPlane:
  env:
    LOGIN_CODE_DELIVERY: console
runtimeReplicas: 2
```

Run these commands from the release checkout.

```sh
helm upgrade --install wf infra/helm/widefleet -n widefleet -f values.yaml --wait
kubectl -n widefleet get pods -o wide
```

Open the management hostname and create the owner account. In console mode, users with access to the control plane logs can read sign-in codes. Restrict log access and read the first code with `kubectl -n widefleet logs deploy/wf-control -c control`. Follow [company sign-in](/guides/company-sign-in) to configure access for your team.

## Enable deployments

In **Settings → Agents**, register an agent. Copy its one-time token into `PLATFORM_AGENT_TOKEN` in your shell.

```sh
kubectl -n widefleet create secret generic widefleet-agent \
  --from-literal=PLATFORM_AGENT_TOKEN="${PLATFORM_AGENT_TOKEN:?}"
unset PLATFORM_AGENT_TOKEN
printf '\nagentSecret: widefleet-agent\n' >> values.yaml
helm upgrade wf infra/helm/widefleet -n widefleet -f values.yaml --wait
```

Kubernetes rolls out the runtime pods with the same agent token. Each replica connects to `wf-control:3000` for management requests and claims deployment jobs using that token. Register one agent for the installation. Scaling requires no additional tokens or Kubernetes API permissions.

Verify that the agent checks in, then deploy an app and open its HTTPS URL. If deployments stay queued, check `kubectl -n widefleet logs -l app=wf-runtime --prefix` and the token stored in `widefleet-agent`. Management remains accessible even when no runtime pod is available.

## Scale and operate

Change `runtimeReplicas` in `values.yaml` and repeat the Helm upgrade. Check placement with `kubectl -n widefleet get pods -l app=wf-runtime -o wide`. Each replica uses local scratch space and shares app data through the fleet bucket.

- **Previews** share the app wildcard. For example, the `review` preview of `notes` uses `review-notes.apps.example.test`.
- **Runtime updates** use the release chart and matching images. Change the image references in `values.yaml` and repeat the Helm upgrade with `--wait`. Kubernetes starts a replacement pod before removing a ready one. Allow capacity for one extra runtime pod. Track the rollout with `kubectl -n widefleet rollout status deployment/wf-runtime` and check the connected versions with `widefleet runtime status`.
- **Rollback** to a compatible release with `helm history wf -n widefleet` followed by `helm rollback wf REVISION -n widefleet --wait`. Replace `REVISION` with the previous Helm revision. Check the release notes for storage or database migrations before rolling back. Helm cannot undo those migrations.
- **Startup failures** can be investigated with `kubectl -n widefleet get jobs,pods` and the logs of the failing job or container. For a control token mismatch, restore the original runtime Secret. Generating a new token cannot unlock existing storage.
- **Backups** must include PostgreSQL, both buckets, the control plane volume and the installation Secrets. The chart retains its control plane claim on uninstall. To reuse it, set `controlPlane.existingClaim` to the retained claim name.

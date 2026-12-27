---
title: Install Widefleet on Kubernetes
description: Use Helm to run Widefleet across Kubernetes nodes, deploy a first app and scale the pods that serve it.
sidebar:
  label: Kubernetes (Helm)
lastModified: 2026-12-28
---

One Helm release serves all your team's apps. You manage the cluster and
storage. Colleagues sign in to Widefleet and publish apps without a Kubernetes
account or a Helm release per app.

If you need a new cluster, [compare the cloud installers](/self-hosting/cloud). They also provision PostgreSQL, storage and HTTPS.

The example runs two copies of the app runtime. With two eligible nodes,
Kubernetes places one on each. If a pod fails, the other ready pod can
serve the same apps and read their data while Kubernetes replaces it.

## Prepare the cluster

Use Helm 3.8 or later and `kubectl`. Helm downloads the chart from
[Docker Hub](https://hub.docker.com/r/widefleet/widefleet). The example uses [Widefleet v0.10.0](https://github.com/widefleet/widefleet/releases/tag/v0.10.0). Helm takes the version number without the leading `v`.

| Prepare                       | What the example uses                                                                                                         |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Cluster                       | Kubernetes 1.33 or later, Linux x86-64 nodes, IPv4, a default storage class and a network plugin that enforces NetworkPolicy  |
| Management data               | An empty PostgreSQL database and a persistent volume for the control plane                                                    |
| App data and deployment files | A dedicated S3-compatible bucket with read, write, conditional write, list and delete access                                  |
| DNS and TLS                   | `platform.example.test` and `*.apps.example.test` pointing at your ingress controller, with a certificate covering both names |

Replace the example hosts with your own. The ingress controller must preserve
the `Host` header and set `X-Forwarded-Proto` to `https`.

Check `kubectl config current-context` before creating resources. Restrict
access to setup until you create the owner account.

## Install

### Create the namespace and secrets

Set `DATABASE_URL`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` in your shell.
Use your certificate chain and private key in the TLS command.

```sh
kubectl create namespace widefleet
kubectl -n widefleet create secret tls widefleet-tls --cert=fullchain.pem --key=privkey.pem
kubectl -n widefleet create secret generic widefleet-credentials \
  --from-literal=DATABASE_URL="${DATABASE_URL:?}" \
  --from-literal=S3_ACCESS_KEY_ID="${S3_ACCESS_KEY_ID:?}" \
  --from-literal=S3_SECRET_ACCESS_KEY="${S3_SECRET_ACCESS_KEY:?}"
```

Helm connects the runtime pods to the control plane automatically and reuses
the same token on upgrades.

For GitOps, [prepare stable credentials](#use-gitops-without-rotating-credentials) before the first sync.

### Configure the Helm release

Create `values.yaml`. The chart selects the control plane and runtime images
for the chosen version. Replace the sample hosts, storage endpoint, region and owner email. Use the names of the buckets you prepared. The example uses
one bucket for both purposes. To manage them separately, set `artifacts` to the
deployment bucket and `fleets` to the runtime bucket.

If your cluster has
several ingress controllers, set `ingress.className` to the one that serves your hosts.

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

### Start Widefleet

```sh
VERSION=0.10.0
helm upgrade --install wf oci://registry-1.docker.io/widefleet/widefleet \
  --version "${VERSION:?}" -n widefleet -f values.yaml --wait
kubectl -n widefleet get pods -o wide
```

Check that `wf-control`, `wf-builder` and two `wf-runtime` pods are ready.

### Sign in as the owner

With `ownerEmail`, Helm creates a private setup link. Read it in a private terminal.

```sh
kubectl -n widefleet get secret wf-bootstrap -o jsonpath='{.data.setup-url}' | base64 -d
echo
```

Anyone with the link can claim the owner account. Open it and choose **Create
passkey**. Follow your device's prompts. If you cancel, reopen the same link.
It works once and stays valid until you register the passkey.

## Verify the first deployment

[Create the starter app](/self-hosting/installation#deploy-your-first-app)
on your computer using the same management URL. Once you can reopen a saved
note and its photo, [connect company sign-in](/guides/company-sign-in) and
[share the app](/guides/applications#choose-who-can-open-it) with a colleague.

The wildcard DNS record and certificate also cover [previews](/reference/previews)
such as `review-notes.apps.example.test`.

## Scale and operate

### Use GitOps without rotating credentials

When Helm can read the cluster, it reuses the connection and bootstrap Secrets on upgrade. An offline `helm template` run generates new values each time. Supply stable Secrets through your secret manager before the first sync.

- Set `connectionSecret` to a Secret with a `runtime-token` key. Generate its value once with `printf 'runtime_widefleet.%s' "$(openssl rand -hex 32)"`. Keep the token out of Git.
- Set `bootstrapSecret` to a Secret containing the original `bootstrap.json` and omit `ownerEmail`. Preserve the setup link from the same render. A newly generated link cannot claim an account initialized with an earlier token.

To rotate the connection token, update the Secret and restart both deployments with `kubectl -n widefleet rollout restart deployment/wf-control deployment/wf-runtime`. Keep the current token on rollback.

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

### What happens during a control plane restart?

The runtime pods keep serving published apps. People using company sign-in
can authenticate directly with your identity provider. With Widefleet sign-in,
new logins and membership checks resume when the control plane is ready.

The chart runs one control plane pod and one builder pod. Wait for the
control plane to be ready before managing apps or starting a deployment.

### Update the runtime

Back up the installation and check the release notes. Keep the existing storage
names and Secrets. Set `VERSION` to the target release number. Remove any
`images` overrides in `values.yaml` if you want the new chart to select both images.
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

A PostgreSQL backup alone cannot restore app files or sign-in keys. Take a consistent backup of all four locations.

| Back up                                                | What you recover                                                           |
| ------------------------------------------------------ | -------------------------------------------------------------------------- |
| PostgreSQL                                             | Users, configuration and deployment records                                |
| Every [object storage location](/self-hosting/storage) | App code, databases, files and the secrets keyring                         |
| Control plane volume                                   | Signing and encryption keys                                                |
| Installation Secrets and release configuration         | Credentials, addresses and the settings needed to reconnect the components |

Record the version and your Helm values or cloud deployment inputs. Restrict access to backups and test recovery in an isolated environment before relying on them.

By default, Helm retains the control plane volume claim on uninstall. To reuse it, set
`controlPlane.existingClaim` to the retained claim name.

### Troubleshoot setup

| Symptom                           | What to check                                                                                                                             |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime pods share a node         | Check how many nodes can schedule these pods. Inspect pending pods with `kubectl -n widefleet describe pods -l app=wf-runtime`.           |
| A pod or setup job fails to start | Run `kubectl -n widefleet get jobs,pods` and inspect the logs of the affected job or container.                                           |
| Deployments stay queued           | Check that the runtime pods are ready. Run `kubectl -n widefleet logs -l app=wf-runtime --prefix` and check connectivity to `wf-control`. |

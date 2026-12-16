---
title: Kubernetes installation
description: Install Widefleet with Helm, deploy your first app and scale app traffic across nodes.
lastModified: 2026-12-16
---

Install Widefleet once on your Kubernetes cluster. Teams can then publish and
update internal apps with their Widefleet accounts, without Kubernetes access
or a Helm release for each app.

The chart starts two runtime pods that serve the same apps and share their
data. You can add replicas as traffic grows and update the runtime one pod
at a time.

## Prepare the cluster

Start with Helm 3, `kubectl`, OpenSSL and a checkout of the [Widefleet release](https://github.com/widefleet/widefleet/releases)
you want to install. Run the commands from the repository root.

- **Cluster.** Use Kubernetes 1.33 or later with IPv4, Linux x86-64 nodes, a default storage class and a network plugin that enforces NetworkPolicy.
- **Storage.** Prepare an empty PostgreSQL database and two dedicated S3-compatible buckets. Grant read, write, list and delete access, including conditional writes. Widefleet can create the buckets if you grant that permission.
- **HTTPS.** Point `platform.example.test` and `*.apps.example.test` at your ingress controller. Replace these examples throughout with names covered by your certificate. Preserve the `Host` header and set `X-Forwarded-Proto` to `https`. The runtime pods use the app URLs to verify access changes.

Keep setup private until you create the owner account. Check the target cluster
with `kubectl config current-context`.

## Install

Set `DATABASE_URL`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` in your shell.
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

[Verify the image manifest](/self-hosting/installation#pull-the-release-images).
Copy the full image references, including their digests, from `release-images.env`
into `values.yaml`. Use `PLATFORM_CONTROL_PLANE_IMAGE` for `controlPlane` and
`PLATFORM_RUNTIME_IMAGE` for `runtime`. Set your hosts, endpoint and bucket names.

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
  artifacts: widefleet-artifacts
  fleets: widefleet-fleets
controlPlane:
  env:
    LOGIN_CODE_DELIVERY: console
runtimeReplicas: 2
```

```sh
helm upgrade --install wf infra/helm/widefleet -n widefleet -f values.yaml --wait
kubectl -n widefleet get pods -o wide
```

Look for one ready control plane pod, one builder pod and two runtime pods.
Open your management URL and request a sign-in code for the owner account.
This example sends codes to the control plane log. Restrict log access to
administrators and read your code with the following command.

```sh
kubectl -n widefleet logs deploy/wf-control -c control --since=5m
```

Finish setup and configure [company sign-in](/guides/company-sign-in) for your team.

## Enable deployments

Register one agent in **Settings → Agents**. All runtime pods use this registration,
including replicas you add later. Copy the token into `PLATFORM_AGENT_TOKEN` in your shell.

```sh
kubectl -n widefleet create secret generic widefleet-agent \
  --from-literal=PLATFORM_AGENT_TOKEN="${PLATFORM_AGENT_TOKEN:?}"
unset PLATFORM_AGENT_TOKEN
printf '\nagentSecret: widefleet-agent\n' >> values.yaml
helm upgrade wf infra/helm/widefleet -n widefleet -f values.yaml --wait
```

Refresh **Settings → Agents** and check for a recent **Last seen** time.

## Verify the first deployment

Ask a team member to [install the CLI and create the starter app](/getting-started/installation#install-the-cli).
At **Connect and deploy**, have them sign in with `widefleet login --url https://platform.example.test`
using your management hostname. They can now run `pnpm check` and `widefleet deploy`
from the project directory.

Open the printed app URL, sign in and save a note with a photo. Reload the page
to check that both are there. The same wildcard certificate covers
[previews](/reference/previews), such as `review-notes.apps.example.test`.

## Scale and operate

### Add capacity

Increase `runtimeReplicas` in `values.yaml`. Apply the change and check which
nodes serve your apps.

```sh
helm upgrade wf infra/helm/widefleet -n widefleet -f values.yaml --wait
kubectl -n widefleet get pods -l app=wf-runtime -o wide
```

Check the **READY** and **NODE** columns, then reopen the starter app. Your
note and photo should still be there without redeploying the app.

`runtimeReplicas` scales app traffic. The control plane and builder each run
in one pod. During a control plane restart, the runtime keeps serving
[published apps](/reference/runtime#activation-and-recovery).

### Update the runtime

Use the chart and image references from the same release. Update `values.yaml`
and repeat the Helm upgrade above. Allow room for one extra runtime pod so
Kubernetes can bring its replacement online before retiring an existing pod.

```sh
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

Back up PostgreSQL, both buckets, the control plane volume and the installation
Secrets together. Keep the original `widefleet-runtime` Secret with the backup.
Helm retains the control plane volume claim on uninstall. To reuse it, set
`controlPlane.existingClaim` to the retained claim name.

### Troubleshoot setup

| Symptom                                      | What to check                                                                                        |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| A pod or setup job fails to start            | Run `kubectl -n widefleet get jobs,pods` and inspect the logs of the affected job or container.      |
| Deployments stay queued                      | Check the token in `widefleet-agent` and run `kubectl -n widefleet logs -l app=wf-runtime --prefix`. |
| The runtime reports a control token mismatch | Restore the original `widefleet-runtime` Secret for the storage you are using.                       |

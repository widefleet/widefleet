---
title: Install Widefleet on Kubernetes
description: Use Helm to run Widefleet across Kubernetes nodes, deploy a first app and scale the pods that serve it.
lastModified: 2026-12-20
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

Keep the `widefleet-runtime` Secret with this installation. Use the same
Secret when you update the chart or restore the data.

### Configure the Helm release

[Verify the image manifest](/self-hosting/installation#pull-the-release-images)
and copy the two image references including their digests from `release-images.env`
into `values.yaml`. Use the names of the buckets you prepared. The example uses
one bucket for both purposes. To manage them separately, set `artifacts` to the
deployment bucket and `fleets` to the runtime bucket.

Replace `owner@example.com` with the first owner's email address. If you already
supply an owner in `bootstrapSecret`, omit `ownerEmail`. If your cluster has
several ingress controllers, set `ingress.className` to the one that serves
your hosts.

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
ownerEmail: owner@example.com
runtimeReplicas: 2
```

If your GitOps tool runs `helm template`, each render generates a new link.
The installation accepts only the original one. Instead, [generate the token
and hash once](/self-hosting/external-services#give-the-owner-a-one-time-passkey-link)
and store `bootstrap.json` in a Kubernetes Secret. Set `bootstrapSecret` to
its name, omit `ownerEmail` and keep the original link for setup. Use a
pre-created `connectionSecret` for the runtime token as well.

If you prefer the setup form, omit both `ownerEmail` and `bootstrapSecret`.
To receive sign-in codes in the control plane log, restrict log access to
administrators and add this to `values.yaml`:

```yaml
controlPlane:
  env:
    LOGIN_CODE_DELIVERY: console
```

### Start Widefleet

```sh
helm upgrade --install wf infra/helm/widefleet -n widefleet -f values.yaml --wait
kubectl -n widefleet get pods -o wide
```

Check that `wf-control`, `wf-builder` and two `wf-runtime` pods are ready.

### Sign in as the owner

**With `ownerEmail`**, open the private setup link for your release. The
following command prints the link for `wf`.

```sh
kubectl -n widefleet get secret wf-bootstrap -o jsonpath='{.data.setup-url}' | base64 -d
echo
```

Keep the link private. Anyone with it can claim the owner account.
Choose **Create passkey** and follow your device's prompts. The link stays
valid until you successfully register a passkey with it. If you cancel,
open the same link to try again. Once your workspace opens, you can't
reuse the link. You can open apps you have access to with your passkey.
You don't need to configure email delivery or read a code from the logs.

**With the setup form**, open `https://platform.example.test` using your
management hostname. Enter your organization, name and email address,
then request a sign-in code. If you enabled console delivery, read it from
the control plane log. Keep the output private.

```sh
kubectl -n widefleet logs deploy/wf-control -c control --since=5m
```

Enter the code to sign in.

### Recover a lost administrator passkey

If passkeys are the only sign-in method, replace `owner@example.com` with
the existing administrator's email and run this in a private terminal.

```sh
kubectl -n widefleet exec deploy/wf-control -c control -- node tools/recover.ts owner@example.com
```

Open the one-use recovery link and choose **Create new passkey** within
ten minutes. Once you're signed in, remove the lost key under **Your
account → Passkeys**. The original setup link stays consumed.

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

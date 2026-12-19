#!/usr/bin/env bash
# Run in a disposable Linux installer with a kubeconfig for the new cluster.
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/../.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"
# The release manifest pins both images. Never execute it as a shell script.
version=$(jq -er '.version' "$root/package.json")
manifest="widefleet-images-$version.env"
for asset in "$manifest" "$manifest.sha256"; do
  curl -fsSL --retry 3 "https://github.com/widefleet/widefleet/releases/download/v$version/$asset" -o "$asset"
done
sha256sum -c "$manifest.sha256"
control=$(sed -nE 's|^PLATFORM_CONTROL_PLANE_IMAGE=(docker.io/widefleet/control-plane@sha256:[0-9a-f]{64})$|\1|p' "$manifest")
runtime=$(sed -nE 's|^PLATFORM_RUNTIME_IMAGE=(docker.io/widefleet/runtime@sha256:[0-9a-f]{64})$|\1|p' "$manifest")
: "${control:?}" "${runtime:?}" "${OWNER_EMAIL:?}" "${PLATFORM_HOST:?}" "${APP_DOMAIN:?}" "${STORAGE_NAME:?}" "${DATABASE_URL:?}"
wf() { kubectl -n widefleet "$@"; }
kubectl create namespace widefleet --dry-run=client -o yaml | kubectl apply -f -
wf create serviceaccount widefleet-storage --dry-run=client -o yaml | wf apply -f -
storage=(--set-string "storage.provider=$PROVIDER,storage.serviceAccountName=widefleet-storage")
database=()
case "$PROVIDER" in
  s3)
    storage+=(--set-string "storage.region=$AWS_REGION,storage.endpoint=https://s3.$AWS_REGION.amazonaws.com")
    curl -fsSL --retry 3 "https://truststore.pki.rds.amazonaws.com/$AWS_REGION/$AWS_REGION-bundle.pem" -o postgres-ca.pem
    database+=(--from-file=postgres-ca.pem)
    ;;
  azure)
    storage+=(--set-string "storage.azureAccount=$AZURE_ACCOUNT")
    wf annotate serviceaccount widefleet-storage "azure.workload.identity/client-id=$STORAGE_CLIENT_ID" --overwrite
    ;;
  *) exit 1 ;;
esac
printf %s "$DATABASE_URL" > DATABASE_URL
unset DATABASE_URL
wf create secret generic widefleet-credentials --from-file=DATABASE_URL "${database[@]}" --dry-run=client -o yaml | wf apply --server-side -f -
jq -n --arg email "$OWNER_EMAIL" '{owner:{email:$email,name:"Administrator"}}' > bootstrap.json
wf create secret generic widefleet-bootstrap --from-file=bootstrap.json --dry-run=client -o yaml | wf apply --server-side -f -

# Reuse both credentials on retries and upgrades.
if [[ -z $(wf get secret widefleet-runtime --ignore-not-found -o name) ]]; then
  openssl rand -hex 32 | tr -d '\n' > control-token
  jq -n --rawfile token control-token '{organizationId:"widefleet",controlToken:$token}' > installation.json
  wf create secret generic widefleet-runtime --from-file=control-token --from-file=installation.json
fi
if [[ -z $(wf get secret widefleet-agent --ignore-not-found -o name) ]]; then
  printf 'agent_%s' "$(openssl rand -hex 32)" > PLATFORM_AGENT_TOKEN
  wf create secret generic widefleet-agent --from-file=PLATFORM_AGENT_TOKEN
fi

helm upgrade --install wf "$root/infra/helm/widefleet" --namespace widefleet --wait --timeout 20m \
  --set-string "images.controlPlane=$control,images.runtime=$runtime" \
  --set-string "platformHost=$PLATFORM_HOST,appDomain=$APP_DOMAIN" \
  --set-string "storage.artifacts=$STORAGE_NAME,storage.fleets=$STORAGE_NAME" "${storage[@]}" \
  --set-string 'bootstrapSecret=widefleet-bootstrap,agentSecret=widefleet-agent' \
  --set-string controlPlane.env.LOGIN_CODE_DELIVERY=console --set ingress.enabled=false

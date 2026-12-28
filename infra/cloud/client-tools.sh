#!/usr/bin/env bash
# Embedded in the disposable AWS and Azure installers at release time.
set -euo pipefail
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
export KUBECONFIG="$work/kubeconfig" PATH="$work:$work/linux-amd64:$PATH"
curl -fsSL --retry 3 https://get.helm.sh/helm-v3.19.0-linux-amd64.tar.gz -o helm.tgz
echo 'a7f81ce08007091b86d8bd696eb4d86b8d0f2e1b9f6c714be62f82f96a594496  helm.tgz' | sha256sum -c
archive=$(command -v tar || command -v bsdtar)
"$archive" xzf helm.tgz linux-amd64/helm

chart=oci://registry-1.docker.io/widefleet/widefleet

# The database is private. Stream the admin credential to a temporary client
# inside the cluster so neither the pod spec nor Helm ever stores it.
grant_database() (
  pod="grant-$$-$RANDOM"
  kubectl run "$pod" -n widefleet --image=postgres:17-bookworm --restart=Never \
    --command -- sleep 900 </dev/null
  trap 'kubectl delete -n widefleet pod "$pod" --ignore-not-found --wait=false' EXIT
  kubectl wait -n widefleet --for=condition=Ready "pod/$pod" --timeout=5m </dev/null

  # A new node can report Ready before the API server can open a TLS stream
  # to its kubelet. Probe that path without consuming or replaying the grants.
  deadline=$((SECONDS + 120))
  until kubectl exec -n widefleet "$pod" --request-timeout=10s -- true </dev/null; do
    if (( SECONDS >= deadline )); then
      echo "Timed out opening a Kubernetes exec stream to $pod" >&2
      exit 1
    fi
    sleep 5
  done

  kubectl exec -n widefleet -i "$pod" -- sh -ec '
    IFS= read -r ca
    IFS= read -r PGPASSWORD
    test -n "$PGPASSWORD"
    export PGPASSWORD PGSSLMODE=verify-full PGSSLROOTCERT=/etc/ssl/certs/ca-certificates.crt
    if [ -n "$ca" ]; then
      export PGSSLROOTCERT=/tmp/postgres-ca.pem
      printf %s "$ca" | base64 -d > "$PGSSLROOTCERT"
    fi
    exec psql -X -v ON_ERROR_STOP=1 -h "$1" -U "$2" -d "$3"
  ' -- "$PGHOST" "$1" "$2"
)

values=(--version "$VERSION" --namespace widefleet --wait --timeout 15m
  --set-literal "ownerEmail=$OWNER_EMAIL"
  --set createServiceAccounts=true,storage.initialize=false
  --set-string storage.serviceAccountName=widefleet-storage,controlPlane.serviceAccountName=widefleet-control
  --set-string "storage.artifacts=$STORAGE_NAME,storage.fleets=$STORAGE_NAME")

setup_url() {
  kubectl -n widefleet get secret wf-bootstrap -o jsonpath='{.data.setup-url}' | base64 -d
}

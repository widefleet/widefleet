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
curl -fsSL --retry 3 https://dl.k8s.io/release/v1.35.3/bin/linux/amd64/kubectl -o kubectl
echo 'fd31c7d7129260e608f6faf92d5984c3267ad0b5ead3bced2fe125686e286ad6  kubectl' | sha256sum -c
chmod 700 kubectl

chart=oci://registry-1.docker.io/widefleet/widefleet

# The database is private. Stream the admin credential to a temporary client
# inside the cluster so neither the pod spec nor Helm ever stores it.
grant_database() {
  kubectl run "grant-$$" -n widefleet --image=postgres:17-bookworm --restart=Never \
    --pod-running-timeout=5m --rm -i --quiet --command -- sh -ec '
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
}

values=(--version "$VERSION" --namespace widefleet --wait --timeout 15m
  --set-literal "ownerEmail=$OWNER_EMAIL"
  --set createServiceAccounts=true,storage.initialize=false
  --set-string storage.serviceAccountName=widefleet-storage,controlPlane.serviceAccountName=widefleet-control
  --set-string "storage.artifacts=$STORAGE_NAME,storage.fleets=$STORAGE_NAME")

setup_url() {
  kubectl -n widefleet get secret wf-bootstrap -o jsonpath='{.data.setup-url}' | base64 -d
}

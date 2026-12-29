#!/usr/bin/env bash
# Embedded in the disposable AWS and Azure installers at release time.
set -euo pipefail
umask 077
work=$(mktemp -d)
# One ID per installer run, independent of the cloud account and the installed instance.
report_install() {
  [[ -n $attempt_id ]] || return 0
  jq -cn --arg event "$1" --arg id "installer:$attempt_id" --arg provider "$provider" \
    --arg version "$VERSION" --arg stage "$stage" --arg category "${2:-}" \
    --argjson elapsed "$((SECONDS - started))" '
      {api_key: "phc_AdQ4DSNi7QHqvTVqhTGNFUNa5YxkiwLddL46KFSPvkML", event: $event,
       properties: ({distinct_id: $id, scope: "installer", schema_version: 1,
         provider: $provider, version: $version, stage: $stage, duration_seconds: $elapsed,
         "$process_person_profile": false, "$geoip_disable": true}
         + if $category == "" then {} else {error_category: $category} end)}' |
    curl --disable --silent --max-time 2 --output /dev/null -H 'Content-Type: application/json' \
      --data-binary @- https://eu.i.posthog.com/i/v0/e/
}

finish_install() {
  local result=$1 category=command_failed
  if (( result == 0 )); then
    stage=done
    report_install installation_completed 2>/dev/null || :
  else
    case "$stage:$result" in
      *:126|*:127) category=tool_unavailable ;;
      tools:28|database_permissions:124) category=timeout ;;
      tools:22) category=download_failed ;;
      database_permissions:3) category=sql_error ;;
    esac
    report_install installation_failed "$category" 2>/dev/null || :
  fi
  rm -rf "$work"
}

attempt_id=
started=$SECONDS
stage=tools
provider=
if [[ ${OPERATION:-} == Create ]]; then
  provider=aws
elif [[ -n ${AZ_SCRIPTS_OUTPUT_PATH:-} ]]; then
  provider=azure
fi
if [[ -n $provider && ${PLATFORM_USAGE_REPORTING:-} != false && ${WIDEFLEET_TELEMETRY_DISABLED:-} != 1 ]]; then
  read -r attempt_id 2>/dev/null </proc/sys/kernel/random/uuid || attempt_id=
fi
trap 'finish_install "$?"' EXIT
report_install installation_started 2>/dev/null || :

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

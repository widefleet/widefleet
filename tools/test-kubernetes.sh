#!/usr/bin/env bash
# Use a local Kind cluster with two schedulable nodes and preloaded release,
# postgres:18.1 and rustfs/rustfs:1.0.1 images. Never inherit a default context.
set -euo pipefail

cluster=${1:?Pass the name of the local Kind cluster}
: "${PLATFORM_CONTROL_PLANE_IMAGE:?Set the control plane image}"
: "${PLATFORM_RUNTIME_IMAGE:?Set the runtime image}"
scratch=$(mktemp -d)
export KUBECONFIG="$scratch/config"
kind get kubeconfig --name "$cluster" >"$KUBECONFIG"
test "$(kubectl config current-context)" = "kind-$cluster"
namespace="widefleet-test-$(openssl rand -hex 5)"
kubectl create namespace "$namespace"
cluster_command() { kubectl -n "$namespace" "$@"; }
cleanup() {
  if [[ -n ${forward_pid:-} ]]; then kill "$forward_pid" 2>/dev/null || true; fi
  kubectl delete namespace "$namespace" --wait=false
  rm -rf "$scratch"
}
trap cleanup EXIT

cluster_command create deployment pg --image=postgres:18.1 --dry-run=client -o yaml |
  kubectl set env --local -f - POSTGRES_PASSWORD=pg-local -o yaml | kubectl apply -f -
cluster_command expose deployment pg --port=5432
cluster_command create deployment storage --image=rustfs/rustfs:1.0.1 --dry-run=client -o yaml |
  kubectl set env --local -f - RUSTFS_ACCESS_KEY=local-tests RUSTFS_SECRET_KEY=local-tests-only \
    RUSTFS_ADDRESS=:9000 RUSTFS_CONSOLE_ENABLE=false -o yaml | kubectl apply -f -
cluster_command expose deployment storage --port=9000
cluster_command rollout status deploy/storage --timeout=90s
cluster_command create secret generic widefleet-credentials \
  --from-literal=DATABASE_URL=postgres://postgres:pg-local@pg/postgres \
  --from-literal=S3_ACCESS_KEY_ID=local-tests --from-literal=S3_SECRET_ACCESS_KEY=local-tests-only
key=$(openssl rand -hex 32)
cluster_command create secret generic widefleet-runtime --from-literal=control-token="$key" \
  --from-literal=installation.json="{\"organizationId\":\"widefleet\",\"controlToken\":\"$key\"}"
cluster_command create secret generic fixture \
  --from-literal=bootstrap.json='{"owner":{"email":"owner@example.test","name":"Test Owner"}}'
cat >"$scratch/values.yaml" <<EOF
images:
  controlPlane: "$PLATFORM_CONTROL_PLANE_IMAGE"
  runtime: "$PLATFORM_RUNTIME_IMAGE"
platformHost: platform.example.test
appDomain: apps.example.test
bootstrapSecret: fixture
storage:
  endpoint: http://storage:9000
ingress:
  tlsSecret: example-tls
controlPlane:
  env:
    LOGIN_CODE_DELIVERY: console
    PLATFORM_USAGE_REPORTING: "false"
    PLATFORM_CRASH_REPORTING: "false"
EOF
chart=infra/helm/widefleet
helm lint "$chart" -f "$scratch/values.yaml"
install_chart() {
  helm upgrade --install wf "$chart" -n "$namespace" --wait -f "$scratch/values.yaml" "$@"
}
install_chart
# Sign a disposable owner session with the installation's own authentication service.
token=$(cluster_command exec -i deploy/wf-control -c control -- node --input-type=module <<'JS'
import { prepareInstallation } from "./src/lib/server/runtime-initialization.ts";
import { createAuthentication } from "./src/lib/server/auth.ts";
import { readInstallation } from "./src/lib/server/installation-store.ts";
const {database, configuration, keys} = await prepareInstallation();
const {ownerId: sub} = await readInstallation(database.db);
const auth = createAuthentication(configuration, database.db, {encryption: keys.encryption});
const now = Math.floor(Date.now()/1000);
const {token} = await auth.api.signJWT({body:{payload:{
  sub, reference_id: "user:" + sub, aud: configuration.PLATFORM_URL + "/api/v1",
  iss: configuration.PLATFORM_URL + "/api/auth", iat: now, exp: now + 900,
  scope:"platform:read platform:write network:manage"
}}});
console.log(token);
await database.close();
JS
)
forward_control() {
  if [[ -n ${forward_pid:-} ]]; then kill "$forward_pid" 2>/dev/null || true; fi
  : >"$scratch/ports"
  kubectl -n "$namespace" port-forward deploy/wf-control :3000 >"$scratch/ports" &
  forward_pid=$!
  for _ in {1..100}; do
    if grep -q '127.0.0.1:.* -> 3000' "$scratch/ports"; then break; fi
    sleep 0.1
  done
  api=$(sed -n 's|^Forwarding from 127.0.0.1:\([0-9]*\) -> 3000$|http://127.0.0.1:\1/api/v1|p' "$scratch/ports")
  test -n "$api"
}
request() {
  curl -fsS -H 'Host: platform.example.test' -H 'Origin: https://platform.example.test' \
    -H 'X-Forwarded-Proto: https' -H "Authorization: Bearer $token" "$@"
}
forward_control
request "$api/settings" | jq -e '.activation.state == "active"'
agent=$(request --json '{"name":"kind"}' "$api/agents" | jq -er .token)
cluster_command create secret generic agent --from-literal=PLATFORM_AGENT_TOKEN="$agent"
install_chart --set agentSecret=agent
# Keep the original port-forward. Registering and losing the executor must
# leave the same control pod serving authenticated management requests.
cluster_command scale deploy/wf-executor --replicas=0
cluster_command wait --for=delete pod -l app=wf-executor --timeout=90s
request --max-time 5 "$api/me" >/dev/null
cluster_command rollout restart deploy/wf-control
cluster_command rollout status deploy/wf-control --timeout=90s
forward_control
request --max-time 5 "$api/me" >/dev/null
cluster_command scale deploy/wf-executor --replicas=1
cluster_command rollout status deploy/wf-executor --timeout=120s
request "$api/settings" | jq -e '.activation.state == "active"'
app=$(request --json '{"slug":"notes","displayName":"Notes"}' "$api/apps" | jq -er .id)
session=$(request --json '{"manifest":{}}' "$api/apps/$app/assets-upload-session" | jq -er .id)
cat >"$scratch/worker.js" <<'JS'
import { WorkerEntrypoint } from "cloudflare:workers";
export class UserConnection extends WorkerEntrypoint {
  status() { return {setup: "ready", connection: "disconnected", account: null}; }
}
export default {
  async fetch(request, env) {
    if (request.method === "POST") {
      await env.DB.exec("CREATE TABLE notes(value TEXT); INSERT INTO notes VALUES('stored');");
      await env.KV.put("key", "saved");
      await env.FILES.put("photo", "file");
    }
    return Response.json([
      await env.DB.prepare("SELECT value FROM notes").first("value"),
      await env.KV.get("key"),
      await (await env.FILES.get("photo")).text()
    ]);
  }
};
JS
cat >"$scratch/metadata" <<EOF
{"main_module":"worker.js","entrypoints":["UserConnection"],"compatibility_date":"2026-10-01","compatibility_flags":[],
 "assets":{"upload_session":"$session","binding":"ASSETS"},
 "bindings":[{"type":"d1","name":"DB","database_name":"notes"},
             {"type":"kv_namespace","name":"KV","id":"notes"},
             {"type":"r2_bucket","name":"FILES","bucket_name":"files"}]}
EOF
deployment=$(request -X PUT -H "Idempotency-Key: $(node -p 'crypto.randomUUID()')" \
  -F "metadata=<$scratch/metadata" -F "worker.js=@$scratch/worker.js;type=application/javascript+module" \
  "$api/apps/$app/worker" | jq -er .id)
for _ in {1..90}; do
  active=$(request "$api/apps/$app" | jq -r .activeDeploymentId)
  if [[ "$active" == "$deployment" ]]; then break; fi
  sleep 1
done
test "$active" = "$deployment"

# The synthetic owner needs a verified address to use personal connectors.
cluster_command exec deploy/pg -- psql -U postgres -c \
  "UPDATE \"user\" SET email_verified = true WHERE email = 'owner@example.test'"
request "$api/user-connections" | jq -e '.[0].status.connection == "disconnected"'

node --input-type=module -e '
  import {runtimeIdentity} from "./apps/control-plane/tests/runtime-identity.ts";
  console.log(JSON.stringify(await runtimeIdentity()));
' >"$scratch/identity"
cookie=$(jq -er .cookie "$scratch/identity")
jq .configuration "$scratch/identity" | cluster_command exec -i deploy/wf-executor -- \
  curl -fsS -X PUT -H "Authorization: Bearer $key" --json @- "http://127.0.0.1:8080/.well-known/widefleet/auth/organizations/widefleet/configuration"

# Probe every replica independently, including the replacement after a hard loss.
probe() {
  cluster_command exec "$1" -- curl -fsS --max-time 45 -X "$2" \
    -H "Cookie: $cookie" -H 'Host: notes.apps.example.test' -H 'X-Forwarded-Proto: https' \
    http://127.0.0.1:8082/ | jq -e '. == ["stored","saved","file"]'
}
replicas() {
  cluster_command get pods -l app=wf-runtime -o json | jq -r '.items[] | select(.metadata.deletionTimestamp == null) | .metadata.name'
}
verify() {
  cluster_command rollout status deploy/wf-runtime --timeout=120s
  # A completed rolling update can still have terminating pods in its selector.
  for _ in {1..60}; do
    mapfile -t pods < <(replicas)
    if [[ ${#pods[@]} == "$1" ]]; then break; fi
    sleep 1
  done
  test "${#pods[@]}" = "$1"
  cluster_command wait --for=condition=Ready pod "${pods[@]}" --timeout=120s
  for pod in "${pods[@]}"; do probe "$pod" GET; done
}
mapfile -t pods < <(replicas)
writer=${pods[0]}
probe "$writer" POST
verify 2

# A preview must fit the existing TLS wildcard without changing the Ingress.
preview=$(request --json "$(jq -nc --arg parent "$app" '{parentId:$parent,slug:"notes-review",displayName:"Review",previewName:"review"}')" "$api/apps")
test "$(jq -r .hostname <<<"$preview")" = review-notes.apps.example.test

# Exercise an actual loader change and rollback rather than just a Pod restart.
cluster_command exec deploy/wf-executor -c executor -- cat /opt/widefleet-runtime/release.json >"$scratch/release.json"
original=$(jq -er .version "$scratch/release.json")
node --input-type=module - "$scratch/release.json" >"$scratch/next.json" <<'JS'
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
const release = JSON.parse(readFileSync(process.argv[2], "utf8"));
const version = "99.0.1";
for (const module of release.modules) {
  module.source = module.source.replaceAll(
    "runtimeVersion: " + JSON.stringify(release.version),
    "runtimeVersion: " + JSON.stringify(version),
  );
  module.sha256 = createHash("sha256").update(module.source).digest("hex");
}
console.log(JSON.stringify({...release, version}));
JS
verify_version() {
  local status
  for _ in {1..180}; do
    status=$(request "$api/runtime")
    case $(jq -r .state <<<"$status") in
      succeeded) break ;;
      failed) jq -r .message <<<"$status" >&2; return 1 ;;
    esac
    sleep 2
  done
  jq -e --arg version "$1" '.state == "succeeded" and .activeVersion == $version' <<<"$status"
  verify "$2"
  for pod in "${pods[@]}"; do
    cluster_command exec "$pod" -- curl -fsS -H "Authorization: Bearer $key" \
      http://127.0.0.1:8080/.well-known/widefleet/runtime | jq -e --arg version "$1" '.runtimeVersion == $version'
  done
}
request -X PUT --json "@$scratch/next.json" "$api/runtime" >/dev/null
verify_version 99.0.1 2
# Helm must preserve the executor's revision when scaling the serving Deployment.
revision() {
  cluster_command get deploy/wf-runtime -o json | jq -er '.spec.template.metadata.annotations["widefleet.com/deployment"]'
}
pinned=$(revision)
install_chart --set agentSecret=agent --set runtimeReplicas=5
test "$(revision)" = "$pinned"
verify_version 99.0.1 5
request --json "$(jq -nc --arg version "$original" '{version:$version}')" "$api/runtime/rollback" >/dev/null
verify_version "$original" 5
writer=${pods[0]}
test "$(cluster_command get pods -l app=wf-runtime -o json | jq '[.items[].spec.nodeName] | unique | length')" -gt 1
cluster_command delete pod "$writer" --force --grace-period=0
verify 5
cluster_command rollout restart deploy/wf-runtime
verify 5

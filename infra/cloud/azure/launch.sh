#!/usr/bin/env bash
set -euo pipefail
[[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
export KUBECONFIG="$work/kubeconfig"
curl -fsSL --retry 3 "https://github.com/widefleet/widefleet/archive/refs/tags/v$VERSION.tar.gz" | tar xz --strip-components=1
az aks get-credentials --resource-group "$GROUP" --name "$CLUSTER" --admin --file "$KUBECONFIG"
source infra/cloud/client-tools.sh
PROVIDER=azure bash infra/cloud/install.sh
unset DATABASE_URL
kubectl apply -n widefleet -f - <<YAML
apiVersion: v1
kind: ServiceAccount
metadata:
  name: widefleet-tls
  annotations: {azure.workload.identity/client-id: "$TLS_CLIENT_ID"}
  labels: {azure.workload.identity/use: "true"}
---
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata: {name: widefleet}
spec:
  gatewayClassName: approuting-istio
  listeners:
    - name: https
      port: 443
      protocol: HTTPS
      tls:
        mode: Terminate
        options:
          kubernetes.azure.com/tls-cert-keyvault-uri: "$CERT_URI"
          kubernetes.azure.com/tls-cert-service-account: widefleet-tls
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata: {name: wf-control}
spec:
  parentRefs: [{name: widefleet}]
  hostnames: ["$PLATFORM_HOST"]
  rules: [{backendRefs: [{name: wf-control, port: 3000}]}]
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata: {name: wf-runtime}
spec:
  parentRefs: [{name: widefleet}]
  hostnames: ["*.apps.$PLATFORM_HOST"]
  rules: [{backendRefs: [{name: wf-runtime, port: 8082}]}]
YAML
kubectl -n widefleet wait gateway/widefleet --for=condition=Programmed --timeout=10m
kubectl -n widefleet get gateway widefleet -o json | jq -e '{ip: (.status.addresses[] | select(.type=="IPAddress") | .value)}' > "$AZ_SCRIPTS_OUTPUT_PATH"

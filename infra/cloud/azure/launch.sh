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
kubectl create namespace widefleet --dry-run=client -o yaml | kubectl apply -f -
kubectl wait --for=create crd/defaultdomaincertificates.approuting.kubernetes.azure.com --timeout=5m
kubectl apply -n widefleet -f - <<YAML
apiVersion: approuting.kubernetes.azure.com/v1alpha1
kind: DefaultDomainCertificate
metadata: {name: widefleet}
spec:
  target: {secret: widefleet-tls}
YAML
kubectl -n widefleet wait defaultdomaincertificate/widefleet --for=condition=Available --timeout=10m
wildcard=$(kubectl -n widefleet get defaultdomaincertificate widefleet -o jsonpath='{.status.domain}')
[[ $wildcard == \*.*.aksapp.io ]]
export APP_DOMAIN=${wildcard#\*.}
export PLATFORM_HOST=apps.$APP_DOMAIN
PROVIDER=azure bash infra/cloud/install.sh
unset DATABASE_URL
kubectl apply -n widefleet -f - <<YAML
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
        certificateRefs:
          - name: widefleet-tls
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
  hostnames: ["$wildcard"]
  rules: [{backendRefs: [{name: wf-runtime, port: 8082}]}]
YAML
kubectl -n widefleet wait gateway/widefleet --for=condition=Programmed --timeout=10m
jq -n --arg url "https://$PLATFORM_HOST" '{platformUrl: $url}' > "$AZ_SCRIPTS_OUTPUT_PATH"

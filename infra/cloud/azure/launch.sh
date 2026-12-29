curl -fsSL --retry 3 https://dl.k8s.io/release/v1.35.3/bin/linux/amd64/kubectl -o kubectl
echo 'fd31c7d7129260e608f6faf92d5984c3267ad0b5ead3bced2fe125686e286ad6  kubectl' | sha256sum -c
chmod 700 kubectl

stage=cluster
az aks get-credentials --resource-group "$GROUP" --name "$CLUSTER" --admin --file "$KUBECONFIG"
kubectl create namespace widefleet --dry-run=client -o yaml | kubectl apply -f -
stage=certificate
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
domain=${wildcard#\*.}
host=apps.$domain

stage=database_permissions
{
  base64 -w0 /etc/pki/tls/certs/ca-bundle.crt
  echo
  az account get-access-token --resource-type oss-rdbms --query accessToken -o tsv
  cat <<SQL
SELECT pgaadauth_create_principal_with_oid('widefleet', '$CONTROL_OBJECT_ID', 'service', false, false)
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='widefleet');
\connect widefleet
GRANT CREATE ON DATABASE widefleet TO widefleet;
GRANT USAGE, CREATE ON SCHEMA public TO widefleet;
SQL
} | grant_database "$PGADMIN" postgres

stage=helm
helm upgrade --install wf "$chart" "${values[@]}" \
  --set-string "platformHost=$host,appDomain=$domain" \
  --set-string "database.auth=azure,database.url=postgres://widefleet@$PGHOST/widefleet" \
  --set-string "storage.provider=azure,storage.azureAccount=$AZURE_ACCOUNT" \
  --set-string "storage.serviceAccountAnnotations.azure\\.workload\\.identity/client-id=$STORAGE_CLIENT_ID" \
  --set-string "controlPlane.serviceAccountAnnotations.azure\\.workload\\.identity/client-id=$CONTROL_CLIENT_ID" \
  --set ingress.enabled=false,gateway.className=approuting-istio,gateway.tlsSecret=widefleet-tls
stage=gateway
kubectl -n widefleet wait gateway/wf --for=condition=Programmed --timeout=10m
stage=setup
setup=$(setup_url)
test -n "$setup"
jq -n --arg url "https://$host" --arg setup "$setup" '{platformUrl: $url, setupUrl: $setup}' > "$AZ_SCRIPTS_OUTPUT_PATH"

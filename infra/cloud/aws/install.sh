stage=cluster
aws eks update-kubeconfig --name "$CLUSTER"
kubectl create namespace widefleet --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -f - <<YAML
apiVersion: v1
kind: ConfigMap
metadata: {name: amazon-vpc-cni, namespace: kube-system}
data: {enable-network-policy-controller: "true"}
---
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: widefleet
  annotations: {storageclass.kubernetes.io/is-default-class: "true"}
provisioner: ebs.csi.eks.amazonaws.com
volumeBindingMode: WaitForFirstConsumer
parameters: {type: gp3, encrypted: "true"}
allowVolumeExpansion: true
---
apiVersion: eks.amazonaws.com/v1
kind: IngressClassParams
metadata: {name: widefleet}
spec:
  scheme: internet-facing
  certificateARNs: ["$CERTIFICATE"]
---
apiVersion: networking.k8s.io/v1
kind: IngressClass
metadata: {name: widefleet}
spec:
  controller: eks.amazonaws.com/alb
  parameters: {apiGroup: eks.amazonaws.com, kind: IngressClassParams, name: widefleet}
YAML
stage=database_permissions
curl -fsSL --retry 3 "https://truststore.pki.rds.amazonaws.com/$AWS_REGION/$AWS_REGION-bundle.pem" -o postgres-ca.pem
kubectl -n widefleet create configmap widefleet-database-ca --from-file=postgres-ca.pem \
  --dry-run=client -o yaml | kubectl apply -f -
{
  base64 -w0 postgres-ca.pem
  echo
  aws secretsmanager get-secret-value --secret-id "$PASSWORD_ARN" --query SecretString --output text | jq -er .password
  cat <<'SQL'
SELECT 'CREATE ROLE widefleet LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='widefleet') \gexec
GRANT rds_iam TO widefleet;
GRANT CREATE ON DATABASE widefleet TO widefleet;
GRANT USAGE, CREATE ON SCHEMA public TO widefleet;
SQL
} | grant_database wf_admin widefleet

stage=helm
helm upgrade --install wf "$chart" "${values[@]}" \
  --set-string "platformHost=$PLATFORM_HOST,appDomain=$PLATFORM_HOST" \
  --set-string "storage.region=$AWS_REGION,storage.endpoint=https://s3.$AWS_REGION.amazonaws.com" \
  --set-string "controlPlane.env.AWS_REGION=$AWS_REGION" \
  --set-string database.auth=aws,database.caConfigMap=widefleet-database-ca \
  --set-literal "database.url=postgres://widefleet@$PGHOST/widefleet?sslrootcert=/etc/widefleet/database/postgres-ca.pem" \
  --set ingress.className=widefleet,ingress.useTlsSecret=false \
  --set-json 'ingress.annotations={"alb.ingress.kubernetes.io/listen-ports":"[{\"HTTPS\":443}]","alb.ingress.kubernetes.io/target-type":"ip","alb.ingress.kubernetes.io/success-codes":"200-499"}'
stage=ingress
kubectl wait -n widefleet ingress/wf --for=jsonpath='{.status.loadBalancer.ingress[0].hostname}' --timeout=10m
host=$(kubectl get -n widefleet ingress/wf -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')
stage=setup
setup_url > setup-url
test -s setup-url
aws elbv2 describe-load-balancers --output json |
  jq -e --arg host "$host" --rawfile url setup-url '
    .LoadBalancers[] | select(.DNSName == $host and .CanonicalHostedZoneId)
    | {Hostname: .DNSName, HostedZoneId: .CanonicalHostedZoneId, SetupUrl: $url}
  ' > /tmp/response.json

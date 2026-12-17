#!/usr/bin/env bash
set -euo pipefail
source infra/cloud/client-tools.sh
aws eks update-kubeconfig --name "$CLUSTER"
if [[ $OPERATION == Delete ]]; then
  kubectl delete ingress wf -n widefleet --ignore-not-found --timeout=10m
  exit
fi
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
password=$(aws secretsmanager get-secret-value --secret-id "$PASSWORD_ARN" --query SecretString --output text)
DATABASE_URL="postgres://widefleet:$password@$PGHOST:5432/widefleet?sslmode=verify-full&sslrootcert=/etc/widefleet/database/postgres-ca.pem" \
  PROVIDER=s3 bash infra/cloud/install.sh
kubectl apply -f - <<YAML
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: wf
  namespace: widefleet
  annotations:
    alb.ingress.kubernetes.io/listen-ports: '[{"HTTPS":443}]'
    alb.ingress.kubernetes.io/target-type: ip
    alb.ingress.kubernetes.io/success-codes: "200-499"
spec:
  ingressClassName: widefleet
  rules:
    - host: "$PLATFORM_HOST"
      http:
        paths:
          - path: /
            pathType: Prefix
            backend: {service: {name: wf-control, port: {number: 3000}}}
    - host: "*.apps.$PLATFORM_HOST"
      http:
        paths:
          - path: /
            pathType: Prefix
            backend: {service: {name: wf-runtime, port: {number: 8082}}}
YAML
kubectl wait -n widefleet ingress/wf --for=jsonpath='{.status.loadBalancer.ingress[0].hostname}' --timeout=10m
kubectl get -n widefleet ingress/wf -o jsonpath='{.status.loadBalancer.ingress[0].hostname}' > /tmp/hostname

apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: widefleet
  annotations:
    networking.gke.io/certmap: {{ .Values.certMap | quote }}
spec:
  gatewayClassName: gke-l7-global-external-managed
  addresses:
    - {type: NamedAddress, value: {{ .Values.address | quote }}}
  listeners:
    - {name: https, protocol: HTTPS, port: 443}
{{- range $component, $port := dict "control" 3000 "runtime" 8082 }}
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: wf-{{ $component }}
spec:
  parentRefs: [{name: widefleet}]
  hostnames: [{{ get $.Values.hosts $component | quote }}]
  rules:
    - backendRefs:
        - {name: wf-{{ $component }}, port: {{ $port }}}
---
apiVersion: networking.gke.io/v1
kind: HealthCheckPolicy
metadata:
  name: wf-{{ $component }}
spec:
  targetRef: {group: "", kind: Service, name: wf-{{ $component }}}
  default:
    config:
      type: TCP
      tcpHealthCheck: {port: {{ $port }}}
{{- end }}

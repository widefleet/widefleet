{{- with .Values.gateway.className }}
{{- if $.Values.ingress.enabled }}{{ fail "Disable ingress when using a Gateway" }}{{ end }}
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: {{ $.Release.Name }}
  {{- with $.Values.gateway.certificateMap }}
  annotations:
    networking.gke.io/certmap: {{ . | quote }}
  {{- end }}
spec:
  gatewayClassName: {{ . | quote }}
  {{- with $.Values.gateway.address }}
  addresses:
    - {type: NamedAddress, value: {{ . | quote }}}
  {{- end }}
  listeners:
    - name: https
      protocol: HTTPS
      port: 443
      {{- if not $.Values.gateway.certificateMap }}
      tls:
        mode: Terminate
        certificateRefs:
          - name: {{ required "Set gateway.tlsSecret" $.Values.gateway.tlsSecret | quote }}
      {{- end }}
{{- range $component, $port := dict "control" 3000 "runtime" 8082 }}
{{- $name := printf "%s-%s" $.Release.Name $component }}
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: {{ $name }}
spec:
  parentRefs: [{name: {{ $.Release.Name }}}]
  hostnames: [{{ ternary $.Values.platformHost (printf "*.%s" $.Values.appDomain) (eq $component "control") | quote }}]
  rules:
    - backendRefs: [{name: {{ $name }}, port: {{ $port }}}]
{{- if $.Values.gateway.certificateMap }}
---
apiVersion: networking.gke.io/v1
kind: HealthCheckPolicy
metadata:
  name: {{ $name }}
spec:
  targetRef: {group: "", kind: Service, name: {{ $name }}}
  default:
    config:
      type: TCP
      tcpHealthCheck: {port: {{ $port }}}
{{- end }}
{{- end }}
{{- end }}

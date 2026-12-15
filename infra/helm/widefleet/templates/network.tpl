# The builder runs only on behalf of this installation's control plane.
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: {{ .Release.Name }}-builder
spec:
  podSelector:
    matchLabels: {app: {{ .Release.Name }}-builder}
  policyTypes: [Ingress]
  ingress:
    - from:
        - podSelector:
            matchLabels: {app: {{ .Release.Name }}-control}
      ports: [{port: 8080}]
{{- range $component, $port := dict "control" 3000 "runtime" 8082 "executor" 0 }}
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: {{ $.Release.Name }}-{{ $component }}
spec:
  podSelector:
    matchLabels: {app: {{ $.Release.Name }}-{{ $component }}}
  policyTypes: [Ingress]
  ingress:
    {{- if $port }}
    - ports: [{port: {{ $port }}}]
    {{- end }}
    {{- if ne $component "control" }}
    - from:
        - podSelector:
            matchExpressions:
              - key: app
                operator: In
                values: [{{ $.Release.Name }}-executor, {{ $.Release.Name }}-runtime]
      ports: [{port: 8081}]
    {{- end }}
{{- end }}

{{- range $component, $port := dict "control" 3000 "runtime" 8082 "builder" 8080 }}
---
apiVersion: v1
kind: Service
metadata:
  name: {{ $.Release.Name }}-{{ $component }}
spec:
  selector: {app: {{ $.Release.Name }}-{{ $component }}}
  ports:
    - {name: http, port: {{ $port }}, targetPort: {{ $port }}}
{{- end }}
{{- if .Values.ingress.enabled }}
{{- $hosts := list (printf "*.%s" .Values.appDomain) }}
{{- range .Values.ingress.previewParents }}
{{- $hosts = append $hosts (printf "*.%s.%s" . $.Values.appDomain) }}
{{- end }}
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: {{ .Release.Name }}
spec:
  {{- with .Values.ingress.className }}
  ingressClassName: {{ . | quote }}
  {{- end }}
  tls:
    - hosts: {{ prepend $hosts .Values.platformHost | toJson }}
      secretName: {{ required "Set ingress.tlsSecret" .Values.ingress.tlsSecret }}
  rules:
    - host: {{ .Values.platformHost | quote }}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: {name: {{ .Release.Name }}-control, port: {number: 3000}}
    {{- range $hosts }}
    - host: {{ . | quote }}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: {name: {{ $.Release.Name }}-runtime, port: {number: 8082}}
    {{- end }}
{{- end }}

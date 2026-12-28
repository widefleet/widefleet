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
{{- $wildcard := printf "*.%s" .Values.appDomain }}
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: {{ .Release.Name }}
  {{- with .Values.ingress.annotations }}
  annotations: {{ toJson . }}
  {{- end }}
spec:
  {{- with .Values.ingress.className }}
  ingressClassName: {{ . | quote }}
  {{- end }}
  {{- if .Values.ingress.useTlsSecret }}
  tls:
    - hosts: {{ list .Values.platformHost $wildcard | toJson }}
      secretName: {{ required "Set ingress.tlsSecret" .Values.ingress.tlsSecret }}
  {{- end }}
  rules:
    - host: {{ .Values.platformHost | quote }}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: {name: {{ .Release.Name }}-control, port: {number: 3000}}
    - host: {{ $wildcard | quote }}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: {name: {{ .Release.Name }}-runtime, port: {number: 8082}}
{{- end }}

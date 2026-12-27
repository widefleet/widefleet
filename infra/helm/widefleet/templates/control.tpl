{{- if not .Values.controlPlane.existingClaim }}
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: {{ .Release.Name }}-control
  {{- if ne .Values.controlPlane.retainClaim false }}
  annotations: {helm.sh/resource-policy: keep}
  {{- end }}
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: {{ .Values.controlPlane.size | quote }}
---
{{- end }}
{{- if and .Values.database.auth (or (not .Values.controlPlane.serviceAccountName) (eq .Values.controlPlane.serviceAccountName (default "default" .Values.storage.serviceAccountName))) }}
{{- fail "Use a dedicated controlPlane.serviceAccountName for database authentication" }}
{{- end }}
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ .Release.Name }}-control
spec:
  replicas: 1
  strategy: {type: Recreate}
  selector:
    matchLabels: {app: {{ .Release.Name }}-control}
  template:
    metadata:
      labels:
        app: {{ .Release.Name }}-control
        {{- if or (eq .Values.storage.provider "azure") (eq .Values.database.auth "azure") }}
        azure.workload.identity/use: "true"
        {{- end }}
    spec:
      {{- with (default .Values.storage.serviceAccountName .Values.controlPlane.serviceAccountName) }}
      serviceAccountName: {{ . | quote }}
      {{- end }}
      automountServiceAccountToken: false
      terminationGracePeriodSeconds: 60
      securityContext:
        {{- include "widefleet.security" . | nindent 8 }}
      containers:
        - name: control
          {{- include "widefleet.controlImage" . | nindent 10 }}
          {{- include "widefleet.controlMounts" . | nindent 10 }}
          readinessProbe:
            httpGet: {port: 3000, path: /healthz}
      volumes:
        - name: config
          secret: {secretName: {{ include "widefleet.connection" . }}}
        - name: platform
          persistentVolumeClaim:
            claimName: {{ default (printf "%s-control" .Release.Name) .Values.controlPlane.existingClaim }}
        {{- if or .Values.bootstrapSecret .Values.ownerEmail }}
        - name: bootstrap
          secret:
            secretName: {{ default (printf "%s-bootstrap" .Release.Name) .Values.bootstrapSecret | quote }}
            items: [{key: bootstrap.json, path: bootstrap.json}]
        {{- end }}
        {{- if .Values.database.caConfigMap }}
        - name: database-ca
          configMap: {name: {{ .Values.database.caConfigMap | quote }}}
        {{- end }}

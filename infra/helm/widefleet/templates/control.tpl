{{- if not .Values.controlPlane.existingClaim }}
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: {{ .Release.Name }}-control
  annotations: {helm.sh/resource-policy: keep}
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
      {{- if .Values.agentSecret }}
      initContainers:
        - name: initialize
          {{- include "widefleet.controlImage" . | nindent 10 }}
            - name: PLATFORM_AGENT_TOKEN
              valueFrom:
                secretKeyRef: {name: {{ .Values.agentSecret }}, key: PLATFORM_AGENT_TOKEN, optional: true}
          {{- include "widefleet.controlMounts" . | nindent 10 }}
          command: [node, tools/prepare-installation.ts, --require-agent]
      {{- end }}
      containers:
        - name: control
          {{- include "widefleet.controlImage" . | nindent 10 }}
          {{- include "widefleet.controlMounts" . | nindent 10 }}
          readinessProbe:
            httpGet: {port: 3000, path: /healthz}
      volumes:
        - name: config
          secret:
            secretName: {{ .Values.runtimeSecret }}
            items:
              - {key: installation.json, path: installation.json}
              - {key: control-token, path: control-token}
        - name: platform
          persistentVolumeClaim:
            claimName: {{ default (printf "%s-control" .Release.Name) .Values.controlPlane.existingClaim }}
        {{- if .Values.bootstrapSecret }}
        - name: bootstrap
          secret: {secretName: {{ .Values.bootstrapSecret }}}
        {{- end }}
        {{- if .Values.database.caConfigMap }}
        - name: database-ca
          configMap: {name: {{ .Values.database.caConfigMap | quote }}}
        {{- end }}

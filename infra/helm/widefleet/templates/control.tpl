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
      labels: {app: {{ .Release.Name }}-control}
    spec:
      automountServiceAccountToken: false
      terminationGracePeriodSeconds: 60
      securityContext:
        {{- include "widefleet.security" . | nindent 8 }}
      containers:
        - name: control
          {{- include "widefleet.control" . | nindent 10 }}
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

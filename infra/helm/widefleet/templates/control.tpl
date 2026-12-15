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
      {{- if .Values.agentSecret }}
      serviceAccountName: {{ .Release.Name }}-executor
      {{- end }}
      terminationGracePeriodSeconds: 60
      securityContext:
        {{- include "widefleet.security" . | nindent 8 }}
      initContainers:
        - name: initialize
          {{- include "widefleet.control" . | nindent 10 }}
          command: [node, tools/prepare-installation.ts]
        - name: executor
          restartPolicy: Always
          {{- include "widefleet.runtime" (dict "root" . "serving" false) | nindent 10 }}
      containers:
        - name: control
          {{- include "widefleet.control" . | nindent 10 }}
          readinessProbe:
            httpGet: {port: 3000, path: /healthz}
      volumes:
        {{- include "widefleet.volumes" . | nindent 8 }}
        {{- if .Values.agentSecret }}
        - name: executor-api
          projected:
            sources:
              - serviceAccountToken: {path: token}
              - configMap:
                  name: kube-root-ca.crt
                  items: [{key: ca.crt, path: ca.crt}]
              - downwardAPI:
                  items:
                    - path: namespace
                      fieldRef: {fieldPath: metadata.namespace}
        {{- end }}
        - name: platform
          persistentVolumeClaim:
            claimName: {{ default (printf "%s-control" .Release.Name) .Values.controlPlane.existingClaim }}
        {{- if .Values.bootstrapSecret }}
        - name: bootstrap
          secret: {secretName: {{ .Values.bootstrapSecret }}}
        {{- end }}

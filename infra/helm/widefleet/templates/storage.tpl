{{- if .Values.storage.initialize }}
# The first serving pod can bootstrap workerd as soon as the bucket exists.
apiVersion: batch/v1
kind: Job
metadata:
  name: {{ .Release.Name }}-storage
  annotations:
    helm.sh/hook: pre-install,pre-upgrade
    helm.sh/hook-delete-policy: before-hook-creation,hook-succeeded
spec:
  template:
    {{- if eq .Values.storage.provider "azure" }}
    metadata:
      labels:
        azure.workload.identity/use: "true"
    {{- end }}
    spec:
      restartPolicy: Never
      {{- with .Values.storage.serviceAccountName }}
      serviceAccountName: {{ . | quote }}
      {{- end }}
      automountServiceAccountToken: false
      securityContext:
        {{- include "widefleet.security" . | nindent 8 }}
      containers:
        - name: initialize
          image: {{ required "Set images.controlPlane" .Values.images.controlPlane | quote }}
          securityContext: {allowPrivilegeEscalation: false, capabilities: {drop: ["ALL"]}}
          env:
            {{- include "widefleet.storage" (dict "values" .Values "prefix" "") | nindent 12 }}
          command: [node, tools/initialize-storage.ts]
{{- end }}

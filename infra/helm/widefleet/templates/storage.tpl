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
    spec:
      restartPolicy: Never
      automountServiceAccountToken: false
      securityContext:
        {{- include "widefleet.security" . | nindent 8 }}
      containers:
        - name: initialize
          {{- include "widefleet.controlImage" . | nindent 10 }}
          command: [node, tools/initialize-storage.ts]

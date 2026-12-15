{{- if .Values.agentSecret }}
apiVersion: v1
kind: ServiceAccount
metadata:
  name: {{ .Release.Name }}-executor
automountServiceAccountToken: false
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: {{ .Release.Name }}-executor
rules:
  - apiGroups: ["apps"]
    resources: ["deployments"]
    resourceNames: [{{ .Release.Name }}-runtime]
    verbs: ["patch"]
  - apiGroups: ["apps"]
    resources: ["deployments/status"]
    resourceNames: [{{ .Release.Name }}-runtime]
    verbs: ["get"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: {{ .Release.Name }}-executor
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: {{ .Release.Name }}-executor
subjects:
  - kind: ServiceAccount
    name: {{ .Release.Name }}-executor
    namespace: {{ .Release.Namespace }}
{{- end }}
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ .Release.Name }}-executor
spec:
  replicas: 1
  strategy: {type: Recreate}
  selector:
    matchLabels: {app: {{ .Release.Name }}-executor}
  template:
    metadata:
      labels: {app: {{ .Release.Name }}-executor}
    spec:
      automountServiceAccountToken: {{ not (empty .Values.agentSecret) }}
      {{- if .Values.agentSecret }}
      serviceAccountName: {{ .Release.Name }}-executor
      {{- end }}
      terminationGracePeriodSeconds: 60
      securityContext:
        {{- include "widefleet.security" . | nindent 8 }}
      containers:
        - name: executor
          {{- include "widefleet.runtime" (dict "root" . "serving" false) | nindent 10 }}
      volumes:
        {{- include "widefleet.volumes" . | nindent 8 }}

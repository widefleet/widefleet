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

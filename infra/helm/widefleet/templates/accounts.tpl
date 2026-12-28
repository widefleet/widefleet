{{- if .Values.createServiceAccounts }}
{{- if .Values.storage.initialize }}
{{- fail "Pre-install storage initialization requires an existing service account. Set storage.initialize=false for provisioned buckets." }}
{{- end }}
{{- if eq .Values.storage.serviceAccountName .Values.controlPlane.serviceAccountName }}
{{- fail "Set distinct storage and control plane service account names" }}
{{- end }}
{{- range $component := list .Values.storage .Values.controlPlane }}
---
apiVersion: v1
kind: ServiceAccount
metadata:
  name: {{ required "Set both serviceAccountName values" $component.serviceAccountName | quote }}
  {{- with $component.serviceAccountAnnotations }}
  annotations: {{ toJson . }}
  {{- end }}
automountServiceAccountToken: false
{{- end }}
{{- end }}

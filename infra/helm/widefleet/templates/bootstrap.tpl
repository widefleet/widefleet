{{- if .Values.ownerEmail }}
{{- if .Values.bootstrapSecret }}{{ fail "Use either ownerEmail or bootstrapSecret" }}{{ end }}
{{- $name := printf "%s-bootstrap" .Release.Name }}
{{- $existing := lookup "v1" "Secret" .Release.Namespace $name }}
apiVersion: v1
kind: Secret
metadata:
  name: {{ $name }}
data:
  {{- if $existing }}
  {{- $existing.data | toYaml | nindent 2 }}
  {{- else }}
  {{- $token := randAlphaNum 48 }}
  {{- $owner := dict "email" .Values.ownerEmail "name" "Administrator" }}
  bootstrap.json: {{ dict "owner" $owner "ownerPasskeyHash" (sha256sum $token) | toJson | b64enc | quote }}
  setup-url: {{ printf "https://%s/setup/passkey#token=%s" .Values.platformHost $token | b64enc | quote }}
  {{- end }}
{{- end }}

{{- if not .Values.connectionSecret }}
{{- $name := printf "%s-connection" .Release.Name }}
{{- $existing := lookup "v1" "Secret" .Release.Namespace $name }}
apiVersion: v1
kind: Secret
metadata:
  name: {{ $name }}
data:
  runtime-token: {{ if $existing }}{{ index $existing.data "runtime-token" | required "Missing runtime-token" | quote }}{{ else }}{{ printf "runtime_widefleet.%s" (randAlphaNum 48) | b64enc | quote }}{{ end }}
{{- end }}

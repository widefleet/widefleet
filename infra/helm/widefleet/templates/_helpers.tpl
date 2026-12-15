{{- define "widefleet.security" -}}
runAsNonRoot: true
runAsUser: 1000
runAsGroup: 1000
fsGroup: 1000
seccompProfile: {type: RuntimeDefault}
{{- end -}}

{{- define "widefleet.storage" -}}
- name: {{ .prefix }}S3_ENDPOINT
  value: {{ required "Set storage.endpoint" .values.storage.endpoint | quote }}
- name: {{ .prefix }}S3_REGION
  value: {{ .values.storage.region | quote }}
- name: FLEET_S3_BUCKET
  value: {{ .values.storage.fleets | quote }}
{{- range $key := list "S3_ACCESS_KEY_ID" "S3_SECRET_ACCESS_KEY" }}
- name: {{ $.prefix }}{{ $key }}
  valueFrom:
    secretKeyRef: {name: {{ $.values.credentialsSecret }}, key: {{ $key }}}
{{- end }}
{{- end -}}

{{- define "widefleet.controlImage" -}}
image: {{ required "Set images.controlPlane" .Values.images.controlPlane | quote }}
securityContext: {allowPrivilegeEscalation: false, capabilities: {drop: ["ALL"]}}
env:
  - name: DATABASE_URL
    valueFrom:
      secretKeyRef: {name: {{ .Values.credentialsSecret }}, key: DATABASE_URL}
  - name: PLATFORM_URL
    value: https://{{ required "Set platformHost" .Values.platformHost }}
  - name: APP_DOMAIN
    value: {{ required "Set appDomain" .Values.appDomain | quote }}
  - name: PLATFORM_APP_BUILDER_URL
    value: http://{{ .Release.Name }}-builder:8080
  - name: S3_BUCKET
    value: {{ .Values.storage.artifacts | quote }}
  {{- include "widefleet.storage" (dict "values" .Values "prefix" "") | nindent 2 }}
  {{- if .Values.bootstrapSecret }}
  - name: PLATFORM_BOOTSTRAP_FILE
    value: /bootstrap/bootstrap.json
  {{- end }}
  {{- range $name, $value := .Values.controlPlane.env }}
  - name: {{ $name }}
    value: {{ $value | quote }}
  {{- end }}
{{- end -}}

{{- define "widefleet.control" -}}
{{ include "widefleet.controlImage" . }}
volumeMounts:
  - {name: platform, mountPath: /var/lib/widefleet}
  - {name: config, mountPath: /var/lib/widefleet/runtime, readOnly: true}
  {{- if .Values.bootstrapSecret }}
  - {name: bootstrap, mountPath: /bootstrap, readOnly: true}
  {{- end }}
{{- end -}}

{{- define "widefleet.config" -}}
- name: config
  secret:
    secretName: {{ .Values.runtimeSecret }}
    items:
      - {key: installation.json, path: installation.json}
      - {key: control-token, path: control-token}
{{- end -}}

{{- define "widefleet.volumes" -}}
{{ include "widefleet.config" . }}
- {name: state, emptyDir: {}}
- {name: tmp, emptyDir: {}}
{{- end -}}

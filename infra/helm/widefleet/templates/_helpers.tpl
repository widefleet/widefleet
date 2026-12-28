{{- define "widefleet.security" -}}
runAsNonRoot: true
runAsUser: 1000
runAsGroup: 1000
fsGroup: 1000
seccompProfile: {type: RuntimeDefault}
{{- end -}}

{{- define "widefleet.storage" -}}
{{- $storage := .values.storage -}}
{{- if not (has $storage.provider (list "s3" "azure" "gcs")) -}}
{{- fail "Set storage.provider to s3, azure or gcs" -}}
{{- end -}}
{{- if and (ne $storage.provider "s3") (not $storage.serviceAccountName) -}}
{{- fail "Set storage.serviceAccountName for Azure or GCS" -}}
{{- end -}}
{{- $bucket := get (dict "s3" "S3_BUCKET" "azure" "AZURE_CONTAINER" "gcs" "GCS_BUCKET") $storage.provider -}}
- name: FLEET_STORAGE_PROVIDER
  value: {{ $storage.provider | quote }}
- name: FLEET_{{ $bucket }}
  value: {{ required "Set storage.fleets" $storage.fleets | quote }}
{{- if not .prefix }}
- name: ARTIFACT_STORAGE_PROVIDER
  value: {{ $storage.provider | quote }}
- name: {{ if eq $storage.provider "azure" }}AZURE_STORAGE_CONTAINER{{ else }}{{ $bucket }}{{ end }}
  value: {{ required "Set storage.artifacts" $storage.artifacts | quote }}
{{- end }}
{{- if eq $storage.provider "azure" }}
- name: AZURE_STORAGE_ACCOUNT_NAME
  value: {{ required "Set storage.azureAccount" $storage.azureAccount | quote }}
{{- else if eq $storage.provider "s3" }}
- name: {{ .prefix }}S3_ENDPOINT
  value: {{ required "Set storage.endpoint" $storage.endpoint | quote }}
- name: {{ .prefix }}S3_REGION
  value: {{ $storage.region | quote }}
{{- if not $storage.serviceAccountName }}
{{- range $key := list "S3_ACCESS_KEY_ID" "S3_SECRET_ACCESS_KEY" }}
- name: {{ $.prefix }}{{ $key }}
  valueFrom:
    secretKeyRef: {name: {{ $.values.credentialsSecret }}, key: {{ $key }}}
{{- end }}
{{- end }}
{{- end }}
{{- end -}}

{{- define "widefleet.controlPlaneImage" -}}
{{- or .Values.images.controlPlane (printf "docker.io/widefleet/control-plane:%s" (required "Set images.controlPlane" .Chart.AppVersion)) -}}
{{- end -}}

{{- define "widefleet.runtimeImage" -}}
{{- or .Values.images.runtime (printf "docker.io/widefleet/runtime:%s" (required "Set images.runtime" .Chart.AppVersion)) -}}
{{- end -}}

{{- define "widefleet.controlImage" -}}
image: {{ include "widefleet.controlPlaneImage" . | quote }}
securityContext: {allowPrivilegeEscalation: false, capabilities: {drop: ["ALL"]}}
env:
  {{- if .Values.database.auth }}
  {{- if not (has .Values.database.auth (list "aws" "azure" "gcp")) }}
  {{- fail "Set database.auth to aws, azure or gcp" }}
  {{- end }}
  - name: DATABASE_AUTH
    value: {{ .Values.database.auth | quote }}
  - name: DATABASE_URL
    value: {{ required "Set database.url" .Values.database.url | quote }}
  {{- if eq .Values.database.auth "gcp" }}
  - name: CLOUD_SQL_INSTANCE
    value: {{ required "Set database.instance" .Values.database.instance | quote }}
  {{- end }}
  {{- else }}
  - name: DATABASE_URL
    valueFrom:
      secretKeyRef: {name: {{ .Values.credentialsSecret }}, key: DATABASE_URL}
  {{- end }}
  - name: PLATFORM_URL
    value: https://{{ required "Set platformHost" .Values.platformHost }}
  - name: APP_DOMAIN
    value: {{ required "Set appDomain" .Values.appDomain | quote }}
  - name: PLATFORM_APP_BUILDER_URL
    value: http://{{ .Release.Name }}-builder:8080
  {{- include "widefleet.storage" (dict "values" .Values "prefix" "") | nindent 2 }}
  {{- if or .Values.bootstrapSecret .Values.ownerEmail }}
  - name: PLATFORM_BOOTSTRAP_FILE
    value: /bootstrap/bootstrap.json
  {{- end }}
  {{- range $name, $value := .Values.controlPlane.env }}
  - name: {{ $name }}
    value: {{ $value | quote }}
  {{- end }}
{{- end -}}

{{- define "widefleet.controlMounts" -}}
volumeMounts:
  {{- if .Values.database.caConfigMap }}
  - {name: database-ca, mountPath: /etc/widefleet/database, readOnly: true}
  {{- end }}
  - {name: platform, mountPath: /var/lib/widefleet}
  - {name: config, mountPath: /var/lib/widefleet/runtime, readOnly: true}
  {{- if or .Values.bootstrapSecret .Values.ownerEmail }}
  - {name: bootstrap, mountPath: /bootstrap, readOnly: true}
  {{- end }}
{{- end -}}

{{- define "widefleet.connection" -}}
{{- default (printf "%s-connection" .Release.Name) .Values.connectionSecret | quote -}}
{{- end -}}

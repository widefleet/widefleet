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
  - name: PLATFORM_APP_RUNTIME_URL
    value: http://127.0.0.1:8080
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

{{- define "widefleet.runtime" -}}
image: {{ required "Set images.runtime" .root.Values.images.runtime | quote }}
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  capabilities: {drop: ["ALL"]}
args: ["--listen=127.0.0.1:8080"]
env:
  - name: APP_DOMAIN
    value: {{ .root.Values.appDomain | quote }}
  - name: POD_IP
    valueFrom: {fieldRef: {fieldPath: status.podIP}}
  - name: PLATFORM_CLUSTER_ADDR
    value: "0.0.0.0:8081"
  - name: PLATFORM_CLUSTER_ADVERTISE
    value: "$(POD_IP):8081"
  {{- include "widefleet.storage" (dict "values" .root.Values "prefix" "FLEET_") | nindent 2 }}
  {{- if .serving }}
  - name: PLATFORM_DEPLOYMENT
    valueFrom:
      fieldRef:
        fieldPath: "metadata.annotations['widefleet.com/deployment']"
  - {name: PLATFORM_PUBLIC_LISTEN, value: "0.0.0.0:8082"}
  {{- else if .root.Values.agentSecret }}
  - {name: PLATFORM_KUBERNETES_DEPLOYMENT, value: "{{ .root.Release.Name }}-runtime"}
  - name: PLATFORM_AGENT_TOKEN
    valueFrom:
      secretKeyRef: {name: {{ .root.Values.agentSecret }}, key: PLATFORM_AGENT_TOKEN}
  - {name: PLATFORM_URL, value: "http://127.0.0.1:3000"}
  - {name: PLATFORM_RUNTIME_PLATFORM_URL, value: "https://{{ .root.Values.platformHost }}"}
  - {name: PLATFORM_APP_RUNTIME_URL, value: "http://127.0.0.1:8080"}
  - {name: PLATFORM_EXTERNAL_ROUTING, value: "true"}
  {{- end }}
volumeMounts:
  - {name: config, mountPath: /runtime-config, readOnly: true}
  - {name: state, mountPath: /state}
  - {name: tmp, mountPath: /tmp}
  {{- if and (not .serving) .root.Values.agentSecret }}
  - {name: executor-api, mountPath: /var/run/secrets/kubernetes.io/serviceaccount, readOnly: true}
  {{- end }}
startupProbe:
  httpGet: {port: 8081, path: /ready}
  periodSeconds: 2
  failureThreshold: 60
readinessProbe:
  httpGet: {port: 8081, path: /ready}
  periodSeconds: 2
  failureThreshold: 1
{{- end -}}

{{- define "widefleet.volumes" -}}
- name: config
  secret:
    secretName: {{ .Values.runtimeSecret }}
    items:
      - {key: installation.json, path: installation.json}
      - {key: control-token, path: control-token}
- {name: state, emptyDir: {}}
- {name: tmp, emptyDir: {}}
{{- end -}}

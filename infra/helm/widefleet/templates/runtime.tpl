apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ .Release.Name }}-runtime
spec:
  replicas: {{ .Values.runtimeReplicas }}
  strategy:
    rollingUpdate: {maxUnavailable: 0, maxSurge: 1}
  selector:
    matchLabels: {app: {{ .Release.Name }}-runtime}
  template:
    metadata:
      labels:
        app: {{ .Release.Name }}-runtime
        {{- if eq .Values.storage.provider "azure" }}
        azure.workload.identity/use: "true"
        {{- end }}
    spec:
      {{- with .Values.storage.serviceAccountName }}
      serviceAccountName: {{ . | quote }}
      {{- end }}
      automountServiceAccountToken: false
      terminationGracePeriodSeconds: 60
      securityContext:
        {{- include "widefleet.security" . | nindent 8 }}
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: kubernetes.io/hostname
          whenUnsatisfiable: DoNotSchedule
          labelSelector:
            matchLabels: {app: {{ .Release.Name }}-runtime}
      containers:
        - name: runtime
          image: {{ required "Set images.runtime" .Values.images.runtime | quote }}
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: {drop: ["ALL"]}
          args: ["--listen=127.0.0.1:8080"]
          env:
            - name: APP_DOMAIN
              value: {{ .Values.appDomain | quote }}
            - name: POD_IP
              valueFrom: {fieldRef: {fieldPath: status.podIP}}
            - name: PLATFORM_CLUSTER_ADDR
              value: "0.0.0.0:8081"
            - name: PLATFORM_CLUSTER_ADVERTISE
              value: "$(POD_IP):8081"
            {{- include "widefleet.storage" (dict "values" .Values "prefix" "FLEET_") | nindent 12 }}
            - {name: PLATFORM_PUBLIC_LISTEN, value: "0.0.0.0:8082"}
            - {name: PLATFORM_CONTROL_PLANE_URL, value: "http://{{ .Release.Name }}-control:3000"}
            {{- if .Values.agentSecret }}
            - name: PLATFORM_AGENT_TOKEN
              valueFrom:
                secretKeyRef: {name: {{ .Values.agentSecret }}, key: PLATFORM_AGENT_TOKEN}
            - {name: PLATFORM_URL, value: "https://{{ .Values.platformHost }}"}
            - {name: PLATFORM_EXTERNAL_ROUTING, value: "true"}
            {{- end }}
          volumeMounts:
            - {name: config, mountPath: /runtime-config, readOnly: true}
            - {name: state, mountPath: /state}
            - {name: tmp, mountPath: /tmp}
          startupProbe:
            httpGet: {port: 8081, path: /ready}
            periodSeconds: 2
            failureThreshold: 60
          readinessProbe:
            httpGet: {port: 8081, path: /ready}
            periodSeconds: 2
            failureThreshold: 1
      volumes:
        - name: config
          secret:
            secretName: {{ .Values.runtimeSecret }}
            items:
              - {key: installation.json, path: installation.json}
        - {name: state, emptyDir: {}}
        - {name: tmp, emptyDir: {}}

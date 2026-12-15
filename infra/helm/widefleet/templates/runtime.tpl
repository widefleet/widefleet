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
      labels: {app: {{ .Release.Name }}-runtime}
    spec:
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
          {{- include "widefleet.runtime" (dict "root" . "serving" true) | nindent 10 }}
      volumes:
        {{- include "widefleet.volumes" . | nindent 8 }}

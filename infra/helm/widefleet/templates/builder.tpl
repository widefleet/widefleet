apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ .Release.Name }}-builder
spec:
  replicas: 1
  selector:
    matchLabels: {app: {{ .Release.Name }}-builder}
  template:
    metadata:
      labels: {app: {{ .Release.Name }}-builder}
    spec:
      automountServiceAccountToken: false
      securityContext:
        {{- include "widefleet.security" . | nindent 8 }}
      containers:
        - name: builder
          image: {{ include "widefleet.runtimeImage" . | quote }}
          command: [/usr/local/bin/workerd, serve, /opt/widefleet-builder/builder.capnp]
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: {drop: ["ALL"]}
          readinessProbe:
            tcpSocket: {port: 8080}
          volumeMounts:
            - {name: tmp, mountPath: /tmp}
      volumes:
        - {name: tmp, emptyDir: {}}

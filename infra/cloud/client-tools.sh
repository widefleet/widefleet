# Sourced by the disposable AWS and Azure installers.
tools=$(mktemp -d)
export PATH="$tools:$tools/linux-amd64:$PATH"
(
  cd "$tools"
  curl -fsSL --retry 3 https://get.helm.sh/helm-v3.19.0-linux-amd64.tar.gz -o helm.tgz
  echo 'a7f81ce08007091b86d8bd696eb4d86b8d0f2e1b9f6c714be62f82f96a594496  helm.tgz' | sha256sum -c
  tar xzf helm.tgz linux-amd64/helm
  curl -fsSL --retry 3 https://dl.k8s.io/release/v1.35.3/bin/linux/amd64/kubectl -o kubectl
  echo 'fd31c7d7129260e608f6faf92d5984c3267ad0b5ead3bced2fe125686e286ad6  kubectl' | sha256sum -c
  chmod 700 kubectl
)

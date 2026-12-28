#!/usr/bin/env bash
set -euo pipefail
test "${GITHUB_REPOSITORY:?}" = widefleet/widefleet
test "${RELEASE_TAG:?}" = "v${VERSION:?}"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
registry=registry-1.docker.io
namespace="oci://$registry/widefleet"
helm package infra/helm/widefleet --version "$VERSION" --app-version "$VERSION" --destination "$work"

# A retry can find a chart from an earlier, partially completed release.
status=$(curl --silent --show-error --retry 3 --connect-timeout 15 --max-time 60 \
  --output /dev/null --write-out '%{http_code}' \
  "https://hub.docker.com/v2/namespaces/widefleet/repositories/widefleet/tags/$VERSION")
case "$status" in
  404)
    printf '%s' "${DOCKERHUB_TOKEN:?}" | helm registry login "$registry" \
      --username "${DOCKERHUB_USERNAME:?}" --password-stdin --registry-config "$work/login.json"
    helm push "$work/widefleet-$VERSION.tgz" "$namespace" --registry-config "$work/login.json"
    ;;
  200) ;;
  *) echo "Docker Hub chart lookup failed: HTTP $status" >&2; exit 1 ;;
esac

# Check the anonymous install path. Helm puts timestamps in each archive,
# so compare the extracted contents even when retrying the same version.
DOCKER_CONFIG="$work/anonymous" helm pull "$namespace/widefleet" --version "$VERSION" \
  --registry-config "$work/anonymous.json" --untar --untardir "$work/published"
tar -xmzf "$work/widefleet-$VERSION.tgz" -C "$work"
diff -qr "$work/widefleet" "$work/published/widefleet"

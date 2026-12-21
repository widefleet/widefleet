#!/usr/bin/env bash
set -euo pipefail
version=${VERSION:?}
output=${RELEASE_IMAGES:?}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -R "$(dirname "${BASH_SOURCE[0]}")/../infra/helm/widefleet" "$work/"
sed -i "s/^version:.*/version: $version/" "$work/widefleet/Chart.yaml"
echo "appVersion: \"$version\"" >> "$work/widefleet/Chart.yaml"

# Immutable release retries must reproduce the same bytes, including tar metadata.
asset="widefleet-helm-$version.tgz"
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode='u=rwX,go=rX' \
  -C "$work" -cf - widefleet | gzip -n > "$output/$asset"
(cd "$output" && sha256sum "$asset" > "$asset.sha256")

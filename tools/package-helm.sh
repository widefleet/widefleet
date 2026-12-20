#!/usr/bin/env bash
# Package the release chart only after verifying the published image digests.
set -euo pipefail
version=${VERSION:?}
output=${RELEASE_IMAGES:?}
manifest="widefleet-images-$version.env"
(cd "$output" && sha256sum --check "$manifest.sha256")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -R "$(dirname "${BASH_SOURCE[0]}")/../infra/helm/widefleet" "$work/"
for component in control-plane runtime; do
  key=runtime
  if [[ $component == control-plane ]]; then key=controlPlane; fi
  name=${component^^}
  image=$(sed -n "s/^PLATFORM_${name//-/_}_IMAGE=//p" "$output/$manifest")
  if [[ ! $image =~ ^docker\.io/widefleet/$component@sha256:[0-9a-f]{64}$ ]]; then
    echo "Missing or invalid $component digest" >&2
    exit 1
  fi
  sed -i "s|^  $key: \"\"$|  $key: $image|" "$work/widefleet/values.yaml"
  grep -Fxq "  $key: $image" "$work/widefleet/values.yaml"
done
sed -i "s/^version:.*/version: $version/" "$work/widefleet/Chart.yaml"
echo "appVersion: \"$version\"" >> "$work/widefleet/Chart.yaml"

# Immutable release retries must reproduce the same bytes, including tar metadata.
asset="widefleet-helm-$version.tgz"
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode='u=rwX,go=rX' \
  -C "$work" -cf - widefleet | gzip -n > "$output/$asset"
(cd "$output" && sha256sum "$asset" > "$asset.sha256")

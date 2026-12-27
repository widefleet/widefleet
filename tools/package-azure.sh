#!/usr/bin/env bash
set -euo pipefail

bash -n infra/cloud/azure/launch.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl -fsSL --retry 3 https://github.com/Azure/bicep/releases/download/v0.48.1/bicep-linux-x64 -o "$work/bicep"
echo "b09ec25a9d376c1f8e33ede6ed22b587f915ad68488d5db77a6f9541748c7f6e  $work/bicep" | sha256sum -c
chmod +x "$work/bicep"
template=infra/cloud/azure/azuredeploy.json
"$work/bicep" build infra/cloud/azure/main.bicep --outfile "$work/azuredeploy.json"
if [[ "$1" == --update ]]; then
  cp "$work/azuredeploy.json" "$template"
  pnpm exec oxfmt --write "$template"
  exit
fi

# Bicep can reorder dependencies between builds, which also changes its template hash.
if ! jq -se '
  map(del(.metadata._generator.templateHash) |
      (.resources[] | select(.dependsOn) | .dependsOn) |= sort)
  | length == 2 and .[0] == .[1]
' "$template" "$work/azuredeploy.json" >/dev/null; then
  echo "Regenerate the Azure portal template with bash tools/package-azure.sh --update" >&2
  exit 1
fi
# Publish exactly the bytes served by the release tag on GitHub Raw.
cp "$template" "$1"

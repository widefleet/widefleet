#!/usr/bin/env bash
set -euo pipefail

bash -n infra/cloud/azure/launch.sh
curl -fsSL --retry 3 https://github.com/Azure/bicep/releases/download/v0.48.1/bicep-linux-x64 -o "$RUNNER_TEMP/bicep"
echo "b09ec25a9d376c1f8e33ede6ed22b587f915ad68488d5db77a6f9541748c7f6e  $RUNNER_TEMP/bicep" | sha256sum -c
chmod +x "$RUNNER_TEMP/bicep"
"$RUNNER_TEMP/bicep" build infra/cloud/azure/main.bicep --outfile "$1"

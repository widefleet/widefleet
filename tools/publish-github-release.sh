#!/usr/bin/env bash
set -euo pipefail

test "${GITHUB_REPOSITORY:?}" = widefleet/widefleet
test "${RELEASE_TAG:?}" = "v${VERSION:?}"
cli=${CLI_RELEASE_DIRECTORY:?}
images=${RELEASE_IMAGES:?}
runtime=${RELEASE_RUNTIME:?}

assets=("$cli/widefleet-$VERSION.tgz" "$cli/azuredeploy.json" "$cli/widefleet-aws.yaml")
for platform in linux-x64-gnu darwin-arm64 darwin-x64 win32-x64-msvc; do
  assets+=("$cli/widefleet-$platform-$VERSION.tgz")
done
for archive in linux-x64 darwin-arm64 darwin-x64 win32-x64; do
  assets+=("$cli/widefleet-cli-$VERSION-$archive.tar.gz")
done
for asset in "${assets[@]}"; do
  (cd "$cli" && sha256sum --check "$(basename "$asset").sha256")
done
(
  cd "$images"
  sha256sum --check "widefleet-images-$VERSION.env.sha256"
)
(
  cd "$runtime"
  sha256sum --check release.json.sha256
  jq -e --arg version "$VERSION" '.version == $version' release.json
)

assets+=("$images/widefleet-images-$VERSION.env" "$runtime/release.json")
attachments=()
for asset in "${assets[@]}"; do
  attachments+=("$asset" "$asset.sha256")
done

# Compare every platform's downloads before the draft can become immutable.
bash "$(dirname "${BASH_SOURCE[0]}")/upload-release-assets.sh" "${attachments[@]}"

draft=$(gh release view "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --json isDraft --jq .isDraft)
if [[ "$draft" == true ]]; then
  options=()
  if [[ "$VERSION" == *-rc.* ]]; then options+=(--prerelease --latest=false); fi
  # The Azure portal needs CORS, which GitHub release downloads don't provide.
  azure=$(jq -rn --arg url "https://raw.githubusercontent.com/$GITHUB_REPOSITORY/$RELEASE_TAG/infra/cloud/azure/azuredeploy.json" '$url | @uri')
  {
    if [[ -n "${AWS_TEMPLATE_BUCKET:-}${AWS_TEMPLATE_REGION:-}${AWS_TEMPLATE_ROLE_ARN:-}" ]]; then
      launch=$(bash "$(dirname "${BASH_SOURCE[0]}")/publish-aws-template.sh")
      printf '[Launch on AWS](%s)\n\n' "$launch"
    fi
    printf '[Deploy to Azure](https://portal.azure.com/#create/Microsoft.Template/uri/%s)\n\n' "$azure"
    # Stage candidate images for a Cloud Shell test before advertising the link.
    google_link=${GCP_INSTALLER_PUBLISH_LINK:-false}
    [[ "$google_link" == true || "$google_link" == false ]]
    if [[ "$google_link" == true || ( "$VERSION" == *-rc.* && -n "${GCP_INSTALLER_REPOSITORY:-}${GCP_INSTALLER_PROVIDER:-}" ) ]]; then
      launch=$(bash "$(dirname "${BASH_SOURCE[0]}")/publish-gcp-installer.sh")
      if [[ "$google_link" == true ]]; then
        printf '[Install on Google Cloud](%s)\n\n' "$launch"
      fi
    fi
    gh release view "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --json body --jq .body
  } > "$images/notes.md"
  options+=(--notes-file "$images/notes.md")
  gh release edit "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --draft=false --verify-tag "${options[@]}"
else
  # A rerun after publication only verifies identical assets, including on immutable releases.
  test "$draft" = false
fi
gh release view "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --json tagName,isDraft,isPrerelease \
  | jq -e --arg tag "$RELEASE_TAG" '.tagName == $tag and .isDraft == false and .isPrerelease == ($tag | contains("-rc."))'
echo "Published the complete GitHub Release $RELEASE_TAG." >> "${GITHUB_STEP_SUMMARY:?}"

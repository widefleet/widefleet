#!/usr/bin/env bash
set -euo pipefail

test "${GITHUB_REPOSITORY:?}" = widefleet/widefleet
test "${RELEASE_TAG:?}" = "v${VERSION:?}"
test "${GITHUB_REF:?}" = "refs/tags/$RELEASE_TAG"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-rc\.[1-9][0-9]*)?$ ]]
[[ "${REVISION:?}" =~ ^[a-f0-9]{40}$ ]]
provider=${GCP_INSTALLER_PROVIDER:?}
repository=${GCP_INSTALLER_REPOSITORY:?}
[[ "$provider" =~ ^projects/[0-9]+/locations/global/workloadIdentityPools/[a-z0-9-]+/providers/[a-z0-9-]+$ ]]
[[ "$repository" =~ ^([a-z0-9-]+)-docker\.pkg\.dev/([a-z][a-z0-9-]+)/([a-z][a-z0-9_-]*)$ ]]
resource="projects/${BASH_REMATCH[2]}/locations/${BASH_REMATCH[1]}/repositories/${BASH_REMATCH[3]}"
api="https://artifactregistry.googleapis.com/v1/$resource"
image="$repository/installer"
tag="$image:$RELEASE_TAG"

# Keep the short-lived Google credential out of the checkout and the image context.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export BUILDX_CONFIG=${BUILDX_CONFIG:-${DOCKER_CONFIG:-$HOME/.docker}/buildx}
export DOCKER_CONFIG="$work"
audience="//iam.googleapis.com/$provider"
curl -fsS --retry 3 -H "Authorization: bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN:?}" \
  --get --data-urlencode "audience=https:$audience" "${ACTIONS_ID_TOKEN_REQUEST_URL:?}" \
  | jq -e --arg audience "$audience" '{
      audience: $audience,
      grantType: "urn:ietf:params:oauth:grant-type:token-exchange",
      requestedTokenType: "urn:ietf:params:oauth:token-type:access_token",
      scope: "https://www.googleapis.com/auth/cloud-platform",
      subjectTokenType: "urn:ietf:params:oauth:token-type:jwt",
      subjectToken: (.value | strings | select(length > 0))
    }' \
  | curl -fsS -H 'Content-Type: application/json' --data-binary @- https://sts.googleapis.com/v1/token \
  | jq -er '.access_token | strings | select(length > 0)' > "$work/token"
printf 'Authorization: Bearer %s\n' "$(cat "$work/token")" > "$work/header"
curl -fsS --retry 3 -H "@$work/header" "$api" \
  | jq -e '.format == "DOCKER" and .dockerConfig.immutableTags == true' >/dev/null
docker login "${repository%%/*}" -u oauth2accesstoken --password-stdin < "$work/token" >&2

# Recover a previous upload after a failed release without moving an existing tag.
status=$(curl -sS --retry 3 -H "@$work/header" -o "$work/tag" -w '%{http_code}' \
  "$api/packages/installer/tags/$RELEASE_TAG")
case "$status" in
  200) digest=$(jq -er '.version | split("/") | last' "$work/tag") ;;
  404)
    docker buildx build --platform linux/amd64 --provenance=false --sbom=false \
      --label "org.opencontainers.image.source=https://github.com/$GITHUB_REPOSITORY" \
      --label "org.opencontainers.image.revision=$REVISION" \
      --label "org.opencontainers.image.version=$VERSION" \
      --metadata-file "$work/build" --tag "$tag" --push -f infra/cloud/gcp-installer/Dockerfile . >&2
    digest=$(jq -er '."containerimage.digest"' "$work/build")
    ;;
  *) echo "Cloud Shell tag lookup failed (HTTP $status)." >&2; exit 1 ;;
esac
[[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]
docker buildx imagetools inspect --raw "$tag" > "$work/manifest"
echo "${digest#sha256:}  $work/manifest" | sha256sum --check --status
docker buildx imagetools inspect --format '{{json .Image}}' "$image@$digest" \
  | jq -e --arg version "$VERSION" --arg revision "$REVISION" '
      .os == "linux" and .architecture == "amd64" and
      .config.Labels["org.opencontainers.image.source"] == "https://github.com/widefleet/widefleet" and
      .config.Labels["org.opencontainers.image.revision"] == $revision and
      .config.Labels["org.opencontainers.image.version"] == $version
    ' >/dev/null

jq -rn --arg tag "$tag" '"https://shell.cloud.google.com/cloudshell/editor?cloudshell_image=" + ($tag | @uri)'

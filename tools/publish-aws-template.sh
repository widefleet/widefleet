#!/usr/bin/env bash
set -euo pipefail

test "${GITHUB_REPOSITORY:?}" = widefleet/widefleet
[[ ${RELEASE_TAG:?} =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-rc\.[1-9][0-9]*)?$ ]]
export AWS_ROLE_ARN=${AWS_TEMPLATE_ROLE_ARN:?} AWS_REGION=${AWS_TEMPLATE_REGION:?}
key="cloudformation/$RELEASE_TAG/widefleet-aws.yaml"
template="${CLI_RELEASE_DIRECTORY:?}/widefleet-aws.yaml"
url="https://s3.$AWS_REGION.amazonaws.com/${AWS_TEMPLATE_BUCKET:?}/$key"

# The AWS CLI exchanges GitHub's short-lived identity for the release role.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export AWS_WEB_IDENTITY_TOKEN_FILE="$work/token"
curl -fsS -H "Authorization: Bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN:?}" \
  "${ACTIONS_ID_TOKEN_REQUEST_URL:?}&audience=sts.amazonaws.com" \
  | jq -ej '.value | strings | select(length > 0)' > "$AWS_WEB_IDENTITY_TOKEN_FILE"

# A retry can reuse a previous upload, but must never replace it.
aws s3api put-object --bucket "$AWS_TEMPLATE_BUCKET" --key "$key" --body "$template" \
  --if-none-match '*' >/dev/null || echo "Checking for an identical upload" >&2
aws s3api get-object --bucket "$AWS_TEMPLATE_BUCKET" --key "$key" "$work/uploaded.yaml" >/dev/null
cmp "$template" "$work/uploaded.yaml"
printf 'https://%s.console.aws.amazon.com/cloudformation/home?region=%s#/stacks/create/review?stackName=Widefleet&templateURL=%s\n' \
  "$AWS_REGION" "$AWS_REGION" "$(jq -rn --arg url "$url" '$url | @uri')"

#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "$0")/.." && pwd)"
if [[ "$(uname -s)/$(uname -m)" != Linux/x86_64 ]]; then
  echo 'The self-hosted runtime currently targets Linux x86-64.' >&2
  exit 1
fi
mkdir -p "$root/.tools"
tmp="$(mktemp -d "$root/.tools/workerd-install.XXXXXX")"
trap 'rm -rf -- "$tmp"' EXIT
curl --fail --location --proto '=https' 'https://registry.npmjs.org/@cloudflare/workerd-linux-64/-/workerd-linux-64-1.20261210.1.tgz' -o "$tmp/package.tgz"
echo "2941646806a551d9ed229976bb417f2ba963ca6f3a1a0c09f94b3de7575bcaa0  $tmp/package.tgz" | sha256sum --check
tar -xzf "$tmp/package.tgz" -C "$tmp" package/bin/workerd
install -m 755 "$tmp/package/bin/workerd" "$root/.tools/workerd"

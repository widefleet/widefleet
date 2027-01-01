#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "$0")/.." && pwd)"
version=1.20261210.1
case "$(uname -s)/$(uname -m)" in
  Linux/x86_64)
    package=workerd-linux-64
    checksum=2941646806a551d9ed229976bb417f2ba963ca6f3a1a0c09f94b3de7575bcaa0
    ;;
  Linux/aarch64|Linux/arm64)
    package=workerd-linux-arm64
    checksum=0af71e08bfa93ae5fa01340808185d870a5097747594a525c74df4c09f17abf7
    ;;
  *)
    echo 'The workerd installer requires Linux x86-64 or ARM64.' >&2
    exit 1
    ;;
esac
mkdir -p "$root/.tools"
tmp="$(mktemp -d "$root/.tools/workerd-install.XXXXXX")"
trap 'rm -rf -- "$tmp"' EXIT
curl --fail --location --proto '=https' "https://registry.npmjs.org/@cloudflare/$package/-/$package-$version.tgz" -o "$tmp/package.tgz"
echo "$checksum  $tmp/package.tgz" | sha256sum --check
tar -xzf "$tmp/package.tgz" -C "$tmp" package/bin/workerd
install -m 755 "$tmp/package/bin/workerd" "$root/.tools/workerd"

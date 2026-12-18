#!/bin/sh
# Fetches and unpacks the macOS SDK that Firefox's configure asks for, for the cross build
# (spec macos-build; docs/security/14-build-and-release-supply-chain.md, B26).
#
# Firefox's --enable-bootstrap fetches the same package itself, but in one try: its
# taskcluster/scripts/misc/unpack-sdk.py stops the build on the first HTTP error, and its retry
# after a wrong hash keeps hashing the bad bytes, so it can never succeed. Apple's CDN answers
# most requests from GitHub's hosted runners with a 403 for days at a time, and some with a
# transfer cut short, while a request a few seconds later succeeds (#2511). Mozilla's own CI is
# unaffected: there the script reads a copy on Mozilla's internal tooltool. So this script takes
# the URL, the SHA-512 and the path inside the package from the Firefox source that
# firefox-source.sh verified against Mozilla's signed SHA512SUMS, downloads over HTTPS only
# from Apple's swcdn.apple.com with retries, each from the start, and hands the file
# to Firefox's own unpack-sdk.py, which checks the SHA-512 again as it reads it. The build then
# takes the SDK from MACOS_SDK_DIR (--with-macos-sdk) and does not bootstrap it.
#
# Usage: tools/package/fetch-macos-sdk.sh <engine> <out>   -> the SDK in <out>
# FETCH_MACOS_SDK_DELAYS: the seconds to wait before each try, one number per try (for tests).
# FETCH_MACOS_SDK_DEADLINE: no try starts after this many seconds (for tests).
set -eu
# No globbing: the values split below come from files and must stay words.
set -f

engine=${1:?usage: fetch-macos-sdk.sh <engine> <out>}
out=${2:?usage: fetch-macos-sdk.sh <engine> <out>}

# 60 tries with about 17 minutes of waits between them. On 2026-12-18 about 2 tries in 15
# succeeded from a runner.
delays=${FETCH_MACOS_SDK_DELAYS:-"0 $(printf '5 %.0s' $(seq 19)) $(printf '15 %.0s' $(seq 20)) \
$(printf '30 %.0s' $(seq 20))"}
# 25 minutes: the workflow step's 30-minute timeout then never cuts a try short, so a failure
# ends with this script's own message.
deadline=$(($(date +%s) + ${FETCH_MACOS_SDK_DEADLINE:-1500}))

# The SDK version configure requires (and bootstraps as MacOSX<version>.sdk).
version=$(sed -n '/def mac_sdk_min_version/{n;s/^ *return "\([0-9.]*\)"$/\1/p;}' \
  "$engine/build/moz.configure/toolchain.configure")
[ -n "$version" ] || { echo "fetch-macos-sdk: no mac_sdk_min_version in configure" >&2; exit 1; }
name="MacOSX$version.sdk"

# The toolchain in macos-sdk.yml that has $name among its aliases: its three arguments are the
# package URL, its SHA-512 and the SDK's path inside the package.
args=$(awk -v want="$name" '
  /^[^ #-][^ ]*:$/ { if (found) exit; n = 0; inargs = 0; next }
  /^        arguments:$/ { inargs = 1; next }
  inargs && /^            - / { a[++n] = $2; next }
  { inargs = 0 }
  /^            - / && $2 == want && n == 3 { found = 1 }
  END { if (found) print a[1], a[2], a[3] }
' "$engine/taskcluster/kinds/toolchain/macos-sdk.yml")
[ -n "$args" ] || { echo "fetch-macos-sdk: no toolchain for $name in macos-sdk.yml" >&2; exit 1; }
# shellcheck disable=SC2086 # three words, none with spaces
set -- $args
url=$1 sha512=$2 prefix=$3

case "$url" in
  https://swcdn.apple.com/*) ;;
  *) echo "fetch-macos-sdk: $url is not on https://swcdn.apple.com/" >&2; exit 1 ;;
esac
printf '%s' "$sha512" | grep -Eqx '[0-9a-f]{128}' ||
  { echo "fetch-macos-sdk: $sha512 is not a SHA-512" >&2; exit 1; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
pkg="$work/sdk.pkg"
got=
try=0
for delay in $delays; do
  try=$((try + 1))
  sleep "$delay"
  [ "$(date +%s)" -lt "$deadline" ] || { try=$((try - 1)); break; }
  rm -f "$pkg"
  rc=0
  # No resume of a cut-off transfer: from a runner, every request for the rest of one (a Range
  # request) was refused with a 403, 18 times in a row, while whole requests got through.
  curl --fail --silent --show-error --proto =https --connect-timeout 30 --max-time 300 \
    --output "$pkg" "$url" || rc=$?
  if [ -s "$pkg" ] && [ "$(sha512sum < "$pkg" | cut -d' ' -f1)" = "$sha512" ]; then
    got=1
    break
  fi
  if [ "$rc" = 0 ]; then
    echo "fetch-macos-sdk: try $try: the file's SHA-512 is not $sha512" >&2
  else
    echo "fetch-macos-sdk: try $try: curl exited $rc" >&2
  fi
done
[ -n "$got" ] || { echo "fetch-macos-sdk: could not fetch $name after $try tries" >&2; exit 1; }
echo "fetch-macos-sdk: $name fetched in $try tries, SHA-512 $sha512"

rm -rf "$out"
env -u MOZ_AUTOMATION PYTHONPATH="$engine/python/mozbuild" \
  python3 "$engine/taskcluster/scripts/misc/unpack-sdk.py" "file://$pkg" "$sha512" "$prefix" "$out"
[ -f "$out/SDKSettings.json" ] ||
  { echo "fetch-macos-sdk: no SDKSettings.json in $out" >&2; rm -rf "$out"; exit 1; }
echo "fetch-macos-sdk: $name unpacked into $out"

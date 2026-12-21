#!/bin/sh
# Fetches and unpacks the macOS SDK that Firefox's configure asks for, for the cross build
# (spec macos-build; docs/security/14-build-and-release-supply-chain.md, B28).
#
# Firefox's --enable-bootstrap fetches the same package itself, but in one try: its
# taskcluster/scripts/misc/unpack-sdk.py stops the build on the first HTTP error, and its retry
# after a wrong hash keeps hashing the bad bytes, so it can never succeed. Apple's CDN answers
# many requests from GitHub's hosted runners with a 403 or a transfer cut short, for days at a
# time, while a request for a piece of the file often succeeds (#2511). Mozilla's own CI is
# unaffected: there the script reads a copy on Mozilla's internal tooltool. So this script takes
# the URL, the SHA-512 and the path inside the package from the Firefox source that
# firefox-source.sh verified against Mozilla's signed SHA512SUMS, downloads over HTTPS only
# from Apple's swcdn.apple.com in pieces, each tried again until it arrives, and hands the file
# to Firefox's own unpack-sdk.py, which checks the SHA-512 again as it reads it. The build then
# takes the SDK from MACOS_SDK_DIR (--with-macos-sdk) and does not bootstrap it.
#
# Usage: tools/package/fetch-macos-sdk.sh <engine> <out>   -> the SDK in <out>
#        tools/package/fetch-macos-sdk.sh --cache-key <engine>   -> macos-sdk-<version>-<sha512>
# FETCH_MACOS_SDK_CACHE: a directory the Actions cache restores <dir>/sdk.pkg into and saves it
# from (macos.yml only). The cache is a transport, never a source of trust: a cached file is used
# only when its SHA-512 is the pinned one, and a fetched file is put there only after that check.
# FETCH_MACOS_SDK_CHUNK, FETCH_MACOS_SDK_PAUSE, FETCH_MACOS_SDK_DEADLINE: the piece size in bytes,
# the seconds between tries and the seconds after which no failed try is repeated (release.yml
# sets the last two, the tests all three).
set -eu
# No globbing: the values split below come from files and must stay words.
set -f

key_only=
if [ "${1:-}" = --cache-key ]; then
  key_only=1
  engine=${2:?usage: fetch-macos-sdk.sh --cache-key <engine>}
else
  engine=${1:?usage: fetch-macos-sdk.sh <engine> <out>}
  out=${2:?usage: fetch-macos-sdk.sh <engine> <out>}
fi
cache=${FETCH_MACOS_SDK_CACHE:-}

# Pieces of 4 MiB, each tried again 5 seconds after a failure, until 25 minutes have passed
# (release.yml: 10 seconds and 2 hours). The workflow step's timeout is at least 5 minutes, one
# try, longer than the deadline, so a refusal that lasts to the deadline ends with this script's
# own message. The deadline is checked only after a failed try: a slow download whose pieces all
# arrive can still meet the step's timeout.
chunk=${FETCH_MACOS_SDK_CHUNK:-4194304}
pause=${FETCH_MACOS_SDK_PAUSE:-5}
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
printf '%s' "$version" | grep -Eqx '[0-9]+(\.[0-9]+)*' ||
  { echo "fetch-macos-sdk: $version is not an SDK version" >&2; exit 1; }

# The Actions cache key names both pins, so another SDK or another hash is another entry.
if [ -n "$key_only" ]; then
  echo "macos-sdk-$version-$sha512"
  exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
pkg="$work/sdk.pkg"
tries=0

# One try at the bytes $1 into the file $2 (more curl options after them); its exit status in rc.
# HTTPS only and no redirect, so every byte comes from swcdn.apple.com.
get() {
  range=$1 file=$2
  shift 2
  tries=$((tries + 1))
  rm -f "$file"
  rc=0
  curl --fail --silent --show-error --proto =https --connect-timeout 30 --max-time 300 \
    --range "$range" --output "$file" "$@" "$url" || rc=$?
  [ "$rc" = 0 ] || echo "fetch-macos-sdk: bytes $range: curl exited $rc" >&2
}

# Waits before the next try, or stops at the deadline.
pause() {
  sleep "$pause"
  [ "$(date +%s)" -lt "$deadline" ] && return 0
  echo "fetch-macos-sdk: could not fetch $name in $tries tries before the deadline" >&2
  exit 1
}

# A package the Actions cache restored counts only with the pinned SHA-512, the same check a
# download passes. An entry is never overwritten under its key, so a wrong one stays until
# someone deletes it; until then every run warns and fetches from Apple.
cached=
if [ -n "$cache" ] && { [ -e "$cache/sdk.pkg" ] || [ -L "$cache/sdk.pkg" ]; }; then
  if [ -f "$cache/sdk.pkg" ] && [ ! -L "$cache/sdk.pkg" ] &&
    [ "$(sha512sum < "$cache/sdk.pkg" | cut -d' ' -f1)" = "$sha512" ]; then
    cp "$cache/sdk.pkg" "$pkg"
    cached=1
    echo "fetch-macos-sdk: $name from the Actions cache, SHA-512 $sha512 as pinned; not fetched from Apple"
  else
    echo "::warning::fetch-macos-sdk: the cached $name package's SHA-512 is not the pinned one; fetching it from Apple. Delete the entry: gh cache delete macos-sdk-$version-$sha512"
  fi
  rm -rf "$cache/sdk.pkg"
fi

# The package's size, from the Content-Range of a one-byte request.
size=
[ -z "$cached" ] || size=0
while [ -z "$size" ]; do
  get 0-0 "$work/first" --dump-header "$work/head"
  [ "$rc" = 0 ] && size=$(tr -d '\r' < "$work/head" |
    sed -n 's|^[Cc]ontent-[Rr]ange: bytes 0-0/\([0-9]\{1,10\}\)$|\1|p' | tail -n 1)
  [ -n "$size" ] || pause
done

# Piece by piece: Apple's CDN refuses or cuts off a whole request to a runner far more often
# than it does a piece (#2511). A piece counts only when it arrived whole; the SHA-512 of the
# joined file decides, and a wrong one starts over.
while [ -z "$cached" ]; do
  : > "$pkg"
  from=0
  while [ "$from" -lt "$size" ]; do
    to=$((from + chunk - 1))
    [ "$to" -lt "$size" ] || to=$((size - 1))
    get "$from-$to" "$work/piece"
    if [ "$rc" = 0 ] && [ -f "$work/piece" ] &&
      [ "$(($(wc -c < "$work/piece")))" -eq $((to - from + 1)) ]; then
      cat "$work/piece" >> "$pkg"
      from=$((to + 1))
    else
      pause
    fi
  done
  [ "$(sha512sum < "$pkg" | cut -d' ' -f1)" = "$sha512" ] && break
  echo "fetch-macos-sdk: the file's SHA-512 is not $sha512; fetching it again" >&2
  pause
done
if [ -z "$cached" ]; then
  echo "fetch-macos-sdk: $name fetched in $tries tries, SHA-512 $sha512"
  # Kept for the save step only now that the SHA-512 is the pinned one.
  if [ -n "$cache" ]; then
    mkdir -p "$cache"
    rm -rf "$cache/sdk.pkg"
    cp "$pkg" "$cache/sdk.pkg.new"
    mv -f "$cache/sdk.pkg.new" "$cache/sdk.pkg"
  fi
fi

rm -rf "$out"
env -u MOZ_AUTOMATION PYTHONPATH="$engine/python/mozbuild" \
  python3 "$engine/taskcluster/scripts/misc/unpack-sdk.py" "file://$pkg" "$sha512" "$prefix" "$out"
[ -f "$out/SDKSettings.json" ] ||
  { echo "fetch-macos-sdk: no SDKSettings.json in $out" >&2; rm -rf "$out"; exit 1; }
echo "fetch-macos-sdk: $name unpacked into $out"

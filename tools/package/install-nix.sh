#!/bin/bash
# Installs Nix on a GitHub-hosted Ubuntu runner for the Nix package's checks (spec nix-package,
# decision 13): the release tarball of Nix's own installer, pinned by version and SHA-256 the way
# fetch-appimagetool.sh pins its tools, as a multi-user install whose daemon builds in Nix's
# sandbox. Never the install script from the web, which would fetch whatever it names. Renovate
# does not track this: bump the version and the checksum together, taking the checksum from the
# `hash=` line for x86_64-linux in https://releases.nixos.org/nix/nix-<version>/install, and check
# it against the downloaded tarball.
# Usage: tools/package/install-nix.sh   (then nix-build and nix-store are on PATH, and on
# $GITHUB_PATH when it is set)
set -euo pipefail

NIX_VERSION=2.35.6
NIX_SHA256=b12ab64a291e41846b9da37b7f56eafa7683deaa267bafb2ed43440ab2f45f13

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tarball="$work/nix.tar.xz"
curl --proto =https --tlsv1.2 --fail --silent --show-error --location --retry 3 --output "$tarball" \
  "https://releases.nixos.org/nix/nix-${NIX_VERSION}/nix-${NIX_VERSION}-x86_64-linux.tar.xz"
echo "$NIX_SHA256  $tarball" | sha256sum --check --quiet
tar -xJf "$tarball" -C "$work"
# No channel: every build names its nixpkgs, pinned by tools/package/nixpkgs.json.
"$work/nix-${NIX_VERSION}-x86_64-linux/install" --daemon --yes --no-channel-add --no-modify-profile

bin=/nix/var/nix/profiles/default/bin
[ -z "${GITHUB_PATH:-}" ] || echo "$bin" >> "$GITHUB_PATH"
"$bin/nix-build" --version

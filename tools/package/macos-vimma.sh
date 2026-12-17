#!/bin/sh
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
#
# `vimma` on the PATH, on macOS (#2461; spec macos-homebrew, decision 5). Firefox's launcher
# finds its libraries through the app bundle macOS gives it, which macOS takes from the path the
# binary was started by, without resolving links (xpcom/build/BinaryPath.h,
# CFBundleGetMainBundle): started through a link from outside the bundle, such as Homebrew's
# /opt/homebrew/bin/vimma, it prints "Couldn't load XPCOM." and exits. The cask links this
# script, Vimma.app/Contents/Resources/bin/vimma, instead; it finds the bundle from its own real
# path and runs the bundle's binary by that path, with the same arguments. It sits in a folder of
# its own so that vimma-open, which looks for a vimma beside itself first, still finds the
# binary. `/usr/bin/readlink -f` is in macOS 12.3 and later (the cask asks for macOS 15); it is
# named by its path so that PATH picks no other. Run as `sh vimma` with a name found on PATH,
# `$0` names a file in the current folder instead, and the script refuses to run.

self=$(/usr/bin/readlink -f -- "$0") || exit 1
case $self in
  */Contents/Resources/bin/vimma) ;;
  *)
    echo "vimma: this script runs only as an app's Contents/Resources/bin/vimma, not $self" >&2
    exit 1
    ;;
esac
exec "${self%/Resources/bin/vimma}/MacOS/vimma" "$@"

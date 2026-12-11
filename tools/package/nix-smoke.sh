#!/bin/bash
# Builds the Nix package of a release and checks it as a NixOS user would run it (spec
# nix-package, Tests, "Smoke script").
#
#   tools/package/nix-smoke.sh [--nixpkgs <dir>] <package.nix> [<vimma-X.Y.Z-linux-x86_64.tar.xz>]
#       builds release.yml's vimma.nix (the Nix repository's package.nix) and checks it. Given the
#       release tarball, it adds it to the store under its asset name first, so nothing is
#       downloaded; without it, Nix downloads the tarball the package pins. nix.yml's check job
#       (on the release tarball) and the Nix repository's check run this.
#   tools/package/nix-smoke.sh --stub
#       renders the package of a stub tarball with tools/package/nix.ts and checks it; only the
#       parts that need no real Firefox run. pkgbuild.yml runs this on pull requests.
#   tools/package/nix-smoke.sh --check-runpaths <dir>
#       the run-path check alone, on an installed package (for its tests).
#
# Outside --stub it needs only bash and Nix, so that the Nix repository's check can run it as it
# is, from a sparse checkout of this script, vimma-open.sh and nixpkgs.json: Xvfb, the D-Bus
# daemon, desktop-file-validate and patchelf come from the nixpkgs the package is built against,
# vimma-ctl from the package. It builds against the nixpkgs that nixpkgs.json pins, or --nixpkgs.
#
# It checks: the version line, vimma-ctl and the install-type marker; no policies.json and no
# updater files; that every folder in the run path of every ELF file exists, $ORIGIN resolved;
# the desktop entry, whose Exec is the package's own vimma-open, and vimma-open itself, which must
# be vimma-open.sh after its first line (the round trip of nix.ts's escape through Nix); and that
# vimma-open starts Vimma through the wrapper. On a release tarball it also checks: libxul.so's
# run path holds alsa-lib's and pipewire's lib; two builds at different store paths, an install
# and its update, share one profile with no [Install…] section; vimma-ctl without --profile and
# vimma-open reach the second; the downgrade check stops an older build from opening a profile a
# newer one used, until --allow-downgrade; and the FFmpeg the package chose has a libavcodec major
# that libxul.so names.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)

fail() {
  echo "nix-smoke: $*" >&2
  exit 1
}

# Every folder named in the run path of every ELF file under $1 must exist, $ORIGIN (or
# ${ORIGIN}) being the file's own folder: a missing one means a library that is not found.
check_runpaths() {
  local dir=$1 count=0 bad=0 file magic rpath entry folder
  while IFS= read -r -d '' file; do
    magic=
    IFS= read -r -n 4 magic < "$file" || true
    [ "$magic" = $'\x7fELF' ] || continue
    count=$((count + 1))
    rpath=$(patchelf --print-rpath "$file" 2>/dev/null) || rpath=
    [ -n "$rpath" ] || continue
    IFS=: read -r -a entries <<< "$rpath"
    for entry in "${entries[@]}"; do
      [ -n "$entry" ] || continue
      folder=${entry//'${ORIGIN}'/$(dirname "$file")}
      folder=${folder//'$ORIGIN'/$(dirname "$file")}
      if [ ! -d "$folder" ]; then
        echo "nix-smoke: ${file#"$dir"/}: run path folder $folder does not exist" >&2
        bad=1
      fi
    done
  done < <(find "$dir" -type f -print0)
  [ "$bad" = 0 ] || return 1
  echo "nix-smoke: run paths: $count ELF files, every folder exists"
}

if [ "${1:-}" = "--check-runpaths" ]; then
  check_runpaths "${2:?usage: nix-smoke.sh --check-runpaths <dir>}"
  exit
fi

nixpkgs=
if [ "${1:-}" = "--nixpkgs" ]; then
  nixpkgs=$(cd "${2:?usage: nix-smoke.sh --nixpkgs <dir> …}" && pwd)
  shift 2
fi

work=$(mktemp -d)
pids=()
cleanup() {
  local pid
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  # The store's files are read-only; the build links in work/ are only links.
  chmod -R u+w "$work" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

stub=0
tarball=
if [ "${1:-}" = "--stub" ]; then
  stub=1
fi

if [ "$stub" = 1 ]; then
  # A stub tarball with the release tarball's layout: shell scripts for vimma and vimma-ctl,
  # the updater files the package removes, and, for the run-path check, one dynamic executable
  # (the host's true) as pingsender. The stub vimma records its arguments and environment.
  repo=$(cd "$here/../.." && pwd)
  line=$(node "$repo/tools/release/version-line.ts")
  release=${line#Vimma }
  release=${release%% *}
  app="$work/stub/vimma"
  mkdir -p "$app/browser/chrome/icons/default" "$app/icons"
  cat > "$app/vimma" <<EOF
#!/bin/sh
if [ "\$1" = --version ]; then echo "$line"; exit 0; fi
{ printf 'arg=%s\n' "\$@"; printf 'LD_LIBRARY_PATH=%s\nMOZ_LEGACY_PROFILES=%s\n' "\$LD_LIBRARY_PATH" "\$MOZ_LEGACY_PROFILES"; } > "\$VIMMA_STUB_LOG"
EOF
  cp "$app/vimma" "$app/vimma-bin"
  printf '#!/bin/sh\necho "vimma-ctl %s (protocol 2)"\n' "$release" > "$app/vimma-ctl"
  chmod 755 "$app/vimma" "$app/vimma-bin" "$app/vimma-ctl"
  cp "$(type -P true)" "$app/pingsender"
  printf '[App]\nVendor=Vimma\nName=Vimma\nRemotingName=vimma-vimma\n' > "$app/application.ini"
  for f in updater updater.ini update-settings.ini icons/updater.png; do echo stub > "$app/$f"; done
  for size in 16 32 48 64 128; do echo "png $size" > "$app/browser/chrome/icons/default/default$size.png"; done
  tarball="$work/vimma-$release-linux-x86_64.tar.xz"
  tar -cJf "$tarball" -C "$work/stub" vimma
  pkg="$work/vimma.nix"
  node "$here/nix.ts" --tarball "$tarball" --commit "$(git -C "$repo" rev-parse HEAD)" --out "$pkg"
else
  pkg=$(cd "$(dirname "${1:?usage: nix-smoke.sh <package.nix> [<tarball>] | --stub}")" && pwd)/$(basename "$1")
  if [ -n "${2:-}" ]; then tarball=$(cd "$(dirname "$2")" && pwd)/$(basename "$2"); fi
fi

if [ -n "$tarball" ]; then
  # The store path fetchurl gives the tarball's URL under the same name and SHA-256.
  nix-store --add-fixed sha256 "$tarball"
fi

pin="$here/nixpkgs.json"
cat > "$work/smoke.nix" <<'EOF'
{ pkg, pinFile, nixpkgs ? "", copy ? "a" }:
let
  pin = builtins.fromJSON (builtins.readFile (/. + pinFile));
  src =
    if nixpkgs != "" then
      /. + nixpkgs
    else
      builtins.fetchTarball {
        url = "https://github.com/NixOS/nixpkgs/archive/${pin.rev}.tar.gz";
        inherit (pin) sha256;
      };
  pkgs = import src {
    config = { };
    overlays = [ ];
  };
  # Absolute paths given as strings, so that no character in them is read as Nix.
  vimma = pkgs.callPackage (/. + pkg) { };
in
{
  # A second build with the same files at another store path stands for an update.
  vimma = if copy == "a" then vimma else vimma.overrideAttrs { vimmaSmokeCopy = copy; };
  tools = pkgs.buildEnv {
    name = "vimma-nix-smoke-tools";
    paths = with pkgs; [
      xvfb
      dbus
      desktop-file-utils
      patchelf
    ];
  };
  info = pkgs.writeText "vimma-nix-smoke-info" ''
    version=${vimma.version}
    firefox=${vimma.passthru.firefoxVersion}
    alsa=${pkgs.lib.getLib pkgs.alsa-lib}/lib
    pipewire=${pkgs.lib.getLib pkgs.pipewire}/lib
    ffmpeg=${pkgs.lib.getLib vimma.passthru.ffmpeg}/lib
  '';
}
EOF
args=(--argstr pkg "$pkg" --argstr pinFile "$pin" --argstr nixpkgs "$nixpkgs")
build() { nix-build --no-out-link "$work/smoke.nix" "${args[@]}" "$@"; }
a=$(build -A vimma)
b=$(build -A vimma --argstr copy b)
[ "$a" != "$b" ] || fail "the two builds have one store path"
tools=$(build -A tools)
info=$(build -A info)
PATH="$tools/bin:$PATH"
value() { sed -n "s/^$1=//p" "$info"; }
expected="Vimma $(value version) · Firefox $(value firefox)"
echo "nix-smoke: built $a and $b"

# Behaviours 2 and 7: the version line, vimma-ctl, the marker.
[ "$("$a/bin/vimma" --version)" = "$expected" ] || fail "vimma --version is '$("$a/bin/vimma" --version)', want '$expected'"
ctl=$("$a/bin/vimma-ctl" --version)
case "$ctl" in "vimma-ctl $(value version) "*) ;; *) fail "vimma-ctl --version is '$ctl'" ;; esac
[ "$(cat "$a/lib/vimma/is-packaged-app")" = vimma-package=nix ] || fail "is-packaged-app: $(cat "$a/lib/vimma/is-packaged-app")"

# Decision 5: no policy file, no updater.
test ! -e "$a/lib/vimma/distribution/policies.json" || fail "the package has a policies.json"
for f in "$a/lib/vimma/updater" "$a/lib/vimma/updater.ini" "$a/lib/vimma/update-settings.ini" "$a/lib/vimma/icons/updater.png"; do
  test ! -e "$f" || fail "${f#"$a"/} is still there"
done
check_runpaths "$a"

# Behaviours 1 and 5: the desktop entry runs the package's own vimma-open, which is the
# release's script after the line patchShebangs rewrites.
desktop-file-validate "$a/share/applications/vimma-vimma.desktop"
grep -qx "Exec=$a/lib/vimma/vimma-open %u" "$a/share/applications/vimma-vimma.desktop" \
  || fail "the desktop entry's Exec is not $a/lib/vimma/vimma-open"
cmp <(tail -n +2 "$a/libexec/vimma-open") <(tail -n +2 "$here/vimma-open.sh") \
  || fail "libexec/vimma-open is not tools/package/vimma-open.sh"
test -f "$a/share/icons/hicolor/128x128/apps/vimma.png" || fail "no 128 px icon"

if [ "$stub" = 1 ]; then
  # vimma-open hands the link to the stub through the wrapper, with the wrapper's environment.
  log="$work/stub.log"
  VIMMA_STUB_LOG="$log" "$a/bin/vimma-open" "file:///nix-smoke"
  for _ in $(seq 50); do [ -s "$log" ] && break; sleep 0.1; done
  grep -qx "arg=file:///nix-smoke" "$log" || fail "vimma-open did not hand the stub the link: $(cat "$log" 2>/dev/null)"
  grep -q "^LD_LIBRARY_PATH=.*-libpulseaudio-" "$log" || fail "the stub ran without the wrapper's LD_LIBRARY_PATH"
  grep -qx "MOZ_LEGACY_PROFILES=1" "$log" || fail "the stub ran without MOZ_LEGACY_PROFILES=1"
  echo "nix-smoke: OK (stub): $expected"
  exit 0
fi

# Decision 5: libxul.so keeps alsa-lib and pipewire on its run path, which the wrapper leaves off
# LD_LIBRARY_PATH.
rpath=$(patchelf --print-rpath "$a/lib/vimma/libxul.so")
case ":$rpath:" in *":$(value alsa):"*) ;; *) fail "libxul.so's run path lacks alsa-lib: $rpath" ;; esac
case ":$rpath:" in *":$(value pipewire):"*) ;; *) fail "libxul.so's run path lacks pipewire: $rpath" ;; esac

# The chosen FFmpeg's libavcodec is one that libxul.so loads.
avcodec=("$(value ffmpeg)"/libavcodec.so.[0-9]*)
[ -e "${avcodec[0]}" ] || fail "the chosen FFmpeg has no libavcodec: $(value ffmpeg)"
major=${avcodec[0]##*/libavcodec.so.}
major=${major%%.*}
grep -aq "libavcodec.so.$major" "$a/lib/vimma/libxul.so" || fail "libxul.so does not load libavcodec.so.$major"

# Vimma under Xvfb, with a throwaway home and its own D-Bus session bus, and the control socket
# on, which vimma-ctl needs. Only the processes this script starts are stopped, by PID.
export HOME="$work/home" XDG_CONFIG_HOME="$work/home/.config" XDG_CACHE_HOME="$work/home/.cache"
unset WAYLAND_DISPLAY VIMMA_PROFILE MOZ_ALLOW_DOWNGRADE MOZ_LEGACY_PROFILES
mkdir -p "$HOME"
root="$XDG_CONFIG_HOME/vimma/vimma"
display=:$((100 + RANDOM % 800))
Xvfb "$display" -screen 0 1280x800x24 -nolisten tcp &
pids+=($!)
export DISPLAY=$display
# Its own configuration: the host's /etc/dbus-1 may not exist.
bus=$(dbus-daemon --config-file="$tools/share/dbus-1/session.conf" --fork --print-address=1 --print-pid=1 --nopidfile)
pids+=("$(echo "$bus" | sed -n 2p)")
export DBUS_SESSION_BUS_ADDRESS
DBUS_SESSION_BUS_ADDRESS=$(echo "$bus" | sed -n 1p)
for page in one two; do printf '<title>%s</title><p>%s</p>\n' "$page" "$page" > "$work/$page.html"; done

# The processes this script started from store path $1: their binary is in it and their HOME is
# this script's throwaway home, so a Vimma the user runs from the same store path is never one.
running() {
  [ -n "$1" ] || return 1
  local dir exe
  for dir in /proc/[0-9]*; do
    exe=$(readlink "$dir/exe" 2>/dev/null) || continue
    case "$exe" in "$1"/*) ;; *) continue ;; esac
    tr '\0' '\n' < "$dir/environ" 2>/dev/null | grep -qx "HOME=$HOME" || continue
    echo "${dir#/proc/}"
  done
}
stop() {
  local pid
  for pid in $(running "$1"); do kill "$pid" 2>/dev/null || true; done
  for _ in $(seq 100); do [ -z "$(running "$1")" ] && return; sleep 0.1; done
  for pid in $(running "$1"); do kill -9 "$pid" 2>/dev/null || true; done
}
# Waits until `vimma-ctl state` lists the page $1, or fails.
reaches() {
  local _ state
  for _ in $(seq 120); do
    state=$("$a/bin/vimma-ctl" state --json 2>/dev/null) || state=
    case "$state" in *"$1"*) return 0 ;; esac
    sleep 0.5
  done
  return 1
}
trap 'stop "$a"; stop "$b"; cleanup' EXIT

# Build A on an empty home writes the profile; its control socket is turned on for the rest.
"$a/bin/vimma" about:blank > "$work/a-first.log" 2>&1 &
for _ in $(seq 120); do
  [ -f "$root/profiles.ini" ] && compgen -G "$root/*/prefs.js" > /dev/null && break
  sleep 0.5
done
stop "$a"
[ -f "$root/profiles.ini" ] || fail "build A wrote no profiles.ini"
grep -q '^\[Install' "$root/profiles.ini" && fail "profiles.ini has an [Install…] section: $(cat "$root/profiles.ini")"
[ "$(grep -c '^\[Profile' "$root/profiles.ini")" = 1 ] || fail "profiles.ini has not one profile: $(cat "$root/profiles.ini")"
prefs=("$root"/*/prefs.js)
profile=$(dirname "${prefs[0]}")
echo 'user_pref("vimma.control.enabled", true);' >> "$profile/user.js"
cp "$root/profiles.ini" "$work/profiles.ini.a"

# Behaviour 5: with no Vimma running, vimma-open starts one through the wrapper.
"$a/bin/vimma-open" "file://$work/one.html"
reaches one.html || fail "vimma-open started no Vimma that vimma-ctl reaches"
read -r pid < <(running "$a")
environ=$(tr '\0' '\n' < "/proc/$pid/environ")
grep -q "^LD_LIBRARY_PATH=.*-libpulseaudio-" <<< "$environ" || fail "Vimma runs without the wrapper's LD_LIBRARY_PATH"
grep -qx "MOZ_LEGACY_PROFILES=1" <<< "$environ" || fail "Vimma runs without MOZ_LEGACY_PROFILES=1"
stop "$a"

# Behaviours 3, 4 and 5: build B, the update, opens the same profile, and vimma-ctl without
# --profile and vimma-open reach it.
started=$SECONDS
"$b/bin/vimma" about:blank > "$work/b.log" 2>&1 &
reaches about:blank || fail "vimma-ctl does not reach build B"
startup=$((SECONDS - started))
cmp "$work/profiles.ini.a" "$root/profiles.ini" || fail "build B changed profiles.ini: $(cat "$root/profiles.ini")"
# A profile folder is one with a prefs.js; Firefox adds other folders here (Profile Groups).
prefs=("$root"/*/prefs.js)
[ "${#prefs[@]}" = 1 ] && [ "$(dirname "${prefs[0]}")" = "$profile" ] \
  || fail "build B made another profile: ${prefs[*]}"
"$b/bin/vimma-open" "file://$work/two.html"
reaches two.html || fail "vimma-open did not hand build B the page"
stop "$b"

# Behaviour 9: a profile a newer build used stops build A, until --allow-downgrade.
compat="$profile/compatibility.ini"
sed -i 's/^LastVersion=.*/LastVersion=999.0_29991231000000\/29991231000000/' "$compat"
cp "$compat" "$work/compatibility.ini"
"$a/bin/vimma" about:blank > "$work/a-downgrade.log" 2>&1 &
# Three times as long as build B took to answer, so a slow start is not taken for a refusal.
sleep $((startup * 3 > 15 ? startup * 3 : 15))
"$a/bin/vimma-ctl" state > /dev/null 2>&1 && fail "build A opened a profile a newer build used"
stop "$a"
cmp "$work/compatibility.ini" "$compat" || fail "build A changed compatibility.ini"
"$a/bin/vimma" --allow-downgrade about:blank > "$work/a-allow.log" 2>&1 &
reaches about:blank || fail "build A with --allow-downgrade did not open the profile"
stop "$a"

echo "nix-smoke: OK: $expected"

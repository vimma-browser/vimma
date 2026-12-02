#!/bin/sh
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
#
# vimma-open: the desktop entry's launcher, and the command for `BROWSER=vimma-open` (specs
# docs/specs/workspace-routing.md, decision 6, and docs/specs/app-routes.md, decisions 6 to 10).
# The running Vimma gets a command line over D-Bus (on macOS, over its remote port) with nothing
# about who sent it. This walks the parent processes, nearest first, past openers and wrappers,
# keeping every other program and shell up to the terminal or app the desktop started
# (`python3,zsh,herdr,zsh,ghostty`), and hands `vimma -vimma-from <names> <url>` off with
# VIMMA_FROM=<names> (read by a Vimma that this call starts), so `[[routes]] app = "..."` rules
# can apply. The names are a hint: only lower-case tokens are passed, and Vimma checks them
# again. When no name is known (a Flatpak app behind the portal, a parent already gone), it hands
# off `vimma <url>`. `vimma-open --from <app> <url>` names the program itself and skips the walk.
# Any other arguments go to `vimma` unchanged.
#
# On Linux a step of the walk starts no process (the shell's `read` on /proc, never cat or tr;
# only under an AppImage runtime, a readlink to recognise it). macOS has no /proc: there it takes
# one `ps` listing of the user's own processes and walks that in the shell. The walk never runs a
# command of a multiplexer it passes: its server ends the list, since nothing it could ask names
# the right terminal (app-routes, decision 7).
#
# On macOS it lives in the app bundle, Vimma.app/Contents/Resources/vimma-open (the Homebrew
# cask links it onto PATH), and hands a running Vimma the link through the bundle's own vimma, or
# has LaunchServices start Vimma (`open -a`) when none runs, so Vimma never becomes the terminal's
# child (app-routes, decision 9).
#
# VIMMA_BIN (the browser), VIMMA_OPEN_PROC and VIMMA_OPEN_PPID (a fake /proc, for tests) and
# VIMMA_OPEN_MACOS_TOOLS (a directory holding the ps, pgrep and open to run, for tests; it selects
# the macOS walk) override. They give the caller no more than `--from` does: whatever they point
# at comes out only as token names, and the caller could run any of those programs itself.

proc=${VIMMA_OPEN_PROC:-/proc}

# macOS: no /proc, one ps listing instead, and `open` to start Vimma.
macos=
if [ -n "${VIMMA_OPEN_MACOS_TOOLS:-}" ]; then
  macos=1
  ps=$VIMMA_OPEN_MACOS_TOOLS/ps
  pgrep=$VIMMA_OPEN_MACOS_TOOLS/pgrep
  open=$VIMMA_OPEN_MACOS_TOOLS/open
elif [ -z "${VIMMA_OPEN_PROC:-}" ] && [ ! -d /proc/self ] && [ "$(uname -s)" = Darwin ]; then
  macos=1
  ps=/bin/ps
  pgrep=/usr/bin/pgrep
  open=/usr/bin/open
fi

# Where this script really is: the cask's vimma-open is a link to the one in the bundle. Not
# needed on Linux when VIMMA_BIN names the browser.
here=
if [ -z "${VIMMA_BIN:-}" ] || [ -n "$macos" ]; then here=$(dirname "$(readlink -f "$0")"); fi
# The app bundle around it, on macOS: Vimma.app/Contents/Resources/vimma-open.
app=
case $here in
  */Contents/Resources)
    if [ -x "${here%/Resources}/MacOS/vimma" ]; then app=${here%/Contents/Resources}; fi
    ;;
esac

# The browser: VIMMA_BIN, else the vimma next to this script (the Linux packages install both in
# one directory), else the bundle's, else vimma on PATH.
bin=${VIMMA_BIN:-}
if [ -z "$bin" ]; then
  if [ -x "$here/vimma" ]; then
    bin="$here/vimma"
  elif [ -n "$app" ]; then
    bin="$app/Contents/MacOS/vimma"
  else
    bin=vimma
  fi
fi

# Whether $1 is a token: [a-z0-9][a-z0-9._+-]{0,63}. Letters are listed, not ranges: a range
# follows the locale's collation in some shells.
token() {
  case $1 in
    '' | *[!abcdefghijklmnopqrstuvwxyz0123456789._+-]* | [!abcdefghijklmnopqrstuvwxyz0123456789]*)
      return 1
      ;;
  esac
  [ "${#1}" -le 64 ]
}

# $1 lower-cased, into $low, with no process: comm is at most 15 bytes (16 on macOS).
UPPER=ABCDEFGHIJKLMNOPQRSTUVWXYZ
LOWER=abcdefghijklmnopqrstuvwxyz
lower() {
  s=$1
  low=
  while [ -n "$s" ]; do
    c=${s%"${s#?}"}
    s=${s#?}
    case $c in
      [ABCDEFGHIJKLMNOPQRSTUVWXYZ])
        before=${UPPER%%"$c"*}
        rest=$LOWER
        n=${#before}
        while [ "$n" -gt 0 ]; do
          rest=${rest#?}
          n=$((n - 1))
        done
        c=${rest%"${rest#?}"}
        ;;
    esac
    low=$low$c
  done
}

# Openers and wrappers between the program and us, never the program meant.
skip() {
  case "$1" in
    xdg-open | gio | gio-launch-desk* | gtk-launch | kde-open | kde-open5 | kde-open6) return 0 ;;
    kioclient* | exo-open | exo-helper-* | gnome-open | gvfs-open | wslview) return 0 ;;
    sensible-browse* | x-www-browser | www-browser | vimma | vimma-open) return 0 ;;
    open | osascript | env | nohup | setsid | timeout | login) return 0 ;;
  esac
  return 1
}

# Where the chain ends without a name: init, the user's systemd, the portal, the compositor or
# session. Naming them would let `app = "hyprland"` match every link.
stop() {
  case "$1" in
    systemd | init | launchd | xdg-desktop-por* | flatpak-portal | flatpak-session*) return 0 ;;
    hyprland | sway | river | niri | kwin_wayland | kwin_x11 | gnome-shell | plasmashell) return 0 ;;
    gnome-session* | xfce4-session | uwsm | sddm | gdm* | lightdm | xorg | xwayland) return 0 ;;
  esac
  return 1
}

# The whole of /proc/<pid>/stat into $stat; a comm may hold a newline.
read_stat() {
  stat=
  # Checked first: a failed redirection on a loop may end a POSIX shell.
  [ -r "$proc/$1/stat" ] || return 1
  first=1
  while IFS= read -r line || [ -n "$line" ]; do
    if [ -n "$first" ]; then stat=$line; first=; else stat="$stat
$line"; fi
  done <"$proc/$1/stat"
  [ -n "$stat" ]
}

# macOS: the user's processes from one ps listing, indexed in the shell by pid, as n_<pid>
# (ucomm) and pp_<pid> (the parent). ps prints a name as it is, so a name holding a newline
# makes a line of its own: a pid listed twice (d_<pid>) is never believed, so such a name cannot
# forge a parent. -U selects by real user, which keeps the setuid login between a terminal and
# its shell in the listing; -A would list every user's processes.
index_ps() {
  listing=$("$ps" -U "$(id -u)" -o pid=,ppid=,ucomm= 2>/dev/null) || listing=
  while IFS= read -r row; do
    row=${row#"${row%%[! ]*}"}
    p=${row%% *}
    row=${row#"$p"}
    row=${row#"${row%%[! ]*}"}
    pp=${row%% *}
    # One space before ucomm, which keeps any spaces of its own; ps pads it to 16 columns.
    name=${row#"$pp"}
    name=${name# }
    name=${name%"${name##*[! ]}"}
    case $p in '' | *[!0123456789]*) continue ;; esac
    case $pp in '' | *[!0123456789]*) continue ;; esac
    # $p is digits only, so it can be part of a variable name; the name itself is only ever
    # assigned, never parsed.
    eval "seen=\${n_$p+x}"
    if [ -n "$seen" ]; then
      eval "d_$p=1"
    else
      eval "n_$p=\$name pp_$p=\$pp"
    fi
  done <<EOF
$listing
EOF
}

# The name of process $1 into $comm and its parent into $ppid; fails when it is not known.
step() {
  if [ -n "$macos" ]; then
    case $1 in '' | *[!0123456789]*) return 1 ;; esac
    eval "seen=\${n_$1+x} twice=\${d_$1-}"
    [ -n "$seen" ] && [ -z "$twice" ] || return 1
    eval "comm=\$n_$1 ppid=\$pp_$1"
    return 0
  fi
  read_stat "$1" 2>/dev/null || return 1
  # "pid (comm) state ppid ...": comm may hold spaces and parentheses, so cut at the last ")".
  rest=${stat##*) }
  ppid=${rest#* }
  ppid=${ppid%% *}
  comm=${stat#*\(}
  comm=${comm%) *}
}

walk() {
  [ -z "$macos" ] || index_ps
  list=
  count=0
  last=
  # "blind" when the walk passed a name that is not a token or hit the step limit, so it may
  # not have seen the terminal; else "seen" (pid 1, a stop-list process, a parent that is gone).
  ended=seen
  pid=${VIMMA_OPEN_PPID:-$PPID}
  steps=0
  while :; do
    [ "$pid" -gt 1 ] 2>/dev/null || break
    if [ "$steps" -ge 32 ]; then
      ended=blind
      break
    fi
    steps=$((steps + 1))
    step "$pid" || break
    lower "$comm"
    case $low in
      "tmux: server" | "tmux: client") low=tmux ;;
    esac
    if [ -z "$macos" ] && [ -n "${APPIMAGE:-}" ] && [ "$(readlink "$proc/$pid/exe" 2>/dev/null)" = "$APPIMAGE" ]; then
      : # the AppImage runtime that started our AppRun: its exe is the .AppImage file
    elif stop "$low"; then
      break
    elif skip "$low"; then
      :
    elif ! token "$low"; then
      # Passed over, not an end: a child that renames itself (prctl, a copy named "a b") must
      # not hide an agent CLI's name above it from the agent rule (app-routes, decision 5).
      ended=blind
    elif [ "$low" != "$last" ]; then
      list="$list $low"
      count=$((count + 1))
      last=$low
    fi
    [ "$ppid" = "$pid" ] && break
    pid=$ppid
  done
  # A terminal the walk could not see (VS Code's helper is not a token) names itself, last.
  # Never after a walk that ended normally: a job an agent CLI left behind is reparented to pid 1
  # and still inherits the terminal's TERM_PROGRAM (app-routes, decision 8).
  if [ "$ended" = blind ] && [ -n "${TERM_PROGRAM:-}" ] && [ "${#TERM_PROGRAM}" -le 64 ]; then
    lower "$TERM_PROGRAM"
    if token "$low"; then
      case " $list " in
        *" $low "*) ;;
        *)
          list="$list $low"
          count=$((count + 1))
          ;;
      esac
    fi
  fi
  # At most eight: the seven nearest and the farthest, the terminal or app rules name most.
  names=
  i=0
  for n in $list; do
    i=$((i + 1))
    if [ "$i" -le 7 ] || [ "$i" -eq "$count" ]; then names="$names,$n"; fi
  done
  names=${names#,}
}

# The browser in its own session, so a caller that waits for its browser command (CPython's
# webbrowser, gh) returns at once, and a Vimma this starts is never the terminal's child.
handoff() {
  # Inside an AppImage (its AppRun runs us from the mount, $APPDIR), the runtime unmounts the
  # image once this process exits, so the browser runs in its place instead. Checked by our own
  # path: another AppImage app's APPIMAGE and APPDIR reach its children too.
  # APPDIR is compared resolved too, as our own path is: the mount can sit under a symlink
  # (macOS's /var/folders is /private/var/folders, a TMPDIR that is a link).
  if [ -n "${APPDIR:-}" ]; then
    appdir=$(readlink -f "$APPDIR" 2>/dev/null)
    # An empty one would make the pattern "/*", which every path matches.
    [ -n "$appdir" ] || appdir=$APPDIR
    case $(readlink -f "$0") in
      "$APPDIR"/* | "$appdir"/*) exec "$@" ;;
    esac
  fi
  if command -v setsid >/dev/null 2>&1; then
    setsid -f "$@" </dev/null >/dev/null 2>&1
  else
    nohup "$@" </dev/null >/dev/null 2>&1 &
  fi
  exit 0
}

# macOS: a running Vimma gets the link from the bundle's vimma, which forwards it over the remote
# port and exits; one that is not running is started by LaunchServices (`open -a`), with the URL
# as an argument and the names in VIMMA_FROM, so it is never the terminal's child, and no Apple
# Event is sent (one would need the Automation permission). `open` passes its own environment on,
# so VIMMA_FROM is unset there and given with --env only. Outside a bundle (a build from source),
# only the first way. $1: the names ("" for none); $2: the URL.
handoff_macos() {
  unset VIMMA_FROM
  if [ -n "$app" ] && ! "$pgrep" -U "$(id -u)" -x vimma >/dev/null 2>&1; then
    if [ -n "$1" ]; then exec "$open" -a "$app" --env "VIMMA_FROM=$1" --args "$2"; fi
    exec "$open" -a "$app" --args "$2"
  fi
  if [ -n "$1" ]; then
    VIMMA_FROM=$1
    export VIMMA_FROM
    set -- "$bin" -vimma-from "$1" "$2"
  else
    set -- "$bin" "$2"
  fi
  nohup "$@" </dev/null >/dev/null 2>&1 &
  exit 0
}

# Hands the URL $2 off with the names $1 ("" for none), and never a VIMMA_FROM this launcher did
# not set (one inherited from the caller's environment).
send() {
  [ -z "$macos" ] || handoff_macos "$1" "$2"
  if [ -n "$1" ]; then
    VIMMA_FROM=$1
    export VIMMA_FROM
    handoff "$bin" -vimma-from "$1" "$2"
  fi
  unset VIMMA_FROM
  handoff "$bin" "$2"
}

# A single argument that starts with "-" would reach vimma as a flag (-profile,
# -remote-debugging-port...): refuse it.
refuse_flag() {
  case "$1" in
    -*)
      echo "vimma-open: refusing a URL that is a flag: $1" >&2
      exit 64
      ;;
  esac
}

if [ "${1-}" = "--from" ]; then
  if [ "$#" -ne 3 ] || ! token "$2"; then
    echo "vimma-open: --from takes a program name ([a-z0-9][a-z0-9._+-]*, at most 64) and one URL" >&2
    exit 64
  fi
  refuse_flag "$3"
  send "$2" "$3"
fi

if [ "$#" -eq 1 ]; then
  refuse_flag "$1"
  walk
  send "$names" "$1"
fi

unset VIMMA_FROM
exec "$bin" "$@"

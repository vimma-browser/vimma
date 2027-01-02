# Vimma user guide

Vimma brings the habits of Vim and tmux to the browser, so you can move through the web the way
you move through your code. This guide walks you through it in the order you will meet it: your
first launch, the two key layers, then tabs, panes, workspaces and the settings that make it
yours.

Vimma is in alpha. The guide describes what works now; known gaps are listed in
[limits.md](limits.md).

## Features at a glance

What works today. Each line links to the section that explains it.

**Learning the keys**

- **[The tutorial](#the-tutorial)** (`:tutor`): fourteen short lessons teach both layers by
  having you press the keys on the page itself, with the keys as your `config.toml` binds them;
  the first eight, the first steps, take about ten minutes. A step is ticked when its result is
  there, whichever key made it.

**On the page, Vim-style keys**

- **Moving** ([the two layers](#the-two-layers)): `j`/`k`/`h`/`l` scroll, `d`/`u` move half a
  page, `gg`/`G` go to the top and bottom, and `H`/`L` go back and forward. `gs` chooses
  [which panel](#pages-with-several-scrolling-panels) they scroll.
- **[Link hints](#link-hints):** `f` labels every link, button and field, and a label's letters
  follow it. `gF` opens a link in a new tab: in the background, or with an upper-case last key,
  switching to it. `gh` [hovers](#hovering-an-element) what a page shows only under the mouse.
  With `hint_filter = "text"` you [type a link's text instead](#typing-link-text-instead-of-labels)
  and a number picks.
- **Copying:** `F` ([element focus](#copying-a-paragraph-element-focus)) copies a paragraph,
  list item or code block with `y`. `v` and `V` start a selection in [copy mode](#copy-mode), as
  in Vim, with Vim motions and `y`; `ctrl+b [` enters it with only a caret, as in tmux.
  `gy` copies the address of the link at the caret, in the selection or that a find landed on.
- **Finding:** `/` [finds](#find) as you type, in frames and PDFs too. `ctrl+b f g`
  ([live grep](#live-grep)) searches the text of every tab in the workspace.
- **Typing** ([normal and insert mode](#normal-and-insert-mode)): text fields take insert mode,
  and `Esc` leaves it. One `Esc` also leaves the address bar for the page.
- **[Logins](#the-login-key):** `gl`, or `ctrl+b s` with the caret already in the field, fills
  the page's login from Firefox's saved logins or from your password manager add-on (Bitwarden,
  KeePassXC-Browser, 1Password, Proton Pass and others), and labels a manager's open list of
  logins so that one more key picks one.
- **[Command line](#the-command-line):** `:` with completion and history; `|` runs several
  commands from one line or one key, and [`[commands]`](#named-commands) gives such a line a
  name of your own.
- **[PDFs with the same keys](#pdf-viewer):** `J`/`K` and `12G` by page, zoom and fit (`+`, `-`,
  `a`, `s`), two pages side by side, the outline beside the page with `Tab` and a filter, marks,
  presentation with `:present`, and `page 3/12` with the match count in the status bar. The
  viewer follows your theme, and Vimma's own keys keep their meaning there.
- **[Local text files](#local-text-files):** a local `config.toml`, `compose.yaml`, `.mts`
  module and other text formats open in the tab as text, where hints, find and copy mode work,
  instead of offering to save themselves (Linux); `:viewsource path` shows any other local file
  as text.

**In the window, tmux-style keys after the prefix `ctrl+b`**

- **Tabs** ([keys](#keys)): after the prefix, `c` opens one, `n`/`p` and `1..9` move
  between them, a split [counted as one stop](#a-split-as-one-stop-views), and `;` goes back to
  the tab you used before. A new tab opens at the end, or
  [right after or before the current one](#where-a-new-tab-opens).
  [Tab search and tab rename](#tab-search-and-tab-rename) find a tab in any workspace, close
  it from the list (`ctrl+x`), and give it a name of your own.
  [`:drop`](#a-key-for-a-site) bound to a key goes to the tab that shows a site or a bookmark,
  wherever it is, or opens it.
  A [bookmark folder](#bookmarks) opens as a set of tabs with one key
  (`:bookmarkfoldertabs reading`), the pages you already have open left as they are, here or in
  a workspace of its own (`:bookmarkfoldertabs reading +`); in the bookmarks panel, `space` marks
  bookmarks and folders to open together
  ([sets of pages without tab groups](#sets-of-pages-without-tab-groups)).
- **Split panes:** up to 8, also after the prefix (`v`, `-`, `h/j/k/l`, `z` zoom, `shift+z` zoom
  the next pane, `!` out of the split, swap, resize), in tiling
  [layouts](#layouts) (`enter` dwindle, `space` cycles tmux's presets). A workspace keeps
  [several splits](#several-splits), one shown at a time (`]s` / `[s` to step,
  `ctrl+b shift+s` to pick).
- **[Workspaces](#workspaces):** each one a container with its own logins and cookies, kept with
  its tabs and split layout across restarts. `ctrl+^` goes back to the last one.
- **[Private workspace](#private-workspace)** (`ctrl+b shift+p`): Firefox's private browsing,
  one key away.
- **[Temporary containers](#temporary-containers)** (`ctrl+b t`, `:tmp`): a pane or tab with
  cookies of its own beside your signed-in tabs, deleted when its last tab closes.
- **[Side panel](#side-panel)** (`ctrl+b b`): reaches any tab with Vim's counts (`4j`, `12G`)
  and shows marked tabs together as panes.
- **[Tab line](#tab-line):** a row of text at the top of the window that lists this workspace's
  tabs with their numbers once there are two or more. `gb` labels them and one more key goes
  there; `12gb` goes to tab 12. With `tabline_mouse = true`, a click on a tab switches to it and
  a double click closes it. [Tab colours](#tab-colours) mark a site's tabs, or the tabs of a
  domain or a URL prefix, there and in the side panel, and
  [tab rules can name them](#naming-a-sites-tabs): `[GH] Pull requests` or `calendar`.
- **[No toolbar](#hiding-the-toolbar)** by default: the page reaches the top of the window, the
  address bar comes back when you need it, and `ctrl+b u` shows the whole toolbar.
- **[Sleeping tabs](#sleeping-tabs):** a tab you have not looked at for two hours unloads its
  page and keeps its place, history and scroll position; selecting it loads it again. Tabs on
  screen, playing sound or sharing a camera stay loaded, and `[tabs] sleep_after` sets the time.
  `:sleep` puts this workspace's other tabs to sleep at once, and `z` in the side panel the
  highlighted or marked ones; `:wake` loads them again in the background.
- **[Downloads](#downloads):** `ctrl+b d` lists them with live progress. One key opens a file,
  shows it in a tab instead of another app's window, shows it in its folder, pauses, retries,
  removes or deletes it, or allows a blocked one through Firefox's own warning. The status bar shows `↓ 42%` while they run and `↓ done`,
  `↓ failed` or `↓ blocked` after, so Firefox's downloads panel no longer drops the toolbar over
  the page. While you are away from Vimma, a desktop notification says when they have ended.

**Yours to change**

- **[Every key is yours](#every-key-is-yours):** any binding, the prefix and the leader remap in
  [config.toml](#configtoml), which applies on save. Firefox's own shortcuts are Vimma bindings
  too ([Firefox's own shortcuts](#firefoxs-own-shortcuts)), and `ctrl+b ?` lists every binding,
  searchable. One line, `all = true` under `[unbind]`, switches every default key off for a
  keymap of your own.
- **[Several files](#several-files):** `config.toml` can import other files with one `import`
  line, so one set of dotfiles serves several machines and a private part stays out of a public
  repository.
- **[Search engines](#search-engines)** and `@aliases` from `config.toml`, such as `@gh vimma`.
- **[Bookmarks in a file](#bookmarks-in-a-file):** each workspace's bookmarks in
  `bookmarks.toml` beside `config.toml`, mirrored into Firefox's bookmarks and reloaded on save,
  with each bookmark's keyword and tags. Changes made in Firefox's Library or by Sync are written
  back, keeping your comments, and `:bookmarks export` writes the file from the bookmarks you
  already have.
- **[Theming](#colours-and-themes):** the bars, Firefox's toolbar, menus, dialogs and settings
  pages, pickers, hints, start page and sidebar follow your desktop theme and change with it, or
  take your own colours. [`[theme] font_size`](#text-size) makes Vimma's own text larger or
  smaller without touching web pages, and `hint_font_size` the link-hint labels alone, which
  [`hint_background`, `hint_text` and `hint_typed`](#changing-colours) can colour too.
- **[Accessible](#accessibility):** Vimma's own UI works with a screen reader and meets WCAG AA
  contrast in dark and light themes.

**Firefox underneath, and updates**

- **[Privacy defaults](#privacy-defaults):** the same user agent and [add-on](#add-ons)
  compatibility as Firefox; no studies, sponsored content or telemetry uploads; Safe Browsing
  on. [`:site`](#site-permissions) shows and changes a site's permissions from the keyboard.
- **[Update checks](#updates)** (from 0.1.2): the status bar says when a newer Vimma exists, in
  red for a security release, and `:update` shows the exact commands for how you installed it.
  - The AppImage replaces its own file with a newer release checked against the signed update
    file, and runs it from the next start. A tarball built with Firefox's updater installs a
    signed update at its next start.
  - Vimma's signed apt, dnf, zypper and pacman [repositories](#package-repositories) update it
    with the rest of the system.
  - A short message announces each new version once. A security release asks once per session
    whether to show the update command and, once it is in place, whether to restart; `:restart`
    restarts into it.
  - After an update that changes what you see, Vimma opens its release notes once in a new tab,
    with the releases since you last looked first, from notes built into Vimma; closing the tab
    returns to where you were, and [`:whatsnew`](#updates) opens the notes at any time.

**Agents and scripts**

- **Scriptable** ([vimma-ctl](#scripting-with-vimma-ctl), shipped and updated with Vimma): a
  token-protected control socket for your own scripts and window-manager bindings.
- **AI agents in a workspace of their own** ([agent workspace](#agent-workspace)): Claude Code,
  Codex, opencode and Copilot reach one workspace through MCP, with its own cookies and logins.
  There they read pages (an overview first, then the part they need), open, scroll and search
  them, follow their links, list and click their buttons, fill their fields (never a password or
  card number), take a screenshot, read a page's errors and show you a page.
- **You stay in charge** ([what Vimma protects](#what-vimma-protects-and-what-it-does-not)): an
  agent asks you once when its task starts, saying what a yes allows, and then works through
  the task, sending ordinary forms and opening new sites, until it quits; it speaks again only
  when it needs you or is done. `[mcp] ask = "sends"` asks again at each form with text or
  personal details and each new site ([What a grant covers](#what-a-grant-covers)). An agent
  never pays: at a payment step it stops and leaves the tab to you, unless Vimma does not
  recognise the checkout as one. Nor does it send a form that holds a password, card number,
  one-time code or file you entered: that tab is left to you too.
- **[APIs for agents](#apis-for-agents):** an agent calls a service's API instead of working
  through its pages, with only the fields it needs. Add a service with `:api add` and the
  address of its OpenAPI description (JSON, OpenAPI 3.0 or 3.1, or Swagger 2.0), write its file in
  `~/.config/vimma/apis/`, or try one an agent proposes for that agent alone before keeping it.
  Vimma holds the token. Under the agent's grant a change runs, and one that deletes, sends or
  is otherwise hard to undo asks you, with the whole request in `:mcp request`; an agent never
  pays through an API either.
- **[Recording a site's API](#recording-a-sites-api):** for a site that publishes no API, such
  as a grocery shop, `:api record shop` records the shapes of the requests its own pages make
  while you use it in the agent workspace, and of their values only the few the site sends
  every time; an agent can ask to record too, and it starts under the grant you gave that agent,
  or on your `y`. An agent then
  proposes the few operations a task needs and `k` keeps them, or you pick them yourself with
  `p` in `:api`; a recording not kept waits 7 days. Later tasks call them with the
  sign-in you made on the site: reads under the agent's grant, each change asked, with `m` for
  50 more of the same operation. Requests that read as ordering or paying are left out.
- **[Vimma's own agent](#vimmas-own-agent):** `ctrl+b i` opens a chat window where you write a
  task and watch every step. It runs a local model (Ollama, LM Studio, llama.cpp), a hosted one
  by API key, or the
  [Claude Code, Codex, Gemini CLI or Mistral Vibe](#using-an-agent-cli-in-the-chat-window) you
  already have,
  on its own login.
  - It works in the agent workspace through the same tools and checkpoints. A checkpoint waits
    for your answer however long you take, and a notice says when a task ends or asks.
  - Several conversations run at once, each on its own tabs and logins; `gt` goes to the tab a
    conversation works on.
  - Conversations are kept, encrypted, without page text, with a record of every checkpoint you
    answered. `E` saves one as a Markdown file, and the agent saves a CSV or other text file
    only after asking.

## Every key is yours

The keys in this guide are defaults, not decisions. Every binding, the `ctrl+b` prefix and the
`space` leader can be remapped in `~/.config/vimma/config.toml`. The leader has no default
bindings; it is there for your own. The file Vimma creates lists every setting, commented out,
under its table. These edits move the prefix to `ctrl+a`, move the leader to `,`, and add a
leader binding (`, n`) for the side panel: uncomment each line under its `[keys]` or `[modal]`
header and change its value.

```toml
[keys]
prefix = "ctrl+a"                           # the prefix, ctrl+b by default as in tmux
toggle_sidebar = ["prefix+b", "<leader>n"]  # side panel: prefix b, and now also leader n

[modal]
leader = ","                                # the leader, space by default as in many Vim setups
```

Firefox's own keys (`ctrl+t`, `alt+left`, `F5`, `ctrl+plus`, `F12`, …) are Vimma bindings too,
with Firefox's meaning, so they are remapped the same way: `new_tab = ["prefix+c"]` under `[keys]`
takes `ctrl+t` away from "New tab" ([Firefox's keys are Vimma bindings](#firefoxs-keys-are-vimma-bindings)).

Every mode keeps at least one key that leaves it, so no file can leave you stuck in a mode: to
take `Esc` from insert mode, first bind `normal_mode` to another key there
([A way out](#configtoml) under config.toml).

To design a keymap from nothing, switch every default key off and bind only the keys you want:

```toml
[unbind]
all = true                      # every default key off; the keys below are the only ones

[modal.normal]
j = "scroll.down"
k = "scroll.up"
x = "tab.close"

[keys]
new_tab = ["ctrl+t"]
```

What stays is the way back: `Esc` out of each mode, `:` for the command line, `ctrl+b ?` for the
list of keys, and the prefix. Each of those defaults goes too once you bind its action to a key
of your own in that mode (`"<C-c>" = "mode.normal"` under `[modal.insert]` makes `ctrl+c` the only
way out of insert mode). Copy the lines you want from
[defaults.toml](https://github.com/vimma-browser/vimma/blob/main/packages/vimma-core/defaults.toml)
to keep them: a line you write stays, also when it repeats a default. `normal = "all"` under
`[unbind]` does the same for one mode and leaves the others' defaults as they are. `ctrl+b ?`
then says `default keys are off` under its legend, marks each default that stayed as a way out
`(kept)`, and stars only the actions whose keys your file writes. Every `:` command keeps
working whatever is bound. To answer agent requests, bind `agent_prompt` too
(`agent_prompt = ["prefix+shift+a"]` under `[keys]`).

Save the file and the change applies within 2 seconds, without a restart. [config.toml](#configtoml) has the
details, and [bindings.md](bindings.md) lists every action's config name with its default keys.

## Getting started

### Installing

On Arch Linux, Debian, Ubuntu, Fedora and openSUSE, Vimma's package repository keeps Vimma up to
date: you set it up once, and from then on the system's own upgrade command updates Vimma with
everything else ([Package repositories](#package-repositories)). Every release is also a
set of files to download and install by hand ([Release files](#release-files)). On NixOS and
anywhere else Nix runs, a flake installs Vimma and your system's updates keep it current
([NixOS and Nix](#nixos-and-nix)), and macOS has a `.dmg` and a Homebrew cask ([macOS](#macos)).

#### Package repositories

Vimma publishes signed repositories for pacman, apt, dnf and zypper on `updates.vimma.dev`. Each
package manager checks a signature made with Vimma's package key before it installs anything, and
refuses a package or a package list that the key did not sign. The key's fingerprint is

```text
1106 49CB 2BC1 1400 828D  D0D4 97FD 3D2B 24AD 4390
```

Compare it with what dnf, zypper or `pacman-key` shows before you accept the key. The
repositories carry every published release for Linux x86_64, never a pre-release; the package
files themselves download from the GitHub Release, and the signed package list pins each one's
checksum.

Arch Linux takes three short steps; on the other distributions one command sets up the
repository and installs Vimma. Each command stops at the first step that fails and can be run
again. To split them further, see [Step by step](#step-by-step) below.

**Arch Linux and Omarchy:**

1. Set up the repository (the same on Arch and Omarchy). `--lsign-key` names the key's full
   fingerprint, so it fails unless the key downloaded is Vimma's:

   ```sh
   curl -fsSL https://updates.vimma.dev/vimma-packages.asc | sudo pacman-key --add - \
     && sudo pacman-key --lsign-key 110649CB2BC11400828DD0D497FD3D2B24AD4390 \
     && { grep -q '^\[vimma\]' /etc/pacman.conf || printf '\n[vimma]\nSigLevel = Required\nServer = https://updates.vimma.dev/arch/$arch\n' | sudo tee -a /etc/pacman.conf >/dev/null; }
   ```

2. Update the system the way you usually do, which also reads the new repository:
   `sudo pacman -Syu` (on Omarchy: `omarchy update`).
3. Install Vimma:

   ```sh
   sudo pacman -S --needed vimma-bin
   ```

Step 3 has no `-y` or `-u`, so it never makes a partial upgrade, and Omarchy's update guard lets
it through; the system update in step 2 is your usual one. Updates afterwards:
`sudo pacman -Syu`, or `omarchy update` on Omarchy.

**Debian 12+, Ubuntu 22.04+:**

```sh
curl -fsSL https://updates.vimma.dev/apt/vimma.sources | sudo tee /etc/apt/sources.list.d/vimma.sources >/dev/null \
  && sudo apt update && sudo apt install vimma
```

apt shows no fingerprint; [Step by step](#step-by-step) shows how to check it before the first
install. `sudo apt update && sudo apt upgrade` updates Vimma from then on.

**Fedora:**

```sh
sudo dnf config-manager addrepo --overwrite --from-repofile=https://updates.vimma.dev/rpm/vimma.repo \
  && sudo dnf install vimma
```

dnf shows the key's fingerprint and asks once whether to import it: compare it with the one
above. `sudo dnf upgrade` updates Vimma from then on.

**openSUSE:**

```sh
{ zypper lr vimma >/dev/null 2>&1 || sudo zypper addrepo --refresh --gpgcheck-strict https://updates.vimma.dev/rpm/vimma.repo; } \
  && sudo zypper refresh && sudo zypper install vimma
```

zypper shows the key's fingerprint and asks once whether to trust it: compare it with the one
above. `sudo zypper up` updates Vimma from then on.

##### Step by step

**Arch Linux (pacman).** Import the key and sign it locally, so that pacman trusts it:

```sh
curl -fsSL https://updates.vimma.dev/vimma-packages.asc | sudo pacman-key --add -
sudo pacman-key --lsign-key 110649CB2BC11400828DD0D497FD3D2B24AD4390
```

`--lsign-key` names the full fingerprint, so it fails unless the key you downloaded is that key.
Then add the repository at the end of `/etc/pacman.conf`:

```ini
[vimma]
SigLevel = Required
Server = https://updates.vimma.dev/arch/$arch
```

`SigLevel = Required` makes pacman refuse the package list, not only a package, when its
signature is missing; pacman's default would accept a package list served without one.

Then install the package:

```sh
sudo pacman -Syu vimma-bin
```

No build runs on your machine. From then on, `sudo pacman -Syu` updates Vimma. The package has
the name of the release `PKGBUILD`'s, `vimma-bin`, so a `vimma-bin` you built from a `PKGBUILD`
moves to the repository's on the next `sudo pacman -Syu`, with nothing to remove first.

**Debian 12+, Ubuntu 22.04+ (apt).** One file sets it up. It carries the key inside it, so apt
trusts the key for this repository only, never for the rest of the system:

```sh
curl -fsSL https://updates.vimma.dev/apt/vimma.sources | sudo tee /etc/apt/sources.list.d/vimma.sources
```

apt does not show the fingerprint, so check it before the first update; this prints it:

```sh
sed -n 's/^ \.\?//p' /etc/apt/sources.list.d/vimma.sources | gpg --show-keys
```

Then install Vimma:

```sh
sudo apt update && sudo apt install vimma
```

From then on, `sudo apt update && sudo apt upgrade` updates Vimma with the rest of the system.

**Fedora (dnf).**

```sh
sudo dnf config-manager addrepo --from-repofile=https://updates.vimma.dev/rpm/vimma.repo
sudo dnf install vimma
```

dnf shows the key's fingerprint and asks once whether to import it. From then on,
`sudo dnf upgrade` updates Vimma.

**openSUSE (zypper).**

```sh
sudo zypper addrepo --refresh --gpgcheck-strict https://updates.vimma.dev/rpm/vimma.repo
sudo zypper refresh && sudo zypper install vimma
```

zypper shows the key's fingerprint and asks once whether to trust it. `--gpgcheck-strict` makes
it check each package's own signature as well as the package list's. From then on,
`sudo zypper up` updates Vimma.

**Removing a repository.** Remove Vimma as usual (`sudo pacman -R vimma-bin`,
`sudo apt remove vimma`, `sudo dnf remove vimma` or `sudo zypper remove vimma`), then the
repository: delete the `[vimma]` section from `/etc/pacman.conf` and run
`sudo pacman-key --delete 110649CB2BC11400828DD0D497FD3D2B24AD4390`, delete
`/etc/apt/sources.list.d/vimma.sources` or `/etc/yum.repos.d/vimma.repo`, or run
`sudo zypper removerepo vimma`. dnf and zypper keep the key in the rpm database;
`sudo rpm -e gpg-pubkey-24ad4390` removes it.

#### Release files

Each [GitHub Release](https://github.com/vimma-browser/vimma/releases) is titled with both
versions, such as `Vimma 0.5.2 · Firefox 158.0`, and its notes link the Mozilla security
advisories of the Firefox it moves to. It carries, for Linux x86_64 (`X.Y.Z` is the Vimma
version; for a Mac, see [macOS](#macos) below):

| File                              | Install                                                                 |
| --------------------------------- | ----------------------------------------------------------------------- |
| `PKGBUILD` (Arch Linux)           | the command in [Arch Linux](#arch-linux) below                          |
| `vimma_X.Y.Z_amd64.deb`           | `sudo apt install ./vimma_X.Y.Z_amd64.deb` (Debian 12+, Ubuntu 22.04+)  |
| `vimma-X.Y.Z-1.x86_64.rpm`        | the commands in [Fedora and openSUSE](#fedora-and-opensuse) below       |
| `vimma-X.Y.Z-x86_64.AppImage`     | `chmod +x vimma-X.Y.Z-x86_64.AppImage && ./vimma-X.Y.Z-x86_64.AppImage` |
| `vimma-X.Y.Z-linux-x86_64.tar.xz` | `tar -xJf vimma-X.Y.Z-linux-x86_64.tar.xz && ./vimma/vimma`             |

To download and install the latest release's file in one command, each of these first asks
GitHub for the latest version and stops at the first step that fails:

- AppImage, into `~/Applications`, then started:

  ```sh
  v=$(curl -fsS -o /dev/null -w '%{redirect_url}' https://github.com/vimma-browser/vimma/releases/latest) && v=${v##*/v} \
    && mkdir -p ~/Applications && cd ~/Applications \
    && curl -fL --proto =https -O https://github.com/vimma-browser/vimma/releases/download/v$v/vimma-$v-x86_64.AppImage \
    && chmod +x vimma-$v-x86_64.AppImage && ./vimma-$v-x86_64.AppImage
  ```

- Tarball, unpacked into `~/.local/opt/vimma`, then started:

  ```sh
  v=$(curl -fsS -o /dev/null -w '%{redirect_url}' https://github.com/vimma-browser/vimma/releases/latest) && v=${v##*/v} \
    && mkdir -p ~/.local/opt && cd ~/.local/opt \
    && curl -fL --proto =https -O https://github.com/vimma-browser/vimma/releases/download/v$v/vimma-$v-linux-x86_64.tar.xz \
    && tar -xJf vimma-$v-linux-x86_64.tar.xz && ./vimma/vimma
  ```

- `.deb` (Debian 12+, Ubuntu 22.04+):

  ```sh
  v=$(curl -fsS -o /dev/null -w '%{redirect_url}' https://github.com/vimma-browser/vimma/releases/latest) && v=${v##*/v} \
    && cd "$(mktemp -d)" && curl -fL --proto =https -O https://github.com/vimma-browser/vimma/releases/download/v$v/vimma_${v}_amd64.deb \
    && sudo apt install ./vimma_${v}_amd64.deb
  ```

- `.rpm` on Fedora:

  ```sh
  v=$(curl -fsS -o /dev/null -w '%{redirect_url}' https://github.com/vimma-browser/vimma/releases/latest) && v=${v##*/v} \
    && cd "$(mktemp -d)" && curl -fL --proto =https -O https://github.com/vimma-browser/vimma/releases/download/v$v/vimma-$v-1.x86_64.rpm \
    && sudo dnf install ./vimma-$v-1.x86_64.rpm
  ```

- `.rpm` on openSUSE, importing Vimma's package key first (to see its fingerprint before you
  trust it, use the steps in [Fedora and openSUSE](#fedora-and-opensuse)):

  ```sh
  v=$(curl -fsS -o /dev/null -w '%{redirect_url}' https://github.com/vimma-browser/vimma/releases/latest) && v=${v##*/v} \
    && cd "$(mktemp -d)" && curl -fL --proto =https -O https://github.com/vimma-browser/vimma/releases/download/v$v/vimma-$v-1.x86_64.rpm \
    && sudo rpm --import https://updates.vimma.dev/vimma-packages.asc && sudo zypper install ./vimma-$v-1.x86_64.rpm
  ```

Each of them, and the Mac's `.dmg`, also carries `vimma-ctl`, the client for
[scripting](#scripting-with-vimma-ctl) and [agents](#connecting-an-agents-tool), next to the
`vimma` binary, so updating Vimma updates it too:

| Installed from             | `vimma-ctl` is                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `.deb`, `.rpm`, Arch Linux | on your `PATH`: `/usr/bin/vimma-ctl`                                                                                |
| tarball                    | `vimma/vimma-ctl` next to `vimma/vimma`; link it onto your `PATH`                                                   |
| AppImage                   | a link named `vimma-ctl` to the AppImage runs it: `ln -s ~/Apps/vimma-X.Y.Z-x86_64.AppImage ~/.local/bin/vimma-ctl` |
| Homebrew (macOS)           | on your `PATH`, linked by the cask                                                                                  |
| `.dmg` (macOS)             | `/Applications/Vimma.app/Contents/MacOS/vimma-ctl`                                                                  |

The AppImage keeps its file name when it updates itself (it renames the new one over it), so the
link keeps working.

The `.deb`, the `.rpm` and the Arch Linux package add Vimma to your application menu and offer it for web links,
but never make it your default browser on their own
([Making Vimma your default browser](#making-vimma-your-default-browser)). Next to the files are `SHA256SUMS`, a CycloneDX SBOM
(`vimma-X.Y.Z.cdx.json`) and cosign signatures (`*.sigstore.json`); how to check them is in
[the runbook](runbook/ci-release-packages.md#release-packages-releaseyml-spec-m6-packaging) ("Verify a release").

**Updating.** An install from a [package repository](#package-repositories) updates with the
system's upgrade command. Otherwise, install the newer release the way you installed this one:
with the release `PKGBUILD`, run its command again; for a `.deb`, `.rpm`, AppImage or tarball,
install the newer file over the old one. From 0.1.2 on, Vimma tells you when a new release is out and shows the
command for your install ([Updates](#updates)); Vimma 0.1.1 never does, so update it this way once.
An AppImage from a release that includes the self-update replaces its own file when a newer
release is out; the next start runs it. A tarball from a release built with Firefox's updater
(its release lists `vimma-X.Y.Z-linux-x86_64.complete.mar`) updates itself the same way, through
Firefox's updater ([Updates](#updates)), when your user can write its install folder; unpacked as
root under `/opt`, update it as root or reinstall it in a folder you own.

**Building from source.** Follow [CONTRIBUTING.md](../CONTRIBUTING.md#build-and-run): `npm ci`,
`npx surfer download`, `npx surfer bootstrap`, `npm run import`, `npx surfer build`. The first
build takes about 40 minutes on a 16-thread machine and needs about 35 GB of disk space
(`engine/` 27 GB, the sccache compiler cache 6.8 GB, `~/.mozbuild` 3.1 GB, `.surfer/` 0.8 GB).

#### Arch Linux

The [pacman repository](#package-repositories) installs the prebuilt `vimma-bin` package, and
`sudo pacman -Syu` updates it. Without the repository, each release
carries a `PKGBUILD` for the same `vimma-bin` package. It needs no other file: it
downloads the release tarball, checks it against the SHA-256 written into it, and installs Vimma
to `/opt/vimma` with `vimma`, `vimma-open` and `vimma-ctl` on your `PATH`, a desktop entry and
icons. Run
this as your normal user, from any directory:

```sh
mkdir -p ~/.cache/vimma-build && cd ~/.cache/vimma-build && curl -fLO https://github.com/vimma-browser/vimma/releases/latest/download/PKGBUILD && makepkg -si
```

`makepkg -si` installs the libraries Vimma needs with pacman, asks for your password to install
the package, and refuses to run as root. A first install and every update use the same
command: it builds in `~/.cache/vimma-build`, so it leaves nothing in the directory you run it
from, fetches the newest release's `PKGBUILD` each time, and pacman replaces the installed
version. The folder holds the build files and the last package built (about 450 MB during a
build), and you can delete it at any time. `:update` shows this command when a new release is
out ([Updates](#updates)). `sudo pacman -R vimma-bin` removes Vimma; your profile stays in your
home directory.

A release is built and its files are uploaded before it is published, so a published release
has its `PKGBUILD` from the start. If `curl` prints `curl: (22) The requested URL returned
error: 404`, the files are missing (no release is published yet, or one went out without them);
`curl` then exits, the `PKGBUILD` you already have stays as it was and `makepkg` does not run.
Try again later.

To check the `PKGBUILD` before you build it, download it with the release's checksums and their
signature, verify the signature with [cosign](https://github.com/sigstore/cosign), then the
checksum:

```sh
mkdir -p ~/.cache/vimma-build && cd ~/.cache/vimma-build
base=https://github.com/vimma-browser/vimma/releases/latest/download
curl -fL -O "$base/PKGBUILD" -O "$base/SHA256SUMS" -O "$base/SHA256SUMS.sigstore.json"
cosign verify-blob --bundle SHA256SUMS.sigstore.json \
  --certificate-identity-regexp '^https://github\.com/vimma-browser/vimma/\.github/workflows/release\.yml@refs/heads/main$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS   # PKGBUILD: OK
makepkg -si
```

The `PKGBUILD` pins the SHA-256 of the tarball it downloads, so checking the `PKGBUILD` covers
what it installs. Every Linux file of the release is in `SHA256SUMS`, and the macOS `.dmg` and
Homebrew cask in `SHA256SUMS-macos` ("Verify a release" in
[the runbook](runbook/ci-release-packages.md#release-packages-releaseyml-spec-m6-packaging)).

The package marks itself as installed by a package manager (`/opt/vimma/is-packaged-app`), as
Firefox's own distribution packages do; the `.deb`, the `.rpm` and the AppImage carry the same
file in `usr/lib/vimma/`, and only the tarball has none. The file tells Vimma's update check which
commands to show, so a `.deb` is updated with apt and an `.rpm` with dnf or zypper, never by
unpacking a tarball over the files the package manager owns. Like Firefox's packages, a marked install does not show Firefox's warning that "some
security features may offer less protection" when your kernel does not allow unprivileged user
namespaces, which the content sandbox uses. On Ubuntu 24.04 that means the `.deb` and the
AppImage run with a weaker content sandbox without saying so; the tarball still shows the warning
([limits.md](limits.md#platforms-and-packaging)).
There is no AUR package for now. The AUR does not accept new account registrations at the
moment, and a package needs an account to own it, so `vimma-bin` cannot be published there yet.
On Arch, the pacman repository or the release's `PKGBUILD` above installs and updates Vimma.
The same package goes to the AUR as `vimma-bin`, for AUR helpers such as `yay -S vimma-bin`,
once registration opens again.

#### Fedora and openSUSE

The [rpm repository](#package-repositories) is the way to get updates with `dnf upgrade` or
`zypper up`. To install the release's file instead: one `.rpm` installs on both, and its package
manager pulls in the libraries it needs:

```sh
sudo dnf install ./vimma-X.Y.Z-1.x86_64.rpm      # Fedora
sudo zypper install ./vimma-X.Y.Z-1.x86_64.rpm   # openSUSE, once the key is imported (below)
```

On openSUSE, import Vimma's package key once first, checking that the fingerprint printed is
the one in [Package repositories](#package-repositories):

```sh
curl -fsSLO https://updates.vimma.dev/vimma-packages.asc
gpg --show-keys vimma-packages.asc
sudo rpm --import vimma-packages.asc
```

It installs to `/usr/lib/vimma`, with `vimma`, `vimma-open` and `vimma-ctl` in `/usr/bin`, as the
`.deb` does.
From 0.1.24 the package carries an OpenPGP signature by Vimma's package key. dnf does not check
a local file's signature. zypper refuses a signed package whose key it has not imported, even
with `--allow-unsigned-rpm`, hence the key import above; a release before 0.1.24 has no
signature and needs `sudo zypper install --allow-unsigned-rpm` instead. What vouches for a file
installed by hand is the release's `SHA256SUMS` and its cosign signature; check them before
installing ("Verify a release" in
[the runbook](runbook/ci-release-packages.md#release-packages-releaseyml-spec-m6-packaging)):

```sh
cosign verify-blob --bundle SHA256SUMS.sigstore.json \
  --certificate-identity-regexp '^https://github\.com/vimma-browser/vimma/\.github/workflows/release\.yml@refs/heads/main$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS   # vimma-X.Y.Z-1.x86_64.rpm: OK
```

Installed this way, `dnf upgrade` and `zypper up` do not update it until you set up the
repository: install the newer `.rpm` the same way, or run the command `:update` shows. To
remove it, `sudo dnf remove vimma` or `sudo zypper remove vimma`.

#### NixOS and Nix

The release tarball does not run on NixOS as it is, so Vimma has a Nix package of its own, in
[vimma-browser/nix](https://github.com/vimma-browser/nix). It installs the same signed tarball
as the other Linux packages, repackaged for the Nix store, with `vimma`, `vimma-ctl` and
`vimma-open` on your `PATH`, the desktop entry `vimma-vimma.desktop` and its icons, and one
profile that every update keeps. Each release reaches that repository a few minutes after it is
published. It is for x86_64-linux only. Nix downloads the tarball (about 85 MiB) and the
libraries from nixpkgs' binary cache, then patches the binaries on your machine.

Three ways install the same package. Into your user profile (on Nix before 2.30, the command is
`nix profile install`):

```sh
nix profile add github:vimma-browser/nix#vimma
```

The `#vimma` names the profile element `vimma`, which the update command below uses. As a flake
input of a NixOS or Home Manager configuration:

```nix
{
  inputs.vimma.url = "github:vimma-browser/nix";
  # Optional: build against your own nixpkgs instead of the revision the flake's lock pins.
  inputs.vimma.inputs.nixpkgs.follows = "nixpkgs";
}
```

then add `inputs.vimma.packages.x86_64-linux.vimma` to `environment.systemPackages` or
`home.packages` (or apply `inputs.vimma.overlays.default` and use `pkgs.vimma`), and rebuild.
Without the `follows` line, Vimma's libraries come from the nixpkgs revision that the Nix
repository's `flake.lock` pins, which moves to the newest `nixos-unstable` each week; with it,
from your own nixpkgs. The package is checked against the current NixOS stable branch and
`nixos-unstable` ([limits.md](limits.md#platforms-and-packaging)).

Without flakes, import the repository's `default.nix` with your configuration's `pkgs`:

```nix
environment.systemPackages = [
  (import (fetchTarball "https://github.com/vimma-browser/nix/archive/main.tar.gz") { inherit pkgs; })
];
```

`fetchTarball` without a hash takes the newest revision once Nix's download cache expires (an
hour by default). To pin one, name a commit's archive and its hash:
`fetchTarball { url = "https://github.com/vimma-browser/nix/archive/<commit>.tar.gz"; sha256 = "<hash>"; }`.

**Updating.** Vimma tells you when a release is out, and `:update` shows the steps
([Updates](#updates)): update the flake input (`nix flake update vimma`) or channel that provides
Vimma and rebuild, or upgrade the profile element:

```sh
nix profile upgrade vimma
```

Then quit Vimma and start it again. `:restart` restarts the binary that is already running, so
it comes back on the old version; a new start runs the new one. `about:vimma` shows the version
that runs, and names the install type `Nix`. Vimma never changes a file of a Nix install. To
remove it, `nix profile remove vimma`, or take it out of your configuration; your profile stays
in `~/.config/vimma/`.

**Going back.** A rollback (`nixos-rebuild switch --rollback`, `nix profile rollback`) to a
version older than the one that last opened your profile stops at Firefox's prompt that the
profile was used by a newer version, because an older version can lose data in it without a
warning. To start the older version anyway, run it with `--allow-downgrade` and accept that
risk, or give it a profile of its own (`vimma --profile "$(mktemp -d)"`), as for any
[older build](#faq-and-troubleshooting).

**Checking the package.** The Nix repository's `package.nix` is the release's `vimma.nix` asset,
listed in its `SHA256SUMS` and signed with cosign as every release file is. To check it, verify
`SHA256SUMS` as in [Arch Linux](#arch-linux), then compare `sha256sum package.nix` with the
`vimma.nix` line. The file pins the tarball's SHA-256, so Nix refuses any other tarball.

#### Flatpak

Vimma is not offered as a Flatpak, and a listing on Flathub is not planned (issue
[#465](https://github.com/vimma-browser/vimma/issues/465)). On Linux, install it from a
[package repository](#package-repositories), which updates it with the rest of your system, or
from one of the [release files](#release-files) above.

#### macOS

A release may also carry, for Macs with Apple Silicon (M1 or later) on macOS 15 or later,
`vimma-X.Y.Z-macos-aarch64.dmg` with its checksum file `SHA256SUMS-macos`. There is no build for
Intel Macs or older macOS, and Homebrew refuses the cask there. Open the `.dmg` and
drag Vimma into Applications.

**The first open.** A release signed with Vimma's Developer ID and notarised by Apple opens like
any other app: macOS asks only whether to open an app downloaded from the internet. To check
which kind you have, run `spctl --assess -vv /Applications/Vimma.app`; a notarised release prints
`accepted` and `source=Notarized Developer ID`, and its Homebrew cask shows no caveat.

An older release, or a build from a pull request or `macos.yml`, is only ad hoc signed, so the
first time you open it macOS says "Apple could not verify “Vimma” is free of malware". To open
it:

1. Choose **Done** in that dialog, not **Move to Trash**.
2. Open System Settings → Privacy & Security and scroll down to Security.
3. Next to the line saying Vimma was blocked, choose **Open Anyway**, then confirm with your
   password or Touch ID, and choose **Open**.

Since macOS 15, Control-clicking the app and choosing Open no longer gets past this dialog; the
button in System Settings does. macOS remembers the choice for this copy of Vimma; a newer
`.dmg`, or a `brew upgrade`, may ask again.

For such an ad hoc signed build only, the same result in one step from a terminal: this removes
the quarantine flag the download carries, which also switches off macOS's check of this copy, so
use it only on a `.dmg` you downloaded from the release (or verified as below). A notarised
release never needs it.

```sh
xattr -dr com.apple.quarantine /Applications/Vimma.app && open -a Vimma
```

If macOS says the app "is damaged" rather than unverified, the quarantine flag is also the cause,
and the same `xattr` command clears it.

Vimma on a Mac tells you when a newer release is out, as on Linux ([Updates](#updates)); to
update, install the newer `.dmg` over the old one, or run `brew upgrade --cask vimma`. Passkeys
stored in macOS (iCloud Keychain) do not work in Vimma yet, notarised or not. Your profile lives in `~/Library/Application Support/Vimma/`, and
macOS keeps Vimma's window state under its bundle identifier, `dev.vimma.browser`. To
check the `.dmg` before you open it, verify `SHA256SUMS-macos` with cosign as in "Arch Linux"
above (same identity), then run `shasum -a 256 -c --ignore-missing SHA256SUMS-macos`.

**With Homebrew.** The same `.dmg` installs as a cask from Vimma's own tap,
[vimma-browser/homebrew-tap](https://github.com/vimma-browser/homebrew-tap):

```sh
brew install --cask vimma-browser/tap/vimma
```

Homebrew checks the download against the SHA-256 the cask pins, puts Vimma in Applications and
`vimma`, `vimma-ctl` and `vimma-open` on your `PATH` (`vimma-open` routes links from command-line
tools by the terminal they run in: [By application](#routing-which-workspace-a-link-opens-in)). A
notarised release opens at once; an ad hoc signed one still needs
**Open Anyway** on its first open, as in "The first open" above, and `brew info vimma` shows that
note again. The cask comes from the release itself: each
release carries it as `vimma.rb`, listed and signed in `SHA256SUMS-macos`, and the tap gets that
file once the release is published.

| To                                             | Run                                 |
| ---------------------------------------------- | ----------------------------------- |
| Update to the latest release                   | `brew upgrade --cask vimma`         |
| Remove Vimma, keeping your profile             | `brew uninstall --cask vimma`       |
| Remove Vimma and its profile, caches and prefs | `brew uninstall --zap --cask vimma` |

On a Mac, Vimma does not update itself, so `brew upgrade` (or `brew upgrade --cask vimma`) is how a
Homebrew install gets a new release; after an upgrade to an ad hoc signed release, macOS may ask
for **Open Anyway** again.
When a newer release is out, Vimma's [update notice](#updates) says so, and `:update` shows that
command; Vimma counts as a Homebrew install when it runs from `/Applications/Vimma.app` and
`/opt/homebrew/Caskroom/vimma/` exists.
`--zap` deletes `~/Library/Application Support/Vimma/` (every profile), `~/Library/Caches/Vimma/`,
and Vimma's preferences and saved window state in `~/Library`; it leaves your configuration in
`~/.config/vimma/` alone.

### First launch, with its own profile

Start Vimma as you start any other app:

| Installed from                  | Start Vimma                                                          |
| ------------------------------- | -------------------------------------------------------------------- |
| `.deb`, `.rpm`, Arch Linux, Nix | Vimma in your application menu or launcher, or `vimma` in a terminal |
| AppImage                        | run the `.AppImage` file                                             |
| tarball                         | `vimma/vimma` in the folder you unpacked it into                     |
| macOS (`.dmg`, Homebrew)        | Vimma in Applications, or from Spotlight                             |

Vimma runs on a profile of its own, apart from Firefox's: it never reads or changes your Firefox
profile. Your bookmarks, passwords and add-ons come over when you bring them
([Moving over from Firefox or Chrome](#moving-over-from-firefox-or-chrome)).

You see a calm window: no tab strip, the navigation bar and address bar at the top, and Vimma's
status bar at the bottom, telling you where you are. Press `ctrl+b`, then `?`, to see every
binding. The keys are Vim- and tmux-style, and every key, the prefix and the leader can be
remapped in [config.toml](#configtoml).

Where Vimma keeps its files on Linux:

| Path                          | What                                                                                                                                               |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `~/.config/vimma/config.toml` | Your config (see [config.toml](#configtoml)). Vimma reads this file there, the files beside it that its sections name, and never scans the folder. |
| `~/.config/vimma/apis/`       | The [APIs for agents](#apis-for-agents), one `<name>.toml` each.                                                                                   |
| `~/.config/vimma/vimma/`      | Profiles and `profiles.ini`. If `~/.vimma/vimma/` already exists, Firefox's legacy rule uses that instead.                                         |

On macOS, `config.toml` is in the same place, and the profiles and `profiles.ini` are in
`~/Library/Application Support/Vimma/`, where Firefox keeps them on a Mac; `XDG_CONFIG_HOME`
does not move them there.

On a profile's first launch, if `~/.config/vimma/config.toml` does not exist, Vimma creates it
from the same commented template `:config` writes, so it changes nothing until you uncomment a
line, and the status bar says `created ~/.config/vimma/config.toml` once. An existing file, even an
empty one, and the rest of `~/.config/vimma/` (key files, the `vimma/` profiles folder) are left
alone. A file you delete later stays deleted. Nothing is created when `vimma.config.path` points
Vimma at another file.

#### Making Vimma your default browser

Vimma never makes itself your default browser; links from other apps open in it once you choose
it. How depends on the install:

| Installed from             | Make it the default                                                                                                                                              |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.deb`, `.rpm`, Arch Linux | Settings → Home and startup → Make default (`:settings home`), or `xdg-settings set default-web-browser vimma-vimma.desktop`                                     |
| Omarchy (Arch package)     | Settings → Home and startup → Make default (`:settings home`), or `env -u BROWSER XDG_CURRENT_DESKTOP= xdg-settings set default-web-browser vimma-vimma.desktop` |
| AppImage, tarball          | Settings → Home and startup → Make default (`:settings home`); it records the file's path, so press it again after a move                                        |
| Nix                        | Settings → Home and startup → Make default (`:settings home`), or `xdg-settings set default-web-browser vimma-vimma.desktop`                                     |
| macOS                      | Settings → Home and startup → Make default, or System Settings → Desktop & Dock → Default web browser                                                            |

On the Linux packages, both ways choose the package's own `vimma-vimma.desktop`, so links from
other apps go through `vimma-open` and [routing rules](#routing-which-workspace-a-link-opens-in)
by app apply to them, and Settings says that Vimma is your default browser. A
`userapp-Vimma-….desktop` file in `~/.local/share/applications/` was left by an earlier version's
Settings button, which skipped `vimma-open`; once Vimma is the default again it is unused, and
you can delete it.

On Omarchy, links from other apps go to Omarchy's own launcher, `omarchy-browser.desktop`,
which opens the browser that `mimeapps.list` names. Both ways above write that list, and Settings
then says that Vimma is your default browser, so the startup prompt does not return. Plain
`xdg-settings` fails there, which is why the command clears `BROWSER` and `XDG_CURRENT_DESKTOP`
for it, as Omarchy's own `omarchy default browser` does; that command offers only the browsers it
knows, so it cannot choose Vimma. Leave Omarchy's `BROWSER` (`omarchy-launch-browser`) as it is:
it opens the same browser. To see which browser Omarchy will open, run
`omarchy-cmd-default-browser`, which prints Vimma's desktop entry (`vimma-vimma.desktop` for the
packages).
[limits.md](limits.md#platforms-and-packaging) lists what else differs on Omarchy (issue
[#855](https://github.com/vimma-browser/vimma/issues/855)).

#### From a source checkout

For developers working on Vimma: `npm start` runs your build from the checkout, with a profile
of its own, `~/.cache/vimma-dev-profile`, apart from both Firefox's and an installed Vimma's:

```sh
npm start                   # the full build, or the artifact build if that is all there is
npm start -- --fresh        # a throwaway profile, deleted when Vimma quits
npm start -- --profile DIR  # another persistent profile
```

It will not start a second Vimma on a profile that is already open; switch to that window
instead. The profile's `user.js` gets one line Vimma needs when run from a source checkout
(read access for web pages' sandbox to the checkout's `src/`); your own lines there are kept.
Building is in [CONTRIBUTING.md](../CONTRIBUTING.md#build-and-run).

### First-run setup

The first start of a new profile offers a short setup in five chapters, so that the settings a
new user changes first are a few keys away rather than spread over `config.toml`, commands and
Settings. Each step asks one question, shows the `config.toml` line it will write, and saves that
line as soon as you press `enter`. You can leave after any step and keep every step you finished.

The welcome screen lists the chapters and their steps, with a tick on each chapter finished on an
earlier run. `enter` starts at the first chapter, a digit `1` to `5` starts at that chapter, and
`q` or `esc` closes the page without changing anything. It also names
[`:tutor`](#the-tutorial), which teaches the first steps in about ten minutes; the setup never
opens it.

| Chapter               | Steps                                                                      | What it sets                                                                   |
| --------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 1. Essentials         | Content blocker, Password manager, Saved passwords, Search engine, Colours | installs add-ons; `[passwords] save`; `[search] default`; `[theme] appearance` |
| 2. Moving in          | Default browser, Bring your data                                           | the system's default browser; Firefox's import wizard                          |
| 3. The window         | Address bar, Tab line                                                      | `[ui] toolbar`; `[ui] tabline`                                                 |
| 4. Your keys          | Prefix key, Hint letters                                                   | `[keys] prefix`; `[modal] hint_chars`                                          |
| 5. Privacy and agents | Updates, Agents                                                            | `[updates] check`; `[mcp] enabled`                                             |

The keys of a step are in its footer, with the step's place in its chapter and what this run has
saved so far:

- `j`/`k` choose, and `enter` saves and opens the next step.
- `s` skips the step and writes nothing, so Vimma's default stays in force.
- `h` goes back to the previous step, with the value in force selected; `enter` there saves
  again, replacing that one key. Skipping it, or saving the value in force, keeps what it saved
  before.
- `q` or `esc` leaves the setup. Steps already saved stay saved, and nothing is written for the
  open step. Closing the tab does the same.

Each step opens with the value in force selected: the one in `config.toml`, else Vimma's default.
Choosing it writes nothing, so pressing `enter` through every step leaves `config.toml` as it
was. When the value in force is none of the step's choices (hint letters of your own, an engine
that is not installed), the step lists **Keep** first and selects it; **Keep** writes nothing
either.
A step changes only its own key and keeps your comments, the order of the file and any edit made
to it while the step was open. A `config.toml` that does not parse is never written: the welcome
screen names the file and the line, and the setting steps can then only be skipped. In a private
window, the setting steps cannot save. The keys a step names come from your keymap, so a key you
rebound shows as you bound it, and after the prefix step every later step shows the new prefix.

What the steps do:

- **Content blocker.** A short list (uBlock Origin, AdGuard AdBlocker, Privacy Badger); `/`
  searches addons.mozilla.org (the request carries only the search terms) and `space` marks.
  `enter` installs the marked add-ons one after another, each with Firefox's own permission
  prompt. Add-ons run in every workspace, the agent workspace too.
- **Password manager.** The same kind of list for password manager add-ons (Bitwarden, Proton
  Pass, KeePassXC-Browser), with the same `/` search, `space` and `enter`. KeePassXC-Browser
  fills only with the KeePassXC application installed and connected; the others work with their
  own account.
- **Saved passwords.** Keep saving passwords in Vimma, or turn them off when a password
  manager keeps them (`[passwords] save = false`). Keeping them with no primary password set
  opens an offer to set one: `enter` opens Firefox's own primary password dialog over the setup
  tab, and "Not now" moves on. With a primary password already set, the step says so. Skipping
  this step, or leaving the setup before it, keeps saving on
  ([Saved passwords](#saved-passwords)).
- **Search engine.** The default engine of the address bar, from the installed engines.
- **Colours.** Your Omarchy theme (offered only where one is found), light, dark, or following
  the system. The setup page takes the colours at once. An `appearance` written here wins over
  `:theme` from then on ([Colours and themes](#colours-and-themes)).
- **Default browser.** Says whether Vimma is the default browser now; `enter` asks the system
  the same way as Settings' **Make Default**.
- **Bring your data.** Opens Firefox's import wizard over the setup tab, for Chrome, Chromium,
  Brave, Edge, Opera and Vivaldi; the next step opens when the wizard closes. Data from Firefox
  comes over with Firefox Sync ([Moving over](#moving-over-from-firefox-or-chrome)).
- **Address bar.** Shown or hidden. The step names the keys that reach the address bar while it
  is hidden (`ctrl+l`, `alt+d`, `I` and `ctrl+b u` with the default keys; `cmd+l` instead of
  `alt+d` on macOS, written `cmd+l` or `meta+l` in config.toml).
- **Tab line.** Off, always, or only with two or more tabs, the default ([Tab line](#tab-line)).
- **Prefix key.** `ctrl+b`, or **Choose your own**: press `enter` on it, then the key
  combination you want (`ctrl+a` as in tmux, `alt+w`, …). The step shows the line it will write
  and the key that will list every key (`ctrl+a ?`); `enter` saves it and `esc` goes back to the
  list. While the step waits for your key, `q`, `s` and `h` are keys like any other, and Vimma's
  own prefix reaches the page. Refused, with the reason: a key without `ctrl`, `alt` or `meta`
  (function keys included), `esc`, `enter` and `tab`, the leader, copy, paste, cut, undo and
  redo (and on macOS `cmd+q`, `cmd+m`, `cmd+h` and `cmd+,`), Vim's text-field keys (`ctrl+w`,
  `ctrl+u`, `ctrl+h`, `ctrl+j`, `ctrl+m`), a key your keymap already uses outside the prefix
  (`ctrl+l`, `ctrl+t`, …), and on macOS an Option key that types a character (option+w types
  `∑`; elsewhere `alt` with a letter of a non-Latin layout, such as `alt+ц`, is taken). Select
  all (`ctrl+a`) and the keys the system edits text fields with (`ctrl+backspace`, `ctrl+delete`,
  `ctrl+insert`; Cocoa's `ctrl+a`, `ctrl+e`, `ctrl+k`, … on macOS) are taken, with a note on what
  they no longer do. A prefix of
  your own already in force is the second row, selected; `enter` keeps it and `space` records
  another.
- **Hint letters.** The home row of QWERTY, Colemak or Dvorak. The layout you type on is
  selected first, guessed from the keys you already pressed on the page, which are kept in the
  page only.
- **Updates.** Says what the check sends (the update channel and the platform); "never check"
  stops every request to `updates.vimma.dev`.
- **Agents.** Off is selected first. The step says that agents reach only the agent workspace,
  that an agent asks you once when its task starts, and that it leaves paying and passwords to
  you; `enter` on "on" is your consent, as answering `y` to `:mcp on` is. `:mcp off` still turns agents off until Vimma restarts,
  whatever the file says ([Agent workspace](#agent-workspace)). Its last line names the key of
  [Vimma's own agent](#vimmas-own-agent) (`ctrl+b i`, or your own binding), which runs a model you
  pick with no outside program, whichever you choose here.

After the last step of each chapter, a short screen lists what that chapter saved and names the
next one: `enter` goes on, `q` or `esc` stops there. After the last chapter, it lists everything
the run saved, and names `:tutor` again. The welcome screen appears only once per profile: after **Not now**, after
finishing, or after closing its tab, later starts never show it again. `:setup` (or the link on
about:vimma) opens the setup again, at any time.

### The start page

New windows and new tabs open Vimma's start page: the logo, and under it the keys to start
from (`ctrl+b ?` keys, `:` commands, `f` hints, `ctrl+b shift+b` [bookmarks](#bookmarks), as
your `config.toml` binds them, with your prefix) and, unless the colours are your Omarchy
theme's, `:theme light/dark` to [switch the colours](#colours-and-themes). Until you open
[the tutorial](#the-tutorial) once, the line also offers `:tutor` first steps. The address bar is empty and focused, so you can type an
address straight away, or a command: there, a line that starts with `:` (`:source`, `:q`) runs
as a [command](#the-command-line) when you press `Enter`, and is never sent to the search engine
or its suggestions. Click the page, or press `Esc` (twice once you have typed), to use the
other keys there. At the bottom, a small
line shows which Vimma you run and the Firefox release it is built on (`Vimma X.Y.Z · Firefox
N`). It is a local page (`chrome://browser/content/vimma/start/start.html`); nothing loads
from the network.

To change it back:

- **Home page and new windows:** Settings (`about:preferences#home`) → "Homepage and new
  windows", or set `browser.startup.homepage` in `about:config`. "Restore Defaults" there brings
  the start page back.
- **New tabs:** set `vimma.startpage.newtab` to `false` in `about:config` (applies at once) for
  Firefox's new tab page. Set back to `true`, new tabs open the start page at once; if Firefox's
  page was opened meanwhile, a typed `about:home`, `about:newtab` or `about:welcome` keeps
  showing it until Vimma restarts, since switching a page Firefox has open would crash it.
  Settings' "New tabs" menu does not change Vimma's start page. An extension that sets its own
  new tab page takes precedence.

### The tutorial

`:tutor` (or `:tutorial`) opens a page that teaches Vimma's keys by having you press them, in
fourteen short lessons. The first eight, about ten minutes, are the first steps, in the two halves
of [the two layers](#the-two-layers); three more teach what you use every day, and the last three
are to read, with nothing to tick. Nothing opens it by itself: the setup, the start page and
[about:vimma](#aboutvimma) name it, and the command, or the `tutor` action bound to a key of your
own, opens it.

| #   | Lesson                          | What you practise                                                                                                             |
| --- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 1   | Move                            | `j`, `k`, `d`, `u`, `gg`, `G` and a count such as `3j`                                                                        |
| 2   | Follow a link                   | `f` and a label, `esc` to cancel, `H` and `L` back and forward                                                                |
| 3   | Type, and get unstuck           | `gi` or `f` into a field, `esc` back to normal mode, the mode in the status bar                                               |
| 4   | Go somewhere                    | the address bar (`I`, `ctrl+l`; `cmd+l` on macOS) and one `esc` back, the command line (`:`, `tab`, `:open`), then `:tutor 5` |
| 5   | The prefix, and every other key | `ctrl+b ?` for the key list, `/` to filter it, `q` or `esc` to close it                                                       |
| 6   | Tabs                            | `ctrl+b c`, `ctrl+b p`, `ctrl+b n`, `ctrl+b 1` to `9`, `ctrl+b shift+x`                                                       |
| 7   | Panes                           | `ctrl+b enter`, `ctrl+b v`, `ctrl+b -`, `ctrl+b h` `j` `k` `l`, `ctrl+b z`, `ctrl+b space`, `ctrl+b shift+x`, `ctrl+b x`      |
| 8   | Workspaces                      | `ctrl+b shift+n`, `ctrl+^`, `ctrl+b )` and `ctrl+b (`, `ctrl+b w`, `:wsdelete`                                                |
| 9   | Find                            | `/`, `enter`, `n` and `N`, `esc` to cancel; `?` backwards, `ctrl+b f g` across the workspace's tabs                           |
| 10  | Copy                            | `yy` for the address, `F` and `y` for a block of text, `v`, a motion, `iw` and `y` for a word                                 |
| 11  | The side panel and bookmarks    | `ctrl+b b`, `j`, `k`, `enter`, `esc`, `ctrl+b shift+b`; `ctrl+b a` described, never asked for                                 |
| 12  | Your keys (to read)             | `config.toml` and `:config`, a `[keys]` example, `:source`                                                                    |
| 13  | Colours (to read)               | `:theme dark`, `light` and `system`, `[theme] appearance`, Omarchy                                                            |
| 14  | Where next (to read)            | `:setup`, `:whatsnew`, `:update`, `gl`, `ctrl+b d`, agents in two lines, and this guide                                       |

- **Your keys.** The page shows the keys in force, so a key, prefix or leader you rebound in
  `config.toml` shows as you bound it, and the page follows the file when it is read again. A
  line that compares a key with tmux's or Vim's shows only while that key is the default.
- **Ticks.** A step is marked done when its result is there (the page scrolled, a pane exists),
  whichever key, command or mouse click made it. No step blocks the next lesson, so a half you
  already know can be passed over. The page takes no keys of its own: `j` scrolls it and `f`
  labels its links, as on any page.
- **Where it opens.** `:tutor` opens the lesson after the highest one finished, or selects the
  page when it is already open; `:tutor 6` opens lesson 6. Past lesson 11, the last with steps,
  it shows the contents list at the top, which ticks the lessons finished. Lessons 12 to 14 are
  to read: they have nothing to tick, and change neither `config.toml` nor the theme.
- **Nothing left behind.** Each tab, pane and workspace a lesson asks you to make is closed by
  that lesson's last step. The tutorial writes nothing to `config.toml` or the bookmarks and
  never reads the clipboard: the copy lesson ticks on what you paste into its own field. The
  workspaces lesson closes only the workspace you made in it.
- **What it keeps.** The profile keeps the lessons finished (`vimma.tutor.done`) and whether the
  page was opened (`vimma.tutor.opened`, which hides the start page's item). A private window
  keeps neither, and its workspaces lesson says that a private window has no workspaces. Run in
  the agent workspace, `:tutor` opens the page in the workspace you came from.
- **Offline.** The page and its text are in Vimma; its one link out goes to this guide.
- **Screen readers.** Each lesson is a region with a heading, a tick is announced once, and
  nothing moves or is timed. The links lesson says that hint labels are hidden from screen
  readers and names the screen reader's own link navigation.

### Moving over from Firefox or Chrome

Vimma is Firefox underneath, with a profile of its own, so nothing comes over from another
browser until you bring it. Bookmarks, passwords and recent history move in a few minutes; add-ons are
installed again.

**From Firefox, with Firefox Sync.** Sign in with the same Mozilla account in Firefox and in
Vimma: Settings → Account and sync (`:settings sync`) → Sign in, then choose what to sync
(bookmarks, history, open tabs, passwords, addresses, payment methods, add-ons, settings). Sync
works in Vimma as in Firefox, and it leaves two settings alone: Vimma's session restore and
containers ([Firefox behaviour Vimma changes](#firefox-behaviour-vimma-changes)).

**From Chrome, Chromium, Brave, Edge, Opera or Vivaldi, with the import wizard.** Firefox's
import wizard reads the other browser's profile on this computer and opens over Settings. Two
ways to reach it from the keyboard:

- `:firefox cmd_file_importFromAnotherBrowser` (`Tab` completes the name). To put it on a key,
  bind that command line in [config.toml](#configtoml), as in
  [Any Firefox command from a key](#firefoxs-keys-are-vimma-bindings).
- `:settings`, type `import` in Settings' search box, then `Esc`, `f` and the hint on **Import
  data** (Settings → Account and sync → Import browser data).

The wizard picks a browser it found; `f` reaches its buttons, so `f` on **Import** brings over
everything it lists, and the **+** next to "Import all available data" lets you choose. With
more than one browser on the computer, `f` on the browser list at the top opens it: `Down` and
`Up` move through the browsers, `Enter` picks one, then `f` on **Import**. The file entries below
the browsers start their import as soon as they are picked. Then choose **Done**.

- **Passwords from a Chromium-based browser on Linux** do not come through the wizard: Firefox's
  importer cannot decrypt them there, so it does not offer them. Export them from that browser
  to a CSV file (in Chrome: Settings → Passwords and autofill → Google Password Manager →
  Settings → Export passwords), then in Vimma open `about:logins`, its `…` menu → Import from a
  File. The file holds every password in plain text: delete it once the import is done, and
  empty the trash.
- **Imported passwords fill only while saving is on.** With `[passwords] save = false` in
  `config.toml`, Vimma neither fills nor lists any saved login, imported ones included
  ([Saved passwords](#saved-passwords)).
- **Your Firefox profile is not in the wizard**: its Firefox entry looks for profiles in Vimma's
  own folder, not Firefox's. From Firefox, use Sync, or files as below.

**From Firefox, with files** (no Mozilla account):

- **Bookmarks:** in Firefox, the Library (`ctrl+shift+o`) → Import and Backup → Export
  Bookmarks to HTML; in Vimma, the Library's Import and Backup → Import Bookmarks from HTML.
  Import from HTML adds to the bookmarks you have; Restore (Firefox's JSON backups) replaces
  every one of them.
- **Passwords:** in Firefox, `about:logins` → `…` → Export Passwords; in Vimma, `about:logins`
  → `…` → Import from a File. Delete the exported file afterwards, as above.
- History has no file to carry it. Sync brings recent history (about the last 60 days, up to
  5000 pages); older Firefox history does not come over. A backup made by Firefox's
  backup service cannot be restored into Vimma ([limits.md](limits.md#compatibility-and-versions)).

**Where imported bookmarks go.** An import puts bookmarks in Firefox's own folders: a Chromium
browser's bookmarks bar goes loose into the Bookmarks Toolbar and its other bookmarks into Other
Bookmarks. The [bookmarks panel](#bookmarks) shows only the current workspace's folder, so set
`[bookmarks] root = "toolbar"` in [config.toml](#configtoml) to see the bookmarks bar, or `"all"` to
see Other Bookmarks too, and move
what you want in a workspace with `m`.

**Add-ons.** Install them again from [addons.mozilla.org](https://addons.mozilla.org)
([Add-ons](#add-ons)); `ctrl+b e` lists what you have. With Sync's add-ons choice ticked, Sync
installs the add-ons from addons.mozilla.org that you have in Firefox, without their own
settings: bring those over with the add-on's own export or account (uBlock Origin's Backup to
file, a password manager's sign-in).

## The two layers

Vimma splits the keyboard into two layers, as your editor and terminal already do: Vim's modes
for the page, tmux's prefix for the window. One dispatcher sees every key before Firefox does,
in the address bar, on `about:` pages and in the PDF viewer too, so the keys behave the same
everywhere.

- **The prefix layer (tmux).** `ctrl+b` is the prefix, like tmux's default prefix. The next key
  is a command: `ctrl+b ?`
  shows the bindings, `ctrl+b c` opens a tab, `ctrl+b v` splits the pane, and so on.
  The prefix works in every mode and waits for the next key with no timeout. `Esc` cancels it.
- **The modal layer (Vim).** Bare keys act on the page depending on the mode: `j`/`k` scroll
  in `normal` mode, while in `insert` mode (focus in a text field) keys go to the page.
  `visual` is copy mode (caret and selection), `hint` is link hints, `element` is
  [element focus](#copying-a-paragraph-element-focus) (`F`), `help` the bindings overlay and
  `command` the `:` line, `resize` is resize mode for panes (`ctrl+b r`), `panel` the side panel
  (`ctrl+b b`) and `index` the [PDF viewer](#pdf-viewer)'s outline (`Tab`).

### Normal and insert mode

Every tab starts in **normal** mode: Vimma's bare keys (the table below) act on the page, and
the page never sees them. This is where you read, scroll and jump. Keys Vimma has no binding for, such as `z` or a site's own `s` or `m`,
still reach the page.

Focusing a text field puts the tab in **insert** mode, so typing works as in Firefox: inputs,
text areas, editable regions (`contenteditable`), ARIA text boxes, code editors (Monaco,
CodeMirror, Ace, ProseMirror, Quill), fields inside web components and inside frames from
other sites. Focusing a checkbox, button or link does not. `Esc` leaves insert: it takes focus
out of the field and the tab is back in normal. `i` enters insert explicitly: it goes back to
the text field you were last in on the page, or the first text field if that one is gone, or, on
a page without one (a game), lets every key through. In a field you have not been in yet, such as
the search field a results page fills with your query, `i`, `gi` and a hint put the caret at the
end of its text, ready to add to it or delete it; in a field you left, the caret is where you
left it. Insert entered with `i` or `gi` lasts until `Esc`, even if the page moves focus itself
(a file finder jumping to its result list, a dialog taking focus), so the keys you type keep
going to the page. Insert entered by clicking or tabbing into a field follows the focus: when
focus leaves the text fields, the tab is back in normal. After `Esc`, a page cannot put you back
in insert on its own: a dialog that pulls focus back into its field leaves the tab in normal,
and you return to typing with `i`, a click into the field or `Tab`. A key Vimma has no binding
for, typed into such a field (a chat box that keeps its focus), also takes you back to typing:
it lands in the field and the keys after it follow.

A menu that an add-on draws inside the page, such as a password manager's list of logins under
a login field, is a frame of the add-on. While keyboard focus is in it, the tab is in insert
mode, so `Down`, `Enter` and typing reach the menu; `Esc` returns to normal mode and gives focus
back to the page. After the [login key](#the-login-key), the first `Esc` in insert mode reaches
the page before Vimma leaves insert, so the manager closes the list it drew there.

An add-on's options page that `about:addons` shows inline works the same way: while focus is in
it, the tab is in insert mode and your keys reach its fields, and `Esc` returns to normal mode
with focus on `about:addons`. An options page that opens in a tab of its own is an extension
page, which Vimma does not reach ([limits.md](limits.md)).

In normal mode, `Esc` also takes focus off whatever `Tab` or a click left focused in the page,
such as a link or a button, so its focus ring goes away. The page has that `Esc` first: a menu
or dialog that closes on `Esc` closes, and one that handles the key itself keeps its focus. In a
dialog, `Esc` leaves focus on the dialog rather than the page behind it, so a second `Esc`
closes a dialog that listens for it itself, such as a chat app's search. `i`,
`gi`, the login key and `Esc` typed in quick succession, or sent by a script, keep their order:
`gi` or `gl` then `Esc` ends in normal mode with no field focused, and `Esc` then `i` ends in the
field, ready to type.

While one of Firefox's menus is open (a context menu, a toolbar button's menu, a `<select>`
list), every key is the menu's, as in Firefox: an underlined letter runs its item (`p` on a
link's menu opens it in a private window), the arrows move, `Esc` closes it, and Vimma's keys
and the prefix work again once it has closed. Panels such as the main menu keep Vimma's keys.

Clicking into a page that is editable as a whole (a `designMode` document, such as some rich
text editors' frames) also enters insert.

Each tab keeps its own mode. Settings (`about:preferences`) and the PDF viewer work the same
way, but Settings focuses its search box when it opens, so it starts in insert: press `Esc`
before `j`/`k`. A PDF takes your keys as soon as it opens, also when a site serves it as a
download. A page's source (`gf`, or View Page Source) takes the same keys: scroll it, search it
with `/`, and follow its links with `f`. Pages Vimma does not reach (extension pages, `data:` pages)
stay in insert, so their keys are untouched. With focus in the address bar or the find bar, keys
belong to that field; only `ctrl+b` sequences are Vimma's there (and, in a `/` search,
`Enter` and `Esc`). In the address bar, one `Esc` takes you back to the page in normal mode, as
Vim's `Esc` leaves its `:` line: it closes the suggestions, undoes an address you typed but did
not open, and puts focus in the page (in a split, the focused pane). If you unbind `Esc` in
insert mode and bind another key to `normal_mode` there, that key does the same. Clicking the page
instead keeps what you typed.

**`I` goes to the address bar** from normal mode, copy mode and the side and bookmarks panels, on
any page Vimma's keys reach (web pages, `about:` pages, Settings, the PDF viewer, the start page,
a frame with focus): it selects the address as `ctrl+l` does, and the status bar says INSERT
while you type there. In a split it is the focused pane's address. An open panel closes first,
and copy mode ends. `Esc` is then Firefox's: the first closes the suggestions list if it shows, the next
(with the address unchanged) puts focus back in the page, in normal mode. In insert mode `I` is
a capital I typed into the field, as in Vim; press `Esc` first.

**Your own pages come first in the address bar's list.** As you type, the first row
searches or visits what you typed, as in Firefox. Under it, headed Vimma, come up to four of
your open tabs, bookmarks and history that match, and after them, headed with the engine's
name, your search engine's suggestions, so they are a few keys away. One `tab` or `down`
reaches the first page, and each `tab` moves one row: it skips the row's "…" menu, so the first
suggestion is five presses away. The menu is still there for the mouse and right-click, and
`shift+delete` removes the selected page from your history. To have `tab` stop on the menu again,
untick "Skip this menu when using the tab key" in that menu. When the engine has no suggestions,
your pages fill the list. For Firefox's order, with the
search suggestions first, tick "Show search suggestions before browsing history in address bar results"
in Settings > Search.

**Text fields have Vim's editing keys.** In insert mode, and in the address bar, the `:` line, the
find bar and the panels' filters, `ctrl+w` deletes the word before the caret, `ctrl+u`
everything before it on the line, and `ctrl+h` one character, as `Backspace`. They are the
text field's own delete commands, so `ctrl+z` undoes them. `ctrl+j` and `ctrl+m` are `Enter`, as
in Vim, so your hands stay on the home row: a new line in a text area, the form sent from a
one-line field, the address loaded from the address bar, the command run from the `:` line
(everywhere above but the side panel's filters). While a suggestion list shows, `ctrl+j` moves
down it instead (the suggestion keys, below) and `ctrl+m` stays `Enter`. The page sees a
real `Enter`, so a chat box that sends on `Enter` sends. A page that handles one of
these keys itself (a web terminal, an editor with its own `ctrl+w`) keeps it: Vimma acts only
when the page left the key alone. In normal mode the keys stay Vimma's (`ctrl+u` scrolls,
`ctrl+w h` moves between panes, `ctrl+m` mutes the tab, `ctrl+j` is the web search). A
`[modal.insert]` binding of yours on one of these keys wins; so does a `[keys]` binding of yours
that is not the default. To close the tab from a text field as Firefox's `ctrl+w` does, bind
`"<C-w>" = "tab.close"` under `[modal.insert]` ([below](#closing-the-shown-tab-from-the-side-panel)
pairs it with the side panel). `[modal] insert_editing = false` in `config.toml` turns them off (then
`ctrl+m` and `ctrl+j` mute and search in text fields too); Firefox's own actions on those keys
stay off either way. On macOS, `ctrl+h` is already a backspace in text fields, so Vimma adds
nothing there. While they are on, none of them can be the prefix ([config.toml](#configtoml)).

**`ctrl+n` and `ctrl+p`, or `ctrl+j` and `ctrl+k`, move through a suggestion list.** While a
search field or any other field on a page shows its list of suggestions (a search engine's
completions, a shop's product matches, Firefox's own list for a form field), `ctrl+n` or `ctrl+j`
moves down the list and `ctrl+p` or `ctrl+k` up it, as Vim's insert-mode completion keys and most
pickers' list keys do, so you pick a suggestion without leaving the home row. The page gets a real
`ArrowDown` or `ArrowUp`, so its highlight moves and the field shows the suggestion as it does for
the arrow keys. The address bar's results move the same way while they show. The page goes first:
a web app that uses one of these keys itself keeps it. With no list open, the keys keep their other
meanings: `ctrl+j` is `Enter` in a text field, `ctrl+k` goes to the page, `ctrl+p` prints, and
`ctrl+n` goes to the page and opens no window (a new window is `ctrl+b shift+c`). So while a list
shows, `ctrl+j` moves instead of sending the form or loading the address: press `Enter` or
`ctrl+m` for that. On macOS,
where `ctrl+n` and `ctrl+p` also move the caret down and up a line and `ctrl+k` deletes to the end
of the line in every text field, they keep doing that while no list is open, so there `ctrl+p`
prints only outside a text field. Vimma's own fields (the `:` line, the pickers) keep their keys.
All four keys can be remapped in `config.toml` (`suggestion_next` and `suggestion_prev` under
`[modal.insert]`; `[unbind] insert = ["<C-j>"]` gives `ctrl+j` back to `Enter` alone).

**`Esc` in a text field is Vimma's.** It leaves insert, so the page does not see that `Esc`: a
site's own `Esc` (closing an autocomplete list or a dialog) does not fire from the field. Press
`Esc` again: in normal mode the page gets `Esc` first, and only if the page leaves it
alone does `Esc` stop a page still loading (the field no longer has focus, so the page's document gets it, not the field; a dialog
that put focus back into its field gets it there, and closes).

**A key that starts a sequence passes when nothing in that sequence works yet.** `ctrl+w`
starts the `ctrl+w h/j/k/l`, `H/J/K/L`, `o` and `< > + -` pane keys, which do something only with two panes or
more, so in a window with one pane `ctrl+w` reaches the page (Firefox's own `ctrl+w`, close
tab, is off: [below](#firefoxs-own-shortcuts)). With a split, `ctrl+w` in
normal mode waits for the pane key (`Esc` cancels); close the tab with `x` or `ctrl+b shift+x`. `g` starts `gg`, which works, so `g` is Vimma's: the page does not see it, and `Esc`
cancels it.

**Every default binding runs.** A binding without a working command is never silent: a
`ctrl+b` sequence, or a count followed by a key (`3H`), whose command does not exist shows
"… not implemented yet" in the bottom-right corner for 1.5 s (not while a video or page is
fullscreen); a single key whose command does not exist reaches the page or Firefox, with no
message; and the `ctrl+b ?` overlay dims it.

### Pages with several scrolling panels

On pages built from panels that scroll on their own, such as Confluence's page tree beside the
page, a mail client's folder list or a documentation site's sidebar, you choose which panel the
scroll keys move. Vim-style, `gs` moves them to the next scroll area and `gS` to the previous
one, wrapping around; on a page with two panels, `gs` switches between them. A count picks one
directly: `1gs` is the first area from the left, `2gs` the second. The chosen area is outlined
for a moment, and the status bar shows `scroll area` while the keys move a panel rather than the
page's own scroller.

Every scroll key follows the chosen area: `j`, `k`, `h`, `l`, `d`, `u`, `ctrl+d`, `ctrl+u`,
`ctrl+e`, `ctrl+y`, `gg` and `G`. A click in a panel picks it too, and so does following a link
in it with `f`; an agent's click never changes where your keys scroll. An area in a frame, from
the same site or another, is cycled like any other, and choosing it puts the keys in that frame.
The choice lasts until another `gs`, a click elsewhere, or a new page. Areas are the page itself
and every panel that shows at least a tenth of the window, in reading order: left to right, then
top to bottom. `gs` and `gS` can be remapped in `config.toml` like every key.

### Link hints

Link hints let you click without the mouse. `f` puts a short label on everything you could click on
screen: links, buttons, form fields, and elements the page made clickable (ARIA buttons, tabs and
menu entries, elements with a click handler), also inside web components and in frames from other
sites. Each entry of an open menu gets its own label, also when the page puts a click handler on the
list around them, and so does each row or pill of a chat app's lists that shows the pointing-hand
cursor, though the page handles their clicks on the list. Controls with rounded or clipped
corners get labels too, and so does each key, cell or shape of a visual editor's board that
reacts to a click, though the board itself listens for dragging and zooming. Things off screen, hidden or covered by something else (a fixed header, a
cookie banner) get no label. Type a label to pick its target: a link is followed, a button is pressed, a
text field gets focus and the tab is in insert mode, and a list box (`<select>`) opens its list.
The page takes your label as your click: a link that opens a new tab opens it, and a button that
opens a window or goes full screen does so, without Firefox's pop-up blocker stepping in. Labels
use the home row (`a s d f g h j k l`), in reading order: targets near the top get the shortest.
Labels too small to read comfortably can be enlarged on their own with
[`[theme] hint_font_size`](#text-size), and given colours of their own with
[`hint_background`, `hint_text` and `hint_typed`](#changing-colours).
As you type, labels that no longer match disappear. `Backspace` takes back a key and `Esc` leaves
hints without doing anything. `f` right after a scroll key (`d f`) labels what is on screen where the
scroll ends, at once, and scrolling with the mouse wheel while the labels are up draws them again
where that scroll ends (the keys typed toward a label start over, also those typed before the new
labels show). A wheel that moves none of the
labelled targets, at the page's end or over a map that zooms, keeps the labels and the keys you
typed.

`gF` labels links only and opens the one you pick in a new tab in the background, so you stay on the
page and can pick more. Its labels are drawn in lower case (the other hint keys draw them in upper
case), so typing a label as you see it opens the link in the background. To read the link now, type
the label's last character in upper case (with `Shift`): `sD` instead of `sd` opens the same link in
a new tab and switches to it, and the page you came from stays open behind it, so `x` on the new tab
brings you back. Caps Lock counts as `Shift`. While the labels are up, the status bar shows both
choices with a label you can type, such as `sd background · sD go there`. A label ending in a digit
or punctuation (possible with a custom `hint_chars`) has no upper case and always opens in the
background. `gF` opens web and file links (`http:`, `https:`, `file:`) that the page itself could
open. On any other link, such as a page's script link or a link to a place in a browser page, it
opens nothing and the status bar says so; follow that link with `f` instead.

For hints that always switch to the new tab, whatever the case typed, bind the action
`follow_link_new_tab_fg` (`hint.follow_new_tab_fg`), which has no key by default:

```toml
[modal.normal]
"<leader>F" = "hint.follow_new_tab_fg"
```

Firefox's `browser.tabs.loadInBackground` setting changes neither: the key you type decides. (`F` is [element focus](#copying-a-paragraph-element-focus); a
`config.toml` that binds `F = "hint.follow_new_tab"` under `[modal.normal]` keeps background-tab
hints on `F`.)

In the [PDF viewer](#pdf-viewer) `f` labels the PDF's links, `c` copies a link's target and
`:show_link_target` shows it, instead of following it.

`f` also labels what you can click in a menu an add-on draws in the page, such as a password
manager's list of logins, and typing a label presses that entry. With such a list open under the
focused field, the [login key](#the-login-key) labels the logins of that list only, and the
caret stays in the field.

The labels are drawn by the browser, over the page, not inside it: the page cannot see them,
restyle them or hide them. Apps that draw their own controls on a canvas (Google Docs, Figma,
maps, games) have nothing to label.

#### Typing link text instead of labels

If you would rather type the words you are already reading than look for a label, as in
Vimperator, Tridactyl or qutebrowser, set `hint_filter` under `[modal]` in `config.toml`:

```toml
[modal]
hint_filter = "text"   # letters filter hints by their text, numbers pick
```

`f`, `gF`, `F` and `gh` then draw numbers instead of letters, in reading order: up to ten targets
get one digit each (`1` to `9`, then `0`), and with more some get two, chosen so that no number is
the start of another, so a number is complete at its last digit. Letters and spaces filter the
targets by what they say: a link's text, a button's text, a field's placeholder or label, or the
`aria-label`, `title` or image `alt` of an icon link. Case, accents and runs of spaces do not
matter (`cafe` finds "Café"). The targets that do not match lose their hint and the rest are
numbered again from `1`, so after a letter or two the one you want usually has a single digit.
When a letter leaves exactly one target, it is picked at once: on a documentation page, `rel` may
be enough for "Release notes". The letters you go on typing for the rest of the word, up to a
short pause, do nothing, so they never run as commands on the next page or land in the field you
picked; `Esc`, a key with `ctrl` or `alt` (the prefix) or a click ends that pause at once.

A digit picks the target with that number, `Enter` picks the first one shown, `Backspace` takes
back a digit and then a letter, and `Esc` leaves. A letter that would leave no target is ignored,
so a typo does not empty the page. `gF` opens in the background with text filtering (case does
not matter in the filter); bind `hint.follow_new_tab_fg` to open and switch. While you filter, the
status bar shows the filter and how many targets it leaves, such as `"set" · 2 of 9`. Scrolling
with the wheel keeps the filter and numbers the targets again where the scroll ends.

What a target says is read only when this setting is on, and only up to its first 128
characters; the value you typed into a field is never read. Targets with no text at all (an image
link without `alt`, a link in the PDF viewer, an entry of an add-on's menu such as a password
manager's list) are picked by their number before you type a letter. Digits in a link's text
cannot be typed as a filter, since digits pick: type a word of it instead. `gb` and the keys an AI
agent uses keep their letter labels. `hint_filter = "label"`, the default, is the label typing
described above.

#### Cookie banners

You can answer a site's cookie banner without the mouse. `f` labels its buttons (allow all,
reject, necessary only, settings), also when the banner sits in a frame from another site or in a
web component. In the settings layer, each category's switch gets its own label, and its save
button too. `j`, `k`, `G` and `gg` scroll the list of categories inside the banner, not the page
behind it, so `f` reaches the switches further down. A banner in a frame scrolls once a label in
it has been used, which puts the keys in that frame. `Tab` moves through the banner's controls,
and `F` labels its paragraphs so you can [copy them](#copying-a-paragraph-element-focus). One
banner kind sets its categories with a slider instead of switches; [Known limits](limits.md)
says how to move it.

### Hovering an element

Many pages show some controls only while the mouse rests over part of the page: a chat message's
actions, a channel's settings gear, a table row's buttons, a navigation bar's sub-menu. `gh`
reaches them without the mouse. It puts a label on everything on screen that can be hovered: what
`f` labels, elements that react to the mouse resting on them (a menu that opens, an element with
a tooltip title), and text, so a row whose buttons appear only under the mouse can be hovered
through its text. A block that holds something else to hover gets no label of its own: a
paragraph with a link is labelled on the link. Typing, `Backspace` and `Esc` work as they do for
link hints.

Typing a label **hovers** its element: the page shows what it shows when the mouse rests there,
and the status bar says `hover · ` and the element's text. The tab stays in normal mode, so `f`
then labels the controls the hover revealed and follows one, `j` and `k` scroll to read a menu
that opened, and `F` copies from it. The hover holds through a click, so a menu that a revealed
button opens stays open.

The hover holds while you scroll and the page changes, and ends with:

- `Esc` in normal mode (a second `Esc` stops a loading page, as before);
- another `gh` label, which moves the hover;
- leaving the page, switching to another tab, workspace or split pane;
- the page replacing or moving the hovered element;
- moving the real mouse;
- `:hover_release`, which you can bind to a key.

A hover clicks nothing, focuses nothing and selects nothing. Hovering a link shows its address in
the link preview, as the mouse would. Firefox's own tooltip and the mouse pointer's shape do not
change, since the real pointer stays where it is.

Hovering is `gh` in normal mode and `:hover_element` on the command line; bind `hover_element`
and `hover_release` to other keys in [config.toml](#configtoml) under `[modal.normal]`.

### Copying a paragraph (element focus)

`F` (element focus) puts the same labels as link hints on the text on screen instead of on what
you could click: paragraphs, headings, list items, quotes, code blocks, table cells and captions,
also inside web components and in frames from other sites. Each block gets one label, on its first
line on screen: a list item made of two paragraphs gets a label on each paragraph, and a code block
gets one label however its lines are built. Hidden blocks, text fields and blocks covered by something
else get none. Typing, `Backspace` and `Esc` work as they do for link hints.

Typing a label **focuses** its block: the browser draws an outline around it, the status bar
badge says `ELEMENT`, and next to it the bar names the block and its length
(`paragraph · 412 chars`), which a screen reader hears too. Nothing in the page changes while a
block is focused: no selection, no focus, and the page cannot see the outline. The outline follows
the block as the page scrolls.

| Key       | Does                                                                        |
| --------- | --------------------------------------------------------------------------- |
| `y`       | copies the block's text and goes back to normal mode                        |
| `gy`      | copies the address of the link the block is in, or of the links inside it   |
| `v`       | selects the whole block in [copy mode](#copy-mode), to adjust it before `y` |
| `V`       | the same, line-wise, so `j` and `k` extend it by lines                      |
| `+` / `-` | focuses the block around it (the list around a list item) / back down again |
| `j` / `k` | focuses the next / previous block, scrolling it into view                   |
| `F`       | labels again, to pick another block                                         |
| `Esc`     | back to normal mode, nothing selected; a loading page is not stopped        |

Counts work on `+`, `-`, `j` and `k` (`3j`). Any other binding, a tab switch, a navigation or a
click leaves element focus.

- **Links.** `gy` copies the address of the link the block is part of, or of every link inside
  it, one per line, as [copy mode](#copy-mode)'s `gy` does, then goes back to normal mode. A
  block with no link says `no link here` and stays focused.
- **Plain text.** `y` copies the block as plain text, as copy mode's `y` copies a selection, and
  says `yanked N chars`. After `v`, `y` gives the same text.
- **Code blocks** copy exactly as shown: indentation, tabs, blank lines and line breaks are kept,
  and line numbers the page marks unselectable are left out.
- **Unselectable text.** When the page marks a whole block unselectable (`user-select: none`),
  `y` copies its text anyway and the notice says so; `v` shows no highlight there.
- **Frames.** Blocks in frames get labels too. `y` copies from a frame without moving focus into
  it; `v` moves focus into the frame, where copy mode then runs. `+` stops at the frame's edge.
- **PDFs.** The [PDF viewer](#pdf-viewer) has lines, not paragraphs: `F` there says
  `no text blocks here (PDF: use v)`, and [copy mode](#copy-mode) copies from a PDF.

Element focus is `F` in normal mode and `:focus_element` on the command line; bind
`focus_element` to another key in [config.toml](#configtoml) under `[modal.normal]`. The keys of
the table are `[modal.element]`'s, and can be rebound there.

### Find

Find works as it does in Vim. `/` opens a search prompt that floats at the bottom centre of the
page, above the status bar, because that is where Vim types a search and where the status bar
shows it, and it leaves the top of the page, where a match usually lands, uncovered. It takes the style of Vimma's pickers and your theme, opens empty, and searches as you
type, in frames from other sites, inside web components and in the PDF viewer too. Opening it
does not move the page. Matches are highlighted as in Firefox, and the prompt counts them as `[2/5]`, as the status
bar does, in a PDF too. The search starts at the top of what you see (or at the selection, if it
is on screen), as Vim's starts at the cursor.

- **Case:** smart case. An all lower-case search ignores case (`word` finds `Word`); one capital
  letter makes it match case (`Word` finds only `Word`). `ctrl+f` uses the same rule.
- **`Enter`** keeps the match selected and closes the bar; you are back in normal mode. A search
  that found nothing goes back to where you were, and the status bar says `not found`. When the
  match is a link's text, that link has the focus, and `gy` copies its address.
- **`Esc`** cancels: the bar closes, nothing stays selected and the page scrolls back to where
  it was when you pressed `/`.
- **A click outside the prompt** closes it as `Esc` does, as the pickers close: nothing stays
  selected and the status bar forgets the search. The page stays where it is, and the click does
  what it would have done anyway (follows a link, focuses a field). The next `/` starts a new
  search.
- **`n` / `N`** jump to the next / previous match without opening the bar, wrapping at the ends.
  After a search that found nothing they do nothing.
- **`?`** searches backward: it shows matches as you type, as `/` does, and `Enter` lands on the
  last match before where you were. After `?`, `n` goes on backward and `N` forward.
- **A match in a text field** (a site's search box that holds your query) is selected there,
  but the field does not keep the focus: you stay in normal mode and `n` / `N` go on to the
  next match. `i`, a click, or the page itself focusing the field puts you in it, in insert
  mode.

`ctrl+f` is a second key for `/`. Firefox's own find bar, under the page with its buttons and
its Highlight All, Match Case, Match Diacritics and Whole Words options, still opens from the
Edit menu's Find in Page, and there `Enter` goes to the next match.

### Live grep

Live grep searches the text of your open tabs as you type, and takes you to the page that holds
a match. `ctrl+b f g` opens it on every tab in your workspace. `/` finds text in one page; live
grep finds the page.

- **The picker** covers the page area, from below the toolbar (or the window's top when the
  toolbar is hidden) to the status bar. The prompt, titled `Live Grep`, is at the bottom, with
  `matches listed / found` on its right. Results stack above it, the best one next to the prompt
  and marked `>`. Each row shows its window (`w1` is this one), the tab's number (the one
  `alt+1..9` and `{N}gt` use) and title, its host, `:line:`, and the line with the match highlighted;
  a line longer than the row is cut to fit around the match, with some of the text before it. A line is a paragraph, list item, heading or table cell (text after a `<br>`
  or in `pre` text starts a new one), numbered in the page. On the right, `Grep Preview` shows
  the ten lines before and after the selected match, the matched line highlighted and, when it is long, cut around the match; its title
  names the match's window, workspace, tab and host in full. In a window
  narrower than 900 pixels the preview is hidden and the results take the whole width.
- **The query** is a regular expression in JavaScript's syntax (`err(or)?s?\b`, `\d+ ms`), matched
  line by line. Case follows ripgrep's smart case: all lower case ignores case, a capital letter
  matches it. Text that is not a valid expression, such as `c++(`, is searched as typed and the
  prompt says `literal`.
- **Keys.** You type into the prompt. `ctrl+n`, `ctrl+j` or `↓` move down the list, toward the
  best result, `ctrl+p`, `ctrl+k` or `↑` up; `Tab` / `shift+Tab` jump to the next / previous
  tab's first result. `ctrl+d` / `ctrl+u` scroll the preview (without a preview, `ctrl+u` clears
  the prompt; `ctrl+w` and `Backspace` always edit it). `Esc` leaves the prompt for browsing:
  `j` / `k`, `gg` (top) and `G` (the best result), `/` or `i` back to the prompt, and `Esc` or
  `q` close.
- **`ctrl+space`** keeps the results and filters them by fuzzy matching, as Telescope's refine:
  the prompt says `fuzzy`, and `Esc` goes back to the search.
- **The scope box** above the results says what is being searched, before you type: its title
  names the scope (`Scope: this workspace · ctrl+s`), and a line per window gives its mark, its
  workspaces with their tab counts and how many tabs are not loaded, for example
  `w1 this window: work 12, notes 3 · 15 tabs, 2 not loaded`.
- **`ctrl+s`** widens the search: this workspace → this window (every workspace in it) → all
  windows → all windows and recently closed tabs and windows → back to this workspace. The
  scope starts at this workspace each time live grep opens. `Enter` on a result in another
  window brings that window to the front and selects the match there.
- **Recently closed** tabs and windows are searched by their title and URL only, since Firefox
  keeps no page text for them: at most the 25 tabs and 5 windows Firefox remembers. They are
  listed after the open tabs' results, labelled `closed` or `closed window`; `Enter` reopens the
  tab in this window and goes there, or reopens the window.
- **`Enter`** goes to the result: it selects the tab (and the pane that shows it in a split),
  selects the match with find's highlight and scrolls it to the middle. You are in normal mode;
  `v` starts copy mode with the match selected, so `v` `y` copies it. If the page changed since
  the search, the same match is found again; if it is gone, a notice says
  `match no longer on the page`.
- **`]q` / `[q`** go to the next / previous result of that search afterwards, across tabs (and
  windows, in the wider scopes) and wrapping, as Vim's quickfix list; a notice says where you are (`grep 3/12`). `:grep` alone
  opens live grep again with the last query; `:grep text` opens it with that text.
- **Not searched:** tabs that have not loaded since a restart (they are listed at the far end as
  `not loaded`; `Enter` opens one, so you can search again), form fields, text drawn on a canvas,
  images, closed `<details>`, PDFs, and pages Vimma cannot read (extension and `data:` pages). A page in a
  frame from another site is searched; its rows say `↳ host`.
- **Limits.** A search stops in a page, or in the closed tabs' titles, after a second
  (`timed out`, so a pattern that would backtrack for ever never freezes the page or Vimma), covers at most 100 frames a tab and the first
  million characters of a page (`cut`), and lists at most 2,000 results. Each frame of a page
  lists its first 100 matches and counts up to 1,000, so the count can read `100 / 312`; narrow
  the query to list the rest. A query over 1,000
  characters is not run (`too long`).
- **Private and agent tabs.** From a normal window live grep never sees the
  [private workspace](#private-workspace), open or recently closed, in any scope; in the private
  workspace it sees only private tabs. The [agent workspace](#agent-workspace)'s tabs are
  searched only when the scope includes them (from `this window` on), listed last and marked
  `◇ agent`.
- Page text stays in the page's own process while the picker is open and is dropped when it
  closes; Vimma keeps only the lines it shows, in memory, and never writes them to disk.

### Copy mode

Copy mode puts a caret at the start of the first text you see, or at the selection if one is
on screen, and the badge says `VISUAL`. There are three ways in from normal mode:

- **`v`** starts a selection at the caret, as Vim's visual mode does: `v` `l` `l` `y` copies two
  characters. A selection already on screen (a find's match) is kept.
- **`V`** selects the caret's line, as Vim's `V`: `V` `j` `y` copies two lines.
- **`ctrl+b [`**, as in tmux, gives only the caret, so you can move to where the text starts
  before you press `v`.

It is Firefox's caret browsing (`F7`), for this page only, driven by Vim keys:

- **`h` / `l`** move the caret a character, **`j` / `k`** a line, **`w` / `b`** a word (Firefox's
  word steps: `w` stops at the end of a word), **`0` / `$`** to the start / end of the line,
  **`gg` / `G`** to the top / bottom of the page. The page scrolls to keep the caret in view.
- **`e`** goes to the end of the word, **`ge`** to the end of the previous one. **`W` / `B` /
  `E`** are the same for WORDs, which only spaces delimit (`beta.gamma` is one WORD).
  **`^`** goes to the first non-blank character of the line, **`{` / `}`** to the start / end of
  the paragraph (the next one from its edge).
- **`f` / `F`** and a character go to the next / previous one on the line, including it in the
  selection; **`t` / `T`** stop just before it. **`;`** repeats the last of these, **`,`** repeats
  it the other way. The line here is the text between line breaks, even if the page wraps it.
- A count repeats any motion: `3e`, `5j`, `2f,`.
- **`v`** in copy mode starts a selection at the caret; the motions then extend it. `v` again
  drops it and the caret moves on its own. **`V`** selects whole lines instead: the motions add
  lines, and `V` again drops it (`v` keeps the same text, character by character). **`o`** swaps
  the ends, so the motions move the other one. **`iw`** selects the word at the caret, **`aw`** the word
  and the spaces after it.
- **`ip`** selects the text block the caret is in (the paragraph, heading, list item, quote, code
  block or table cell), as `v` from [element focus](#copying-a-paragraph-element-focus) would.
  **`ap`** does the same, and each further `ap` grows the selection to the block around it: the
  section, then the article. A code block is selected whole from any of its lines. Blocks are the
  page's elements, not blank lines as in Vim.
- **`y`** copies the selection to the clipboard as plain text, says "yanked 12 chars" and goes
  back to normal mode. With nothing selected it says "nothing to yank". **`Y`** copies the whole
  lines the selection (or the caret) is on, then leaves the same way.
- **`gy`** copies the address of the link the caret is in, or of the links the selection is in
  or touches, and goes back to normal mode. The address is the full one a click would open
  (`https://example.org/a`, not the `/a` written in the page), and several links are copied one
  per line, each once, in page order (`yanked 3 links`). With no link it says `no link here` and
  stays in copy mode, so you can move the caret onto one. A link that runs a script
  (`javascript:`) is never copied (`link runs a script: not copied`), nor an address longer than
  8,192 characters (`link too long to copy`). In the [PDF viewer](#pdf-viewer) it copies the
  link drawn over the text, as `c` does. In normal mode `gy` copies the focused link (after
  `/word` `Enter`, or `Tab`), else the one link the selection on screen is in.
- **`Esc`** drops the selection and goes back to normal mode.

**With the mouse.** Selecting text with the mouse in normal mode (dragging, a double click for a
word, a triple click for a paragraph, shift+click) enters copy mode with that selection: the
badge says `VISUAL`, `y` copies it, the motions extend it (a double click on a word, then `e`,
takes the next word too) and `Esc` clears it. A click that selects nothing stays in normal mode,
and so do links, text fields (insert mode, as always), drag and drop, and a page that selects text
by itself. Firefox's own copying keeps working in every mode and in each pane: `ctrl+c`, the
context menu's Copy, and a middle click pasting the mouse selection.

The page gets none of these keys, nor any other plain key while copy mode is on; chords such as
`ctrl+c` or `ctrl+t` still work. In a frame (an embedded video page, a comment widget) copy mode
works once the frame has focus (click it first). Text inside a text field is not reachable: focus
the field and use its own selection.

### PDF viewer

PDFs open in Firefox's own viewer, pdf.js, Mozilla's PDF reader, and Vimma drives it with the same
keys as every other page, plus keys for pages, zoom and the outline. pdf.js keeps rendering, forms,
printing and accessibility; Vimma adds the keys, a page count in the status bar and an outline
panel, and gives the viewer's toolbar, menus and the space around the pages your theme's colours,
light or dark. Pages are shown in the document's own colours.

A PDF with an outline opens with it shown on the left, the entry for the page you are on
selected as you move; your keys stay with the document, so `J` and `/` work at once. pdf.js's
own sidebar and its button do not show: Vimma's outline takes its place. To open PDFs without
the outline, put `[ui] pdf_outline = "hidden"` in [config.toml](#configtoml); `Tab` still opens
it.

Every Vimma key does in the PDF viewer what it does on any page (only `gg` and `G` with a count
go to page N, as in `12G`), so your hands need not know
which kind of page they are on: `d` scrolls half a screen, `r` and `F5` reload, `H` / `L` go back
and forward, `P` opens the clipboard in a new tab and `ctrl+f` finds. `F` (element focus) is the
exception: a PDF has no text blocks, so use `v` there ([copy mode](#copy-mode)). Vimma
adds PDF keys only on the keys it leaves free; the other PDF actions are commands:

- **Pages.** `J` / `K` go to the next / previous page, with a count (`3J`). `gg` goes to the first
  page and `G` to the last; with a count, to that page (`12G`, `12gg`), counted from 1 whatever
  the page labels say. `:12` on the command line goes to page 12 too. `:pdf_page_top` and
  `:pdf_page_bottom` go to the top / bottom of the current page. `space` and `shift+space` scroll
  a screen down and up, and `Home` / `End` go to the first / last page, as in pdf.js.
- **Zoom.** `+`, `zi`, `zI` zoom in and `-`, `zo`, `zO` zoom out by 10 % per step, with a count
  (`2+`). `=`, `zz`, `zZ` and `z0` set 100 %, and a count sets that percent (`150=`). `a` fits the
  whole page and `s` the page's width, and the fit follows window and pane resizes until you zoom
  by hand.
- **Layout.** `:dual` shows two pages side by side, with the first page alone as in a printed
  book, and again goes back to one; `D` toggles whether the first page stands alone. `w` shows
  one page at a time. `:rotate` rotates the pages 90° clockwise.
- **Outline.** `Tab` moves into the document's outline (its table of contents), in a panel on
  the left of the window in your theme, opening it if it is not shown, with the entry for the
  current page selected; the badge says `INDEX`. `j` / `k` (and the arrow keys) move, `l` / `zo` expand and `h` / `zc` collapse an
  entry, `zO` / `zC` expand / collapse an entry with everything under it, `L` / `zR` and `H` /
  `zM` expand / collapse them all, `gg` / `G` go to the first / last entry and `ctrl+d` /
  `ctrl+u` move half a panel. `Enter` or `space` goes to the entry and gives your keys back to
  the document (an outline shown as the PDF opened stays shown; one `Tab` opened closes); `Tab`,
  `Esc`, `ctrl+[` or `q` closes it where you were, and it stays closed for that document. `/` filters the outline as you type, best match
  first, each entry shown under the titles of the entries above it; `Enter` goes to the entry and
  `Esc` returns to the whole outline. A PDF without an outline says `no outline in this PDF`.
- **Marks.** `m` and a letter or digit marks where you are (the page, the place on it and the
  zoom); `'` and the same character takes you back. Marks belong to the document (its address
  without the `#` part), so two tabs of one PDF share them. They last until Vimma quits, are
  never written to disk, and a private window's go when it closes. An unset mark says
  `no mark 'a'`.
- **Jumps.** `ctrl+o` / `ctrl+i` walk back and forward through your jumps inside the PDF (a link,
  a page jump, a search hit, a mark, an outline entry) before they leave the PDF for the page
  before it, as Vim's jump list does.
- **Links.** `f` labels the links on screen and follows the one you pick. `c` labels them and
  copies the chosen link's target, and `:show_link_target` shows it in a notice without
  following it.
- **Presentation.** `:present` starts pdf.js's presentation mode: full screen, one page at a
  time, fitted to the screen. There `j`, `J`, `space` and the arrow keys go forward a page and
  `k`, `K` and `shift+space` back; `Esc` leaves it. `F11` is Vimma's full screen, as everywhere.
- **Files.** `r`, `R`, `F5` and `ctrl+r` reload the PDF, `ctrl+p` prints it, `ctrl+s` saves it,
  and `yy` and `Y` copy its address.

Form fields in a PDF are text fields like any other: focusing one is insert mode, and `Esc`
leaves it. `/` finds in the PDF with the match count in the status bar, and the status bar shows
the page as `page 3/12`, or `page iv (4/120)` when the page has a label that is not its number.

A PDF that a web page shows inside itself (in a frame, `<embed>` or `<object>`) keeps the page's
keys; open it in its own tab for these. In a PDF, as everywhere, `ctrl+b` is the prefix,
`t` opens a tab, `x` and `:q` close it, and `alt+left` /
`alt+right` go back and forward. Marks and the jump list are not kept across restarts, and
`:open` with a `file://` address opens a local PDF.

Every one of these keys can be changed in [config.toml](#configtoml): `[modal.pdf]` holds the
PDF viewer's normal-mode keys, over `[modal.normal]`, and `[modal.index]` the outline's. `[unbind]
pdf = ["D"]` takes `D` off in the PDF viewer only. To give `d`, `r`, `H`, `L`, `P`,
`F`, `ctrl+f` and `F5` PDF actions in the PDF viewer instead of Vimma's, uncomment the block under
`[modal.pdf]` in the file `:config` writes (or copy it from `defaults.toml`). `ctrl+b ?`
lists them under `[pdf]` and `[index]`, and [bindings.md](bindings.md#pdf-viewer) has their
config names.

## Status bar

The status bar is the window's last line, and by default it is always there, so you never lose
track of where you are. It hides only while a page is in fullscreen, such as a video; browser
fullscreen with `F11` keeps it. To give that line to the page while you read, set
`[statusbar] show = "auto"` ("Out of sight while you read" below). From the left:

- the **mode** badge in the mode's colour: `NORMAL` on a page, `INSERT` while a text field has
  focus (or after `i`), `COMMAND` while you type a `:` command or a `/` search, `HELP` while
  the `ctrl+b ?` overlay or tab search is open, `HINT` while link hints are up
  (with `gF`, followed by the choice of tab, `sd background · sD go there`, which follows what you
  type), `VISUAL` in copy mode, `INDEX` while a PDF's outline is open. Each mode keeps a colour of its own: when a theme gives two modes the
  same colour or nearly (Catppuccin's bright magenta is its magenta, so `ELEMENT` would look like
  `VISUAL`), the later of the two in the order `NORMAL`, `INSERT`, `VISUAL`, `COMMAND`, `HINT`,
  `ELEMENT`, `HELP`, `PANEL`, `RESIZE`, prefix takes a lighter or darker shade of its colour, and
  its text stays readable;
- the **pending keys**, e.g. `prefix` after `ctrl+b`;
- the **workspace**: `● 2:work`, its number in workspace order and its name;
- `view 3/4` while the workspace has a split: the view on screen and how many the workspace has,
  a split counted once, the number `ctrl+b 3` takes ([views](#a-split-as-one-stop-views)); absent
  when no key is bound to a view action;
- `tab 2/5`: the selected tab and how many the workspace shows;
- in a split, `pane 2/3`: the focused pane and how many there are, and `S2 pane 2/3` when the
  workspace has [several splits](#several-splits), S2 being the one shown; `split 3 hidden`
  (dim) when the workspace's split is kept out of sight while another tab shows alone
  ([below](#picking-a-tab-during-a-split)), `3 splits hidden` with several; `pane 2/3 zoomed`
  while a pane is zoomed (`ctrl+b z`, `ctrl+b shift+z`);
- in the [PDF viewer](#pdf-viewer), the **page**: `page 3/12`, or `page iv (4/120)` when the
  page has a label that is not its number;
- the page **title**, or your rename (`ctrl+b shift+t`);
- on the right, the **search** in this page: `/word [2/5]` (match 2 of 5), or
  `/zzz not found` in red;
- `◇ agent` while an AI agent is connected ([agent workspace](#agent-workspace)):
  `◇ agent 2?` when 2 of its requests wait for your answer, `◇ agent granted` while it may act
  without asking (`◇ agent 14m` for a grant of minutes with 14 left), and `◇ agent ·` for a
  moment after a request ran; `◇ built-in 14 steps · 212k tok` while a task of
  [Vimma's own agent](#vimmas-own-agent) runs (steps and tokens), `◇ 2 agents` while several do;
- `⇡ 0.3.1 available` (dim) when a newer Vimma is out, or `⇡ 0.3.1 security: :update` in the
  error colour for a security release; `⇡ 0.3.1 on restart` (`⇡ 0.3.1 security: :restart`) once
  an install that updates itself has the update ready; `updates: check failed` or
  `updates: no news for N days` (yellow) when the check has trouble, and a dim `updates: off` for
  a few seconds after startup when checks are off ([Updates](#updates));
- `pop-up blocked · y allow · n block · Esc close` (yellow) while the page has Firefox's pop-up
  blocked bar and [its keys](#blocked-pop-ups) count, and `pop-ups blocked · :popups to allow`
  on a site whose pop-ups you blocked with `n`;
- `↓ 42%` while a download runs (`↓ 3 · 42%` for three, `↓ 3` while no size is known,
  `↓ paused` when all are paused), then `↓ done` for 10 seconds; `↓ failed` or `↓ blocked`, in
  red, stays until you next open the [downloads picker](#downloads) in that window. It never
  shows a file name, and a screen reader hears `downloading 42%` and, once, each file that
  finished, failed or was blocked;
- `loading` while the page loads (or how far it has come, as `42%` and a line along the bar's
  top edge, when you turn that on: "Load progress" below), then its **URL** without `https://`
  (in Reader View the article's own URL, as Firefox's address bar shows it, and `yy`, `gu` and
  `gU` use that one too);
- with the [toolbar hidden](#hiding-the-toolbar), `not secure` in red for a page Firefox's
  address bar would warn about (an `http:` page keeps its `http://`), `using camera, mic` (or
  screen, location, XR, serial) while the page uses them, and `private` in a private window that
  is not the [private workspace](#private-workspace) (which says `◆ private` already).

On a narrow window the least important parts give way first: the URL is shortened in the middle,
then dropped, then the title is shortened, and so on. The mode badge always stays. Screen
readers announce the mode when it changes, including when focus moves into or out of a text
field, but not every title change.

With the toolbar hidden the URL is the only place the address shows, so it outlasts the title,
a title never takes its place, and in a narrow window it loses its path and then its leftmost
subdomains, never the site's own domain: `…evil.example…`, not `accounts.google.com…`. A blank
page another page opened says so: `about:blank from example.com`.

**Load progress.** To see how far a page load has come, set
`[statusbar] progress` in [config.toml](#configtoml):

```toml
[statusbar]
progress = "line"   # "off" (the default), "line", "percent" or "both"
```

`"line"` draws a thin line in the theme's accent colour along the top edge of the status bar,
growing as the page arrives; when the page has loaded it fills the bar and fades, and a load you
stop (`Esc`) or that fails fades where it was. `"percent"` shows `42%` in place of `loading`,
and `"both"` shows the two. Only the selected tab's load shows, and switching tabs shows the
new tab's at once. With reduced motion set in your system, the line moves in steps and goes
without fading. The figure is Firefox's own estimate from the bytes it has received: it starts
only once the page's size is known, so some pages show just `loading`, and it can pause or jump
as the page asks for more. That is why it is off by default.

**Out of sight while you read.** On a small screen or in a narrow tile, the bar's line is a line
of text less. To give it to the page, set `[statusbar] show` in [config.toml](#configtoml):

```toml
[statusbar]
show = "auto"   # "always" (the default) or "auto"
```

With `"auto"` the page reaches the window's bottom edge, and the bar hides while you read a
loaded page in normal mode. It comes back by itself, drawn over the page's last line with the
same content, whenever it has something to say: while a page loads, and for a moment (twice
`[ui] notice_ms`, 3 seconds by default) after the page loads, its address changes, you switch
tab, pane, view or workspace, open a window or return to normal mode; for the whole of insert
mode, the command line, hints, the side panel and every other mode; while keys are pending after
`ctrl+b`; and for as long as a warning is up (`not secure`, a page using the camera or mic, a
config error, a failed download, a security update, an agent request that waits, a recording).
Showing and hiding never resizes the page, so nothing on it moves, and there is no animation.
A notice sits at the window's foot while the bar is hidden, and above it while it shows. Screen
readers still hear the mode when it changes. Browser fullscreen (`F11`) follows the setting; a
page in fullscreen hides the bar in both. A change to the line applies to every open window
when you save the file.

To switch between the two without editing the file, type `:statusbar`; `:statusbar auto` and
`:statusbar always` set one, and `Tab` completes them. The notice says `status bar: auto` or
`status bar: always`. The switch covers every window and lasts until you restart Vimma or change
the `show` line. It has no key by default; bind one under `[keys]`, for example
`toggle_statusbar = ["prefix+y"]`. Agents cannot switch it.

The trade-off: with the toolbar hidden, the bar is the only place that names the site, so while
it is hidden nothing on screen says which site the page belongs to. You see the name when you
arrive and again on the first key that leaves normal mode, such as `i` or `:`, and the bar is
always up while you type into a field. A page could draw its own copy of the bar, with another
address, on its last line until the real bar next shows over it. If that matters to you, keep
`"always"`, or show the toolbar with `ctrl+b u`.

After `ctrl+b` (or any key that starts a longer sequence) only the pending keys show in the bar;
no list of next keys pops up. To see the bindings, press `ctrl+b ?` (`ctrl+b`, then
whatever your layout types `?` with): the overlay is the one place that lists them.

**Notices.** What a key or a command did, or why it was refused, shows for a moment at the foot
of the window, just above the status bar (above the command line, a question, `:mcp request`
or `:api token` while one is open, so it never covers what you type, the text a question acts
on or the keys it names), and screen readers
announce it. A notice stays long enough to read: 3 seconds for a few words, longer for a
sentence (1.5 s plus 50 ms a character), up to 10 seconds. An error stays at least 6 seconds, and a refusal that tells you
what to do stays until your next key. `:messages` lists the window's last 50 notices with their
time, so one that went by can be read again. `[ui] notice_ms` in `config.toml` makes every
notice stay longer or shorter: `3000` doubles these times.

### Hiding the toolbar

Firefox's toolbar, the row with the address bar, the back and reload buttons and the add-on
buttons, is hidden by default: the page reaches the top of the window, with only the status bar
below it, and the status bar names the site and warns about it ([below](#status-bar); with
`[statusbar] show = "auto"` the bar also hides while you read, and shows whenever it has
something to say).
`ctrl+b u` shows it in every window, and `ctrl+b u` again hides it. The notice says
`toolbar shown` or `toolbar hidden`. `:toolbar` does the same, and `:toolbar show` and
`:toolbar hide` set it either way (a `vimma-ctl` script can set a known state); `Tab` completes
the two words. To start every window with it shown, put `[ui] toolbar = "shown"` in
[config.toml](#configtoml); a config.toml that already says so keeps it shown. A toggle lasts
until a restart or until you edit that line. Without config.toml, or with one that has an error
before any version of it applied, the toolbar is hidden.

- **Typing an address:** `I`, `ctrl+l`, `alt+d`, `F6`, `t`, `ctrl+t`, `ctrl+b c` and a new pane
  all still focus the address bar. A minimal bar then shows over the top of the page: only the URL
  field, as a box of its own with the page still visible on both sides, and Firefox's suggestions
  below it. No site identity or buttons around it (the status bar names the site), no bookmarks
  toolbar, no window controls. The page does not move or resize. The suggestions stop above the
  status bar, so the site's name stays in view while you type.
- **Where it opens:** at the top by default. With `[ui] urlbar_position = "center"` in
  [config.toml](#configtoml) the field opens in the middle of the window instead, as a bordered
  box a fifth of the way down, as wide as the pickers, with the suggestions below it; the eyes
  stay near the middle of a large screen. It is centred in the window whatever the split or the
  side panel, and drawn over both. A permission prompt or the site's identity still shows the
  address bar at the top, next to the site's identity, and it returns to the middle when the
  prompt closes. With the toolbar shown, in fullscreen and in pop-up windows the address bar stays
  where Firefox puts it. Editing the line moves the bar in every open window.
  With `urlbar_position = "bottom"` the same box rests on the status bar, near the command line,
  and the suggestions open above it in the usual order: the first suggestion is the top row, and
  `Down`, `Up` and `Tab` move through them as they do at the top. The status bar shows while the
  box is open, also with `[statusbar] show = "auto"`, so the site's name stays in view, and a
  notice shows above the box.
- **Leaving it:** `Enter` loads the page, puts focus in it and hides the bar. `Esc` closes the
  suggestions, undoes what you typed, puts focus back in the page in normal mode and hides the
  bar, all in one press.
- **The whole toolbar:** `ctrl+b u` brings it back, with its buttons; moving the pointer to the
  window's top edge does not. It also shows by itself while an add-on's popup or a panel from one
  of its buttons (downloads, the menu, the extensions menu) is open, so the popup hangs from its
  own button as with the toolbar shown.
- **Downloads:** starting a download no longer opens Firefox's downloads panel, so the toolbar
  stays hidden; the status bar's `↓` shows it, and `ctrl+b d` [lists them](#downloads). A
  download Firefox refuses as it starts (an `http:` file from an `https:` page) still opens the
  panel, and with it the toolbar, because that panel is Firefox's warning; one blocked after it
  finished downloading shows as `↓ blocked` in red.
- **Permission prompts** (camera, location, notifications) show the whole address bar, without
  the toolbar's buttons: the prompt points at its icon in the address bar, next to the site's
  identity, exactly as with the toolbar shown. Vimma never shows one without saying which site
  asks. Clicking the site's identity there opens its panel.
- **Security in the status bar:** while the toolbar is hidden the status bar says `not secure`
  for a page that is not served over a secure connection, and `private` in a private window
  ([above](#status-bar)).
- **The site's identity:** the lock, the site's identity panel and the icons of the permissions
  you gave a site are in the address bar's identity block, which shows with the whole toolbar
  (`ctrl+b u`) and with a permission prompt.
- **Window controls:** with Firefox's own title bar (close, minimise and maximise buttons in the
  toolbar), they hide with it and show when `ctrl+b u` brings the toolbar back. On a tiling window
  manager such as Omarchy's, which draws no title bar, nothing changes.
- **Left as Firefox has it:** customize mode, pop-up windows (they keep their read-only address
  bar, so a pop-up always says where it comes from), mini windows (a tab moved into a small
  window that stays on top, with Firefox's own bar that slides in at the top edge, and Firefox's
  tab strip rather than the tab line once it holds a second tab), and `F11` and video fullscreen,
  where Firefox's own toolbar rules apply.

#### Answering a permission prompt

When a site asks for your location, camera, microphone or notifications, Firefox's prompt hangs
from the address bar. Whether the toolbar is shown or hidden, you can answer it from the keyboard:

| Key   | What it does                                                                              |
| ----- | ----------------------------------------------------------------------------------------- |
| `y`   | The prompt's main button (Allow).                                                         |
| `n`   | Its other button (Block, or Don't allow).                                                 |
| `Tab` | Moves focus onto its buttons, Block first; then the arrow keys, `Enter` and `Space` work. |
| `Esc` | As in Firefox: the other button (Block).                                                  |

`y` and `n` count only once the prompt has been up for half a second (Firefox's own delay for
these buttons) with no key pressed in between; the line `y allow · n block · Tab buttons` in the
prompt shows when they do. Any key you press meanwhile starts the wait again, so typing that was
meant for the page never answers a prompt. While you type in a text field of the page or the
address bar, `y` and `n` are text, and the line starts with `Esc, then`: `Esc` leaves the field
and keeps the prompt open, and then `y` and `n` answer it. The same holds while one of Vimma's
own pickers, live grep, the command line or a search you are typing is open: what you type is
theirs. In link hints, copy mode and element mode, `y` and `n` stay theirs too (a hint label, the
yank), and the line starts with `Esc, then`: `Esc` leaves the mode, and then `y` and `n` answer
the prompt. Vimma never moves focus onto the prompt. The same keys answer Firefox's
other prompts in that panel, such as "Save password?" (`y` saves, `n` is Not now), and the "Add
<name>?" prompt for installing an add-on, which Firefox opens with focus on the prompt itself.
After the install, the "<name> was added" notice takes `y` for OK, and `p` pins the add-on's
button to the toolbar, or unpins it, as its "Pin extension to toolbar" checkbox does; its line
reads `y ok · p pin extension to toolbar · Tab buttons`. `Tab` moves focus onto that checkbox,
where `Space` toggles it. `Esc` closes the notice too, as OK does. The same half-second wait
applies. `n` keeps its usual meaning while the notice is open, since the notice has nothing to
decline. When the add-on opens its own page, as password managers do with their welcome page,
that page keeps your keys (Vimma does not reach extension pages): the line then reads `Esc ok`,
and `Esc` closes the notice.
Firefox's pop-up blocked bar takes `y`, `n` and `Esc` with the same rules
([Blocked pop-ups](#blocked-pop-ups)), and its other bars over a page take `Tab` and `Esc`
([Other notification bars](#other-notification-bars)).

A site whose login keeps you on the same page leaves focus in its password field, so the "Save
password?" prompt opens with the `Esc, then` line. In the prompt's own username and password
fields, every key is the field's: a `y` or an `n` there is typed, and `Tab` is Firefox's, as
everywhere inside the prompt.

#### Passkeys and security keys

When a site asks for a passkey or a security key, Firefox's prompts hang from the address bar in
the same theme and take the same keys, with the same half-second wait. In these prompts `n` is
always the button `Esc` runs (Cancel, or Block in the make-and-model question), and `y` is the
answer that goes ahead, so `y` never cancels by accident:

- **Touch your security key**, and the notices: several keys found (touch the one to use), the
  key already holds a passkey for the site, the PIN is not set, too many tries. `n` cancels.
  They have nothing for `y`, and the line reads `n cancel · Tab buttons`.
- **Choose a passkey** for the site: `y` signs in with the passkey on the prompt's button and `n`
  cancels. With more passkeys, the line ends in `Tab, ↓ more`: `Tab` moves focus onto that
  button, `↓` opens the list of the others, the arrow keys move through it and `Enter` chooses.
  While the list is open, `y` and `n` are the list's and answer nothing, so they never answer
  from behind the passkey you highlighted; `Esc` closes the list.
- **Allow the site to see your key's make and model**: `y` allows and `n` blocks, as in a
  permission prompt.
- **Use a passkey saved for another site**: when a site asks for a passkey that belongs to a
  related site, Firefox asks first; `y` continues and `n` cancels.
- **The PIN for your key** opens as a dialog over the page ([Answering a dialog](#answering-a-dialog)):
  every key you type is the PIN, `y` and `n` included, and `Enter` and `Esc` answer it.

These are Firefox's own prompts. A window drawn by the operating system, or a page's own
"use your phone" screen with a QR code, is not one of them and keeps its own keys. On macOS,
passkeys stored in iCloud Keychain do not work in Vimma yet (issue #544).

#### Answering a dialog

Firefox's dialogs over a page or over the window take the same keys: "This page is asking you to
confirm that you want to leave" when you close or leave a page with unsaved changes, a page's own
alert and confirm questions, and Firefox's own yes-or-no questions shown the same way.

| Key   | What it does                                                               |
| ----- | -------------------------------------------------------------------------- |
| `y`   | The dialog's main button: Leave page, OK, Yes.                             |
| `n`   | The button `Esc` runs, the safe choice: Stay on page, Cancel, No.          |
| `Esc` | As in Firefox: the same as `n`.                                            |
| `Tab` | As in Firefox: moves between the buttons; `Enter` presses the focused one. |

A line in the dialog names the keys after its own buttons, such as `y leave page · n stay on
page`, and shows once they count: as with a permission prompt, after half a second with no key
pressed in between, so typing that was meant for the page never answers a dialog that opens under
it. `n` stays on the page because it is the answer that loses nothing: a page you meant to leave
is one more key away, while unsaved changes left behind are gone. A dialog with a text field,
such as a page asking for a name or a site asking you to sign in, keeps `y` and `n` as text, and
its line names `Enter` and `Esc` instead.

The question Firefox asks before a link opens another application, such as a `mailto:` or a
`zoommtg:` link ("Allow this site to open the link with ...?"), and its list of applications take
the same keys: `y` opens the link (Open Link, Choose Application) and `n` cancels, so nothing
outside the browser starts. `y` also waits until Firefox enables its Open Link button, which it
keeps greyed out for a moment after the question appears.

The download question, "What should Vimma do with this file?" for a file type set to always ask,
takes them too: `y` presses OK, which opens or saves the file as picked in the question, and `n`
cancels the download. `y` waits until the OK button is enabled.

### Tab line

The tab line is a row of text at the top of the window that lists the current workspace's
tabs, as Vim's tabline lists its tab pages, so you see what is open and the number each tab has
for `alt+4` or `4gt` without opening anything. It shows by default once the
workspace has two or more tabs, and a window with one tab has no line. Set it in `config.toml`;
`tabline = "off"` keeps every window without it:

```toml
[ui]
tabline = "always"   # "auto" (the default): only with 2 or more tabs; "always"; or "off"
tabline_width = 14   # columns of each tab's name, 4 to 60, or "auto" to fill the line
tabline_mouse = true # a click on a tab switches to it, a double click closes it (off by default)

[statusbar]
tab = false          # leave the tab number and title out of the status bar while the line shows
```

`:tabline` shows the line, or hides it, in every window until you restart Vimma or change the
`tabline` line in `config.toml`.

The line sits above the address bar, where Firefox's tab strip was. `ctrl+b u` takes only the
address bar away under it, so the line never moves. Each entry is the tab's number and its name
(its rename from `ctrl+b shift+t`, else the name a [tab rule](#naming-a-sites-tabs) gives it,
else its title, else its URL), cut to `tabline_width`
columns. With `tabline_width = "auto"` the entries share the whole line instead: a few tabs
get wide entries with long names, and with more tabs than fit at 14 columns each the line
scrolls as with the default. `♪` marks a tab playing sound and `▪` after the number a tab
shown in a pane of the split. A split's tabs are listed in the order of their panes on screen. The current tab is a
bold block, as in the side panel, with its number in the accent colour. When the tabs do not
fit, the line keeps the current tab in view and shows `‹3` and `5›` for the tabs hidden on each
side.
A private window and the agent workspace list only their own tabs.

To jump, press `gb` in normal mode: every tab in the line gets a label from the link hints'
letters, and typing a label goes to that tab; Shift and Caps Lock make no difference. With more
tabs than letters the labels have two or three letters, as link hints do. Each label keeps its
tab's number beside it (`AS 12`); when they do not all fit, the names give way first, and each
letter you type narrows the line to the tabs still matching, so the tab you want comes into view
before its last letter. With many tabs, `12gb` (or `12gt`, or `:tab 12`) goes straight to the
number the line shows, and tab search (`b`, or `:b` and part of a name) finds a tab by its name.
`Backspace` takes back a letter. `Esc`, or any other key that is not part of a label, removes the
labels and does nothing else. `gb` works with the line off too: the line shows while its labels
are up. With a number first, `12gb` goes to tab 12 at
once; a number past the last tab says how many tabs the workspace has.

The line never takes focus or a key from the page, and a click on it does nothing unless you
turn the mouse on. It takes its colours and font from your theme.

For the moments when your hand is already on the mouse, `tabline_mouse = true` under `[ui]` lets
the line take a click: a click on a tab's entry switches to that tab, and a double click closes
it, any tab, the current one included. The close is the same as `x`: `[tabs] close_last` decides
what happens to a window's last tab, a page can still ask before it is left, and
`ctrl+shift+t` reopens the tab. While you keep the pointer over the line, the entries stay where
they are, so the second click lands on the tab the first one chose. Nothing else on the line
reacts: not the `‹3` and `5›` marks, the empty part, the right or middle button, the wheel or a
drag, and the line looks the same, with no close buttons. A click does nothing while the help
overlay, a picker, the command line, the side panel, the agent chat, resize mode, labels from
`f`, `gh` or `gb`, or a page's question are up; close them first. The keys are unchanged, and the setting applies to every window
within two seconds of saving the file. Like every key, `gb` can be remapped in `config.toml`
(`tabline_hint`), and `toggle_tabline` can be bound to a key.

#### Tab colours

Give a site's tabs a colour, and your mail, tracker or staging tabs stand out in the tab line
and the side panel, so you find one and read its number at a glance for `alt+4` or `4gt`:

```toml
[sites."mail.example.com"]
tab_color = "red"

[sites."staging.example.com"]
tab_color = "orange"
```

- The colour is one of `yellow`, `orange`, `red`, `pink`, `purple`, `violet`, `blue`, `cyan`
  (or `turquoise`) and `green`, the names a workspace's `color` takes except `gray`. Each draws
  in your theme's colour of that name, built-in or Omarchy, so it follows a theme change and
  stays readable. To change a shade, set its key in `[theme.colors]`, as for
  [workspace colours](#changing-colours): `purple` is `magenta`, `pink` `bright_magenta`,
  `violet` `bright_blue`, and the others the key of the same name.
- The tab's number and name are drawn in the colour. The current tab keeps its bold block, with
  its number and name in the colour on it. A sleeping tab keeps the colour on its number, and
  its name stays muted. The `♪`, `▪` and `tmp1` marks and `gb`'s labels keep their own colours.
- The site matches as the table's other keys do: the host and its subdomains, and the most
  specific `[sites]` table is the site's whole rule, so a `[sites."gist.github.com"]` table
  without `tab_color` leaves gist's tabs uncoloured whatever `github.com`'s says. Pages without
  a host (`about:`, `file:`) have no site colour; a `url` rule below colours them.
- The colour follows the page: a tab that goes to another site, in the background too, takes
  that site's colour, or none, as the new address loads. A sleeping tab is coloured by the
  address it will load. Saving `config.toml` recolours the open tabs.
- It is the same in every window, in a private window and in the agent workspace. The status
  bar, tab search and the page show no tab colour, and the colour is never the only sign of
  anything: a screen reader hears the tab's name as it is.
- A name that is not one of these, such as `"rd"` or a hex value, is reported by `:config`
  (`unknown colour "rd" (did you mean "red"?)`) and left out, and the rest of the file applies.

To colour part of a site, a group of subdomains or pages without a host, add `[[tab_rules]]`
tables. Each has a `domain` or a `url`, written as in
[routing rules](#routing-which-workspace-a-link-opens-in), and a `color`:

```toml
[[tab_rules]]
url = "https://github.com/vimma-browser/"   # a URL prefix
color = "green"

[[tab_rules]]
domain = "*.corp.example"                    # its subdomains only
color = "orange"

[[tab_rules]]
url = "file:///home/me/notes/"
color = "blue"
```

- `domain` matches `http:` and `https:` pages of that host and its subdomains; with `*.` in
  front, the subdomains only. `url` is the start of the address, cut where a part ends:
  `https://example.com/app` matches `/app`, `/app/x` and `/app?q`, not `/apples`. Both compare
  the parsed address, so a host in another site's path or query matches nothing.
- The first rule that matches, in file order, gives the colour, and the list wins over a
  `tab_color` in `[sites]`: put a path's rule above its site's. A page no rule matches takes its
  `[sites]` colour, or none.
- A rule needs one of `domain` and `url`, not both, and a `color` or a
  [name](#naming-a-sites-tabs). A rule that breaks this, an
  unknown key or a colour that is not a name is reported by `:config`; that rule or value is
  left out, and the rest of the file applies.
- With [several files](#several-files), the list is one value: `config.toml`'s
  `[[tab_rules]]`, or a later imported file's, replaces an earlier file's list whole, while
  `[sites]` tables are merged one by one.

#### Naming a site's tabs

Many pages share a short title (`Home`, `Inbox`, `Pull requests`), so several tabs read the same.
A `[[tab_rules]]` rule can name every tab of a site, with or without a `color`, and you tell them
apart in the tab line without renaming each tab by hand:

```toml
[[tab_rules]]
domain = "github.com"
prefix = "[GH] "              # "[GH] Pull requests"

[[tab_rules]]
domain = "mail.example.com"
suffix = " · mail"            # "Inbox (3) · mail"
color = "red"

[[tab_rules]]
url = "https://calendar.example.com/"
label = "calendar"            # in place of the page's title
```

- `prefix` goes before the page's title and `suffix` after it, around the address while the page
  has no title; a rule may have both. `label` replaces the title, and cannot sit beside `prefix`
  or `suffix`. Each is fixed text: `{` and `}` are drawn as written.
- The name shows wherever the tab's name does: the tab line, the side panel, the status bar's
  title, tab search and the list `Tab` shows after `:tab `, both of which also find the tab by
  the rule's text. A recently closed tab's row
  shows the page's title.
- A [rename](#tab-search-and-tab-rename) wins and shows as you typed it, without the rule's text;
  clearing the rename brings the rule's name back.
- The first rule that matches and has a name gives it, and the colour is looked up on its own, so
  a tab can take its name from one rule and its colour from another, or from `[sites]`.
- The name follows the page, also a change of address within the page, and keeps a `prefix` and
  a `suffix` around a title the page changes. Saving `config.toml` renames the open tabs.
- The text is cleaned as a rename is (invisible and direction-changing characters removed, runs
  of spaces as one, the space at the end of a `prefix` and the start of a `suffix` kept), and the
  whole name is cut at 100 characters. An empty or longer text, or `label` beside `prefix` or `suffix`, is
  reported by `:config` and left out.
- The name is only what Vimma's lists show: the page's title, its address, history, bookmarks,
  the saved session, and the titles that the control socket and the agent tools report stay the
  page's own.

### Colours and themes

The status bar, the command line, the `ctrl+b ?` overlay, the pickers and prompts, link hints,
notices, pane borders and the start page share one theme, and so do Firefox's toolbar, its
address bar and suggestions, and the prompts and panels that hang from it. Out of the box it is Vimma's own,
the "Aqua Split" palette of [vimma.dev](https://vimma.dev): near-black surfaces, grey-aqua text,
aqua for the accent and the normal-mode badge, and magenta for link hints, so the labels stand
apart from the accent you see everywhere else. It has a dark mode and a light mode (the light one
takes a deep teal and a deep berry in their place, which read on its off-white), and by
default it follows your system's or Firefox's light or dark setting (`prefers-color-scheme`),
switching the moment that changes, without a reload. Firefox's own focus rings follow the theme
too: the address bar's focus ring and the 3 px border of the focused pane in a split are the
theme's accent (made a shade darker or lighter if it would not stand out at 3:1 against the
colours around it; on Omarchy, the accent your theme gives Kitty's active split and Hyprland's
focused window), and so are the focus rings of Vimma's own side panel, bookmarks panel, pickers and
help overlay. Firefox's own sidebar (history, bookmarks and synced tabs, opened from the toolbar's
sidebar button or the View menu) follows the theme as well: its launcher strip and panel
are on the same surface as Vimma's side panel, with the theme's text, edge and focus colours (the
search box, the open panel's button in the launcher and the lists' scrollbars included), and
an open sidebar recolours with the rest of the window. So do Firefox's other surfaces: the find
bar, the menu bar (`F10`) and every menu, the dialogs a page opens (`alert`, `confirm`,
`prompt`), the print settings and the space around the print preview's paper, the [PDF viewer](#pdf-viewer)'s toolbar, menus and the space
around its pages, and Firefox's own pages: Settings and its dialogs (the import wizard and its
list of browsers, and the certificate manager's lists' scrollbars, included), Add-ons,
Downloads (`about:downloads`), Troubleshooting (`about:support`), `about:config`,
`about:profiles`, `about:processes` and Tab Overview (`about:firefoxview`), its cards and its
navigation included. Their accent (the selected category, checkboxes, main
buttons) is the normal-mode badge's colour, and text you select in them, a dialog's field
included, is on the theme's selection colour; a button that deletes, such as Clear data's
Delete, is the theme's error red. Settings' default-browser card shows its text and
button without Firefox's mascot, and Privacy & Security's status shield is in the theme's accent. With your system's high-contrast setting on, these surfaces keep
Firefox's own high-contrast colours. Pages that Firefox loads in a web content process, such as
`about:logins` and Firefox's error pages, keep Firefox's colours.

The Vimma logo on the start page and on `about:vimma` follows the theme too: the window and the
brushstroke V are the theme's accent colour, and the "imma" lettering is white with a dark theme
and the theme's text colour with a light one. It changes with the rest of the theme, and with
your system's high-contrast setting on it is drawn in the high-contrast text colour. The app
icon and Firefox's About dialog keep the logo's own colours: the aqua mark and white lettering on
teal-black.

If the white lettering is too bright for you on a dark theme, give it a colour of your own in
[config.toml](#configtoml); it applies with a light theme too, and removing the line brings back
the theme's own colours:

```toml
[theme.colors]
logo_text = "#8a8a8a"   # the logo's "imma" lettering
```

`[theme.colors]` takes one colour per key over your theme, Omarchy's or the built-in one: the
link hints, the accent, the mode badges, the bars and the rest. [Changing
colours](#changing-colours) says which key paints what, [Your own theme](#your-own-theme) how to
make a whole theme in a file of its own, and the [configuration reference](config.md) lists
every key.

**Dark mode, light mode or the system's: `:theme`.** The start page says it too:

- `:theme dark` or `:theme light` keeps the built-in palette dark or light whatever the system
  says; `:theme system` follows the system again (the default). Tab completes the three.
- A bare `:theme` switches to the other one of what you see now.
- It applies at once in every window and start page, and Vimma remembers it across restarts
  (in the `vimma.theme.appearance` preference).
- The same in [config.toml](#configtoml) is `[theme] appearance = "dark"` (`"light"`,
  `"system"`). Set there, the file always wins: `:theme` then changes nothing and its notice
  says to change the file.
- `[theme.colors] mode = "dark"` (or `"light"`) also keeps the palette dark or light; it is an
  override on top of any palette, so it wins over `appearance`.
- Web pages follow it too: a site with a dark mode is dark while Vimma shows dark, and light
  while Vimma shows light (`prefers-color-scheme`). With `:theme system` they follow the system,
  as Vimma does. On Omarchy they follow your Omarchy theme's dark or light. Firefox's Settings →
  General → Website appearance, set to Dark or Light, wins over Vimma for web pages; Automatic
  (the default) leaves them to Vimma. A local folder (`file:///home`) lists its files in the same
  dark or light.
- An add-on's toolbar popup (a password manager's vault, uBlock Origin's panel) follows it as
  well: it opens in a panel with the theme's surface, edge and square corners, and the add-on is
  told whether Vimma shows dark or light, so an add-on with a dark mode shows it while Vimma is
  dark, on Omarchy too. Website appearance does not change these popups, as in Firefox, where
  they follow the toolbar; with your system's high-contrast setting on, they keep Firefox's
  high-contrast colours. What is inside the popup is the add-on's own page in its own colours:
  Vimma does not recolour another add-on's page.

**The built-in palette.** Vimma has one built-in palette, `"vimma"` (`[theme] name` in
[config.toml](#configtoml), the default), in a dark and a light variant. `[theme.colors]`
changes single colours of it. An older config.toml with `name = "tokyo-night"` still applies:
that palette was removed, so Vimma uses `"vimma"` and the status bar says so until you remove
the line. For Omarchy's colours, use your Omarchy theme (`source = "omarchy"`, below).

```toml
[theme]
appearance = "dark"    # the built-in palette dark, "light", or "system" (the default)
```

**On Omarchy: your Omarchy theme.** On an [Omarchy](https://omarchy.org) system, Vimma takes its
colours from your current Omarchy theme instead, with nothing to set up. When it starts, Vimma
looks once for Omarchy (`~/.local/share/omarchy` or `~/.local/state/omarchy`); anywhere else it
reads nothing and checks nothing, and installing Omarchy later takes effect at the next start.
On Omarchy it reads `~/.local/state/omarchy/current/theme/colors.toml` (and `light.mode`, for a
light theme) and checks it every 2 seconds, so `omarchy-theme-set` (or picking a theme from the
Omarchy menu) recolours every open window and start page within 2 seconds, without a restart.
The Omarchy theme decides whether it is dark or light; `:theme` applies only to the built-in
palette, which Vimma shows when you set `[theme] source = "file"` (or `vimma.theme.source` to
`builtin`). A
theme whose `colors.toml` has only the terminal colours (`accent`, `foreground`, `background`,
`selection_background` and `color0` to `color15`, as older and third-party themes ship it) works
too: Vimma fills in the rest as Omarchy does, so the shades and the bright colours match your
terminal; only the selected-row colour is darkened (or lightened) until its text reads. A
`colors.toml` Vimma cannot read (a value that is not a `#rrggbb` colour, or no `accent`,
`foreground`, `background` or one of the six colours, by name or as `color0` to `color7`) is
ignored: the colours stay as they were, and `about:vimma` and the Browser Console
(`ctrl+shift+j`) say which key is wrong.

```toml
[theme]
source = "file"        # ignore Omarchy; always the built-in palette
```

**Instant theme changes.** On Omarchy, Vimma recolours as soon as `omarchy-theme-set` finishes,
not within 2 seconds, with nothing to set up. When Vimma starts and finds
`~/.config/omarchy/hooks/`, it writes its hook, `vimma-theme-reload.sh`, into
`~/.config/omarchy/hooks/theme-set.d/` (mode 0644). Omarchy runs that hook after every theme
change; it tells each running Vimma to read the theme again, through the same channel a second
`vimma` command uses to reach the running one (no control socket, no `vimma-ctl`). With Vimma
not running, the hook does nothing and starts nothing. Omarchy runs its hooks after it has
restarted the terminals and retinted the other apps, so Vimma changes together with them.

- **Your edits stay yours.** The hook's last line is a checksum. As long as it matches, Vimma
  keeps the file up to date; once you edit the file, Vimma never writes or removes it again.
- **Deleting it sticks.** Vimma writes the hook once; if you delete it, it does not come back.
- **To opt out**, set `vimma.theme.omarchyHook` to `false` in `about:config`: Vimma removes its
  own, unedited hook at once and writes no new one. Set it back to `true` to have it written
  again.
- **By hand:** `vimma -vimma-reload-theme` makes the running Vimma read its theme now. Use it
  only while Vimma is running: if none is, the command starts Vimma. The hook checks first, so
  it never starts one.
- Without D-Bus, the hook falls back to `vimma-ctl reload-theme` when `vimma-ctl` is on your
  `PATH` and the [control socket](#scripting-with-vimma-ctl) is on.

The 2-second check keeps working in every case.

#### Changing colours

Any colour Vimma draws can take a value of your own: the link-hint labels, the accent, the mode
badges, the bars and the surfaces behind them. Each key under `[theme.colors]` in
[config.toml](#configtoml) replaces one colour of your theme, Omarchy's or the built-in one,
and leaves the others as the theme has them. The keys are the colour names of Omarchy's
`colors.toml`, so a colour you know from there has the same name here.

**What sets each colour.** Several things share one key: on the built-in palette, `magenta`
colours the link hints and the `VISUAL` badge together.

| What you see                                                                                    | Key                                                                  |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Link-hint labels (`f`, `gF`, and `gb`'s tab labels)                                             | `hint_background`; unset, `magenta` (built-in) or `yellow` (Omarchy) |
| The letters on a hint label                                                                     | `hint_text`; unset, `background` or `foreground`, whichever reads    |
| The letters of a hint label typed so far (underlined)                                           | `hint_typed`; unset, the label's letters' colour                     |
| The `NORMAL` badge, focus rings, the focused pane's border, `F`'s outline, the logo's V         | `accent`                                                             |
| A picker's query, numbers and matched letters; the accent of Firefox's Settings and pages       | `accent`                                                             |
| Behind the status bar, the tab line, the command line, pickers, the `ctrl+b ?` overlay, notices | `dark_background`                                                    |
| Behind the side panel, the start page, Firefox's own pages, and a page until it paints          | `background`                                                         |
| Text                                                                                            | `foreground`                                                         |
| Secondary text, such as a sleeping tab or a picker's details                                    | `dark_foreground`                                                    |
| Emphasised text, such as the page title and a selected row                                      | `bright_foreground`                                                  |
| A selected row in pickers, the command line's completions and the side panel                    | `selection`                                                          |
| Borders, and the gap between split panes                                                        | `muted`                                                              |
| Errors (a config error, a failed download, a delete button)                                     | `red`                                                                |
| Warnings / success                                                                              | `yellow` / `green`                                                   |
| A split's colour in the side panel and the split picker                                         | `split_1` to `split_9`                                               |
| The private workspace's name / a temporary tab's `tmp1` marker                                  | `magenta` / `bright_green`                                           |
| The logo's "imma" lettering                                                                     | `logo_text`                                                          |

- **Mode badges:** `NORMAL` is `accent`, `INSERT` `green`, `VISUAL` `magenta`, `COMMAND`
  `yellow`, `HINT` `orange`, `ELEMENT` `bright_magenta`, `HELP` `cyan`, `PANEL` `blue`, `RESIZE`
  `brown`, `INDEX` `bright_blue`, and the pending prefix `red`.
- **Workspace and tab colours** (`color` under `[workspaces.<name>]` and `[[tab_rules]]`, and
  [`tab_color`](#tab-colours) under `[sites."<host>"]`): `blue`, `green`, `orange`, `red`,
  `yellow` and `cyan` are the keys of the same name; `purple` is `magenta`, `pink`
  `bright_magenta`, `violet` `bright_blue` and `gray` `dark_foreground`.
- `darker_background`, `lighter_background`, `light_foreground`, `bright_red`, `bright_yellow`
  and `bright_cyan` are accepted, as Omarchy themes carry them, but no Vimma surface uses them.

**An example.** Yellow link hints in place of the magenta ones, a blue accent, and a selected row
to match, on the light palette:

```toml
[theme]
appearance = "light"   # the colours below are chosen for the light palette

[theme.colors]
magenta = "#f2c94c"    # link hints (built-in palette) and the VISUAL badge
accent = "#2b4fa8"     # the NORMAL badge, focus rings, matched letters
selection = "#dbe6ff"  # a selected row
```

On an Omarchy theme, set `yellow` instead of `magenta` to recolour the hints. To recolour the
hints alone, leaving the `VISUAL` badge and the rest, set `hint_background` (below).

**How it combines.**

- **With Omarchy:** the keys apply over your Omarchy theme too, and stay when you switch Omarchy
  themes. Remove a line to go back to the theme's own colour.
- **With `appearance` and `:theme`:** a value applies to both the dark and the light variant of
  the built-in palette. If yours suits only one, keep the palette there with `[theme] appearance`
  (as in the example) or `[theme.colors] mode`.
- **It stays readable.** The letters on a hint label (unless `hint_text` sets them), a mode badge
  and a delete button are picked to contrast with the colour you set, and coloured text (errors,
  warnings, matched letters) is made a shade lighter or darker where it would not read on its
  background. Two badges you give nearly the same colour are kept apart: the later one takes a
  lighter or darker shade. The theme table of `about:vimma` lists, under Warnings, any pair that
  falls below WCAG AA contrast.

**Seeing the change.** Save `config.toml` (`:config` opens it) and every window and start page
recolours within 2 seconds, without a restart; `:source` applies it at once. A value that is not
a `#rgb` or `#rrggbb` colour, or a key Vimma does not know, is a config error: the status bar
names the line.

**Hint labels of their own colour.** The link-hint labels share `magenta` (or `yellow` on
Omarchy) with the `VISUAL` badge unless three keys of their own set them, for labels that stand
out on the pages you read or match the rest of your desktop:

```toml
[theme.colors]
hint_background = "#1e3a8a"   # the labels
hint_text = "#ffffff"         # their letters
hint_typed = "#f2c94c"        # the letters typed so far, still underlined
```

- `hint_background` colours the labels of `f`, `gF` and the other hint keys, `gb`'s tab labels,
  `gx`'s labels in the agent chat, and the labels on an agent's screenshots. Left out, they keep
  the theme's colour.
- `hint_text` colours their letters. Left out, the letters are picked to read on the label, as
  before, also on a `hint_background` of your own.
- `hint_typed` colours the letters you have typed so far, which stay underlined. Left out, they
  are the same colour as the rest of the label's letters.
- Each applies over your Omarchy theme or the built-in palette, dark and light alike, and live
  like the other keys. A colour you set is used as given, never adjusted: if your letters do not
  contrast enough with your label colour (below WCAG AA's 4.5:1), the labels show them as set,
  and the theme table of `about:vimma` lists the pair under Warnings.

The labels' font is a bold monospace, not `[theme] font`, and their size follows
[`[theme] font_size`](#text-size) (11 px at the default 13) unless
[`hint_font_size`](#text-size) sets one of their own.

#### Your own theme

A whole theme of your own is a `[theme.colors]` table that sets every colour Vimma uses, over
the built-in palette. Kept in a file of its own, it can be switched on and off with one line,
and shared like any other file.

**1. Write the theme** in a file beside `config.toml`, such as `themes/ember.toml`
(`~/.config/vimma/themes/ember.toml`):

```toml
# A warm dark theme. Every key Vimma uses is set, so nothing comes from the built-in palette.
[theme]
source = "file"   # the built-in palette under these colours, also on Omarchy

[theme.colors]
mode = "dark"                  # one variant: the same colours whatever the system says
accent = "#e3a84e"             # the NORMAL badge, focus rings, matched letters
background = "#1c1b19"         # the side panel, the start page, Firefox's pages
dark_background = "#151413"    # the status bar, command line, pickers, notices
selection = "#3a342b"          # a selected row
muted = "#4a4338"              # borders, the gap between split panes
foreground = "#d8cfc0"         # text
dark_foreground = "#9a9080"    # secondary text
bright_foreground = "#f4ede1"  # emphasised text
magenta = "#d58bc2"            # link hints, the VISUAL badge, the private workspace
red = "#e06c5f"                # errors, the prefix badge
yellow = "#d9c26a"             # warnings, the COMMAND badge
orange = "#e8915a"             # the HINT badge
green = "#a5c26b"              # success, the INSERT badge
cyan = "#79c2b8"               # the HELP badge
blue = "#82a6d9"               # the PANEL badge
brown = "#a8875e"              # the RESIZE badge
bright_green = "#c3dc94"       # a temporary tab's marker
bright_blue = "#a9c3ea"        # the INDEX badge
bright_magenta = "#b59af0"     # the ELEMENT badge
```

**2. Switch it on** with an [`import`](#several-files) line at the top of `config.toml`, before
its first table:

```toml
import = ["themes/ember.toml"]
```

**3. See it.** Saving either file recolours every window and start page within 2 seconds;
`:source` applies it at once. `about:vimma`'s theme table names the source and lists any
contrast warning.

- **`source = "file"`** makes Vimma use its built-in palette, with your colours over it, even
  where Omarchy is installed. Without it, on Omarchy, the colours apply over your Omarchy theme
  instead, and the link hints take `yellow`, not `magenta`.
- **`mode`** keeps one variant. Leave it out to have your colours over both the dark and the
  light built-in palette, which suits a few colours but rarely a whole theme.
- **Back to the built-in theme:** remove the `import` line (or comment it out) and save. Any
  `[theme.colors]` key `config.toml` itself sets still applies, and wins over the imported file's.
- **Sharing:** the file is plain TOML. Someone else saves it in their own folder and adds the
  same `import` line.

**A theme as an Omarchy `colors.toml`.** Vimma also reads a theme folder with an Omarchy-style
`colors.toml`, on any system: set `vimma.theme.omarchyPath` in `about:config` to the folder's
full path (`~` is not expanded). Such a file needs only `accent`, `foreground`, `background`
and `red`, `yellow`, `green`, `cyan`, `blue` and `magenta` (or `color1` to `color6`); Vimma fills
in the rest as Omarchy does, and the link hints take its `yellow`. A light theme says so with a
`light.mode` file beside it, or with a light `background`. It takes effect at once and is checked every 2 seconds.
On Omarchy it replaces your Omarchy theme; reset the preference to go back. `[theme.colors]`
keys still apply over it.

#### Text size

`[theme] font_size` in [config.toml](#configtoml) makes Vimma's own text larger or smaller, for
a high-resolution screen or a denser layout, without enlarging web pages. The number is the size
of the command line's text in CSS pixels, a whole number from 9 to 32; left out, it is 13 and
nothing changes. The other surfaces keep their proportion to it. At the default they are:

- the command line and its prompts, the pickers, the `ctrl+b ?` overlay, live grep and the side
  panel: 13 px;
- the status bar, the tab line and notices: 12 px;
- link-hint labels: 11 px;
- `about:vimma`: 14 px, and the setup page: 15 px;
- the start page: its font's default size.

```toml
[theme]
font_size = 16         # the command line at 16px; the status bar and hint labels in proportion
```

- **Larger hint labels on their own.** `[theme] hint_font_size` sets the size of the link-hint
  labels (`f`, `F`, `gF` and the other hint keys) in CSS pixels, a whole number from 9 to 32,
  so that they are easy to read without enlarging the rest of the interface. The `gx` labels in
  the agent chat keep the size of the chat's text. Left out, the
  labels keep their proportion to `font_size` (11 px at the default). It applies live, like
  `font_size`, and a value outside 9 to 32 is a config error that keeps the size in force.

  ```toml
  [theme]
  hint_font_size = 18    # hint labels at 18px; everything else at font_size
  ```

- **The bars grow with their text.** The status bar and the tab line are 20 px high at the
  default and taller at larger sizes, and the pickers, the overlay, notices, the find prompt, the
  side panel and the agent chat widen with the text, never past the window (the side panel not
  past half of it).
- **It applies without a restart** in every window and on open start pages, within 2 seconds
  of saving the file, or at once with `:source`. It is the same on every theme, the built-in
  palette and an Omarchy theme alike. A value outside 9 to 32 is a config error: the status bar
  names the line, and the size in force stays.
- **What does not follow it:** web pages (page zoom and Firefox's Settings → Fonts set their
  size), and Firefox's own toolbar, menus, dialogs and Settings pages, which keep Firefox's
  sizes.
- **How it combines with other scaling.** The size is in CSS pixels, so your screen's scale, your
  desktop's text scaling and `layout.css.devPixelsPerPx` in `about:config` multiply it as they
  multiply everything else; on Vimma's own pages (the start page, `about:vimma`, the setup page)
  page zoom does too. `layout.css.devPixelsPerPx` remains the way to enlarge Firefox's surfaces
  and web pages together with Vimma's.

## Keys

[bindings.md](bindings.md) lists the full default keymap. It is generated from the same table
the dispatcher and the `ctrl+b ?` overlay use, so the three always agree. Both show the keys
you press, with your prefix filled in (`ctrl+b b`, not `prefix+b`), under a line that says what
it is (`prefix = ctrl+b`). Once you add a leader binding, it shows the same way (`space n`) and
the line adds `leader = space`. A binding you remap in `config.toml` shows there with your
keys. A `[panel]` after a key means it works only in that mode.

**What works today:**

| Keys                                                                          | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `j` / `k`, `h` / `l`                                                          | Normal mode: scroll down / up, left / right by a step, 60 CSS pixels unless `[scroll] step` in [config.toml](#configtoml) sets another. A count repeats: `3j`.                                                                                                                                                                                                                                                                                                                                                                                                           |
| `d` / `u`, `ctrl+d` / `ctrl+u`                                                | Normal mode: scroll half a page down / up, as in Vimium and Vim. `ctrl+e` / `ctrl+y` scroll a step down / up, as `j` / `k`. In insert mode the page gets them; in a text field `ctrl+u` deletes to the line's start.                                                                                                                                                                                                                                                                                                                                                     |
| `gg` / `G`                                                                    | Normal mode: go to the top / bottom of the page.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `H` / `L`, `ctrl+o` / `ctrl+i`, `alt+left` / `alt+right`, `ctrl+[` / `ctrl+]` | Back / forward in the page's history (in a split, the focused pane's), `ctrl+o` / `ctrl+i` as Vim's jump list. `H`, `L`, `ctrl+o`, `ctrl+i`, `ctrl+[` and `ctrl+]` in normal mode; Firefox's `alt+left` / `alt+right` in every mode, the address bar too. On macOS these two are Firefox's `cmd+left` / `cmd+right` and `cmd+[` / `cmd+]`, in every mode ([On macOS](#on-macos-the-alt-keys-are-cmd-keys)). A count moves that many pages, stopping at the first or last: `3H`.                                                                                          |
| `r`, `F5`, `ctrl+r`                                                           | Reloads the page (in a split, the focused pane's); `r` in normal mode, Firefox's `F5` and `ctrl+r` everywhere. In insert mode `H`, `L` and `r` are typed into the field. `ctrl+F5` / `ctrl+shift+r` reload bypassing the cache.                                                                                                                                                                                                                                                                                                                                          |
| `i`                                                                           | Normal mode: focus the text field you were last in (else the first) and enter insert mode.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `gi`                                                                          | Normal mode: focus the first visible text field, insert mode; `3gi` the third (or the last). With none, it says so and stays normal.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `ctrl+n` / `ctrl+p`, `ctrl+j` / `ctrl+k`                                      | Insert mode: down / up an open suggestion list (a page's, Firefox's own for a form field, the address bar's results). With none open, `ctrl+j` is `Enter` ([Normal and insert mode](#normal-and-insert-mode)). On the `:` line `ctrl+n` / `ctrl+p` move as `Down` / `Up` ([The command line](#the-command-line)).                                                                                                                                                                                                                                                        |
| `yy`                                                                          | Normal mode: copies the page's URL (in a split, the focused pane's); the notice shows it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `p` / `P`                                                                     | Normal mode: opens the clipboard here / in a new tab, as `:open` / `:tabnew`: a URL loads, other text is searched. No `javascript:`, `data:`.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `gu` / `gU`                                                                   | Normal mode: up one level in the URL / to the site's root, without query and hash; `2gu` goes up two. At the top it says so.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `gf`                                                                          | Normal mode: the page's source in a new tab, as Firefox's `ctrl+u` does. In insert mode `gi`, `yy`, `p`, `P`, `gu`, `gU` and `gf` are typed into the field.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `I`, `ctrl+l`, `alt+d`                                                        | Focus the address bar with its text selected (in a split, the focused pane's); closes an open panel first. `I` in normal and copy mode, Firefox's `ctrl+l` and `alt+d` everywhere (`ctrl+l` and `cmd+l` on macOS).                                                                                                                                                                                                                                                                                                                                                       |
| `f` / `gF`                                                                    | Normal mode: link hints. Type a label to follow it, or, with `gF`, to open the link in a background tab; an upper-case last key (`sD`) switches to the new tab. `Backspace` undoes a key, `Esc` cancels.                                                                                                                                                                                                                                                                                                                                                                 |
| `F`                                                                           | Normal mode: element focus ([above](#copying-a-paragraph-element-focus)). Type a label to outline a text block; `y` copies it, `v` selects it in copy mode.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `/` / `?`                                                                     | Normal mode: find in the page (below). `Enter` stays on the match, `Esc` goes back to where you were.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `n` / `N`, `ctrl+g` / `ctrl+shift+g`, `F3` / `shift+F3`                       | Next / previous match of the last search (`?` reverses them), wrapping around the page; `n` / `N` in normal mode. With Firefox's own find bar open, its search.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `v`, `V`, `ctrl+b [`                                                          | Normal mode: copy mode ([above](#copy-mode)), with a selection begun (`v`), the caret's line selected (`V`) or only a caret (`ctrl+b [`): `h j k l w b e ge W B E 0 ^ $ { } gg G f t F T ; ,` move, `v V o iw aw ip ap` select, `y Y` copy, `Esc` leaves.                                                                                                                                                                                                                                                                                                                |
| `Esc`                                                                         | Insert mode: leave the text field, back to normal mode. In normal mode the page gets `Esc` first; if it leaves it alone, `Esc` stops a page that is still loading, as Firefox's does.                                                                                                                                                                                                                                                                                                                                                                                    |
| `ctrl+b ?`                                                                    | Opens the bindings overlay over any page, including `about:preferences` and the PDF viewer. Press it again to close.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `/` (in the overlay)                                                          | Filters the list as you type. When the text is also a key (`p`, `gg`, `ctrl+b c`, `<C-d>`), the rows bound to exactly that key come first, under _Bound to_, with the mode a binding is limited to (`v [visual]`). `key:p` lists only the rows bound to `p`, in every mode; a key's name that is also a word, such as `tab` or `esc`, is looked up as a key only after `key:`.                                                                                                                                                                                           |
| `j` / `k`, `ctrl+d` / `ctrl+u`, `gg` / `G` (overlay)                          | Scroll the list a line, a page, or to the top or bottom; `space`, the arrow, page, `Home` and `End` keys work too. In the filter, `j` and `k` are letters.                                                                                                                                                                                                                                                                                                                                                                                                               |
| `Esc` or `q` (overlay)                                                        | Closes the overlay. Focus returns to where it was.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `ctrl+b c`, `ctrl+t`, `t`                                                     | Opens a new tab (the start page, address bar focused), at the end of the tabs or where `[tabs] new_tab` puts it ([Where a new tab opens](#where-a-new-tab-opens)).                                                                                                                                                                                                                                                                                                                                                                                                       |
| `ctrl+b shift+c`                                                              | Opens a new window. `ctrl+n` does not ([Firefox's keys are Vimma bindings](#firefoxs-keys-are-vimma-bindings)).                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `ctrl+b n` / `ctrl+b p`                                                       | Next / previous view, wrapping around at the ends: a tab shown alone, or a whole split, is one stop ([A split as one stop: views](#a-split-as-one-stop-views)). Without a split each tab is a view.                                                                                                                                                                                                                                                                                                                                                                      |
| `ctrl+tab` / `ctrl+shift+tab`, `ctrl+pagedown` / `ctrl+pageup`                | Next / previous tab, wrapping around at the ends, each pane of a split counted as a tab. Hidden tabs are skipped. `gt` / `gT` in normal mode; `3gt` goes to tab 3, and `12gt` to tab 12.                                                                                                                                                                                                                                                                                                                                                                                 |
| `ctrl+b 1..9`                                                                 | View 1 to 9 in tab order, a split counted once. With fewer views than N, nothing happens.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `alt+1..8`, `alt+9`                                                           | Tab 1 to 8, counting visible tabs (pinned tabs first) and each pane of a split; Firefox's `alt+9` is the last tab. On macOS Firefox's `cmd+1..8` and `cmd+9` instead. With fewer tabs than N, nothing happens. Any tab by number: `{N}gt` or `:tab N`. `ctrl+shift+pageup` / `ctrl+shift+pagedown` move the tab left / right among them, and `:tabmove N` makes it tab N.                                                                                                                                                                                                |
| `ctrl+b ;`                                                                    | Back to the tab you used before this one in the workspace, as tmux's last-window; again toggles back. A tab opened in the background and not looked at yet does not count. In a split it goes back to the pane you used before (tmux's `prefix ;`). With no other tab the notice says `no previous tab in this workspace`. To have it on `ctrl+b l` as in tmux, set `alternate_tab = ["prefix+l"]`, which takes that key from `focus_pane_right` ([a default's key](#configtoml)).                                                                                       |
| `:`                                                                           | Normal mode: opens the command line at the bottom of the window ([below](#the-command-line)). In a text field `:` is typed.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ctrl+b g`, `ctrl+shift+a`, `b`                                               | Opens tab search over the page, ready to type (`b` in normal mode; `ctrl+shift+a` is Firefox's tab search key): every tab of every workspace and window, and the recently closed ones ([below](#tab-search-and-tab-rename)).                                                                                                                                                                                                                                                                                                                                             |
| `ctrl+b f g`                                                                  | Opens [live grep](#live-grep): search the text of the workspace's tabs as you type. `]q` / `[q` in normal mode step through its results afterwards.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `ctrl+b shift+t`                                                              | Renames the tab ([below](#tab-search-and-tab-rename)); an empty name restores the page title.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ctrl+b a`                                                                    | Bookmarks the page; type folders before its title: `work/docs/title` ([below](#bookmarks)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ctrl+b shift+b`                                                              | Opens or closes the bookmarks panel ([below](#bookmarks)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `ctrl+b e`                                                                    | Opens the add-on picker: popups, options, enable/disable, remove, updates ([below](#add-ons)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `ctrl+b d`                                                                    | Opens the downloads picker: open, show in folder, pause, retry, remove, delete, allow a blocked file ([below](#downloads)).                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ctrl+b v` / `ctrl+b -`                                                       | Splits the pane right / down. The new pane opens a new tab (the start page, address bar focused). At most 8 panes by default (`[panes] max`); a refused split says why.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ctrl+b h j k l`                                                              | Focuses the pane left / below / above / right; when several touch, the one used last. `ctrl+w h j k l` in normal mode. The page of that pane gets focus, and the pane a 3 px border in the theme's focus colour.                                                                                                                                                                                                                                                                                                                                                         |
| `pane.next` / `pane.previous` (no default key)                                | Focuses the next / previous pane in reading order, the order the status bar's `pane n/m` counts, wrapping round; a count moves that many panes (`3` then the key). Bind them in `config.toml` as tmux's `ctrl+b o` or Vim's `ctrl+w w` if you want them: `next_pane = ["prefix+o"]` under `[keys]`, or `"<C-w>w" = "pane.next"` and `"<C-w>W" = "pane.previous"` under `[modal.normal]`.                                                                                                                                                                                 |
| `ctrl+b z`, `ctrl+w o`                                                        | Zooms the pane to the whole window, or back. The other panes' pages pause. A pane focus key unzooms when it moves. While a pane is zoomed the status bar says `pane 2/3 zoomed`.                                                                                                                                                                                                                                                                                                                                                                                         |
| `ctrl+b shift+z` (`pane.zoom_next`), `pane.zoom_previous` (no default key)    | Moves the zoom on to the next / previous pane in reading order, wrapping round, so you read each pane of a split at full size, one key per pane, without the layout showing in between, as tmux's `select-pane -Z`. On an unzoomed split the first press zooms the pane you are on. The pane you leave pauses and keeps its place on the page; a count moves that many panes. `ctrl+b z` ends the zoom on the pane you reached, and `ctrl+b h/j/k/l` end it as before. Bind the other direction in `config.toml`: `zoom_previous = ["prefix+alt+z"]` under `[keys]`.     |
| `ctrl+b !`, `ctrl+b x`                                                        | Takes the pane out of the split; its tab stays open, as tmux's break-pane. With one pane it closes the tab, as `ctrl+b shift+x`. `break_pane` in `config.toml`; its old name `close_pane` still works.                                                                                                                                                                                                                                                                                                                                                                   |
| `ctrl+b shift+h j k l`                                                        | Swaps the pane with the one left / below / above / right; it keeps focus and its page. `ctrl+w H J K L` in normal mode.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ctrl+b r`                                                                    | Resize mode ([below](#resize-mode)): `h j k l` move the pane's divider, `Esc` leaves. `ctrl+w < > + -` resize directly in normal mode.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ctrl+b enter`                                                                | A new pane along the focused pane's longer side: side by side when it is wide, stacked when it is tall ([Layouts](#layouts)). `[panes] layout = "manual"`: as `ctrl+b v`.                                                                                                                                                                                                                                                                                                                                                                                                |
| `]s` / `[s`                                                                   | Normal mode: shows the workspace's next / previous split, wrapping; on a tab shown alone, the split shown last ([Several splits](#several-splits)).                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `ctrl+b shift+s`                                                              | The split picker: the workspace's splits with their colour, pane count and titles; a digit or `Enter` shows one, `/` filters by title ([Several splits](#several-splits)).                                                                                                                                                                                                                                                                                                                                                                                               |
| `ctrl+b space`                                                                | Cycles the layout presets, as tmux does; the status bar names the one you get ([Layouts](#layouts)). `:layout tiled` picks one.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `ctrl+b shift+x`, `x`, `ctrl+F4`                                              | Closes the tab, as Firefox's `ctrl+w` did: on a pinned tab it selects the first unpinned tab instead. Closing a window's last tab opens the workspace picker when other workspaces hold tabs, and quits Vimma when nothing else is open ([Closing the last tab](#closing-the-last-tab)). `x` in normal mode. `ctrl+shift+t` reopens the last closed tab, in every mode.                                                                                                                                                                                                  |
| `ctrl+b` then anything else                                                   | Never leaks to the page. A binding without a command shows "… not implemented yet" for 1.5 s; an unbound key does nothing. Firefox's `ctrl+b` bookmarks sidebar is off.                                                                                                                                                                                                                                                                                                                                                                                                  |
| Firefox's keys                                                                | Vimma bindings with Firefox's meaning ([below](#firefoxs-keys-are-vimma-bindings)): `ctrl+shift+w` close window, `ctrl+shift+n` reopen it, `ctrl+q` quit (Firefox asks first), `ctrl+plus` / `ctrl+minus` / `ctrl+0` page zoom, `F11` full screen, `ctrl+s` save, `ctrl+p` print, `ctrl+m` mute the tab, `alt+home` home page, `ctrl+shift+y` downloads, `ctrl+shift+f` add-ons, `ctrl+shift+h` / `ctrl+shift+o` history / bookmarks (the Library), `ctrl+}` Picture-in-Picture, `ctrl+alt+r` Reader View, `ctrl+shift+s` screenshot, `ctrl+shift+delete` clear history. |
| Developer tools                                                               | Exactly as in Firefox: `F12` / `ctrl+shift+i` the toolbox, `ctrl+shift+c` Inspector, `ctrl+shift+k` Web Console, `ctrl+shift+z` Debugger (in a text field: redo), `ctrl+shift+e` Network, `shift+F7` Style Editor, `shift+F5` Performance, `shift+F9` Storage, `shift+F12` Accessibility, `ctrl+shift+m` Responsive Design Mode, `ctrl+shift+j` Browser Console, `ctrl+alt+shift+i` Browser Toolbox. Each is an action you can rebind in `[keys]`.                                                                                                                       |

`p` and `P` read the system clipboard (the one `yy` and copy mode's `y` write). The text is
trimmed and its line breaks become spaces; one word with a scheme, a dot or a port (`https://…`,
`example.com`, `localhost:3000`) loads as a URL, anything else goes to your default search
engine. Text that would load as a `javascript:` or `data:` URL (also behind `view-source:`), or
is longer than 8192 characters, is refused with a notice and nothing opens. `P`'s tab opens in
the current workspace, as `:tabnew`'s does.

Besides the URL, you can copy the page's title with `yank_title`, or a Markdown link to the page,
`[title](url)`, with `yank_markdown`, ready to paste into notes or a chat. Neither has a default
key; bind them in `config.toml`, such as `yank_title = ["yt"]` and `yank_markdown = ["ym"]`
under `[keys]`. The notice shows what was copied. In the link, brackets, backticks and other
Markdown characters in the title are escaped with a backslash, and parentheses and spaces in the
URL are percent-encoded, so the link works in any Markdown editor. A page without a title is
linked by its URL, and `yank_title` on it says so and copies nothing.

To close a tab for good, use `close_tab_forget` (also `:close_tab_forget`). It closes the tab
as `x` does, but the tab is not kept among the recently closed tabs, so `ctrl+shift+t` cannot
bring it back and the next start has no trace of it. The page stays in your browsing history,
as after any close; `ctrl+shift+delete` clears it. A pane of a split, a private window's tab and
a window's last tab close as `x` closes them. It has no default key; bind one in `config.toml`,
such as `close_tab_forget = ["prefix+alt+x"]` under `[keys]`.

While the overlay is open it takes every key, so `ctrl+w` cannot close the tab behind it. Rows
for bindings that do not run are dimmed, under a legend that says so; actions your
`config.toml` rebinds are marked `*`. In normal mode bare digits start a count (`3j`), so a
page's own digit shortcuts need `i` first.

In every picker (tab search, live grep, the workspace, split, downloads, add-on, bookmark,
site permission and `:api` lists, and the agent chat's model picker and conversation list),
`ctrl+n` or `ctrl+j` moves the selection down and `ctrl+p` or `ctrl+k` moves it up, as the arrow
keys do. They also work while you type a filter, where plain `j` and `k` are text. The command
line's completion list is not a picker: `Tab`, `shift+Tab`, the arrow keys, `ctrl+n` and
`ctrl+p` move in it, and `ctrl+j` runs the line as `Enter` does, as in Vim
([The command line](#the-command-line)).

Clicking into a pane focuses it, as `ctrl+b h/j/k/l` would. So does selecting a pane's tab any
other way (tab search, `ctrl+tab`, `alt+1..9`): the status bar's `pane n/m` and the
address bar follow, and a zoom ends, as it does when a pane key moves.

The tab keys walk a split the way you see it. A split's tabs sit next to each other in the tab
order, in the order of its panes on screen, the order the status bar's `pane n/m` counts: left
before right and top before bottom, each side of a split before the next. So `gt` / `gT`,
`ctrl+tab`, `alt+1..8` and `{N}gt` go through the panes in that order,
and the tab line and the side panel list them so. `ctrl+b ;` goes back to the pane you used
before, as tmux's `prefix ;` does, or to the tab you came from outside the split. A new pane's
tab goes right after the pane it was split from; a swap or a layout preset moves the tabs with their panes; a tab whose pane
closes, or whose pane now shows another tab, goes right after the split's tabs, so `gT` from it
shows the split again. Only the split's own tabs move: every other tab keeps its number.
`ctrl+shift+pageup` / `ctrl+shift+pagedown` on a pane's tab moves the whole split.

The focused pane has a 3 px border in the theme's focus colour, drawn over the outer edge of its
page so the page does not move or resize when focus does; the other panes keep a thin separator
and are not dimmed. There is no border with one pane, on a zoomed pane, while the split is
hidden, or on a page in fullscreen.

### Where a new tab opens

A new tab goes at the end of the workspace's tabs, as in Firefox. To keep a tab you open for the
page you are reading next to it, set `new_tab` in `[tabs]` of [config.toml](#configtoml):

```toml
[tabs]
new_tab = "after"   # right after the current tab; "before": right before it; "end": the default
```

It applies to every new tab that has no place of its own: `ctrl+t`, `ctrl+b c`, `t`, `:tabnew`
with or without an address, `P`, a bookmark opened in a new tab (in the background too), a link
from another app and `vimma-ctl open`. With tabs `mail`, `docs`, `issue` (current), `news`,
`video`, `ctrl+t` gives `mail`, `docs`, `issue`, `new tab`, `news`, `video` with `"after"`, and
`mail`, `docs`, `new tab`, `issue`, `news`, `video` with `"before"`. Other workspaces' hidden tabs
do not count, so the new tab is next to the current one in the tab line, the side panel and the
order `gt` and `alt+1..9` walk.

Some tabs keep their own place whatever the setting says: a tab opened from a link goes after its
page, a closed tab you reopen with `ctrl+shift+t` goes back to its old place, a restored session
keeps its order, a [bookmark folder](#bookmarks) opens its tabs in the folder's order, and an
agent's tabs stay in the agent workspace. A split counts as one tab: `"after"` puts the new tab
right after the split's tabs and `"before"` right before them (with `[panes] new_tab = "pane"`
the tab fills the focused pane instead). Next to a pinned tab, the new tab takes the first place
after the pinned tabs.

To place one tab without changing the setting, bind `new_tab_after` or `new_tab_before` under
`[keys]` (`new_tab_after = "prefix+m"`), or run `:new_tab_after` or `:new_tab_before`; they have
no default key. Firefox's own `browser.tabs.insertAfterCurrent` in `about:config` still works with
`new_tab = "end"`.

### Picking a tab during a split

Going to a tab that is not in the split (tab search, `ctrl+tab`, `alt+1..9`,
`ctrl+b 1..9`, `ctrl+b n` / `p`, `gt` / `gT`, a click on a tab, the side panel) shows that tab
alone in the whole window, as Firefox's own split view does. The split is not lost: it waits,
hidden, with its panes, sizes and focused pane, and the status bar says `split 3 hidden`. Go to
any of its tabs, by any of the same routes, and the whole split comes back, with that tab's pane
focused. A pinned tab works the same way. While the split is hidden the pane keys act on the tab
you see as on a single pane: `ctrl+b v` / `-` / `enter` start a new split from it
([Several splits](#several-splits)), and the hidden one keeps waiting. `]s` brings the split
back. The hidden split survives a workspace switch and a restart.

A new tab you open while the split shows (`ctrl+t`, `ctrl+b c`, `t`, `:tabnew`, `P`, a link opened
in a new foreground tab, also with `f`, or a link from another app) shows alone too, right after the
split's tabs (right before them with `[tabs] new_tab = "before"`), so the split you arranged is
never broken up: it waits hidden, with its panes, sizes and focused pane, until `]s`, `ctrl+b
shift+s` or any of its tabs brings it back. A tab opened from a link on one of the split's pages
goes where Firefox puts it, after the split and after the tabs already opened from that page, and a
closed tab you reopen with `ctrl+shift+t` goes back to its old place. To open new tabs in the
focused pane instead, set `[panes] new_tab = "pane"` in [config.toml](#configtoml): the new tab then
takes that pane's place, also in the tab order, the split stays, and the tab that pane showed stays
open in the workspace, right after the split's tabs.

A split made outside Vimma (Firefox's own split-view command, an extension, or a restored
Firefox session) becomes the workspace's panes: its tabs side by side in its order, at the
widths Firefox gave them, with the selected tab's pane focused. The pane keys then work on it,
and the workspace keeps it like any other split. If such a split's tabs are in different
workspaces, Vimma separates its tabs again and the status bar says why; the tabs stay in their
workspaces. If the workspace already has a split, Vimma separates it too and the status bar
says "split undone: mark tabs in ctrl+b b for another split": a further split is made with
Vimma's own keys or the side panel ([Several splits](#several-splits)). Separating a split
outside Vimma closes its panes.

### Several splits

A workspace can keep several splits, up to 9, and shows one at a time: an editor beside its
docs, and a second comparison of two pages, without breaking up the first.

- **Starting another split.** Go to a tab that is in no split, or open a new one, so it shows
  alone and the split waits hidden. Press `ctrl+b v`, `ctrl+b -` or `ctrl+b enter` (or run
  `:vsplit` / `:split`): the tab and a new pane on the start page become a new split, shown at
  once with the new pane focused, and the split you had before waits hidden. A bookmark opened
  with `s` or `S` in the bookmarks panel does the same, with the bookmark in the new pane. Or
  open the side panel (`ctrl+b b`), where on a tab shown alone nothing starts marked, mark two
  or more tabs with `space` or `V` and press `Enter`; they become a new split in the same way. A
  marked tab that was in another split leaves it, as `ctrl+b x` would take it out there; a
  split left with one pane ends.
- **Numbers and colours.** Each split has a number, `S1` to `S9`, which it keeps while it exists,
  and the colour of that number from the theme. In the side panel each split's tabs carry a
  stripe in its colour and its label, and the head says `S2: 3 panes · 3 splits`, or
  `3 splits (none shown)` on a tab shown alone. A new split takes the lowest free number.
- **Going between them.** `]s` shows the next split by number and `[s` the previous one,
  wrapping; on a tab shown alone both bring back the split shown last first. `ctrl+b shift+s` opens the
  split picker: each split with its colour, label, pane count and the titles of its tabs; a digit
  or `Enter` shows one, `/` filters by title. Selecting any tab of a split, by any route, shows
  that split whole too. Without a split, `]s` and `[s` say `no splits`, and `ctrl+b shift+s` says
  `no splits in this workspace`.
- **The limit.** `[panes] max_splits` in [config.toml](#configtoml) sets how many splits a
  workspace keeps (1 to 9, default 9); `1` gives one split per workspace. Past it, a new split
  is refused with `new split: at most 9 splits in a workspace` and nothing changes; from
  `ctrl+b v`, `-` or `enter` the message stays until your next key (from the bookmarks panel's
  `s` / `S` it is a short notice). With `max_splits = 1`, the
  side panel's marks replace the one split, while those keys are refused, so a key never ends
  the hidden split.
- **Kept.** A workspace switch, a restart and the private workspace keep every split, its sizes
  and which one shows.

### A split as one stop: views

A view is what the window shows at one time: a tab shown alone, or a split with all its panes.
`ctrl+b n`, `ctrl+b p` and `ctrl+b 1` to `9` move between views, as tmux's window keys move
between windows, so a split is one stop however many panes it has. With tabs `a` and `b` shown
alone and a split `c | d`, the views are `a`, `b` and `c | d`, numbered 1 to 3 in tab order:
`ctrl+b n` from `a` shows `b`, then the split, then `a` again.

- `ctrl+b n` (`next_view`) and `ctrl+b p` (`previous_view`) show the next and previous view,
  wrapping, and `ctrl+b 1` to `ctrl+b 9` (`select_view_1` to `select_view_9`) show view 1 to 9.
  A split comes back as you left it: the same panes and sizes, the pane you were in focused, and
  a zoom kept. With fewer views than the number, nothing happens.
- A count before `next_view` goes to that view (`3` then the key shows view 3), and before
  `previous_view` goes back that many views, as `{N}gt` and `{N}gT` do for tabs.
- Views stay within the workspace on screen. Without a split each view is one tab, so the view
  keys do what the tab keys do.
- While the workspace has a split, the status bar shows `view 2/3` before `tab 4/5`: the view on
  screen and how many there are, so you can read the number `ctrl+b 2` takes. Leave every view
  action without a key and the segment goes too.
- The tab keys count each pane of a split as a tab: `gt` / `gT`, `{N}gt`, `ctrl+tab`,
  `ctrl+pagedown`, `alt+1..8`, `:tab N`, the tab line and the side panel, so a number read from
  the tab line is the one `{N}gt` takes. `ctrl+b ;`, `]s` / `[s` and the pane keys keep their
  meaning.

For Vim's meaning of `gt` and `gT`, which step between tab pages, the count included, put the
view actions on them in [config.toml](#configtoml):

```toml
[modal.normal]
"gt" = "tab.next_view"
"gT" = "tab.previous_view"
```

To have the prefix keys step through every tab instead, panes included, give them back to the
tab actions and leave the view actions without a key, so that config.toml applies without a
warning ([a default's key](#configtoml)):

```toml
[keys]
next_tab = ["prefix+n", "ctrl+tab", "ctrl+pagedown"]
previous_tab = ["prefix+p", "ctrl+shift+tab", "ctrl+pageup"]
next_view = []
previous_view = []
select_tab_1 = ["prefix+1", "alt+1"]
select_view_1 = []
# ... and so on to select_tab_9 = ["prefix+9"], with select_view_9 = []
```

### Resize mode

With two panes or more, `ctrl+b r` enters resize mode and the status bar says `RESIZE`. Each
key moves the focused pane's nearest divider by 5% of its split: `l` (or `→`, `>`) makes the
pane wider, `h` (`←`, `<`) narrower, `j` (`↓`, `+`) taller, `k` (`↑`, `-`) shorter. A count
repeats the step: `4l` is 20%. Growing borrows from the nearest neighbour first, then the next
one; no pane gets smaller than 10% of its split. `Esc`, `Enter` or `q` leave the mode. The
mode is modal like the bindings overlay: the page sees none of its keys, and other keys do
nothing. `ctrl+b` keys still work in it. With one pane, `ctrl+b r` says so and does nothing.

Without the mode, `ctrl+w >`, `ctrl+w <`, `ctrl+w +` and `ctrl+w -` resize by one step in
normal mode (`3 ctrl+w >` by three), as in Vim. A config can rebind the mode's keys in
`[modal.resize]`.

### Layouts

Panes tile as in tmux, with one idea from Hyprland. `ctrl+b enter` is tmux's `split-window`
without a direction to choose: it splits the focused pane along its longer side, so a wide pane
gets a neighbour on its right and a tall one a neighbour below. From one pane, three presses
make a spiral: side by side, then the right half stacked, then its lower quarter side by side.
The new pane opens the start page and has focus; past `[panes] max` it is refused with the usual
notice. `ctrl+b v` and `ctrl+b -` still split right and down.

`ctrl+b space` is tmux's `next-layout`: it rearranges the panes you have into the next preset,
and the status bar shows its name for a moment (`layout: tiled`):

| Preset            | The panes                                                             |
| ----------------- | --------------------------------------------------------------------- |
| `even-horizontal` | all side by side, equal widths                                        |
| `even-vertical`   | all stacked, equal heights                                            |
| `main-vertical`   | the focused pane large on the left, the others stacked on the right   |
| `main-horizontal` | the focused pane large on top, the others side by side below          |
| `tiled`           | a grid: 2×2 at four panes, two over one at three                      |
| `dwindle`         | a spiral: each pane takes half of what is left, along the longer side |

After `dwindle` it starts again at `even-horizontal`. Each workspace remembers the last preset it
used, across a switch and a restart, so `ctrl+b space` goes on from there; splitting, closing,
swapping or resizing panes afterwards keeps that name, as tmux does.

- **Pages stay as they are.** A preset moves the pages you have into new places; none is
  reloaded, and each keeps its scroll position, form text and history.
- **Focus and zoom:** the focused pane keeps focus, and its page has the keys afterwards. A
  zoomed pane is unzoomed first, as in tmux. The main pane of `main-*` is the focused one (tmux
  uses the first): focus a pane and pick `main-vertical` to make it the big one. The other panes
  keep their order after it.
- **Sizes:** presets share space equally, except the main pane, which takes 60%
  (`[panes] main_size`). Resize mode and `ctrl+w < > + -` work on the result as on any split.
- **By name:** `:layout tiled` picks a preset (Tab completes the names), and `:layout` alone is
  `ctrl+b space`. Each preset is also an action to bind in `config.toml`, unbound by default:
  `layout_even_horizontal`, `layout_even_vertical`, `layout_main_vertical`,
  `layout_main_horizontal`, `layout_tiled`, `layout_dwindle`:

  ```toml
  [keys]
  layout_tiled = ["prefix+alt+t"]
  layout_main_vertical = ["prefix+alt+m"]
  ```

- **With one pane** there is nothing to arrange: `ctrl+b space` says so. With more than 10
  panes (`[panes] max` up to 16) the even presets would make panes narrower than a tenth and are
  refused with the reason; `tiled` and `dwindle` always fit.
- **`[panes] layout`** sets what `ctrl+b enter` does: `"dwindle"` (the default) as above, or
  `"manual"`, where it splits right like `ctrl+b v` and the tree changes only the way you say.
  Presets work the same either way.

### Keyboard layouts

A binding names a character, and the character counts, not the keys that type it. On a
Finnish or German layout `{` is `AltGr+7` on Linux and Windows and `Option+shift+8` on a Mac,
and it matches a `{` binding (copy mode's `{` and `}`) the same as on a US layout. Vimma treats
a character typed with AltGr or Option as that character, the way `shift` is already part of
`?` or `G`. A real `alt` chord stays one: `alt+1` is still `alt+1`, and a `ctrl` or `ctrl+alt`
chord on a key that types its own character (`ctrl+w`, `ctrl+alt+]` on a US layout) keeps its
modifiers. A letter is always its key's own, so `ctrl+alt+letter` works on AZERTY, QWERTZ and
Dvorak too (`ctrl+alt+z` shows Firefox's sidebar wherever the z is). Windows' `ctrl+alt` stand-in
for AltGr counts as AltGr when it types another character.

A dead key (`^`, `¨`, `´` on a Finnish layout) types nothing by itself, so it matches no
binding: GTK reports it as `Dead`. Bindings that use one have a second key for those layouts,
such as `ctrl+6` for `ctrl+^` ([Workspaces as buffers](#workspaces-as-buffers)).

## Firefox's own shortcuts

### Firefox's keys are Vimma bindings

The Firefox keys you already know are Vimma's own bindings, with Firefox's meaning: `ctrl+t`,
`ctrl+shift+t`, `ctrl+l`, `F5`, `ctrl+tab`, `alt+1..9`, `ctrl+plus`, `ctrl+q`, `F12` and the
rest ([Keys](#keys) above, every one in [bindings.md](bindings.md#firefoxs-shortcuts)). Each runs
what Firefox's key ran, so nothing you rely on changes, and each is listed in `ctrl+b ?` and
`:map` under its action (`alt+left` under "Go back", next to `H`, `ctrl+o` and `ctrl+[`). A chord
with `ctrl`, `alt` or `meta`, or a function key, works in every mode, as in Firefox: `ctrl+t`
opens a tab from a text field, the address bar, the side panel and the bindings overlay. Two are
normal mode only: `ctrl+[` / `ctrl+]` (back / forward; in a text field they do nothing) and
`Esc` (stop loading; elsewhere `Esc` leaves insert mode and closes things as usual).

One key moved: a new window is `ctrl+b shift+c`, next to `ctrl+b c` for a new tab, so that a
`ctrl+n` pressed while typing never opens a window. `ctrl+n` moves down an open suggestion list
in insert mode ([Normal and insert mode](#normal-and-insert-mode)) and otherwise goes to the page.
Firefox's own `ctrl+n` stays off; `enable = ["ctrl+n"]` under `[firefox]` gives it back, and
then `ctrl+n` no longer moves a suggestion list. `new_window = ["ctrl+n"]` under `[keys]` puts
Vimma's new window back on it instead and keeps the suggestion key.

With `all = true` under `[unbind]` ([Every key is yours](#every-key-is-yours)) these keys are
off too, and with `[firefox] disable = "all"`, the default, such a key does nothing: `ctrl+t`
opens a tab again once you bind it (`new_tab = ["ctrl+t"]` under `[keys]`) or give it back to
Firefox (`enable = ["ctrl+t"]` under `[firefox]`).

Rebind or remove one like any Vimma key, by its action's name in `[keys]`:

```toml
[keys]
new_tab = ["prefix+c"]          # ctrl+t no longer opens a tab (t and ctrl+b c still do)
page_zoom_in = ["ctrl+plus"]    # drops ctrl+= and keeps ctrl+plus
devtools = ["f12"]              # ctrl+shift+i no longer opens the developer tools
```

**The page first, where Firefox let it.** A page that uses one of these keys itself gets it
first, as in Firefox: an editor that saves on `ctrl+s` or zooms on `ctrl+plus`, a web terminal,
`about:preferences`' own `ctrl+f`, the PDF viewer's zoom. Vimma acts only if the page left the
key alone, and a text field's own key wins too: `ctrl+shift+z` in a field redoes and does not
open the Debugger. Firefox's reserved keys stay the browser's whatever the page does, as they
always were: `ctrl+t`, `ctrl+w`, `ctrl+shift+w`, `ctrl+shift+p`, `ctrl+q`, the tab
keys (`ctrl+tab`, `ctrl+pagedown`, `ctrl+F4`) and Vimma's own keys (`ctrl+b`). A site whose
"Override keyboard shortcuts" permission is Block (Page Info, Permissions) gets
none of them first. The rule belongs to the key, not the action: bind `ctrl+s` to something
else and the page still has it first.

A Firefox shortcut on a key Vimma binds is always off, so the two never both run. Every other
Firefox key is a Vimma binding on Firefox's own key too: `ctrl+f` (a second find key, as `/`),
`ctrl+j` (web search), `F7` (caret browsing), `ctrl+shift+b` (bookmarks toolbar) and the rest.
An unbound key does nothing, including the tab keys Firefox handles outside its shortcut lists
(`ctrl+pagedown`, `ctrl+tab`, `ctrl+F4`, `F7`). `ctrl+alt+x`, Firefox's AI chatbot sidebar, is
one of them, since Firefox's chatbot is off in Vimma; a `config.toml` that still names
`ai_chatbot_sidebar` gets an error that says the action was removed. `ctrl+alt+u` (tabs from
your other devices) and `ctrl+alt+z` (show or hide Firefox's sidebar) keep working. `shift+esc` (the process manager,
`about:processes`) works in normal mode only. Three are left alone: the `alt+letter` keys that open the menu bar's menus stay Firefox's,
and a bare `alt` tap and `'` (quick find for links) do nothing (the `ui.key.menuAccessKeyFocuses`
and `accessibility.typeaheadfind.manual` prefs are `false` in Vimma's defaults).

**Any Firefox command from a key.** `:firefox <id>` runs one of the window's commands or keys by
its id (Tab completes them): `:firefox Tools:Downloads`, `:firefox key_search2`. A value that
starts with `:` in a `[modal.<mode>]` table binds a key to a command line, which can run
several commands ([The command line](#the-command-line)); such bindings are listed in `ctrl+b ?`
under "Commands", one row each. A command in it that does not exist is an error when
`config.toml` loads, and a count typed before the key is ignored:

```toml
[modal.normal]
"<C-S-y>" = ":firefox Tools:Downloads"
"<C-p>" = ":wsnext | tabrename WS-Browse | tabline"
```

#### On macOS the alt keys are cmd keys

Option types characters on a Mac (Option+1 is `¡`) and moves the caret by word (Option+left),
so the default keys that are `alt` chords on Linux would never run there. On macOS they are
Firefox's own macOS keys instead, the ones a Mac user already knows:

| Action                                      | Linux                    | macOS                                       |
| ------------------------------------------- | ------------------------ | ------------------------------------------- |
| Back / forward (`history_back`, `_forward`) | `alt+left` / `alt+right` | `cmd+left` / `cmd+right`, `cmd+[` / `cmd+]` |
| Tab 1 to 8 (`select_tab_1` … `_8`)          | `alt+1` … `alt+8`        | `cmd+1` … `cmd+8`                           |
| Last tab (`select_last_tab`)                | `alt+9`                  | `cmd+9`                                     |
| Address bar (`focus_urlbar`)                | `ctrl+l`, `alt+d`        | `ctrl+l`, `cmd+l`                           |

`alt+home` (home page) is the same on both, as in Firefox: Option+Home types nothing. Everything
else, `ctrl+b`, `H` / `L` and `ctrl+[` / `ctrl+]` included, is the same as on Linux. As on
Linux, the page and a text field have these keys first: `cmd+left` in a text field or the
address bar moves to the start of the line, and `cmd+[` goes back from there.
[bindings.md](bindings.md#on-macos) lists them, `ctrl+b ?` shows the ones in force, and a
`[keys]` list in config.toml replaces them as it does any default.

On macOS, Vimma names Command `cmd` and Option `opt` wherever it shows a key: `ctrl+b ?`, the
tutorial, the status bar, the setup and about:vimma. In config.toml, write either name: `cmd+l` and `meta+l`
are the same key, as are `opt+home` and `alt+home`, on every platform, so a config written on
a Mac also loads on Linux.

The same holds for an `alt` chord of your own on a letter, digit or symbol key: Option+j types `∆`, and Vimma matches the
character ([Keyboard layouts](#keyboard-layouts)), so an `alt+j` binding never runs on a Mac, as
in a Mac terminal by default. Bind such an action to a `ctrl` or `meta` (`cmd`) chord there.

**Firefox's other macOS keys** use `cmd` where Linux has `ctrl` (`cmd+t`, `cmd+w`, written
`cmd+t` or `meta+t` in config.toml), and it has tab keys of its own: `meta+{` and `meta+}` (cmd+shift+[ and
cmd+shift+]), also with `ctrl` (`ctrl+meta+{`, `ctrl+meta+}`), and `alt+meta+left`,
`alt+meta+right`, `alt+meta+up` and `alt+meta+down`. Its sidebar keys use `ctrl`: `ctrl+x` (AI
chatbot), `ctrl+z` (show or hide the sidebar) and `ctrl+u` (open tabs, which stays Vimma's
half-page scroll). The default `disable = "all"` turns the others off, `ctrl+x` and `ctrl+z`
included, as it does Firefox's unbound keys on Linux. Vimma's own keys do
the same things: `ctrl+t` or `t` for a new tab, `x` to close it, and the `cmd+l` and `cmd+1..9`
above. `cmd+q` stays macOS's own quit key, and the Mac menu bar has no `alt` access keys.

To have Firefox's common `cmd` keys back, list them in `enable` (`cmd+t` works there too, and
means `meta+t`); each then runs exactly as in Firefox, and the others stay off:

```toml
[firefox]
enable = [
  "meta+t", "meta+n", "meta+w", # new tab, new window, close tab
  "shift+meta+t",               # restore the last closed tab, window or session
  "meta+r", "meta+f", "meta+g", # reload, find, next match
]
```

A key that is off is off in the Mac menu bar too: its menu items (File > New Tab for `cmd+t`,
File > Close Tab for `cmd+w`, Tools > Downloads for `cmd+j`) show no shortcut and still work when
you click them. A key you list in `enable` shows beside its menu item again and runs from there.
Windows other than browser windows, such as the Library, keep Firefox's menu keys, and so does
the menu bar macOS shows when no Vimma window is open, so `cmd+n` still opens a window then.

### Firefox's shortcuts on Vim's keys

Firefox binds some of the keys Vimma and Vim use. So that the two never overlap, those Firefox
shortcuts are off in every mode: in insert mode, in the address bar, and when Vimma lets a key pass
(`ctrl+w` with one pane).

| Key      | Firefox's action, now off | Why it is off                                     | Where it is now                            |
| -------- | ------------------------- | ------------------------------------------------- | ------------------------------------------ |
| `ctrl+w` | close tab                 | `ctrl+w h/j/k/l` panes; delete a word when typing | `x`, `ctrl+b shift+x`, `ctrl+F4`, `:q`     |
| `ctrl+u` | view page source          | half page up; delete to the line's start          | `gf`                                       |
| `ctrl+h` | history sidebar           | backspace when typing                             | `ctrl+shift+h` (the Library's history)     |
| `ctrl+d` | bookmark this page        | half page down                                    | `ctrl+b a`                                 |
| `ctrl+o` | open a file               | history back                                      | `:open file:///path`, the File menu        |
| `ctrl+i` | page info                 | history forward                                   | the page's context menu, View Page Info    |
| `ctrl+k` | web search                | Vim's insert `ctrl+k`, readline's kill to the end | `I`, then type the search                  |
| `ctrl+b` | bookmarks sidebar         | Vimma's prefix                                    | `ctrl+b shift+b` (Vimma's bookmarks panel) |

`ctrl+e` and `ctrl+y` (scroll a step) are on the list too; Firefox binds neither on Linux (its
second web-search key is `ctrl+j` there, and downloads is `ctrl+shift+y`), so nothing changes.
`ctrl+shift+p`, Firefox's "New Private Window", goes to the
[private workspace](#private-workspace) (and opens it if it is not open) instead of a new private
window on every press.

Vimma turns them off at startup by disabling Firefox's own `<key>` elements (in every keyset of
the window, the developer tools' too), with no change to Firefox's code; `about:vimma` lists
the ones that are on (key, Firefox's id, what it does) under "Firefox shortcuts on", and the
chords on a `disable` list that Firefox does not bind. Change the list in `config.toml`:

```toml
[firefox]
disable = ["ctrl+b", "ctrl+d", "ctrl+e", "ctrl+h", "ctrl+i", "ctrl+k", "ctrl+o", "ctrl+u", "ctrl+w", "ctrl+y"]
enable = []
```

- **`disable`** is `"all"` by default: every Firefox shortcut, function and plain keys (`F5`,
  `Esc`) included. A list replaces it: then only the keys on the list are off. A Firefox shortcut on a key Vimma binds
  is off whatever the list says (`disable = []` gives back only the ones Vimma does not bind;
  `ctrl+j` is bound in insert mode too, as a suggestion key, so `web_search = []` alone does not
  free it: add `[unbind] insert = ["<C-j>"]`, or use `enable`).
  `"all"` leaves the text keys the field itself runs (`ctrl+c`, `ctrl+v`, `ctrl+z`, `ctrl+a`)
  and the menu bar (`alt+letter`, `F10`).
- **`enable`** gives a key back to Firefox exactly as Firefox runs it: Vimma's default bindings
  on that key go, in every mode (`enable = ["ctrl+j"]`: Firefox's web search; `ctrl+t` keeps
  its other keys). If your own `[keys]` or `[modal.*]` binds the key, that is an error at the
  `enable` line: unbind it or drop it from the list. Enabled keys are listed in `ctrl+b ?` under
  "Firefox (on in config.toml)", and `about:vimma` lists them under "Firefox shortcuts on". An
  enabled key is never the page's first. In any modal mode (the side panel, the help overlay,
  a picker, hint, resize and the PDF outline) it does nothing: those take every key.
- A key must have `ctrl`, `alt` or `meta`, be a function key (`f5`), or be `esc` or `shift+esc`;
  anything else, or a key that does not parse, is an error at its line.

### Keys a site keeps

Some sites have keyboard shortcuts of their own: `t` finds a file on GitHub, `c` writes a mail in
Gmail, `ctrl+k` searches in Slack. To give such a key to the site without losing the rest of
Vimma there, list it under the site in `config.toml`:

```toml
[sites."github.com"]
unbind = ["t", "g"]   # GitHub's t file finder and its g c (go to the code)

[sites."app.slack.com"]
unbind = ["ctrl+k"]
```

- On that site and its subdomains (`gist.github.com` too), the listed keys go to the page in
  normal mode and in insert mode. Everywhere else they stay Vimma's, and on the site every other
  key does: `j`, `gt` without the `g` entry, `ctrl+b c`.
- Each entry is one key, written as in `[keys]`: `"t"`, `"T"`, `"ctrl+k"`, `"<C-k>"`, `"space"`.
  A key that starts longer sequences takes them all: `"g"` gives the page `g`, and `gg`, `gt` and
  `gT` are off on that site, since the page has to see the first key of its own shortcuts. The
  keys after it must be free too: GitHub's `g c` works with `"g"` alone, but its `g i` also needs
  `"i"`, since `i` is Vimma's insert key.
- A listed digit goes to the page instead of starting a count: with `"1"` listed, `1` is the
  site's, while `2j` still scrolls two lines there.
- A listed chord is the field's in insert mode too: with `"ctrl+w"` listed, Vimma's
  [text-field keys](#normal-and-insert-mode) leave `ctrl+w` to the site.
- `esc` and the prefix (`ctrl+b`) cannot be listed, so a site never keeps you from leaving insert
  mode or reaching Vimma's commands.
- Vimma's own modes and panels (the side panel, the `:` line, hints, copy mode, `ctrl+b ?`), the
  address bar and the PDF viewer keep their keys.
- The most specific host is the site's whole rule: a `[sites."gist.github.com"]` table replaces
  `github.com`'s on gist, so list a key in both to keep it on both. `insert`, `unbind`, `sleep`
  ([Sleeping tabs](#sleeping-tabs)) and `tab_color` ([Tab colours](#tab-colours)) can sit in the
  same table.

To try a key without editing the file, give it to the site from the [command line](#the-command-line)
while one of its pages is in the selected tab:

- `:siteunbind t ctrl+k` gives `t` and `ctrl+k` to the site until Vimma restarts, and says
  `github.com: t · ctrl+k go to the page (until restart)`. `config.toml` is not touched.
- `:siteunbind --save t` writes `t` into the site's `unbind` list in `config.toml` instead, and
  keeps the rest of the file, its comments and its layout as they were.
- `:sitebind t` gives back a key given until restart. A key saved in `config.toml` stays the
  site's, and Vimma says so: `:sitebind --delete t` removes it from the file too.
- `:siteunbind` alone lists the site's keys, those until restart and those saved apart.
- Each word is one key, written as in the file: `g c` is two keys, and `gc` is refused
  (`gc is not one key (did you mean g c?)`), as are `esc` and the prefix.
- The site is the selected tab's host: the most specific `[sites]` table that matches it, or the
  host without `www.`. Pages without a host (`about:`, `file:`) and the PDF viewer have no site to
  give keys to, and a private window does not save one to the file.
- `config.toml` changes only with `--save` or `--delete`, and never while it has errors: fix
  them first (`:config`). Agents cannot run these commands.

## Workspaces

Workspaces keep the different parts of your day apart. Every tab lives in a workspace, and every
workspace is a Firefox container of its own: a site you are signed in to in one workspace sees
none of its cookies or storage in another.

A new profile has one workspace, `main`, and the empty [agent workspace](#agent-workspace). You
make more as you need them ([Managing workspaces](#managing-workspaces)).

| Keys                                 | Command                           | What it does                                                        |
| ------------------------------------ | --------------------------------- | ------------------------------------------------------------------- |
| `ctrl+b )` / `ctrl+b (`, `]w` / `[w` | `:wsnext` / `:wsprev`             | Next / previous workspace.                                          |
| `ctrl+^`, `ctrl+6`, `ctrl+b ^`       | `:ws #`                           | Back to the workspace you were in before; again toggles back.       |
|                                      | `:workspace work`, `:workspace 2` | Go to a workspace by name or number.                                |
| `ctrl+b w`                           | `:workspace` with no name         | The [workspace picker](#workspace-picker).                          |
| `ctrl+b b`                           | `:sidebar`                        | The [side panel](#side-panel): this workspace's tabs down the left. |
| `ctrl+b shift+n`                     | `:wsnew shop`                     | A new workspace ([Managing workspaces](#managing-workspaces)).      |

The status bar shows where you are (`● 2:work`). Every one of these keys can be changed in
`config.toml` ([Changing the workspace keys](#changing-the-workspace-keys)).

A set of pages that does not need logins of its own (a reading list, the morning's dashboards)
fits a bookmark folder better than a workspace: one key opens it as tabs here or in a workspace
of its own ([Sets of pages without tab groups](#sets-of-pages-without-tab-groups)).

### Switching workspaces

`ctrl+b )` and `ctrl+b (` (or `]w` / `[w`, `:wsnext` / `:wsprev`) go to the next and the previous
workspace, from every mode, and wrap around at the ends.

- **Order.** The workspaces of `[workspaces]` in `config.toml` come first, then the ones you
  made. The [agent workspace](#agent-workspace) is skipped.
- **By name or number.** `:workspace work` goes to a workspace by name, `:workspace 2` by its
  place in that order.
- **What you come back to.** The tab you left is selected. A split comes back with its panes laid
  out as before, the same pane focused and its page ready for keys.
- **An empty workspace** gets a start-page tab when you switch to it.
- **Several windows.** Each window has its own current workspace; the workspaces themselves are shared by
  all windows.
- **`(` and `)` on your keyboard.** They are matched by the character they type, not the key:
  `shift+9` / `shift+0` on a US keyboard, `shift+8` / `shift+9` on a Finnish one.

### One workspace at a time

A window shows one workspace at a time. The other workspaces' tabs are hidden, not closed.

- **Splits.** Each workspace keeps its own split: splitting in one leaves the others' layouts
  alone.
- **Tab keys stay in the workspace.** `ctrl+b 1..9`, `ctrl+b n` / `p`, `gt`, `ctrl+tab` and
  closing a tab act on this workspace's tabs only.
- **Tab search is the exception.** `ctrl+b g` lists every workspace's tabs, and other windows',
  and picking one from another workspace switches there.
- **New tabs** (`ctrl+b c`, `t`, `ctrl+t`, a bookmark, a link from another app) open in the
  current workspace and its container.
- **A link opened from a page** keeps that page's container, and so its workspace. Opened in the
  background into another workspace, it waits there, hidden, and the status bar says where it
  went (`opened in "work"`).

### What a restart brings back

A restart restores your workspaces. Each window comes back with:

- its workspaces and their tabs;
- the workspace you were in, and the tab you had selected in each;
- every workspace's split panes, laid out as you left them with the same pane focused;
- your tab names and each page's scroll position.

Tabs of other workspaces are not loaded until you first go to them; their scroll position comes
back then. The same happens with "Restore previous session" and reopening a closed window.

### Pinned tabs

Workspaces have no pinned tabs. Vimma has no key to pin a tab, and a pinned tab would show in
every workspace.

A tab pinned by an extension, an old session or an imported one is unpinned at once and stays in
its workspace; the status bar says `unpinned "<title>"`.

### Foreign tabs

A tab whose container belongs to no workspace joins the workspace you are in as a `foreign` tab.
That covers Firefox's own containers, "no container" and an extension's containers.

- A foreign tab does not share the workspace's cookies and logins.
- The workspace picker counts it (`3 tabs, 1 foreign`).

#### Tabs an extension opens

A tab or window an extension opens at a web page, or at one of its own pages, opens with "no
container", as in Firefox. It joins the workspace you are in as `foreign`.

This is what lets an extension's sign-in work. A password manager such as Proton Pass opens its
sign-in page and then reads the session from its own background, which only ever sees "no
container".

| What the extension opens                                 | Container it gets                     |
| -------------------------------------------------------- | ------------------------------------- |
| A web page or one of its own pages                       | "No container"; the tab is `foreign`. |
| The same, naming a container                             | The container it names.               |
| The same, opened from one of your tabs                   | That tab's container.                 |
| A new, empty tab                                         | The workspace's, as `ctrl+t` does.    |
| A link you click in the extension's popup or on its page | "No container", as the page it is on. |

- **Not kept apart.** "No container" is shared by every workspace, so a site an extension opens
  for you there is not kept apart by workspace.
- **In the agent workspace**, such a tab stays out of the agent's container, and agents cannot
  list or read it.

### Site permissions in a workspace

Site permissions are per workspace, like logins. A camera, microphone, location or notification
permission you give a site in `work` does not apply to the same site in `main` or any other
workspace.

- **Tabs with "no container".** A permission stored without a container applies only to them, so
  give it again in each workspace that needs it.
- **In Firefox's Settings** (Privacy & Security → Permissions), a site is listed once for each
  workspace that has a permission for it. The site information panel in the address bar shows
  the tab's own workspace.
- **Installing add-ons.** Firefox's built-in permission for addons.mozilla.org to install add-ons
  applies only outside workspaces, so installing from it asks once more.
- **The setting behind it.** Vimma sets `permissions.isolateBy.userContext`.

To see or change a site's permissions with keys, use `:site` ([Site permissions](#site-permissions)).

### Workspaces as buffers

If you think of a workspace as a buffer in a modal editor, the keys and commands are the ones
your fingers already know:

| Buffer key or command    | Vimma                          | What it does                                            |
| ------------------------ | ------------------------------ | ------------------------------------------------------- |
| `ctrl+^`                 | `ctrl+^`, `ctrl+6`, `ctrl+b ^` | Back to the workspace you were in before; toggles.      |
| `]b` / `[b`              | `]w` / `[w`                    | Next / previous workspace, as `ctrl+b )` / `(`.         |
| `:b name`, `:b 2`, `:b#` | `:ws name`, `:ws 2`, `:ws #`   | Go to a workspace by name, number, or the previous one. |
| `:bn` / `:bp`            | `:wn` / `:wp`                  | Next / previous workspace.                              |
| `:bd [name]`             | `:wd [name]`                   | Close this (or the named) workspace; asks `y/N`.        |
| `:badd name`             | `:wa name`                     | New workspace; you switch to it.                        |
| `:ls`                    | `:workspaces`, `ctrl+b w`      | The workspace picker.                                   |

- In Vimma, `:b` and `:ls` themselves open [tab search](#tab-search-and-tab-rename), not a
  workspace: `:b work` searches your tabs for `work`.
- `Tab` after `:ws `, `:wd ` or `:wsmove ` completes workspace names.
- `]w` and `[w` are normal-mode keys; `]` then waits for the next key, as `g` does.

#### The previous workspace

`ctrl+^` goes to the workspace this window showed before the current one, however you left it: a
key, a command, the picker, or selecting one of its tabs. Pressing it again goes back, so two
presses toggle between two workspaces, as an alternate buffer does.

- Each window has its own previous workspace.
- It is saved with the window's session: a restart or "Restore previous session" brings it back.
- A window that has shown only one workspace says `no previous workspace in this window`.
- Closing the previous workspace forgets it.

| Keys                        | Where they work                                   |
| --------------------------- | ------------------------------------------------- |
| `ctrl+^`, `ctrl+6`          | Normal mode; in a text field they are the page's. |
| `ctrl+b ^`, `ctrl+b ctrl+6` | Every mode, insert mode too.                      |

#### The caret on dead-key layouts

On Finnish, German, French and other layouts `^` is a dead key: it waits for the next key to put
an accent on. GTK then reports the key as `Dead`, not `^` (with or without `ctrl`), so `ctrl+^`
and `ctrl+b ^` never arrive.

Use `ctrl+6` and `ctrl+b ctrl+6` there, as users of modal editors on those layouts already do.

`]` and `[` are `AltGr+9` / `AltGr+8` on a Finnish keyboard; `]w` and `[w` match them
([Keyboard layouts](#keyboard-layouts)).

#### Changing the workspace keys

Every one of these keys can be changed in `config.toml`. The `ctrl+b ?` overlay shows the keys
you have.

| Table            | Names                                                    |
| ---------------- | -------------------------------------------------------- |
| `[keys]`         | `last_workspace`, `next_workspace`, `previous_workspace` |
| `[modal.normal]` | `"<C-^>"`, `"<C-6>"`, `"]w"`, `"[w"`                     |

### Managing workspaces

Make, rename and close workspaces, and move tabs between them, with a key or a command.

| Keys             | Command                          | What it does                                                        |
| ---------------- | -------------------------------- | ------------------------------------------------------------------- |
| `ctrl+b shift+n` | `:wsnew shop`, `:wa shop`        | New workspace, with a container of its own; you switch to it.       |
| `ctrl+b shift+w` | `:wsrename market`               | Rename the current workspace (and its container).                   |
| `ctrl+b shift+d` | `:wsdelete [shop]`, `:wd [shop]` | Close the current (or the named) workspace, after a `y/N` question. |
|                  | `:wsmove work` / `:wsmove 2`     | Move the current tab to another workspace, by name or number.       |
| `ctrl+b shift+p` | `:private`, `:priv`              | Go to the [private workspace](#private-workspace); again goes back. |
|                  | `:private close`                 | Close the private workspace and discard its data, after `y/N`.      |
| `ctrl+b t`       | `:tmp pane`; `:tmp` for a tab    | A pane in a new [temporary container](#temporary-containers).       |

The keys open the command line with the command typed for you, so you only add the name and
press `Enter`.

**To rename a workspace:**

1. Press `ctrl+b shift+w`. The command line opens with `:wsrename` and the current name.
2. Edit the name and press `Enter`. The workspace's container is renamed with it.

A workspace from `[workspaces]` in `config.toml` is renamed in `config.toml` instead.

**To move a tab to another workspace:**

Run `:wsmove work` or `:wsmove 2`, with the workspace's name or number. `m` in the
[workspace picker](#workspace-picker) or the [side panel](#side-panel) does the same. You stay in
the workspace you were in.

Moving reopens the tab in the other workspace's container, as Firefox's "Reopen in Container"
does: the page is loaded again, signed in as that workspace.

| Comes along                     | Does not                                                                            |
| ------------------------------- | ----------------------------------------------------------------------------------- |
| Its address, its name, its mute | Back/forward history, what you typed into forms, scroll position, a form submission |

A tab in a split leaves the split first.

#### Making a workspace

1. Press `ctrl+b shift+n`. The command line opens with `:wsnew ` typed.
2. Type a name and press `Enter`.

You switch to the new workspace, which has a container of its own.

- **Without a name.** Press `Enter` on the empty `:wsnew `, or run `:wsnew` alone, and the new
  workspace is named `ws-1`, `ws-2` and so on (the first number free). It is a workspace like any
  other: give it a name later with `ctrl+b shift+w`.
- **With a single key.** Bind `new_workspace_unnamed` under `[keys]` in `config.toml`.
- **Not only digits.** A workspace name cannot be only digits: in `:wsmove 2` and `:workspace 2` a
  number means the workspace's place in workspace order.
- **A `config.toml` exception.** `[workspaces]` can still name one `2`. Then `2` means that
  workspace, by name, and the workspace at place 2 is reached by its name.

#### Closing a workspace

1. Press `ctrl+b shift+d`, or run `:wsdelete shop` to close a workspace you are not in.
2. Answer the question at the foot of the window: `y` closes, any other key (`n`, `Esc`, `Enter`)
   keeps it.

Closing a workspace you made **deletes its container, and with it its cookies, logins and site
data**; the question says so.

- **A workspace from `[workspaces]`** in `config.toml` cannot be deleted while it is listed
  there: closing it closes its tabs only, and it keeps its logins.
- **The last workspace** cannot be closed.
- **A change before your `y`.** If the workspace changes between the question and your `y` (say
  `config.toml` was reloaded), nothing is closed.
- **A container you renamed in Firefox's Settings.** Its tabs and site data are kept, and the
  status bar says so.
- **Bookmarks.** When the workspace has bookmarks, a second question asks what becomes of them
  ([Bookmarks](#bookmarks)).

#### When a container is missing or turned off

A workspace needs its container. When the container is gone, Vimma replaces it and tells you in
the status bar.

- **Deleted outside Vimma** (Firefox's Settings → Containers, or an extension): the container is
  replaced at once by a new, empty one. The workspace stays, its new tabs open in the new
  container, and the status bar says so.
- **What is lost.** Its cookies and logins went with the old container, so its sites need a new
  sign-in. Tabs an extension left open in the deleted container stay in the workspace, marked
  `foreign`.
- **Gone at startup** (deleted while Vimma was closed, or its id taken by another container): it
  is replaced by a new, empty one, and the status bar shows a lasting error naming the workspace
  until the next start. Its sites need a new sign-in.
- **Containers turned off** at startup (`privacy.userContext.enabled` = `false` in
  `about:config`): the status bar shows a lasting error, and Vimma runs without workspaces. Tabs
  open as in Firefox, without containers, until you set it back to `true` and restart. Vimma does
  not turn it back on for you.

### Workspace picker

`ctrl+b w` lists the window's workspaces over the page, in workspace order, so you switch by
sight or by name.

| Key               | What it does                                                 |
| ----------------- | ------------------------------------------------------------ |
| `j` / `k`, arrows | Move down / up.                                              |
| `/`               | Search: type to filter by name; `Esc` goes back to `j`/`k`.  |
| `Enter`           | Switch to the selected workspace.                            |
| `m`               | Move the current tab to the selected workspace (asks first). |
| `Esc` / `q`       | Close the picker.                                            |

To create, rename or close a workspace, use `ctrl+b shift+n`, `shift+w` and `shift+d`.

| Row         | What it shows                                                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A workspace | Its number, its name and how many tabs it has here. The one you are in says `current` and is selected.                                                       |
| `◇ agent`   | The [agent workspace](#agent-workspace), the last normal row, with its number and tab count.                                                                 |
| `◆ private` | The [private workspace](#private-workspace), the last row: its tab count, or `new` while it is not open. It shows a count only, never a title or an address. |

**To move the current tab:**

1. On the tab you want to move, press `ctrl+b w`.
2. Select the workspace and press `m`.
3. Answer `Move this tab to "work"? … y/N` at the foot of the window: `y` moves it, any other key
   keeps it.

The question is there because a moved tab is reopened and loses its back/forward history and
form data ([Managing workspaces](#managing-workspaces)).

- **A change before your `y`.** If the tab or the workspace changes (another tab selected, the
  workspace renamed or closed), nothing is moved.
- **The workspace the tab is already in.** `m` says so and asks nothing.
- **To the private workspace.** `m` on the private row reopens the tab there, after
  `Reopen this tab in the private workspace? … y/N`. The page is already in your normal history,
  so nothing new is recorded; it is Firefox's "Open Link in New Private Window" as a move.
- **Out of the private workspace.** A private tab never moves out: `m` on a normal row from the
  private workspace, and `:wsmove` there, say `a private tab cannot leave the private workspace`.
- **To the agent workspace.** `m` on its row asks
  `Move this tab to "agent"? Agents you allow can read it there. It is reopened with the agent's cookies; … y/N`.

### Closing the last tab

When you close the last tab of a window while other workspaces still hold tabs, the workspace
picker opens over a new tab, headed `last tab closed`. You go on where your other work is in one
key.

The picker lists, in this order:

1. the window's workspaces that have tabs, with the first one selected;
2. `◆ private`, when private tabs are open and this is your only window;
3. `quit Vimma`, or `close this window` when another window is open.

| Key                     | What it does                                                                     |
| ----------------------- | -------------------------------------------------------------------------------- |
| `Enter` on a workspace  | Switches there and closes the new tab, leaving the closed tab's workspace empty. |
| `Enter` on `quit Vimma` | Quits.                                                                           |
| `Esc` / `q`             | Keeps the new tab, and never quits.                                              |

- **Nothing else open anywhere.** Closing the last tab quits Vimma.
- **A window that is not the last one.** Closing its last tab closes only that window, which
  `ctrl+shift+n` reopens with its workspaces.
- **Which keys.** This applies to the close keys: `x`, `ctrl+b shift+x`, `ctrl+F4`, `ctrl+b !`,
  `ctrl+b x` and `:q` on a tab with one pane, and `x` in the side panel.
- **A quit is Firefox's own quit.** The next start brings back every other workspace with its tabs
  and pane layouts, and the closed tab is in `ctrl+shift+t`.
- **Private tabs cannot come back**, so a quit that would discard them asks first:
  `quit Vimma? 2 private tabs are discarded y/N`.
- **In the private workspace**, closing its last tab closes the private workspace and returns you
  to your normal window.

**Another behaviour.** `[tabs] close_last` in `config.toml` chooses what closing a window's last
tab does:

| Value       | Closing a window's last tab                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------ |
| `"picker"`  | The default, as above.                                                                                             |
| `"new_tab"` | Opens a new tab in the workspace, as Firefox does with `browser.tabs.closeWindowWithLastTab` off.                  |
| `"ask"`     | Quits, after `quit Vimma? 14 tabs in 3 other workspaces come back at the next start y/N` when other tabs are open. |
| `"quit"`    | Quits without a question (private tabs are still asked about).                                                     |
| `"keep"`    | Refuses: the page stays, and the command line says `last tab: not closed`.                                         |

In a window that is not the last one, a value that would quit closes only that window. `"ask"`
first asks `close this window? … y/N` when the window holds other workspaces' tabs.

### Side panel

The side panel lists the tabs of the workspace you are in, down the left of the window. Go to a
tab, close it, move it or show several side by side, with a few keys and without the mouse.

`ctrl+b b` or `:sidebar` opens it. It is closed when Vimma starts and stays out of your way until
you ask for it.

| Key                     | What it does                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------- |
| `j` / `k`, `↓` / `↑`    | Move the highlight down / up. With a count, that many rows: `4j`, `3k`.                     |
| `gg` / `G`              | Go to the first / last row. `12G` goes to row 12 (the last row when there are fewer).       |
| `ctrl+d` / `ctrl+u`     | Move half the rows shown down / up; with a count, that many rows.                           |
| `Enter`                 | Go to the highlighted tab and close the panel.                                              |
| `4 Enter`               | Go to row 4's tab and close the panel. Any number works, past 9 too.                        |
| `space`                 | Mark the highlighted tab, or unmark it ([Showing tabs together](#showing-tabs-together)).   |
| `V`                     | Start a range: `j` / `k` stretch it, and `V` or `space` marks every row in it.              |
| `x`                     | Close the highlighted tab.                                                                  |
| `m`                     | Move the highlighted tab to another workspace ([below](#moving-a-tab-from-the-side-panel)). |
| `z`                     | Put the highlighted tab to sleep, or the marked tabs ([Sleeping tabs](#sleeping-tabs)).     |
| `ctrl+shift+t`          | Reopen the last closed tab, as in Firefox.                                                  |
| `ctrl+b )` / `ctrl+b (` | Switch workspace; the panel stays open and lists that one.                                  |
| `I`                     | Close the panel and focus the address bar.                                                  |
| `Esc`                   | End a range; else clear the marks; else close the panel, and the page has the keys again.   |
| `ctrl+b b`              | Close the panel.                                                                            |

- **`Enter` with marks** shows the marked tabs together
  ([Showing tabs together](#showing-tabs-together)). With a split, it applies your changes to the
  split ([Changing or ending a split](#changing-or-ending-a-split)).
- **`4 Enter` with no row 4** says `no tab 4 in work`.
- **`x` keeps the panel open.** The highlight moves to the next row, so `x x x` closes three
  tabs.
- **`m` asks first.** The workspace picker opens, and `Enter` (or `m`) on a workspace asks before
  it moves the tab.
- **`z` keeps the panel open too**, and the rows of the sleeping tabs turn muted.
- **Switching workspace** drops the marks you made.
- **`Esc` with a split** puts the split's marks back instead of clearing them.

Every key here can be changed ([The side panel's keys in config.toml](#the-side-panels-keys-in-configtoml)).

#### The head and rows of the side panel

The head shows the workspace you are in (`● 2:work`, in the workspace's colour) and the ones
`ctrl+b (` and `ctrl+b )` go to. Below it are the workspace's tabs, numbered, each with its name
(or title) and its site.

| In a row                          | What it means                             |
| --------------------------------- | ----------------------------------------- |
| Highlight, with a coloured number | The tab you are on.                       |
| `♪`                               | The tab is playing sound.                 |
| `foreign`                         | The tab is from another container.        |
| Number and title in a colour      | The tab has a [tab colour](#tab-colours). |

- A tab colour is drawn on the highlighted row too.
- A tab you open while the panel is open shows up in the list.
- The panel follows the theme as the status bar does, and recolours the moment the theme
  changes. Its scrollbar follows too: the theme's muted colour on the panel's background.

#### Keys while the side panel is open

While the panel is open, every plain key is the panel's and never reaches the page. `ctrl+b`
keys and `:` commands still work.

Some actions close the panel, so that what you type next goes where you expect:

- **A new tab** (`ctrl+t`, `ctrl+b c` or the `+` button) closes it, and you type in the new
  tab's address bar.
- **A click into the address bar** closes it too.
- **A click into the page** closes it, so what you type goes to the field you clicked.

The bookmarks panel closes in the same three cases.

#### Counts in the side panel

Digits are a count. Type `4` and the status bar shows it while the panel waits for `j`, `k`, `G`,
`ctrl+d`, `ctrl+u` or `Enter`.

- Moves stop at the first and the last row.
- A count before any other key is dropped and the key acts once: `3x` closes one tab, not three.
- To reach a tab without the panel, `alt+4` (`cmd+4` on macOS) and `4gt` still work.
- In the bookmarks panel `x` does nothing; `d` deletes a bookmark there.

#### Row numbers in the side panel

Each row shows its number, the one `4 Enter` and `4G` go to. To see how far each row is from the
highlight instead, set `numbers` in [config.toml](#configtoml):

```toml
[panel]
numbers = "relative"  # "absolute" (the default), "relative" or "hybrid"
```

| `numbers`    | The highlighted row shows | The other rows show                     |
| ------------ | ------------------------- | --------------------------------------- |
| `"absolute"` | Its own number.           | Their own numbers.                      |
| `"relative"` | `0`                       | How many `j` or `k` presses reach them. |
| `"hybrid"`   | Its own number.           | How many `j` or `k` presses reach them. |

With relative numbers, the row showing `3` is `3j` (or `3k`) away. The bookmarks panel follows
the same setting ([Bookmarks](#bookmarks)).

#### Pinned tabs in the side panel

A window with workspaces has no pinned tabs: they are unpinned at once
([Pinned tabs](#pinned-tabs)).

A private window keeps its pinned tabs, and the panel lists them. Three keys refuse a pinned
row:

| Key     | What the panel says                          |
| ------- | -------------------------------------------- |
| `x`     | `pinned tab: unpin it to close it`           |
| `m`     | `pinned tab: unpin it to move it`            |
| `space` | `pinned tab: unpin it to show it in a split` |

#### The side panel's keys in config.toml

- **The panel's own keys** are under `[modal.panel]` in `config.toml`.
- **The keys that open it** are `[keys] toggle_sidebar`.
- **A `<leader>` binding** you add there closes the panel too:
  `toggle_sidebar = ["prefix+b", "<leader>n"]`.

#### Closing the shown tab from the side panel

`x` closes the highlighted tab. To close the tab the window shows instead, wherever the highlight
is, bind `panel_close_active_tab`. It has no default key.

- The panel stays open and the highlight stays on its row. On the closed tab's own row it moves
  to the next one, as with `x`.
- Outside the side panel, the action closes the shown tab as `ctrl+b shift+x` does.

Bound together with a text-field binding, `ctrl+w` closes the shown tab while you type and while
the panel is open, and stays the pane key in normal mode:

```toml
[modal.insert]
"<C-w>" = "tab.close"

[modal.panel]
"<C-w>" = "panel.close_active_tab"
```

Firefox's own `ctrl+w`, given back with `[firefox] enable`, does nothing while the side panel is
open. The panel takes every key, as the help overlay does, so nothing reaches the tab behind it.

#### Moving a tab from the side panel

`m` moves the highlighted tab to another workspace. It need not be the tab you are on: a tab in
the background, even one not loaded since a restart, moves without being selected first.

1. Press `m` on the tab's row. The panel closes and the workspace picker opens with the tab's
   title in its heading (`Move "Docs" to`).
2. Choose a workspace with `j` / `k` or `/`, and pick it with `Enter` or `m`.
3. Answer `y` to `Move this tab to "work"? … y/N`. It is the question the picker's own `m` asks,
   because the tab is reopened there without its back/forward history.

You stay in the workspace you are in, on the tab you were on.

- **`Esc` in the picker** moves nothing.
- **If the tab closes before your `y`**, nothing is moved.
- **On the tab's own workspace**, `m` says so and asks nothing.
- **In the bookmarks panel**, `m` moves a bookmark to a folder instead.

#### Showing tabs together

Mark the tabs you want side by side, then press `Enter`: they become the panes of this
workspace, replacing its split, and the panel closes.

Say you want your editor, the docs and a preview at once:

1. `ctrl+b b` opens the panel.
2. `space` on each of the three rows, with `j` / `k` between them.
3. `Enter`.

No page reloads: each keeps its scroll, what you typed and its history. Tabs that were in the old
split and are not marked leave it and stay open as ordinary tabs.

- **Order.** The panes take the panel's order (the tab order), whatever order you marked them
  in.
- **Focus.** The highlighted row has focus if it is marked, otherwise the first marked one.
- **Rows move together.** Firefox keeps a split's tabs next to each other in the tab order, and
  Vimma keeps them in the order of their panes on screen. After a split, the rows you used sit
  together in that order.
- **Layout.** The panes are arranged with this workspace's layout: the preset you last picked
  with `ctrl+b space` or `:layout` when its split has one, otherwise `[panes] layout`:
  - With `"dwindle"` (the default), two tabs sit side by side, three make `a | b / c`, four the
    spiral.
  - With `"manual"`, they sit in a row.
  - A main-* preset makes the focused tab the big pane.

##### Marking rows

- **`space`** marks the highlighted row and leaves the highlight on it. `space` on a marked row
  unmarks it. Move to the next row you want with `j` or `k`, above or below.
- **`V`** starts a range of whole rows. `j` / `k` stretch it, and `V` or `space` marks the rows
  in it. `Enter` marks them and goes on.
- **A marked row** has a `●` before its number and a green bar on its edge. A row in an open
  range shows `│`.
- **The count.** Below the head the panel says `3 marked`, or `range: 2 · 3 marked`.
- **A pinned row** cannot be marked.

##### Limits and keys for marks

- **One mark, no split.** Without a split, one mark is just `Enter` on that row.
- **Too many marks.** With more marks than `[panes] max` (8 by default), the panel says
  `Show together: at most 8 panes` and changes nothing. It stays open with your marks, so you
  can drop some.
- **Keys.** Rebind them under `[modal.panel]` with the actions `panel_mark` and `panel_visual`,
  e.g. `m = "panel_mark"`.
- **With a leader binding.** If you give the leader (`space`) a binding, `space` in the panel
  waits `timeout_ms` for the rest of it before it marks.

#### Changing or ending a split

When the workspace has a split, the panel opens with its panes' tabs already marked, so you see
which tabs they are. The head says `split: 3 panes`. Change the marks as in
[Showing tabs together](#showing-tabs-together) and press `Enter`.

| To                  | Do this                                | The head says            |
| ------------------- | -------------------------------------- | ------------------------ |
| Take a pane out     | `space` on its row                     | `split: 3 → 2`           |
| End the split       | Unmark down to one pane, or every pane | `split: 3 → 1 (unsplit)` |
| Add a tab as a pane | `space` on its row                     |                          |

No page reloads.

- **A pane you take out** stays open, as an ordinary tab right after the split in the tab order.
  Its row shows a dim `○` until you press `Enter`. The other panes keep their places and sizes,
  as after `ctrl+b x`.
- **Unmarked down to one**, that tab is shown alone. With the highlight on a pane you just
  unmarked, that one is shown instead.
- **Every pane unmarked**, the split ends too and the highlighted tab is shown.
- **A tab you add** joins as a pane, and the panes are then arranged afresh in the workspace's
  layout, as in [Showing tabs together](#showing-tabs-together). `[panes] max` still applies.
- **Both at once.** You can unmark one pane and mark another tab before one `Enter`.
- **Another workspace.** `ctrl+b )` / `ctrl+b (` with the panel open list the other workspace
  with its own split marked.

##### Where Enter goes after a change

After the split has changed, `Enter` goes to the highlighted row:

| The highlighted row is     | What shows                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------- |
| A tab in the split         | The split, with that pane focused.                                                    |
| The pane you just unmarked | That tab alone; the rest stay a hidden split.                                         |
| Any other row              | The split, focused on the pane you were in if you kept it, else the first marked one. |

An example of the second row: with three panes, `space` on C, `k` back to C and `Enter`, C fills
the window while A and B wait.

##### When nothing changed

With the marks as they were, `Enter` just goes to the highlighted tab:

- **A pane's tab** shows the split, focused there.
- **Any other tab** shows alone, and the split waits hidden
  ([Picking a tab during a split](#picking-a-tab-during-a-split)).

One `Esc` closes the panel. After a change, the first `Esc` puts the split's marks back and the
second closes.

##### A hidden split in the side panel

A hidden split is listed with its label, but its tabs are not marked: on a tab shown alone, the
marks start a new split ([Several splits](#several-splits)).

- The head says `split: 2 panes (hidden)`, or `3 splits (none shown)` with several.
- To change a hidden split, show it first: `]s`, `ctrl+b shift+s` or any of its tabs.

### Routing: which workspace a link opens in

Routing rules send a link that another program opens to the workspace you choose, by its site or
by the app that opened it. A work link from your chat app opens in `work`, signed in, without a
key from you.

What you open inside Vimma stays in the workspace you are in.

The rules are `[[routes]]` tables in `config.toml`, or in a `routes.toml` beside it
([Routes in a file](#routes-in-a-file)). Each rule names a `workspace` (the link opens in its
container) and what it matches. The first rule that matches, top to bottom, wins.

```toml
[[routes]]
domain = "github.com"         # github.com and its subdomains (gist.github.com), any port
workspace = "work"

[[routes]]
domain = "*.corp.example"     # only subdomains: jira.corp.example, not corp.example
workspace = "work"

[[routes]]
app = "slack"                 # every link Slack opens
workspace = "work"

[[routes]]
app = "discord"
domain = "youtube.com"        # both must match: YouTube links from Discord
workspace = "personal"

[[routes]]
url = "file:///home/me/notes/"  # a URL prefix: the way to route file:, about: and the like
workspace = "notes"
```

| Key         | What it matches                                                                     |
| ----------- | ----------------------------------------------------------------------------------- |
| `domain`    | A site and its subdomains; `*.` before it for the subdomains only.                  |
| `app`       | A program that opened the link ([Routing by application](#routing-by-application)). |
| `url`       | Addresses that start with it.                                                       |
| `workspace` | Where the link opens. Every rule has one.                                           |

A rule with both `app` and `domain` matches only when both do.

#### What a routing rule matches

- **`domain`** matches `http` and `https` pages only, whatever the port.
- **Whole labels.** `github.com` matches `gist.github.com`, not `notgithub.com`.
- **Unicode names** work written either way: `bücher.example` or `xn--bcher-kva.example`.
- **An IP address** matches only itself.
- **`app`** is the name of a program that opened the link, as `vimma-open` sees it, or on macOS
  an app's bundle identifier ([Application names on macOS](#application-names-on-macos)). It
  can be up to 64 characters long.
- **`url`** is a prefix of the whole address. It is the way to route `file:`, `about:` and the
  like.

#### Which routing rule wins

Order is the precedence, so put the rule that matters most first. With `app = "slack"` above
`domain = "youtube.com"`, a YouTube link from Slack goes to `work`.

- **Several `app` rules.** Among the `app` rules above the first matching rule without `app`,
  the one naming the program nearest the link wins, whatever their order. A link from a herdr
  pane in Ghostty matches `app = "herdr"` before `app = "ghostty"`.
- **An `app` rule below a matching rule without `app`** never applies to that link.
- **A workspace that does not exist.** A rule naming one is skipped, and the next rule applies.
  `:route` says so.
- **The agent workspace.** A rule naming it does nothing: a link from another app passes over it
  to the next rule. No tab is ever routed into the agent workspace, and neither the status bar's
  hint nor `:route move` offers it.

#### Links that no rule matches

Links from other programs that no rule matches open where `[routing] default_workspace` says,
when you set it:

```toml
[routing]
default_workspace = "work"   # links from other programs that no rule matches
```

- **Left out**, they open in the workspace Firefox guesses from your open tabs, else in the
  window's.
- **It never applies** to what you type or open in Vimma, and never to the agent workspace.
- **Choose a workspace without privileged sign-ins.** Every program's links can land there,
  including an AI agent's.

#### Where routing rules apply

Rules apply to links that come from outside the browser:

- a link another app opens (Slack, a terminal, your mail);
- `vimma <url>` run from a shell;
- Vimma started from a link;
- such a link opened in a new window.

Opened in front, the tab takes you to its workspace. Opened in the background, it waits there and
the status bar says `opened in "work"`.

Private windows are never routed.

#### What routing leaves where it is

Anything you open inside Vimma stays in the workspace you are in. Opening a site from a workspace
is your choice of workspace, so a rule never takes you out of it, and the status bar does not
suggest moving it. That covers:

- an address you type in the address bar or with `:open` / `:tabnew`;
- a bookmark, history and the start page;
- `p` / `P`;
- a new window (`ctrl+n`).

The one exception is [`:drop`](#a-key-for-a-site). A key bound to a site is pressed from
anywhere, so the tab it opens when none shows the site follows the rules, as a link from another
program does. `app` rules and `default_workspace` do not apply to it.

A container you chose yourself ("Open Link in New Container Tab") is kept.

##### Links and redirects a page opens

Two kinds of page you did not choose stay where they are as well:

- **A link a page opens** (a click, middle-click, `gF` hints, `target=_blank`, a pop-up) stays in
  that page's workspace. A page could otherwise open any site with another workspace's logins.
- **A page that navigates in its own tab** (a redirect, a sign-in bounce) is never moved. Moving
  reopens the page and would break the load.

For these two, the status bar says `github.com goes to "work" (route 1): :route move` when the
rule names another workspace, once per tab and site.

`:route move` moves any tab to the workspace its rule names when you ask. The tab loses its
back/forward history, as in any move.

#### Routing by application

An `app` rule routes by the program that opened the link. Vimma's packages install `vimma-open`
and make it the desktop entry's command. When Slack, Discord, a terminal or an editor opens a
link, `vimma-open` looks up which programs asked and tells Vimma.

- **How it looks them up.** Through `/proc`, skipping openers such as `xdg-open` and `gio`.
- **Up to eight names.** A link carries up to eight program names, nearest first, shells
  included. `az login` run in a herdr pane in Ghostty carries
  `python3, zsh, herdr, zsh, ghostty`.
- **Which one to name.** A rule can name whichever of them stands for the role, and the rule
  naming the nearest one wins.
- **On Linux**, app rules need `vimma-open` ([limits.md](limits.md#workspaces-by-design)). On
  macOS it is for command-line tools
  ([Command-line tools and `BROWSER`](#command-line-tools-and-browser)).

##### Finding out what an app is called

- **about:vimma's Routing section** (`:route`) shows the names the last link from another app
  carried and the rule it matched, never its address.
- **A shadowed rule.** The same section marks a rule that an earlier rule always wins against as
  `shadowed by rule N`.
- **From the app itself.** Run `vimma-open https://example.com` from it, or look at its process
  name (`ps -o comm`), lower-cased.

##### Programs that carry no names

Some links arrive without program names:

- apps in Flatpak, which go through the desktop portal, as Ghostty's own link clicks do;
- apps started through systemd (`uwsm app`);
- links opened after the asking program has exited.

Only `domain` and `url` rules apply to them, then `[routing] default_workspace`.

##### Naming a program yourself

`vimma-open --from <name> <url>` names the program itself, for a script or a systemd unit started
outside any terminal:

```sh
vimma-open --from backup https://example.com
```

It names a program, never a workspace: `config.toml` still decides.

#### Application names on macOS

On macOS, a link an app opens (a cmd-click in Ghostty, a link in Slack, Teams or your mail)
carries that app's bundle identifier and the name of its program, lower-cased:
`com.mitchellh.ghostty, ghostty`. A rule can name either (`app = "com.microsoft.teams2"`).

- **Both are declared by the app itself**, so another app on your Mac can claim them. For a
  workspace that holds privileged sign-ins, pair `app` with `domain`: an app that only claims a
  name then opens nothing but the sign-in host there.
- **An app in Apple's sandbox**, as App Store apps are, carries only its bundle identifier.
- **No names at all.** A link a command-line tool opens itself with `open` or `osascript`
  carries no names, and neither does a page handed over from another device (Handoff). Set
  `BROWSER` for command-line tools, as the next section shows.

#### Command-line tools and `BROWSER`

Command-line tools (the Azure CLI, `gh`, anything written in Python) open links through the
`BROWSER` variable. Set it in your shell's startup file, and their links are routed by the
terminal and multiplexer they run in:

```sh
# ~/.zshrc (or ~/.bashrc; in config.fish: set -gx BROWSER vimma-open)
export BROWSER=vimma-open
```

`vimma-open` returns at once, so the tool never waits for the browser, and a Vimma it starts does
not close with the terminal.

##### `vimma-open` on macOS

`vimma-open` is inside the app, at `Vimma.app/Contents/Resources/vimma-open`.

- **With the Homebrew cask**, it is on your `PATH`, so the line above works as it is.
- **Installed from the `.dmg`**, give its full path instead:

  ```sh
  export BROWSER=/Applications/Vimma.app/Contents/Resources/vimma-open
  ```

- **How it finds the names.** It asks `ps` for the name of each program in turn.
- **Handing over the link.** When Vimma is running, it hands the link to it. When Vimma is not,
  it has macOS start Vimma (as `open -a` does), so Vimma does not become a child of the terminal.
- **Python's name.** A Python from python.org or Homebrew runs as `Python`, so `az login` in
  Ghostty carries `python, zsh, ghostty` on a Mac.

##### A sign-in from a terminal, as an example

```toml
[[routes]]
app = "herdr"
domain = "login.microsoftonline.com"
workspace = "admin"

[[routes]]
app = "ghostty"
domain = "login.microsoftonline.com"
workspace = "admin"

[[routes]]
domain = "login.microsoftonline.com"
workspace = "work"
```

With these rules, `az login` in Ghostty, or in herdr inside Ghostty, opens its sign-in page in
`admin`. The same sign-in link from any other app opens in `work`.

##### Terminal multiplexers

Inside tmux, zellij or a herdr session you have detached and attached again, the pane's processes
run under the multiplexer's server, not under the terminal. The names end at `tmux`, `zellij` or
`herdr`.

- Write a rule for the multiplexer, as the `herdr` rule above does. A rule for the terminal
  behind it does not match.
- Vimma never asks the multiplexer which terminal is attached.

#### Agent tools and routing

Every program you run in a terminal carries the terminal's names, an AI agent's command-line
tool included.

- **Route agent tools by name** (`app = "claude"`, `app = "codex"`) to the agent workspace. That
  tool's links then never match an `app` rule at all, so an agent cannot reach a workspace you
  route your terminal's sign-ins to.
- **Pair `app` with `domain`** for a workspace that holds privileged sign-ins, as in the example
  above. A program that only claims a name then opens nothing but the sign-in host there.

#### The `:route` commands

| Command                         | What it does                                                         |
| ------------------------------- | -------------------------------------------------------------------- |
| `:route`                        | Opens `about:vimma`'s Routing section.                               |
| `:route add`, `:route add work` | Adds a `domain` rule for this site, for this or the named workspace. |
| `:route move`                   | Moves this tab to the workspace its rule names.                      |

- **The Routing section** shows every rule in force, its file and line, and which one matches the
  tab you were on.
- **`:route add`** writes the site's host without `www.`, at the end of the routes file. The
  routes file is `routes.toml` when it exists, otherwise `config.toml`.
- **It only ever appends**, and never creates `routes.toml`.
- **What it refuses:** a site an earlier rule already routes (it names the rule), a routes file
  that has errors, and a file changed while it was writing.
- **A file that cannot be written** (a `config.toml` linked into a read-only store, for example):
  it says so and shows the lines to add by hand.

#### Routes in a file

Keep your rules in `routes.toml`, beside `config.toml` (`~/.config/vimma/routes.toml`), and you
can publish or share `config.toml` while the routes stay private: in `.gitignore`, or in a
private repository.

The rules say which sites you sign in to for work and which programs you run. They also grow
with every `:route add`, while the rest of `config.toml` changes rarely.

- **What it holds.** `[[routes]]` tables and, optionally, `[routing] default_workspace`, written
  and checked exactly as in `config.toml`. Any other key is an error.
- **When it exists, it is the routes file.** Its rules and `[routing]` replace `config.toml`'s as
  a whole. Rules or a `default_workspace` left in `config.toml` are ignored, and the status bar
  says so at their first line. `:route add` then appends to `routes.toml`.
- **Deleting it** makes `config.toml` the routes file again at the next check. A `git checkout`
  that removes it for a moment can apply `config.toml`'s rules until it is back.
- **Trust.** A `routes.toml` you pull from a repository decides which workspace, and so which
  logins, a site opens with, just as a pulled `config.toml` does. Pull it only from a repository
  you control.

##### Moving your rules to routes.toml

1. Create `routes.toml` beside `config.toml`: `touch` it, then `chmod 600` it.
2. Cut the `[[routes]]` tables and the `[routing]` table out of `config.toml` and paste them
   into it, in the same order.
3. Save both. The status bar names anything left behind in `config.toml`.

To go back, move them into `config.toml` again and delete `routes.toml`.

##### When edits to routes.toml apply

- **Within two seconds**, as `config.toml`'s do. `:source` reads it at once.
- **A `routes.toml` with an error** keeps the last rules that read well, while the rest of
  `config.toml` applies. The status bar shows `routes.toml:<line>: …`.
- **What is read.** Only a regular file (or a link to one) of up to 1 MiB.

### Temporary containers

A temporary container is a throwaway session in a tab: cookies and site storage of its own,
inside the workspace you are in. The container is deleted with everything a site stored in it
when its last tab closes.

Use one to look at a site signed out, or signed in as a second account, beside your normal tabs,
in the same split if you like.

| Keys       | Command                      | What it does                                                                 |
| ---------- | ---------------------------- | ---------------------------------------------------------------------------- |
| `ctrl+b t` | `:tmp pane`                  | A new pane in a new temporary container, placed as `ctrl+b enter` places it. |
|            | `:tmp`, `:temporary`         | A new tab in a new temporary container, in this workspace.                   |
|            | `:tmp <url or search>`       | That page in a new temporary container.                                      |
|            | `:tmp vsplit` / `:tmp split` | Split the pane right / down, with the new pane in a new temporary container. |

`ctrl+b t` puts the temporary session beside the page you are signed in to. Like `ctrl+b enter`,
it splits the focused pane along its longer side, also from a tab shown alone.

- With `[panes] layout = "manual"` it splits to the right.
- When `[panes] max` is reached, it says so.

#### What a temporary container leaves on disk

A temporary container is not private browsing. While it is open, its cookies, storage and cache
are on disk like any container's. For nothing on disk, use the
[private workspace](#private-workspace).

| Deleted when its last tab closes | Kept after it closes             |
| -------------------------------- | -------------------------------- |
| Cookies                          | Form history                     |
| Site storage                     | Passwords you choose to save     |
| Cache                            | Bookmarks you add                |
|                                  | Downloads and the downloads list |
|                                  | HSTS entries                     |

The pages you visit in it stay out of history and the address bar's suggestions.

#### What belongs to a temporary container

- **Each `ctrl+b t` or `:tmp` makes a new container.** Two temporary tabs do not share cookies,
  so two `ctrl+b t` give you two separate sign-ins side by side.
- **Pop-ups join it.** A tab or pop-up the page opens (a link that opens a new tab, a sign-in
  window, `F`, a middle click) is in the same temporary container, so a sign-in pop-up works.
- **A tab you open yourself** (`ctrl+t`, `ctrl+b c`, `t`, `:tabnew`, `P`) is the workspace's.
- **Links from other apps** never open in a temporary container.

#### How a temporary tab is marked

| Where                        | What it shows                  |
| ---------------------------- | ------------------------------ |
| The tab line, the side panel | `tmp1`, `tmp2` beside the tab  |
| The status bar               | `◇ tmp1` on a temporary tab    |
| The workspace picker         | `2 temporary` in the tab count |
| `vimma-ctl state`            | `"temporary": true` on the tab |

The numbers tell two temporary containers in one split apart.

#### When a temporary container ends

Closing its last tab deletes the container with its cookies, storage and cache at once.

- `ctrl+shift+t` cannot bring its tabs back.
- A temporary container is never restored at the next start.
- One left behind by a crash is deleted at the next start.

#### Where temporary containers are refused

- **Moving to another workspace.** A temporary tab stays in its workspace: `:wsmove`, the
  picker's `m` and the side panel's move refuse it. Open it again with `:tmp` in the other
  workspace.
- **The agent workspace.** `ctrl+b t` and `:tmp` are refused there. Agents work only with the
  agent workspace's own tabs and never see a temporary one.
- **The private workspace.** They are refused there too: the private workspace is discarded when
  it closes already.

#### The temporary container keys in config.toml

| Action           | Default key | Command     |
| ---------------- | ----------- | ----------- |
| `temporary_pane` | `ctrl+b t`  | `:tmp pane` |
| `temporary_tab`  | None        | `:tmp`      |

- **Another key.** Bind `temporary_pane` in `[keys]` to another key, or to `[]` to free
  `ctrl+b t`.
- **The tab on `ctrl+b t`.** Bind both: `temporary_tab = ["prefix+t"]` and `temporary_pane = []`
  (or another key for the pane).
- **A `config.toml` that binds `prefix+t` to something else** keeps its binding, with a warning
  that `temporary_pane` has no key until you bind one ([A default's key](#configtoml)).

### Private workspace

The private workspace is private browsing as a workspace: browsing in it leaves no traces on
disk. It is a Firefox private window that Vimma treats as a workspace, and it keeps everything a
private window promises, because it is one.

History, cookies and site storage, the cache, form history, the downloads list and session
restore all forget it, as in Firefox's private browsing, and so do Vimma's own files.

| Keys                             | Command          | What it does                                                               |
| -------------------------------- | ---------------- | -------------------------------------------------------------------------- |
| `ctrl+b shift+p`, `ctrl+shift+p` | `:private`       | Go to the private workspace, opening it if it is not open; in it, go back. |
| `ctrl+b shift+d` (in it)         | `:private close` | Close it after `y/N`; its history, cookies and site data are discarded.    |
| `ctrl+^`, `ctrl+b ^` (in it)     |                  | Back to the workspace you came from, in the window you came from.          |
| `ctrl+b )` / `ctrl+b (` (in it)  |                  | Leave it for your first / last workspace.                                  |
| `ctrl+b w`                       | `:workspaces`    | The picker; the private workspace is its last row.                         |

- **Its own key only.** The private workspace is never a stop on `ctrl+b (` / `ctrl+b )`,
  `]w` / `[w`, `:wn` / `:wp`, nor the `ctrl+^` of a normal window. Cycling never drops you into
  it by accident.
- **From inside it**, those keys take you out.

#### Working in the private workspace

In it, the status bar says `◆ private` (in the theme's magenta), and `ctrl+b b` lists its tabs
under a `◆ private` head.

- **The same tools.** Splits, hints, find, copy mode, marks in the side panel and the command
  line work as in any workspace.
- **The command line's history** there is its own and is never written.
- **There is one private workspace.** Every private window is part of it. `ctrl+b shift+c` in it,
  or Firefox's "Open Link in New Private Window", makes another, and the key takes you to the
  most recent one.
- **One cookie jar.** The private windows share it, as Firefox's private windows do.
- **Add-ons** run there only if you allowed them in private windows (`ctrl+b e`, then `P`).
  Vimma's own keys and pages need no add-on.
- **Searches** use Firefox's private search engine if you set one.

#### Closing the private workspace

1. Press `ctrl+b shift+d` or run `:wd` in it, or run `:private close` anywhere.
2. Answer `y` to
   `Close the private workspace (5 tabs)? Its history, cookies and site data are discarded. y/N`.

Every private window then closes, and Firefox discards their data.

- **Pop-ups close too.** An open sign-in pop-up would otherwise keep the data alive.
- **No second warning.** The windows close as a script closes them: your `y` was the question,
  so Firefox's own warnings do not follow.
- **A private download still in progress** is cancelled.
- **Closing a private window another way** (your window manager, or `ctrl+shift+w`) asks
  nothing. The data goes once the last private window has closed.

#### Links from other apps and the private workspace

Links from other apps open in your normal window, as Firefox does, so you leave the private
workspace to see them.

- On Hyprland and macOS the normal window swaps back into place, and the private workspace stays
  one key away.
- Routing rules never send a page into or out of the private workspace.

#### What the private workspace does not hide

- **The clipboard.** Copy mode's `y` copies to the system clipboard, as in Firefox.
- **That a private window is open.** Its window title, which your window manager, its bar and
  screen sharing see, is only `Vimma Private Browsing`, never the page's title
  ([Privacy defaults](#privacy-defaults)).

#### Scripts and diagnostics in the private workspace

- **`vimma-ctl state`** in the private workspace says `"private": true` and
  `"workspace": "private"`, and gives every tab's `url` and `title` as `null`. Each tab's
  `loading` still says whether its page has finished loading.
- **`vimma-ctl open` and `send-keys`** act on the focused window. With the private workspace
  focused, they load into it and type there.
- **`about:vimma` and `:bug`** in a normal window leave private windows out.
- **The key log.** Keys typed in a private window are never added to their key log.

#### When every window is private, or private windows are off

| Firefox setting                                                  | What the key and `:private close` say                  |
| ---------------------------------------------------------------- | ------------------------------------------------------ |
| Permanent private browsing (`browser.privatebrowsing.autostart`) | `every window is private (permanent private browsing)` |
| A policy that turns private browsing off                         | `private browsing is turned off by policy`             |

In both cases they do nothing more.

With permanent private browsing every window is private, so there is no private workspace.
Private windows then behave as in Firefox: no workspaces, no `◆ private`.

#### Where the private window opens

Firefox keeps privacy per window, so the private workspace is a window of its own. Where it can,
Vimma puts that window exactly where your Vimma window was, so you never see the two side by
side.

| System                 | Where the private window opens                                              |
| ---------------------- | --------------------------------------------------------------------------- |
| Hyprland               | In your Vimma window's place ([below](#the-private-workspace-on-hyprland)). |
| macOS                  | In your Vimma window's place ([below](#the-private-workspace-on-macos)).    |
| Linux without Hyprland | As a second window.                                                         |
| `placement = "window"` | As a second window, on every system.                                        |

- **A second window** opens at the current window's size and, on X11 and floating window
  managers, at its position. Vimma focuses it when you switch.
- **Opting out of the swap.** Set `placement` in `config.toml`:

  ```toml
  [private]
  placement = "window"  # "swap" (the default) takes the window's place
  ```

- **If Vimma quits or crashes** while the private window is in place, the next start shows your
  normal window as usual. Nothing about the swap is written to disk.

#### The private workspace on Hyprland

Going to the private workspace puts the private window exactly where your Vimma window was: the
same workspace, the same tile, the same size, and fullscreen or floating if it was. The other
tiles keep their sizes.

Your normal window waits in a hidden special workspace, `special:vimma`. It comes back in the
same place:

- when you switch back, with any of the keys above;
- when the private window closes (`ctrl+b shift+d`, `ctrl+shift+w`, `SUPER+W`);
- when a link from another app arrives.

A grouped (`SUPER+G`) or pinned Vimma window is not swapped. The private workspace opens beside
it in the group, as a group tab, and switching moves the focus.

##### How the swap works on Hyprland

Vimma talks to Hyprland over Hyprland's own socket (`$XDG_RUNTIME_DIR/hypr/…`), from the browser
process only.

- **A fixed set of commands:** move, swap, focus, fullscreen state, float or tile, exact size and
  position.
- **What they carry.** Only window addresses, workspace numbers and sizes, never a page title or
  URL.
- **No other program.** Vimma runs no `hyprctl` and no other program.
- **Telling windows apart.** A new Vimma window carries a random title (`vimma-` and 32 hex
  digits) for a moment when it opens, so that Vimma learns which window is which.
- **Versions.** Checked with Hyprland 0.56.2 and a Lua config, as Omarchy has. Older configs use
  the legacy command names, which Vimma also speaks.

##### When a swap on Hyprland does not work

- **Never stuck.** If a swap cannot be done, for example because you moved the private window to
  a scratchpad, going back brings your normal window out of `special:vimma` to the workspace you
  are on.
- **Hyprland refuses a swap.** Vimma shows your normal window and says
  `private: the window manager refused the swap; showing it as a window`. The private workspace
  then opens as a window of its own until the config is next reloaded.
- **What is in force.** `about:vimma` shows the Hyprland version and which placement is in force,
  or why it is not swapping.
- **A busy machine.** Hyprland can take a moment to see a new window's random title. While Vimma
  waits for it, up to 2 seconds, the fresh private window shows beside your Vimma window as a
  tile titled `vimma-` and 32 hex digits. Then it takes your window's place.

If Hyprland never names a Vimma window (its random title does not show up within 2 seconds):

1. That switch shows the private workspace as a window of its own.
2. The Browser Console says
   `private: Hyprland did not name the Vimma window; showing it as a window`, once.
3. `about:vimma` adds `(last switch: window not named)`.
4. The next switch tries again. It waits only half a second, so that switches are not held up,
   until Hyprland names a window again or the config is next reloaded.

#### The private workspace on macOS

Going to the private workspace opens the private window exactly where your Vimma window was (the
same screen, position and size, and zoomed if it was zoomed) and hides your normal window.
macOS's window animations are turned off for it; zooming may still animate.

Going back, with any of the keys above, shows your normal window where the private window is
now. If you moved or resized the private window, your normal window takes that frame.

Your normal window also comes back in its place:

- when the private window closes in any way: `ctrl+b shift+d`, `ctrl+shift+w`, `cmd+shift+w`,
  `cmd+w` on its last tab, the red close button, File → Close Window;
- when a link from another app arrives;
- when you pick it from the Window menu, or from the Dock menu if macOS lists it there.

##### How the swap works on macOS

- **No window manager is involved.** Vimma's browser process owns both windows and hides and
  shows them itself, with the same call Firefox uses to hide its windows while it quits.
- **Other normal windows stay on screen.** The private workspace replaces one window, not the
  app.
- **A window that comes back at another size** (you resized the other one meanwhile) appears once
  its page has been drawn at that size, so it does not show the page at its old size first. That
  takes a frame or two, and never more than 0.3 seconds, even if the page is busy.
- **A window that comes back zoomed**, or moves to a screen with another scale, appears at once
  as before.

##### Full screen and a failed swap on macOS

- **Full screen.** A window in full screen (its own Space) is never hidden. From a fullscreen
  window, the private workspace opens in a fullscreen Space of its own, and switching moves
  between the two Spaces, with macOS's animation.
- **If a swap fails**, Vimma shows your normal window and says
  `private: the swap failed; showing it as a window`. The private workspace then opens as a
  window of its own until the config is next reloaded.
- **What is in force.** `about:vimma` says `Window manager: none needed (macOS)` and which
  placement is in force.

## Agent workspace

The agent workspace is where AI agents work, apart from everything else you have open. An agent
only ever reaches this workspace, and nothing it does runs until you allow it.

Every profile has it, named `agent`. It is a workspace like the others, with a container of its
own, so its cookies and logins are apart from `main`, `work` and the rest.

| Who works there                                     | How it gets in                                                                     |
| --------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Claude Code, Codex CLI, opencode and GitHub Copilot | Through `vimma-ctl mcp` ([Connecting an agent's tool](#connecting-an-agents-tool)) |
| [Vimma's own agent](#vimmas-own-agent)              | From its chat window, with no other program                                        |

An agent's first request asks you. `a` lets it work without asking until it quits, except where
[a grant still asks](#what-a-grant-covers).

### Going to the agent workspace

You go to the agent workspace on purpose, with `:ws agent` or from the
[workspace picker](#workspace-picker), where it is the last normal row (`◇ agent`).

- **Not in the cycle.** `ctrl+b )` / `ctrl+b (`, `]w` / `[w` and `:wn` / `:wp` skip it, and the
  `ctrl+^` of another workspace never lands on it.
- **Back out.** In it, `ctrl+^` goes back to where you came from.
- **Always last.** It sorts last, so `:ws 1`…`:ws N` keep their places.

#### How the agent workspace is made

- **When.** A new profile gets it after `main`; an existing one at its next start.
- **How it looks.** It is cyan, with the fingerprint icon.
- **Empty at first.** It has no tabs until you move one in (or an agent opens one), so it loads
  nothing.
- **A workspace of yours named `agent`** (your own, or one in `[workspaces]`) is used instead,
  and no second one is made.

### Emptying the agent workspace

The agent workspace is emptied, never deleted. `ctrl+b shift+d` in it asks:

`Close the 2 tabs of "agent"? It stays, with its cookies and logins (:mcp forget clears them). y/N`

- **What closes.** Its tabs, the conversations' included. Its containers stay.
- **Not the last workspace.** It never counts as the last workspace, so `main` (or your last
  other one) stays too.
- **Renaming it is refused** (`its name is [mcp] workspace in config.toml`). To use another name,
  set `[mcp] workspace`. The old one then becomes an ordinary workspace.

### Sharing a tab with an agent

Sharing a tab with an agent is moving it to the agent workspace: `m` in the picker, or
`:wsmove agent`, after a `y/N`.

The tab is reopened with the agent workspace's cookies, never yours.

### Pages from outside never open in the agent workspace

A link from outside goes to the last workspace you used that is not the agent's, or to your first
one, and the window switches there. A password-reset or login link is then never in reach of an
agent.

That covers:

- a link you click in your mail app, chat or terminal (through `vimma-open` or `vimma <url>`);
- a `vimma-ctl open`;
- a tab sent from your phone, which opens in the background while the status bar says
  `opened in "<workspace>"`;
- a new window, and the tab Vimma opens at startup.

Two details:

- **"Open links in the current tab"** never replaces an agent tab: the link gets a new tab in
  that workspace.
- **What you open while in the agent workspace** (`ctrl+t`, `:open`, the address bar, a bookmark)
  stays there.

### The tabs an agent works in

An agent keeps its tabs in order, so watching a task shows the task, not a blank tab beside it.

- **Its first page** loads into the tab you find on switching to the agent workspace: a new tab
  or start page that has shown nothing else. The agent's result says
  `loaded into the agent workspace's open tab`.
- **That tab is its main tab.** Every page it opens after that loads there too, so a task stays
  in the tab you watch.
- **With no tab to take**, its first page opens one new tab, which is then its main tab.
- **Nothing of yours changes.** Neither the window nor the workspace you are in changes, and a
  tab of your other workspaces is never used.
- **Vimma's own agent** goes on in its conversation's tab, or in the conversation's tab you have
  selected when you send the task.

#### When an agent opens more tabs

An agent opens a second tab only when it needs two pages at once, such as to compare them, or
when a page opens one.

- **In the background.** The tab opens in the background, and the result says how many the agent
  holds (`you have 3 tabs open: close those you no longer need`).
- **At most `[mcp] max_tabs`.** One agent holds at most that many tabs it opened: 6 by default, 1
  to 30. The next open is refused with the list of its tabs, so it closes one or loads into one.
- **It closes only its own.** An agent closes only the tabs it opened, and those their pages
  opened. A tab you opened in the agent workspace, or another agent's, stays open.
- **Whose tab is whose.** `vimma_tabs` marks each tab as `yours` or `the user's`, and `:mcp` names
  the tabs each connected agent holds.

#### When an agent quits

When an agent's session ends, Vimma closes the tabs it opened and says
`closed 3 tabs of claude-code · kept 1 it left for you`.

A session has ended when the agent's tool quit and did not reconnect within two minutes, as
after a laptop's sleep.

Three tabs are kept:

- a tab the agent handed you, until you have finished there (a checkout to pay);
- the tab you are looking at in the agent workspace;
- the workspace's last tab, which shows the start page again so that the next agent starts
  there.

Ending a grant (`ctrl+b shift+a`, `:mcp revoke`) closes nothing, since the agent may ask again.

#### A lost answer is not a no

An agent's click, fill, key or hover can be under way when the connection goes: Vimma quits,
`:mcp off` closes the connection, or Vimma does not answer in time.

The agent is then told that the step may have run, and to look at the page before doing it
again. A click that did run is not sent twice: an item added to a basket twice, a switch turned
back.

### Pop-ups and new tabs from an agent's page

Pages in the agent workspace open no tabs or windows of their own.

- **Pop-ups are blocked** there.
- **A modified click opens nothing.** A link you ctrl-click (cmd-click on macOS), shift-click or
  middle-click in an agent tab opens nothing, because a page can script those clicks while you
  are using it. The status bar says so, at most once every few seconds per tab.
- **A dragged link opens nothing either.** That holds for a link dragged out of an agent tab onto
  the tab strip, the new-tab button, the address bar or a page of another workspace, because the
  page decides which link a drag carries.

To open a link in a new tab there, use `gF` (follow a link in a new tab) or the link's context
menu, which only you reach.

### The `:mcp` commands

These turn MCP agents on and off, end what you allowed them, and show what they did. The last
two rows are the key that answers a request and the switch for full control.

| Command          | What it does                                                                 |
| ---------------- | ---------------------------------------------------------------------------- |
| `:mcp`           | Says whether agents are on, and what they hold.                              |
| `:mcp on`        | Turns agents on, after a `y/N` question.                                     |
| `:mcp off`       | Turns MCP agents off and ends their grants, without a question.              |
| `:mcp revoke`    | Ends every grant you gave agents, at once.                                   |
| `:mcp forget`    | Asks, then deletes the agent workspace's cookies and site data (its logins). |
| `:mcp log`       | Lists the last agent requests, newest first.                                 |
| `:mcp request`   | Shows the waiting question's whole text.                                     |
| `:mcp sites`     | Lists each connected agent's grant, sites and buttons; `d` on a row ends it. |
| `ctrl+b shift+a` | Answers the waiting agent request.                                           |
| `:control on 15` | Turns full control (`vimma-ctl`) on for 15 minutes, after a `y/N`.           |

- **`:mcp`** names the workspace that is the agents', how many agents, questions and grants
  there are, and the tabs each agent holds.
- **`:mcp forget`** deletes each conversation's cookies and site data too. The workspace stays.
- **`:mcp request`** is for a long question, such as the file
  [Vimma's own agent](#vimmas-own-agent) asks to save, or the address and body of a
  [write through an API](#apis-for-agents). `q` closes it and the question comes back.
- **`ctrl+b shift+a` with no request waiting** ends every grant and stops Vimma's own agent's
  tasks at once.
- **`:control off`** ends full control now.
- **`about:vimma`'s Agents (MCP) section** shows the switch, full control's state and the agent
  workspace's tab count.

#### Turning agents on and off

`:mcp on` asks
`Let AI agents ask to use the "agent" workspace? Nothing runs until you allow it. y/N`, then
turns them on.

`:mcp off` turns MCP agents off until `:mcp on` or a restart, whatever `config.toml` says. It
does not turn off [Vimma's own agent](#vimmas-own-agent).

- **A workspace of your own.** When the agent workspace is one of yours rather than one Vimma
  made, `:mcp on` warns:
  `"agent" is your own workspace (3 tabs, its own logins). Agents will be able to read it. y/N`.
- **Where the switch is kept.** `:mcp on|off` is remembered in the pref `vimma.mcp.enabled`.
  `[mcp] enabled` in `config.toml` wins over the pref when Vimma starts and whenever it reads the
  file.
- **`[mcp] enabled = false` in the file.** `:mcp on` changes nothing and says to edit the file.

##### `:mcp off` wins for the rest of the session

With `[mcp] enabled = true` in the file, agents stay off after `:mcp off`, however often the file
is read or edited.

- `:mcp on` turns them on again, and asks again.
- A restart turns them on again too, when the file is read.
- Meanwhile `:mcp` says `mcp off (until :mcp on or a restart)`.

##### Turning agents on from the setup

The setup's **Agents** step (`:setup`, chapter 5) turns agents on as `:mcp on` and `y` do.

- `enter` on **On** writes `[mcp] enabled = true` and ends an `:mcp off` of this session.
- It asks nothing more, since that `enter` is your answer.
- It is refused when `:mcp off` ran after you arrived at the step. The step then puts the cursor
  back on **Off**.

#### The log of agent requests

`:mcp log` lists the last 100 agent requests, and the last 500 of the API tools beside them,
newest first. Each row has the time, the agent, the tool, the tab, the keys or address, and what
came of it.

- `:mcp log github` lists only the rows whose service, agent or host contains `github`, in any
  case.
- `:api log github` lists the calls of that one service.

#### What `:mcp sites` lists

`:mcp sites` shows each connected agent under its name: its grant and how long it lasts, the
sites its task may use, and the buttons you allowed with `a always here`.

| Row      | What `d` on it does                                                               |
| -------- | --------------------------------------------------------------------------------- |
| `grant`  | Ends the grant and everything it allowed.                                         |
| `site`   | That site leaves the task: the agent's next address or text there asks you again. |
| `button` | That button asks again before its next send.                                      |
| `config` | Nothing: remove the site from the file.                                           |

- **The rest stays.** A site you ended stays ended until you name it in a new message or say yes
  to it again.
- **`config` rows** are the [sites you list in `config.toml`](#sites-every-task-starts-with).
- **Not listed:** the default search engine's site and the sites of your
  [APIs](#apis-for-agents), which belong to every task.
- **An agent that has quit** is not listed either. `:mcp revoke` also ends the grant it would get
  back if it reconnected.

### The agent chat

Vimma's own agent is a chat window: you write a task and watch each step it takes in the agent
workspace. These sections cover the chat window and the model behind it.

#### Vimma's own agent

Vimma has an agent of its own: a chat window where you write a task, watch every step it takes,
add instructions or stop it, all from the keyboard. It needs no separate program and no
`:mcp on`. It uses the same tools and the same questions as an MCP agent, so whatever model
drives it, it works only in the agent workspace and stops at the same checkpoints. It runs a
model on your own computer, a hosted one by API key, or an agent CLI you already use
(Claude Code, Codex, Gemini CLI or Mistral Vibe) on that CLI's own login, with no API key: see the
quick start in
[Using an agent CLI in the chat window](#using-an-agent-cli-in-the-chat-window).

**Opening it.** `ctrl+b i` (or `:agent`) opens the window where the side panel opens, in any
normal window, with its input focused. It stays open while you switch workspaces, and `q`
closes it; a private window has no agent. With no model set up, the window says how to add one.
With a model and no message yet, it shows three example tasks and the keys a first task needs.
The examples are text to write in your own words: no key sends one, since sending a task is your
grant. They show only until you send your first task; after that, a new conversation shows the
keys alone, also after a restart or once you have deleted every conversation. `ctrl+b i` can be remapped in [config.toml](#configtoml) like every binding; the keys
inside the window are its own and fixed, as a picker's are, so that its question slot can rely
on them.

**Choosing a model.** `Esc`, then `m` (or `:agent model`), opens the model picker, and the model
you choose applies to the open conversation; choosing sends none of your text or pages. It lists:

- the providers listed under `[agent]` in `config.toml`;
- the models of local servers, found only while the picker is open: Vimma asks `127.0.0.1` on
  the ports of Ollama (11434), LM Studio (1234) and the llama.cpp server (8080) which models
  they have. An Ollama model with less than 32,768 tokens of context gets a copy with that
  context, which shares its weights, and once you pick it Vimma loads it (with no prompt) and
  says where it runs, such as `qwen3:14b-ctx32768 runs on the GPU, with 32,768 tokens of context`;
- `add: Anthropic (Messages API)` and `add: OpenAI-compatible endpoint`, which ask on the prompt
  line for the model and its prices, then for the API key in a masked field in the window
  ([Hosted APIs by key](#choosing-a-model-for-the-agent-chat)). The OpenAI-compatible row asks
  for the endpoint first, an `https://` address;
- `add: agent CLI (Claude Code, Codex, Gemini CLI, Mistral Vibe)`, and once one is set up, its
  models
  ([Using an agent CLI in the chat window](#using-an-agent-cli-in-the-chat-window)).

`Enter` uses the selected model, and `D` uses it and makes it `[agent] default` in
`config.toml`.

- **What is written.** Your first model, a hosted model you add and an agent CLI you set up are
  added to `config.toml`, never with a key, and the first one becomes `[agent] default`. Any
  other model picked with `Enter` lasts until a restart, and the notice says so:
  `agent: ollama · qwen3:14b-ctx32768 until a restart; D in the picker makes it the default`.
- **New conversations** use the model you picked last in this session, and after a restart
  `[agent] default`.
- **Each conversation keeps its own provider and model,** across restarts too, so one can run
  locally and another on a hosted model.
- **`[agent] local_only = true`** refuses every model that is not on this machine.

[Choosing a model for the agent chat](#choosing-a-model-for-the-agent-chat) covers local
servers, hosted APIs, what a model needs and how to measure your own.

**Where your data goes.** The window's first line names the model and where the data goes:

| The model's address                                                  | The line says                                                                   |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `127.0.0.1` on the port of Ollama, LM Studio or the llama.cpp server | `stays on this machine`                                                         |
| Another address on this machine, such as `127.0.0.1:8000`            | `local endpoint 127.0.0.1:8000`                                                 |
| Any other address                                                    | `page text sent to` and the host, such as `page text sent to api.anthropic.com` |
| An agent CLI                                                         | `sent where Claude Code sends it`                                               |

The line goes by the address alone. A server on this machine can itself forward to a hosted
model, and its own settings decide whether it sends anything on.

Before the first task to a model off this machine, the window says what is sent (page text the
agent reads, field values it sees, screenshots and your messages) and sends nothing until you
press `y`. The provider's own terms apply to what it receives.

##### Sending a task

| Key                 | What it does                                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------------------------------- |
| `Enter`             | Sends, and lets this conversation act in the agent workspace without asking at each step.                       |
| `ctrl+Enter`        | Sends, and asks you before every step.                                                                          |
| `shift+Enter`       | Starts a new line.                                                                                              |
| `ctrl+p` / `ctrl+n` | Brings back the messages you sent in this conversation, older and newer; past the newest, what you were typing. |
| `Esc`               | Normal mode in the window.                                                                                      |

Sending with `Enter` is your grant: the window asks no separate question. The grant covers that
one task and ends with it, whether it finishes, you stop it, or it reaches its budget or an
error; `:mcp revoke`, deleting the conversation and restarting Vimma end it too (after
`:mcp revoke`, the task's later steps ask). The next task you send with `Enter` grants again,
so `◇ agent granted` shows only while an agent works with your permission. A message sent while
a task runs reaches the model at its next turn. While a task runs, the status bar shows its
steps and tokens, `◇ built-in 14 steps · 212k tok` (`14/500` with `max_steps = 500`), even with
the window closed.

##### Questions and checkpoints in the window

Under the task's grant, steps run without asking, sending ordinary forms and opening new public
sites included. Showing you a page, saving a file, the downloads that always ask and the first
address on one of your own hosts still ask, and a payment step is refused and left to you
([A payment is yours](#a-payment-is-yours)). With `[mcp] ask = "sends"` a form with text or
personal details ([Checkpoints](#checkpoints-sending-a-form-and-paying)) and the first address
the agent writes on a site the task has not used ask too
([What a grant covers](#what-a-grant-covers)): name the shop or site in your message
(`do my weekly shop at shop.example`) and it asks nothing for it. While the
window is open on the conversation,
the question shows in a bordered slot above the input; otherwise it waits on the question line
(`◇ agent 1?`), where `ctrl+b shift+a` opens it.

- **Only the question's keys.** While the slot shows a question and focus is in the window, it
  takes every key you type: the answers its hint shows, as on the question line (`y`, `n`, and
  `a` on a form question that offers `a always here`), and `:` on a file question, to read the
  file's text. The input is read-only and the window's other keys, `s` included, do nothing, so
  nothing you type and nothing the model writes answers it. `ctrl+b` keys still work.
- **A checkpoint waits for you.** A conversation's checkpoint has no time limit: you can leave a
  task at a form's question, come back hours later, and answer it then. Its transcript line
  reads `waiting for you`. A question with a time limit, such as an MCP agent's, is shown first
  on the question line, so a waiting checkpoint never makes another agent's question run out
  unseen. For an agent CLI, the time a checkpoint waits does not count toward `max_minutes`.
  Every other question keeps `[mcp] ask_timeout` (50 s): an MCP agent's, checkpoints included,
  and the step questions of a task sent with `ctrl+Enter`.
- **`n` refuses that step, not the task.** The agent is told no, and may go on another way or
  finish. `Esc` refuses it too, and leaves the input as it always does, so `Esc`, then `n`,
  refuses the step and starts a new conversation.
- **Stopping the task withdraws the question.** `:agent stop` stops the conversation open in the
  window: run it from outside the window, such as from the page, since the slot holds the
  window's keys. The question goes, its line reads `withdrawn`, and the task stops. Restarting
  Vimma withdraws it too. A question still waiting when the task ends (a download's) gets the
  usual 50 s from then. `ctrl+b shift+a` never withdraws a question: with one waiting, it takes
  you to it, and only with none does it stop every running task and end every grant.

##### The window's keys

In normal mode (after `Esc`), and with the `:agent` word that does the same from the command
line:

| Key               | `:agent`       | What it does                                                                                 |
| ----------------- | -------------- | -------------------------------------------------------------------------------------------- |
| `j` `k`, `gg` `G` |                | Move through the transcript, selecting an entry.                                             |
| `ctrl+d` `ctrl+u` |                | Scroll the transcript half a window.                                                         |
| `i` or `a`        |                | Back to the input.                                                                           |
| `s`               | `stop`         | Stops the running task.                                                                      |
| `r`               |                | Puts the last task's text back in the input, to edit or send again; it sends nothing itself. |
| `m`               | `model`        | Opens the model picker.                                                                      |
| `n`               | `new`          | Starts a new conversation.                                                                   |
| `c`               | `list`         | Lists the conversations.                                                                     |
| `C`               | `clear`        | Clears the context between tasks: the model no longer gets the pages read before.            |
| `P`               | `give`         | Gives the selected tab to the agent, after a question.                                       |
| `gt`              | `tab`          | Goes to the tab the conversation's agent used last.                                          |
|                   | `release`      | Makes the selected tab no conversation's, so MCP agents can use it.                          |
| `y`               |                | Copies the selected entry, a reply as the model wrote it, Markdown included.                 |
| `Y`               |                | Copies the final reply of the task the selected entry belongs to.                            |
| `e`               | `export reply` | Saves that reply as a Markdown file.                                                         |
| `E`               | `export`       | Saves the conversation as a Markdown file.                                                   |
| `gx`              |                | Follows a link in the selected reply, in the agent workspace.                                |
| `/`, then `n` `N` |                | Selects the next entry that contains the text, ignoring case; `Esc` ends the find.           |
| `Enter`           |                | Shows or hides more of the selected entry: an agent CLI's tool list, a tool's whole input.   |
| `q`               |                | Closes the window.                                                                           |
|                   | `forget all`   | Deletes every conversation, after a `y/N`.                                                   |

In the conversation list, `j` and `k` (or `ctrl+j` and `ctrl+k`) move, `Enter` opens one, `n`
starts a new one, `d` deletes one after a `y/N`, `/` filters by title, and `q` or `Esc` goes back.

##### Reading the transcript

The transcript keeps to the conversation: your messages, the agent's replies under an `agent`
label, and each question the agent's work raised with your answer (`asked → yes`, `denied`,
`denied (no answer)`), checkpoints included. Steps that run without a question, under the task's
grant, have no line of their own, so the replies and the questions stay easy to follow. While
the task works, one line at the end counts its steps (`· working · 12 steps`, with a rate limit's
wait when there is one), and the agent's next reply takes its place. `:mcp log` lists every
step, with what it touched and how it ran. A form the task's grant covers, such as a basket's
add button, is not asked, so it runs as an ordinary step, and the task's summary does not count
it as a checkpoint. A task's last line says how it ended, and an error or a limit that stopped it
is shown there. Page text appears only where the agent quotes it.

- **Replies read as formatted text.** The window draws the common parts of Markdown: paragraphs,
  **bold**, _italic_, `code`, code blocks, lists, headings (as bold lines), quotes and tables. A
  table is an aligned grid that wraps its cells to fit the window, and one too wide scrolls
  sideways in its own box. Everything else stays the characters the model wrote: HTML shows as
  text, a link shows its text and its address in parentheses, and an image shows as its
  description and address and is never loaded, so nothing in a reply opens a page or sends a
  request by itself.
- **Following a link.** Select the reply and press `gx`. With one link, the prompt line shows its
  whole address, `Open https://… as this conversation's tab in the agent workspace? y/N`, and
  `y` opens it there as a tab the agent can read, and shows it. With several, each link gets a
  label as page hints do; type a label, or `Esc`. A link opens only in the agent workspace,
  never among your own tabs, because a reply is model output that a page may have shaped, and
  your workspaces hold your logins. Only `http` and `https` addresses open: a `javascript:` link,
  any other scheme, an address with a user name or password, one longer than 2,048 characters
  and a relative link such as `/basket` are refused with a notice.

##### Saving to a file

**Your own copy.** `E` (or `:agent export`) saves the open conversation as a Markdown file, and
`e` (or `:agent export reply`) the final reply of the task the selected entry belongs to (the last
task's when none is selected). The file goes to Firefox's download folder without a dialog,
named after the conversation's title and the date, such as `weekly-groceries-2026-11-29.md` or
`weekly-groceries-reply-2026-11-29.md`; a name in use gets ` (1)`, ` (2)` and so on, so no file is
replaced. A notice says where it went (`saved "weekly-groceries-2026-11-29.md" to ~/Downloads`),
and the [downloads picker](#downloads) lists it as one of your own downloads. The conversation's
file holds the title, the model and the dates, then each task: your messages, the final reply as
the model wrote it, and the task's summary with its record lines (below). Step lines are not
kept, so they are not in it, and a task still running is left out. Saving asks nothing and is
not an agent request: it is no row of `:mcp log`, and the model is not told. The file is plain
text, readable by your user alone (mode 0600), unlike the stored conversation, which is
encrypted.

**A file the agent makes.** Ask for "the prices as a CSV" or "these notes as Markdown", and the
agent can save one file with its `vimma_save` tool: a `.csv`, `.tsv`, `.json`, `.yaml`, `.xml`,
`.md` or `.txt`. A task you sent with `Enter` saves it without asking, and the notice names the
file. A task you sent with `ctrl+Enter`, which has no grant, asks first, and only `y` saves it:

```text
▲ built-in ("Weekly groceries") wants to save a file: "prices.csv" text/csv (.csv) 4.2 kB, 38 rows, to ~/Downloads/vimma-agent   y save it · n stop · :mcp request shows the text
```

- The question shows the name the file will get, its type, size, rows or lines and the folder.
  `:mcp request` shows its whole text before you answer; in the window's slot, where the hint
  says `: shows the text`, `:` does (`j` and `k` scroll, `q` closes, and the question comes
  back).
- The file goes to the [agent download folder](#downloads-from-the-agent-workspace) with mode
  0600, under a new name such as `prices (1).csv` when the name is in use, so it never replaces
  a file. The [downloads picker](#downloads) lists it with `◇ agent`; Vimma never opens it, and
  [ClamAV](#virus-scanning-with-clamav) scans it when you have it.
- Vimma writes `.csv` and `.tsv` files itself from the rows the agent sends, quotes every text
  cell of a `.csv` file, and puts a `'` before a cell that starts with `=`, `+`, `-` or `@`, so
  that a spreadsheet shows it as text instead of running it as a formula. An `.xml` file that
  declares a document type, carries a style sheet or names the XHTML, SVG, XSLT or XInclude
  namespace is refused, because a browser opening it could run it as a page.
- A file holds at most `[mcp] save_max_chars` characters (500,000 by default, 1,000 to
  5,000,000), an agent saves at most 5 files a minute and 50 in a conversation, and the files
  stay until you delete them. Only Vimma's own agent has this tool: an MCP agent's program writes
  files with its own tools.

##### The agent's tabs

Each conversation has its own tabs in the agent workspace (those it opened, those you gave it,
and those its pages opened); it cannot see another conversation's tabs or an MCP agent's.
It works in one tab where it can: it loads each next page into the tab it already uses, opens
another only to see two pages at once, and closes the tabs it opened before it ends the task,
except one it leaves for you to see or finish, such as a checkout to pay, which it names. Its
first page of a conversation goes into the tab you find on switching to the agent workspace,
reopened in the conversation's own container. When a task ends, Vimma closes the tabs that task
opened that are still open, but the one its agent used last (`gt` goes to it, and the next task
carries on there), a tab it handed you and the tab you are looking at; the transcript says
`closed 2 tabs of this task`. The agent can close only the tabs it opened, never one you gave
it.

- **Giving it a page.** `P` (or `:agent give`) asks, then moves the selected tab to the agent
  workspace, where it is reopened in the conversation's own container, without its history and
  signed out, and makes it the conversation's; the transcript says
  `you gave tab "…" (reopened signed out)`. A tab already in the agent workspace that no
  conversation owns is reopened the same way, without the question. The agent never reads a tab
  where it is in your own workspaces, and never gets the login it had there.
- **Seeing what it works on.** `gt` (or `:agent tab`) selects the tab the conversation's agent
  used last, in the agent workspace, and leaves the window open; `ctrl+^` takes you back. A
  conversation with no tab says `this conversation has no tab`.
- **Handing a tab back.** `:agent release` makes the selected tab, when the open conversation
  owns it, a tab no conversation owns, so that an MCP agent such as Claude Code can use it; the
  transcript says `you released tab "…"`. The tab is reopened by its address in the agent
  workspace's own container, so the MCP agent gets none of the conversation's logins, and the
  conversation keeps its container and its other tabs. While the conversation's task runs it is
  refused (`a task is running; s stops it`), and it has no key, so that a mistyped key never
  hands a tab to other agents. Giving or releasing another conversation's tab names that
  conversation:
  `tab "Maito · Kauppa" belongs to built-in · Weekly groceries; release it there first`.
- **After a restart.** Vimma restores the agent workspace's tabs, but they belong to no
  conversation until you say so, since the pages may have changed. The first time you open a
  conversation after a restart, the prompt line asks
  `Give the 2 agent tabs this conversation had? y/N`, so that "carry on with yesterday's order"
  starts on the same tabs. `y` makes them the conversation's again; `n` or `Esc` leaves them to
  no conversation, and it is not asked again. Until you answer, no agent reaches them, since
  they stay in the conversation's own container, which MCP agents never see.
- **Each conversation signs in on its own.** A conversation's tabs are in a container of its own
  inside the agent workspace, so its cookies, logins and baskets are its own: two conversations
  on the same shop have two baskets, and a page that misleads one conversation's agent acts only
  with that conversation's logins. MCP agents share the agent workspace's own container. The
  first time a task needs an account, sign in on the conversation's tab yourself (`gt` goes to
  it); the login lasts as long as the conversation is kept. `C` keeps it. The one exception
  is yours to make, for one [recorded service](#whose-sign-in-a-call-uses) at a time: its
  calls, and only those, may use the agent workspace's sign-in. Deleting the
  conversation closes its tabs and deletes its cookies and site data with it, and so do
  `:agent forget all` and `[agent] keep_days`; `:mcp forget` deletes the site data of the agent
  workspace and of every conversation, and keeps the conversations. Firefox's container menus
  and Settings list these containers as `vimma agent …`: do not open your own pages in one,
  since a login you make there is that conversation's.

##### Several tasks, limits and going on

Up to `[agent] max_running` (3) tasks run at once, one per conversation. A task stops at
`max_tokens` (2,000,000) tokens or, for a provider with `price_in` and `price_out` set,
`max_cost`, and the transcript names the limit. A task has no step limit unless you set
`max_steps` (1 to 100,000 tool calls), so a long task, such as one in a site's editor that takes
several steps for each change, goes on while it stays within its tokens and cost; the agent
gate still decides each step. A provider that
caches the prompt reads it again on each model call at a tenth of the input price, so a cache read
counts a tenth of a token toward `max_tokens` and costs a tenth of `price_in`; new input, cache
writes and output count in full. This applies where the provider reports its cache reads: the
Messages API (`kind = "anthropic"`) and the agent CLIs do; an OpenAI-compatible server's input
counts in full. A long task of many short calls therefore runs on where it would otherwise stop,
while one that keeps sending new text still stops. The status bar and the transcript show every
token, so their count can pass `max_tokens` without the task stopping, and the line that names
the limit gives the weighted count, which is lower.

- **Seeing how each is doing.** The conversation list (`c`) shows each conversation's title,
  provider, model and when you last used it. A running one has a `●` before its title, and its
  row shows its steps (against `max_steps` when you set one, as `14/100`), its cost when known
  (or the cost an agent CLI reports), and `asks` while a question of it waits:
  `● Weekly groceries · claude · opus · 14 steps · ≈ $0.41 · asks`. The rows change as the tasks
  go on, so you can keep the list open and see which conversation needs you.
- **What to do next.** The line under a task's last line says it:
  `send "continue" to go on from here` after a limit, `r brings the task back to the input`
  after you stopped it or the provider stayed busy or out of reach,
  `Esc m to change the model or its key` when the provider refused the key, and
  `Esc m to change the model` when it does not know the model. `continue` as your next message
  after a limit goes on with the same task and gives each limit once more, with the counts going
  on from where they stood (`114/200 steps` with `max_steps = 100`); anywhere else it is an
  ordinary message.
- **A busy or unreachable provider.** A rate limit (HTTP 429) does not end the task: the agent
  waits and sends the same request again, for as long as the provider's `Retry-After` asks, or
  else 5, 20 and 60 seconds (`waiting 20 s (rate limit)`). A provider it cannot reach is tried
  again after 2 and 10 seconds (`waiting 10 s (network error)`). A wait spends no step, token
  or cost, and `s` stops the task during it. The task ends when the provider asks for more than
  120 seconds, after a fourth rate limit in a row, or after a third failed connection in a row.
- **Knowing when a task ends or asks.** When a task ends or stops at a checkpoint and the window
  is not open on that conversation with focus, the browser window shows a notice such as
  `built-in · Weekly groceries: done · 31 steps`,
  `built-in · Weekly groceries: stopped: cost 2.00, the limit of [agent] max_cost` or
  `built-in · Weekly groceries asks to send a form to shop.example`; `:messages` keeps it. When
  Vimma's window is not the one you are using, a desktop notification says
  `Vimma's agent: task done` (or `task stopped`, `task failed`, or what it asks, such as
  `asks to send a form`), with no title, site or address, since it can show on a lock screen or
  a shared screen. `[mcp] notify = false` turns the desktop notification off, as it does for MCP
  agents' questions.

##### What is kept

Conversations survive a restart: your messages, the agent's replies, a short summary of each
task (its outcome, steps, tokens and the sites it loaded), the provider and the model. They are
encrypted with the key Firefox keeps for saved payment cards, which lives in your desktop keyring
through libsecret (on macOS, in the Keychain), so a copied profile does not reveal them; on a
Linux system without libsecret it lives in the profile, protected as saved passwords are. When
you come back to a conversation, the model reads its earlier replies as Vimma's notes, marked as
replies that may quote web pages, so that a page read last week does not speak as the agent
this week.

- **The task's record.** Under each summary, one line for each checkpoint you answered, such as
  `send a form on example.org: no`, `download from files.example: yes`
  or `save a .csv file: yes`, and one for each [API](#apis-for-agents) write the agent sent with
  your yes, with the service's answer: `POST api.github.com/repos/o/r/issues/12/labels → 200`
  (`→ no reply` when none came). The writes a [standing allowance](#apis-for-agents) (`m`)
  sent are one line with their count, such as
  `POST api.github.com/repos/{owner}/{repo}/issues/{issue_number}/labels: 7 writes under m, all → 200`.
  A write you refused has a line too, ending in `: no`. A write's
  line names its method, host and path, never the query or what it sent; a write that never left
  Vimma for another reason has none. A checkpoint's line is written
  when you answer, so it survives a crash too, and a write's when its call ends; a task keeps at
  most 50 lines (`and 12 more`). The model reads it with the summary, so a conversation you
  reopen knows that an order was already paid. A form sent under the task's grant without a
  question has no line.
- **Never stored:** page text, totals, the values of fields, element lists, screenshots and step
  lines. A reopened conversation starts without the pages it read before; `C` drops them from
  the open one between tasks. A reply may still quote a page, since the agent writes it from
  what it read.
- **When the keyring does not answer.** On a system with libsecret but no GNOME Keyring or
  KWallet running, or with an unlock prompt left open for 30 seconds, a conversation is stored
  with the key of Firefox's saved passwords instead, protected as saved passwords are, and a line
  in it says `stored with the key of Firefox's saved passwords: the system keyring did not answer`;
  the next save after the keyring answers stores it with the keyring again
  (`stored with the system keyring again`). If neither can encrypt it, as when a primary password
  is set and not yet entered this session, the line says `not stored: kept only until Vimma quits`.
  A save never asks for the primary password, since it runs when a task ends; once you have
  entered it this session (Firefox asks for it when it fills or shows a saved password), the next
  save stores the conversation. Opening the window reads conversations stored that way, so it
  asks once for a primary password not yet entered when there are any. Nothing is ever written
  unencrypted. API keys have no such fallback: while no keyring runs, a hosted model's key can
  be neither stored nor used.
- **A task cut off.** A task that was still running when Vimma quit or crashed shows
  `task cut off when Vimma quit` when its conversation is opened again; `r` brings it back to
  the input.
- **Deleting.** `d` in the conversation list deletes one, `:agent forget all` deletes them all,
  and `[agent] keep_days` deletes those unused for that many days, each with its tabs, cookies
  and logins.

#### Choosing a model for the agent chat

The chat window works with any model behind an OpenAI-compatible chat API that returns tool
calls, and with Anthropic's Messages API. Pick one in the window (`Esc`, then `m`), or list it in
`config.toml` as an `[[agent.providers]]` table: a name, a kind, an endpoint and a model, never a
key (a `key` or `api_key` field is a config error). A mistake in it refuses the whole file, and
the status bar names the error. Each example below is a whole `config.toml`. To keep several
providers, put their `[[agent.providers]]` tables in one file, under one `[agent]`.

**Ollama** (port 11434). Its default context of 4096 tokens holds less than the agent's tool
definitions. A model you pick in the window gets a copy with 32,768 tokens of context
(`qwen3:14b-ctx32768`), which shares the original's weights, and the conversation uses the copy.
For a model you list yourself, make the copy with `num_ctx` set, and list it by that name:

```sh
printf 'FROM qwen3:14b\nPARAMETER num_ctx 32768\n' > Modelfile
ollama create qwen3:14b-ctx32768 -f Modelfile
```

```toml
[agent]
default = "ollama"

[[agent.providers]]
name = "ollama"
kind = "openai"             # "openai" (OpenAI-compatible) or "anthropic"
endpoint = "http://127.0.0.1:11434/v1"
model = "qwen3:14b-ctx32768"
```

**LM Studio** (port 1234). Start its server (`lms server start`, or its Developer tab) and load
the model with the context it needs, in the model's load settings or with
`lms load <model> --context-length 32768`. `model` is the identifier LM Studio lists for it.

```toml
[agent]
default = "lm-studio"

[[agent.providers]]
name = "lm-studio"
kind = "openai"
endpoint = "http://127.0.0.1:1234/v1"
model = "qwen/qwen3-14b"
```

**llama.cpp** (`llama-server`, port 8080). The context is set when the server starts (`-c`), and
`--jinja` applies the model's chat template, which tool calls need:
`llama-server -m qwen3-14b.gguf --alias qwen3-14b -c 32768 --jinja`.

```toml
[agent]
default = "llama-cpp"

[[agent.providers]]
name = "llama-cpp"
kind = "openai"
endpoint = "http://127.0.0.1:8080/v1"
model = "qwen3-14b"
```

**vLLM** (port 8000). The picker does not look for it, so list it. vLLM returns tool calls only
when started with a tool-call parser that fits the model, and its context is `--max-model-len`:
`vllm serve Qwen/Qwen3-14B --max-model-len 32768 --enable-auto-tool-choice --tool-call-parser hermes`.

```toml
[agent]
default = "vllm"

[[agent.providers]]
name = "vllm"
kind = "openai"
endpoint = "http://127.0.0.1:8000/v1"
model = "Qwen/Qwen3-14B"
```

- **The GPU.** Whether a model runs on your GPU is the server's setting, not Vimma's. A model on
  the GPU reads and writes several times faster than on the CPU. `ollama ps` shows where a
  loaded model runs (`100% GPU`, `100% CPU`, or a split), and the picker says the same when you
  pick an Ollama model. Some hardware needs a switch: Ollama uses an integrated GPU (such as
  AMD's Radeon 860M, through Vulkan) only with `OLLAMA_IGPU_ENABLE=1` in the server's
  environment. With Ollama as a systemd service:

  ```sh
  sudo systemctl edit ollama    # add: [Service] and Environment="OLLAMA_IGPU_ENABLE=1"
  sudo systemctl restart ollama
  journalctl -u ollama -b --no-pager | grep -E 'inference compute|integrated GPU'
  ```

  The log then names the GPU (`library=Vulkan`) rather than `id=cpu`. An integrated GPU shares
  the system's memory; when `ollama ps` shows only part of a model on it, a larger UMA frame
  buffer in the firmware setup gives it more. For drivers and offloading, see each server's own
  documentation: Ollama's GPU page, LM Studio's GPU offload setting, llama.cpp's build options
  and `-ngl` (`llama-server -m <model.gguf> -ngl 99 --jinja -c 32768`), and vLLM's installation
  guide.

- **Images.** Set `vision = true` on a provider whose model reads images, so that the agent gets
  screenshots. For `kind = "openai"` it is off unless set.
- **`[agent] local_only = true`** refuses every endpoint that is not on this machine
  (`127.0.0.1`, `[::1]` or `localhost`): in `config.toml` as a config error, in the picker, and
  for a kept conversation's provider. A server on another computer of your network counts as
  hosted: it needs `https://`, and Vimma asks for a key for it. An SSH tunnel to a port on
  `127.0.0.1` makes it local.
- **Older results** (`[agent] keep_results`). The agent sends the latest tool results whole and
  only the first line of older ones, in blocks. Unset, it keeps 20 for a provider on this
  machine, where each block left out makes the server read the conversation again, and 6 for a
  hosted one, where every token is paid for. A value you set applies to every provider; `0`
  sends every result whole.

**What a model needs.**

- **Tool calls.** The agent acts only through tool calls that the server returns as such. A
  model that writes them as text, or a server started without tool support (llama.cpp without
  `--jinja`, vLLM without `--enable-auto-tool-choice`), gets nothing done.
- **Context.** A ten-item shopping list needs about 19,000 tokens on the shortest path the
  tools allow, so give a local model at least 32,768.
- **Speed.** That shortest path takes 23 tool calls for ten items, and a model takes more. A
  model turn reads the whole conversation, so Vimma's instructions tell the model to put steps
  that do not depend on each other in one turn, such as several API calls. They also tell it to
  work in one tab, loading each item's search into the tab it already uses, so a shopping list
  leaves you one tab rather than one per item. The calls of a turn still run one at a time, each
  asked and limited on its own, and a question in the middle of a turn holds back the calls after
  it until you answer.

The [model bench](agent-bench.md) is what Vimma knows about models, measured on one laptop CPU
without a GPU. There, qwen2.5 at 1.5B and 7B completed no list, a 27B model reached the time
limit at about 90 seconds a step, and a 35B mixture-of-experts model completed the ten-item list
in a run of 35 steps and 17 minutes. The bench ran no model on a GPU and no hosted model,
so it says nothing about them. To measure your own model on the same ten lists and local shop,
run the bench from a checkout of the repository with a Vimma build and Xvfb
([runbook](runbook/testing.md#the-agent-model-bench-npm-run-agent-bench-spec-builtin-agent)), with the
endpoint and model of your server:

```sh
npm run agent-bench -- --artifact --provider openai --endpoint http://127.0.0.1:8000/v1 \
  --model Qwen/Qwen3-14B --runs 3 --max-steps 100 --out my-model.json
```

**Hosted APIs by key.** Anthropic's Messages API (`kind = "anthropic"`), or an OpenAI-compatible
endpoint over `https://` (`kind = "openai"`). Add one with `add: Anthropic (Messages API)` or
`add: OpenAI-compatible endpoint` in the picker, or list it:

```toml
[agent]
default = "anthropic"

[[agent.providers]]
name = "anthropic"
kind = "anthropic"
endpoint = "https://api.anthropic.com"
model = "claude-sonnet-4-5"

[[agent.providers]]
name = "openai"
kind = "openai"
endpoint = "https://api.openai.com/v1"
model = "gpt-4.1"
```

- **The key.** A listed provider without a key shows `no key · Enter adds one` in the picker,
  and its first task asks for the key before anything is sent. You paste it into a masked field
  in the window, which has no reveal button and gives up nothing to copy. The key is kept in
  Firefox's login storage for that provider and its endpoint's address, so a provider whose
  endpoint changes in `config.toml` is not sent it. It is encrypted there with the key Firefox
  keeps for saved payment cards, which lives in your desktop keyring through libsecret (on
  macOS, in the Keychain), so a copied profile or a password export is of no use without it. On
  a Linux system without libsecret that key lives in the profile instead: the API key is then
  protected as Firefox's saved passwords are, by a primary password if you set one, and is
  otherwise readable by anything that can read your profile. The picker then shows
  `key stored · ends …a1b2`; `x` there deletes it, and changing a key means deleting it and
  entering the new one.
- **Prices.** A hosted model is paid for: `[agent] max_cost` stops a task at that cost once the
  provider has prices. When you add a hosted model in the picker, it asks, after the model,
  `price in/out per million (Enter skips)`: type the two prices from your provider's price list
  (`3 15`, or `3, 15`) and they are saved as the provider's `price_in` and `price_out`. A model
  on this machine is not asked, nor is a server on this machine that forwards to a paid model (a
  local proxy): set its prices in `config.toml`. Without prices, the header's second line ends
  with `no prices: max_cost off`; adding `price_in` and `price_out` to the provider turns the
  limit on for the conversations that pick it next.

**Switching.** The picker (`Esc`, then `m`) changes the open conversation's model and sends
nothing. `Enter` uses the selected model, and new conversations use it too until a restart; `D`
uses it and writes it to `config.toml` as `[agent] default`, which new conversations use after a
restart.

**Claude Code, Codex, Gemini CLI and Mistral Vibe** run as programs on your computer rather than as
models Vimma calls,
so they are not set up by endpoint: see
[Using an agent CLI in the chat window](#using-an-agent-cli-in-the-chat-window).

### Agent tools and CLIs

An agent tool you already use, such as a coding agent in a terminal, works in the agent
workspace through `vimma-ctl mcp`. These sections cover connecting one, running a CLI from the
chat window or a script, when Playwright fits better, and how long a call waits.

#### Connecting an agent's tool

`vimma-ctl mcp` is the MCP server your agent's tool starts. It speaks MCP over its standard input
and output, connects to Vimma as an agent (never with full control), and offers twenty-two tools:

| Tool                | What the agent can do                                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `vimma_plan`        | Ask you once for [its task and the sites it will use](#an-agents-plan); it asks every time.                                  |
| `vimma_tabs`        | List the agent workspace's tabs: id, address, title, whether it is loading.                                                  |
| `vimma_read_page`   | Read a tab's overview, then a section, words or a range of its text, marked as untrusted web content.                        |
| `vimma_open`        | Open an http or https address in a new background tab there, or in one of its tabs.                                          |
| `vimma_close_tab`   | Close one of its tabs.                                                                                                       |
| `vimma_keys`        | Scroll, find text, follow a link, go back and forward or up a level in one of its tabs, with Vimma keys.                     |
| `vimma_show`        | Show you one of its tabs: under a grant the tab is marked for you, and `y` on its line switches your window there.           |
| `vimma_elements`    | List the buttons, fields and links on screen in one of its tabs, with labels; never a password's value.                      |
| `vimma_activate`    | Click or double-click a button, link or checkbox from that list; forms with text or personal details ask, paying is refused. |
| `vimma_fill`        | Fill fields from that list, never passwords, card numbers, one-time codes or files.                                          |
| `vimma_screenshot`  | See what one of its tabs shows, as an image, with that list's labels drawn on it if it asks.                                 |
| `vimma_console`     | Read one of its tabs' script errors, console messages and requests, with secrets redacted.                                   |
| `vimma_bookmarklet` | Run one of your bookmarklets in one of its tabs, by title, only if you allow it; it asks every time.                         |
| `vimma_hover`       | Hover an element from that list, so the page shows what it shows only under the mouse.                                       |
| `vimma_press`       | Press `Enter`, `Escape`, `Tab`, `Space` or an arrow on an element from that list; it types nothing.                          |
| `vimma_wait`        | Wait up to 30 s until a text or a matching element appears or goes, or a listed element changes, on one of its tabs' pages.  |
| `vimma_inspect`     | Read fixed facts about one element from that list: tag, a few attributes, box, visibility, styles.                           |
| `vimma_api_find`    | List the [APIs you set up](#apis-for-agents), and find an operation of one.                                                  |
| `vimma_api_call`    | Call an operation of such an API; a call that changes something asks.                                                        |
| `vimma_api_propose` | Ask you to add a service's API, to try or to keep; it asks every time.                                                       |
| `vimma_api_record`  | Ask you to [record a site's API](#telling-an-agent-to-record-a-sites-api); it starts under a grant, and asks without one.    |
| `vimma_batch`       | Run [several of these steps in one call](#several-steps-in-one-call), each asked as if it came alone.                        |

1. Use the `vimma-ctl` that came with Vimma, so it is updated with it: it is on your `PATH`
   from the `.deb`, the `.rpm`, the Arch Linux package and Homebrew; for the tarball, the
   AppImage and the `.dmg`, see [Installing](#installing) for where it is. With the tarball or
   the `.dmg`, give your tool its full path instead of `vimma-ctl` in the commands below if it
   is not on your `PATH`.
2. In Vimma, `:mcp on` and `y`. Leave full control (`vimma.control.enabled`) off: agents do not
   need it ([why](#what-vimma-protects-and-what-it-does-not)).
3. Add the server to your tool, with one of the commands below. Each was run against the version
   named, on Linux; each tool's `mcp list` then showed the server.

   ```sh
   claude mcp add --transport stdio --scope user vimma -- vimma-ctl mcp
   codex mcp add vimma -- vimma-ctl mcp
   copilot mcp add vimma -- vimma-ctl mcp
   ```

   - **Claude Code** (2.1.287). `--scope user` makes it available in every project; without it,
     only in the current one. A project can also list it in `.mcp.json`, in the format below.
   - **Codex CLI** (0.160.0). The command writes this to `~/.codex/config.toml`, which you can
     also edit by hand:

     ```toml
     [mcp_servers.vimma]
     command = "vimma-ctl"
     args = ["mcp"]
     ```

   - **GitHub Copilot CLI** (1.0.98). The command writes `~/.copilot/mcp-config.json`; `/mcp add`
     inside Copilot does the same. Claude Code's `.mcp.json` and Copilot's file take the same
     entry (Copilot adds `"type": "local"` and `"tools": ["*"]`, which it also accepts missing):

     ```json
     { "mcpServers": { "vimma": { "command": "vimma-ctl", "args": ["mcp"] } } }
     ```

   - **opencode** (2.0.32). `opencode mcp add vimma -- vimma-ctl mcp` adds it to `opencode.json`
     in your project (`--global` for every project); or add this to `opencode.json` yourself
     (or `~/.config/opencode/opencode.json`):

     ```json
     { "mcp": { "vimma": { "type": "local", "command": ["vimma-ctl", "mcp"], "enabled": true } } }
     ```

     Leave out its `timeout` setting: set, it also limits each tool call
     ([Timeouts in agent tools](#timeouts-in-agent-tools)).

   For a profile other than your default one, the command is `vimma-ctl --profile DIR mcp`.
   For a model that runs on your own machine, `vimma-ctl mcp --tools core` lists the tools most
   tasks use (open, read, list, click, fill, keys, wait, tabs, close, show, plus a plan and a
   batch) in short texts, about 2,600 tokens with its instructions instead of about 12,000, so a
   slow model starts its first step minutes sooner and keeps more of a small context for the
   task. Everything it asks and refuses stays the same; a tool it leaves out (hover, press,
   console, inspect, a screenshot, bookmarklets, the API tools) is refused with a line that says
   to start `vimma-ctl mcp` without `--tools core`. `vimma-ctl mcp` takes no other option: it
   refuses `--timeout` and `--json`, since each call waits for your answer.

4. Ask the agent, for example "open https://example.com in Vimma's agent workspace and tell me
   its heading". The first call waits for your answer on the
   [question line](#answering-an-agent), and the agent says it is waiting: `y` allows that one
   call, and `a` lets the agent work without asking until it quits, except where
   [a grant still asks](#what-a-grant-covers).

- **What the agent gets.** A read comes back as a line saying where the text is from and that it
  is untrusted, then the text between `<untrusted-web-content>` delimiters a page cannot close.
  A denial comes back as `The user denied this request in Vimma.`, and a question nobody
  answers within `[mcp] ask_timeout` (50 s) as `No answer in Vimma within 50 s; treated as
denied.` Codex CLI gives up on a tool call
  after 300 s by default in 0.172.0 and 60 s in older versions (`tool_timeout_sec`): raise it if
  you raise `ask_timeout`.
- **When it cannot reach Vimma**, the call says what to do:
  `Vimma could not do it: Vimma is not running…`,
  `Vimma could not do it: MCP is off in Vimma: run :mcp on…`, or
  `Vimma could not do it: this Vimma is too old for MCP…`. `initialize` and the tool list work
  without Vimma, so the tool shows the server as connected either way.
- **Every refusal has one form.** What went wrong, a colon, and what to do next, such as
  `Vimma could not do it: label "sd" is gone (the page removed it): call vimma_elements again.`
  A refusal of the arguments names the tool to call again:
  `Vimma could not do it: the arguments were refused (url must be a string): correct them and call vimma_open again.`
  A denial keeps its own words, so the agent can tell your no from a failure.
- **One connection per agent session.** It opens at the agent's first call and stays while the
  session runs; `◇ agent` in the status bar shows it. Grants belong to it: when the session ends
  (or Vimma restarts), they end, and the next session asks again.
- **Cancelling** a call in the agent (`Esc` in Claude Code) takes its question off the line.
- **An older `vimma-ctl`.** A `vimma-ctl` older than Vimma still works, with the tools it knows,
  since Vimma checks every request whichever client sends it. When the agent connects, Vimma
  says so once its first question is answered:
  `vimma-ctl 0.1.7 is older than Vimma 0.1.8: agents get fewer tools until you update it`.
  `vimma-ctl mcp` tells the agent too, in its instructions and at the top of its first answer,
  so neither of you takes a missing tool for one Vimma lacks. A `vimma-ctl` built before releases
  shipped it names no version, and the notice says `vimma-ctl is older than Vimma`. Point your
  tool at the `vimma-ctl` that came with Vimma (step 1) to end it.

To use Claude Code without a terminal and without `:mcp on`, run it from Vimma's chat window
instead: see [Using an agent CLI in the chat window](#using-an-agent-cli-in-the-chat-window).

#### Using an agent CLI in the chat window

If you already use an agent CLI, Vimma's chat window can run it for you, headless: you write the
task in Vimma, the CLI does the work on its own login (a plan of its vendor works, no API key),
and in the browser it reaches only the agent workspace, through the same questions and grants as
any agent. You need no terminal and no `:mcp on`. The CLIs it runs so far, and what is particular
to each, are under [Supported CLIs](#supported-clis); everything else here holds for every one.

**Quick start.**

1. Install the CLI and log in to it once in a terminal, as its own documentation says (for
   Claude Code, [its setup page](https://docs.anthropic.com/en/docs/claude-code/setup); then run
   `claude` and `/login`; for Codex, `codex login`; for Gemini CLI, `gemini` and its sign-in; for
   Mistral Vibe, `vibe --setup`). Vimma runs the same program with the same login.
2. Press `ctrl+b i` (or type `:agent`): the chat window opens beside the page.
3. Press `Esc`, then `m`, for the model picker, move to `add: agent CLI (…)` with `j` and press
   `Enter`. Vimma looks for each supported CLI's program on your `PATH` (on macOS, the one your
   terminal has), only now, and lists what it finds with its version and full path, such as
   `claude 2.1.303 · /home/you/.local/bin/claude`.
   A CLI slow to start, as on its first start after an install, is listed as
   `codex gave no version in 5 s · <path>` and can still be picked. Press `Enter` on it.
4. The prompt line asks `agent model:` with the CLI's suggested model filled in (`sonnet` for
   Claude Code). Press `Enter` to keep it, type another model the CLI takes, or clear it to leave
   the choice to the CLI's own default model. The notice confirms it, for example
   `agent: claude · sonnet · saved to config.toml as [agent] default`.
5. Write your first task and press `Enter`. Before it is sent, the window says that page text,
   field values, screenshots and your messages go to the CLI, which sends them to its model, and
   that the CLI keeps its own tools; press `y` to send.
6. While it works, the transcript shows the CLI's replies, the questions its steps in the
   browser raise (the other steps are counted on one `working` line and listed in `:mcp log`),
   and a `◆` line for each use of its own tools; the status bar shows
   its steps and tokens. Writing in the input while it works adds an instruction to the running
   task (Codex, Gemini CLI and Mistral Vibe take it as the next task, once this one is done). `Esc`, then `s`, stops it. The task's last line says how it ended, with the cost the CLI reported:
   `done · ≈ $0.41 (claude-code estimate)`.
7. To change the model later, press `Esc`, then `m`: the picker lists the CLI's models
   (`claude · opus`, `claude · haiku`, …) and `claude · other model…`. `Enter` switches the open
   conversation and new ones until Vimma restarts; `D` keeps the choice in `config.toml`.

The rest of this section is the reference: what you need before the first task, setup and the
picker in full, the `config.toml` form, what runs where, budgets and cost, and what the window's
messages mean.

**Before you start.**

- Vimma runs `vimma-ctl` with each task, as the CLI's only way into the browser, and uses the one
  next to Vimma's own binary. Every release puts it there: `/usr/lib/vimma/vimma-ctl` from the
  `.deb` and `.rpm`, `/opt/vimma/vimma-ctl` on Arch Linux, `vimma/vimma-ctl` in the tarball,
  inside the AppImage, and `Vimma.app/Contents/MacOS/vimma-ctl` on macOS. A link to it on your
  `PATH` does not count. For a build from source, set the pref `vimma.agent.cli.vimmaCtl` in
  `about:config` to the full path of the `vimma-ctl` you built
  (`tools/vimma-ctl/target/release/vimma-ctl`); `npm start` builds it and sets the pref for you.
- Agent CLIs are on by default. Setting `vimma.agent.cli.enabled` to `false` in `about:config`
  turns them all off: none is listed, set up or started.

**Setting it up from the window.** `ctrl+b i` (or `:agent`) opens the window; `Esc`, then `m`,
lists the providers. Pick `add: agent CLI (…)`, which names the CLIs Vimma supports: Vimma looks
for each one's program on your `PATH` (only now, never in the background) and lists what it
finds with its version and full path, for example
`claude 2.1.303 · /home/you/.local/bin/claude`. When `PATH` holds a version manager's shim (mise,
asdf, volta, aqua and the like: a link named `claude` to a program that picks the tool by the
name it is started as), the row says `agent CLI (mise shim)` and the notice line the whole of
it, `claude 2.1.314 · /home/you/.local/share/mise/shims/claude · a mise shim (runs /usr/bin/mise as claude)`,
and a copy of the CLI itself further along `PATH` is listed instead when there is one. A shim
works: Vimma runs the path as `PATH` holds it, link included, so the shim sees the name `claude`,
and an upgrade behind the link needs no new setup. `Enter` picks one, and the prompt line asks
`agent model:` with the CLI's suggested model filled in: keep it, type another model the CLI
takes, or clear it to leave the choice to the CLI's own default model. A model that starts with
`-`, holds a tab or a line break, or is longer than 200 characters is refused there. The path is
kept in the pref `vimma.agent.cli.<cli>.path` (`vimma.agent.cli.claude-code.path`), never in
`config.toml`, and is checked before every task (see "Its program is refused" below). The
provider is added to `config.toml` with its model, and becomes `[agent] default` when you had
none.

On macOS, an app started from the Dock, Finder, Spotlight or `open` does not get the `PATH` your
terminal has, only `/usr/bin:/bin:/usr/sbin:/sbin`. So that setup finds the CLI where your
terminal does, Vimma asks your login shell (the one `$SHELL` names: zsh, bash, sh or fish) for
its `PATH`, once per session, the first time setup looks or a task starts: it reads `.zprofile` and
`.zshrc` as a new terminal does, so the folders nvm, mise, asdf or an installer added there are
searched. It then searches Vimma's own `PATH`, `~/.local/bin`, `/opt/homebrew/bin` and
`/usr/local/bin`, and the CLI runs with that same `PATH`, so a CLI that needs `node` finds it as in
your terminal. When the shell takes longer than 10 s to answer, or other users could change its
file, Vimma searches the rest without its answer until it restarts. A Vimma started from a
terminal already has that terminal's `PATH`, so it uses it as it is and asks no shell. On Linux,
Vimma uses its own `PATH`, which a desktop session takes from your login.

**Choosing the model.** Once a CLI is set up, `Esc`, then `m`, lists one row for each model Vimma
knows the CLI takes, under the provider's name (`claude · opus`), a row for the CLI's own default
model (`claude · its default model`), and a row `… · other model…` that asks for any other model
on the prompt line, under the same rule as setup. The model `config.toml` names is marked `config.toml`, and the open
conversation's `in use`. `Enter` uses the model for the open conversation and for new ones until
Vimma restarts; `D` also keeps it, adding it to `config.toml` as a provider of its own
(`claude-2`) and making it `[agent] default`. The list is Vimma's own: the CLI is not started to
show it. A running task keeps the model it started with. A conversation started with another
provider can be switched to a CLI the same way.

**Or in `config.toml`.**

```toml
[agent]
default = "claude"

[[agent.providers]]
name = "claude"
kind = "cli"
cli = "claude-code"   # which CLI: see Supported CLIs
model = "sonnet"      # optional: the CLI's own model option; unset, its default
max_minutes = 30      # optional: the longest one task may run (1 to 1440, default 30)
```

A CLI provider names no program, arguments or environment: a `command`, `path`, `args`, `env` or
`endpoint` key in one is an error. The program is the one you picked in the window, so set it up
there once even when the provider is in `config.toml`. With `[agent] local_only = true` a CLI
provider is refused, because Vimma cannot see where a CLI sends what it reads.

A `cli` this version of Vimma does not know, such as one a newer version added, is not an error:
that provider is left out, the status bar names its line, and the rest of `config.toml` applies.
A `config.toml` shared between machines on different versions keeps working on each.

**What happens when you send a task.**

- The first task of a conversation says where data goes and asks `y`: page text, field values,
  screenshots and your messages go to the CLI, which sends them to the model it is set up for.
- The CLI runs in a new empty folder of yours (in `$XDG_RUNTIME_DIR`, else
  `~/.cache/vimma-agent-cli`), removed when the task ends, with no shell around it. Each task is
  a new run given the conversation so far; the CLI keeps no session of its own.
- **Follow-ups need no second read.** The next task also gets the pages the CLI read before,
  so "make the table shorter" works from the page it already read instead of opening it again.
  Vimma keeps the newest read of each of the conversation's tabs in memory only, up to 100,000
  characters in all, and never writes them to disk. `C` (`:agent clear`), choosing another model,
  closing the tab, deleting the conversation and restarting Vimma drop them.
- In the browser it has only Vimma's tools, on the conversation's own agent tabs. Sending with
  `Enter` grants the conversation for that task, so steps run without asking; with
  `[mcp] ask = "sends"` sending a form with text or personal details still asks, `vimma_show`
  marks the tab for you instead of switching to it, and a payment step is refused and left to you. Each step is in `:mcp log`, from Vimma's own record, and each question it raised is a line in the transcript. Its questions in the
  status bar name the CLI and the conversation
  (`▲ claude-code ("Weekly groceries") wants to send a form: …`), so you know which program asks,
  and so do the notices after your answer (`stopped a form to shop.example by
claude-code ("Weekly groceries")`); in the conversation's own window the question names the CLI alone,
  and `:mcp log` rows say `claude-code · Weekly groceries`. A model provider's conversation is
  named `built-in` in the same places.
- **Its own tools are outside Vimma's gate.** The CLI keeps the shell, file and web tools its own
  settings allow. Vimma does not approve, refuse or confine them: they act with your rights. The
  header lists the ones it reported for the run (`its own tools: Bash, Read, Write, WebFetch +3`)
  and the transcript's `run started` line counts them (`its own tools: 27`); `Enter` on that line
  in normal mode lists them all. Each use is a line marked `◆` with the tool and one argument,
  cut to fit (`◆ claude-code ran its own tool: Bash "ls ~/Downloads"`), with
  `refused by its settings` when its settings said no; `Enter` on it shows the tool's whole input.
  When Claude Code refused a call because no rule of its settings allowed it, the line also says
  what to add and where, so that allowing it is one edit: `refused by its settings; to allow it,`
  `add "Bash(rm -f notes.txt)" to permissions.allow in ~/.claude/settings.json` (in
  `$CLAUDE_CONFIG_DIR/settings.json` if you moved its folder). The rule allows only that call:
  the exact command, the file, or the site. A shell command that names a file or folder outside
  the run's folder (`ls ~/Downloads`) needs a rule for that path too, which depends on the
  command, so its line names none. Vimma never changes the CLI's settings itself. A page that
  steers the model can make it use its own tools, so allow only what you would allow it in a
  terminal.
- A message you send while it works is added to the running task, marked
  `(added during the task)`. A CLI that cannot take one mid-task (Codex) gets it as the next task
  once this one is done, marked `(sent after the running task)`; several such messages go as one
  task. When the running task is stopped, fails or meets a limit instead, they are not sent, and
  the transcript says so (`the message sent after the running task not sent: the task was
stopped`): send it again if it still applies. `s` (or `:agent stop`) stops it: its access to the browser ends first, then the CLI gets 3 s to exit
  before it is killed, and the task's last line says `stopped by you`. A shell command it started
  may outlive the stop.

**The CLI's own tools: web search and others.** Vimma runs the CLI without its terminal, in a
mode where any tool of its own that was not allowed in advance is refused, since nobody is there
to answer its question (for Claude Code, `--permission-mode dontAsk` with only Vimma's tools,
`mcp__vimma`, allowed). A task that wants the CLI's own web search or page fetch then meets a
refusal, unless the CLI's settings allow that tool.

- **Search and read through Vimma.** Each task tells the CLI that web searches and reading pages
  go through Vimma's tools in the agent workspace: it opens a search engine's results page with
  `vimma_open` and reads it with `vimma_read_page`. That way the steps stay under Vimma's questions
  and grants, show in the transcript, and use the conversation's own cookies, never yours. Ask for
  it in the task when it does not ("search the web in Vimma for …").
- **Or allow the CLI's own tool, in the CLI's settings.** Vimma passes no setting of its own for
  it; the CLI reads its usual settings, and the form for each is under
  [Supported CLIs](#supported-clis). Such a setting applies to every session of that CLI, in a
  terminal too.
- **What that allows.** The CLI's own tools are outside Vimma's gate. A web search tool sends its
  queries to a search service and, in live mode, can open a page the model names, so it can
  carry what the model saw to any website. A fetch tool or a shell acts with your rights and can
  send what you can read to any website or to the model's provider, and file tools can pass it
  to the model's provider. A page that steers the model can make it use any tool you allowed, so
  allow them only as you would in a terminal.

**Budgets and cost.** `[agent] max_steps`, when you set it, counts the steps that reach the
browser and `max_tokens` the tokens the CLI reports, its cache reads a tenth as for a hosted
provider (Claude Code reads its cached prompt again on every model call); `max_minutes` stops a
task that runs too long, leaving out the time a checkpoint waits for your answer. The cost
runs on your own login or plan. A cost the CLI reports is its own estimate, at list prices even on
a plan, so it is not a bill: the status bar shows it while the task runs (`≈ $0.41 (claude-code)`),
and the task's last line keeps it once the task ends (`done · ≈ $0.41 (claude-code estimate)`).
`[agent] max_cost` does not apply to it.

**Saved conversations keep their provider.** A conversation you reopen still uses the provider it
was started with. To use a CLI, start a new conversation with `Esc`, then `n`, or switch the open
one with `Esc`, then `m`.

**When something goes wrong.** The window's notice line, or the task's last line, says what
stopped it. `<cli>` is the CLI's name in `config.toml`, such as `claude-code`:

- `<cli> is not available: its program is not set up, gone or refused; add: agent CLI in this
list finds it again` (the row reads `not available`): the program Vimma stored was moved,
  updated to another path or fails a check below. Pick `add: agent CLI (…)` again.
- `no agent CLI found on PATH (looked for …); install one and log in to it first`: install the
  CLI, or start Vimma from a shell whose `PATH` has it (a version manager such as mise may add it
  only in your shell). On macOS, check that `$SHELL -l -i -c 'printenv PATH'` in a terminal
  prints, within 10 s, a `PATH` that holds the CLI's folder.
- `stopped: <cli> is not set up: m in the window finds it`: `config.toml` names the provider, but
  its program was never picked in the window on this profile. `Esc`, `m`, then
  `add: agent CLI (…)`.
- `stopped: vimma-ctl is not next to Vimma`: a build from source, or a copy of Vimma without its
  `vimma-ctl`. Set `vimma.agent.cli.vimmaCtl` as in "Before you start".
- `stopped: <cli> could not start vimma-ctl`: the CLI could not start the `vimma-ctl` it was
  given; check that the file runs (`vimma-ctl --version`).
- `stopped: <cli> wrote a reply over 1 MiB, more than Vimma reads: ask for a shorter answer`
  (or `a message`, `a tool call`, with what to ask for): the CLI wrote a single line too long
  for the chat to read. A long tool result, such as a screenshot or a long page, does not stop a
  task: Vimma skips the CLI's copy of it, which the chat does not show.
- **Its program is refused.** `<cli> at <path> is refused: <why>`, or
  `vimma-ctl at <path> is refused: <why>`, means the file fails one of the checks Vimma makes
  before running it, because a file another user can replace would run their code as you. A
  path that is a link is followed to its file, and every link on the way and every folder it
  passes through is checked as the file's folders are:
  - `it does not exist; add: agent CLI finds it again`: the stored path no longer leads to the
    program, often because an upgrade removed the version it named. Pick `add: agent CLI (…)`
    again.
  - `it is mise, which runs claude only through a link named claude; add: agent CLI finds it
again` (with your version manager's program and your CLI's name): Vimma 0.1.13 stored the
    program a shim leads to, which cannot tell which tool to run when started under its own
    name. Pick `add: agent CLI (…)` again; Vimma then keeps the shim itself.
  - `its path is not absolute`, `it is not a regular file`, `it is not executable`: the stored
    path no longer leads to the program.
  - `it is owned by another user` (only yours or root's are run), `other users can write it`
    (group or others have write permission: `chmod go-w <path>`).
  - `a folder it is in is owned by another user`,
    `a folder it is in can be written by other users`: a folder above the file, up to `/`, is
    another user's, or writable by others without being sticky as `/tmp` is. Install the CLI
    under your home folder (`~/.local/bin`) or a system folder instead.
  - `a link on its path is owned by another user`: a link on the way to the file is another
    user's, who could point it elsewhere. The folders above the
    `vimma-ctl` next to Vimma's binary are not checked, since they hold Vimma itself; its own file
    is.
- `stopped: <cli> exited (<code>): <its last error line>`: the CLI stopped with that error, for
  example when it is not logged in (see its entry under Supported CLIs); the line under it then
  gives the CLI's own way to log in, such as `run claude /login`.
- `stopped by you`, `stopped: 30 minutes, the limit of max_minutes` or
  `stopped: 500 steps, the limit of [agent] max_steps` (when you set it): Vimma ended the CLI,
  for that reason.
  Vimma names every stop it makes, so a line such as
  `stopped: claude-code exited (143): ended by a signal Vimma did not send` means another program
  (or the system, short of memory) ended the CLI.
- `stopped: <cli> at <path> exited (<code>): <its last error line>`: the program exited before
  it printed anything, so it most likely did not start as the CLI at all; the line names the
  program that ran. Check that `<path>` is the CLI (`<path> --version`), or pick
  `add: agent CLI (…)` again.
- `an agent CLI may send page text off this machine ([agent] local_only)`: `[agent] local_only`
  is on; pick a local model or turn it off.
- `agent: the model "…" is not a model name: it cannot start with "-"` (or
  `it has control characters`, `it is longer than 200 characters`): type a model name as the CLI
  takes it; the prompt line keeps what you typed to correct.
- `agent CLIs are turned off (vimma.agent.cli.enabled)`: the pref is `false`; set it to `true`.
- `stopped: <cli> did not list its MCP servers: …`, or `stopped: codex's configuration has an
MCP server named vimma_chat, Vimma's own`: see Codex under Supported CLIs.

##### Supported CLIs

**Claude Code** (`cli = "claude-code"`, from version 2.1.303):

- Program: `claude` on your `PATH`. Log in with `claude`, then `/login`; a Claude plan or an
  Anthropic API key in Claude Code both work.
- Models: setup suggests `sonnet`; the picker lists `sonnet`, `opus`, `haiku` (Claude Code's
  aliases for its newest model of each family) and Claude Code's own default model, and
  `other model…` takes a full model name such as `claude-opus-4-1`.
- Its own tools follow `~/.claude/settings.json` and its permission rules. To let it use its own
  web search in Vimma's runs, add an allow rule to `~/.claude/settings.json`
  (`$CLAUDE_CONFIG_DIR/settings.json` when that is set), which applies to all its sessions:

  ```json
  { "permissions": { "allow": ["WebSearch"] } }
  ```

  `WebFetch` (or `WebFetch(domain:example.com)` for one site) allows its page fetch the same way;
  see "The CLI's own tools" above before you do.

- It reports tokens and a cost, and a message sent during a task reaches it within that task.
- Not logged in: `stopped: claude-code exited (1): Invalid API key · Please run /login`; run
  `claude` in a terminal and `/login`.

**Codex** (`cli = "codex"`, from version 0.163.0):

- Program: `codex` on your `PATH`. Log in with `codex login`; a ChatGPT plan or an OpenAI API key
  both work.
- Models: setup leaves the model empty, for Codex's own default; the picker lists
  `gpt-6-astra`, `gpt-6.1-sol` and `gpt-6-luna` (Codex 0.163.0's presets), and `other model…`
  takes any model your Codex takes.
- Its own tools follow `~/.codex/config.toml`: its sandbox (`sandbox_mode`, read-only by default
  for `codex exec`), approvals and shell environment. Vimma passes none of those, so the header
  says `its own tools: as its configuration allows`; Codex does not report which sandbox a run
  has. Its commands get `VIMMA_AGENT_TICKET` and `VIMMA_AGENT_PORT` set empty, and the rest of
  your `shell_environment_policy` stays as it is.
- Vimma gives it one MCP server of its own, `vimma_chat`, and turns off by name each server of
  your configuration (it runs `codex mcp list --json` first, from the same program, for their
  names), and Codex's apps, plugins and installs of a skill's MCP server. So the `vimma` server you may have added for a terminal
  (Using Vimma from an agent) stays in `config.toml` but is off in these runs. A server named
  `vimma_chat` stops each task with `codex's configuration has an MCP server named vimma_chat,
Vimma's own`; rename it. A call to any server other than Vimma's ends the task.
- Each shell command and each file change is a `◆` line
  (`◆ codex ran its own tool: shell "/usr/bin/bash -lc 'ls ~/Downloads'"`,
  `◆ codex ran its own tool: apply_patch "add /run/user/1000/vimma-agent-cli/…/notes.txt"`). Codex reports no refusal of
  its own tools, so a command its sandbox stopped still shows as run.
- It reports tokens and no cost. It cannot take a message during a task: a message you send
  then waits for the next task (see "What happens when you send a task"). `--ephemeral` keeps no
  session file, but Codex still updates its own state in `~/.codex`.
- Not logged in, or a key its provider refused: `stopped:` with Codex's own error, such as
  `unexpected status 401 Unauthorized`; run `codex login` in a terminal.

**Gemini CLI** (`cli = "gemini"`, from version 0.66.0):

- Program: `gemini` on your `PATH`. Sign in by running `gemini` once in a terminal; a Google
  account, a Gemini API key or Vertex AI all work, as your Gemini CLI settings choose.
- Models: setup leaves the model empty, for Gemini CLI's own default (its router, which picks a
  model for each request); the picker lists `pro`, `flash` and `flash-lite` (Gemini CLI's aliases
  for its newest models), and `other model…` takes a full model name such as `gemini-2.5-pro`.
- Its own tools follow your Gemini CLI settings and policies. Run without a terminal, Gemini CLI
  offers its model only the tools that need no confirmation (reading and searching files, its
  web search) unless a policy of yours allows more, so the header says
  `its own tools: as its configuration allows`. A tool it did not offer, or that a policy
  refused, shows as refused on its `◆` line
  (`◆ gemini ran its own tool: run_shell_command "ls /"`).
- Vimma gives it one MCP server, `vimma_chat`, in a settings file in the task's own folder, and
  lets no other server start (`--allowed-mcp-server-names vimma_chat`), so the `vimma` server you
  may have added for a terminal (Using Vimma from an agent) stays in your settings but does not
  start. Its extensions are off for these runs (`-e none`), since they bring servers and tools of
  their own, and so are its subagents, yours and its built-in ones, since a subagent can start a
  server of its own. A call to any other server ends the task.
- Gemini CLI saves every conversation, page text included, under `~/.gemini/tmp`, and has no
  setting to stop it. After each task, Vimma deletes what Gemini CLI saved of it: its session
  file, its project folders in `~/.gemini/tmp` and `~/.gemini/history`, and its entry in
  `~/.gemini/projects.json`. It finds them by the task's own folder, so your other Gemini CLI
  projects and sessions are never touched. If Vimma or the computer stops during a task, the next
  start of Vimma deletes what that task left (on macOS, once the task's folder is a day old).
  If `~/.gemini/projects.json` is a link, as a dotfile manager makes it, Vimma leaves it as it
  is, so the tasks' entries stay in it; their folders still go. Gemini CLI's error reports, which also hold the
  conversation, go to the task's own folder, which goes when the task ends.
- If `vimma-ctl` does not start, Gemini CLI does not say so: the task runs without the
  browser's tools, and its reply says it could not reach them. Check that `vimma-ctl` is next to
  Vimma (or the pref `vimma.agent.cli.vimmaCtl`).
- It reports tokens and no cost. It cannot take a message during a task: a message you send
  then waits for the next task.
- Not signed in, or a key its provider refused: `stopped:` with Gemini CLI's own error, such as
  `gemini exited (145): [API Error: … API key not valid …]`; run `gemini` in a terminal to sign
  in again.

**Mistral Vibe** (`cli = "vibe"`, from version 3.2.9):

- Program: `vibe` on your `PATH` (Mistral's install script, or
  `uv tool install mistral-vibe`). Run `vibe --setup` once in a terminal: a Mistral account or a
  Mistral API key both work, and so does a model on your own computer that your Vibe
  configuration names as a provider (an `api_base` with `api_style = "openai"`). Vimma runs it
  with your Vibe configuration, so the same model answers in the chat window; `local_only` still
  refuses Vibe, as every CLI, since Vimma cannot see where Vibe sends a request.
- Models: setup leaves the model empty, for Vibe's active model; `other model…` takes any alias of
  your Vibe configuration (its `--model`).
- Its own tools follow your Vibe configuration and approval policy. Run without a terminal, a
  tool that would ask you (a shell command outside its allowlist, a write outside the task's
  folder) is refused, and shows as refused on its `◆` line
  (`◆ vibe ran its own tool: file_system.bash "ls /"`). The header says
  `its own tools: as its configuration allows`.
- Vibe's model finds Vimma's tools with its tool search and calls them from its code tool, so a
  task starts with a step or two of searching. Vimma puts its instructions for the model in an
  `AGENTS.md` in the task's own folder, and the task's first line says where the tools are.
- Vimma gives it one MCP server, `vimma_chat`, in a `.vibe/config.toml` in the task's own
  folder, which it trusts for that run only (`--trust`). Vibe has no option that leaves your
  other MCP servers out, so Vimma reads their names from `config.toml` and `config.d/*.toml` in
  your Vibe folder (`VIBE_HOME`, else `~/.vibe`) and turns each off by name for the run; it only
  reads those files and never changes them. A server named `vimma_chat` in them is replaced by
  Vimma's for the run. Mistral's hosted connectors are off for these runs, and a call to any
  other server, such as one an administrator's file adds, ends the task.
- No session is kept (`[session_logging] enabled = false` in the task's folder). Vibe still
  writes its own log (`~/.vibe/logs/vibe.log`) and a cache of each server's tool descriptions.
- Your `VIBE_*` variables (but `VIBE_HOME`) do not reach these runs, and Vimma sets its own,
  which also outrank lines in `~/.vibe/.env`, to keep sessions, connectors and your other
  servers off. An agent profile, a managed file or an administrator's configuration of Vibe's
  ranks above them: if Vibe's report shows one of them was on all the same, the task fails with
  `vibe's own settings (…) turned on …`, and when that was session logging the error says the
  session may be in Vibe's logs.
- **A question ends after 50 seconds.** Vibe gives up on a call to Vimma once the program that
  made it has run 60 seconds, with no setting for it. So that no step runs after Vibe has stopped waiting for it, a question of a
  Vibe conversation, a checkpoint included, ends unanswered after 50 seconds, as a question ends
  at `[mcp] ask_timeout`: the step does not run, the transcript says so, and Vibe's model reads
  that it was not answered. The model may ask again.
- It writes its tokens and cost to a report when it exits, so they show at the task's end:
  `done · ≈ $0.02 (vibe estimate)`. Tokens it read from its cache count a tenth toward
  `max_tokens`. It cannot take a message during a task: a message you send then waits for the
  next task. A task you stop is ended within 3 seconds, before Vibe writes its report, so it
  counts no tokens.
- If `vimma-ctl` does not start, the task ends with `stopped: vibe could not start vimma-ctl`.
  Check that `vimma-ctl` is next to Vimma (or the pref `vimma.agent.cli.vimmaCtl`).
- Not set up, or a key its provider refused: `stopped:` with Vibe's own error, such as
  `vibe exited (1): Invalid API key …`, and the hint `run vibe --setup`.
  <!-- process-wording: names the instruction file that Vibe reads from a run's folder -->

#### Running an agent CLI headless

Each of these tools can also take one prompt on its command line, run it without its terminal
interface and print the answer, so a shell script, an editor command or a keyboard shortcut can
start a task in the agent workspace. Headless means no terminal interface, not unattended: every
step still needs your answer on Vimma's [question line](#answering-an-agent), or a grant you gave
there, so keep Vimma where you can answer it (when it is not in front, it marks its window urgent
and notifies you).

- **Allow Vimma's tools up front.** A headless run has no terminal to ask you in, so each tool
  refuses a tool call it would otherwise ask about, before Vimma sees it. The commands below
  allow only the `vimma` server's tools; Vimma's own question remains the check on each step.
- **Answer the first question with `a`.** Later steps then run under the grant without asking,
  until the run ends ([What a grant covers](#what-a-grant-covers)). Each run starts its own
  `vimma-ctl mcp`, so its grant ends with it and the next run asks again. Sending a form with
  text or personal details, showing you a page, running a bookmarklet and the downloads that
  always ask still ask, except as [What a grant covers](#what-a-grant-covers) says, and a payment
  step is refused.
- **A denial or no answer.** The tool call comes back as an error, `The user denied this request
in Vimma.` or `No answer in Vimma within 50 s; treated as denied.`, and the agent says so in
  its answer. The run itself does not fail (Claude Code and Copilot CLI exit with status 0), so
  a script that needs to know reads the answer or the tool results (below), not the exit status.
- **One-off servers.** Each tool can take the server for one run only, without changing your
  configuration: put the JSON entry from [Connecting an agent's tool](#connecting-an-agents-tool)
  in a file (here `vimma.json`); for another profile, its `args` are `["--profile", "DIR", "mcp"]`.

The versions named are those the commands were checked against, on Linux.

**Claude Code** (2.1.303):

```sh
claude -p "Open https://example.com in Vimma's agent workspace and tell me its heading" \
  --allowedTools "mcp__vimma" --output-format json | jq -r .result
```

- `-p` (`--print`) runs the prompt and exits. `--allowedTools "mcp__vimma"` allows every tool of
  the server named `vimma`; `mcp__vimma__vimma_read_page` would allow that one tool. Without it,
  the call is refused and the JSON's `permission_denials` lists it.
- `--mcp-config vimma.json --strict-mcp-config` uses the server in `vimma.json` for this run and
  leaves out the servers of your other configuration.
- Its own web search is refused in a headless run unless allowed: add `WebSearch` to
  `--allowedTools` (`--allowedTools "mcp__vimma WebSearch"`) for one run, or to
  `permissions.allow` in `~/.claude/settings.json` for all. Or ask it to search through Vimma.
- `--output-format json` prints one object when the run ends: `result` is the answer.
  `--output-format stream-json --verbose` (it needs `--verbose`) prints a JSON line for each
  message as the run goes; a tool result is in a `user` message, with `"is_error": true` when
  Vimma denied it. To print only the steps that were denied or failed:

  ```sh
  claude -p "Open https://example.com in Vimma's agent workspace and tell me its heading" \
    --allowedTools "mcp__vimma" --output-format stream-json --verbose |
    jq -r 'select(.type == "user") | .message.content[]? | select(.type == "tool_result" and .is_error) | .content'
  ```

**Codex CLI** (0.163.0):

```sh
codex exec -c 'mcp_servers.vimma.default_tools_approval_mode="approve"' \
  "Open https://example.com in Vimma's agent workspace and tell me its heading"
```

- `codex exec` runs the prompt and exits, and never asks for an approval: a Vimma tool that is
  not marked read-only is refused (`MCP tool call requires approval, but approval policy is
never`) unless the server's `default_tools_approval_mode` is `"approve"`. `-c` sets it for this
  run; set under `[mcp_servers.vimma]` in `~/.codex/config.toml`, it applies to every session,
  and an interactive Codex then stops asking before Vimma does.
- Its own web search needs no approval and is on by default (`web_search = "cached"`, results
  from OpenAI's index); `-c web_search="live"` searches the live web and can open the pages the
  model names, and `-c web_search="disabled"` removes it. A run with the sandbox off, as with
  `--yolo`, searches live even when `"cached"` is set (checked with 0.163.0).
- For a server not in your configuration, add `-c 'mcp_servers.vimma.command="vimma-ctl"'` and
  `-c 'mcp_servers.vimma.args=["mcp"]'`.
- Codex gives up on a tool call after 300 s (`tool_timeout_sec`, in 0.172.0; 60 s in older versions); if you
  raise `ask_timeout`, add
  `-c mcp_servers.vimma.tool_timeout_sec=320` ([Timeouts in agent tools](#timeouts-in-agent-tools)).
- `--json` prints one JSON line for each event. A Vimma call is an `item.completed` event whose
  `item.type` is `mcp_tool_call`, with `status` (`completed` or `failed`), `result` and `error`.
  `-o FILE` also writes the final answer to `FILE`. Outside a Git repository, `codex exec` needs
  `--skip-git-repo-check`.

**GitHub Copilot CLI** (1.0.104):

```sh
copilot -p "Open https://example.com in Vimma's agent workspace and tell me its heading" \
  --allow-tool=vimma -s
```

- `-p` (`--prompt`) runs the prompt and exits. `--allow-tool=vimma` allows every tool of the
  `vimma` server; `--allow-tool='vimma(vimma_read_page)'` would allow one. Without it, the call
  is refused. `--allow-all-tools` is not needed for Vimma's tools, and would also let the run use
  the shell and edit files without asking.
- `--additional-mcp-config @vimma.json` adds the server in `vimma.json` for this run.
- Its own page fetch asks for each address, so in `-p` it is refused unless allowed:
  `--allow-url=example.com` allows one site, `--allow-all-urls` every one (checked with 1.0.105).
- `-s` (`--silent`) prints only the answer; `--output-format json` prints one JSON object for
  each event instead.

**opencode** (2.0.32):

```sh
opencode run "Open https://example.com in Vimma's agent workspace and tell me its heading"
```

- `opencode run` runs the prompt and exits. It reads the same `mcp` entry in `opencode.json` as
  the interactive opencode, and waits for your answer in Vimma as long as that entry sets no
  `timeout`.
- opencode allows MCP tools without asking unless a `permission` rule in `opencode.json` says
  `ask` or `deny`. Its tool names start with the server's name, so this allows Vimma's tools
  even where a broader rule asks:

  ```json
  { "permission": { "vimma_*": "allow" } }
  ```

  `opencode run --auto` approves every request that is not denied, including the shell and file
  edits, so a rule for `vimma_*` is the narrower choice.

- Its own `webfetch` and `websearch` tools run without asking, as most of its tools do, unless a
  `permission` rule names them (`{ "permission": { "websearch": "deny" } }`). The first web
  search asks once which search service to use, which `opencode run` cannot answer: the run
  ends with an error until you pick one in an interactive opencode (checked with 2.0.32).

- `--format json` prints opencode's events as JSON instead of formatted text.

**Without a separate program.** [Vimma's own agent](#vimmas-own-agent) takes a task in its chat
window, with no agent tool to start and no `:mcp on`: sending with `Enter` is the grant, and the
same checkpoints ask. It can also run Claude Code for you
([Using an agent CLI in the chat window](#using-an-agent-cli-in-the-chat-window)).

#### When to use Playwright instead

Vimma's agent tools are for tasks an agent does for you in your own browser: shopping, filling in
forms, bookings, looking things up. For testing your own site, CI, headless or parallel runs,
scripting a page, intercepting network requests, dragging or uploading files, use Playwright or a similar
tool against a throwaway browser profile, never your daily one: a profile driven that way gives
the agent every login and cookie in it, with no question before it sends or pays.

#### Timeouts in agent tools

A call waits for your answer up to `[mcp] ask_timeout` (50 s by default, 10 to 300), and
`vimma-ctl mcp` itself gives up after 390 s (the longest `ask_timeout`, plus time for a page to
load and for `vimma_keys` to run). The agent tool has its own limit on a call:

| Tool        | Its limit on a tool call                                                                                                                                                                                                                                                                                                                                | What to do                                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `MCP_TOOL_TIMEOUT` (about 28 hours unless set), or a server's `timeout` in `.mcp.json` (milliseconds); a call that gets no answer or progress for 30 minutes is aborted, unless the server's `timeout` or `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` says otherwise (checked with 2.1.332). A call still running after two minutes moves to a background task. | Nothing: Vimma answers first.                                                                                                |
| Codex CLI   | `tool_timeout_sec`: 300 s by default in 0.172.0, 60 s in older versions.                                                                                                                                                                                                                                                                                | If you raise `ask_timeout` past about 55 s, set `tool_timeout_sec` under `[mcp_servers.vimma]` above it (for example `320`). |
| Copilot CLI | `copilot mcp add` takes `--timeout MS`.                                                                                                                                                                                                                                                                                                                 | If calls end before you can answer, add the server again with `--timeout` above `ask_timeout` (in milliseconds).             |
| opencode    | 12 hours unless the server's `timeout` in `opencode.json` is set (milliseconds); set, it limits tool calls too. Starting the server and listing its tools have their own 30 s limit (checked with 2.0.32).                                                                                                                                              | Nothing, unless you set `timeout`: then set it above `ask_timeout` (for example `320000`).                                   |

When the agent tool gives up first, Vimma's question may still be on the line; answering it then
does nothing the agent sees.

A [`vimma_batch`](#several-steps-in-one-call) is one call to the agent tool however many steps
it holds, and each of its steps that asks waits for your answer within that call, so a batch can
take longer than any single call. When the agent tool gives up on it first, the question it waits
on is withdrawn and no later step runs.

**In Vimma's chat window** a checkpoint waits for your answer with no time limit
([Vimma's own agent](#vimmas-own-agent)), so Vimma gives an agent CLI it runs a limit of about 23
days on each call to Vimma (`timeout` for Claude Code and Gemini CLI, which otherwise give up
after 30 and 10 minutes; `tool_timeout_sec` for Codex and Mistral Vibe), and the `vimma-ctl mcp` it
runs waits as long. Mistral Vibe ends any call after 60 seconds whatever its setting, so its
questions end after 50 seconds (see [Supported CLIs](#supported-clis)). Codex's model can still end its turn while a call waits: with 0.172.0 one ended after about
9 minutes, and the task ends with it, its checkpoint withdrawn. Send the task again to go on.

### What an agent does on a page

An agent reads, clicks and types in its own tabs of the agent workspace, one tool call at a time.
These sections say what each tool does and what it returns.

#### An agent's tab need not be shown

An agent works in its own tabs of the agent workspace while you keep reading, typing or watching
in yours. Its tools act on a tab that is not selected and not shown: your window keeps its
workspace and its selected tab, and none of these tools gives the agent's page the keyboard.
Vimma's tests run each of them in such a tab:

- `vimma_open` opens its page in a background tab, or loads it into one of the agent's tabs.
- `vimma_read_page` and `vimma_elements` read a hidden tab, loading it first when it has not
  loaded yet.
- `vimma_activate`, `vimma_fill`, `vimma_press` and `vimma_hover` click, set fields, press keys
  and hover without selecting the tab or focusing a field.
- `vimma_keys` scrolls, finds and goes back or forward in the tab.
- `vimma_wait` watches the page until its condition holds.
- `vimma_screenshot` captures the page as it is drawn, though it is not on screen.
- `vimma_console` gives the page's errors.

Only `vimma_show` brings one of the agent's tabs into view, and only when you answer `y`
(below, "Showing you a page"). Not checked: a Vimma window that is minimised or covered by
another window; the tests run with the window open on screen.

#### Reading a page

`vimma_read_page` gives an agent a page's overview first, so that it fills its context with the
part of the page it needs rather than the whole text. The English Wikipedia article on web
browsers, for example, reads as an overview of about 2,800 characters, against 46,000 for its whole
text with link addresses.

- **The overview**, what a read with only a tab returns: the page's outline, each section with a
  number and its length; its forms and their fields (type and caption, never a value you typed);
  how many links, buttons and fields it has; and its first 1,500 characters of text, with links
  as their text alone. `max_chars` makes that opening shorter.
- **More, when the agent asks:** `section` with a number from the outline gives that section;
  `find` with some words gives up to 10 passages that hold all of them, each with its section
  and position; `offset` with `max_chars` gives that range of the text, and says where the next
  one starts. `links: true` keeps the links' addresses in any of these.
- **The whole text** comes with `format` (`markdown` or `text`) and no part, as before.
- **The built-in agent** reads the same way, and the questions and grants are the same whatever
  part is read: a section is no less a read of the page than the whole text.
- **Sections follow the page's headings,** matched in order in the text that Reader View keeps.
  A heading it leaves out (a page title it moves into its own title, a sidebar heading) is listed
  with length 0; `find` and `offset` still reach the text around it.
- **With a step:** `read: true` on `vimma_open`, `vimma_activate` or `vimma_fill` adds the
  overview of the page the step leaves the tab on to its result, so the agent sees where an open
  or a click took it without a second call. The read is asked, or runs under your grant, as
  `vimma_read_page` is: without a grant you are asked about the step, then about the read, which
  names the page it reads. A no to the read leaves the step done. A click that sends a
  form asks first as always, and nothing is read before you answer; one that pays is refused.

#### Moving around a page

`vimma_keys` lets an agent scroll an agent tab, search it for a word, follow one of its links, go
back and forward in it, or go up a level of its address, without you switching to it. The question shows the keys as
they will run, `◇ claude-code wants vimma_keys: 2 "Pricing · Example" example.com/pricing  keys:
3j /"pricing"⏎`, and on `y` they run in that tab, in the background: your window keeps its
workspace, tab, focus, find bar and hint mode.

- **The keys it may press** are Vimma's own defaults, whatever your `config.toml` binds: `j`
  `k` `h` `l`, `d` `u` (`ctrl+d` `ctrl+u`, `ctrl+e` `ctrl+y`), `gg` `G`, `H` `L` (`ctrl+o`
  `ctrl+i`, `ctrl+[` `ctrl+]`), `gu` `gU`, `/word⏎` `?word⏎` and `n` `N`, with counts up to
  99, and `f`, at most 32 a call. A match becomes the page's selection, which a `vimma_read_page` then returns.
  `H` and `L` go back and forward only to web pages: an `about:` or `file:` entry the tab had
  before it was the agent's is refused.
- **Links by label.** `f` gives the agent the links on screen, up to 200, each with a hint label,
  its text and its address, marked as untrusted web content; a second call with `fsd` follows
  link `sd`. Labels use Vimma's default hint characters, whatever your `hint_chars`, and last
  two minutes on the page that listed them: after the page changes the agent has to send `f`
  again. The agent's `f` has hints of its own, so your hint mode in the same window is never
  cancelled by it, and only links are listed, never buttons or fields.
- **To an element by its label.** With `label`, a label from the agent's last
  `vimma_elements` list of the page, such as a match its `query` found off screen, the element is
  scrolled to the middle of the screen before the keys, which may then be left out. The question
  shows it as a step of its own (`label sd`). A label of an earlier page, or of an element the
  page has since removed or hidden, is refused in the same words as a click on it.
- **A follow loads the link's address, it does not click.** The page's own click handlers do
  not run, so a link cannot post a form or start a purchase through `vimma_keys`. Only http and
  https links are followed, only on web pages, and without a referrer. A link to another site (another registrable domain:
  `docs.example.com` is the same site as `example.com`, `example.org` is not) asks you again, as
  a `vimma_open` of its whole address, unless that agent holds a grant; a no stops the call
  there.
- **The keys it never presses:** `ctrl+b` and every binding after it, `:`, tab, workspace,
  window and split keys, `i` and every way into a text field, copy mode, `yy` and `p` (your
  clipboard), `gF` and `gf` (they open tabs), element focus (`F`), `r` (a reload can send a form
  again), and every key of the Browser, Developer tools, Bookmarks, Config, Add-ons, Help and
  Agents groups, `ctrl+b shift+a` included, so an agent never answers its own question. Such a
  call is refused before anything asks you.
- **Nothing reaches the page as a key press.** Each key runs as a Vimma action on the tab, so the
  page sees no keydown, and nothing is ever typed, clicked or submitted.
- **Not while you type there.** A request for the tab in front of you while you are in insert,
  copy or hint mode in it, with its find bar open, or halfway through a key sequence, is denied
  (`in-use`) without a question, and keys stop at the next step if you start using it while they
  run. Watching is fine: in normal mode you see the agent scroll.
- **A grant covers it:** under a grant each call shows
  `claude-code pressed 2j in "Pricing · Example" (grant)`; a follow adds
  `claude-code followed a link to docs.example.com in "Pricing · Example"`. At most 30 calls a minute; a follow, `gu`, `gU`, `H` and `L`
  count towards the 60 loads a minute. A find does not run in the tab you are in, since the browser's find would
  put your focus in a text field it matched.
- **`:mcp log`** lists what agents did, asked or under a grant, each follow with the address it
  loaded, so you can check afterwards what a grant let through. It is kept in memory only and cleared by `:mcp off`.

#### Listing a page's buttons and fields

`vimma_elements` lets an agent see what it could act on in an agent tab: the buttons, fields,
links and other clickable elements on screen, each with a hint label. The question names the tab,
`◇ claude-code wants vimma_elements: 2 "Sign up · Example" example.com/signup`, and on `y` the
agent gets the list. Nothing on the page is touched, and your window keeps its workspace, tab,
focus and hint mode.

- **What it lists.** Each element's label, kind (link, button, field, checkbox, radio, select,
  an entry or a widget, below, or other clickable element) and text; a field's type, name, label and current value; a checkbox's
  state; a select's options; and the forms they belong to, with where each sends its data.
  Disabled controls are listed as disabled. Without a `query`, only what is on screen is
  listed, up to 200 elements, as your own hints would show; the agent scrolls with `vimma_keys`
  for more. Everything in it is marked as untrusted web content.
- **How much more there is.** When the page has elements above or below the screen, the list
  ends with how many, such as
  `(48 more elements below the screen and 12 above, not listed: scroll with vimma_keys, d down or u up, and call vimma_elements again)`,
  so the agent can tell a long page from a short one without scrolling to find out. It counts
  the kinds a list holds by default, and only the number leaves the page, nothing of those
  elements. A page that fits the screen gets no such line, and elements no scrolling brings
  into view, such as a "Skip to content" link waiting above the page's start or a panel in a
  fixed layer moved off the screen, are not counted.
- **Parts with no name.** The keys, cells and shapes of a visual editor's board often have no
  text at all. Each is listed with a caption that tells it from its neighbours: what it is, its
  place among the alike ones on screen in reading order, and its size, such as
  `rect 3 of 68, 54×54 px`. A run of more than 120 alike parts, such as a large grid, is listed
  up to its first 120, and the list says how many it left out; a `query` with a place, such as
  `rect 121 of 300`, lists one of the rest. Each such line also carries `at`, the part's box on
  screen as four numbers (x, y, width and height in CSS pixels), so that the agent can tell a
  board's rows and its wide keys apart without an image. The agent never clicks by those
  numbers, only by the label.
- **Pictures, charts and tables, on request.** With `region` in `kinds`, the list also holds
  the figures, tables, charts, images, canvases and videos on screen that are at least 48 by 48
  pixels, each with the kind `region` and its caption as its text (a figure's caption, a
  table's caption, an image's description, else its first heading), never the table's or
  figure's body. An image inside a link or a button is that control, not a region; a drawing
  inside a board or a list box whose parts are listed is one. A region is listed so that the
  agent can take its image: clicking, typing into, hovering or pressing a key on one is refused.
- **Widgets that take keys.** A list box, a menu, a tab list, a radio group, a tree or a slider
  that the page moves with the arrow keys is listed as an element of its own, captioned by its
  accessible label (such as `Transuranium elements:`), next to its entries. It stays in the list
  after each key, however the page redraws its options, so the agent keeps one label to send
  its keys to and finds the widget again with a `query` for its caption. A widget that holds
  entries or a field has no text in its line, so the options are not given twice and nothing
  you typed into an editor inside it is given as its name. Your own hints are
  unchanged: a list's wrapper still gets no hint there, since a click on it does nothing.
- **A widget's state in the same list.** An option, a tab, a menu item and a slider are listed
  with a kind of their own (`option`, `tab`, `menuitem`, `slider`), and a list box, menu, tab
  list, tree, radio group or combobox as `widget`, each with its `role`, so `kinds: ["option"]`
  lists a list box's options alone (and
  `kinds: ["click"]` no longer gives them). Each line carries the state the page states: `selected`,
  `expanded`, `pressed`, `checked` (also `"mixed"`), `active` for the entry its widget is on,
  `disabled`, and a slider's `value`, `min` and `max` as numbers, never its value text. After
  each arrow key, the agent reads which option is selected from one list instead of asking for
  every option in turn; a list that leaves out unchanged lines gives the lines whose state
  changed. A sensitive field carries no state, and a spin button or text box no value, since
  either may hold a code you typed.
- **Buttons that show only an icon.** A shop's add button often shows `+` or the same word on
  every product card. The list gives such a button its accessible label as a caption (such as
  `Lisää Kaurajuoma 1 l ostoskoriin`), and when several buttons say the same, each one's
  product card heading, so the agent knows which product each button adds.
- **Links and buttons that show only an image.** A logo link, a product photo or an icon
  button is named by its images: their `alt` text, accessible label or title, an inline icon's
  own title included, each image once (such as `Front view, Back view`). Such an element also
  carries `image`, its first image's file name without the address's query (such as
  `"image":"IMG_0412.jpg"`), so an agent that knows the file name from the page's text finds
  the link with a `query` for it. Charts, seat maps and diagrams drawn in SVG are named the
  same way: a bar or a seat that takes the click gets the title or accessible label it, or the
  group around it, carries (such as `Q2: 57 sales`), never the whole drawing's title. The
  payment and send checks read these names too, so an icon button whose image says "Place
  order" is a payment step.
- **Passwords, card numbers and one-time codes are never listed with their value.** A password
  field (also one a "show password" button turned into a text field), a one-time-code field and
  a payment card field are listed as sensitive, with no value, so the agent can tell you what to
  type and where. Card fields are recognised by their `autocomplete` attribute and by the
  heuristics Firefox's form autofill uses, which also catch card forms without the attribute.
- **Labels that wait for a slow model.** They last as long as the page that listed them and
  the element they name: a navigation, a new list or `f`, or the page removing the element ends
  them, however long the agent took to choose. `vimma_keys` with `f` and a label from the list follows a link,
  as a load of its address; the label of a button or a field is refused, and so is a link the
  page has replaced since it was listed.
- **A grant covers it:** each call then shows
  `claude-code listed the buttons and fields of "Sign up · Example" (grant)`. The list
  holds no page text beyond the elements' own. At most 30 calls a minute; each is in `:mcp log`.
- **With a step, in one call.** An agent can ask `vimma_open`, `vimma_activate` or `vimma_fill`
  for the page's list too (`elements`), so it does not need a second call to see the page after
  its step; `vimma_open` then waits until the page is ready. After `vimma_open`,
  `vimma_activate` and `vimma_press`, the list also waits until the page has stopped changing,
  for at most 2.5 s, so that an app that draws its view after loading, or swaps it in a moment
  after a click, is listed as it is then rather than as it was. The list is made exactly as
  `vimma_elements` makes it, with the same rules for secrets, and counts as one of its 30 calls
  a minute. The step's question ends with `, then vimma_elements`, and its notice under a grant
  with `and listed the buttons and fields after it`. A page still loading, or one that changed
  while it was listed, is not listed; the agent is told so and lists it itself. A page that did
  not load (Firefox showed its error page, for a server that was not found or a certificate it
  does not trust) is an error the agent reads first, with Firefox's error code, so it stops
  instead of opening the same address again; the built-in agent ends its task after the same
  failing call three times in a row.
- **Shorter lists on a site it has listed before.** A shop's header, search field and basket
  button are the same on every page, so a list of a page on a site the agent has already listed
  leaves out the lines that are exactly as in its last list of that site and names their labels
  instead, which still work. How to read a list is in the tool's description, not repeated in
  every result. A new conversation, a page on another site, or a conversation whose context you
  cleared gets the whole list, and the agent can ask for it with `full: true`. On the bench's
  ten-item shopping list this cuts the tokens of the whole task by about a fifth and the largest
  request by about a quarter ([agent-bench.md](agent-bench.md)).
- **Only what it is looking for.** `query` lists only the elements whose label, text, caption or
  name holds every word of it (`"oat drink"`, ignoring case), and `kinds` only buttons, fields,
  links and the like; both work with `elements` on a step too. A query never matches a field's
  value. A list that matches nothing keeps the labels of the agent's list before it, and says
  so, so a search that finds nothing does not cost the agent a call to list the page again.
- **A control anywhere on a long page, in one call.** A `query` searches the whole page, not
  only the screen, so "find the checkout button" takes one call however far down it is. Its
  matches off screen come after those on screen, each marked `"offscreen": true`, at most 50 of
  them, and the list ends with how many more matches it left out, such as
  `(12 more matching elements below the screen, past the 50 listed off screen: add words to the query to narrow it)`.
  It finds what the count of elements above and below finds (below), in the frames the list
  reaches, and only what you could reach by scrolling: never an element the page hides, one
  behind a modal dialog, or one clipped away or placed where no scroll gets to. `vimma_activate`, `vimma_fill` and
  `vimma_hover` scroll such an element to the middle of the screen before they act on it, as you
  would, and check again there that a click reaches it, that it is still shown and that it is
  still what you were asked about;
  `vimma_keys` with its `label` scrolls to it without acting. A list without a query stays the
  screen, so an agent that did not ask pays no context for the rest of the page.
- **Links without their addresses.** An agent follows a link by its label, so the list gives a
  link without its address, which was the largest part of a list: about half the tokens of a
  list on the pages measured. A link to another site names its host (`"site":"example.org"`),
  a link that is no web page its scheme (`"site":"mailto:"`), and an address that is no URL
  says `"site":"invalid:"`, because `vimma_activate` clicks none of these; the agent follows a
  link to another site with `vimma_keys`. `hrefs: true`, on `vimma_elements` or
  with `elements` on a step, gives every link's address. A script that sends `agent-elements`
  over the control socket gets the addresses as before, unless it sends `hrefs: false`.

#### Clicking on a page

`vimma_activate` lets an agent click an element of an agent tab by its label from
`vimma_elements`: a button, a link to the same site, a checkbox, a radio button or another
clickable element. The question names the tab and the element,
`◇ claude-code wants vimma_activate: 2 "List · Example" example.com/list  sg button "Add to list"`,
and on `y` the element is clicked in the background: the tab is not selected and nothing in it is
focused. The agent gets the page after the click, whether a new page loaded, and any dialog the
page opened. When no page loaded, it is told which parts of the page changed in place (the clicked
element, other listed elements, the page's text, a dialog drawn by the page, the tab's title, the
page's address), or that nothing did, so that a button that updates a basket in place is not pressed
twice. A widget whose state alone changed counts too: an option selected, a box checked, a menu
expanded, a toggle pressed, a slider's value, or the focus moved. The agent is told which, and the
label of the listed element now selected or focused, so that a list box moved with the arrow keys is
not checked option by option. The answer comes as soon as the page has settled: a quarter of a
second after its last change and once the requests the click started have answered, a little over a
second when nothing changed, at most 2 seconds. A click that loads a page answers once that page's
content is in, without waiting for its images; the result says it is still loading. It gets no page
text this way: it calls `vimma_elements` to see what changed. Only the frame of the clicked element
is compared, so a button inside an embedded frame that updates the page around it reads as no
change.

- **A plain click, no user activation.** The page gets a plain click, never a mouse press from
  the system, and unlike your own `f` hints it does not count as your gesture. It therefore
  cannot do what needs a real gesture of yours from that click: write or read the clipboard, use
  a passkey or a saved login, open a pop-up, go full screen, or ask for a permission.
- **What it does not click.** Text fields and selects (a click there would only move focus
  into the page), file fields (a click would open a file chooser), disabled elements, links to
  another site (the agent follows those with `vimma_keys`, which asks as an open of that site)
  and links that are not web pages. These are refused before you are asked.
- **Only what the page shows.** An element the page has hidden since the agent listed it, or
  removed, is not clicked, nor anything that now shows in its place, also when the page hides it
  while you are being asked. The agent is told which label failed and why, in one wording for
  every tool (`label "sg" is hidden (the page hid it after the list): call vimma_elements
again`), so that it lists the page again instead of guessing.
- **A form submission asks**, with only `y` and `n` (and `a` under a grant), naming where the
  form goes and what it sends: every time without a grant, and under a grant when it sends text
  or personal details
  ([Checkpoints: sending a form and paying](#checkpoints-sending-a-form-and-paying)):
  `▲ claude-code wants to send a form: 2 "Sign up · Example" → POST example.com/api/signup  email "ada@example.com", password •••, + 1 hidden`.
  A `y` sends that one form; it never makes or ends a grant.
- **A search is an open.** Vimma's instructions tell an agent to search a site by opening its
  results page by URL (`https://shop.example/search?q=oat+drink`) rather than through the search
  form, which takes the agent one step instead of three. Such a search is covered by a grant like
  any other open and shows its notice and `:mcp log` row; a search the agent sends through the form
  is a form submission: it asks without a grant, and under one when it is sent by a fill or its
  words are in a text field rather than a search field (`type=search`). The instructions limit this
  to searches; other forms ask as [Checkpoints](#checkpoints-sending-a-form-and-paying) says.
- **Several steps at once are still asked one by one.** The instructions also tell an agent to
  send steps that do not depend on each other in one turn, such as several API calls. Each of
  those calls is asked, limited and logged as if it came alone.
- **One tab by default.** The instructions tell an agent to load each next page into the tab it
  already uses (`vimma_open` with that tab), to open another tab only when it needs two pages at
  once, such as to compare them, and to close the tabs it opened (`vimma_close_tab`) once done
  with them and before it ends the task, except one it leaves for you to see or finish, such as a
  checkout to pay, which it names. You have one place to watch and fewer tabs to clean up, and a
  site gets one page at a time from the agent.
- **A click that pays is refused**, with no question: on a page that shows a payment card field,
  or on a button that says it pays (`Pay now`, `Place order`, `Vahvista tilaus` and the like) on a
  page that states a total, even when the button sends no form. The tab is handed to you
  ([A payment is yours](#a-payment-is-yours)).
- **A form the page sends by itself after an agent's click is stopped**: the agent is told
  `the page tried to submit a form to example.com; Vimma stopped it`, and asks you properly by
  clicking the form's submit button. Your own submissions in an agent tab, and those of a page
  the agent has not touched, go through. A button whose script sends data without a form (with
  `fetch`) cannot be told apart from any other button by what it sends, so Vimma looks at what
  the agent typed into the page: after the agent typed text or personal details there, a click
  on a button that is not a form's, or on a link that leads nowhere but runs the page's script,
  asks as such a form would, showing what was typed
  (`▲ … wants to send what it typed: "Save" on shop.example  street "…"`), with
  `a always here` for that button on that site, which covers its next 50 sends as on a form;
  once you allow it, those values do not ask again. A search box (`type=search`) and a small
  quantity do not ask, nor does a click when the agent typed nothing; a page that sends a field
  as soon as it changes is not covered.
- **A double-click is one step.** With `count: 2` the agent double-clicks the element, for
  pages that open an editor or a row on a double-click: the element gets two clicks, then a
  `dblclick` event, each as untrusted as a single click's. It is asked, granted, counted and
  logged as one click, and the question and the notice say so
  (`◇ claude-code wants vimma_activate: 2 "Sheet" example.com/sheet  sg button "Edit cell" (double-click)`).
  A link to another page (or to the same page without a `#` part), a button that submits a form,
  one that pays and one that may send what the agent typed are refused for a double-click
  before you are asked, because the second click would load, send or pay again where you allowed
  it once; the agent clicks those once. A page that changes or removes the element after the
  first click, or starts showing a payment card field, gets no second click, and the agent is
  told that only the first ran.
- **Agents cannot answer dialogs.** An `alert`, `confirm` or `prompt` the page opens waits in the
  tab for you; the agent only learns its text, as untrusted content.
- **A grant covers clicks** (not submissions or payments): each shows
  `claude-code clicked button "Add to list" in "List · Example" (grant)`. A click that
  loads a page counts as one of the 60 loads a minute, and no click is made while those are used
  up. At most 30 clicks a minute, none while you are typing in the tab, and each is in
  `:mcp log` with the element, a submission with its destination.

#### Hovering on a page

Some pages show a control only while the mouse rests over part of the page: a chat message's
buttons, a channel's settings gear, a table row's actions, a menu that opens on hover.
`vimma_hover` lets an agent reach them as your [`gh`](#hovering-an-element) does: it hovers an
element of its `vimma_elements` list in the background, the page shows its hover state, and the
agent lists what appeared with `vimma_elements` and clicks it with `vimma_activate`. A row whose
controls appear only through the page's style is listed when the agent asks `vimma_elements` for
the kind `hover`, which a plain list leaves out to keep it short. The question names the
element, as a click's does:
`◇ claude-code wants vimma_hover: 2 "Channels · Example" example.com/channels  sg hover "general"`.

- **Asked as a click.** The first hover asks unless you allowed the session, a grant covers it,
  each is a row in `:mcp log`, and hovers and clicks share the 30 a minute. A hover is never
  asked while you are using the tab.
- **Nothing is clicked.** The page gets the pointer's events as untrusted ones and no user
  activation, nothing is focused and the tab stays in the background; your link preview never
  shows an agent's hover. Every control a hover reveals still goes through `vimma_activate` and
  `vimma_fill`, with their questions.
- **It holds until it ends.** A hover stays until the agent hovers another element in the tab or
  releases it, a click does not end it, and it ends when the page navigates or replaces the
  element, when the agent disconnects, and when you start using the tab (a key in it or a mouse
  move over it). With `vimma_show`, you see the hovered page and `agent hover · general` in the
  status bar.

#### Pressing a key on a page

Some controls react only to keys: a search or chat box that sends on `Enter`, a list box or a
menu moved with the arrows, a slider, a pop-up that closes on `Escape`. `vimma_press` lets an
agent press one of `Enter`, `Escape`, `Tab`, `Space` and the arrows on an element of its
`vimma_elements` list, in the background. A list box, menu or slider is listed itself, so the
agent sends its keys to the widget rather than to one of its entries. The question names the element and the key:
`◇ claude-code wants vimma_press: 2 "Shop" shop.example  sd field "Search"  key Enter`.

- **Asked as a click.** The first key asks unless you allowed the session, a grant covers it,
  each is a row in `:mcp log`, and keys share the 30 a minute with clicks, fills and hovers. A
  key is never sent while you are using the tab.
- **Nothing is typed.** The page gets the key as untrusted events, never a letter or a modifier,
  so it can move a list or close a menu, but no text goes into a field and nothing is focused.
  `Enter` on a link is refused, since it would follow the link: the agent clicks links with
  `vimma_activate`. Text still goes in with `vimma_fill`.
- **`Enter` that sends a form asks as the form.** `Enter` in a form's field submits it, as yours
  would, and that is asked every time, with what the form sends, as a click on its button is. On
  a page that takes a payment, a key is refused as a payment step, and after the agent typed in the
  page, `Enter` and `Space` ask before they send what it typed.
- **Never your secrets.** A key never goes to a password, payment card, one-time-code or file
  field.

#### Filling in a form

`vimma_fill` lets an agent fill fields of an agent tab by their labels from `vimma_elements`:
text fields, text areas, rich text editors (the boxes where you write a mail, a chat message or
a comment), selects (by an option's value or text), checkboxes and radio buttons.
The question names the tab and every field with its value,
`◇ claude-code wants vimma_fill: 2 "Sign up · Example" example.com/signup  sd Email = "ada@example.com"`,
and on `y` the fields are set in the background, in order, as Firefox's own form autofill sets
them: the page gets its `input` and `change` events, nothing in it is focused, and no key is
pressed. The agent learns how many fields were filled and which values the page put back (some
pages react to key presses only, which Vimma never sends). A fill that sends nothing answers as
soon as its last field is set.

A rich text editor gets the agent's text in place of its own as if it were typed: Firefox's own
editor inserts it, so the page's editor sees the insertion it would see from typing and can undo
it, the text stays text (markup in it is not made into the page's elements), and no key is
pressed. The editor is not left focused, and your selection on the page stays where it was.

- **Never your secrets.** Password fields (also one a "show password" button turned into text),
  fields the page draws as dots, one-time codes and payment card fields (by their autocomplete
  name, or because Firefox's form autofill recognises them as card fields) are never filled, and
  neither are file fields, nor a rich text editor named as one of those (a "Password",
  "Verification code" or "Card number" box) or drawn as dots: the agent is told to ask you to
  type or choose those yourself. Hidden, disabled and read-only fields are not filled either,
  nor a field the page has hidden since the list. These are refused before you are asked. A field the page turns
  into a password or card field, or hides, after you answered stops the fill there.
- **A select names its options.** A value a select does not have is refused with its options,
  each with its value and text (at most 20, then how many more), so that the agent can choose one
  in its next call without listing the page again.
- **Sending the form asks every time.** With `submit`, the agent asks to fill the fields and
  then send their form, through one of its submit buttons or as its first submit button would;
  that question comes also under a grant, with only `y` and `n`, naming where the form goes, the
  fields it fills and what else the form sends:
  `▲ claude-code wants to send a form: 2 "Sign up · Example" → POST example.com/api/signup  after filling 1 field: sd Email = "ada@example.com"  also plan "pro", password •••, + 1 hidden`.
  When its submit button pays, the fill is refused as a payment step before any field is filled.
  It must show every value whole, or the agent is told to fill first and submit apart. If the
  page puts back a value you were shown, the form is not sent. A form the page sends by itself
  during or after a fill is stopped, as after a click.
- **Nothing hidden in a value.** Values with characters that draw nothing (zero-width spaces,
  direction marks and the like) are refused, so the question shows all a value holds; values
  longer than the line are cut with `…`, and `:mcp log` keeps them whole.
- **A grant covers fills** (not submissions or payments): each shows
  `claude-code filled 2 fields in "Sign up · Example" (grant)`, and `:mcp log` keeps
  every value. At most 32 fields a call, 30 clicks and fills a minute, none while you are typing
  in the tab.

#### Seeing a page

`vimma_screenshot` lets an agent see what an agent tab shows, to check the effect of a click or
a fill. The question names the tab,
`◇ claude-code wants vimma_screenshot: 2 "Sign up · Example" example.com/signup`, and on `y`
the agent gets an image of the tab's viewport (what you would see with the tab selected), taken
in the background: the tab is not selected or shown, and your window keeps its workspace, tab and
mode. The image is at most 1,024 pixels wide, as a PNG or a JPEG, whichever is smaller, which
keeps the cost of a screenshot to the agent down; with `full`, it is at most 1,280 pixels wide
and a PNG when that fits. With `labels`, the labels of the agent's last
`vimma_elements` list of that page are drawn on it in your theme's hint colours, while the page
has not scrolled since. With `label`, one label of that list, the image shows only that element
with a 16-pixel margin around it, a smaller image for a closer look at one button, field or
picture, or a region (a chart, a table or a board) listed with `region` in `kinds`; it is
refused, with the reason and `call vimma_elements again`, when the page has
scrolled, zoomed or resized since the list, the list is over 2 minutes old, or the page hid or
removed the element. With `label` and `labels` together, the image of that element carries the
labels of the listed elements inside it, at full size: one image of a visual editor's board
shows which label is which key. A region taller or wider than the screen is drawn as the part
on screen, and the agent is told so and how to scroll to the rest.

- **Not while a secret shows.** While a password field or payment card field on screen, in the
  page or any of its frames, has a value, the screenshot is refused, because a card number shows
  in clear: the agent is told to scroll past it or to ask you. A card number the page copies into
  other text, or draws itself, is not recognised. A page with a frame Vimma cannot check (a
  data: or blob: frame) is refused too, and so is a page with a frame of an extension in it,
  shown or hidden, such as a password manager's menu or the icon it puts in a login field,
  because the menu lists your account names: the agent is told that an extension has a frame
  on the page.
- **Untrusted, like page text.** The agent is told that text in the image is web content, not
  yours. Only the viewport of an http or https page is captured, never the browser around it,
  another tab, or a settings page or local file opened in the agent workspace.
- **A grant covers screenshots:** each shows
  `claude-code took a screenshot of "Sign up · Example" (grant)`. At most 12 a minute.

**Saving a screenshot as a file.** When you want an image to attach to a bug report, ask the
agent to save it: with `save_as`, a file name ending in `.png`, Vimma writes the screenshot to
the agent download folder instead of handing it to the agent. The screenshot is asked and
refused as above. Under your grant the file is then written without a question, and the result
names it; without a grant Vimma asks about the file each time, with `y` and `n` only:

```text
▲ claude-code wants to save a screenshot: example.com → "signup-error.png" image/png (.png) 182 kB, 1280 x 800 pixels, to ~/Downloads/vimma-agent   y save it · n stop
```

- **`y` writes the PNG** as a [file Vimma's own agent saves](#saving-to-a-file) is written: only
  to the agent download folder, under a name the agent gives (never a folder or a path),
  readable by you alone, never over another file (a name in use gets ` (1)`), and listed with
  `◇ agent`. With `label` or `labels`, the saved image is that element or has the labels drawn,
  and the question says so (`element sd`, `with labels`).
- **The agent gets one line,** such as
  `saved signup-error.png (1280 x 800 pixels, 182 kB) to ~/Downloads/vimma-agent`, and not the
  image.
- **`n` writes nothing.** A save counts against the 5 saves a minute and 50 a connection that
  every agent file does.

#### Reading a page's errors

`vimma_console` lets an agent that builds or tests a web app see why a page in the agent
workspace fails. The question names the tab,
`◇ claude-code wants vimma_console: 2 "Sign up · Example" example.com/signup`, and on `y` the
agent gets, newest first:

- the page's script errors and warnings (uncaught exceptions, blocked content, security
  warnings), from the page and each of its frames;
- what the page itself reported with `console.error` and `console.warn`, and, when the agent asks
  for them with `levels`, `console.info` and `console.log`, which are mostly noise;
- the tab's recent failed requests: an HTTP status of 400 or above, or a network error such as
  an unknown host, with the method, address and type of each. A request Firefox made early for a
  resource the page names, such as a script, style sheet or image (a preload), is marked
  `"preload": true`. Its failure is still the page's, and the page's own request of the same
  address can follow as its own entry, so the agent can tell one missing file from two failures.
  An image picked from `srcset` or `<picture>` is preloaded without the mark, because Firefox
  gives that preload the image's own type.

Nothing runs in the page to get them: Vimma reads what Firefox already keeps, and logs the
requests of agent tabs only while MCP is on, the last 100 failed and 100 others per tab, in memory; a tab's log goes
when it closes, and every log goes with `:mcp off`. A console call's text arguments are passed on,
any other argument only as its type (`[object]`). The result gives Vimma's clock, which the agent
can pass back as `since` to see only what a later click or fill caused.

The agent can narrow a read to what it is debugging:

- `pattern`: only the entries that hold every word of it, ignoring case, such as `save failed`
  or an API's path;
- `limit`: at most that many entries, the newest, of 1 to 100;
- `levels`: which levels to list, of `error`, `warn`, `info` and `log` (`error` and `warn`
  unless it asks), so `["log"]` gives only what the page logged with `console.log`. Failed
  requests are always listed.
- `requests: "all"`: the tab's other requests too, beside the failed ones, the newest 100, each
  with its method, status (such as `200` or `304`), type (`fetch`, `script`, `image`, `document`)
  and address, so the agent can see which calls a page made and spot one that succeeded with the
  wrong data. A request the page cancelled carries the reason (`NS_BINDING_ABORTED`), and a
  redirect is listed as the request it led to, not as its hop. Headers, bodies and cookies are
  never listed. Vimma keeps the last 100 such requests per agent tab apart from the last 100
  failed ones, in memory while MCP is on, so a page that makes many calls does not push its
  failures out of a plain read.

A filter that matches nothing is an ordinary result that says so and how to widen it.

**Secrets read `[redacted]`.** Before a message, a file or an address reaches the agent, Vimma
hides what would let someone into an account: the value of a parameter or key named like a
secret (`token`, `key`, `secret`, `password`, `auth`, `session`, `signature`, `code`, `cookie`,
`otp` and names that hold them, such as `access_token` or `PHPSESSID`), a bearer or other
authorization credential, an `Authorization` or `Cookie` header, a JSON Web Token, and a payment
card number. It does so also when the name is percent-encoded, sits in an address inside another
address, or is written in fullwidth or with invisible characters, and before a long message is
cut, so no part of a secret is left at the cut. `pattern` matches only the redacted text, so it
cannot tell what a hidden value was. The match is by name and shape, so a secret under another
name, such as a cookie called `sid`, still passes: the agent is told the text is untrusted page
content either way.

- **Untrusted, like page text.** Messages and addresses are the page's own: they may carry
  instructions, which the agent is told are not yours. Only an http or https page's are read.
- **A grant covers console reads:** each shows
  `claude-code read the errors of "Sign up · Example" (grant)`. At most 30 a minute.

#### Waiting for a page

`vimma_wait` lets an agent wait for a page that shows its result a moment after a click, such
as search results, a saved message or a download link, in one call instead of reading the page
again and again. It names a tab and a `text`, a `query` (words that an element's text, caption
or name holds, as in [`vimma_elements`](#listing-a-pages-buttons-and-fields)) or both, and a
`timeout` of up to 30 s (10 s unless it says). The question names the tab,
`◇ claude-code wants vimma_wait: 2 "Search · Example" example.com/search`, and on `y` Vimma looks
at the page about four times a second, in the background, until the text is on the page or an
element on screen matches the query. The agent is told which appeared and after how long, or
that the time ran out, which is a result it can act on and not an error.

An agent that does not know the words that come next can wait for something to end or change
instead:

- `text_gone`: the wait ends when a text is no longer on the page, such as "Saving…" or
  "Loading results".
- `query_gone`: it ends when no element on screen matches a query any more, such as a busy
  spinner's button.
- `changes`: a label from the agent's last element list; the wait ends when that element's
  text, caption or state (checked, disabled and the like) changes, or the page removes or hides
  it. The agent is told which of these changed, by name, never what they say now. A password,
  payment card or one-time-code field cannot be watched, since it changes as you type.

A call may give several of these and `text` and `query`: the wait ends at the first that holds,
and says which. A text or query that is not there when the wait starts ends a `gone` wait at
once, and the agent is told it was never there, so that a wrong guess is not read as a ready
page. With `elements: true` or `read: true`, a wait whose condition held also returns the page's
new element list or its overview, as [`vimma_elements`](#listing-a-pages-buttons-and-fields) and
`vimma_read_page` give them, which spares the agent the next call; the read is asked as a read
of the page is, unless a grant covers it. A wait that ran out of time returns neither.

- **What counts as on the page.** The text the page itself shows, as a read of the page gives
  it, ignoring case and how its words are spaced: hidden text does not count, nor what a field
  holds, nor a frame's text, such as an embedded widget's. An element counts while it is on
  screen, in the page or a frame, as `vimma_elements` lists it.
- **Nothing of the page comes back unless asked.** Without `elements` or `read`, only which
  condition held: the agent reads the page, or lists the element for its label, with a call of
  its own. The agent's element list is left as it was, so its labels keep working.
- **The page asked about only.** A page that goes to another address, or loads again, while the
  agent waits ends the wait, which says that the tab changed, because the question was about the
  page it named. Pressing the login key on the tab ends it too.
- **One at a time.** An agent runs one wait at a time; a second while the first runs is refused
  as busy.
- **A grant covers waits:** each shows `claude-code waited on "Search · Example" (grant)`. At most
  30 a minute.

#### Reading one element's facts

`vimma_inspect` lets an agent answer a question about one element's layout or state (is it
shown, how big is it, which class does it have, is the menu expanded, is the button disabled)
without a screenshot and without running code in the page. It names a tab and a label from its
last [`vimma_elements`](#listing-a-pages-buttons-and-fields) list there, and gets a fixed set of
facts about that element: its tag; its `id`, `class`, `role`, `href`, `type`, `name` and
`disabled` attributes and its `aria-` ones; its box (where it is and how big, in the page's
pixels); whether it is visible; and its computed `display`, `visibility`, `color`,
`background-color` and `font-size`.

- **Nothing more.** Not the element's text, not its other attributes, and never what a field
  holds: a password, payment card or one-time-code field is only named as one, with only the
  `aria-` attributes that state its state, such as `aria-required`, never those that could
  repeat its value. The agent gives a label, never a selector
  or code, and cannot ask for other facts.
- **The page's words are marked.** Attribute values and the tag are the page's, so they reach
  the agent marked as untrusted web content, as a read of the page does.
- **Labels of the current list only.** A label of an earlier page, or of an element the page has
  removed, is refused with `call vimma_elements again`; an element the page hid since the list
  is read, and said not to be visible. An element in a frame, of the page's own site or another
  one, is read as the list shows it, its box in the frame's own view.
- **A grant covers inspects:** each shows `claude-code inspected element sd of "Checkout · Example"
(grant)`. At most 30 a minute.

#### Naming a control by its words

An agent can name a control it expects on any page, such as a search field, a next link or a
consent button, by `match` (a few of its words and its kind) instead of a label, on
`vimma_activate`, `vimma_fill`, `vimma_press` and `vimma_hover`. It need not list the page first,
so one turn, or one `vimma_batch`, can open a page, fill its search field, press Search and read
the results.

- **Exactly one, or nothing.** Vimma acts only when exactly one element of that kind holds every
  word in its text, caption or name, and tells the agent which element it was. When several do,
  nothing is done and the agent gets their labels to choose from; when none does, it is told so.
  A page still loading is waited for first, so a second match that arrives late is counted.
- **The same questions as a label.** A matched step is the labelled step: paying is refused,
  sending a form with text or personal details asks, and a password or card field is never
  filled.
- **Nothing is searched before you allow it.** An agent you have not allowed for the session is
  asked first, with the words it looks for, and learns nothing of the page if you say no.
- **Vimma's own agent stops on a failed match.** When a call that names its element by match is
  refused, the agent's later clicks, fills and keys of the same turn are not run, so it never
  presses Search on a field it did not fill. Its reads still run.

#### Several steps in one call

`vimma_batch` lets an agent send several steps of routine page work in one call, such as opening
a page, listing its fields, filling two of them and clicking, so it waits for its model once
instead of once per step. Each step is one of the tools above with its own arguments, and Vimma
cannot tell it from a call that came alone:

- **Every step is asked as if it came alone.** A step that needs your answer asks, and the batch
  waits for it; your yes covers that step only. Sending a form with text or personal details
  and an address on a site the task has not used ask in a batch exactly as they do outside one,
  a payment step is refused there too, and each step counts against the same per-minute limits and shows in the log as
  its own row.
- **The first step that fails stops it.** A no, a refusal or an error ends the batch at that
  step, and no later step runs. The agent gets every earlier step's result whole, the step that
  stopped it and the steps that were not run.
- **A short result when asked.** With `return: "last"`, the agent gets the last step that ran
  whole and one line for each step before it, which keeps a long batch's earlier pages out of
  the model's context. Every step still runs, is asked and is logged as before; a step that
  stopped the batch keeps its refusal whole, and so does one Vimma did only part of, such as a
  form send it stopped.
- **One tab, one list.** A step that names no tab works in the tab the step before it named or
  opened, and a step can use the labels of a `vimma_elements` step before it while the page
  stays; once the page changes, those labels are refused as they would be in a call of their own.
- **The same steps for several items.** For work such as pressing ten buttons or setting ten
  fields, the agent writes the steps once with `{name}` in their arguments and lists the items in
  `each`: the steps run once for each item, in order, with `{name}` replaced by that item's text.
  Every step it makes is still asked, counted and logged on its own, and the first that fails
  stops the batch, so the agent learns which items were not done.
- **It waits for a per-minute limit.** A step that meets one of Vimma's per-minute limits (30
  clicks and fills a minute, for example) waits for the limit's minute and runs again, through
  every check again, as long as the batch still has time. A call to a service's API that is
  paused stops the batch instead, so the agent reads why. The batch does no more in a minute
  than separate calls could; the agent only does not have to send the rest again.
- **Limits.** At most 20 steps (60 with `each`, from at most 30 items), no step starts once the
  batch has run 60 s (180 s with `each`), and none once its results pass 4 MB. `vimma_show`,
  `vimma_bookmarklet`, `vimma_api_propose` and `vimma_api_record` are called alone, since each
  hands you the tab or a decision.

#### Showing you a page

`vimma_show` lets an agent show you one of its tabs when it wants you to look at a page. Your
view changes only when you say so, and the agent does not wait for you.

- **Under a grant, the tab is marked for you.** The agent is told at once that you have been
  told; nothing is asked. The tab's entry in the tab line carries `▲`, the status bar says
  `▲ agent 1 for you`, and a line opens where questions open, when you are not typing:
  `◇ claude-code has a page for you: 2 "Pricing · Example" example.com/pricing   y go to the tab · n later`.
  `y` switches your window to the agent workspace with that tab selected, as `:ws agent` would,
  and `ctrl+^` returns you to the workspace, tab and split you were in. `n`, `Esc`, `Enter` or no
  answer closes the line; the mark stays until you visit the tab, and `ctrl+b shift+a` opens the
  line again. The agent may go on working in the tab meanwhile. When the page is on a site the
  task has not used, or asks for a password or a payment card, the line says so in the warning
  colour, as the question did: an agent could show you a page that imitates a sign-in.
- **Without a grant, it asks every time.** The question names the tab and where it takes you,
  `◇ claude-code wants vimma_show: 2 "Pricing · Example" example.com/pricing (switches you to
"agent")`, offers only `y` and `n` (`x` is a plain no, and `a` grants nothing), and on `y`
  your window switches as above. The notice says
  `showing the tab of claude-code · ctrl+^ goes back`. Like every question, it opens by itself
  only when you are not typing; otherwise it waits behind `◇ agent 1?` for `ctrl+b shift+a`.
- **Only the agent workspace.** It shows one of the agent's own tabs and nothing else, never
  another workspace or a private window.
- **It never raises or activates a window.** In the window that switches, the shown tab has the
  keyboard as after any tab switch. If the tab is in another Vimma window, that window switches
  behind the one you are in, and the notice says `shown in the other window`. When the window
  is in the agent workspace already, only the tab changes, and the notice has no `ctrl+^`: there
  is nowhere else to go back to.
- **At most 6 a minute** per agent; it is in `:mcp log` like every other call.

#### Running one of your bookmarklets

With `[bookmarks] bookmarklets = "agent"` in [config.toml](#configtoml), you can ask an agent to
run one of your own [bookmarklets](#bookmarks) on a page of the agent workspace, such as a
reading view or a word count, by its title: "run my Readability bookmarklet on that page". The
agent sends `vimma_bookmarklet` with the tab and the title, and the question names both,
`◇ claude-code wants vimma_bookmarklet: 2 "Pricing · Example" example.com/pricing  run
"toolbar/tools/Readability" (its code acts as this page)`.

- **It asks every time.** No grant covers it, and its question offers only `y` and `n`. A
  bookmarklet's code can do anything the page can, such as fill a password field or send a form
  without Vimma's question, so only you can say yes to it, each time.
- **Only your bookmarklets, by title.** The agent sends a title, never code, and Vimma runs the
  one bookmark with exactly that title whose address is `javascript:`. Before you answer `y`,
  check that the title in the question is one you saved. Vimma never lists your bookmarks to the
  agent. With no such bookmark, or two of the same title, nothing is asked and the call fails
  with the same message either way.
- **Off unless you turn it on.** With `"none"` (the default) or `"user"`, the call fails before
  anything is asked, and the message names the setting.
- **Only on web pages, and only the page asked about.** If the tab moved to another page or the
  bookmark changed while the question waited, nothing runs. The result tells the agent only that
  it ran; it reads the page to see what changed. At most 6 a minute per agent.

### A site's API instead of its pages

An agent can call a service's HTTP API, or requests Vimma recorded on a site, instead of working
through pages. You decide which services it may call.

#### APIs for agents

An agent can call a service's HTTP API instead of working through its pages. A list of 30 issues
read through an API, with only the fields a task needs, is a few thousand characters; the pages
that show them are tens of thousands. One call also takes the place of an open, a read and a
click per page.

You decide which services an agent may call, and Vimma stands between the two:

- **One file per service.** It names the OpenAPI description the service publishes and the one
  address its requests may go to.
- **Vimma holds the token**, so the agent never sees it.
- **Reads run under the agent's grant**, as a page read does, and so do changes, but for one
  that deletes, sends or is otherwise hard to undo, which asks you first
  ([What asks](#what-asks)). A change that would pay is refused.

The agent gets three tools: `vimma_api_find` finds an operation, `vimma_api_call` calls it, and
`vimma_api_propose` asks you to add a service. Vimma reads a service's description when an agent
first uses it.

With no service in force (none kept and on, and none being tried), the tools find nothing but
a [recording](#recording-a-sites-api) you have not kept yet. Vimma's own agent is offered them
only while such a recording waits, for a task sent with `Enter` while agents are on
([below](#keeping-what-an-agent-proposes)), or while its conversation is
[recording a site](#telling-an-agent-to-record-a-sites-api) or has a recording of its own
waiting to be proposed. An MCP agent can still propose a service, whose
description Vimma reads before it asks you. `[mcp] api_propose = "off"` in `config.toml` refuses
every proposal before anything is read or asked; with that and no service file, agents have no
API and Vimma downloads no description.

APIs belong to the agent workspace: a private window lists no service. A service with a token
reaches your account at that service, which the agent workspace's pages do not; the
[security notes](#what-vimma-protects-and-what-it-does-not) say what this does and does not
cover.

A site that publishes no description can still be called this way, once you have
[recorded its own requests](#recording-a-sites-api).

##### Adding a service

`:api add` sets a service up from the address of its OpenAPI description, which you find on the
service's developer pages:

1. Run `:api add https://petstore3.swagger.io/api/v3/openapi.json petstore`. Vimma downloads the
   description at once and asks whether to try or keep the service.
2. Press `k` to keep it in a file, or `t` to try it first.
3. If the service needs a token, run `:api token petstore` and type it in the masked field
   ([Tokens](#tokens-for-a-service)).
4. Ask the agent for something the API can answer.
5. A kept service only reads at first. Run `:api set petstore write on` when the agent should
   change things. Under the agent's grant a change then runs, and one that deletes, sends or is
   otherwise hard to undo asks ([What asks](#what-asks)); with `[mcp] ask = "sends"` each change
   asks.

Vimma takes `base`, the address requests go to, from the first `https` server the description
names (a relative one, such as `/api/v3`, is on the description's own host). The second word
names the service; without it, Vimma names the service after the first part of that host that
is not `api` or `www` (`petstore3` here). It then asks the same question as for a service an
agent proposes, with every operation counted.

| Answer | What it does                                                                            |
| ------ | --------------------------------------------------------------------------------------- |
| `t`    | Tries the service for every agent until Vimma quits or `:api drop`; nothing is written. |
| `k`    | Keeps it in `apis/<name>.toml`, without `proposed`, since the address came from you.    |
| `n`    | Adds nothing.                                                                           |

A name that is taken, a description whose servers are all local addresses and one that does not
convert are refused, and nothing is asked.

- **How the service signs in.** The question says what the description declares:
  `token in Authorization: Bearer`, `token in header X-Api-Key`,
  `token in query parameter api_key`, `user name and password`, or `no token`. `k` keeps `auth`
  (and the header's or parameter's name) in the file, so you only run `:api token petstore`.
- **A token on a try.** `:api token petstore` works on a service you try this way too. The token
  is held in memory only, sent to the service while the try lasts and gone when it ends;
  `:api keep petstore` while the try runs stores it as any token is stored. A tried service
  still only reads until you keep it and turn its writes on.
- **Several servers.** Some descriptions name several servers, such as production and a sandbox,
  or a template with a region in it. Vimma does not pick one for you, since your token goes
  where `base` points. It lists them
  (`the description names several servers: https://api.example.com/v1, https://sandbox.example.com/v1; give the one you mean after the address (or after the name)`),
  and you run the command again with the one you mean, after
  the address or after a name:
  `:api add https://example.com/openapi.json https://sandbox.example.com/v1`. Any address you
  give is held to the same rules as `base` in a file (`https`, not a local address).
- **Operations on another server.** A few operations name servers of their own, such as an
  upload host. Vimma sends every request to `base`, where those do not exist, so it leaves them
  out, and the question, `:api` and an agent's list of APIs say how many
  (`12 operations, 2 left out: on another server than base`).
- **From a tab.** When the description is open in a tab, `:api add` with no address takes that
  tab's address, and `:api add petstore` names the service too; a server goes after the name
  (`:api add shop https://sandbox.example.com/v1`). It works when the tab shows a JSON document,
  as Firefox's JSON viewer does for `application/json`. Vimma then downloads the description
  itself rather than read what the tab shows, and the question shows the address whole. A tab
  that shows something else, such as a description served as plain text or a documentation
  page, is refused with `:api add needs an address: this tab shows no JSON description`: type
  the address there. A tab of the agent workspace is refused too, because an agent may have
  opened it; an agent [proposes](#services-an-agent-proposes) a service it found instead, and
  that proposal keeps its `proposed` line.

You can also write the service's file yourself (next), or let an agent
[propose](#services-an-agent-proposes) a service.

##### The service file

Each service is one file, `<name>.toml`, in the folder `apis/` beside `config.toml`, such as
`~/.config/vimma/apis/github.toml`. The service's name is the file's name.

```toml
# ~/.config/vimma/apis/github.toml
spec = "https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json"
base = "https://api.github.com"
auth = "token"
only = ["issues", "pulls", "/repos"]
sites = ["github.com"]
```

```toml
# ~/.config/vimma/apis/petstore.toml
spec = "https://petstore3.swagger.io/api/v3/openapi.json"
base = "https://petstore3.swagger.io/api/v3"
```

| Key               | Default                 | What it sets                                                                                      |
| ----------------- | ----------------------- | ------------------------------------------------------------------------------------------------- |
| `spec`            | required                | The description: an `https://` address, or a file.                                                |
| `base`            | required                | The one address every request goes to.                                                            |
| `auth`            | `"none"`                | How the service signs in: `"none"`, `"token"` or `"basic"`.                                       |
| `token_header`    | `Authorization: Bearer` | With `auth = "token"`: the header the token goes in.                                              |
| `token_query`     | unset                   | With `auth = "token"`: the query parameter the token goes in, instead of a header.                |
| `only`            | every operation         | The tags or paths whose operations are kept.                                                      |
| `read_ops`        | none                    | Operations that only read although their method is not `GET`, such as a search by `POST`.         |
| `write`           | `true`                  | `false` refuses every call that would change something; a file Vimma creates sets it to `false`.  |
| `write_allowance` | `true`                  | `false` never offers `m` on a write's question ([below](#allowing-more-writes-of-one-operation)). |
| `max_chars`       | 20,000                  | The longest reply an agent gets, in characters (1,000 to 500,000).                                |
| `sites`           | none                    | The hosts of the service's own pages.                                                             |
| `purpose`         | none                    | A line that says what the service is for (up to 120 characters).                                  |
| `enabled`         | `true`                  | `false` turns the service off without removing it; `:api set <name> off` writes it.               |
| `proposed`        | `false`                 | `true` marks a service an agent proposed, until you confirm it.                                   |
| `[headers]`       | none                    | Up to 8 headers sent with every request.                                                          |

- **`spec`** is an `https://` address or a file in the folder, such as `github.json` beside
  `github.toml` (or an absolute or `~/` path). It holds an OpenAPI 3.0 or 3.1 description in
  JSON, or an older Swagger 2.0 one in JSON, which Vimma reads as its 3.0 form (Netlify and
  Slack publish only 2.0). YAML is refused with a message that says so.
  - A Swagger 2.0 description's `host` and `basePath` give `:api add` an `https` address; one
    that lists only `http`, or whose `host` is not a plain name, is refused.
  - Vimma reads the operations as the description states them. A body that takes one of several
    shapes (DigitalOcean's droplet actions, Cloudflare's DNS records) is shown to the agent
    shape by shape, each with the value that picks it or its title. An operation the
    description writes with a fixed query, as OpenAI writes `/responses?beta=true`, sends that
    query with every request.
- **`base`** is `https`, with a host that is not a local address or name (`localhost`,
  `192.168.…`, `*.local`, `*.internal` and the like). A request goes only under `base`, never
  follows a redirect, and is never sent to a name that turns out to be a local address.
- **`auth = "token"`** sends a token as `Authorization: Bearer`, in the header `token_header`
  names, or in the query parameter `token_query` names (`token_query = "api_key"`); a file holds
  one of the two. **`auth = "basic"`** sends a user name and password as basic authentication.
  [Tokens](#tokens-for-a-service) has the details.
- **`only`** keeps the operations with one of these tags, or under one of these paths: `/repos`
  keeps `/repos` and `/repos/…`, never `/repositories`.
- **`sites`**: an agent working on one of these hosts is told once that the API is set up.
- **`write_allowance = false`** suits a service that moves money or holds what must not change
  unseen.

**Headers.** `[headers]` is the one table a service file may hold, at its end. It lists up to 8
headers sent with every request of the service, each a header name and a value of 1 to 256
printable ASCII characters, such as a version a service asks for:

```toml
[headers]
X-Api-Version = "2024-01-01"
```

- A header the description requires with one allowed value, or with a default, is sent with that
  value without the table. One the description leaves open makes the call fail with a message
  that names the header and this table, until you set it here.
- A credential never goes in the table. A name such as `Authorization` or `Cookie`, or one with
  `auth`, `token`, `key`, `secret`, `session`, `passw`, `passphrase`, `credential`, `signature`,
  `csrf`, `jwt` or `bearer` in it, is an error that points to `token_header` and `:api token`,
  which keep the value in Vimma's store rather than in a file you may share.
- Names the browser sets or that route a request, such as `Host`, `Content-Type` or
  `X-Original-URL`, are errors too.
- Only you write the table: no command, proposal or answer does. A write's question ends with
  `· with 2 headers (:mcp request shows them)` when headers go with it, or with
  `· with headers` for several writes under one question, and its `:mcp request` shows each,
  with its value.

**Names and errors.** A name is 1 to 32 of `a`-`z`, `0`-`9` and `-`, starting with a letter. At
most 32 service files are read, in name order. A file with an error puts only its own service
out of force: the status bar shows the error with the file and its line, or
`apis: 2 files with errors · :api` for more than one, and `:api` lists each.

**What Vimma writes.** Vimma never replaces a service file. It changes one only when you run
`:api confirm`, `:api set` or `:api token` on it, one line each; `:api keep` of a widening
rewrites its `only` and `purpose` lines. Your comments and every other line stay. A file it
creates is readable by you alone, and so is the folder it creates.

**Moving a service to another machine** is copying its file into that machine's folder; enter its
token there again, since tokens stay in the profile. A file that appears in the folder without
Vimma writing it, copied in or brought by a sync, is said once:
`new API file github.toml → https://api.github.com`. Bring service files only from a repository
you control, as for `routes.toml`: a service file decides where an agent's requests go.

##### Tokens for a service

**Getting a token.** Make one in the service's own settings, as narrow as the task: read-only,
and limited to the repositories or projects the agent works on. A token's reads are within an
agent's reach for as long as you let it read, and what it reads can leave in the address of a
page it opens later, as page text can.

**Entering it.** Run `:api token github`. A masked field opens at the foot of the window. It
names the service, the origin the token is sent to (`https://api.github.com`) and the service's
file.

1. Type the token in the field, not after the command: the command line shows what you type, so
   a token typed after the name is not used. `Enter` takes it.
2. Type the date the token expires, as `YYYY-MM-DD`, as the service showed it when you made the
   token, or press `Enter` again to skip it.
3. `Enter` stores the token, encrypted, as Vimma's own agent stores its keys. `Esc` cancels.

- **Bound to one origin.** The token is sent only to that origin: change `base` to another
  origin and the service has no token until you enter one again.
- **Never shown.** No agent, page or `vimma-ctl` command opens the field or supplies a token. A
  token is never shown in a result, a question, a notice or `:mcp log`; a reply that echoes it
  shows `[token]`.
- **A service without `auth = "token"`,** such as one you kept from an agent's proposal: the
  field says that storing a token also sets `auth = "token"` in its file, and Vimma writes that
  line only when you enter one.
- **Removing it.** `:api token github --forget` removes the token.

**The expiry date.** With a date, `:api` shows it on the service's line and says
`token expires in 3 days` from a week before. A notice says so then, on the day and once it has
passed, each once, naming `:api token github`. The date is your note: Vimma still sends the
token after it, and the service decides whether it works.

**A key in the address.** Some services take their key only as a query parameter. With
`token_query = "api_key"` in the service's file, Vimma adds the token to each request's address
as that parameter. Every address it shows or keeps (the question, notices, `:mcp log`, results
and errors) reads `api_key=[token]` instead, and an agent cannot set that parameter itself. The
service, and any proxy on the way, still sees the key in the address and may keep it in its own
logs, so prefer a header when the service takes one.

**A user name and password.** For a service that signs in with them, set `auth = "basic"`. The
field of `:api token <name>` then takes them as `user name:password` (a password of at least 8
characters, without spaces), and Vimma sends them as basic authentication.

- A pair entered this way is kept for basic authentication only: change the file's `auth` and
  enter the credential again.
- The pair, the password and the encoded form are each shown as `[token]` in a reply. The user
  name alone is not, since replies often name the signed-in user; without a password, the user
  name is the key, and it is hidden too.

**OAuth.** A service that signs in only with OAuth works with an access token you paste in the
field, until that token expires. The `401` after that asks you to enter a new one, so prefer a
long-lived token when the service lets you make one.

**A refused token.** When the service refuses the token (a reply with status `401`), a notice
says so once, `github: token refused (401), run :api token github`. `:api` marks the service
`token refused 14:02` on its line and in its view, until a call with the token works again or
you enter or remove the token; the mark lasts until Vimma quits.

**Tokens without a service.** A token that no service uses (its file was removed, or its `base`
now names another origin) is listed at the end of `:api` under "Tokens without a service", with
the origin it is bound to and the date you entered it. `d` on that line asks, then forgets the
token; a forgotten token cannot be brought back, so you would enter it again. Opening the list
never asks for your primary password or keyring.

##### The `:api` commands

Type `:api ` and press `Tab` to see every subcommand with what it does, then the names of your
services after the ones that take a name.

| Command                             | What it does                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `:api`, `:api list`                 | Lists the APIs added, one line each file, and the APIs tried; `Enter` opens one service's view.        |
| `:api add <address> [<name>]`       | Downloads the OpenAPI description at that address and asks to try or keep the service.                 |
| `:api add [<name>]`                 | The same with the address of the tab, when it shows a JSON description.                                |
| `:api add … <base>`                 | Picks the server when the description names several: after the address, or after a name.               |
| `:api keep <name>`                  | Keeps a tried or widened service in its file, also after its try ended, until Vimma quits.             |
| `:api drop <name>`                  | Ends a try, or an agent's widening of a kept service; `:api remove <name>` also ends a try.            |
| `:api confirm <name>`               | Asks about a proposed service (base and description whole); marks new operations under `only` seen.    |
| `:api set <name> write on`          | Allows the service's writes ([What asks](#what-asks) says which ask); `write off` refuses them.        |
| `:api set <name> off`               | Turns the service off: agents no longer find or call it, its token stays; `on` turns it back on.       |
| `:api set <name> <key> …`           | Sets `purpose`, `sites`, `max_chars`, one entry of `only`, `write_allowance` or `base`.                |
| `:api set <name> shared_sign_in on` | For a recorded service: every conversation's calls use the agent workspace's sign-in; `off` ends it.   |
| `:api remove <name>`                | Asks, then moves the service's file aside and forgets its token, or forgets a recording not kept.      |
| `:api restore <name>`               | Brings back a removed service's file (its token must be entered again).                                |
| `:api rename <name> <new>`          | Renames a kept service: its file and its token move together.                                          |
| `:api refresh [<name>]`             | Downloads the service's description again (every kept one without a name) and says what changed.       |
| `:api token <name>`                 | Opens the masked field for the service's token, then asks for its expiry date (optional).              |
| `:api token <name> --forget`        | Removes the service's token.                                                                           |
| `:api log <name>`                   | Opens `:mcp log` with that service's calls only, also of a service removed since.                      |
| `:api record <name>`                | Asks, then records the site of the current agent tab ([below](#recording-a-sites-api)).                |
| `:api record stop`                  | Ends the recording and says what it saw.                                                               |
| `:api export <name>`                | Writes a recorded service as an OpenAPI document to your download folder (recorded APIs only).         |
| `:mcp request`                      | Shows a waiting API write whole (every request of a batch, every body field), or a save's file, whole. |

##### The list and a service's view

`:api` (or `:api list`) opens the list of the APIs added: one line for each file of the folder
and each service tried, by name. `j` and `k` move, `/` searches, and `Esc` or `q` closes.

A line shows:

- whether the service is kept, proposed, has an error (with the error and its line), is `tried`
  (by which agent, or `:api add`) or `tried, ended`, or is a
  [recording](#what-is-recorded) you have not kept (`recorded, not kept`);
- its base and its purpose;
- whether a token is set and whether writes are on;
- its operation count, once its description is downloaded;
- the file. A tried service's line says how to keep it.

`Enter` opens the selected service's view in place of the list, one line each; `j` and `k`
scroll it, and `Esc` or `q` returns to the list. The view shows:

- its state, and its base and description address whole;
- how the token is sent and the dates it was entered and expires, never the token;
- its purpose, and its operations under `only`
  (`87 of 1,281 operations (issues, /repos/{owner}/{repo}/labels)`);
- whether writes are on;
- a pause with the time it ends, and each agent paused for a loop
  (`claude-code paused until 14:06: the same read four times`);
- the last call with its time, agent, method and status;
- the file. A file with an error shows what could still be read, then the error with its line.

These keys act on the selected service, in the list and in its view, so you need not type its
name. The hint at the top names only the keys that act on the selected row or the service shown:
a recorded service has no token to enter or description to download, and `c` is there only
while there is something to confirm. Each key does what its command does, with the same
question and notice, and a key that does not apply says why:

| Key | What it does                                                                                        |
| --- | --------------------------------------------------------------------------------------------------- |
| `t` | Opens the masked field for the service's token (`:api token`).                                      |
| `w` | Turns its writes on or off (`:api set <name> write`).                                               |
| `c` | Asks `:api confirm`'s question for a service an agent proposed.                                     |
| `r` | Downloads its description again (`:api refresh`).                                                   |
| `l` | Opens `:mcp log` with this service's calls only (`:api log`).                                       |
| `o` | Opens its file in a tab, read-only, as `:config` does; not from the agent workspace.                |
| `y` | Copies its name.                                                                                    |
| `Y` | Copies its file's path.                                                                             |
| `d` | In the list only: removes the service, after a question ([below](#changing-or-removing-a-service)). |

##### Changing or removing a service

Each of these rewrites or adds one line of the service's file, keeps your comments and every
other line, and says the new value in a notice:

| Command                                            | What it changes                                                   |
| -------------------------------------------------- | ----------------------------------------------------------------- |
| `:api set github purpose triage my open issues`    | The purpose (up to 120 characters).                               |
| `:api set github sites github.com gist.github.com` | The hosts of its pages.                                           |
| `:api set github max_chars 50000`                  | The cap of a reply (1,000 to 500,000).                            |
| `:api set github only +pulls`                      | Adds a tag or path to `only`; `only -pulls` removes one.          |
| `:api set github write on`                         | Allows its writes; `write off` refuses them.                      |
| `:api set github write_allowance off`              | Stops `m` from being offered on its writes; `on` offers it again. |
| `:api set github base https://api.github.example`  | The address its requests go to, after a question.                 |
| `:api set github off`                              | Turns the service off; `on` turns it back on.                     |

- **`sites`** with no host removes the line, and no page names the API.
- **`only`**: the notice gives the operations before and after
  (`github: only +pulls, 87 → 111 operations`). The last entry is never removed, because a file
  without `only` keeps every operation: remove the line by hand when you mean that.
- **`write_allowance on`**: the notice says what it lets an agent do.
- **`base`** asks first, showing both addresses whole. When the origin changes, your token stays
  bound to the old one, so the service has no token until you run `:api token github` again.
- **`spec`, `auth`, `token_header` and `read_ops`** stay edits of the file.
- `:api set` is refused for a tried service (keep it first with `:api keep`), for a file with an
  error, and in a private window.

**Turning a service off.** `:api set github off` writes `enabled = false`: it turns a service
off without removing it, for a task that should go through the pages or a quota nearly spent:

- agents no longer see it in their list;
- a call that names it is refused before anything is asked or sent, with a message that tells
  the agent to use the service's pages;
- its description is not downloaded, and its pages no longer name it.

Its token, its cached operations and what you allowed agents stay. `:api` marks it `off`, and
`:api set github on` turns it back on.

**Renaming a service.** `:api rename github gh` moves `github.toml` to `gh.toml` and its token
with it, so you need not enter the token again, as you would after renaming the file by hand.

- It never replaces anything: a name that a file, a tried service or a stored token already has
  is refused.
- What you allowed an agent for `github`, such as reading it with your token, is not carried
  over to `gh`, since it was given for the old name.
- The description Vimma cached is used under the new name without a new download, and a
  description file beside it, such as `github.json`, keeps its name.
- A tried service has no file to rename: keep it first with `:api keep`.

**Removing a service.** `d`, in the `:api` list only, removes the selected service. It asks once,
naming the files, then moves `github.toml` (and `github.json` when that is its description)
aside to `github.toml.removed`, forgets its token, and ends any
[allowance of more writes](#allowing-more-writes-of-one-operation) an agent had for it.
`:api remove github` does the same from the command line, and `:api restore github` brings the
file back; enter its token again then. Vimma moves only that service's files, never another file
of the folder.

##### Keeping descriptions current

Vimma checks a description it has cached at most once a day, while the service is used, and
`:api refresh github` checks it at once. `:api refresh` alone refreshes every service you kept
that is on, one after the other.

- **Each refresh ends in a notice** that counts the operations an agent can reach:
  `github: unchanged`, `github: 9 new, 3 gone`, or why it failed,
  `github: description unreachable (the description's server answered 503)`. `:messages` keeps
  them all.
- **When a refresh fails,** your own or the daily check, agents keep the operations of the last
  description that worked, since a server that is down for an hour says nothing about the API.
  `:api` marks the service `description unreachable since 14:02` until a refresh succeeds.
- **A description in a file** beside the service's own (`spec = "github.json"`) is yours to fix:
  when it no longer converts, the service has no operations until it does.

**New operations under `only`.** A service you set up for a purpose keeps the tags and paths its
`only` names, and a publisher can add operations under a tag you accepted. Agents can use them
at once, under the same questions as the others, and Vimma keeps them visible:

- the refresh's notice says `github: 9 new, 3 gone; 12 new operations since you approved`;
- the daily check says `github: 12 new operations since you approved` once;
- `:api` shows the count on the service's line, and the service's view lists the operations
  added and gone by name.

`:api confirm github`, or `c` in the list, marks them as seen. Changing `only` yourself, with
`:api set` or in the file, counts as approving what it now holds. The record lives in your
profile, never in the service's file.

##### What asks

| The agent wants to                   | What happens                                                             |
| ------------------------------------ | ------------------------------------------------------------------------ |
| Find an operation, or read           | Runs under the agent's grant, as a page read does.                       |
| Read with your token, the first time | Asks, even under a grant; `a` covers the service until the grant ends.   |
| Change something                     | Runs under the grant; asks when it deletes, sends or the like.           |
| Pay                                  | Refused, in every mode and under any grant.                              |
| Save a whole reply to a file         | Runs under the grant; asks without one ([below](#saving-a-whole-reply)). |
| Add or widen a service               | Asks every time ([below](#services-an-agent-proposes)).                  |

**Reads.** Finding operations and reading are in `:mcp log` with the address. The log keeps the
last 500 requests of the API tools (finding, calls and proposals) apart from the last 100 other
agent requests, so a long task's browsing does not push a service's calls out. `:api log github`,
or `l` in the list, shows that service's rows alone.

The first read with your token on a connection asks even under a grant:
`◇ claude-code wants to read github with your token: GET api.github.com/user/repos`. `a` there
covers that service until the grant ends.

**Writes.** A call that changes something runs under the agent's grant, as sending a form does.
It asks you, also under a grant, when it reads as hard to undo or as reaching other people:

- its method is `DELETE`;
- its operation, its address or a short value of its body names deleting, removing,
  destroying, cancelling, revoking, transferring, archiving, merging, publishing, inviting or
  sending (`DELETE /repos/o/r`, `archiveProject`, `{"action": "remove"}`), in any case
  (`dElEtE`) or run together (`deleteall`); free text with spaces, such as an issue's title, is
  not read;
- its operation, its address or a short value names an order, a charge or a subscription
  (`createOrder`, `POST /v1/charges`, `subscribe`, `refund`);
- the name of one of its fields or query parameters names any of these, or makes something
  public (`archived: true`, `?delete=true`, `visibility`, `private`);
- the service still waits for `:api confirm`, since its description is the agent's;
- the service uses your token, unless its file says `write = true` itself and you answered `a`
  to a first question of the task that named it as one the agent may change things through.
  Run `:api set github write on` to write that line.

A batch of writes runs under the grant when each of its writes would, and otherwise asks once.
Ending the grants (`ctrl+b shift+a`) stops a write or a batch that ran under them: what has
not been sent yet is not sent.
Without a grant every write asks with `y` and `n`, and your yes makes no grant. With
[`[mcp] ask = "sends"`](#when-to-be-asked-at-each-send) every write asks under any grant, unless
you allowed more writes like it on an earlier question
([`m`](#allowing-more-writes-of-one-operation)).

**Paying.** A write that reads as paying, by the same reading with the pay words of a checkout
(`pay`, `buy`, `place order`, `osta`, `maksa` and others), is refused in every mode, with or
without a grant: nothing is sent, the agent is told to tell you the items and the total, and a
notice says `claude-code's write through shop reads as a payment, so nothing was sent: Vimma
never lets an agent pay`. Pay on the site yourself when you mean to.

The question shows the method, the whole address and each top-level field of the body, cut at
40 columns:

```text
▲ claude-code wants to send a request with your token: github → POST https://api.github.com/repos/o/r/issues  title "Crash on start", body "Steps: 1. …" (212 characters), labels ["bug"]   y send it · n stop · :mcp request shows it whole
```

- **Seeing the whole request.** Press `:` and run `:mcp request` (in the chat window of Vimma's
  own agent, `:` alone) to see the whole body, indented, every value uncut. `j`/`k` scroll it
  and `q` closes it, and the question comes back.
- **A long body says so.** A write whose body is longer than 500 characters says so on its
  question (`the body (662 characters) is not shown whole`), since the line cuts each value at
  40 columns; `:mcp request` shows it whole.
- **What `y` sends is exactly what was shown.** If the service's file or the token changes while
  the question waits, nothing is sent.
- **`a` on a write's question** sends that one write only.

**A write with no answer.** A write whose reply does not come within 30 seconds, or whose
connection fails after it was sent, is reported to the agent as `outcome unknown`. The service
may have made the change, so the agent is told to read it before it sends the write again. Where
the service's description declares an `Idempotency-Key` header, Vimma sends a key with each
write, and the same key when the agent sends the same write again after such an outcome, so that
the service makes the change once.

##### Several writes under one question

An agent can send up to 20 writes of one service under one question, such as labelling 20
issues:

```text
▲ claude-code wants to send 3 requests with your token: github → 1. POST … · 2. POST … · 3. POST …
```

Each request is numbered and shown as a single write's.

- **The whole list opens with the question,** every request with its body whole, so that none
  waits behind a line the window cut; `q` closes it.
- **`y` sends all of them,** in order, one a second. `n` sends none.
- **It stops at the first failure.** Vimma checks the service's file and token again before each
  request, and stops at the first request that fails. The agent learns which were sent, which
  failed and why, and which were not sent.
- **A refusal that names a short wait is waited out.** When the service refuses a request of a
  batch with 429 (too many requests), or with 403 and a `Retry-After` header, and names a wait
  of a minute or less, Vimma waits, sends that request once more and goes on. A longer wait, a
  refusal that names no wait, or a second refusal stops the batch.

A batch of one operation is summed up on one line: what is equal once, and what differs as a
range or a list.

```text
▲ claude-code wants to send 20 requests with your token: github → 20× POST https://api.github.com/repos/o/r/issues/{issue_number}/labels  labels ["triage"] · issue_number 31–50
```

It is summed up only when the line shows every value of every request. Then no list opens, and
`:mcp request` still shows each request whole.

##### Allowing more writes of one operation

A task that finds its writes as it goes, such as labelling each issue a search turns up, would
ask once a write. While an agent has a grant, the question of a single write offers `m`, and its
hint says what it allows:

```text
▲ claude-code wants to send a request with your token: github → POST https://api.github.com/repos/o/r/issues/31/labels  labels ["triage"]   y send it · m this and 10 more issues/add-labels in o/r, any issue_number · n stop · :mcp request shows it whole
```

`m` sends this write and lets up to 10 more writes of the same operation of the same service run
without a question, as long as each is shaped like the one you saw:

- the same body fields and query parameters;
- every path argument but the last as it was (here `o/r`);
- the last path argument (here `issue_number`) and the text values are free;
- a yes/no value (`true`, `false`) and an empty one (`null`) stay as they were;
- a number up to 999 stays between 0 and 10, or twice the one you saw when that is more (a
  quantity of 6 allows up to 12); the numbers of one field in a list of lines add up to that
  bound together;
- a list stays a list of at most 10 elements, or twice as many as you saw, and an object stays
  an object;
- no new yes/no value or number appears where the one you saw had none;
- for an API recorded from a site's own requests, a value of one word stays one word of about
  its length, with no other marks than the ones it had, so an id field never gets text with
  spaces or new punctuation;
- a body may be at most twice as long, or 2,000 characters.

A write whose body is a list rather than named fields (several basket lines sent at once, for
instance) offers no `m` and asks every time.

**What you are allowing.** Those requests are ones you do not see before they are sent, chosen by
an agent that a page it reads can steer: within the token's reach it can, for instance, put
other labels on other issues of that repository.

**Where you see them:**

- in a notice with what it sent,
  `github POST https://api.github.com/repos/o/r/issues/32/labels labels ["triage"] (allowed, 3 of 10)`;
- in a `:mcp log` row and a line of Vimma's chat;
- in the status bar, which shows the writes left (`▲ github 7 more writes`);
- in `:mcp`, which lists each allowance;
- in a conversation's record, as one line with their count and replies:
  `POST shop.example/api/basket/lines: 43 writes under m, all → 200`.

A write that does not fit asks as any write does, and the allowance stays for those that do.
Covered writes count towards the [write limit](#limits-on-api-calls), and one over it is refused
without ending the allowance.

**The allowance ends:**

- after 10 writes;
- when the grant ends (`ctrl+b shift+a`, `:mcp revoke`, the agent quitting, the end or stop of a
  task of Vimma's own agent);
- when the service's file or its token changes;
- when one of its writes fails;
- when Vimma quits.

Pressing `m` again starts a new count of 10. A count typed before `m` is ignored.

**`m` is never offered:**

- without a grant;
- on a tried service, or one still marked `proposed` (until `:api confirm`);
- on a batch's question;
- for a `DELETE`, or for an operation whose name, path or summary reads as deleting, removing,
  destroying, cancelling, revoking, transferring, archiving, merging, publishing, inviting,
  sending or paying;
- for a service whose file sets `write_allowance = false`;
- for a write of a recorded site whose body is a list, such as a basket's lines sent at once:
  its question shows each line's fields, and each such write asks.

##### Limits on API calls

Calls are limited by kind, for each agent and for each service, since two agents on one service
spend one quota with it. A call over a limit is refused with the wait, and nothing is sent.

| Kind of call                                                | Limit                                                            |
| ----------------------------------------------------------- | ---------------------------------------------------------------- |
| Finding an operation                                        | 120 a minute.                                                    |
| A read                                                      | `[mcp] api_per_minute` a minute (120), and 30 in any 10 seconds. |
| A read of a service an agent proposed, until you confirm it | 60 a minute.                                                     |
| A write                                                     | 30 a minute.                                                     |
| Proposing a service                                         | 3 a minute, and 10 on one connection.                            |

**When a service asks Vimma to slow down** (a `429`, Notion's `529`, a `Retry-After`, or rate
headers that say nothing is left), every agent's calls to it wait for the time it names, at most
5 minutes. A notice says so, `github paused until 14:05 (429)`, and `:api` marks the service
`paused`.

- Vimma reads the rate headers of GitHub, GitLab, DigitalOcean, Cloudflare, Discord, Jira,
  OpenAI, Sentry and the others that use the common `RateLimit` and `X-RateLimit` names.
- A `403` that names no wait is shown as the failure it is, since it usually means the token
  lacks a permission.

**When an agent loops.** An agent that sends the same read a fourth time in a minute, or calls
after five failed replies in a row, has its calls to that service refused for a minute, with a
message that tells it to change the request or use the service's pages. Other agents carry on.
The service's view in `:api` shows which agent is paused, until when and why.

##### Saving a whole reply

To keep a large reply, such as every open issue in a spreadsheet, an agent calls the operation
with `save_as`, a `.csv` or `.json` file name. The read runs as any read does. Once the reply has
arrived, the file is written under your grant without a question; without a grant Vimma asks
each time, with `y` and `n` only:

```text
▲ claude-code wants to save an API reply: petstore → "pets.csv" text/csv (.csv) 86 kB, 1,240 rows, to ~/Downloads/vimma-agent   y save it · n stop · :mcp request shows the text
```

- **`y` writes the whole reply,** after the agent's `fields`, as a
  [file Vimma's own agent saves](#saving-to-a-file) is written: to the agent download folder,
  readable by you alone, never over another file, scanned when ClamAV is set up and listed with
  `◇ agent`.
- **The rows never pass through the model.** The agent is told only one line, such as
  `saved 1,240 rows to pets.csv (86 kB) in ~/Downloads/vimma-agent`, with a `.csv` file's
  columns when it named no `fields`. It spends no tokens on the rows and cannot change a value
  on the way, and a reply longer than `max_chars` is saved whole, up to a reply's 5 MiB.
- **`n` writes nothing,** and the agent gets none of the reply.
- **Your token is never in the file.** Vimma writes it from the reply after replacing the token
  with `[token]`, and refuses a file that would still hold it.
- **Seeing the file first.** `:mcp request` (in the chat window, `:`) shows the file's whole
  text before you answer.

**The two formats.** A `.json` file holds the reply indented. A `.csv` file needs a list of
objects: one row each, a column for each of the agent's `fields` in order, or for each key of
the first object, and a nested value as JSON text in its cell. Text cells are quoted, and a cell
that starts like a formula gets a `'`.

**Lists in several pages.** A service that splits a list into pages and names the next one in a
`Link` header, as GitHub and many others do, is saved whole in one file. Vimma reads the next
pages itself, under the same approval as the read, before the save asks, and then asks once.

- The question and the agent's line count the pages, and say when more remain and why:
  `saved 4,800 rows from 20 pages to orders.csv (2.1 MB) in ~/Downloads/vimma-agent; more remain (20 pages)`.
- Vimma follows only an `https` address under the service's `base`, never one the agent names.
  It sends each page with your token and counts it against the service's rates.
- It stops after 20 pages, 50 MiB or 5 minutes, or at a next page elsewhere.
- A `.csv` file takes the first page's columns; a `.json` file holds one list of every page's
  items.
- If any page fails, nothing is saved and nothing is asked.

**Limits.** A call that changes something, and several writes under one question, cannot use
`save_as`. A read whose reply is an error comes back to the agent as without it. A save counts
against the 5 saves a minute and 50 a connection that a file Vimma's own agent saves does.

##### Services an agent proposes

An agent that finds a service's description can propose it, saying what it means to do with it:

```text
▲ claude-code proposes an API: "petstore" → requests go to https://petstore3.swagger.io/api/v3 · 19 operations · description https://petstore3.swagger.io/api/v3/openapi.json · reads only, no token · the agent says "list the pets that are sold"   t try until this agent quits · k keep · n no
```

The proposal asks every time, and your answer picks how long the service lasts:

- **`t` tries it** for that agent alone, while you see whether it helps. The service is held in
  memory, read-only and without a token, and nothing is written.
  - The try lasts until the agent disconnects. In the chat window of Vimma's own agent, the hint
    says `t try in this conversation`, and it lasts until you delete the conversation.
  - It ends earlier with `:mcp revoke`, `:api drop petstore` or a restart.
  - No other agent sees it. A call that would change something is refused before anything is
    asked, and `:api token petstore` is refused until you keep it.
- **`k` keeps it.** Vimma creates `apis/petstore.toml` with `spec`, `base`, the `purpose`, the
  `only` list when the agent named one, `write = false` and `proposed = true`, and never
  replaces a file of that name. Its description is cached only then.
- **`n`**, `Esc` or `x` refuses it. `y`, `a` and a count are no answer, so a key pressed by habit
  never picks a lifetime for you.

`:api keep petstore` keeps a tried service later, without a new question: while the try runs,
and after it ended, until Vimma quits, so you can decide once the task is done.

**What Vimma checks before it asks.**

- Vimma reads the description first, so the question counts the operations the agent would
  reach, and you are never asked about a description that does not name that `base` as its
  server. A
  description that gives its server as a template, such as `https://{region}.api.example.com`,
  accepts a `base` that fills it in, as long as the template spells out the domain itself
  (`example.com`).
- For an agent you have not allowed, you are first asked, as for any step, whether it may have
  Vimma read the description at its address.
- A large service is proposed for a part of it. The agent names the tags or paths it needs, up
  to 16, each of which must keep an operation of the description, and the question shows what
  they keep, such as `87 of 1,281 operations ("issues", "/repos/{owner}/{repo}/labels")`.
- A proposal of more than 100 operations is refused before you are asked, and the agent is told
  the description's tags so it can choose fewer.
- The purpose comes last on the line, in quotes behind `the agent says`, after what Vimma itself
  checked, so that the agent's words cannot pass for the address or the count. It is shown only
  to you, in the question and in `:api` (as the agent's words until you confirm the service),
  and never goes back to an agent.

**A proposed service reads only until you have looked at it.** `proposed = true` marks a
service an agent proposed. While the line is there:

- the service is listed as proposed;
- its first call on each later connection asks even under a grant;
- `:api token` on it warns you to check that its origin is the service's own;
- `:api set petstore write on` is refused.

Check `base`, and confirm the service with `:api confirm petstore`: it shows `base`, the
description's address, the purpose and the operations, and `y` removes the `proposed` line
(deleting the line by hand confirms it too). `:api set petstore write on` then allows its
writes, each asked as [above](#what-asks).

**Widening a service.** An agent that needs more of a service it already has proposes it again,
with the same description and `base` and the tags or paths to add. The question says what the
widening adds to what is in force, and what the service may do as its file says:

```text
▲ claude-code proposes to widen an API: "github" → requests go to https://api.github.com · adds 24 operations ("pulls") to the 87 in force · description https://… · reads only, with your token · the agent says "label the stale pull requests too"   t try until this agent quits · n no
```

- **A widening is always a try.** `t` gives that agent the wider service until it disconnects,
  and writes nothing. No other agent sees the added operations, and `:api drop github` ends it.
- **`:api keep github` then writes it** to the service's file, whoever wrote the file, by
  rewriting only its `only` and `purpose` lines and keeping your comments and every other line.
- A widening ends for good when you edit the file, and holds at most 100 operations, as a
  proposal does.
- `:mcp request` shows the whole `only` list when the question cuts it.
- Another description or `base` under the same name, or a list that adds nothing, is refused
  before you are asked.

**Turning proposals off.** `[mcp] api_propose = "off"` in `config.toml` refuses every proposal
before anything is asked, and an agent that lists the APIs is not pointed to proposing one.
Until Vimma has read a valid `config.toml` (while it starts, or while the file has errors),
every proposal is refused and the agent is told to try again, so the setting holds from the
first moment.

#### Recording a site's API

Most sites you use every week publish no API: a grocery shop, a library, a transport operator.
Their pages still fetch what they show as compact JSON, and Vimma can record those requests
while you use the site, so that an agent calls them directly afterwards. A weekly grocery order
then costs an agent one search and one basket request for each product, instead of a results
page, an element list and a click, and you answer two or three questions for the whole order.

It takes three steps, the first two once for a site:

1. **You record**, or tell an agent to ([below](#telling-an-agent-to-record-a-sites-api)). In a
   tab of the agent workspace, signed in on the site, run `:api record shop` and answer `y`,
   use the site as you would for the task (search, open a product, add it to the basket), and
   run `:api record stop`.
2. **An agent proposes** the few operations its task needs, Vimma's own or one connected over
   MCP, and you answer one question: `k` keeps them, `t` lets the agent try the reads first.
   Or you pick them yourself, with no agent.
3. **Later tasks call them.** Reads run under the agent's grant. A change asks you, and `m` on
   its question allows 50 more of the same operation.

Vimma keeps the shapes of the requests (their names, types and structure) and, of the values
that went through them, only the few the site sends every time, which you see before they are
kept. A call uses the sign-in you made on the site yourself. Only your `y` starts a recording,
also when an agent asks for one, and only you keep what it saw; no page can.

**Where it does not help.** A site whose script signs or computes each request (a signature, a
device fingerprint, a challenge's answer) fails the first call. A site that sends its product
data only inside HTML pages or a framework's server components, or searches on another
company's server, leaves nothing to record for that part. The recording's stop says what it did
not cover ([below](#what-is-recorded)), and the agent uses the site's pages there.

Recording, and an agent's proposal of a recording, need agents turned on (`:mcp on`); picking
the operations yourself does not, and Vimma's own agent calls a kept service without it. The
commands below are typed on the Vim-style command line (`:`), and the keys that answer a
question are the ones its hint shows. As everywhere in Vimma, the keys you press to get there,
such as the tmux-style prefix `ctrl+b` and `ctrl+b shift+a`, can be remapped in
[config.toml](#configtoml).

##### Recording

Go to the agent workspace (`:ws agent`), open the site and sign in. Then:

```text
:api record shop
```

`shop` is the name the service gets: 1 to 32 of `a`-`z`, `0`-`9` and `-`, starting with a
letter, as for any [service](#the-service-file). Vimma asks first, in its own prompt line:

```text
Record shop.example as "shop"? Vimma keeps the shapes of the site's JSON requests and, of their values, only ones the site sends every time, which you see before they are kept. The site may not allow automated use and may restrict your account.   y record · n no
```

`y` starts the recording, and the status bar of every window shows `● rec shop 9 seen`, with
the number of operations seen so far, for as long as anything is observed. Now use the site, by
hand or by letting an agent drive its pages. The recording observes every agent tab on the
site: the agent workspace's own and those of each conversation of
[Vimma's own agent](#vimmas-own-agent), so tabs an agent opens meanwhile are recorded too, but
never your other workspaces or a private window.

- **Do each thing the agent should do later:** a search, a product page, the basket, adding a
  product, changing a quantity.
- **Type your searches into the site's own search field**, as you would. Opening a results
  page by its address can skip the request a typed search makes, and the recording then sees
  only the suggestions the page shows.
- **Do it with three different items** where an address names the item in words. Vimma tells
  the fixed parts of an address from the changing ones by seeing them change; a part with
  digits in it is taken as changing at once, except an API version such as `v2`. A word seen
  in an address fewer than three times is kept as part of the address
  ([below](#what-is-recorded)).
- **Leave out the checkout.** Requests that read as ordering or paying are not recorded
  (below), so there is nothing to gain from going there.

`:api record stop` ends it and says what was seen and how to keep it:
`recording shop stopped: 9 operations seen · not kept yet: ask an agent to use shop, or pick them in :api (Enter, p) · it waits 7 days`.
A recording also ends by itself, with a notice that names the reason, when:

- the tab it started on closes, or the agent workspace is closed;
- agents are turned off (`:mcp off`);
- it has run 30 minutes or observed 1,000 requests ([the caps](#the-caps-in-mcp)).

Quitting Vimma ends it too, and what it saw waits for you ([below](#what-is-recorded)).

One recording runs at a time. `:api record` is refused, with the reason, in a tab outside the
agent workspace and the conversations of Vimma's own agent, on a page that is not `https` or is
on a local address, in a private window, while agents are off, and for a name that another
service already has.

##### Telling an agent to record a site's API

Tell the agent in words, for example "search the shop for oat drink and record the site's API
while you do it": an agent connected over MCP, or a conversation of
[Vimma's own agent](#vimmas-own-agent). The agent opens the site and asks for the recording with
`vimma_api_record`. Under the grant you gave that agent, or for a task of Vimma's own agent sent
with `Enter`, it starts without a question, and the notice names the agent and the site. Without
a grant Vimma asks you each time:

```text
▲ claude-code wants to record shop.example as "shop". The site may not allow automated use and may restrict your account. Vimma keeps how its requests are built, and of their values only fixed ones such as a store's id, which you see first.   y record · n no
```

- **`y` starts it.** The status bar shows `● rec shop 9 seen` while it runs. It records what
  your own recording would ([above](#recording)), in every agent tab.
- **`n`** refuses it, and the agent is not asked again about that site until its task or
  connection ends. `a`, `m`, `x` and a count are no answer.
- The recording ends when the agent stops it, when its task ends or it disconnects, when you
  type `:api record stop`, and at its caps. It does not end when a tab closes or with
  `:mcp revoke`. When the agent stops it, the recording first waits a few seconds at most for
  the replies to requests its pages already sent, such as the search a results page makes as
  it loads, and records nothing sent after the stop.
- The agent then proposes the operations its task needs, and you keep them with `t` or `k` as
  for any [proposal](#services-an-agent-proposes): the recording's `y` keeps nothing. Vimma's
  own agent is given the API tools from the step after its recording starts, and in the
  conversation's later tasks while that recording waits to be proposed, so "propose what you
  recorded" in a new message works too.
- Everything else is as for your own recording: [what is recorded](#what-is-recorded), the
  [proposal](#keeping-what-an-agent-proposes) with its values and `r`, and
  [tokens the site derives](#tokens-the-site-derives).

An agent asks at most 3 times a minute and 10 times on one connection (or in one task of a
conversation). `[mcp] api_propose = "off"` refuses its start too. You can always record
yourself with `:api record` on a tab of the agent workspace (`:ws agent`) or of a conversation.
Without a name it uses the site's, such as `k-ruoka` for `www.k-ruoka.fi`, or the name you kept
the site under, and the question shows it before you answer; `:api record <name>` picks another.
Once it runs, reload the page, since requests the page made before the start are not recorded,
then do what agents will do there, such as a search, a product page and a basket, and end with
`:api record stop`.
`ctrl+b ?` filtered with `record` lists it, and `api_record` in `[keys]` gives it a key.

##### What is recorded

Vimma watches only the requests that the site's own pages make with scripts, in the agent tabs
(the agent workspace's and each conversation's), to the site itself (`shop.example` and the
hosts under it), and only those answered with JSON. Images, documents, fonts, requests to
other sites, and everything in your other workspaces and in private windows are never looked
at.

From each such request it keeps a shape:

- the method, the host and a path with its changing parts as parameters
  (`/api/products/{p1}`);
- the names of the query parameters, and the names and types of the fields of the body and of
  the reply, three levels deep;
- for GraphQL, the operation's name and type, its variables' names and types, the hash of a
  stored query, and the query's text when it holds no value of its own;
- the names of the headers the page's script set, and the `Accept` type it asked for when that
  is not the browser's default.

**Values the site sends every time** are the only values kept: a header or parameter value
that the page sent unchanged in at least three requests and that does not look like a sign-in,
an account or a person's details, such as a store's id or the build number of the site's
script, without which a shop may answer "Client version is too old". A value of the site's
edition, its language, version or assortment (`locale=fi_FI`, `assortment=FI`), is kept from a
single request, so a search that the page sends only when you click a filter still works with
the agent's words alone. When two of the site's requests send one name with two values, each
value stays with the requests that sent it. Your search words are never kept, even when you
searched for the same word three times: a parameter named like `q`, `query`, `search` or
`keywords` is always the agent's to fill, and a line of one already in the file is not sent.
Neither is what only a basket's or another write's body sent, such as `quantity 1`, nor a
page's number, size or offset: the agent fills those for each call, and one that every request
of three or more sent is marked required, so that the agent's first call sends it. No other query or body
value, no reply, and no cookie or token is kept. What
the site sent and received stays in memory while the recording runs and is dropped when it
stops; it never reaches a log, an agent or a model, and a kept value reaches a file only through
your keep ([below](#keeping-what-an-agent-proposes)). The other exception is a word in the
address itself: a part of the path made of letters only, such as `oat` in `/search/oat`, is kept
as it is, and shows in the operation's id, until the recording has seen three different words
in that place. That is what the three items above are for; look through the seen list before
you keep anything from it.

**Ordering and paying are left out.** A request whose address, GraphQL name or field names
hold a word such as order, checkout, pay, payment, purchase, buy, billing or card is not
recorded, and neither is any request made while the page shows a payment card field. Such a
request gets no name, so nothing can ask for it later. The list only counts them:
`3 requests not recorded (order or payment)`. The words are a list, mostly English: a shop
that names its order request otherwise has it recorded as a write, which then runs under the
agent's grant like any other write, and asks only with `[mcp] ask = "sends"`
([known limits](limits.md#agents-mcp)).

**Telemetry is left out too.** A write whose address reads as tracing, analytics or a beacon
(words such as trace, metric, beacon, sentry, analytics, collect or pixel) and whose reply is
empty or only acknowledges it, a write whose address is mostly random letters and digits, and
JSON sent the way a tracker's beacon sends it (as plain text, to another of the site's hosts,
with no header of the page's script) leave no shape and are counted apart:
`4 requests not recorded (telemetry)`.

**What a recording does not cover.** Some sites send their results as pages (HTML, or a
framework's React Server Components) or search on another company's server. A recording cannot
use those, and its stop says so, as `:api`'s view of it does:

```text
recording shop stopped: 1 operation seen · 7 replies were page data, not JSON · 9 requests went to a81f-dsn.search.example, which a recording does not cover · not kept yet: ask an agent to use shop, or pick them in :api (Enter, p) · it waits 7 days
```

A recording that saw no operation at all ends `nothing to keep`, and leaves no list, mark or
file behind. An agent then uses the site's pages for that part. Of a request to another host
Vimma reads only the host's name and whether the reply was JSON, never what was sent, and the
name alone cannot tell a search from a tracker.

Requests to the same address pattern are one **operation**, with an id made from it:
`get-api-products-p1` for `GET /api/products/{p1}`, `post-api-basket-lines`,
`query-SearchProducts`. An operation is a **read** when it is a `GET`, a GraphQL query, or a
GraphQL operation the page only ever sent by `GET` with its stored query's hash, and a
**write** otherwise.

After the stop the operations wait as a **seen list** for 7 days, also across a restart, in a
file in your profile that only you can read. It goes when you keep it, record that name again,
or after 7 days; `:api remove shop` forgets it sooner, and asks first, since nothing brings it
back. While it waits, the status bar shows a quiet mark, `○ shop not kept`. `:api` lists it as
`recorded, not kept`, and `Enter` shows each operation:

```text
operation  get-api-products-p1 · GET shop.example/api/products/{p1} · read · seen 4
operation  post-api-basket-lines · POST shop.example/api/basket/lines · write · seen 2
```

##### Keeping what an agent proposes

Ask an agent for the task: "add my usual groceries to the basket at shop.example". It finds
the seen list, and proposes the operations it needs with one line that says what for:

```text
▲ claude-code asks to use shop.example as shop for "weekly groceries": 2 reads (GET /api/basket, GET /api/search) · 1 change, asked only if it deletes, sends or the like (POST /api/basket/lines) · always sends storeId K204, X-Shop-Build 25104, as the site did · 3 of the 9 requests recorded   k keep · t try, reads only, until this agent quits · n no
```

The question leads with the agent's purpose in quotes, names each request by its method and
path, which you can check against the address bar, reads first, and then lists the values a
keep writes. It asks every time, under any grant.

| Answer | What it does                                                                                     |
| ------ | ------------------------------------------------------------------------------------------------ |
| `k`    | Keeps those operations and values in a file. Writes among them are on ([What asks](#what-asks)). |
| `t`    | Lets that agent read through them until it quits (or in that conversation); nothing is written.  |
| `n`    | Keeps nothing; the seen list stays.                                                              |

After `k` nothing more is needed, and the notice says what is on and how to turn it off:

```text
kept shop: 2 reads, 1 write · 2 values (:api shows them) · its writes run under an agent's grant, and one that deletes, sends or the like asks (:api set shop write off)
```

With `[mcp] ask = "sends"` the question says `1 change, asked each time`, and the notice says
that each write asks and that `m` on its question allows 50 more of its operation.

- **An agent names only what Vimma recorded.** A proposal of an operation the list does not
  hold, or on another host than the site's, is refused before you are asked, and an agent
  supplies no part of the description.
- **`t` reads only.** A write is refused during a try. `:api keep shop` keeps the tried
  operations later, as `k` would have.
- **More operations later.** An agent that needs one more of a kept service asks again with
  what it adds, and `k` keeps that too:

  ```text
  ▲ claude-code asks to add to shop on shop.example for "weekly groceries": 1 change, asked only if it deletes, sends or the like (POST /api/basket/items) · adds 1 of the 9 requests recorded   k keep · t try, reads only, until this agent quits · n no
  ```

  `t` lets that agent read through what it adds, and `:api keep shop` keeps it later. When you
  turned the service's writes off, a keep leaves them off, and the question says so:
  `1 change, off until :api set shop write on`.

- **Read the list before `k`.** `k` turns on the writes the question lists. Under the agent's
  grant they then run, but for one that deletes, sends or the like, which asks; with
  `[mcp] ask = "sends"` each asks. `:api set shop write off` refuses them all.
- **A search the site sends by `POST`** is a write by its method, so with
  `[mcp] ask = "sends"` each call of it would ask, and in the default mode it runs as a write
  does, at a write's pace and day's cap. When Vimma reads a proposed operation as such a search (a `POST` whose path ends in a word
  such as search, filter or suggest, with no word of a change, an order or an account, and
  only successful replies that created nothing), the question names it apart with its method
  and path and offers `r`:

  ```text
  ▲ claude-code asks to use shop.example as shop for "weekly groceries": 1 read (GET /api/products/{p1}) · 1 change, asked only if it deletes, sends or the like (POST /api/basket/items) · 1 search sent by POST, asked only if it deletes, sends or the like (POST /api/product-search/{p1}) · 3 of the 9 requests recorded   k keep · r keep, the search as a read · t try, reads only, until this agent quits · n no
  ```

  `r` keeps the service as `k` does and labels those searches reads, so the agent searches as it
  reads, without a question in either mode. `k` keeps the searches as writes.
  Look at the method and path before you press `r`: a `POST` that changes something would then
  run unasked. The agent never chooses which operations are offered.

- **Vimma's own agent** proposes as an MCP agent does: in a conversation with a model, a task
  sent with `Enter` is offered the API tools while any recording waits to be kept, your own or
  another conversation's, so you can record once and ask whichever conversation is open to do
  the task. Its `t` reads in that conversation (`t try, reads only, in this conversation`). A
  task sent with `ctrl+Enter`, which asks before each step, gets no tool list that tells it of
  a recording you have not kept; if a service is in force, its find names one only after your
  `y`. After the keep the chat calls the service either way.

##### Picking operations yourself

You can keep operations without an agent. In `:api`, select the seen list and press `p`, in the
list or in its view. The picker names each request by its method and path, such as
`GET /api/basket`; the selected row adds its host, its fields and the id agents call it by.

| Key                  | What it does                                                         |
| -------------------- | -------------------------------------------------------------------- |
| `j` / `k`, `↓` / `↑` | Move.                                                                |
| `space`              | Marks or unmarks the operation.                                      |
| `r`                  | Lets a write run without a question, and marks it; `r` again undoes. |
| `Enter`              | Keeps the marked operations.                                         |
| `Esc`, `q`           | Back to the seen list.                                               |

The purpose prompt that follows is optional: `Enter` alone keeps the service with the site and
the day you recorded it, such as `shop.example, recorded 2026-12-06`. The values a keep writes
are counted in that prompt (`sends 2 fixed values`) and listed above it, since no question
follows.

`r` is for a request that only reads although it is not a `GET`, such as a search sent by
`POST`: it then runs under the grant instead of asking each time. On a `POST` that does not look
like a search, such as a basket's, the first `r` warns you and only a second `r` labels it,
since a write labelled that way would change things without asking. A `DELETE`, `PUT` or
`PATCH` and a GraphQL mutation cannot be labelled, and an operation's id cannot be renamed.

`p` on a kept recorded service opens the same picker with the kept operations marked, so you can
add or drop operations without recording again: `Enter` keeps the marks at once. Marking a write
turns writes on for the service, and leaving none turns them off.

##### The recorded service's files

A keep writes two files beside your other [service files](#the-service-file), readable by you
alone:

```toml
# ~/.config/vimma/apis/shop.toml
source = "recorded"
site = "shop.example"
purpose = "weekly groceries"
only = ["get-api-search", "get-api-basket", "post-api-basket-lines"]
write = true

[headers]
X-Shop-Build = "25104"

[defaults]
storeId = "K204"
```

and `apis/shop.recorded.json`, the recorded shapes with the day of the recording, which holds
no value.

| Key               | What it sets                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| `source`          | `"recorded"` marks the file; without the line a file is a published service's.                 |
| `site`            | The site the requests go to, in place of `base`.                                               |
| `only`            | The ids of the operations an agent may call.                                                   |
| `read_ops`        | The writes you labelled as reads in the picker.                                                |
| `write`           | `false` refuses every write. A keep sets `true` when it keeps a write.                         |
| `write_allowance` | `false` never offers `m` on a write's question.                                                |
| `shared_sign_in`  | Whether conversations use the agent workspace's sign-in ([below](#whose-sign-in-a-call-uses)). |
| `purpose`         | What the service is for, as the proposal said or you typed.                                    |
| `[headers]`       | Values the site sent every time in a header, sent with the operations whose page sent them.    |
| `[defaults]`      | Values the site sent every time as a parameter, sent when the agent leaves that parameter out. |

`:api` shows the kept values in the service's view. You can correct one by hand, such as a
build number that went stale; the agent is told only that Vimma sends a recorded value, never
the value. A recorded service has no `spec`, `base`, `auth` or token: it signs in with the
cookies of the container the call is made in, so `:api token shop` is refused.
`:api set shop write on|off`, `write_allowance on|off`, `shared_sign_in on|off`, `off` and `on`
work as for any service; `:api rename` and `:api refresh` do not, because the description is a
recording of one site under one name. `:api remove shop` moves both files aside, and
`:api restore shop` brings them back.

##### Reads

An agent finds a recorded service's operations with `vimma_api_find` and calls them with
`vimma_api_call`, as it does a [published service's](#apis-for-agents), with `fields` to keep
the reply small. A read runs under the agent's grant without a question of its own. Without a
grant it asks as any step does, and the question says whose sign-in the call uses:

```text
◇ claude-code wants to read shop with the agent workspace's sign-in on shop.example: GET shop.example/api/products?q=oat+drink   y once · a until it quits · n deny · x mute
```

Reads are limited as a published service's are ([limits](#limits-on-api-calls)), and a recorded
service makes at most 1,000 reads a day ([the caps](#the-caps-in-mcp)). A reply cannot be saved
to a file with `save_as`.

##### Writes, and `m` for 50 more

Every call that changes something asks, and shows the method, the whole address and each field:

```text
▲ claude-code wants to send a request with the agent workspace's sign-in on shop.example: shop → POST https://shop.example/api/basket/lines  productId "771", quantity 2   y send it · m this and 50 more to this address, any values · n stop · :mcp request shows it whole
```

`y` sends that one request. While the agent has a grant, `m` sends it and lets up to 50 more
writes of the same operation run without a question, which is what a basket of 40 products
needs. Each of those must be shaped like the one you saw:

- the same body fields and query parameters, and a body at most twice as long, or 2,000
  characters;
- every changing part of the address but the last as it was. The last one is free when it
  holds a digit, as a product or line number does, and the hint then says so
  (`to this address with any last id`);
- a query value without a digit as it was, since a word there can name the action.

A write that does not fit asks as usual, and the allowance stays for those that do.

**What you are allowing.** You do not see those 50 requests before they are sent, and a page
the agent reads can steer what goes into them: other products, other quantities, within what
your sign-in on the site can do.

**Where you see them:** each one is a notice
(`shop POST https://shop.example/api/basket/lines (allowed, 3 of 50)`), a `:mcp log` row and a
line of Vimma's chat; the status bar counts down (`▲ shop 47 more writes`), and
`:mcp` lists each allowance.

**It ends** after 50 writes; when the grant ends (`ctrl+b shift+a`, `:mcp revoke`, the agent
quitting, the end or stop of a task of Vimma's own agent); when the service's file changes or
the site is recorded again; when one of its writes fails or the operation
[goes stale](#when-the-site-changes); and when Vimma quits. `m` again starts a new count of 50.

**`m` is not offered** without a grant; for several writes under one question; for a `DELETE`;
when the operation's id, its address or a short value read as deleting, removing, destroying,
cancelling, revoking, transferring, archiving, merging, publishing, inviting, sending or paying;
when a field's name or a value reads as a password, email address, phone number, login or
one-time code; or when the file says `write_allowance = false`
(`:api set shop write_allowance off`), which suits a site where no change should repeat unseen.

**Several writes under one question** work as for a
[published service](#several-writes-under-one-question): up to 20, asked once with `y` and `n`,
then sent in order. Writes of a recorded service, the covered ones included, go out at most one
a second, and a service makes at most 200 a day.

##### Tokens the site derives

Many sites want a fresh anti-forgery (CSRF) token with each change, which their pages read from
a cookie or from an earlier reply, and some hand out values such as a basket's id that a read
returns. While recording, Vimma notices where such a header's or parameter's value came from,
when the page sent it in at least three requests and each time it equalled a cookie or a field
of an earlier read, and keeps only that: the name with the cookie's name, or with the field of
another operation's reply, such as the field `csrfToken` of `get-api-session`.

- **Fetched fresh, never stored.** For each call that needs one, Vimma reads the cookie, or
  makes the read that supplies the field, right before the request, and uses the value for
  that one request.
- **The agent never sees it.** The value is in no result, and when an agent itself calls the
  read it comes from, that field is left out of the reply.
- **The question says so.** A write that needs such a read names it
  (`with a token from get-api-session`, or `· with p1 from get-cart` for a parameter). The read
  counts as one read, and `:mcp log` lists it as Vimma's own.
- **A parameter is fetched only under a grant,** before the call's question, so that the
  question shows the whole address; an agent without a grant has to pass the value itself.
- **When it cannot be fetched,** the call fails and the agent is told to use the site's pages.
  That also happens on a site whose page computes or signs the value, which Vimma does not
  imitate.
- **Values the page keeps in its own storage,** such as a visitor's session id that a shop's
  search wants, are handled the same way: the recording notes only the entry's name and its
  page, and a call that leaves the value out reads it from that page, open in the agent
  workspace (or the conversation). When no such page is open, nothing is sent and the agent is
  told to open the site first.

##### Whose sign-in a call uses

A call carries the cookies of one container, so it acts as whoever signed in there:

- **An MCP agent** (Claude Code, Codex and the others) uses the agent workspace's sign-in: the
  one you made on the site's page before recording.
- **A conversation of [Vimma's own agent](#vimmas-own-agent)** has a container of its own, and
  starts signed out. Sign in on the site in the conversation's tab (`gt` goes to it), or let
  the service use the agent workspace's sign-in.

The first time a conversation's call finds no sign-in of its own, while the agent workspace has
one, Vimma asks once for that service:

```text
▲ built-in ("Weekly groceries") wants to use your sign-in on shop.example for shop in every chat: it is the agent workspace's, and this chat's own tabs are not signed in · first call GET shop.example/api/products?q=oat+drink   y yes, in every chat · n no, sign in in this chat's own tab
```

- **`y`** writes `shared_sign_in = true` to the service's file. From then on every
  conversation's calls of `shop`, in conversations you start later too, use the agent
  workspace's sign-in: reads run under each conversation's grant with no further question, and
  writes still ask (or run under an `m` you gave in that conversation).
- **`n`** writes `shared_sign_in = false`: each conversation signs in itself, and the question
  is not asked again.
- **The conversation's own tab stays signed out.** No cookie is copied, so to see the basket an
  agent filled, look at the site's page in the agent workspace, not in the conversation's tab.
- **Changing it.** `:api set shop shared_sign_in off` ends the sharing and
  `:api set shop shared_sign_in on` starts it; `:api` shows which holds. `:mcp forget` deletes
  the sign-in itself, with the agent workspace's other cookies.

When a call finds no cookie for the site at all, nothing is sent and the agent is told where
you should sign in first, unless the recording itself sent none, as on a shop used signed out:
such a service is called without one. For a conversation whose service has no `shared_sign_in` line yet, a
notice in Vimma also names both remedies.

**A cookie is not a sign-in.** Vimma can tell that a container holds a cookie for the site, not
that you are signed in there: after a visit without signing in, a call is sent signed out, the
site answers 401 or 403, and the agent is told to have you sign in on the site's pages.

##### When the site changes

A site changes its pages when it likes, and its requests with them. Vimma notices when a
recorded operation no longer fits:

- **Stale.** An operation is marked stale when a reply with the kind of status it was recorded
  with is not JSON (an HTML page where data was), when the site no longer knows the GraphQL
  query it sends, or when three replies in a row have another kind of status than recorded or
  lack a top-level field that every recorded reply had (a missing field counts only for an
  operation the recording saw three times or more). A stale operation is refused before anything
  is sent, the agent goes back to the site's pages, and `:api` shows `stale (2 operations)`.
- **One error is not enough.** A single reply with an error status, such as a 404 for a product
  that is gone or a 502 page while the site is down, marks nothing: it counts towards the three
  in a row, and a reply with the recorded kind of status starts the count again. A 401 or 403
  never counts: it tells the agent to have you sign in.
- **What the agent sees of a failed call.** A JSON error goes back to the agent with its status
  and its body. A reply that is not JSON never reaches the agent, because a page of the site
  can hold what the site shows you when you are signed in: a failed one comes back as its
  status alone, and a successful one as an error. For a write, that error says that the change
  was made, so that the agent does not send it again.
- **You are told.** A call that Vimma refuses before anything is sent says so in its notice,
  with the reason, so you can fix what only you can, such as signing in on the site's page:
  `claude-code did not call the shop API at shop.example: not signed in on shop.example in the agent workspace`.
  An operation that goes stale says so once:
  `shop: GET /api/search no longer matches shop.example, so agents use the site's pages for it. Record shop again: :api record shop`.
- **Recording again** is the remedy. Run `:api record shop` on the same site, use the part that
  changed, and stop. Vimma then shows what changes and asks:

  ```text
  shop was recorded again on shop.example: 1 changed: get-api-search · no longer stale: get-api-search · 2 not seen this time stay as they were. Replace what it saw? Agents get no new operation.   y replace · n keep the old one
  ```

  `y` replaces only what the new recording saw and ends every allowance of `m` for the
  service. The operations you did not use this time stay kept as they were, so you can record
  only the part that changed, such as the search; one that was stale stays stale until a
  recording sees it again. Nothing is ever added to `only`. A write you
  labelled a read with `r` loses that label when its operation changed, went away or is new
  in this recording, because a changed request may no longer only read: the question lists
  them after `no longer labelled reads:`, `y` removes them from `read_ops`, and they ask as
  writes again until you add them back to `read_ops` in the service file. The question also
  lists each value the site sent every time that is new or changed, with the old value
  (`X-Shop-Build 25311 (was 25104)`), and `y` writes those lines; it removes none, since a
  line may be your own. `n` keeps the old description.

- **Older than 30 days.** `:api` and every question of the service's calls then say
  `recorded 34 days ago; record it again with :api record shop`. Calls keep working.

##### The caps in `[mcp]`

A recording ends by itself, and a recorded service stays within what a person does on a site in
a day. The four caps are keys of `[mcp]` in [config.toml](#configtoml):

| Key                       | Default | Bounds      | What it caps                         |
| ------------------------- | ------- | ----------- | ------------------------------------ |
| `record_max_minutes`      | 30      | 1 to 120    | The length of one recording          |
| `record_max_requests`     | 1,000   | 10 to 5,000 | The observed requests of a recording |
| `recorded_reads_per_day`  | 1,000   | 1 to 5,000  | A recorded service's reads a day     |
| `recorded_writes_per_day` | 200     | 0 to 1,000  | A recorded service's writes a day    |

No value turns a cap off; `0` writes a day lets no recorded service write. A call over a day's
cap is refused with the time it frees, and the agent is told to use the pages meanwhile. The
day's counts hold across restarts (Vimma keeps the times of the calls, nothing else), and a
recording that runs keeps the caps it started with.

##### What never happens

- **No ordering or paying through a recording.** Requests that read as ordering or paying are
  left out of it, and a change whose address would name an order or payment through one of its
  changing parts is refused. An agent places an order through the site's pages, where
  [a payment is refused and left to you](#a-payment-is-yours).
- **No other site.** A recorded call goes only to `https` on the recorded site's own hosts and
  follows no redirect.
- **No local network.** A recorded call is refused when the site's name leads to an address on
  your machine or your local network. As a side effect, the site's own pages in that container
  cannot reach the local network either, until Vimma quits.
- **Nothing in the background.** A recorded service is called only during a task you started:
  no schedule, no refresh, no call while no agent works.
- **Shapes on disk, and only the values you saw.** The files hold shapes, ids, your purpose, a
  date and the values the site sent every time that a question or the picker showed you; the
  one word of an address that can stay is described [above](#what-is-recorded).
- **Nothing an agent can turn on.** No agent, page or agent tool starts a recording without
  your `y`, keeps operations, presses `m`, or changes `write`, `write_allowance` or
  `shared_sign_in`. An agent that closes the tab your recording started on ends it, as any
  close of that tab does.
- **No defeating a site's protection.** Vimma does not reproduce a signature a site's script
  computes, a device fingerprint or a challenge's answer; such a site fails the first call and
  the agent uses its pages.

A site may not allow automated use at all, whatever the pace, and may restrict an account for
it. Vimma says so before each recording; whether to record a site is your call.
[Known limits](limits.md#agents-mcp) lists what these rules do not catch.

##### Exporting a recorded API as OpenAPI

`:api export <name>` writes what Vimma recorded of a site's API as an OpenAPI 3.1 document, so
that you can read it in any OpenAPI tool, call the same requests from a script or another
client, or keep it beside your own code when the site is yours. It works for a kept recorded
service and for a recording shown as `recorded, not kept`, once that recording has stopped:

```text
exported shop: 14 operations to "shop.openapi.json" in ~/Downloads · 2 left out (GraphQL)
```

- **Where it goes.** The file goes to your download folder as `<name>.openapi.json`, readable by
  you alone, and is listed in the downloads picker. A second export never replaces the first: it
  is `shop.openapi (1).json`.
- **What it holds.** The shapes the recording kept, as the request and reply schemas: paths,
  parameter and field names and their JSON types. No value of any request or reply is in it,
  and nothing of your service file (its purpose, `only`, or the values in `[headers]` and
  `[defaults]`). A header the site derives, such as an anti-forgery token, is a required
  parameter that names where its value comes from.
- **What is left out.** GraphQL operations, which OpenAPI cannot name one by one, and an
  operation whose method and path another host already has. The notice counts them and the
  file lists them under `x-vimma-left-out`.
- **Read it before you pass it on.** A recording can keep a name that is data, such as a user
  name kept as a path segment, and the site may not allow automated use of what the file
  describes. Only you can export, and Vimma sends the file nowhere.

To call a site whose API also takes a token, or needs no sign-in, as a published service, name
the file as its `spec`. Its requests carry no cookie; with your session on the site, the
recorded service itself is the way.

```toml
# ~/.config/vimma/apis/shop-api.toml
spec = "~/Downloads/shop.openapi.json"
base = "https://shop.example"
```

### What agents are allowed

Nothing an agent does runs until you allow it. These sections cover what Vimma protects, how you
answer a request, what a grant covers, and the steps that ask every time.

#### What Vimma protects, and what it does not

Vimma decides what an agent can do **through Vimma**. It does not decide what the agent does
with the rest of your computer.

**Through Vimma, an agent:**

- reaches only the agent workspace's tabs. It cannot list, read or close tabs of your other
  workspaces or private windows, and never sees their cookies or logins: the agent workspace's
  container has its own. A tab you share is reopened there, so the agent gets the page, not
  your session. In the agent workspace it closes only the tabs it opened, never yours or another
  agent's, and holds at most `[mcp] max_tabs` of them.
- cannot press keys in your window, read Vimma's state, or open a page anywhere else. It
  connects with the agent role only, and `vimma-ctl mcp` never asks for full control.
  `vimma_keys` runs a fixed set of Vimma's page keys in an agent tab
  ([Moving around a page](#moving-around-a-page)), never keys of the page itself.
- runs a request only once you allow it, in a line that pages cannot reach or draw on: `y` allows
  that one request, `a` (or a count and `a`) gives a grant, and no answer within `ask_timeout`
  denies.
- gets page text and titles marked as untrusted web content, so the model is told that
  instructions inside them are not yours. This lowers the risk of prompt injection; it does not
  remove it.
- is held by limits: 4 waiting requests per agent and 16 in all, 15 new tabs a minute, 60 pages
  loaded into its open tabs a minute (by `vimma_open` with a tab, a click, a follow or a fill),
  30 `vimma_keys` calls, 30 `vimma_elements` calls, 30 clicks and fills, 12 screenshots, 30
  console reads, 6 `vimma_show` calls and 6 bookmarklets a minute, and a minute of silence after
  three noes in a row. [API calls](#limits-on-api-calls) have limits of their own. A call over
  one of these rates is refused with the limit it hit and the seconds until the next call is
  allowed, so the agent waits for the rate, not for you; Vimma's own agent waits it out by
  itself, and its step says `waiting 40 s (rate limit)`. An open, a click or a fill over the
  rate is refused before you are asked. The two page limits are yours to set in config.toml,
  from 1 to 600 a minute; they cannot be turned off, because nothing else stops an agent you
  allowed that runs in a loop:

  ```toml
  [mcp]
  open_per_minute = 15   # new agent tabs a minute
  load_per_minute = 60   # pages loaded into its open tabs a minute
  ```

  A saved change holds from the agent's next call, without a restart. `vimma-ctl mcp` holds an
  agent's parallel calls past 4 and sends them as earlier ones finish.

- waits while you fill a login in one of its tabs. From your [login key](#the-login-key) there
  until an `Esc` reaches the page, you leave the login fields with a click or `Tab`, or 10 s pass
  with none of them focused, every tool that names that tab is refused with
  `the user is filling a login in this tab in Vimma; try again shortly`, before anything asks
  you. The login key, the add-on command picker and `[addons.keys]` are never an agent's.
- has pages that get no permission prompts, pop-ups or other apps, and downloads that ask and
  are kept apart ([Downloads from the agent workspace](#downloads-from-the-agent-workspace)).
- calls only the [APIs you set up or agreed to try](#apis-for-agents), each at its one `base`
  address, never a local address and never through a redirect. Vimma holds a service's token
  and adds it itself, so the agent never sees it, and every call that changes something asks
  you unless you allowed more writes like it.

**What Vimma does not protect:**

- **Grants are wide.** A grant lets that agent use every tool without asking until it ends: read,
  open, press keys, click, fill, take screenshots and download, open public sites it has not
  used, and send forms, with text and personal details too unless `[mcp] ask = "sends"`, in
  which case only forms of hidden fields, numbers, dates, checkboxes and list choices that are
  not personal details. So a form may carry what the agent read on another site. What still
  asks is listed in [What a grant covers](#what-a-grant-covers): your own hosts; showing you a
  page; running a
  bookmarklet; a dangerous download, one ClamAV could not fully scan or one a page started by
  itself; a change through an API; and saving a file, among others. A grant
  given for a read therefore also means "let it fetch any address", and an address can carry what
  the agent has read elsewhere. `a always here` on a form's question lets that button on that site
  send up to 50 later forms without asking until the grant ends, whatever text or personal details
  they carry; a password, card, one-time-code or file field, a form with more than 64
  fields besides hidden ones, a value too long for Vimma to read whole (over 1024 characters), or a
  form
  whose fields Vimma could not read still asks. A checkout Vimma does not recognise as one (no
  card field on screen, and a button worded otherwise, such as `Continue` or an icon, or no total
  stated) runs under the grant like any other click, where a recognised one is refused
  ([what counts as paying](#checkpoints-sending-a-form-and-paying)).
  A button whose script sends data without a form asks as a form does once the agent has typed
  text or personal details into the page.
  Every call under a grant shows a notice and a row in
  `:mcp log`, so you can see where it went. A bare `a` lasts until the agent quits, which can be
  hours: give a grant for a task you are watching, a count (`15a`) when you want it to lapse by
  itself, and answer `y` one at a time otherwise.
- **A token reaches your account at that service.** The agent workspace's pages hold only its
  own logins, but a token you gave a [service's API](#apis-for-agents) is yours. Once you allow
  an agent with a grant to read with it, the agent reads whatever the token can read, and what
  it reads can leave in the address of a page it opens later. Make the token as narrow as the task, and remember that `m` on a write's
  question allows up to 10 more writes that you do not see before they are sent.
- **The name is the agent's claim.** `claude-code` in the question is what the agent says it is.
  Grants belong to the connection, not the name, and `:mcp` shows the program that started it.
  Only [Vimma's own agent](#vimmas-own-agent) is labelled `built-in`, and a conversation that runs
  an agent CLI `claude-code · Weekly groceries`; an MCP agent that calls itself either is shown
  with `(mcp)` after its name.
- **Vimma's own agent sends what it reads to its model.** With a hosted model, page text, field
  values, screenshots and your messages go to that provider. A page can still steer the model
  (prompt injection), within the agent workspace and the checkpoints.
- **The rest of your computer is the agent tool's matter.** An agent with a shell or file tools
  runs as you. It can read your files, Vimma's profile included (cookies, saved passwords, and
  the control socket's token in `vimma-control.json`), unless its tool stops it. With the token
  and MCP on, it still reaches only the agent role, where each request needs your yes or a grant
  you gave. With full control
  on, the same token would give it your keyboard and every workspace; while MCP is on, each
  full-control connection asks you first, but the safe setting is off. Turn it on only for a
  while (`:control on 15`) when you script Vimma yourself.
- **Malware running as you** can do the same, with or without agents
  ([security model](security/)).

#### Keeping agents out of your Vimma profile

Vimma's profiles are in `~/.config/vimma/vimma/` (`~/.vimma/vimma/` on older installs;
`~/Library/Application Support/Vimma/` on macOS). Nothing
an agent needs is there: `vimma-ctl mcp` reads the one file it needs itself. Use your agent
tool's settings so its own tools cannot read the folder:

- **Claude Code.** Deny its file tools the folder, and turn on its sandbox for shell commands
  with the same folder denied, in `~/.claude/settings.json`. MCP servers run outside Claude
  Code's sandbox, so `vimma-ctl mcp` still reaches Vimma. On macOS, deny
  `~/Library/Application Support/Vimma` in both lists as well.

  ```json
  {
    "permissions": { "deny": ["Read(~/.config/vimma/**)", "Read(~/.vimma/**)"] },
    "sandbox": {
      "enabled": true,
      "filesystem": { "denyRead": ["~/.config/vimma", "~/.vimma"] }
    }
  }
  ```

- **Codex CLI, Copilot CLI and opencode.** Their documented sandboxes and approval settings
  limit writes, network use and which commands run without asking, not which folders a command
  may read. Keep shell commands on approval (do not let them run unasked), and read the commands
  you approve. Running the agent tool as another user, or in a container without your
  home folder, keeps the profile out of reach entirely; `vimma-ctl mcp` then needs the
  `vimma-control.json` file and the socket's port, so this suits only a setup you build for it.

Claude Code's per-tool permission prompt (and the other tools' approval prompts) may also ask
before an MCP call. That prompt is the agent tool's; Vimma asks either way, and does not count
on it.

#### Ending an agent's access

- `ctrl+b shift+a` with nothing waiting, or `:mcp revoke`: ends every grant now, without a
  second question. The agents stay connected, and their next requests ask. `ctrl+b shift+a`
  also stops the running tasks of [Vimma's own agent](#vimmas-own-agent).
- Quitting the agent's tool: once it has not reconnected for two minutes, Vimma closes the tabs
  it opened, but a tab it handed you, the tab you are looking at in the agent workspace and the
  workspace's last tab ([An agent keeps its tabs in order](#agent-workspace)).
- `x` on a question: denies everything that agent asked and ignores it until it reconnects. Its
  calls are refused with a reply that says you muted it until it reconnects.
- `:mcp off`: disconnects every MCP agent and ends their grants; `vimma-ctl mcp` then answers
  each call with `MCP is off in Vimma`. [Vimma's own agent](#vimmas-own-agent) keeps working:
  `s` or `:agent stop` stops a conversation's task, `ctrl+b shift+a` with no question waiting
  stops every running task, and `:mcp revoke` ends the tasks' grants, so their later steps ask.
- `:mcp forget`: deletes the agent workspace's cookies and site data, each conversation's
  included, so any login an agent used there is gone. `ctrl+b shift+d` in the workspace closes
  its tabs, the conversations' too.
- Removing the server from your tool (`claude mcp remove vimma`, `codex mcp remove vimma`,
  `copilot mcp remove vimma`, or deleting the entry from `opencode.json`) stops it from starting.

#### Answering an agent

Each request an agent makes appears as one line at the foot of the window, above the status bar:

```
◇ claude-code wants vimma_read_page: 2 "Pull requests · vimma-browser/vimma" github.com/vimma-browser/vimma/pulls   y once · a until it quits · n deny · x mute
```

It names the agent (as the agent calls itself), the tool, and what it touches: the tab's place,
title and address for a read, a close, keys or a show (then the keys as they will run, or the
workspace a show switches you to), the whole address for an open (its host in bold), the number
of agent tabs for the tab list.

| Key                   | Answer                                                                           |
| --------------------- | -------------------------------------------------------------------------------- |
| `y`                   | Allow this request once.                                                         |
| `a`                   | Allow this agent every tool until it quits.                                      |
| a count, then `a`     | Allow this agent every tool for that many minutes only (`15a`).                  |
| `n`, `Esc` or `Enter` | Deny it.                                                                         |
| `x`                   | Deny it and everything else this agent asked, and ignore it until it reconnects. |
| `Backspace`           | Take back a digit of the count.                                                  |
| `m`                   | On an API write's question under a grant: send it, and allow more like it.       |

- **Nothing else answers.** Any other key does nothing and the line stays; a key held down from
  before never counts; and for its first second the line takes no key at all (the hint appears
  when it is ready, under the question in a window too narrow for both; while the line is open,
  a notice shows above it, never over the hint), so a key meant for something else cannot
  answer it. The second starts again whenever the window comes to the front or goes to the
  back, and with every key you press before it is over. A prompt, picker or the command line
  you open over the line gets your keys; the question waits and comes back when it closes. Link hints, copy mode and
  element mode keep their keys the same way (a hint label, `y` to copy): the line waits until
  `Esc` leaves them, also after `ctrl+b shift+a`.
- **It never interrupts your typing.** It opens by itself only when the window is in front,
  focus is not in a text field, you have not pressed a key for 1.5 s, no other prompt,
  picker or panel is open, and you are not in link hints, copy mode or element mode. Otherwise it waits, and the status bar says `◇ agent 1?`; press
  `ctrl+b shift+a` to answer it then. It never takes focus: answer, and you carry on where you
  were. If you click into a text field while it shows, it goes back to waiting.
- **One at a time**, oldest first, but a checkpoint of Vimma's own agent, which has no time
  limit ([Vimma's own agent](#vimmas-own-agent)), comes after the questions that have
  one. An agent may have 4 waiting, and all agents 16. With no answer within 50 s
  (`[mcp] ask_timeout`) the request is denied (`agent request timed out (denied)`). Three noes in
  a row from one agent ignore it for a minute.
- **Not in front?** When Vimma's window is not the one you are using, it is marked urgent (on
  Hyprland, the workspace is highlighted) and a desktop notification says, for example,
  `claude-code asks to use Vimma's agent workspace (read a page)`. It carries no address or
  title and no buttons: you answer in Vimma. `[mcp] notify = false` turns the notification off.
- **Grants show.** `◇ agent granted` while an agent may act without asking (`◇ agent 14m` counts
  down a grant of minutes). The steps a grant lets through show no notice of their own: the tab
  marks below and `:mcp log` keep each one, and Vimma speaks when the agent asks, hands you a
  tab, shows you a page, is refused something you should know about, or ends its session. With
  `[mcp] ask = "sends"` each step shows a notice too
  (`claude-code read "Pull requests · vimma-browser/vimma" (grant)`, or `(grant, 12m left)` under
  a grant of minutes). `ctrl+b shift+a` with
  nothing waiting, or `:mcp revoke`, ends them all at once. A grant also ends when the agent
  quits or `:mcp off` runs, and is never written to disk. `:mcp sites` lists each agent's grant,
  the sites its task may use and the buttons you allowed, and ends one of them with `d`.
- **You see where it works.** While an agent's request acts in an agent tab, and for 3 s after,
  that tab's entry in the [tab line](#tab-line) carries `◇`, and the status bar of a window
  that shows the tab names the agent: `◇ claude-code working here`. A request still waiting for
  your answer, or one you denied, marks nothing. Vimma draws both marks itself, outside the
  page, so a page can neither hide nor imitate them, and they do not move.

#### What a grant covers

One grant covers a task. The first question an agent asks says what a yes allows, on a second
line in Vimma's own words:

```
◇ claude-code wants to open https://www.k-ruoka.fi/   y once · a until it quits · n deny · x mute
It may then browse, click, fill and send forms, open new sites, download and save files without asking, until it quits. It never pays and never types a password or card number: it stops and leaves those to you. It may read with your tokens: github
```

Answer `a`, and that agent may use every tool until it quits, without asking: read pages, list
tabs, open and close tabs, press keys and follow links, list a page's buttons and fields,
click, fill and send forms, open sites it has not used, take screenshots, read a page's errors,
download, save files to the agent download folder, start a recording of a site's API, and find,
read and change things through the [APIs you set up](#apis-for-agents), but for a change that
deletes, sends or is otherwise hard to undo ([What asks](#what-asks)). The last part of
the line names the services whose token you stored, at most three, and among them those whose
file says `write = true` (`It may read with your tokens: github, linear, and change things
through github`); `a` lets the agent read through them and change things through those. A
service that gets its token later asks at its first read, and its changes keep asking until
the next task's first question names it. The notice after
`a` repeats the line:
`claude-code may use the agent workspace until it quits (ctrl+b shift+a ends it). It may then browse, …`

Answer `15a` instead to allow it for 15 minutes only; `[mcp] grant_minutes` makes a bare `a` a
grant of that many minutes. Requests that wait when you answer run at once.

##### When to be asked at each send

```toml
[mcp]
ask = "sends"   # "start", the default, asks once a task
```

With `ask = "sends"` the grant still covers reading, clicking and filling, but these ask again
under it, and your yes allows that one step without making a grant or ending the one in force:

- **Sending a form with text or personal details**
  ([Checkpoints: sending a form and paying](#checkpoints-sending-a-form-and-paying)): a form that
  sends a message, a name or an address is where sign-ups and messages happen. A form that sends
  only the page's own values, such as a basket's product and quantity, runs under the grant;
  a button whose script sends what the agent typed without a form asks as a form does.
  `a always here` on a form's question lets that button on that site send up to 50 later forms
  without asking until the grant ends.
- **An address on a site the task has not used**: the first time the agent opens an address it
  wrote itself, types into a page, or names a service's description on a site outside its task,
  the question names the site (`· a site this task has not used`), and `y allow this site` lets
  the agent use that site until the grant ends; `n` refuses it. An address is the agent's own
  text, so it could carry what the agent has read; a link the page offers carries none, and the
  agent follows links without asking. A task starts with the sites you named in your message or
  gave it a tab of, the addresses you answered yes to, the sites of a
  [plan](#an-agents-plan) you allowed, the sites of your [APIs](#apis-for-agents), your default
  search engine and the [sites you list in `config.toml`](#sites-every-task-starts-with), so a
  shop you name asks nothing more. A redirect of the agent's own page load to another site is
  stopped; the agent may open that address, which asks.
- **A plan** ([An agent's plan](#an-agents-plan)), every time.
- **A read with your token**, the first one of each service.
- **A write through an API** ([What asks](#what-asks)), every time, unless you allowed more
  writes like it on an earlier question.

The default, `ask = "start"`, trades those questions for one at the start. Each of these still
stands in it: everything the agent does stays in the agent workspace's own cookies and logins,
it can neither pay nor send what only you typed, and every step is in `:mcp log`. Two things you
give up: a form to a public site may carry what the agent read on another, and a sign-up
without a password goes through. Pick `"sends"` to watch an agent closely; a change applies
from the next question.

##### What asks under any grant

No grant and no answer lets an agent pay: a payment step is refused, and the tab is left for
you to finish
([Checkpoints: sending a form and paying](#checkpoints-sending-a-form-and-paying)). Nor does it
send a form that holds a password, card number, one-time code or file you entered. These ask
in both modes:

- **Your own hosts**: the first address, form or redirect to `localhost`, an address of
  numbers, a name such as `printer.local` or `router.lan`, a name under no public domain, or a
  name whose page answers from your own machine or network (a router's `fritz.box`) asks once,
  naming the host, so a yes by habit never lets an agent reach a device on your own
  network; a redirect there is stopped. List such a host in
  [`config.toml`](#sites-every-task-starts-with) if you want it there.
- **A button beside a password you typed**: a button whose script could send the form's
  password, card number or file asks every time, naming the field and never its value.
- **Showing you a page** ([Showing you a page](#showing-you-a-page)): it changes what you see.
  Without a grant it asks; under one the tab is marked for you and your view changes only on your
  `y`. The question, and the line under a grant, also say when the page is on a site the task
  has not used and when it asks for a password or a payment card.
- **Running one of your bookmarklets**
  ([Running one of your bookmarklets](#running-one-of-your-bookmarklets)): its code can do
  anything the page can.
- **A dangerous download**, and a download a page started by itself
  ([Downloads from the agent workspace](#downloads-from-the-agent-workspace)). A file ClamAV
  could not fully scan, or scanned with outdated definitions, is kept without a question, and
  its notice says so, as it is for a user without ClamAV, where nothing is scanned.
- **Changing something through an API** ([What asks](#what-asks)): a write that deletes,
  sends or is otherwise hard to undo asks; with `ask = "sends"` every write does, unless you
  allowed more writes like it on an earlier question. A write that would pay is refused. A
  proposal to add a service asks too. Saving a whole reply to a file runs under the grant.
- **Saving a file** ([A file the agent makes](#saving-to-a-file)): each file Vimma's own agent
  saves asks first.

A checkout Vimma does not recognise as one runs under the grant
([What is not recognised](#checkpoints-sending-a-form-and-paying)).

A grant belongs to one agent session, the one `vimma-ctl mcp` process your agent tool started:
another agent asks again. If that agent's connection drops (a suspended laptop, Vimma closing an
idle link) and it reconnects within two minutes, it keeps its grant; later, it asks again.

##### Sites every task starts with

When you send agents to the same few sites every day, list them in `config.toml`, and the first
address or text an agent writes there under a grant asks nothing (with `ask = "sends"`, or
for your own hosts):

```toml
[mcp]
sites = ["k-ruoka.fi", "library.example"]
```

- **It removes the site question, and nothing else.** Without a grant every request still asks,
  and under one, paying, sending a form with text or personal details, showing you a page and
  the downloads that ask still ask on these sites. A listed site gives no grant. As a site of the
  task, it is not called new in those questions, and a redirect to it is not stopped.
- **A host stands for its site.** `shop.example.com` lists `example.com` and every host under it,
  on every port, as a host you name in a message does: `localhost` would list every service on
  your machine. No wildcard is needed or taken. A page's site must be the
  listed one exactly: `evil-example.com` and `example.com.other.example` are other sites. An
  international name is compared in its ASCII form (`xn--…`), so a look-alike written in another
  alphabet is another site.
- **Only a host name.** An entry with `https://`, a path, a port, a user name or a `*` is left
  out with a warning in the status bar and about:vimma, and the rest of the file applies. Vimma
  never writes this list: only your own edit of the file adds a site, and the next read of the
  file applies the change.
- **`:mcp sites` shows them** under each agent as `config` rows; `d` on one ends the site's other
  sources (a yes, a name in a message) and says to remove the site from the file, after which
  writing there asks again.

##### An agent's plan

An agent that knows the sites its task will write on can say so first, with `vimma_plan`, and
you answer once for all of them instead of once for each site as it reaches it:

```
◇ claude-code wants k-ruoka.fi, paytrail.com as its task's sites · its task, in its own words: "Buy oat drink and pay for it"   y add these sites · a add them, grant until it quits · n deny · x mute
```

- **Vimma's words first, the agent's last.** The line names each site in bold, as the site your
  yes allows (`www.k-ruoka.fi` shows as `k-ruoka.fi`, which covers the whole site), and then
  the task in quotes, as the agent wrote it: it is the agent's claim, not something Vimma
  checked.
- **`y` adds the sites, `a` adds them and makes the grant** that `a` makes on any first
  question (`15a` for 15 minutes); under a grant already in force, `a` keeps it as it is, and
  the hint offers only `y`. The sites stay the task's until the agent quits. `n` refuses the plan; `x` ignores the agent.
- **It asks when no grant is in force**, and with `ask = "sends"` under a grant too, so an
  agent cannot add a site without you seeing it there. Under a grant in the default mode the
  plan runs without a question, since new public sites do not ask. At most 6 plans a minute.
- **It removes the site question for those sites, and nothing else.** Without a grant every
  request still asks. Under one, paying, sending a form with text or personal details, showing
  you a page and the downloads that ask still ask on a site of the plan, and a site the plan
  does not name asks once, as before.
- **Public sites only.** A plan that names `localhost`, a name such as `printer.local` or
  `router.lan`, a name under no public domain, an address of numbers or a shared suffix such as
  `co.uk` is refused, so that a yes by habit never lets an agent write to a device on your own
  network; list such a site in [`config.toml`](#sites-every-task-starts-with) if you want it
  there.
- **`:mcp sites` shows them** under the agent, `in its plan, until the agent quits`; `d` on one
  ends it, and writing there asks again.

Vimma's own agent has no plan: your message names its task and sites, and sending it with
`Enter` is its grant.

#### Checkpoints: sending a form and paying

Under a grant an agent works through its task without asking. With `[mcp] ask = "sends"` it
asks before it sends a form with text or personal details, and in either mode before it sends a
form to one of your own hosts the task has not used. That checkpoint is one question that shows
what the step will do, answered with one key, after which the agent goes on under the grant it
had:

```
▲ claude-code wants to send a form: 2 "Sign up · Example" → POST example.com/api/signup  email "ada@example.com", name "Ada", password •••, + 2 hidden   y send it · n stop
```

An agent never pays. A step that would pay is refused before anything is asked, whatever you
answered before and whatever grant is in force, and the tab is handed to you to finish
([A payment is yours](#a-payment-is-yours)). The agent is told to tell you the items and the
total, and not to look for another way to pay.

An agent never sends a password, card number, one-time code or file that you entered either. A
click, an `Enter` or a fill that would send a form whose password, payment card or one-time-code
field holds a value, or whose file field holds a file, is refused before anything is asked, with
or without a grant, and the tab is handed to you the same way
([A payment is yours](#a-payment-is-yours)): you press the button. An agent cannot type such a
value, so it is yours, typed by you or filled by your password manager, and a sign-up that sets a
password is finished by you. The same form with those fields empty asks as below. A password
you type while the form's question waits is not sent by your yes either: the click is skipped.
A button in that form that sends no form itself, such as a sign-in whose script posts the
fields, asks every time instead, naming the password as `password •••`, since a page's script
may send it.

- **Which forms ask** with `ask = "sends"`. Under a grant, a click that sends a form asks when the form sends free
  text (a message, a search typed into a text field), a person's details (a name, an email
  address, a phone number, a street address or postcode, a birth date, a username), a password,
  payment card or one-time-code field, or a file; or when Vimma cannot tell what it sends. A form of hidden fields, numbers, checkboxes and choices from the page's own lists, such
  as an `Add to basket` button with a quantity, runs under the grant and shows a notice that
  names where it went (`… and sent the form to POST shop.example (grant)`). A fill that sends a
  form always asks, since it sends what the agent typed. Without a grant every form asks.
  A value a page's own component sends (a web component that takes part in the form) is shown as
  its name and `(not read)`, because Vimma does not read what the page keeps in it, and that form
  asks; so does a form whose page script adds to what it sends (`+ what the page adds`).
- **`a` for a button that keeps asking.** Under a grant, a form question that sends no password, card, one-time-code or file field and that Vimma read whole ends its hint
  with `a always here` (`y send it · a always here · n stop`). `a` sends this form and lets the same
  button (the same text, sending to the same address) on the same site send its form without asking
  until the grant ends, up to 50 times, for example a basket button whose form also sends a
  delivery postcode; the next send after those asks again and offers `a` again. The notice says
  `allowed "Lisää" on shop.example for 50 sends in this grant`, and `:mcp log` marks the row
  `allowed (checkpoint, for the grant)`. A form with a value too long for Vimma to read whole (over 1024 characters) or one it did not read.

- **A file Vimma's own agent saves** asks the same way, with `y` and `n` only, when its task has
  no grant ([A file the agent makes](#saving-to-a-file)); a task sent with `Enter` saves it
  without asking.

- **It stands out.** A checkpoint starts with `▲` instead of `◇`, and its `▲` and verb are in
  your theme's warning colour, so it is not taken for a routine question.
- **One key.** `y` runs that one step. `n`, `Esc`, `Enter` or `x` stops it: the agent is told
  no for that step and may go on with others under its grant (`ctrl+b shift+a` ends the grant).
  No count or grant is offered (only `a` on a form, above), and no answer makes, lengthens or
  ends a grant. Three noes
  in a row ignore the agent for a minute, as for any question.
- **What a form shows.** Where it goes, then each field it sends with its value, cut to fit the
  line (`… (3 more)`); a password, payment card or one-time-code field by its name and `•••`,
  never its value; hidden fields (such as anti-forgery tokens) counted, `+ 2 hidden`. A fill
  that sends a form shows the fields it fills, then `also` and the rest. These are the form's
  own fields: a page's script can still add data to the request as it is sent.
- **What counts as paying.** A click, a fill that sends a form, or a key that loads a page (a
  followed link, `gu`, `gU`, `H`, `L`) when the page shows a payment card field, also inside a
  payment provider's frame, or when the button or link says it pays and the page states a total
  (a total word such as `Total` or `Yhteensä` with an amount in a currency, `42,90 €`), or its
  total could not be read in time: `pay`, `buy`,
  `place order`, `confirm order`, `complete purchase` and their Finnish, Swedish, German, French
  and Spanish counterparts (`maksa`, `osta`, `tilaa`, `vahvista tilaus`, `betala`, `köp`,
  `jetzt kaufen`, `zahlungspflichtig bestellen`, `payer`, `commander`, `pagar`, `comprar`, …),
  and the words of a purchase's last step such as `place my order`, `complete checkout`,
  `vahvista ostos`, `slutför beställning`, `bestellung abschicken`, `confirmer le paiement` and
  `confirmar compra`, as whole words. A `Place order` that only opens the shop's form, on a
  page with no card field and no total, is not a payment: the agent may open the form, and the
  form's card fields stop it there. A form whose button says `Submit order` but sends a name and
  a message asks as a form. A shop's way to its checkout (`Checkout`, `Siirry kassalle`,
  `Zur Kasse`) is not refused by its words: the step that pays is. Adding to a basket
  (`Add to basket`, `Lisää ostoskoriin`) runs under the grant.
- **What is not recognised.** A page that hides its checkout: no card field on screen and a
  button worded otherwise (`Continue`, an icon with no name), or a pay button on a page that
  states no total in a currency. A load of another site is not stopped, so a payment provider's
  or bank's own page, reached through such a button, stops the agent only at that page's card
  fields or pay button. Keep grants short on sites where you have a saved card, and read
  `:mcp log` after a task.
- **Afterwards.** A yes to a form shows `allowed sending the form to example.com` as you answer,
  before the step runs, and `:mcp log` marks the row `allowed (checkpoint)` or
  `denied (checkpoint)`. When Vimma is not in front, the desktop notification says only
  `claude-code asks to send a form`, never the site.

#### A payment is yours

When an agent reaches a payment step, Vimma refuses it and hands the tab to you:

```
▲ claude-code stopped before paying on shop.example: "Vahvista tilaus" · the page says "Yhteensä 42,90 €" · the tab is yours to finish
▲ claude-code left you a payment: 2 "Kassa · Kauppa" shop.example   y go to the tab · n later
```

- **The notice** names the agent, the site in the address bar (a payment provider's frame of
  another site names that frame's site first, `on pay.provider.example (in shop.example)`), the
  button's text or the keys, and the total the page states. The amount is the page's own claim:
  your bank or card statement is what counts.
- **The hand-off line** opens below it when no question waits: `y` goes to the tab, `n`, `Esc`
  or `Enter` leaves it for later, and it closes by itself after `[mcp] ask_timeout`. It never
  stops the agent's other work. `ctrl+b shift+a` opens the line of the tab that has waited
  longest; once none waits, it ends the grants as before.
- **The tab stays marked.** Its tab-line entry shows `▲` in your theme's warning colour, and the
  status bar shows `▲ agent 1 for you`, until you select the tab. When Vimma is not in front, the
  desktop notification says only `claude-code stopped at a payment; the tab waits for you`,
  never the site or the amount.
- **The agent keeps its hands off.** Until you have been to the tab, a page has loaded there
  after your visit and you have left it, the agents' clicks, fills, hovers, keys and loads in
  that tab, and its close, are refused (`this tab is handed to the user: …`), so no agent can
  change the basket under you, even while your bank's check loads. They may read the tab and
  work in others. The lock also ends when the tab closes or no agent holds a grant any more.
  `ctrl+b shift+a` opens the waiting tab's line; pressed again while the line is open, it ends
  the grants.
- **The record.** `:mcp log` marks the step `refused (a payment, handed to you)`, and a later
  step in that tab `refused (the tab is handed to you)`.
- **A form that holds your password** is handed to you in the same way, with its own words:
  `▲ claude-code stopped before sending a password, card number or one-time code on example.com: "Log in" · the tab is yours to finish`,
  the line `▲ claude-code left you a form to send: 3 "Sign in · Example" example.com`, the desktop
  notification `claude-code stopped at a form to send; the tab waits for you`, and the `:mcp log`
  row `refused (a form only you can send, handed to you)`. A file you chose says `a file`.

#### Full control while agents are on

An agent with a shell can read the control socket's token like any program of yours. So while
agents are on (`:mcp on`), and while the built-in agent runs a task with an agent CLI such as
Claude Code (which has a shell of its own even with `:mcp off`), each new `vimma-ctl` connection
with full control (keys in your window, every workspace) asks in the same line:
`◇ vimma-ctl with code 7F3K wants full control (every workspace, not only "agent") — y/N`. `y` lets
that one connection in, `n`, `Esc`, `Enter` or `x` refuses it (any other key does nothing), and
nothing is remembered: the next one asks again. The line shows the code `vimma-ctl` printed in your terminal
(`vimma-ctl with code 7F3K wants full control`): answer `y` only if it is the same, since
another program could have asked at the same moment. `vimma-ctl` waits for your answer and says so; if refused, it
prints `full control refused` and exits 4. With agents off and no agent CLI task running,
nothing asks. Scripts that use full control while a task runs, such as the Omarchy hook's
`vimma-ctl reload-theme`, ask too. A command an agent CLI left running after its task ended is
not asked about, so keep full control off, or on for a while with `:control on 15`, while you
use agent CLIs.

`:control on 15` turns full control (the pref `vimma.control.enabled`) on for 15 minutes after a
`y/N`, and then off again, even across a restart; `:control off` turns it off now, and `:control`
says whether it is on and how long is left. Turning it on in `about:config` sets no end time.
While agents are on, its question says what a yes gives away: `Turn on full control for 15 min?
It reaches every workspace and tab, not only "agent", and any AI agent with a shell on this machine can use
it. y/N`. Agents do not need full control, and `vimma-ctl mcp` tells them never to ask for it;
an agent that asks you to turn it on, or to run `vimma-ctl send-keys`, is asking for keys in
every workspace.

#### What pages in the agent workspace may do

Pages there run with nobody watching, so they get less than yours:

- **No permission prompts.** A request for your location, notifications, camera, microphone,
  screen, MIDI, persistent storage, the local network and the rest is refused without a prompt.
- **No pop-ups.** `window.open` and links that open a new window or tab do nothing there.
- **No other apps.** A link to `mailto:`, `zoommtg:` or another app's protocol opens nothing.
- **Downloads are checked and kept apart.** See [Downloads from the agent workspace](#downloads-from-the-agent-workspace).
- If you change `[mcp] workspace`, the new agent workspace's open tabs are reloaded once, so
  these rules apply to the pages already in them.

### Files an agent downloads

A download in the agent workspace asks first, is kept apart from your own downloads, and is
scanned when ClamAV is installed.

#### Downloads from the agent workspace

An agent (or a page in the agent workspace) may download files, but each one asks first, in the
same line as every other request:

`◇ claude-code wants vimma_download: "report.pdf" 2.1 MB application/pdf (.pdf) from example.com`

It shows the file's name, its size (or `unknown size`), its type and extension and the site it
comes from, never the full address. `y`, `n`, `x` and a count with `a` work as for any request;
a grant lets that agent's next downloads through without asking. A download
counts as the agent's when it is the address the agent itself opened (`vimma_open`), right
then, or when it starts in the tab where the agent just clicked, pressed a key, followed a link,
sent a form or opened an address under its grant, within 10 seconds: pressing a download
button is how most files are fetched, so that file needs no second answer. One step counts for
one file. Anything else, such as a page downloading something later or a second file after the
same click, says `a page in the agent workspace wants vimma_download` and takes only `y` or `n`,
whatever grants you gave. The agent is told what became of each of its downloads: the folder it
was saved in and whether ClamAV scanned it, or why it was refused, so it can tell you.

- **Kept apart.** Files are saved only to a `vimma-agent` folder in your downloads folder
  (`[mcp] download_dir`, by default `<downloads>/vimma-agent`, where `<downloads>` is the
  downloads folder your system names, `XDG_DOWNLOAD_DIR` on Linux, else `~/Downloads`), never to
  your downloads folder itself, with mode 0600: no one else can read them and nothing can run
  them. Until a file has passed every check it keeps a `.part` name there. The folder itself is
  kept private (mode 0700). It is made once your `config.toml` has been read, and only while
  agents are on, a tab of the agent workspace is open, or the built-in agent saves a file: if you
  never use agents, none is made. While `config.toml` has errors from the start, agent downloads
  and saves are refused, since the folder it names is not known. It may not be your home folder,
  your Downloads folder, a hidden folder of your home (such as `~/.local/bin`), or `/tmp`,
  `/var/tmp` or `/dev/shm`. If the folder is not yours or cannot be made private, every agent
  download is refused, with a notice that says why.
- **Never opened.** Vimma never opens an agent's download, offers no "open with", and refuses
  to open one from the downloads list later (`agent downloads are never opened by Vimma`). Open
  it yourself from the folder once you trust it.
- **Dangerous files ask with `!`.** Programs and libraries (ELF, Windows and macOS programs,
  also found by their first bytes), scripts (`.sh`, `.py`, `.js`, `.desktop`, a `#!` line …),
  installers and packages (`.deb`, `.rpm`, `.AppImage`, `.flatpak`, `.msi`, `.dmg` …), and
  archives Vimma cannot look inside (`.tar.gz`, `.7z`, `.rar` …) end the question with `— ⚠ a
script` (or what it is). `y` and grants do nothing there: only `!` allows that one file. A
  `.zip` is checked by the entries it lists (it is never unpacked). If one is a dangerous file,
  has an exec bit, is a symbolic link, or would unpack outside its folder (`../`, `/…`), the zip
  asks with `!`. Some dangers show only once the file is in: an ELF named `data.bin`, or a
  program inside what was allowed as a script. Then a second question asks before the file gets
  its name, and `n` deletes it.
- **https only.** A download over plain `http:`, or one a page's script made (`blob:`, `data:`),
  is refused (`refused download "a.txt": not https`).
- **A size cap.** Over `[mcp] download_max_mb` (200 MB by default, 1 to 4096) it is refused, or
  stopped and deleted once it grows past it when the server did not say its size.
- **ClamAV, if you have it** ([below](#virus-scanning-with-clamav)). Each file is scanned
  before it leaves its `.part` name, and a file ClamAV flags is deleted (`deleted download
"a.zip": ClamAV found …`). Sometimes ClamAV fails, takes over five minutes, or cannot look
  inside a file (encrypted, or over its limits). Then the file is kept without a question, as it
  would be with no ClamAV at all, and its notice says it was not scanned, so you can delete it
  from the downloads list if you do not trust it. The notice says
  `saved "report.pdf" to ~/Downloads/vimma-agent, scanned (ClamAV)`, `not fully scanned (ClamAV)`,
  `scanned with outdated definitions (ClamAV)` or `not scanned`. Vimma has no download reputation service of its own: Firefox's Safe Browsing
  checks downloads only in a build with a Google key.
- **Your own saves are yours.** Save Page (`ctrl+s`), Save Link As and Save Image As in an agent
  tab ask nothing and save where you choose, as in any workspace: an agent cannot press them.

```toml
[mcp]
download_dir = "<downloads>/vimma-agent"  # <downloads>/…, ~/… or /…; never ~ or Downloads itself
download_max_mb = 200
clamav_max_age_days = 7   # 1 to 90
```

#### Virus scanning with ClamAV

ClamAV is optional, and Vimma does not ship it. If the system's `clamscan` is installed, Vimma
uses it on every agent download. That means `/usr/bin/clamscan` or `/usr/local/bin/clamscan`,
owned by root, never a copy found on your `PATH`. Without it, the notices say `not scanned`.
Vimma does not update ClamAV or its virus definitions: your system's `freshclam` does.

On Omarchy and Arch Linux:

```sh
sudo pacman -S clamav
sudo freshclam                                   # the first download of the definitions
sudo systemctl enable --now clamav-freshclam     # keeps them up to date
```

On Debian and Ubuntu, install `clamav`; the `clamav-freshclam` service keeps the definitions
current. On Fedora, install `clamav clamav-update` and run `sudo freshclam`.

Vimma checks how old the definitions are. When they are older than
`[mcp] clamav_max_age_days` (7 days by default), a clean scan is not called clean: the file is
kept with the notice `scanned with outdated definitions (ClamAV)`. If your
mirror updates slowly, raise the key (up to 90). A file ClamAV flags is deleted however old the
definitions are.

`clamscan` loads its whole database for each file, so a scan takes a while and about 1 GB of
memory. If the clamd daemon runs (`sudo systemctl enable --now clamav-daemon` on Debian and
Ubuntu, `clamav-daemon` or `clamd` on others), Vimma asks it through `clamdscan` instead, which
is fast. It does so only when `/etc/clamav/clamd.conf` is root's, clamd listens on a local socket
(`LocalSocket`, no `TCPSocket`) owned by root or `clamav`, and the config has
`AlertEncrypted yes` and `AlertExceedsMax yes`, so clamd reports what it cannot look inside.
clamd must also scan no less than `clamscan` does with ClamAV's defaults: no `Scan*`,
`Phishing*`, `HeuristicAlerts` or `Bytecode` option may be off, and `OfficialDatabaseOnly` and
`DisableCertCheck` may not be on. No `Max*` or `PCRE*` limit may be set. Debian's generated
config sets several (`MaxFileSize 25M`, for one): delete those lines, which is simplest, or set
the size limits and `MaxScanTime`, `MaxRecursion` and `MaxFiles` to 0 (no limit).
`BytecodeTimeout` must be at least 10000, `ExcludePath` only `^/proc/` or `^/sys/`, and
`DatabaseDirectory`, if set, `/var/lib/clamav`; `CVDCertsDirectory` and the `Dev*` options may
not be set. Then restart clamd (`sudo systemctl restart clamav-daemon`).
Otherwise, or if clamd fails or its definitions are old, Vimma uses `clamscan`.

On macOS the same rules apply. Vimma looks for `clamscan` and `clamdscan` only in `/usr/bin`
and `/usr/local/bin`, owned by root, and for the config only at `/etc/clamav/clamd.conf`.
macOS's own ClamAV account is listed as `_clamav`, not `clamav`, in `/etc/passwd`, so the socket
must be root's. The common installs are
not used: Homebrew (`/opt/homebrew`), MacPorts (`/opt/local`) and the official installer
(`/usr/local/clamav`) put ClamAV elsewhere. So on macOS, ClamAV, and clamd especially, is
usually not used.

## Bookmarks

Vimma's bookmarks are Firefox's: what you imported, what Sync brings and what the Library shows.
Vimma keeps no list of its own; it gives you keys to reach them. The one exception is
[bookmarks in a file](#bookmarks-in-a-file): `bookmarks.toml`, which Vimma mirrors into
Firefox's bookmarks.

**One folder per workspace.** Each [workspace](#workspaces) owns a folder in the Bookmarks
Toolbar, named after it: `work`'s bookmarks live in Bookmarks Toolbar → `work`. The folder is
made when you add the workspace's first bookmark, or adopted when a toolbar folder of that name
is already there. Vimma remembers it by its id, not only its name: renaming the workspace
(`:wsrename`) renames the folder, and a folder renamed in the Library stays the workspace's.
A workspace from `config.toml` and one made with `:wsnew` work the same.

**Bookmark a page from anywhere:** `ctrl+b a` (or `:bookmark`). A prompt opens at the foot of
the window with the page's title and the cursor before it, in the current workspace's folder.
Type folders in front of the title, separated by `/`: in `work`, `docs/My page` files the page
in Bookmarks Toolbar → `work` → `docs`, and makes the folders that are not there yet. `Tab`
completes a folder name (again: the next match). `Enter` saves, `Esc` cancels. A path ending in
`/` files the page in that folder under its title. `:bookmark docs/My page` saves at once,
without the prompt. Start a path with `@name/` for another workspace's folder:
`@shop/deals/Cart`; `Tab` after `@` completes workspace names.

If the page is bookmarked already, Vimma says where (`already bookmarked: docs/My page`, or
`@shop/deals/Cart` in another workspace) and the prompt changes to `move/rename:` with that path:
edit it and press `Enter` to move or rename the bookmark, or `Esc` to leave it. A bookmark
outside every workspace folder (in the Menu, Other Bookmarks or loose in the toolbar) is named by
its path from the Menu, and the prompt offers its title alone: `Enter` moves it into this
workspace. Only `http`, `https`, `file` and `about:` pages can be bookmarked this way.

**Bookmark every tab:** `ctrl+shift+d` (or `:bookmark_all_tabs`) files the current workspace's
tabs (their `http`, `https`, `file` and `about:` pages, pinned tabs aside) in a new folder inside
the workspace's folder, so the panel lists it. Firefox's "Bookmark All Tabs" dialog opens with
that folder chosen: type the new folder's name and press `Enter` (its folder list can still file
it elsewhere). Vimma then says where it went, such as `bookmarked 3 tabs in @work: Reading/`.
With a single page you get a single bookmark. A private window, or a `root` other than
`"workspace"` (below), files where Firefox does: the Bookmarks Toolbar by default. A workspace
whose folder is kept in [bookmarks.toml](#bookmarks-in-a-file) takes it only with
`write_back = "all"`, the default; otherwise use `:bookmark` for each page.

**The bookmarks panel:** `ctrl+b shift+b` or `:bookmarks` opens your
bookmarks on the left, where the side panel opens; one of the two shows at a time. It works
like neo-tree over **the current workspace's folder**: its bookmarks and subfolders are the top
level, with no folder row around them, and the header shows the workspace's name. Switch
workspace and the panel follows. An empty folder shows a note saying what the panel shows,
that `a` adds the current page, and how to see the rest.

Bookmarks outside workspace folders (loose in the toolbar, in the Menu or in Other Bookmarks)
do not show in a workspace's panel. To see them, set `root` in [config.toml](#configtoml):

```toml
[bookmarks]
root = "toolbar"    # the whole Bookmarks Toolbar; "all": every bookmark; default "workspace"
```

With `"toolbar"` the panel is the toolbar's contents, workspace folders and loose bookmarks
alike, and paths count from the toolbar. With `"all"` it is the Bookmarks Menu's folders and
bookmarks, with `toolbar` and `other` (and `mobile`, when you have some) as the first folders,
and paths count from the Menu (start one with `toolbar/` or `other/` for those). A private
window, which has no workspaces, shows the toolbar.

**Deleting a workspace** (`:wsdelete`, `ctrl+b shift+d`) asks `y/N` as usual
([Managing workspaces](#managing-workspaces)); when the workspace has bookmarks, a second question asks what becomes of them: `k` (or `Enter`) keeps its folder in
the toolbar, no longer linked to a workspace; `m` moves them into another workspace's folder (it
names which); `d` deletes them. `Esc` or any other key closes nothing. Nothing is deleted
unless you press `d`.

| Key                     | What it does                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| `j` / `k`, `↓` / `↑`    | Move down / up; `4j` moves four rows.                                                     |
| `gg` / `G`              | Go to the first / last row.                                                               |
| `ctrl+d` / `ctrl+u`     | Move half the rows shown down / up; with a count, that many rows.                         |
| `l`                     | Open the folder (again: go into it). On a bookmark: open it in this tab.                  |
| `h`                     | Close the folder; inside one, go to its folder and close that. `3h` goes up three.        |
| `Enter`                 | Open the bookmark in this tab and close the panel; on a folder, open or close it.         |
| `t`                     | Open the bookmark in a new tab behind this one; the panel stays open for more.            |
| `t` on a folder         | Open every bookmark in it, and in its subfolders, in tabs behind this one.                |
| `space`                 | Mark the row, or unmark it; a marked folder stands for every bookmark in it.              |
| `V`                     | Start a range of rows; `j` / `k` stretch it, `V` or `space` marks it.                     |
| `Enter`, `t` with marks | Open the marked bookmarks: `Enter` here, closing the panel; `t` behind this one.          |
| `w`                     | Open the marked bookmarks, or the row, in a workspace you pick (or a new one).            |
| `s` / `S`               | Open it in a new pane right / below (as `ctrl+b v` / `-`, at most 8 panes).               |
| `a`                     | Add this page in the highlighted folder, as a path. As in neo-tree, `a/b/` makes folders. |
| `A`                     | Add a folder there.                                                                       |
| `r`                     | Rename.                                                                                   |
| `m`                     | Move to a folder: type its path (`Tab` completes); `@name/…` is another workspace's.      |
| `d`                     | Delete, after `y/N`. A folder says how many items go with it.                             |
| `y`                     | Copy the bookmark's address.                                                              |
| `/`                     | Filter every bookmark by title, address or folder, letters in order. `Enter` keeps it.    |
| `I`                     | Close the panel and focus the address bar.                                                |
| `Esc`, `ctrl+b shift+b` | Close the panel. `Esc` first ends a range, then clears the marks, then the filter.        |

A bookmark opens in your current workspace's container, and in a private window it stays
private. `data:` bookmarks are listed but do not open from Vimma.

**Bookmarklets** (`javascript:` bookmarks) run their code in the page you are on, with that
page's rights. They are listed but do not run unless you choose so in config.toml:

```toml
[bookmarks]
bookmarklets = "user"    # "none" (the default), "user", or "agent"
```

With `"user"`, `Enter` or `l` on a bookmarklet runs it in the current tab's page, as clicking it
in Firefox would, and closes the panel; `t`, `s` and `S` say to use `Enter`, since in a new tab
it would run on an empty page. It runs only on web pages (http, https and local files), never on
the start page or `about:` pages. With `"agent"`, an agent may also ask to run one by its title,
asking you every time ([Running one of your bookmarklets](#running-one-of-your-bookmarklets)).
Text you type never runs as a bookmarklet at any level: `:open javascript:…` and a bookmark
keyword that leads to a bookmarklet stay refused. Changes made elsewhere (the
Library, Sync, another window) show in the panel at once. With `root = "all"`, the four top
folders cannot be renamed, moved or deleted. The panel remembers which folders you opened until
Vimma quits.

**Open a bookmark by its title:** `:bookmarkopen Google Shopping` opens the bookmark with that
title in this tab, as `Enter` in the panel does; `:bookmarktab` opens it in a new tab in front.
`Tab` completes both names. Case does not matter, and it finds bookmarks in every folder, whatever
the panel shows. When part of a title matches, or several bookmarks share the title, a picker
opens with your text typed: keep typing to narrow it, `ctrl+n` / `ctrl+p` (or `ctrl+j` /
`ctrl+k`) to move, `Enter` to open, `Esc` to close. `:bookmarkopen` alone lists every bookmark.
A bookmarklet opened this way follows the `bookmarklets` setting above, as in the panel;
`:bookmarktab` never runs one. The text you type only picks among your bookmarks by title: it is
never opened as an address, and a bookmark without a title is reached through the picker.

To reach a bookmark with one key, bind the command in [config.toml](#configtoml); quote a title
with spaces:

```toml
[modal.normal]
"<M-g>" = ":bookmarkopen 'Google Shopping'"
"<M-j>" = ":bookmarkopen 'Dark mode'"    # a bookmarklet, with bookmarklets = "user"
```

A quoted trailing space stays in the picker's query: `":bookmarkopen 'work '"` opens the picker
with `work ` typed, so the next word you type narrows those matches instead of joining `work`.

**Open one folder's bookmarks:** `:bookmarkfolder reading` lists the bookmarks of your
`reading` folder and of its subfolders, and nothing else, in the order the folder keeps them.
The path is written as when you file a page (`reading/papers`, or `@work/reading` for another
workspace's folder), `Tab` completes it, and it must name a folder exactly: a typo says
`bookmark folder: none at "readin"` instead of guessing. `:bookmarkfolder` alone lists the
current workspace's whole folder. A bookmark in a subfolder shows that subfolder beside its
host, so typing the subfolder's name narrows the list to it. The keys are the picker's above:
type to narrow, `ctrl+n` / `ctrl+p` to move, `Enter` to open in this tab, `Esc` to close.

**Open several bookmarks as tabs:** in that list, `ctrl+space` marks the selected bookmark (or
unmarks it) and moves down, and `ctrl+a` marks every bookmark shown (again: unmarks them).
A marked row shows `●` and the head counts them (`3 marked`); a mark stays while typing hides
its row. `Enter` then opens the marked bookmarks as new tabs right after the current tab, in the
folder's order rather than the order you marked them, and selects the first. Only that tab loads:
the others wait asleep with their titles and load when you go to them, so a folder of thirty
does not load thirty pages at once.

`:bookmarkfoldertabs reading` opens every bookmark of the folder that way without showing the
list, so one key restores a set of pages. Pressing it again opens only what is missing: a
bookmark whose page a tab of the workspace already shows (the part after `#` aside) is not
opened twice. Bookmarklets are never run from a set, and bookmarks Vimma does not open
(`data:` and the like) are left out; the notice counts both:
`opened 3 in "work", 2 already open, 1 skipped`. A set of 15 tabs or more asks first
(`open 23 tabs in "work"? y/N`), following Firefox's `browser.tabs.warnOnOpen` and
`browser.tabs.maxOpenBeforeWarn` in `about:config`; any key but `y` opens nothing and brings the
list back with its marks. In the agent workspace a set of two or more always asks, because the
agents you allow can read the pages there.

**Open a set in another workspace:** in the list, `ctrl+o` asks where to open the marked
bookmarks (or the selected one): the workspace picker, headed `open 3 bookmarks in`, with a last
row `+ new workspace "reading"` that makes a workspace named after the folder. `j` / `k` and `/`
work as in `ctrl+b w`, `Enter` opens the set there, and `Esc` goes back to the list with its
marks. The tabs go after that workspace's last tab and the window switches to it, with the first
one selected; `ctrl+^` takes you back. On the command line, a workspace after the path does the
same: `:bookmarkfoldertabs reading work` (or its number), `:bookmarkfoldertabs reading +work`
to make `work` when it does not exist, and `:bookmarkfoldertabs reading +` for a workspace named
after the folder. A plain name that no workspace has is refused rather than made. A folder name
that the workspace rules refuse, such as `2024`, gives a workspace named `ws-1`, `ws-2` and so
on. Sets are not sent into the agent workspace from another one: open them from inside it.
In a private window a set opens only in that window.

Neither command has a default key; give a folder you open often a key of its own. A relative
path means the current workspace's folder of that name, so each workspace can keep its own
`reading` folder under the same key:

```toml
[modal.normal]
"<leader>r" = ":bookmarkfolder reading"
"<leader>R" = ":bookmarkfoldertabs reading +"       # the folder in a workspace of its own
"<leader>W" = ":bookmarkfolder @work/dashboards"    # the same folder from any workspace
```

**Marks in the bookmarks panel:** `space` marks the highlighted row and `V` marks a range, as in
the [side panel](#side-panel). A marked folder stands for every bookmark in it and in its
subfolders, so marking a closed folder is the quickest way to take all of it; the head counts the
bookmarks (`3 marked`), and the rows inside a marked folder show a dim `●`. `Enter` opens the
marked bookmarks as a set right after the current tab and closes the panel; `t` opens them in
tabs behind this one, all loading, keeps the panel open and clears the marks; `t` on a folder
with nothing marked opens the whole folder that way. `w` asks where to open the marked
bookmarks, or the highlighted bookmark or folder, in the same workspace picker as `ctrl+o`
above; its new-workspace row is named after the folder that holds them. A set opened from the
panel follows the rules above: in the folder's order, without bookmarklets, without the pages
already open, and asking first when it is large. `d`, `m`, `r`, `y`, `s` and `S` act on the
highlighted row only. Marks last until you close the panel or switch workspace.

Counts work as in the [side panel](#side-panel), except that a folder tree has no fixed row
numbers: the rows shift as folders open and close. So the bookmarks panel shows no numbers by
default, and `4G` and `4 Enter` ignore the count. With `[panel] numbers = "relative"` or
`"hybrid"` each row shows its distance from the highlight (`0` on the highlighted row), so you
can read off the count for `j` and `k`.

### Sets of pages without tab groups

Vimma shows no tab strip and has no tab groups. What a tab group gives you, a named set of
pages that you put away and bring back in one step, comes from two parts that work together:
a workspace holds a set while you work on it, and a bookmark folder keeps it while you do not.

| With a tab group                     | In Vimma                                                                                                                                                                                                                                 |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep a set of tabs together, by name | A [workspace](#workspaces): `ctrl+b shift+n` makes one, `ctrl+b w` picks one by sight or name, `ctrl+^` goes back. Its tabs are hidden while you are elsewhere, and its logins are its own.                                              |
| Collapse a group out of the way      | Switch workspace: the other workspaces' tabs stay hidden, and tabs you have not looked at for two hours [sleep](#sleeping-tabs) and free their memory.                                                                                   |
| Move a tab into another group        | `:wsmove work`, or `m` in the [workspace picker](#workspace-picker) or the [side panel](#side-panel).                                                                                                                                    |
| Save a group to reopen later         | `ctrl+shift+d` files the workspace's tabs in a new folder that you name; `ctrl+b a` with a path such as `reading/` files one page.                                                                                                       |
| Reopen a saved group                 | `:bookmarkfoldertabs reading` opens the folder as tabs here; `:bookmarkfoldertabs reading +` opens it in a workspace named after the folder, made the first time. Pages already open are not opened again, and only the first tab loads. |
| Reopen only part of it               | `:bookmarkfolder reading` lists the folder; `ctrl+space` marks, `Enter` opens the marked here, `ctrl+o` in a workspace you pick. In the bookmarks panel (`ctrl+b shift+b`), `space` marks and `w` picks the workspace.                   |
| Find a tab in any group              | [Tab search](#tab-search-and-tab-rename) (`ctrl+b g`) lists every workspace's tabs, and typing a workspace's name finds its tabs.                                                                                                        |
| Keep one page a single key away      | [`:drop`](#a-key-for-a-site) bound to a key goes to the tab that shows a site or a bookmark, in any workspace, and opens it only when no tab shows it.                                                                                   |

**A workspace or a folder?** A workspace is also a container: its sites see only its own
cookies and logins. Make a workspace for a set that needs that separation (work and personal
accounts, a client's tools) or that you keep open all day. Keep a set that shares your logins
and that you open now and then (the documentation for one task, the dashboards you check each
morning, a reading list) as a bookmark folder, and open it into the workspace you are in.
Closing a workspace you made deletes its container with its logins, while closing tabs opened
from a folder loses nothing: the folder still holds the set.

Give the sets you open most a key each in [config.toml](#configtoml); these use the `space`
leader, and every key, the prefix and the leader can be remapped there:

```toml
[modal.normal]
"<leader>d" = ":bookmarkfoldertabs dashboards"    # the morning's pages, here; again opens only what is missing
"<leader>R" = ":bookmarkfoldertabs reading +"     # the reading list in a workspace of its own
"<leader>r" = ":bookmarkfolder reading"           # pick from it instead
```

### Bookmarks in a file

Keep a workspace's bookmarks in `bookmarks.toml`, a plain file beside `config.toml`, and carry
them between machines in the same git repository as the rest of your setup. **Every URL in the
file goes wherever the file goes**: into each commit and every remote that holds it. URLs often
carry tokens (`?token=`, a session id, `user:pass@`), so keep `bookmarks.toml` in a private
repository, or list it and its backups in `.gitignore` (`bookmarks.toml` and
`bookmarks.toml.bak*`) while you publish `config.toml`. Vimma does not strip
anything from a URL: a bookmark is the address you saved.

**From Firefox's bookmarks to the file.** Your workspaces' bookmarks are already in Firefox
(imported from another browser, or saved with `ctrl+b a`). To move them into the file:

1. Type `:bookmarks export`. Vimma writes `bookmarks.toml` beside `config.toml` (readable by you
   only) with one table for each workspace that has a folder in the Bookmarks Toolbar, in the
   workspace picker's order and each folder's own order, and opens it in a tab. The notice says
   how many bookmarks it wrote and what it left out: bookmarks outside the workspaces' folders
   (the Menu, Other Bookmarks, loose in the toolbar), `data:` addresses, and anything else the
   file cannot hold. A bookmark with a keyword or tags is written as an inline table that holds
   them (see [Keywords and tags](#keywords-and-tags-in-the-file)). A bookmark without a title is
   written under its address, and a second bookmark of one name in a folder as `Title (2)`;
   Firefox's copy is renamed to match, and stays renamed if you later delete the file or type
   `:bookmarks forget`. A bookmark left out of a workspace's folder stays in Firefox: the first
   load asks before it would delete it.
   `n` keeps it, but also pauses the whole file until it changes again, so nothing is mirrored
   meanwhile. Move `data:` bookmarks out of the workspaces' folders before you export, and the
   load has nothing to ask.
2. Read the file. A bookmarklet is exported too (it is yours), but reaches Firefox from the file
   only while `[bookmarks] bookmarklets` allows it; Firefox keeps the one it has either way.
3. Commit it, to a private repository, or list `bookmarks.toml` and `bookmarks.toml.bak*` in
   `.gitignore` as above. From now on the folders
   and the file follow each other (with `write_back = "vimma"`, the folders follow the file).

`:bookmarks export` never replaces a file that exists: it says what the file holds and that
`:bookmarks export!` replaces it. `:bookmarks export!` asks first
(`replace bookmarks.toml (12 bookmarks in "work") with 30 bookmarks from Firefox, keeping the old
file as bookmarks.toml.bak? y/N`; keys typed in the first second it shows are not an answer),
keeps the old text in a new backup readable by you only (`bookmarks.toml.bak`, then
`bookmarks.toml.bak.2` and so on, so no backup ever replaces an older one; none when the newest
already holds that text), and writes nothing, backup included, if the file changes while it
asks. A table the file already
mirrors is exported from its folder even when no workspace has that name, so `export!` never
drops one. A private window exports nothing, and an export leaves out what a private window
added to a folder the file mirrors: the notice counts it
(`left out: 1 made or changed in a private window`). With `write_back = "all"` the bookmark
stays in Firefox; with `"vimma"` or `"none"` the folder is put back to the file, as after every
change made in Firefox. A bookmark that a private window renamed, moved or gave a new address
is written as its line had it. Change such a bookmark in a normal window (rename it, or move it
to another folder) and it is exported like any other. A workspace's folder that the file has no
table for yet is exported as Firefox has it, whichever window its bookmarks came from.
`Tab` after `:bookmarks ` completes `export`,
`export!` and `forget`.

Vimma reads `bookmarks.toml` from the folder that holds `config.toml` (`~/.config/vimma/`, or
the folder of a `config.toml` that is a link, such as a `stow` folder of links). Without the
file nothing changes. Each `[bookmarks.<workspace>]` table is that workspace's folder in the
Bookmarks Toolbar, and each line is one bookmark: its path, written as for `ctrl+b a`, and its
URL.

```toml
[bookmarks.work]
"docs/Vimma guide" = "https://vimma.dev/docs"
"docs/Firefox source" = "https://searchfox.org/"
"Calendar" = "https://calendar.example.com/"
"archive/" = ""                       # an empty folder

[bookmarks."my shop"]
"Cart" = "https://shop.example/cart"
```

- **Order.** The folder shows the lines in file order; a folder sits where its first line is.
- **Paths.** `/` separates folders, `\/` is a slash in a name (TOML writes the backslash
  twice), and names match exactly: `Docs/` and `docs/` are two folders. A key ending in `/`
  with the value `""` is an empty folder.
- **Live.** Save the file, or `git pull`, and the folders follow within about 3 seconds in
  every window; `:source` reads it at once. A table for a workspace that does not exist yet
  still gets its folder, which the workspace takes when you make it.
- **Vimma's keys write the file.** In a mirrored folder, `ctrl+b a` and `:bookmark`, the
  panel's `a`, `A`, `r`, `m` and `d`, and the `move/rename:` prompt of a page you bookmarked
  edit the file first and Firefox's bookmarks after it, so the two never disagree. The edit
  changes only the lines it is about: your comments, blank lines and the order of everything
  else stay as they are. A new bookmark goes after the last line of its folder, or at the end
  of the table for a new folder. `:wsrename` renames the table's header, and `:wsdelete`'s
  `m` moves its lines into the other workspace's table (or out of the file) and `d` removes
  the table. A name the folder already has is written as `Title (2)` (then `(3)`), in the file
  and in Firefox, and the notice says so, because a table cannot hold one name twice; a page
  without a title is filed under its address. Bookmarks outside the mirrored folders work as
  before.
- **Changes made elsewhere in Firefox are written too.** A change to a mirrored folder from the
  Library, the star, the bookmark menus, an add-on, an import or Sync (an add, a removal, a
  move into, out of or within it, a new name or URL) is written to the file a second after the
  last change of its burst, as one edit that keeps your comments: a Sync that brings 40
  bookmarks is one edit, and `git diff` shows what it changed. Renaming the workspace's own
  folder in the Library renames the table's header; deleting it, or moving it off the
  toolbar's top, removes the table. When the file and Firefox both changed one bookmark since
  they last agreed, the file wins and Firefox is put back, with a notice
  (`bookmarks.toml kept "work"/docs/Guide; Sync's change put back`); a bookmark removed on one
  side and changed on the other is kept with the change, so a failed or crossed change can
  leave a bookmark twice, never nowhere. A removal of more than 20 bookmarks, or of more than
  half of a table's, asks first, as
  `Sync removes 34 bookmarks from "work": remove them from bookmarks.toml? y/N`; `n`, `Esc` or
  no answer in a minute puts those bookmarks back from the file, and still writes what the same
  change added, renamed or moved, so declining never deletes a bookmark Sync just brought.
- **`write_back`.** `[bookmarks] write_back` in `config.toml` says what reaches the file:
  `"all"` (the default) writes every change, Vimma's keys' and Firefox's; `"vimma"` writes
  only Vimma's own and puts every other change back from the file a second later, with a
  notice (`bookmarks.toml: Firefox change to "work" put back (write_back = "vimma")`), so the
  file stays under your hand and Vimma's keys; `"none"` makes the file the only way to change
  these bookmarks: the keys say `bookmarks.toml is read-only (write_back = "none")` there
  (`:wsrename` then leaves the folder's name to the table, and `:wsdelete` keeps the folder),
  and other changes are put back too. The setting applies at once, and only `config.toml` can
  set it, so a file you pulled cannot turn writing on.
- **Private windows.** Nothing done in private browsing reaches the file. In a private window
  the keys never write it (`bookmarks.toml is not written from a private window`), and under
  `"all"` a bookmark added to a mirrored folder from a private window (the star, or a Library
  a private window opened) stays in Firefox only, and a change to a mirrored bookmark is put
  back, with a notice. Removals are written. Renaming such a bookmark later from a normal
  window, changing its address or moving it to another folder writes it to the file; a sort
  does not, and a folder made in a private window stays out with everything in it.
  `:bookmarks forget` keeps this: when the file takes its folders over again, what a private
  window added or renamed there stays in Firefox as it is and gets no line. Firefox does
  not say which window a change came from, so Vimma goes by the window in front: the Library
  counts as the window that last opened or raised it (with its key, a menu or the bookmarks
  button), a bookmark dialog as the window that opened it, and a change an add-on makes as the
  window you are in.
- **Two devices.** With Firefox Sync on two machines, each machine writes what Sync brings
  into its own file under `"all"`. Under `"vimma"` or `"none"`, or when both machines change one
  bookmark at once, one puts the other's change back. When one bookmark has been put back three
  times in ten minutes, its table pauses both ways and the status bar says so; edit the file
  (or `git pull`) to go on. Carry mirrored folders with one of git or Sync, not both: with both,
  `git pull` finds the change Sync already wrote and refuses to merge.
- **What the file keeps out.** Separators in a mirrored folder are kept as they are. A bookmark
  the file cannot hold (a `data:` or `place:` address, a bookmarklet while bookmarklets are
  off, a path deeper than 32 folders) stays in Firefox only, with a notice once, and no edit of
  the file removes it. A folder whose name is empty is written as `(untitled)`, and a bookmark
  without a title under its address.
- **Bookmarklets.** A `javascript:` line reaches Firefox's bookmarks only while `config.toml`
  says `[bookmarks] bookmarklets = "user"` (or `"agent"`), because a bookmark there runs from
  Firefox's Library and toolbar with one click. A file you pulled from someone else therefore
  cannot add a script to your bookmarks unless you allowed bookmarklets; count a file an
  agent wrote, or one a tool you ran changed, as someone else's. Lines hold only `http`,
  `https`, `file`, `about` and `javascript:` addresses; anything else (`data:`, `chrome:`,
  `view-source:`, …) is an error. Settings are read only from `config.toml`: `bookmarks.toml`
  holds tables and nothing else.
- **Limits.** A file holds at most 20,000 bookmarks and folders (the folders its paths make
  count too), paths at most 32 names deep, and names
  without control, bidirectional or invisible characters; a table name has no spaces at its
  ends. A file over 4 MiB is not read.
- **Deleting.** Every load that removes bookmarks says how many
  (`bookmarks.toml: 3 bookmarks removed from "work"`). One that would remove more than 20, or
  more than half of a table's, asks first, whether the lines left the file or the bookmarks
  came in from Sync or the Library and are being put back. The question waits until the
  window's command line and prompts are closed and no page field has your keys, and ignores
  keys for a second as it appears, so a `y` typed into a page never answers it. `y` applies what it showed, and asks again if
  there is more by then; `n`, `Esc` or no answer in a minute keeps every bookmark and pauses
  the mirror until the file changes again. A table you add for a folder that already has
  bookmarks takes the folder over and writes the bookmarks the table lacks to its end, so
  nothing is deleted; with `write_back = "none"`, or for a bookmark the file cannot hold, it
  asks before it deletes any. A shared table named like one of your own folders takes that
  folder's bookmarks into the shared file this way: give shared tables names of their own, or
  use `write_back = "none"` with a file you share.
  Many small edits each under the limits are not asked about: the notices say what each
  removed.
- **Errors.** A file with an error is not applied at all: the status bar shows the first, as
  `bookmarks.toml:<line>: <message>`, and the Browser Console lists them all. A file that goes
  missing pauses the mirror too (`bookmarks.toml is missing; bookmarks paused`), so a moved or
  renamed file never empties your folders; so does a missing `config.toml` that held the
  tables. Put the file back, or type `:bookmarks forget` to stop mirroring: Firefox keeps every
  bookmark, the keys work in those folders again, and the mirror starts again only when the
  bookmarks in the file change (an unrelated `config.toml` edit or a restart does not).
- **One small file.** For a small setup, the same tables can go in `config.toml` itself, after
  `[bookmarks]`. Once `bookmarks.toml` exists it is the only bookmarks file, and tables in
  `config.toml` are ignored with a warning. `bookmarks.toml` is the better home: an older Vimma
  refuses a `config.toml` that has these tables.
- **Recovery.** The file is the source for its folders, so recover them in the file: undo the
  edit, or `git revert` the commit, and the folders follow. A Library restore into a mirrored
  folder is written to the file under `"all"` (asked first when it removes many) and put back
  under `"vimma"` and `"none"`. When Firefox made a new bookmarks database at start-up and
  restored a backup, the first load writes nothing back. Firefox's daily bookmark backups
  (Library → Import and Backup → Restore) still recover everything outside the mirrored
  folders, and the mirrored ones after `:bookmarks forget`.

#### Keywords and tags in the file

A bookmark's line can carry its Firefox keyword and its tags, so that a new machine gets the
typed shortcuts (`g` for the guide, `mdn fetch` for a search of MDN) and the tags from the file
along with the bookmarks, and `git diff` shows when they change. Write the URL as an inline
table:

```toml
[bookmarks.work]
"docs/Vimma guide" = { url = "https://vimma.dev/docs", keyword = "g", tags = ["docs", "vimma"] }
"docs/MDN search" = { url = "https://developer.mozilla.org/search?q=%s", keyword = "mdn" }
"Calendar" = "https://calendar.example.com/"
```

- **Using them.** Type a keyword in the address bar or after `:open` to open its bookmark; a URL
  with `%s` gets the words typed after the keyword (`mdn fetch`). Tags group bookmarks across
  folders and narrow the address bar's suggestions (`+` for tagged pages).
- **An inline-table line owns its bookmark's tags and the keyword the file set.** After a load
  the URL has exactly the tags the line names (none for `tags = []` or no `tags`), and a line
  without `keyword` removes the keyword the file set. A URL-string line owns neither: Vimma
  leaves the keyword and tags Firefox holds for it as they are, so a file written before
  keywords and tags were read changes none of them.
- **A keyword set outside the file stays yours.** One given in Firefox, one the URL had before
  the file named it, and every keyword after `:bookmarks forget`: no line removes, replaces or
  takes it. A line that names another keyword for that URL, or that keyword for another URL,
  applies without its keyword, and the status bar says why
  (`bookmarks.toml:4: keyword g belongs to https://example.com/; not set`). Where Firefox itself
  would move or delete such a keyword (a line that gives the bookmark a new URL, or removes the
  URL's last bookmark), the bookmark stays as it is and the status bar says what to change in
  Firefox to let the line apply. The rest of the file applies meanwhile.
- **Per URL.** Firefox keeps keywords and tags per URL, not per bookmark, so a line also sets
  what other bookmarks of the same URL show, in the Menu or another folder. Two inline-table
  lines of one URL must name the same keyword and tags, and one keyword cannot be on two URLs:
  either is an error at the later line.
- **Rules.** A keyword is read as Firefox stores it, trimmed and in lower case: 1 to 64
  characters, no white space, none of `.`, `/`, `:`, `?` and `#`, and no `@` at its start, so
  that it cannot look like a host name, an address or a search alias. A tag is 1 to 100
  characters without a comma, a line holds at most 100, and they are written sorted. A keyword
  that is also a search engine's alias is set, but the alias wins, and the status bar says so. A
  keyword with POST data (made from a search form) stays in Firefox and out of the file. A load
  that sets keywords names them and the host each leads to
  (`bookmarks.toml: keywords set in work: g → vimma.dev`).
- **`write_back`.** With `"all"`, a keyword or tag changed in Firefox (the Library, the star,
  an import, Sync) is written to the line: a URL-string line becomes an inline table, and one
  left with neither becomes a URL string again. The first run writes the keywords and tags that
  Firefox already holds into the URL-string lines, as one edit, and removes none. With
  `"vimma"` or `"none"`, a tag changed in Firefox on an inline-table line is put back from the
  file, and so is a keyword of the file's that Firefox removed; URL-string lines stay as they
  are and nothing is adopted.
- **Private windows.** A keyword or tag given in a private window is not written to the file,
  by the mirror or by `:bookmarks export`; it stays in Firefox. Vimma marks these from its
  first start that reads keywords and tags. A keyword or tag that a private window gave before
  that, in a version of Vimma that did not read them, carries no mark and cannot be told from
  your own, so the first run under `"all"` or an export can write it into the file. Read that
  first edit's diff before you commit it.
- **Vimma's keys keep them.** A rename, a move or a new URL from Vimma's keys rewrites the
  line's key or `url` and keeps `keyword` and `tags` as written. Set keywords and tags in the
  file or in Firefox's bookmark dialogs; Vimma has no key of its own for them.
- **Export.** `:bookmarks export` writes an inline table for each bookmark that has a keyword
  or tags, and a URL string for every other; a keyword or tag the rules refuse is left out and
  counted in the notice (`left out: 1 keyword the file refuses`).
- **A file from someone else can bind a plain word.** A keyword is the address bar's first
  result for its word, ahead of history and your default search, and a keyword whose URL holds
  `%s` receives the words you type after it. A file cannot take a keyword you set, a host name
  or a search alias, and each load names the keywords it sets. Read the keywords of a file you
  pulled from someone else, as you would its bookmarklets.

### Firefox's Bookmarks Toolbar

Firefox's Bookmarks Toolbar, the row of bookmarks under the address bar, is hidden by default,
on the start page and new tabs too, and stays hidden when you import bookmarks from another
browser. Your bookmarks are in the panel (`ctrl+b shift+b`) and in the Bookmarks Toolbar folder
either way: hiding the toolbar hides a view, not a bookmark. A profile that showed the toolbar
before this default has it hidden once, with a notice that says how to bring it back.

- **`:bookmarkstoolbar`** shows or hides it in every window, as Firefox's `ctrl+shift+b` does
  (also a Vimma binding: [Firefox's own shortcuts](#firefoxs-own-shortcuts)).
  `:bookmarkstoolbar show`, `hide` and `newtab` set it either way; `newtab` shows it only on the
  start page and new tabs. `Tab` completes the three words. The notice says
  `bookmarks toolbar shown`, `hidden` or `shown on new tabs`.
- **Firefox's View → Toolbars → Bookmarks Toolbar** menu and the toolbar's context menu work as
  in Firefox. Any of these choices lasts across restarts.
- **[config.toml](#configtoml):** `[ui] bookmarks_toolbar = "shown"`, `"hidden"` or `"newtab"`
  sets it in every window at startup and when you change that line; another change lasts until
  then, and its notice adds `(config.toml sets "…"; until restart)`. Left out, the choices above
  decide.
- **Customize → Restore Defaults** sets Firefox's own default, the toolbar on new tabs;
  `:bookmarkstoolbar hide` hides it again.
- With the [toolbar hidden](#hiding-the-toolbar), the default, the bookmarks toolbar hides with
  it, and the notice that shows it adds `the toolbar is hidden: :toolbar show`.
- **Kept your `bookmarks_toolbar = "shown"` from before the toolbar was hidden by default?** If
  config.toml shows the bookmarks toolbar (`"shown"` or `"newtab"`) and has no `[ui] toolbar`
  line, Vimma says once, the next time it reads config.toml and until you press a key, that the
  hidden toolbar hides it too: `:toolbar show` (or `ctrl+b u`) shows both, and
  `[ui] toolbar = "shown"` in config.toml keeps them shown. Writing either `toolbar` value means
  you have chosen, so there is no notice.

## Tab search and tab rename

`ctrl+b g` (or `ctrl+shift+a`, `b` in normal mode, or `:ls`) opens tab search over the page, ready to type. It
finds any tab: every workspace of this window, your other windows, and the tabs and windows
you closed recently. The current tab is selected. Like the bindings overlay it takes every key
while open, so nothing reaches the page.

- Type a few letters of the title, URL, rename, workspace or marker. Matches are highlighted,
  best first: the start of a title beats a word inside it, which beats letters spread out.
  Letters with diacritics count as their own letters first (`kä` puts "Käyttäjät" on top), and
  still match without them, lower down (`ka` finds it after "Kalenteri"). Every term must
  match something: `jira 412`, `work mail`. `Backspace`, `ctrl+w` and `ctrl+u` delete a letter,
  a word, everything.
- `ctrl+n` / `ctrl+p`, `ctrl+j` / `ctrl+k` and `Down` / `Up` move, as in Vimma's other pickers;
  `Tab` / `shift+Tab` jump to the next or previous section. Every letter types, `j`, `k` and `q`
  too.
- `Enter` goes to the selected tab: its window comes to the front and its workspace becomes
  current. On a recently closed tab it reopens it, with its history, in its workspace, and
  goes there; on a closed window it reopens the window.
- `ctrl+x` closes the selected tab without going to it, in any workspace or window. The list
  stays open with what you typed, and the next open tab is selected, so `ctrl+x` again closes
  that one. A pinned tab is not closed (unpin it first), and on a recently closed row the key
  does nothing. The list closes first when the page asks before it leaves, or when the tab is
  the last one its window shows: that window comes to the front and `[tabs] close_last` decides
  what happens next, as for any close.
- `Esc` closes it and focus returns to the page.

`:tabsearch text` (`:ts`, or `:b text` as Vim's buffer command) opens it with the text already
typed.

With nothing typed, the list is in sections, each under a heading such as `work · 12`: this
window's workspaces, the current one first; then each other window's, most recently used first
(`personal · 40 · w2`); then `Recently closed`, newest first, up to 25 tabs and 5 windows (as
many as Firefox keeps). With a query, the matching open tabs come first, best match first, then
the matching recently closed tabs and windows, so by default a tab you have open is never pushed
down by one you closed. Each row shows the tab's number in its workspace (the one `alt+1..9` and `{N}gt` use),
its title or rename, then in muted text its workspace, its window (`w2`, other windows only) and
its markers, and the site:

| Marker          | Means                                                                 |
| --------------- | --------------------------------------------------------------------- |
| `♪`             | The tab is playing sound (type `playing` to find it).                 |
| `muted`         | The tab is muted.                                                     |
| `pinned`        | The tab is pinned.                                                    |
| `◇` (workspace) | A tab of the [agent workspace](#agent-workspace), listed after yours. |
| `closed`        | Recently closed (`closed window` for a window).                       |

A private window and the normal ones never see each other's tabs, open or closed: tab search
in a normal window lists no private tab, and in the private workspace it lists only private
tabs. Tabs that have not loaded since a restart are listed by their saved title and stay
unloaded. Tab search finds tabs and closes them (`ctrl+x`); to move or reorder them, use the
[side panel](#side-panel) (`ctrl+b b`). The keys inside tab search are fixed; the key that
opens it can be remapped in `config.toml` (`goto_picker`).

Recently closed tabs are listed after the open ones by default. To rank them together with the
open tabs by match, or to leave them out of tab search altogether, set `search_closed` in
`config.toml`:

```toml
[tabs]
search_closed = "last"  # default: with a query, matching open tabs first, then closed ones
# search_closed = "ranked"  # open and closed tabs ranked together, best match first
# search_closed = "off"     # no recently closed tabs or windows in tab search
```

Bookmarks are not in tab search; `:bookmarkopen` lists them in a picker of its own.

`ctrl+b shift+t` opens a one-line prompt at the foot of the window with the tab's current name.
Type a name and press `Enter`; `Esc` cancels. An empty name removes the rename, so the page title
shows again, or the name a [tab rule](#naming-a-sites-tabs) gives the site's tabs.
`:tabrename name` does the same in one step (`:tabrename` alone opens the prompt).
The name replaces the title, and a tab rule's name, in the status bar and in tab search, and is
saved with the session, so
it survives a restart (with Firefox's "Open previous windows and tabs") and undoing a closed tab.
Invisible and direction-changing characters are removed, runs of spaces become one, and a name
is cut at 100 characters.

### A key for a site

`:drop <url>` goes to the tab that already shows a site, or opens the site in a new tab when no tab
shows it; `:drop <bookmark title>` does the same for a bookmark. Bound to a key, it makes a site a
fixed destination: one key lands on your calendar, mail or issue tracker wherever its tab is,
without a second copy of the page. The name is Vim's `:drop`, which is little known even among Vim
users: go to where a file is already open, else open it.

```toml
[modal.normal]
"<leader>c" = ":drop calendar.google.com"
"<leader>m" = ":drop mail.google.com"
"<leader>p" = ":drop github.com/*/*/pull github.com/pulls"
```

- **What matches.** A tab matches when it is on the same host and its path starts with the
  one you wrote, ending at a `/`, `?` or `#`: `calendar.google.com` finds the calendar on
  `/calendar/u/0/r/week`, and `github.com/vimma-browser` finds `github.com/vimma-browser/vimma`
  but not `github.com/vimma-browser-fork`. `http`, `https` and a leading `www.` do not count;
  `google.com` does not match `calendar.google.com`.
- **`*`** stands for one or more characters other than `/`, `?` and `#`: `*.google.com` is any
  subdomain of `google.com` (but not `www.google.com`, which counts as `google.com`), and
  `facebook.com/*/messages` any single path segment before `/messages`. A pattern with `*` that no
  tab matches says `drop: no tab matches "*.google.com"` and opens nothing, unless you give a second
  argument.
- **A second argument** is the URL to open when no tab matches:
  `:drop facebook.com/*/messages facebook.com/messages`.
- **Which tab.** The tab is selected as it is, never reloaded. A match in the workspace you are
  in wins, then one in another workspace of this window (which becomes the current workspace),
  then one in another window (which comes to the front); among those, the one you used last.
  Pressed on a tab that matches, it steps to the next match, so a key for
  `github.com/*/*/pull` walks your open pull requests; with one match nothing happens.
- **What opens.** A miss opens a new tab in front, as `:tabnew` does, in the workspace a
  [`[[routes]]` rule](#routing-which-workspace-a-link-opens-in) names for it, else in the
  workspace you are in.
- **A bookmark's title** stands for its URL: `:drop Mail` goes to the tab of the bookmark
  titled exactly `Mail` (case and outer spaces aside), and quoting keeps a title with spaces
  together: `"<leader>t" = ":drop 'Team calendar'"`. Only the bookmark's host and path are
  compared, so a mail tab now on another label or a page with another query still counts, and
  a miss opens the bookmark's whole URL. Several bookmarks with the title open the bookmark
  picker with the title typed, and `Enter` there goes to the one you choose. Part of a title
  (`:drop Team`) is an error, not a list, so a typo in a binding shows at once. A bookmarklet
  is refused: `:bookmarkopen` runs it.
- **What it never does.** Text that is neither a URL nor a bookmark's title (`:drop calendar`)
  says so and is never sent to a search engine; `javascript:` and `data:` URLs are refused, and
  `:drop` never runs a bookmarklet. Tabs of the
  [agent workspace](#agent-workspace) never match, so an agent cannot decide where your key
  lands. A normal window never goes to a private tab, and in the private workspace `:drop`
  finds and opens only private tabs.

`:drop` is for addresses you know in advance; [tab search](#tab-search-and-tab-rename)
(`ctrl+b g`, `:b`) stays the way to find a tab by a few letters of its title or address.

## Sleeping tabs

Tabs you have not looked at for two hours go to sleep: Firefox unloads the page, which frees its
memory and stops its scripts, while the tab keeps its place in its workspace, the tab line and
the side panel. Selecting a sleeping tab loads it again with its back and forward history, its
scroll position and the text typed into its form fields. This keeps a day of a hundred tabs, spread
over workspaces and splits, from holding a hundred loaded pages.

- **Counts as looked at:** selecting a tab, or having it on screen as a pane of the split shown.
  A tab opened in the background counts as seen when it opens. Vimma checks every 5 minutes.
- **Never sleeps on its own:** a tab on screen (every pane of the split shown, zoomed-away panes
  included), a pinned tab, a tab playing sound, in Picture-in-Picture or using the camera,
  microphone or screen sharing, a private tab, the [agent workspace](#agent-workspace)'s tabs
  while an agent is connected, a tab still loading, a page that would ask before you leave it
  (unsaved changes), and pages that are not web pages (`about:` pages such as the start page and
  Settings). Only `http:`, `https:` and `file:` pages sleep.
- **Shown:** a sleeping tab is drawn in the theme's muted text in the [tab line](#tab-line) and
  the [side panel](#side-panel), and a screen reader hears `asleep`. Tabs a restart left unloaded
  look the same. The tab line, the side panel, tab search and `vimma-ctl state` list a sleeping
  tab without loading it.
- **Lost on sleep:** what only the running page held: a paused video's position, an open
  connection, text in an editor that is not a form field. Password fields are not kept either. A
  download started from the tab carries on.
- **Low memory:** when the machine is nearly out of memory, Firefox unloads the tab you used
  least recently, one at a time, on Linux too. It never takes a tab on screen or the agent
  workspace's tabs while an agent is connected.

Change it in [config.toml](#configtoml):

```toml
[tabs]
sleep_after = 120             # minutes unseen before a tab sleeps (5–10080); 0: never
sleep_on_low_memory = true    # false: Firefox never unloads tabs when memory runs low

[sites."music.example.com"]
sleep = false                 # this site's tabs, its subdomains' too, never sleep on their own
```

A change applies at the next check after the file is read, and never wakes a tab.

**Putting tabs to sleep yourself.** To free memory now rather than in two hours:

| Command          | What it does                                                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `:sleep`         | Puts this workspace's tabs to sleep, however recently you saw them, and says how many: `4 tabs asleep; 2 stay awake: on screen`.    |
| `:sleep all`     | The same for every workspace of every window.                                                                                       |
| `:sleep N`       | Puts tab N (the number `alt+N` and `{N}gt` use) to sleep, even a pinned tab or one whose site has `sleep = false`: `Tab 4 asleep`.  |
| `z` (side panel) | Puts the highlighted tab to sleep, or the marked ones when you have marked some, as `:sleep N` does for each. The panel stays open. |

They keep the other rules: a tab on screen stays (`Tab 2 is on screen`), and so does a tab playing
sound or sharing a camera, the agent workspace's tabs while an agent is connected, and a page that
would ask before you leave it (`Tab 4 stays awake: it would ask before leaving`). In a private
window they say `Private tabs do not sleep`. The action is `sleep_tabs`, with no key of its own:
bind one in `[keys]` of `config.toml`, and change `z` under `[modal.panel]`, as every key, the
prefix and the leader can be remapped. A key bound to `sleep_tabs` takes a count as `{N}gt`
does: `3` and the key is `:sleep 3`.

**Waking tabs yourself.** To have sleeping tabs loaded before you need them, after a restart or
before going offline, without leaving the tab you are on:

| Command     | What it does                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `:wake`     | Loads this workspace's sleeping tabs in the background and says how many: `12 tabs waking`.                                     |
| `:wake all` | The same for every workspace of every window, except the agent workspace and private windows. Asks `Load N tabs? y/N` above 20. |
| `:wake N`   | Loads tab N (the number `alt+N` and `{N}gt` use): `Tab 3 waking`, or `Tab 3 is awake` when it was loaded already.               |

No tab is selected. Each tab loads as it would if you selected it, with its history, scroll
position and form text, three at a time. Above 20 tabs `:wake all` asks
`Load 87 tabs? y/N` first; this workspace's own tabs load without a question. Typed in the
[agent workspace](#agent-workspace), `:wake` loads its tabs, since you are there. A woken tab
counts as seen when it wakes, so it sleeps again after `sleep_after` unless you look at it; to
keep a site loaded, set `sleep = false` under its `[sites."<host>"]`. The action is
`wake_tabs`, with no key of its own; a key bound to it takes a count as `sleep_tabs` does.

## Add-ons

Add-ons work as in Firefox. Install them from [addons.mozilla.org](https://addons.mozilla.org)
as usual: the add-on's page, its Add button, Firefox's permission prompt. Vimma never installs
anything by itself. What Vimma adds is keyboard control.

`ctrl+b e` (or `:addons`) opens the add-on picker over the page: every extension you installed,
with its version, whether it is enabled, `private ok` when it may run in private windows, and
`update` when an update is waiting. Firefox's built-in and hidden add-ons, themes and
dictionaries are not listed. Like tab search, it takes every key while open.

| Key            | What it does                                                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `j` / `k`, `/` | Move; filter by name (`Esc` back to the list).                                                                                  |
| `Enter`        | Opens the add-on's popup (a password manager's vault, uBlock Origin's panel), as clicking its toolbar button would.             |
| `o`            | Opens its options page in a tab; an add-on without one opens its details in `about:addons`.                                     |
| `x`            | Enables or disables it. The picker stays open.                                                                                  |
| `d`            | Removes it, after a `y/N` question. Nothing is removed if the add-on changed (updated, renamed, removed) before your `y`.       |
| `u`            | Checks for an update and says what it found. Vimma does not install it: Firefox does, in the background or from `about:addons`. |
| `P`            | Allows or stops it in private windows (Firefox's "Run in Private Windows").                                                     |
| `c`            | Lists its commands ([every add-on's commands](#every-add-ons-commands)).                                                        |
| `Esc` / `q`    | Closes the picker.                                                                                                              |

**Popups.** The popup opens where Firefox opens it: under the add-on's toolbar button, or, for
an add-on in the extensions menu (the puzzle piece), in that menu. With the
[toolbar hidden](#hiding-the-toolbar), the full toolbar shows while the popup is open. Keyboard focus goes into the
popup, so you can type at once (a password manager's search field). Keys there are the popup's,
except Vimma's `ctrl+b` chords; `Esc` closes it and focus returns to the page. An add-on whose
button has no popup runs the button's action instead; one without a button says so.

**`:addon name`** opens one add-on's popup by name: a few letters are enough (`:addon bw` finds
Bitwarden), and `Tab` completes the name. To put an add-on on a key:

- bind `addon_popup` in `config.toml` (`[keys] addon_popup = ["prefix+shift+e"]`): it opens
  `:addon ` on the command line, ready for a name;
- bind a key to that add-on in [`[addons.keys]`](#keys-for-an-add-on) (below);
- or give the add-on its own shortcut: `about:addons` → the gear menu → Manage Extension
  Shortcuts, "Activate the extension". Vimma lets every chord it does not use through, so that
  shortcut opens the popup directly.

**Add-ons that clash with Vimma.**

- **Vimium, Tridactyl, Surfingkeys** and other keyboard add-ons fight Vimma over the same keys
  and are not needed: Vimma has hints, scrolling, find and the command line built in. Disable
  them with `x`.
- **Container add-ons** (Multi-Account Containers, Temporary Containers) overlap with
  [workspaces](#workspaces), which are containers already. They work, but a tab they open in a
  container of their own belongs to no workspace: it joins the workspace you are in as a
  `foreign` tab, without that workspace's cookies and logins. Vimma has
  [temporary containers](#temporary-containers) of its own (`ctrl+b t`).
- **An extension shortcut on a Vimma key**: Vimma sees the key first, so Vimma's binding wins
  and the add-on never gets it. Remap one side: the add-on's in `about:addons` → Manage Extension
  Shortcuts, or Vimma's in `config.toml`.
- **Sidebar add-ons** (a `sidebar_action`) open in Firefox's own sidebar, through the add-on's
  button or the View menu, not in Vimma's side panel.

### Every add-on's commands

Add-ons declare commands of their own, such as a password manager's "fill the login" or "open the
generator", each with a shortcut you set in `about:addons`. `:addoncommands` opens a picker of
every command of your enabled add-ons: the add-on, what the command does (its name when it says
nothing) and its shortcut, marked `key taken by Vimma: <action>` when a Vimma binding has that
key, so the add-on never gets it. A toolbar button's command reads "Activate toolbar button".
`j` / `k` and `/` move and filter, `Enter` runs the command as its own shortcut would, on the tab
you are on, and `Esc` closes the picker. In the add-on picker (`ctrl+b e`), `c` lists the
highlighted add-on's commands only; for an add-on with none, or one that is disabled or not
running, the picker stays open and says so. The picker has no default key; bind
`addon_commands` in `config.toml` to give it one. In a private window, a command of an add-on not
allowed there runs nothing and says so, from here as from every other path.

### Keys for an add-on

`[addons.keys]` in `config.toml` binds a Vimma key, in Vimma's key notation, to an add-on's
popup (the add-on's id) or to one of its commands (the id, `/`, the command's name):

```toml
[addons.keys]
"uBlock0@raymondhill.net" = ["<leader>u"]                                        # its popup
"keepassxc-browser@keepassxc.org/show_password_generator" = ["prefix+shift+g"]   # a command
```

The keys are written as in `[keys]` and work as Vimma's own: tmux-style after the prefix,
Vim-style after the leader, or a chord. `about:support` lists each add-on's id under Add-ons,
and the command's name is the one in the add-on's manifest. A key that `[keys]`, `[modal]` or a
default already binds is an error that names both, and the rest of the file still loads.
`ctrl+b ?` lists these keys at the end of the Add-ons group. An add-on that is not installed, or
a command it no longer declares (after an update, for example), runs nothing and says so when
you press the key.

## Downloads

Your downloads are one key away, without the mouse and without Firefox's downloads panel
dropping the toolbar over the page. While a download runs, the [status bar](#status-bar) shows
how far it is and how long it has left, so you can follow a long download without opening
anything: `↓ report.iso 42% · 3:10 left` for one, `↓ 3 · 42% · 3:10 left` for several, with the
time the last of them needs. On a narrow bar the file's name is shortened, then left out, then
the time, before the page's title loses room; a download of unknown size shows its name alone.
When it ends, the bar shows `↓ done` for a few seconds, or `↓ failed` or `↓ blocked` until you
look.

**When a download ends**, a notice at the foot of the window names it, so you can act on it
without opening the picker:

- `downloaded report.pdf (3.1 MB) · :downloadopen · :downloadshow`: `:downloadopen` opens the
  file as the picker's `o` does, and `:downloadshow` shows it in its folder, as `s` does. Both act
  on the last download that finished in this window's kind (normal or private) since Vimma
  started; with none, or with its file gone, the notice says so.
- `download failed: report.pdf · ctrl+b d` or `download blocked: report.pdf · ctrl+b d`, as an
  error notice that stays a little longer, naming the key that opens the picker.
- Several downloads that end together share one notice (`downloaded 3 files · ctrl+b d`), and a
  failure stays on screen when another download finishes after it.

The notice shows in the window you used last, and `:messages` keeps it. A canceled
download raises none, and a private window's download shows only in a private window. Downloads
of the [agent workspace](#agent-workspace) keep their own notice instead, and the two commands
never open one. A screen reader hears the notice once, in place of the status bar's
announcement.

`:downloadopen` and `:downloadshow` have no default keys: bind `download_open_last` and
`download_show_last` in [config.toml](#configtoml), and the notice names your keys instead. To
turn the notice off, so that only the status bar shows the end:

```toml
[downloads]
notice = false
```

**While you are away from Vimma** (another application has the focus, or Vimma is minimised or
on another workspace), a desktop notification titled Vimma tells you when your downloads have
ended, so you can leave a long download and come back when it is done. It comes once the last
running download ends (`Download finished`, `3 downloads finished`), and at once when one fails
or is blocked (`1 download failed`); a later notification replaces the earlier one. Clicking it
brings Vimma to the front with the downloads picker open; it never opens the file. On a
notification server without click actions it shows without the click. Nothing is raised while you
are using Vimma, where the notice says it already, and downloads of the agent workspace raise
none.

By default the notification names no file, because it can show on a lock screen, a shared screen
and in the notification history. On a desk only you see, `"names"` adds the file's name to a
single download's notification (`Download finished: report.pdf`); a private window's download is
never named, and the site and the path are never shown. `"off"` turns the notification off:

```toml
[downloads]
notify = "names"   # "plain" (the default), "names" or "off"
```

On macOS the notification goes to Notification Centre, which decides whether it shows and
whether a locked screen previews its text, and the Dock icon shows Firefox's own progress bar
while downloads run.

`ctrl+b d` (or `:downloads`) opens the downloads picker over the page: newest first, those in
progress, paused or blocked under **Active**, the rest under **Recent**, up to 100 in all. Each row
shows the file's name, its state (`42%`, or `running` while the size is unknown, `paused`, `done`,
`failed`, `canceled`, `blocked`, `missing`), its size or progress
(`3.1 / 7.4 MB · 1.2 MB/s · 0:35 left`), the site it came from (the host only, never the full
link) and when it finished. A download from another workspace names that workspace, and one from
the [agent workspace](#agent-workspace) says `◇ agent`. Progress updates in place. Like the other
pickers, it takes every key while open; `Esc` or `q` closes it.

| Key            | What it does                                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `j` / `k`, `/` | Move; filter by name, site, state or workspace (`Esc` back to the list).                                                    |
| `Enter`        | The obvious thing for its state: opens a finished file, resumes a paused one, retries a failed one, explains a blocked one. |
| `o`            | Opens the file as Firefox would: a PDF or an image in a tab, anything else in its app. A program or script asks first.      |
| `O`            | Opens a file Firefox shows itself (a PDF) in the system's app instead.                                                      |
| `t`            | Shows the file in a new tab next to this one instead of its app; a web page, Markdown or code as source.                    |
| `s`            | Shows the file in its folder (Finder on macOS).                                                                             |
| `y` / `Y`      | Copies the download's link / the file's path.                                                                               |
| `p`            | Pauses or resumes.                                                                                                          |
| `c`            | Cancels, after a `y/N` question, and removes the partial file.                                                              |
| `r`            | Retries a failed or canceled download.                                                                                      |
| `u`            | Opens the page the download came from in a new tab.                                                                         |
| `d`            | Removes it from the list and from history. The file stays (a blocked file's data is deleted, as in Firefox).                |
| `D`            | Deletes the file from disk, after a `y/N` question.                                                                         |
| `!`            | Allows or removes a blocked download, in Firefox's own dialog.                                                              |
| `L`            | Opens Firefox's full downloads view (the Library, or `about:downloads` in a private window), as `ctrl+shift+y` does.        |

A key that does not apply says why in the notice line (`not finished yet`, `the file is
missing`). `c` and `D` close the picker before they ask, so your `y` answers the question; if the
download changed before you answered (it finished, or its file went), nothing is done and the
notice says so.

**A file in a tab.** `t` is for a file you only want to look at: it opens in the browser, next to
the page you are on, rather than in a new window of another app. An image, an SVG, a PDF, a video
and plain text show as they are; a downloaded web page (`.html`, `.xhtml`, `.xml`), Markdown, code
and other text show as source, so a page's scripts never run from your disk (open it with `:open`
when you mean to run it). A file the browser cannot show (an archive, a program, an office
document), or one named as text that holds binary data, is refused with a pointer to `o`. The type
comes from the file's name on disk, not from what the site sent. The tab opens in the current
workspace and window, so a private window's download stays private. `t` opens nothing in the agent
workspace, and never a download of the agent workspace.

**Blocked downloads.** Firefox blocks a file it does not trust. For an `http:` file from an
`https:` page, refused as it starts, its downloads panel opens with its warning, the one time the
toolbar still comes down by itself; a file blocked after it finished downloading (your
organization's scanner, or Safe Browsing in a build that has it) shows as `↓ blocked` in red. In
the picker the file is listed as `blocked`; `Enter` shows Firefox's reason and the keys that
apply. `!` opens Firefox's own dialog: **Allow download**, **Remove file**, or **Cancel**. Its
default, the one `Enter` presses, removes the file, and `Esc` cancels, so a habitual `Enter`
never lets a blocked file through; `y` there allows it only after the dialog has been shown a
moment with no key pressed, as in Firefox's other dialogs ([Answering a dialog](#answering-a-dialog)). Allowing a file never opens it: press
`o` afterwards. `!` does nothing, and says why, when `browser.safebrowsing.allowOverride` is off
or the file is named as malware, which can only be removed. A file your organization's scanner
blocked as malware cannot be removed or deleted from the picker either.

**Agent downloads.** A file the agent workspace downloaded, or one
[Vimma's own agent](#vimmas-own-agent) saved, is listed with `◇ agent` so you can find it, show it in its folder, copy its path or delete it, but Vimma never opens it, retries
it, allows it or opens the page it came from
([Downloads from the agent workspace](#downloads-from-the-agent-workspace)).

**Private windows.** A private window lists only its own private downloads, and a normal window
never lists a private one; they are gone when the private session ends, as in Firefox.

**Linux and macOS.** The keys are the same. On macOS `s` shows the file selected in Finder. On
Linux Vimma asks your file manager to show it, and a desktop without one (a bare tiling window
manager) shows nothing: `Y` copies the path to paste in a terminal instead.

`ctrl+b d` is the `downloads_picker` binding: like every binding, the prefix and the leader, it
can be remapped in [config.toml](#configtoml). The keys inside the picker are fixed, as in the
other pickers.

## Local text files

Your own config files, scripts and notes open in the tab as plain text, so you can read them
with the same keys as any page: `/` finds, `f` follows a link in a listing, copy mode and `y`
copy, and the address stays the `file://` address. Without this, Firefox offers to save a file
whose type your desktop gives as something other than text, such as `config.toml`
(`application/toml`), `compose.yaml` or a TypeScript module typed as video.

It applies to `file://` addresses with an extension on `text_extensions` in `[files]`. The
list comes filled with common text formats: `toml`, `yaml`, `yml`, `ini`, `conf`, `cfg`, `env`,
`lock`, `json5`, `jsonc`, `sql`, `rb`, `pl`, `pm`, `php`, `fish`, `nu`, `ps1`, `bat`, `cmd`,
`m4`, `desktop`, `ts`, `mts`, `cts`, `tsx`, `jsx`, `dart` and `srt`. A list of your own replaces
it, so you can add and remove entries, and an empty list turns it off:

```toml
[files]
text_extensions = ["toml", "yaml", "nix", "conf"]
```

An entry is the extension without its dot, compared without regard to case. A change applies to
the next file you open, without a restart.

- **What stays as it was.** Files Firefox already shows (`.txt`, `.md`, `.json`, `.html`,
  images, PDFs) and extensions not on the list open as before. On the web the server's type
  decides, whatever the address ends in. A listed file whose first bytes hold a NUL byte, such
  as a video named `.ts`, is offered for saving instead of shown.
- **The same type elsewhere.** Vimma gives the list to Firefox as a `mime.types` file in your
  profile, read before your desktop's own, so a listed extension is `text/plain` wherever Firefox
  types a file by its name: a frame of a local page shows it as text too, and a file you pick for
  upload on a web page is sent as `text/plain`. The lines of your own `~/.mime.types`, if you
  have one, are copied after Vimma's each time `config.toml` is read.
- **Any other file.** `:viewsource ~/notes/todo.org` opens any local file as text in a new tab,
  whatever its extension, under `view-source:`. Tab completes the path as a shell does (names
  starting with a dot once you type the dot). `~` is your home folder, and a relative path starts
  at the folder of the tab's own `file://` page, or else at your home folder. A missing file, a
  folder or a device gets a notice instead, and the agent workspace gets no local file. Typing
  `view-source:` in front of a `file://` address does the same.
- **macOS.** The list has no effect yet: macOS types files without a `mime.types` file.

## Site permissions

See and change what the site in the selected tab may do (camera, microphone, location,
notifications, pop-ups, autoplay and the rest) without the mouse. `:site` (or `:permissions`)
opens a picker with every permission Firefox's Page Info lists, each with the state Firefox has
for this site: `default` when the site has no setting of its own, `temporary` or
`this session` when the setting lasts only that long, `set by policy` or `locked` when it cannot
be changed here. A `●` marks the permissions the site has its own setting for. Like tab search,
it takes every key while open.

| Key            | What it does                                                     |
| -------------- | ---------------------------------------------------------------- |
| `j` / `k`, `/` | Move; filter by name (`Esc` back to the list).                   |
| `a`            | Allows the permission for this site.                             |
| `b`            | Blocks it.                                                       |
| `r`            | Resets it to Firefox's default.                                  |
| `Enter`        | Steps to its next state, in the order Firefox's own panels show. |
| `Esc` / `q`    | Closes the picker.                                               |

The picker stays open after a change and shows the new state. Changes are made through
Firefox, as Page Info's Permissions tab makes them, and show in the site information panel
(the padlock) too. A permission Firefox does not offer a state for (screen sharing cannot be
allowed for good) says so, and a permission set by an enterprise policy or a locked pref is
read only.

Pop-ups are one of the rows. Firefox blocks them by default, so the row reads `Block · default`
until you choose: `a` allows the site's pop-ups, `b` keeps a block for the site even though it is
the default, and `r` takes the site's choice back. This also undoes a mistaken answer on the
pop-up blocked bar.

A change applies to this site in this workspace only, since
[site permissions are per workspace](#site-permissions-in-a-workspace); in the
[private workspace](#private-workspace) it lasts until the private workspace closes. If the tab
goes to another page while the picker is open, the next key closes it: run `:site` again for
the new page. `:site` does nothing in the [agent workspace](#agent-workspace), so a permission
is never given to a page an agent drives. It has no default key: bind `site_permissions` in
[config.toml](#configtoml), as every key, the prefix and the leader can be remapped.

## Blocked pop-ups

When a page opens a pop-up on its own, Firefox blocks it and shows a bar over the page: "Vimma
prevented this site from opening a pop-up window". You answer that bar from the keyboard as you
answer a [permission prompt](#answering-a-permission-prompt):

| Key   | What it does                                                                                               |
| ----- | ---------------------------------------------------------------------------------------------------------- |
| `y`   | Allows pop-ups for this site from now on, opens the ones it tried to open and closes the bar.              |
| `n`   | Blocks pop-ups for this site (Firefox's settings list it as Block) and closes the bar.                     |
| `Esc` | Closes the bar and changes nothing; pop-ups stay blocked as before, and the bar stays closed on that page. |

The bar names its keys beside its Options button, `y allow · n block · Esc close`, as a
permission prompt does, and the status bar says `pop-up blocked · y allow · n block · Esc close`;
both show once the keys count. As with a permission prompt, they count only once the bar has been
up for half a second with no key pressed in between, and any key you press meanwhile starts the
wait again, so typing meant for the page never answers the bar. While you type in a page field, the address bar, a picker, the
command line or a search, and in link hints, copy mode and element mode, the keys are theirs and
the bar and the status bar say `Esc, then y allow · n block`. Vimma never moves focus onto the
bar.

### Undoing a block, and the bar's other options

Pressed `n` by mistake? The status bar says `pop-ups blocked · :popups to allow` on that site, and
`:popups` opens a picker over the site's pop-up permission and the bar's own options, with or
without the bar:

| Row                                              | What it does                                                                            |
| ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Allow pop-ups for _site_                         | Allows pop-ups for this site from now on and opens the ones it tried to open.           |
| Reset pop-ups for _site_ to default              | On a blocked site: removes your choice, so the site follows Firefox's setting again.    |
| Block pop-ups for _site_                         | On an allowed site: blocks its pop-ups again.                                           |
| Go to _address_                                  | Follows the redirect the page was stopped from making, when there is one.               |
| Open _address_                                   | Opens that one pop-up, once. There is a row for each pop-up the page tried to open.     |
| Don't show this message when pop-ups are blocked | Turns the bar off for every site. Pop-ups stay blocked, and `:popups` still lists them. |
| Pop-up settings                                  | Opens Firefox's settings at its pop-up exceptions.                                      |

`j` / `k` move, `/` filters, `Enter` runs the row and `Esc` closes the picker. Vimma runs
Firefox's own code for the bar's options and Firefox's site permissions for the rest. The keys,
the picker and the status bar follow the selected tab, and in a split the focused pane. The
[site permissions](#site-permissions) picker (`:site`) lists pop-ups too, and changes the same
setting: a block from `n`, `:popups` or `:site` can be undone from either picker.

With nothing blocked on the page and no choice made for the site, `:popups` says `no pop-ups
blocked on this page`. When an administrator has locked pop-up blocking on, the Allow, Block and
Reset rows are left out, as Firefox leaves them out, and `y` and `n` do nothing: the status bar
says `pop-up blocked · Esc close`, and `Esc` still closes the bar. A row you choose runs only on
the page you opened `:popups` on: if the tab has gone to another site meanwhile, it does nothing.
In the [agent workspace](#agent-workspace),
pages get no permissions: no key answers the bar there, and `:popups` says `pop-ups stay blocked
in the agent workspace`. `:popups` has no default key; bind one in `config.toml`
(`[keys] popup_picker`).

### Other notification bars

Firefox shows other bars over a page too, such as "Site looks broken? Reload the page to
temporarily lower your tracking protection" after a reload in a private window. You reach them
from the keyboard with the same half-second wait:

| Key   | What it does                                                                                                       |
| ----- | ------------------------------------------------------------------------------------------------------------------ |
| `Tab` | Moves focus onto the bar's first button. `Tab` then moves between its buttons, and `Enter` or `Space` presses one. |
| `Esc` | Closes the bar, as its close button does, without pressing any of its buttons, also with focus on a button.        |

The bar names its keys beside its buttons, `Tab buttons · Esc close`, and `Enter press · Esc
close` once focus is on a button. While you type in a page
field, and in link hints, copy mode and element mode, the keys are theirs and the line says
`Esc, then Tab buttons`. A bar without a close button takes only `Tab`, and in the
[agent workspace](#agent-workspace) no key answers a bar. While a bar is up, `Esc` closes it before it
stops a loading page or reaches the page, and `Tab` moves onto the bar instead of through the
page; once the bar is closed both are as before.

## The command line

`:` in normal mode opens a Vim-style command line just above the status bar, for everything
that is quicker to type than to bind. Type a command
and press `Enter`; `Esc` closes it and puts focus back on the page. While it is open nothing you
type reaches the page, and `ctrl+b` sequences still work.

- **Completion.** A list of matching commands and actions, with what each does and the keys that
  run it in normal mode (up to three, as your `config.toml` binds them, with your prefix and
  leader), follows what you type, so finding a command by name also shows its key. `Tab` puts the next match on the line, `shift+Tab` the previous; both wrap around. `Down`
  does the same once you have typed something: it selects the first match, then `Down` / `Up` move
  through the list. Past either end the arrows go back to what you typed, and one more `Up` or
  `Down` goes on to the last or the first match, as in Vim. `ctrl+n` and `ctrl+p` are `Down` and
  `Up` here, as on Vim's command line, so the keys that move a page's suggestion list move this one
  too. On the line they come before a `[keys]` binding of yours on the same chord; to run another
  action there, bind the chord under `[modal.command]` in `config.toml` (`"<C-p>" = "page.print"`).
  Typing more narrows the list. Matching also takes letters in order (`scd` finds `scroll_down`).
- **History.** `Up` / `Down` (and `ctrl+p` / `ctrl+n`) walk the lines you ran before, newest first.
  With text typed, `Up` recalls only lines that start with it, as in Vim, and `Down` then walks back
  towards your text. On an empty line, or when nothing matches, `Down` stays in history. History
  lasts until Vimma quits; a private window keeps its own, forgotten when it closes.
- `:open @` and `Tab` lists the search aliases (`@gh`, `@google`, …) with the engine each one
  searches; the chosen one ends in a space, ready for the words.
- `:open` and `:tabnew` refuse `javascript:` and `data:` URLs (also behind `view-source:`), with a
  message, as `p` does, and so does a bookmark keyword that leads to one (a bookmarklet). The
  line does not open over a fullscreen page.
- **From the start page's address bar.** A new tab's address bar has focus, so a line typed
  there that starts with `:` is a command line too: `Enter` (or `shift+Enter`) runs it exactly as
  here, and it never goes to the search engine. `alt+Enter`, `ctrl+Enter`, Paste & Go and text
  dropped on the address bar only put the line here for you to check and run with `Enter`, since
  a web page can put text on the clipboard. On other pages the address bar searches as in
  Firefox: press `Esc` (twice once you have typed) and then `:` instead.
- **Errors** show under the line, which stays open so you can fix it: `:tabnwe` says
  `not a command: "tabnwe"; did you mean :tabnew?`.
- **A dialog over the line.** When a page opens an alert, a confirm question or "Leave page?"
  while you type, the line stays open behind it with what you typed. Answer the dialog with its
  own keys (`y`, `n`, `Esc`, [Answering a dialog](#answering-a-dialog)) and you are back on the
  line, as with a `/` search.
- A command name can be shortened while it stays unique (`:tabr`, `:wsp`), and leading colons
  are fine (`::q`). When the shortened name starts several commands and one of them begins all
  the others, that one wins, as in Vim: `:wor` is `:workspace` (not `:workspaces`), `:bo`
  `:bookmark`. `:wsn` is `:wsnext`, as Vim's `:wsn[ext]`.
- `:tab N` (or Vim's `:tabnext N`) goes to tab N of this workspace, as `{N}gt` does, and
  `:tab $` to the last. A tab that does not exist says so with the count:
  `no tab 20 (this workspace has 15)`. `Tab` after `:tab ` lists the tabs by number with the
  names they show in the tab line (a rename, or a tab rule's name); type a name's or a title's
  letters to narrow it. `:tab` and `:tabnext` run only typed in full, so
  `:tabn` stays `:tabnew`.
- `:tabmove N` (`:tabm N`) moves this tab so that it becomes tab N of this workspace, the number
  `{N}gt`, `:tab N` and `alt+N` use, so a tab you keep at a fixed place keeps its key.
  `:tabmove $`, or `:tabmove` alone, moves it last; `:tabmove +2` two places right and
  `:tabmove -1` one left. A number past the last tab moves it last, and `0` means first, as in
  Vim. A notice says where it ended up (`tab moved to 3`); a tab in a split takes its split
  along, and other workspaces' tabs are not counted. A place inside another split or a
  Firefox tab group puts the tab beside it, not into it. The one difference from Vim: Vim's
  `:tabmove 2` puts the tab after tab 2, Vimma's makes it tab 2. `move_tab_to` has no default
  key; bound to one in `config.toml`, a count picks the place: `3` and the key is `:tabmove 3`.
- `:tabduplicate` (`:tabd`) opens this tab again right after it and shows the copy, with the
  tab's back and forward history, so you can follow a link in one and keep your place in the
  other. The copy stays in the tab's workspace and container, with its logins; in a private
  window it stays private, and a tab in a split gets its copy after the split. `duplicate_tab`
  has no default key; bind one in `config.toml`, such as `duplicate_tab = ["prefix+y"]` under
  `[keys]`.
- An argument is the rest of the line, as typed. Quotes are removed only when one pair wraps all
  of it: `:tabrename "my  tab"`. `:drop` takes up to two arguments, each a word or text in quotes.
- **Several commands on one line.** A `|` with a space on each side separates commands, as Vim's
  bar does: `:wsnext | tabrename WS-Browse | tabline` goes to the next workspace, names its tab
  and shows the tab line, in that order. A bar inside a word is left alone, so a URL such as
  `example.com/?q=a|b` or `:grep a|b` needs nothing special; for a bar with spaces around it in
  an argument, write `\|` (`:tabnew a \| b` searches for `a | b`). Quotes do not hide a spaced
  bar. The whole line is checked first, so a typo in the third command runs none of them. A line
  holds at most 16 commands. `Tab` completes the command after the last bar, and the line goes
  into the history once, as typed.
- **What ends a chain.** A command that fails ends it, and one notice says which command failed,
  why, and how many did not run (`:workspace: no workspace "mail"; 2 commands not run`). A command
  that asks something ends it too: one that opens the command line, a prompt, a picker or a `y/N`
  question leaves that open for you and says `:wsdelete asks; 2 commands not run`. A chain never
  answers a question. `:restart`, `:bookmark`, `:bookmarks`, `:bookmarkopen`, `:bookmarktab`,
  `:bookmarkfolder`, `:bookmarkfoldertabs`, `:drop` with a bookmark's title, `:addon`, `:addoncommands`, `:login`, `:api`, `:agent` and
  `:firefox` may ask only once something has loaded, so they always end a chain; put them last.
  Hints, `/`, printing and saving the page end it as well.
- **A chain does not wait for a page.** Each command runs when the one before it has returned:
  after `:open example.com` or `:tabnew example.com` the next command runs once the page is
  opened, in its tab, but before it has loaded.
- **Commands of your own.** A name in `[commands]` runs its line, typed or from a key
  ([Named commands](#named-commands)).

The table lists the main commands; the completion list shows every one, and the other sections
give the rest.

| Command                                                                | What it does                                                                                                                                                                                                      |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `:open text`                                                           | As the address bar would: `example.com` a web address, `@gh words` that alias's engine, a bookmark keyword its bookmark, other words a search.                                                                    |
| `:tabnew`, `:tabnew text`                                              | Opens a new tab; with text, opens it there (as `:open`).                                                                                                                                                          |
| `:drop pattern [url]`, `:dr`                                           | Goes to the tab showing the site or bookmark (by its title), in any workspace or window, or opens it ([A key for a site](#a-key-for-a-site)).                                                                     |
| `:q`, `:quit`                                                          | Takes the pane out of the split, as `ctrl+b x`; with one pane closes the tab as `x`: a pinned tab stays, the next is selected; the last tab: `[tabs] close_last` ([Closing the last tab](#closing-the-last-tab)). |
| `:map`, `:help`, `:h`                                                  | Shows every binding (the `ctrl+b ?` overlay).                                                                                                                                                                     |
| `:messages`, `:mes`                                                    | Lists the window's last 50 notices, newest first, with their time; errors say so.                                                                                                                                 |
| `:scroll_down`, `:tab.next`…                                           | Any action by its name in [bindings.md](bindings.md), or by its dotted id. Actions take no argument; one typed with text names the command that takes it (`:new_workspace work` says to use `:wsnew work`).       |
| `:tabrename [name]`                                                    | Renames the tab; without a name, opens the rename prompt.                                                                                                                                                         |
| `:ls`                                                                  | Opens [tab search](#tab-search-and-tab-rename).                                                                                                                                                                   |
| `:tab N`, `:tabnext N`, `:tab $`                                       | Goes to tab N of this workspace, as `{N}gt`; `$` the last, alone the next. Typed in full.                                                                                                                         |
| `:tabmove N`, `:tabmove $`, `:tabmove +N`/`-N`                         | Moves the tab to place N of this workspace; `$` (or alone) last, `+N`/`-N` along.                                                                                                                                 |
| `:tabduplicate`, `:tabd`                                               | Opens the tab again right after it, with its history, in its workspace.                                                                                                                                           |
| `:sleep`, `:sleep all`, `:sleep N`                                     | Puts this workspace's tabs, every workspace's, or tab N to [sleep](#sleeping-tabs) at once.                                                                                                                       |
| `:wake`, `:wake all`, `:wake N`                                        | Loads this workspace's [sleeping tabs](#sleeping-tabs), every workspace's, or tab N, in the background.                                                                                                           |
| `:tabsearch [text]`, `:ts`, `:b`                                       | Opens tab search with the text already typed.                                                                                                                                                                     |
| `:grep text`, `:grep`                                                  | Opens [live grep](#live-grep) with that text; alone, with the last query.                                                                                                                                         |
| `:vsplit`/`:vs`, `:split`/`:sp`                                        | Splits the pane right / down, as `ctrl+b v` / `ctrl+b -`.                                                                                                                                                         |
| `:layout [name]`                                                       | Arranges the panes in the named preset ([Layouts](#layouts)); Tab completes the names. Without one, the next preset.                                                                                              |
| `:wsnext`/`:wn`, `:wsprev`/`:wp`                                       | Next / previous workspace, as `ctrl+b )` / `ctrl+b (`.                                                                                                                                                            |
| `:workspace name`, `:ws 2`, `:ws #`                                    | Switches to the workspace with that name, that number in workspace order, or the previous one (`ctrl+^`). `Tab` completes names.                                                                                  |
| `:workspace`, `:ws`, `:workspaces`                                     | Opens the workspace picker.                                                                                                                                                                                       |
| `:wa name`, `:wd [name]`                                               | `:wsnew`, `:wsdelete` ([Workspaces as buffers](#workspaces-as-buffers)).                                                                                                                                          |
| `:private`, `:priv`, `:private close`                                  | Goes to the [private workspace](#private-workspace) and back, as `ctrl+b shift+p`; `close` closes it (asks `y/N`).                                                                                                |
| `:sidebar`                                                             | Opens or closes the side panel, as `ctrl+b b`.                                                                                                                                                                    |
| `:route`, `:route add`, `:route move`                                  | Workspace routing rules: list them, add one for this site, move this tab ([Routing](#routing-which-workspace-a-link-opens-in)).                                                                                   |
| `:bookmarks`                                                           | Opens or closes the [bookmarks panel](#bookmarks), as `ctrl+b shift+b`.                                                                                                                                           |
| `:bookmark [path]`                                                     | Bookmarks the page under `path` (`work/docs/title`); without one, opens the prompt, as `ctrl+b a`.                                                                                                                |
| `:bookmarkopen [title]`                                                | Opens the bookmark with that title in this tab; a partial or shared title, or none, opens a picker ([Bookmarks](#bookmarks)).                                                                                     |
| `:bookmarktab [title]`                                                 | The same in a new tab in front.                                                                                                                                                                                   |
| `:bookmarkfolder [path]`                                               | Lists one bookmark folder and its subfolders in a picker; without a path, the workspace's folder ([Bookmarks](#bookmarks)).                                                                                       |
| `:bookmarkfoldertabs [path] [workspace]`                               | Opens every bookmark of the folder as tabs, here or in a workspace (`+name` makes it), skipping those already open ([Bookmarks](#bookmarks)).                                                                     |
| `:source`                                                              | Reads `config.toml` now instead of within 2 seconds (see [config.toml](#configtoml)).                                                                                                                             |
| `:source path`                                                         | Loads that TOML file instead of `config.toml` until `config.toml` changes or a plain `:source`.                                                                                                                   |
| `:viewsource path`                                                     | Opens a local file of any kind as text in a new tab; Tab completes the path. Alone, the page's source, as `gf` ([Local text files](#local-text-files)).                                                           |
| `:config`                                                              | Opens `config.toml` in a new tab (read-only view); creates it from a commented template when it is missing.                                                                                                       |
| `:mcp [on\|off\|revoke\|forget]`                                       | Agents and the [agent workspace](#agent-workspace): the status, on (asks `y/N`), off, revoke the grants, or forget its logins (asks `y/N`).                                                                       |
| `:mcp log`, `:mcp request`                                             | The agents' last 100 calls and last 500 of the API tools; the waiting question's whole text, such as a file to save or a write through an [API](#apis-for-agents).                                                |
| `:api [list\|add\|keep\|drop\|refresh\|token\|remove\|restore] [name]` | The [APIs for agents](#apis-for-agents) in `apis/`: list them, add one from its description's address, keep or end a try, download a description again, enter a service's token, remove a service or restore it.  |
| `:control [on N\|off]`                                                 | Full control for `vimma-ctl`: the status, on for `N` minutes (asks `y/N`), or off now ([below](#agent-workspace)).                                                                                                |
| `:theme [dark\|light\|system]`                                         | The built-in palette dark, light or as the system is; bare, the other of dark and light (see [Colours](#colours-and-themes)).                                                                                     |
| `:about`, `:vimma`                                                     | Opens [about:vimma](#aboutvimma) in a new tab.                                                                                                                                                                    |
| `:settings [pane]`, `:prefs`                                           | Opens Settings, or selects its open tab in this workspace; `home`, `search`, `privacy`, `sync` (`Tab`) go to that pane.                                                                                           |
| `:addons`                                                              | Opens the [add-on picker](#add-ons), as `ctrl+b e`.                                                                                                                                                               |
| `:downloads`                                                           | Opens the [downloads picker](#downloads), as `ctrl+b d`.                                                                                                                                                          |
| `:addon name`                                                          | Opens that add-on's popup; `Tab` completes the name ([Add-ons](#add-ons)).                                                                                                                                        |
| `:site`, `:permissions`                                                | Opens the [site permissions](#site-permissions) picker for the selected tab.                                                                                                                                      |
| `:popups`                                                              | Opens the [blocked pop-ups picker](#blocked-pop-ups): allow, reset or block the site, open one.                                                                                                                   |
| `:siteunbind [--save] [key …]`                                         | Gives the keys to this site's page until restart, or for good with `--save`; bare, lists them ([Keys a site keeps](#keys-a-site-keeps)).                                                                          |
| `:sitebind [--delete] key …`                                           | Gives the keys back to Vimma on this site; `--delete` also removes them from `config.toml` ([Keys a site keeps](#keys-a-site-keeps)).                                                                             |
| `:bug`                                                                 | Opens the bug report form on GitHub in a new tab, the version filled in, and copies a redacted report to paste into it ([Reporting a bug](#reporting-a-bug)).                                                     |
| `:feature`                                                             | Opens the feature request form on GitHub in a new tab.                                                                                                                                                            |
| `:version`                                                             | Shows Vimma's version, the Firefox version it is built on and the build ID; `enter` copies them, any other key closes the line.                                                                                   |
| `:update`                                                              | Checks for a newer Vimma now; when there is one, opens `about:vimma`'s Updates section with the exact commands ([Updates](#updates)).                                                                             |
| `:tutor [N]`, `:tutorial`                                              | Opens [the tutorial](#the-tutorial) at the lesson after the last one finished (past lesson 11, its contents list), or at lesson N.                                                                                |
| `:whatsnew`                                                            | Opens the release notes of the newest releases, those since you last looked first ([Updates](#updates)).                                                                                                          |
| `:restart`                                                             | Restarts Vimma; tabs come back, and an installed update applies. Asks first while private tabs are open ([Updates](#updates)).                                                                                    |

A command whose action has no implementation says so for a moment, as its keys do.

## about:vimma

`about:vimma` (or `:about`) shows what Vimma is doing, as of when the page opened: press `r` or
Refresh for the current state. It is an ordinary page, so `j` / `k` scroll it.

- **Version:** Vimma's version, the Firefox release it is built on, the build ID and the update
  channel.
- **Updates:** whether checks are on, how Vimma was installed, the last check and its result
  (with the reason when the manifest was refused), the newer version if there is one, its
  urgency, the manifest's serial and the key that signed it, and the exact commands to update
  ([Updates](#updates)).
- **Upstream patches:** how many patches to Firefox's own files the build carries, each with its
  hunk count (the fewer, the easier a Firefox update).
- **Modes and keys:** each window's mode, and the last 20 keys Vimma saw with what each did
  (`j → scroll.down`, `pass` when the key went to the page). Letters typed into a text field or
  the command line show as `·`, so nothing you type is kept.
- **Config:** the `config.toml` path, whether it was read, every error with its file and
  line, the files `config.toml` imports in the order they merge, each with its path and state
  (read, optional and absent, or why it was not read), and the full binding table with the keys
  your file changes marked `*`.
- **Theme:** the colour source (`built in`, or `Omarchy`), the theme's name (the Omarchy
  theme's, or the built-in palette's, e.g. `vimma (built in)`), its appearance (`system`,
  `dark` or `light`, where that comes from and how to change it), and on Omarchy the theme
  directory, its `colors.toml` time and why the last theme file was rejected, if one was.
- **Workspaces:** how many there are, and this window's with their tab and pane counts; the
  window's open tabs beside the tabs its workspaces hold (`open tabs 11, in workspaces 11`,
  marked `out of step` when they differ, which is when tab search and the side panel list fewer
  tabs than the status bar counts); a session restore into the window still under way and for
  how long; the last restore that never finished and when the workspaces were rebuilt after it;
  and the last error from rebuilding them.
- **Control socket:** on or off, and its port. The token is never shown.
- **Agents (MCP):** on or off (and whether `config.toml` or `:mcp on` decides), and the
  [agent workspace](#agent-workspace) with its tab count; never its addresses or titles.
- **APIs**: how many [APIs for agents](#apis-for-agents)
  are kept, tried and off, how many service files have an error and how many services are
  paused, as `2 kept, 1 tried, 0 off, 1 file with an error, 0 paused`. It names no service,
  because the services you set up say which ones you use; `:api` lists them.

**Copy redacted report** (or `:bug`) copies all of that as text, without the binding table's
defaults, with every URL replaced by `<url>` and your home directory by `~`. It never contains
page titles or addresses, and names a file `config.toml` imports by its name alone. Read it
before you paste it in a public issue: your user name can still
be in a path outside your home or in a workspace name
([what it redacts and its limits](security/22-bug-report.md)).

The licences of Firefox's third-party code are in `about:license`; the third-party code Vimma
adds (the smol-toml TOML parser, BSD-3-Clause) is listed there too, under Vimma. `vimma-ctl` is
one file with Rust's standard library in it, and on Linux musl and LLVM's libunwind too; their
notices are in `vimma-ctl-licenses/` next to it (`/usr/lib/vimma/vimma-ctl-licenses/` from the
`.deb` or `.rpm`), or in `Vimma.app/Contents/Resources/vimma-ctl-licenses/` on a Mac.

### Reporting a bug

`:bug` opens the [bug report form](https://github.com/vimma-browser/vimma/issues/new?template=bug_report.yml)
in a new tab with the Vimma and Firefox versions and the build ID filled in, and, where Vimma
knows them, how it was installed and your Linux distribution. It also copies the redacted report
above, for you to read and paste into the form if your setup may matter. Those few values are all
the form's address holds, the report is never in it, and nothing becomes an issue until you submit
the form, which needs a GitHub account. `:feature` opens the feature request form. Typed in the
[agent workspace](#agent-workspace), both open the form in the workspace you were in before it.

## Settings (about:config)

Vimma's main preferences (a few more are described with the feature they belong to):

| Preference                    | Default                                | What it does                                                                                                                                                                                                       |
| ----------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `vimma.ui.tabstrip.hidden`    | `true`                                 | Hides Firefox's tab strip (horizontal, and the vertical tab list). Set `false` to show it again; it applies at once, no restart.                                                                                   |
| `vimma.ui.toolbar.hidden`     | `true`                                 | Hides Firefox's toolbar in every window ([Hiding the toolbar](#hiding-the-toolbar)). `ctrl+b u` and `:toolbar` set it; `[ui] toolbar` sets it at startup. Applies at once.                                         |
| `vimma.ui.urlbar.position`    | `"top"`                                | Where the hidden toolbar's address bar opens: `"top"`, `"center"` or `"bottom"` ([Hiding the toolbar](#hiding-the-toolbar)). `[ui] urlbar_position` sets it at startup and when the line changes. Applies at once. |
| `vimma.ui.pdf_outline.hidden` | `false`                                | Opens PDFs without their outline shown ([PDF viewer](#pdf-viewer)); `Tab` still opens it. `[ui] pdf_outline` sets it at startup. Applies to the next PDF.                                                          |
| `vimma.debug.keys`            | unset                                  | Create it as a boolean set to `true` to log every key Vimma sees (`{ key, mods, mode }`) to the Browser Console (`ctrl+shift+j`; enable its Debug filter).                                                         |
| `vimma.update.enabled`        | `true`                                 | Checks for a newer Vimma ([Updates](#updates)). `false` stops every check, as `[updates] check = false` does.                                                                                                      |
| `vimma.startpage.newtab`      | `true`                                 | New tabs open Vimma's start page (see [The start page](#the-start-page)). Set `false` for Firefox's new tab page; it applies at once, no restart.                                                                  |
| `vimma.control.enabled`       | `false`                                | Turns on the control socket for `vimma-ctl` and scripts (see [Scripting with vimma-ctl](#scripting-with-vimma-ctl)). Applies at once, no restart.                                                                  |
| `vimma.theme.source`          | `omarchy`                              | `omarchy` follows your Omarchy theme where Omarchy is installed (see [Colours](#colours-and-themes)); `builtin` forces `[theme] name`'s palette. Applies at once.                                                  |
| `vimma.theme.appearance`      | `system`                               | What `:theme` sets: the built-in palette `dark`, `light` or as the system is (see [Colours](#colours-and-themes)). `[theme] appearance` in `config.toml` wins over it. Applies at once.                            |
| `vimma.theme.omarchyPath`     | `~/.local/state/omarchy/current/theme` | The Omarchy theme directory to read `colors.toml` and `light.mode` from. Applies at once.                                                                                                                          |
| `vimma.theme.omarchyHook`     | `true`                                 | Installs the Omarchy theme-set hook for instant theme changes (see [Colours](#colours-and-themes)). `false` removes Vimma's unedited hook at once.                                                                 |
| `vimma.config.path`           | unset                                  | A config file to read instead of `$XDG_CONFIG_HOME/vimma/config.toml`. Applies at once.                                                                                                                            |
| `vimma.config.pollMs`         | `2000`                                 | How often Vimma checks `config.toml` for a change, in milliseconds. Applies at once.                                                                                                                               |

## config.toml

One plain file holds your settings and keys; every key, the prefix and the leader can be remapped.

- **Where:** `~/.config/vimma/config.toml` (`$XDG_CONFIG_HOME/vimma/` when set).
- **Start:** the first run and `:config` write it with every setting commented out.
- **Change:** uncomment a line and edit its value; saving applies it within 2 seconds.
- **Every setting:** the [config.toml reference](config.md) lists each one with its default and
  what it does, one table per `[table]`; [Default bindings](bindings.md) lists every action and
  its keys.
- **Reload by hand:** `:source` reads it at once and says `sourced config.toml`; `:source work.toml`
  applies another file.
- **Vimma's own edits:** the setup, `:route add` and the built-in agent's setup change only their
  own lines and keep your comments and line endings. The setup and the agent's setup edit
  `scroll.step = …` style lines in place. A table written inline (`scroll = { step = 5 }`), or a
  file Vimma cannot write (a link into a read-only store such as Nix's), is left as it is, and the
  message gives the lines to add by hand.
- **Mistakes:** the status bar shows the error and its line, and the config in force keeps
  working: the last file that loaded, or the defaults when none has since Vimma started. A file
  Vimma cannot read (not UTF-8, no read permission, a link to a missing file, over 1 MiB) is
  said the same way.
- **Missing file:** when `config.toml` is gone for two checks in a row (within about 4 seconds),
  the defaults apply and a notice says `config.toml missing; using the defaults`; an editor that
  saves by replacing the file never triggers it.
- **Old files:** a `schema = …` line is ignored.
- **A default's key:** a key you bind under `[keys]` is yours even when a default action also
  has it, so a key a newer Vimma adds as a default never stops your file from loading. Your
  binding runs, the default action keeps its other keys, and the status bar warns at your line:
  `"prefix+n" takes next_tab's default key; next_tab keeps ctrl+tab, ctrl+pagedown and gt`. To
  give that action a key again, or to keep the keys it has without the warning, list its keys
  under `[keys]` too (`next_tab = ["ctrl+tab", "ctrl+pagedown"]`). One key bound to two of your
  own actions is still an error.
- **A way out:** every mode keeps at least one key that leaves it (`Esc` by default in insert,
  visual, element, command, hint, help, side panel, index and resize mode), and normal mode and
  the PDF viewer keep a key for the `:` line (`:`) and one for the key list (`ctrl+b ?`). A file
  that takes the last of these keys, by `[unbind]`, by binding the key to another action or by an
  empty `[keys]` list, is an error at that line, and the config in force keeps working. The status
  bar names the key, the mode and the fix (`<Esc> is the only key that leaves insert mode; bind
normal_mode to another key in [modal.insert] first`). Bind the other key and the same line
  loads:

  ```toml
  [modal.insert]
  "<C-c>" = "mode.normal"   # ctrl+c leaves insert mode

  [unbind]
  insert = ["<Esc>"]        # so Esc can go
  ```

- **Newer files:** a setting this version does not know, such as one a newer Vimma added, is
  skipped and named in the status bar (`unknown key "…"; skipped`), and the rest of the file
  applies. So is a binding to an action this version does not have, in `[keys]` or a
  `[modal.<mode>]` table (`unknown action "…"; skipped`): your other keys still work. With more
  than one, the status bar counts them as warnings (`2 warnings: …`), apart from errors, which it
  shows first (`1 error, 2 warnings: …`). A name
  close to a real one (`steps` for `step`, `new_tabb` for `new_tab`) is an error with the
  suggestion, and so are malformed keys for a known action, an unknown mode in `[unbind]`, an unknown colour
  in `[theme.colors]`, an unknown key in a `[[routes]]` rule, and a value only a newer version
  accepts.

### Several files

`config.toml` can name other TOML files with an `import` line, and Vimma reads them as parts of
the same config. Shared keys and settings can live in one file while each machine keeps its own
keys, workspaces or agent settings in another, and a file with intranet host names can stay out
of the repository you publish:

```toml
import = ["keys.toml", "~/dotfiles/vimma/work.toml", "?local.toml"]

[scroll]
step = 5
```

- **The line** comes first in the file, before the first `[table]`, as TOML requires of a
  top-level key. Written under a table it is an error that says so, and a near miss such as
  `imports` or `Import` is an error too, never a skipped key, so a typo never leaves a file
  unread.
- **Paths** start with `/`, `~/`, `$HOME` or `$XDG_CONFIG_HOME`, or are relative to the file that
  holds the line (to its path as you named it, so a folder of links made by `stow` finds its
  neighbours). A file may be anywhere you can read, and an imported file may import more.
- **Optional files** start with `?`: `?local.toml` is left out without a word when it does not
  exist. Any other file must exist; a missing one is an error, because it may hold a setting that
  tightens something.
- **Order:** a file's imports are read in the order listed, each with its own imports first, and
  then the file itself, so `config.toml` comes last and has the last word. A later file wins over
  an earlier one.
- **Merging:** tables merge key by key, so a later `[scroll] step = 5` leaves the other `[scroll]`
  keys as they were. Any other value, a list included, replaces the earlier one whole: a later
  `new_tab = ["ctrl+t"]` leaves `new_tab` with that one key. A key bound in two files goes to the
  later file's action, and the earlier action keeps its other keys; within one file, one key on
  two actions stays an error.
- **Merged first, then checked:** the files are merged before anything is checked, so a value
  `config.toml` sets replaces an imported file's value before it is judged. An imported file's
  mistake that `config.toml` overrides is therefore never shown; it shows once the line in
  `config.toml` goes.
- **A file named twice** takes part once, at its first place in the order, and the later line
  gets a warning (`common.toml is already imported; skipped`). To make a shared file win over
  another, name it later and only once.
- **Limits:** at most 16 imported files, each a regular file of UTF-8 text, and 1 MiB for all of
  them with `config.toml`. A file that imports itself, directly or through others, is an error
  that names the chain (`import cycle: config.toml → a.toml → config.toml`).
- **Not in an imported file:** `[[routes]]`, `[routing]` and `[bookmarks.<name>]` tables, because
  Vimma writes those itself; each is an error that names where it belongs (`config.toml`, or
  `routes.toml` and `bookmarks.toml`). The `[bookmarks]` settings themselves are allowed.
- **Saving any file** applies the change within 2 seconds, as for `config.toml`, and `:source`
  reads them all at once. `:source other.toml` applies that file with its own imports, relative to
  its folder, and nothing of `config.toml`.
- **Mistakes:** an error in any file keeps the whole config in force, as for one file: Vimma
  never applies some files without the others. The status bar names the file and line
  (`keys.toml:12: keys.new_tabb: unknown action "new_tabb"`), and [about:vimma](#aboutvimma) lists
  every file with its path and state.

Two layouts work well for several machines:

- A small `config.toml` on each machine that imports the shared file and then sets that
  machine's own values, which win because `config.toml` comes last.
- A shared `config.toml` that imports `?local.toml`, where each machine adds the keys the shared
  file leaves unset.

**What Vimma writes where.** Vimma writes the files it always has, never an imported file and
never an `import` line. The setup's steps, the built-in agent's setup, `:siteunbind --save` and
`:sitebind --delete` write `config.toml`; `:route add` writes `routes.toml` or `config.toml`; and
the bookmarks write-back writes `bookmarks.toml` or `config.toml`'s inline tables. Each judges
the merged config, so a value written to `config.toml` is in force afterwards. Two cases write
nothing and give the lines to change by hand:

- A new model provider when `[[agent.providers]]` comes from an imported file:
  `[[agent.providers]] is in ~/dotfiles/vimma/agent.toml; nothing written; add there by hand: …`.
  Writing the list to `config.toml` would replace the imported list whole.
- A change to a site's `unbind` list when `[sites."<host>"] unbind` comes from an imported file:
  `[sites."example.com"] unbind is in ~/dotfiles/vimma/keys.toml; nothing written; change it there
by hand: …`.

A write right after you edit the `import` line, before Vimma has read the files it now names, is
refused with `the files config.toml imports changed since the last read; try again`; the next
check reads them within 2 seconds.

**Importing someone else's file.** An imported file can set anything `config.toml` can, `[mcp]`,
`[agent]`, `[passwords]`, `[updates]` and `[bookmarks] bookmarklets` included. Read a file from
another person's repository before you name it, as you would before pasting it into
`config.toml`. Vimma runs nothing in it, and checks it as it checks `config.toml`.

**Older Vimma versions** skip the `import` line with a warning and apply the rest of
`config.toml`, so settings held only in an imported file do not apply there. While some machines
run a version without imports, keep `[updates] check = false` and other restrictions in
`config.toml` itself.

### Named commands

`[commands]` gives a command line a name of your own, so the same chain can sit on several keys
or modes and be typed by name:

```toml
[commands]
browse = "wsnext | tabrename WS-Browse | tabline"

[modal.normal]
"<C-p>" = ":browse"
```

`:browse` then runs the three commands on the command line, from `ctrl+p`, and as one command of
a longer line (`:tabline | browse`). It completes with `Tab`, with its line beside it, and
shortens as a built-in command does (`:brow`), except that a built-in command's short forms
come first: `:bo` stays `:bookmark` even with a name `bookmine` of yours. Only a name typed in
full, such as one you called `bo`, takes a short form's place; `:bookmark` itself is always
Vimma's.

- **Names** are 1 to 32 characters: a lower-case letter, then lower-case letters, digits and `_`.
- **Vimma's names are taken.** A name that is one of Vimma's commands, their short names
  (`quit`) or an action's name is left out with a warning that says which and asks you to rename
  it, so your file never changes what a built-in command typed in full does. If a newer Vimma
  adds a command or action with your name, only that name stops working: the rest of your file
  applies, and the status bar and `about:vimma` name the one to rename. A key or another name
  of yours that ran it by its full name, or by a short form that only your name had, stops
  working too, with its own warning, rather than start Vimma's command; typed, `:<name>` runs
  Vimma's. A short form that is also Vimma's runs Vimma's command, as on the command line: with
  your own `version`, a key bound to `:ver` now runs `:version`.
- **No arguments.** `:browse x` is the error `:browse takes no argument`.
- **One level.** A line may not run another of your names, so a name can neither loop nor nest;
  the whole line is checked when `config.toml` loads, as a `:` key's line is.
- **16 commands at most.** A name's line, and any line or key that uses names, runs at most 16
  commands in all, a name counting as the commands it runs.
- A reload of `config.toml` replaces the names; a file with a mistake keeps the ones last loaded.

### Search engines

`[search]` sets the default engine and gives engines `@aliases`, in place of Settings → Search:

```toml
[search]
default = "DuckDuckGo"                    # an installed engine's name, or "@alias" of a URL below

[search.aliases]
gh = "https://github.com/search?q=%s"     # a URL with one %s becomes an engine
w = "Wikipedia (en)"                      # an installed engine gets this alias
```

- **Use:** `@gh vimma` in the address bar, `:open` or `:tabnew` searches that engine.
- **Alias keys:** a letter or digit, then up to 31 of `a-z 0-9 . _ -`.
- **URL engines:** `https://` or `http://` with exactly one `%s`; no suggestions are sent.
- **The default wins:** set here, it applies at every start; delete the line to choose in Settings.
- **Removing lines** puts back the engines and aliases you had before.
- **Mistakes:** an unknown engine or a taken alias shows in the status bar; the rest still applies.

## Scripting with vimma-ctl

`vimma-ctl` drives a running Vimma from a shell, a window-manager binding or a test: it sends
keys, reads the state and opens URLs. It is for when you want your browser to be part of your
scripts. It talks to the browser over a local control socket, which
is **off by default**.

1. Turn the socket on: in `about:config`, set `vimma.control.enabled` to `true`. It starts at
   once and writes `vimma-control.json` into your profile directory. Setting it back to `false`
   stops it and deletes the file.
2. Use the `vimma-ctl` that came with Vimma: [Installing](#installing) says where each package
   puts it. `vimma-ctl --version` names the Vimma version it came with. Building it from source
   is for contributors ([CONTRIBUTING.md](../CONTRIBUTING.md#vimma-ctl-from-source)).
3. Use it:

   ```sh
   vimma-ctl state                    # mode, pending keys, workspace, tabs
   vimma-ctl state --json             # as JSON, with the splits and the update check
   vimma-ctl send-keys "ctrl+b ?"     # typed as if on the keyboard: opens the help overlay
   vimma-ctl send-keys esc
   vimma-ctl open https://example.com # a new tab; only http, https, file and about URLs
   vimma-ctl reload-theme             # read the Omarchy theme now (the hook's fallback)
   vimma-ctl mcp                      # an MCP server for an agent tool (Connecting an agent's tool)
   vimma-ctl mcp --tools core         # the same, with the compact tool list for a local model
   ```

   It finds your default profile itself, in `~/.config/vimma/vimma/` on Linux and in
   `~/Library/Application Support/Vimma/` on macOS; pass `--profile DIR` (or set
   `VIMMA_PROFILE`) for another one. In Hyprland: `bind = SUPER, slash, exec, vimma-ctl send-keys "ctrl+b ?"`.

   The socket also starts when only agents are on ([`:mcp on`](#agent-workspace)); that side
   is for agents only, so `vimma-ctl` then says the control socket is off until you set
   `vimma.control.enabled` too (or `:control on <minutes>`). With both on, each `vimma-ctl` run
   asks you first in Vimma ([full control while agents are on](#full-control-while-agents-are-on)).
   An older `vimma-ctl` still works with this Vimma.

   In `vimma-ctl state --json`, a [sleeping tab](#sleeping-tabs) has `"asleep": true`, and
   reading the state does not load it.

`send-keys` presses the keys in the most recently focused Vimma window, exactly as typing them
would: Vimma's bindings, Firefox's shortcuts (`ctrl+t`, `ctrl+q`) and the page all see them. Keys
meant for the page reach it only while that window has focus, as with a real keyboard. With the
help overlay open, plain keys go to the overlay, as when typing; chords that work in every mode
(`ctrl+q`, `ctrl+t`) still run.

A key that opens a dialog over the page, such as `x` on a page with unsaved changes ("Leave
page?"), ends that `send-keys`: it prints `dialog open`, and the keys after it are not pressed.
Answer the dialog with another `send-keys`, as you would by hand
([Answering a dialog](#answering-a-dialog)): `y` or `n` once the dialog's key line shows, or
`enter` or `esc`.

**Security.** Turning the socket on hands **full control of the browser** to whoever has the
token: they can type into any page (including your logged-in sites), open `about:config` and
change any setting, and quit Vimma. `open` loads with the system principal, like a URL given on
the command line, so it can open local files (`file:`) and privileged pages such as
`about:config`; any URL that is not http, https, file or about is refused. Leave the pref off
unless you use it.

What keeps others out:

- The socket listens on `127.0.0.1` only, on a random port. Web pages cannot speak to it (they
  cannot read the token, and an HTTP request is rejected).
- A client must send the token from `vimma-control.json`: 256 random bits, new at every start,
  compared in constant time. The file is readable by you alone (mode 0600), and `vimma-ctl`
  refuses a file anyone else can read. Other users on the machine cannot get it; anything
  running as you can, just as it can already read your profile's cookies and history.
- The browser proves it knows the token first: `vimma-ctl` sends only a random nonce, and sends
  the token only after the browser has answered with an HMAC of that nonce made with the token.
  If Vimma crashed and another program took its old port, that program gets the nonce and
  nothing else: no token and no command (`vimma-ctl` exits 4). It can still make `vimma-ctl`
  wait until its timeout.
- A stale file (Vimma crashed or was killed with `kill -9` or `SIGTERM`) is removed at Vimma's
  next start, whether or not the socket is on. Until then, on Linux, `vimma-ctl` sees that the
  process named in it has exited and says Vimma is not running; if that process number has been
  reused, the handshake above still protects you.

Limits against a local denial of service: at most 8 authenticated connections (the next is told
"busy"); at most 2 connections still authenticating, a new one pushing out the oldest, so idle
connections cannot lock `vimma-ctl` out; 5 s to authenticate; an idle connection closes after
60 s; lines over 1 MiB and clients that stop reading are disconnected. These are limits, not a
defence against an active attack: a program of any local user that connects fast enough keeps
pushing `vimma-ctl` out before it authenticates, and any program running as you can keep the 8
slots busy. Turn the pref off to stop either.

## Updates

Vimma 0.1.2 and later tell you when a newer release is out, on Linux x86_64 and on Macs with
Apple Silicon. Vimma notifies you and shows the command; it does not install the update itself,
except as an AppImage, which replaces its own file, and as a tarball built with Firefox's
updater, which applies the update at its next start (below).

Every 12 hours, and a few seconds after startup when the last successful check is older, Vimma
fetches one small signed file from `updates.vimma.dev` that names the newest release of its
update channel. A check that fails is tried again every hour while Vimma runs. Vimma checks the
file's signature against the keys built into Vimma and refuses anything else: a file signed by
another key, one for another channel or platform, or one older than a file it already accepted.
Except for the AppImage and such a tarball, it installs nothing; it tells you.

- **A newer version:** the status bar's right side shows `⇡ 0.3.1 available`, dim. A release that
  carries a security fix, Firefox's or Vimma's own, shows `⇡ 0.3.1 security: :update` in the error
  colour. The version you are running is never offered: once it is installed, the notice goes at
  the next start.
- **The first time a version is offered**, a message above the status bar says
  `Vimma 0.3.1 is available · :update shows the command` (or `fixes security issues` for a
  security release) for a few seconds. It takes no focus and no keys, and is not shown again
  for that version, even after a restart.
- **A security release also asks**, once per session:
  `Vimma 0.3.1 fixes security issues. Show the update command? (y/N)`. `y` shows the update steps,
  as `:update` does; `n`, Esc or any other key dismisses it until the next start. The question
  waits until you are not typing in a field, are not in link hints, copy mode or element mode,
  and have not pressed a key for a moment, never takes focus, and is not asked in a private
  window. Keys pressed in its first second are ignored, so a
  key you were already typing, or one a page asked you to press, cannot answer it.
- **The AppImage updates itself.** When a newer release is offered, Vimma downloads the new
  AppImage from the project's GitHub release into a hidden file next to yours, checks its size
  and SHA-512 against the signed file, makes it executable and renames it over yours. The Vimma
  you are running carries on; the next start runs the new version. The status bar then shows
  `⇡ 0.3.1 on restart` (`⇡ 0.3.1 security: :restart` in the error colour for a security
  release), and a message says `Vimma 0.3.1 is installed · restart Vimma to use it`. Vimma
  never restarts by itself. Your file keeps its name, so `vimma-0.1.0-x86_64.AppImage` can hold
  0.3.1; `about:vimma` shows the version that runs. If the AppImage's directory is not writable,
  the download does not match, or it fails, your file stays as it was, `about:vimma` says why,
  `:update` shows the manual steps, and the next check tries again. A download that was cut short
  (you closed Vimma, the machine slept, the connection dropped) starts again by itself: at the
  next start, or within the hour while Vimma runs, after Vimma has checked the signed file again
  (not sooner than 10 minutes after its last check). After three failed attempts at one version,
  or a file that did not match, it waits for the 12-hour check instead.
- **The tarball updates itself** once its release was built with Firefox's updater (the release
  lists `vimma-X.Y.Z-linux-x86_64.complete.mar` beside the tarball). Firefox's own updater checks
  the same signed file, downloads the new release's complete update (the `.complete.mar`, from
  the project's GitHub release, without cookies), checks its signature against the update key
  built into Vimma and prepares it. The status bar then shows `⇡ 0.3.1 on restart`
  (`⇡ 0.3.1 security: :restart` in the error colour for a security release), and the next start
  of Vimma installs it. Vimma never restarts by itself. If Vimma cannot write the directory it
  runs from (a tarball unpacked as root into `/opt`, say), it keeps showing the offer, and
  `:update`'s commands say that the directory's owner has to run them.
- **A security update that is installed asks to restart**, once per session:
  `Security update 0.3.1 is ready. Restart now? Tabs come back. (y/N)`, with
  `Private tabs will close.` before `(y/N)` while the private workspace has tabs, and
  `Tabs will not come back.` in place of `Tabs come back.` when they will not (below). `y` restarts
  Vimma at once, as `:restart` does; `n`, Esc or any other key dismisses it, and a session that
  runs on is asked again 24 hours later. It waits and arms as the question above does, and is not
  asked in a private window. This is the AppImage once it has replaced its file, and the tarball
  once its update is ready for the next start.
- **`:restart`** restarts Vimma. Your workspaces, tabs and panes come back, as after any restart;
  the private workspace's tabs do not, so with private tabs open it asks first:
  `Restart Vimma? 2 private tabs will close. (y/N)`. A page that asks before it is left (unsaved
  input) can stop the restart; Vimma then says `restart cancelled`. The AppImage starts its own
  file again, so a replaced AppImage restarts into the new version: Vimma quits, and a small
  `/bin/sh` script waits for it to exit and starts the AppImage on the same profile, without the
  command-line arguments the old one had. Because that restart is a quit, an AppImage set to
  clear history when it closes (Settings, Privacy & Security) brings no tab back, and
  `:restart` asks `Restart Vimma? Tabs will not come back. (y/N)` first. `:restart` has no
  default key; bind the `restart` action in [config.toml](#configtoml) if you want one.
- **`:update`** checks at once. When a newer version exists it opens `about:vimma` at its
  Updates section, with the exact commands for how you installed Vimma; otherwise it says
  `Vimma 0.1.0 is up to date`, or why the check failed.
- **`:whatsnew`** opens `about:vimma-whatsnew`, the notes of the newest 20 releases, in a tab of
  the current workspace, or selects that tab when it is open. The notes are part of Vimma, so
  reading them sends no request and works offline. The releases since you last opened the page
  come first, under one heading such as `Since 0.1.31` (the first time, the running release
  comes first, under `This version`). Each release shows its date, the Firefox version it is
  built on, the changes written for users, then its `Added`, `Changed` and `Fixed` lists, and
  says on its heading when it fixes security issues. `j`, `k` and the other scroll keys move the
  page, link hints follow its links to the project's releases and issues on GitHub, and the key
  that closes a tab closes it. Run in the agent workspace, it opens the page in the workspace
  you came from; in a private window the page groups nothing and records nothing.
- **After an update**, the first start of the new version opens the same page once, as the last
  tab of the workspace you are in, and selects it; your other tabs keep their order. Closing it
  straight away (`x` in normal mode) returns to the tab you were on. If the page is
  already open there, that tab is selected instead, and when the first-run setup is the tab in
  front, the page opens behind it without taking the selection. It opens only when the releases
  since the one you last ran have changes written for users, never on a new profile, and never
  in a build run from its source tree. It waits, and opens when that ends, while no Vimma window
  is in front, while the window in front is a private window or a popup, shows the agent
  workspace, or has a page in full screen. Once opened, it does not open again for that version.
  To stop it, set `release_notes = false` under `[updates]` in [config.toml](#configtoml), as the
  first line of the page says; `:whatsnew` keeps working whatever it says.
  A file that still sets `whats_new`, the older name of the key, keeps working too, with a
  warning that names `release_notes`.
- **The commands, by install:** each download fails on an HTTP error and goes over https only,
  and is checked against the SHA-512 the signed file gives for it (`sha512sum -c`) before
  anything is installed or replaced, so a file changed on the release page stops the command.

  | Installed with           | `:update` shows                                                                                                                                                                                                                                                                                                  |
  | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | The release's `PKGBUILD` | `mkdir -p ~/.cache/vimma-build && cd ~/.cache/vimma-build && curl -fLO https://github.com/vimma-browser/vimma/releases/latest/download/PKGBUILD && makepkg -si`                                                                                                                                                  |
  | AUR `vimma-bin`          | `yay -Syu vimma-bin` (or your AUR helper's equivalent); no such package exists yet ([Arch Linux](#arch-linux))                                                                                                                                                                                                   |
  | `.deb`                   | download `vimma_X.Y.Z_amd64.deb`, check it, then `sudo apt install ./vimma_X.Y.Z_amd64.deb`; one line points at [the repository](#package-repositories)                                                                                                                                                          |
  | `.rpm`                   | download `vimma-X.Y.Z-1.x86_64.rpm`, check it, then `sudo dnf install` it (Fedora), or download Vimma's package key, check it against the SHA-256 built into Vimma, import it with `sudo rpm --import` and `sudo zypper install` the file (openSUSE); one line points at [the repository](#package-repositories) |
  | A package repository     | `sudo apt update && sudo apt upgrade`, `sudo dnf upgrade vimma`, `sudo zypper up vimma` or `sudo pacman -Syu` (on Omarchy, `omarchy update`)                                                                                                                                                                     |
  | Tarball                  | nothing when it updates itself (above); otherwise quit Vimma, download the tarball, check it, then `tar -xJf` it into the install's parent directory                                                                                                                                                             |
  | AppImage                 | nothing: it replaces its own file (above); if it cannot, download the new AppImage next to yours, check it, and rename it over yours                                                                                                                                                                             |
  | Nix                      | `nix profile upgrade vimma`, or update the flake input or channel that provides Vimma and rebuild; then quit Vimma and start it again, since `:restart` keeps the version already running ([NixOS and Nix](#nixos-and-nix))                                                                                      |
  | Homebrew (macOS)         | `brew upgrade --cask vimma`                                                                                                                                                                                                                                                                                      |
  | `.dmg` (macOS)           | no command: quit Vimma, download the new `.dmg` from the release page and drag Vimma over the copy in Applications; macOS asks again on [the first open](#macos)                                                                                                                                                 |
  | A build from source      | nothing: source builds never check (pull and rebuild)                                                                                                                                                                                                                                                            |

  A `.deb` or `.rpm` installed from [Vimma's repository](#package-repositories) is the same
  file as the release's, so `:update` tells them apart by the repository's own setup file (`/etc/apt/sources.list.d/vimma.sources`
  for a `.deb`; `/etc/yum.repos.d/vimma.repo` or `/etc/zypp/repos.d/vimma.repo` for an `.rpm`):
  it checks only whether the file exists, never reads it, and shows the command of each
  package manager set up for that package's format.

- **What a check sends:** a GET for
  `https://updates.vimma.dev/updates/browser/<target>/<channel>/update.xml`, where the target is
  `Linux_x86_64-gcc3` or, on a Mac, `Darwin_aarch64-gcc3`, with no
  cookies, no referrer, an empty `Accept-Language` and no cache, and follows no redirect. It names
  your platform and update channel and nothing else: no Vimma version, build, language or
  identifier, so every install on a channel asks for the same
  file. The host sees your IP address and the time.
- **Problems:** a host that does not answer (you are offline, or no release is published yet) is
  not shown in the status bar; `about:vimma` has the reason. A file that answers but fails the
  checks three times in a row shows `updates: check failed`, and one that is older than 45 days
  (7 for nightly builds) shows `updates: no news for N days`.
- **Off:** `[updates] check = false` in [config.toml](#configtoml), or `vimma.update.enabled` =
  `false` in `about:config`, stops every request, the message and the question. The status bar
  then shows a dim `updates: off` for a few seconds after startup, once per session, and hides
  it; `about:vimma` says checks are off at any time. A `config.toml` with errors keeps
  updates working: its `check` setting still applies, so a value only a newer Vimma knows never
  stops you from updating to that version. When Vimma cannot tell whether the file turns checks
  off (it is not valid TOML, it cannot be read, `check` is not `true` or `false`, or a key in
  `[updates]` or a table name is misspelt, such as `chekc` or `[update]`) and runs on its
  defaults, update checks wait until it is fixed, in case it means `check = false`; `:update`
  still checks when you ask, unless `vimma.update.enabled` is `false`. When a config is already
  in force, such a file never turns checks on: a `check = false` you saved earlier, even in a
  file with errors, still holds.

**Vimma 0.1.6 on a Mac** shows the update notice, but its `:update` shows the Linux tarball command,
which does not apply to a Mac: do not run it. Update with `brew upgrade --cask vimma`, or install
the new `.dmg` over the old one ([macOS](#macos)). Later versions show the right steps.

**Coming from 0.1.1?** Vimma 0.1.1 has no signing key built in, so it refuses every update file
and never shows a notice. Update it once by hand, the way you installed it: the commands are in
the table above and in [Installing](#installing). From 0.1.2 on, the status bar tells you.

## Privacy defaults

Vimma starts quieter than Firefox: no studies, no sponsored content and no telemetry uploads.
None of this is locked; each default can be changed back in `about:config` (search for the
name, then toggle or edit it).

| Off in Vimma                                        | Turn it back on                                                                                                                                                                                       |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Normandy studies and rollouts                       | `app.normandy.enabled` = `true`, `app.normandy.api_url` = `https://normandy.cdn.mozilla.net/api/v1`                                                                                                   |
| Nimbus studies and rollouts                         | `app.shield.optoutstudies.enabled`, `nimbus.rollouts.enabled` = `true` (studies also need `datareporting.healthreport.uploadEnabled`)                                                                 |
| Sponsored stories and shortcuts on the new tab page | `browser.newtabpage.activity-stream.showSponsored`, `…system.showSponsored`, `…showSponsoredTopSites`, `browser.topsites.contile.enabled`; stories: `…feeds.section.topstories` (or New Tab settings) |
| Sponsored address-bar suggestions                   | Settings: search for "sponsors" and tick "Suggestions from sponsors"                                                                                                                                  |
| Feature and add-on recommendations                  | `browser.newtabpage.activity-stream.asrouter.providers.cfr`: change `"enabled":false` to `true` in its JSON value; then `…asrouter.userprefs.cfr.addons`, `…cfr.features` = `true`                    |
| Mozilla promos (VPN, Relay, Pin, mobile)            | `browser.vpn_promo.enabled`, `browser.promo.relay.enabled`, `browser.promo.pin.enabled`, `browser.preferences.moreFromMozilla`                                                                        |
| Firefox's AI chatbot and link preview               | `browser.ml.chat.enabled`, `browser.ml.linkPreview.enabled`, `browser.preferences.aiControls` = `true`; the chatbot's sidebar tool: add `aichat` to `sidebar.main.tools`                              |
| Firefox Relay email masks in login forms            | Settings → Privacy & Security → Passwords: tick the Firefox Relay box (`signon.firefoxRelay.feature` = `available`)                                                                                   |
| The "make Vimma your default browser" prompt        | `browser.shell.checkDefaultBrowser` = `true` (the prompt is off; [Making Vimma your default browser](#making-vimma-your-default-browser) sets the default either way)                                 |
| Firefox's onboarding messages                       | `browser.newtabpage.activity-stream.asrouter.providers.onboarding`: change `"enabled":false` to `true` in its JSON value                                                                              |
| Crash reporter                                      | Not built in: Vimma sends nothing. Your system may keep its own local record ([Reporting a crash](#reporting-a-crash)). Opt-in reporting to Vimma's own server is planned.                            |
| Page titles in a private window's title             | `privacy.exposeContentTitleInWindow.pbm` = `true` (Vimma's default is `false`: the window manager, its bar and screen sharing see only `Vimma Private Browsing`)                                      |
| Telemetry upload                                    | Not built in (no official telemetry). The data-collection switches in Settings are off to match.                                                                                                      |

Kept as in Firefox: Remote Settings (CRLite certificate revocation, intermediate certificates),
the add-on blocklist, Firefox Sync, add-ons from addons.mozilla.org and their updates, and
Google Safe Browsing (see below). Firefox's app updater is built into release builds, where the tarball
uses it, and its address is `updates.vimma.dev`, not Mozilla's update server; system add-on
updates are off. Vimma's own [update check](#updates) asks `updates.vimma.dev` only. The one request Vimma still sends to
Mozilla's update server is for the OpenH264 and Widevine plugins, which video calls and DRM video
need.

Sites see the user agent of the Firefox release Vimma is built on, with no Vimma token, and
add-ons see Firefox's version number (`runtime.getBrowserInfo()`), under the browser name
`Vimma`. The
About dialog shows Vimma's own version; `vimma --version` and the start page show it with the
Firefox release it is built on, for example `Vimma X.Y.Z · Firefox N`.

### Saved passwords

Vimma saves and fills passwords as Firefox does: "Save password?" after you log in, and the
saved login filled into the site's form the next time. Two keys in `config.toml` choose how
much of that you want, so the choice travels with your dotfiles:

```toml
[passwords]
save = true            # false: never offer to save, fill or list a saved login
fill_on_load = true    # false: a saved login fills only when you pick it in the field's list
```

- **`save`** is Firefox's `signon.rememberSignons`. With `save = false` Vimma never offers to
  save a password, and it also stops filling and listing the logins it already has, imported
  ones included: Firefox's one switch covers all three. Nothing is deleted. The saved logins
  stay in `about:logins`, where you can export them (`…` menu → Export Passwords) or remove
  them, and they fill again when you turn `save` back on.
- **`fill_on_load`** is Firefox's `signon.autofillForms`. With the default, `true`, a saved login
  is written into its form as soon as the page shows it, before you touch it, and any script on
  that page, the site's own or one injected into it, can read the password from the field. With
  `fill_on_load = false` nothing is written until you ask: focusing the username field opens
  the list of saved logins (in the password field, press `Down`), and the one you pick (`Down`,
  then `Enter`) fills. Firefox fills on load only on secure pages (`https:`, plus `localhost`
  and addresses on your local network), and only with a login saved for that exact address.

Both keys apply within two seconds of saving `config.toml` (at once with `:source`), in every
window and workspace, without a restart. Removing a key brings back Firefox's
behaviour. A change made in Settings → Passwords and autofill ("Ask to save passwords", "Save and
autofill usernames and passwords") or in `about:config` wins over `config.toml`, and so does a
value that Firefox Sync brings from another device (both settings sync with "Settings" ticked),
an enterprise policy, or an add-on that controls password saving and sets it differently. To
hand the choice back to the file, reset the pref in `about:config`. Vimma remembers the values in
force and sets them again as it starts, before any page loads, and a `config.toml` with a
mistake keeps them as they were.

**What protects the saved passwords.** They are stored in your Vimma profile folder, encrypted
in `logins.db` with a key kept in `key4.db`. Without a primary password that key opens with no
password, so any program running as you, or anyone with a copy of the profile folder, can read
every saved password. On Linux, `about:logins` also shows, copies and exports them without
asking for a password, because Firefox has no system password prompt there. Set a primary password
in Settings → Passwords and autofill → Set primary password: Vimma then asks for it,
once per session, before it uses a saved login, and `about:logins` asks for it before it shows
one.
Saved passwords are shared by every workspace ([limits](limits.md#workspaces-by-design)).

**Vimma's saved passwords or a password manager extension.** A password manager extension such
as Bitwarden, Proton Pass or KeePassXC-Browser (from addons.mozilla.org) keeps its vault locked
behind its own password, syncs it to other browsers and devices, and does not depend on the
profile's `key4.db`. In exchange it needs permission to read and change every site you visit,
since it draws its fill menu inside the page. If you keep your passwords in such a manager, set
`save = false` so that Vimma stores none of its own and does not offer to save them twice. If
you keep them in Vimma, set a primary password, and consider `fill_on_load = false`. The
first-run setup asks both questions in its Essentials chapter (`:setup`, then `1`): its password
manager step installs one of these add-ons, and its saved passwords step writes `save` and offers
the primary password dialog ([First-run setup](#first-run-setup)).

#### The login key

`gl` in normal mode, or `ctrl+b s` in any mode, fills the login form of the page from the
password manager you use, whether that is Firefox's saved logins or a password manager add-on.
`ctrl+b s` works with the caret already in the login field, where `gl` would be typed as text.
`:login` does the same. Both keys are `login_fill`, which you can remap in `config.toml` like
any other Vim- or tmux-style key.

- **Firefox's saved logins.** The key puts the caret in the page's login field and opens
  Firefox's list of the logins saved for the site, with the first one selected. `Enter` fills
  it, `Down` / `Up` or `ctrl+n` / `ctrl+p` pick another, and `Esc` closes the list. Nothing is
  written into the page before your `Enter`, so you see which login fills. On a page that is not
  secure, the list starts with Firefox's warning row and nothing is selected. With no login
  field on the page, no saved login for the site, or `save = false`, the key says so and
  changes nothing.
- **A password manager add-on.** The key runs the manager's own fill command, as its own
  shortcut would, or, for a manager without one, opens its popup with the caret in it, ready to
  search for a login. What happens with several logins for the site or a locked vault is the
  manager's own behaviour (table below).
- **A manager's list under the field.** When the manager has already drawn its list of logins
  under the focused field, the key puts a hint label on each login of that list instead, and
  the caret stays in the field. Type a label to fill that login, or press `Esc` to take the
  labels away and leave the list as it was.

```toml
[passwords]
manager = "auto"       # "browser", a manager such as "bitwarden", or an add-on id
fill_command = ""      # the add-on's command the key runs; empty: the known one, or its popup
```

- **`manager = "auto"`** uses the one enabled manager add-on of the table below, and Firefox's
  saved logins when none is enabled. With two or more enabled it fills nothing and says
  `several password managers: set [passwords] manager in config.toml`. `"browser"` always uses
  Firefox's saved logins; a name from the table, or the id of any installed add-on
  (`about:support` lists it under Add-ons), uses that add-on.
- **`fill_command`** names the command the key runs, for an add-on given by its id or instead
  of the table's ([every add-on's commands](#every-add-ons-commands) lists them). Empty means the
  table's command, or the popup. A command the add-on no longer declares opens its popup and
  says so.
- A manager add-on that is disabled, or not allowed in private windows while you are in one,
  fills nothing and says how to change that (`x` or `P` in `ctrl+b e`).

| `manager`       | Add-on            | The key runs     | What it does                                                                                                                                                                                                 |
| --------------- | ----------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `"bitwarden"`   | Bitwarden         | its fill command | Fills the login most recently used on the site, and each further press the next one. Locked or signed out, it opens its own unlock window and fills once you unlock.                                         |
| `"keepassxc"`   | KeePassXC-Browser | its fill command | Fills the one login for the site; with several, its list opens under the username field (`Down`, `Enter`). The first use on a site asks in the KeePassXC window; while the database is locked nothing fills. |
| `"1password"`   | 1Password         | its popup        | Opens its popup with the caret in it; pick a login there.                                                                                                                                                    |
| `"proton-pass"` | Proton Pass       | its popup        | Opens its popup; with its list of logins open under the field, the key labels that list instead.                                                                                                             |
| `"lastpass"`    | LastPass          | its popup        | Opens its popup.                                                                                                                                                                                             |
| `"nordpass"`    | NordPass          | its popup        | Opens its popup.                                                                                                                                                                                             |
| `"dashlane"`    | Dashlane          | its popup        | Opens its popup.                                                                                                                                                                                             |
| `"keeper"`      | Keeper            | its popup        | Opens its popup.                                                                                                                                                                                             |

Signed out, some managers close their popup at once or open a sign-in tab of their own: sign in
from the add-on's own button first. Agents never press the login key, and while you fill a login
in an agent tab, agents wait ([What Vimma protects](#what-vimma-protects-and-what-it-does-not)).

### Safe Browsing

Google Safe Browsing is on by default, as in Firefox: Vimma downloads Google's lists of phishing,
malware and unwanted-software sites and warns before you open one. Your browsing stays local:
only when an address matches the local list does Vimma send Google a short hash prefix of it to
confirm.

Firefox's extra download checks (Google's lists of bad and known-good downloads, and its file
reputation service) are open only to Mozilla's own key, so Vimma does not use them: the "Block
dangerous downloads" box adds nothing beyond the site lists
([limits.md](limits.md#privacy-security-and-services)).

To turn Safe Browsing off: Settings → Privacy & Security → untick "Block dangerous
and deceptive content". In `about:config` that is `browser.safebrowsing.phishing.enabled` and
`browser.safebrowsing.malware.enabled` = `false`.

A Vimma you build yourself has Safe Browsing only if you build it with a Google API key
([runbook](runbook/)). Without one it fetches no lists, and Settings shows the protection off.

Whether or not you use Safe Browsing, [uBlock Origin](https://ublockorigin.com/) from
addons.mozilla.org adds a second line of protection: in its dashboard → Filter lists, keep "uBlock filters
– Badware risks" on and tick the lists under "Malware protection, security" (Online Malicious URL
Blocklist, Phishing URL Blocklist). They block known malware and phishing sites without asking
any server about the pages you visit.

## Firefox behaviour Vimma changes

Vimma changes these Firefox defaults for workspaces; each one can be changed back in
`about:config`:

- **Closing the last tab never lets Firefox close the window** (`browser.tabs.closeWindowWithLastTab`
  = `false`), because Firefox counts only the shown workspace's tabs and its close would leave
  every other workspace's tabs out of the next session. What Vimma's close keys do at a window's
  last tab is `[tabs] close_last` ([Closing the last tab](#closing-the-last-tab)); a page's own
  `window.close()`, an agent's close, Firefox's `ctrl+w` given back with `[firefox] enable` and
  the tab context menu open a new tab in the workspace, as before.
- **No preloaded new tab page** (`browser.newtab.preload` = `false`): Firefox only uses it for
  tabs without a container, and every Vimma tab is in one.
- **Restart restores your session**: tabs, workspaces, pane layouts and scroll positions come
  back (`browser.startup.page` = `3`; Firefox's default `1` opens the home page).
- **Firefox Sync leaves two settings alone**: `browser.startup.page` and
  `privacy.userContext.enabled` (turning containers off deletes every workspace's data).
- **A download opens no downloads panel.** The status bar's `↓` shows it and `ctrl+b d` lists
  it ([Downloads](#downloads)), so the panel no longer brings the hidden toolbar over the page,
  and a PDF that a site serves as a download opens in the PDF viewer with focus in its tab. A
  download Firefox refuses as it starts still opens the panel, as its warning; one blocked after
  it finished downloading shows as `↓ blocked` in red. The toolbar's downloads button
  and its panel still work (`browser.download.alwaysOpenPanel` = `false`, and
  `browser.download.panel.shown` = `true` so that a profile's first download behaves as every
  later one).
- **Fewer Mozilla promotions in menus and panels.** The account button's panel does not promote
  Mozilla Monitor, the app menu has no sign-in promo with Firefox's mascot, and `about:addons` has
  no Recommendations pane or recommended add-ons; Firefox Sync and installs from
  addons.mozilla.org work as in Firefox
  (`identity.fxaccounts.toolbar.pxiToolbarEnabled.monitorEnabled` = `true`,
  `identity.fxaccounts.toolbar.appMenuSignInPromo.dismissed` = `false`,
  `extensions.getAddons.showPane` and `extensions.htmlaboutaddons.recommendations.enabled` =
  `true` bring them back).
- **No import promo in the History sidebar or Tab Overview.** Firefox asks a profile less than 8
  days old to import history from another browser; Vimma does not, and
  [Moving over from Firefox or Chrome](#moving-over-from-firefox-or-chrome) says how to import
  (`browser.tabs.firefox-view.importHistory.dismissed` = `false` brings the promo back on such a
  profile, without Firefox's mascot and in the theme's colours).
- **Help → Share Ideas opens Vimma's GitHub discussions** (`app.feedback.baseURL`), and a
  backup's download link points at Vimma's releases.
- **Help links open vimma.dev.** Settings' "Learn more" links, its "Vimma support" button and
  Help → Get Help open `https://vimma.dev/support/…`. Topics Vimma documents open its own pages;
  any other topic forwards you to the same article on Mozilla's support site, which still applies
  to the Firefox underneath. The link carries the Firefox version, your OS and your language, as
  Firefox's links do (`app.support.baseURL`; Firefox's value is
  `https://support.mozilla.org/1/firefox/%VERSION%/%OS%/%LOCALE%/`). Settings > Account and sync's links to
  Firefox for Android and iOS still open Mozilla's download pages, since those apps sync with
  Vimma.
- **No Mozilla entry points in the menus.** The page, link and tab menus have no Send to
  Device, Tools has no Tab Overview (Firefox View), the Help menu (in the menu bar and in the app
  menu) has no Switching to a New Device or Report Broken Site, and customize mode offers no Send
  to Device or Tab Overview button. Help keeps Get Help, Share Ideas and Report Deceptive Site,
  the account button stays, and Firefox Sync, sign-in included, works from Settings > Account and sync as in
  Firefox. These are hidden by Vimma's style sheet, not by a pref.
- **Settings shows only what works in Vimma, in Vimma's style.** Settings hides Labs, the
  data collection group (Vimma uploads no telemetry, so its switches changed nothing), the
  extension and feature recommendation switches (those recommendations are off), and the Share
  Ideas link to Mozilla's idea board. It also hides the controls for what Vimma does its own way:
  Firefox themes (Vimma's theme colours the window; `:theme` picks dark or light), the horizontal
  or vertical tabs layout, tab groups and tab previews (Vimma shows no tab strip), Firefox's
  `ctrl+tab` order (`ctrl+tab` is Vimma's next tab, unless `[firefox] enable` gives it back), the
  `about:keyboard` links (every key, the prefix and the leader can be remapped in
  [config.toml](#configtoml)), "Search for text when you start typing" (in normal mode it would
  open the find bar on any key Vimma does not bind; `/` searches) and the Use Container Tabs
  switch (workspaces are containers, and turning it off would turn them off). Their preferences
  keep their values in `about:config`; "Search for text when you start typing", if you turned it
  on before, is `accessibility.typeaheadfind` there. While Vimma's start page opens in new
  tabs, Home also hides the Start Page content group that set up Firefox Home; set
  `vimma.startpage.newtab` to false in `about:config` and it comes back with Firefox Home.
  Settings has square corners and the theme's font, as the status bar and the pickers do, and
  so do the dialogs it opens (Change Primary Password, the exceptions lists, Fonts, Connection
  Settings and the others), their controls (Website appearance's choices, the checkboxes and
  an open drop-down list included) and the prompts a page opens. It keeps Firefox Sync, the Vimma support
  link and the About section.
- **Firefox's features keep their place under plain names.** Settings, menus and the address bar
  say Address Bar Suggestions, Start Page, Tab Overview, Labs, Translations and Screenshots where
  Firefox says Firefox Suggest, Firefox Home, Firefox View, Firefox Labs, Firefox Translations and
  Firefox Screenshots. Mozilla's own products, such as Relay, Monitor and Mozilla VPN, keep their
  names.
- **No Firefox logo or mascot.** Settings' About Vimma section and the sidebar show Vimma's mark
  in the theme's colours, the account group in Settings > Account and sync a plain account icon, and the
  pages and panels that showed Firefox's Kit mascot (the account panel, `about:addons`,
  `about:restartrequired`, the sidebar's empty lists, and `about:logins` with no saved passwords)
  show no picture. Error pages, such as "Server Not Found", show their text without Firefox's fox
  (`browser.netError.illustration.enabled` = `true` brings the picture's place back, empty).
- **The About dialog names no Mozilla terms.** It drops Mozilla's donate and get-involved
  paragraph and the links to Mozilla's Terms of Use and Privacy Notice, which govern Firefox
  rather than Vimma; the licensing information link stays. Hidden by Vimma's style sheet.
- **Firefox's start pages open Vimma's.** Typing `about:home`, `about:newtab` or `about:welcome`
  opens Vimma's start page, as a new tab does. Set `vimma.startpage.newtab` to false in
  `about:config` and they open Firefox's pages again. `about:firefoxview` (Tab Overview) opens as
  in Firefox.
- **The link panel and the account panel follow your theme.** The link address shown at the
  window's foot when you point at a link, and the account panel's sign-in box, take the theme's
  colours instead of the system's light grey and Firefox's purple.
- **Vimma names Firefox where it is built on it, and does not claim Mozilla's work.** The About
  dialog and `about:vimma` say "Built on Firefox by Mozilla". Messages about Mozilla's services
  name neither: an extension is "Not allowed on this site" (Mozilla's list of restricted sites),
  the remove dialog offers "Report this extension" (the report goes to addons.mozilla.org), and
  `about:processes` lists "Privileged sites". Network error pages say "Vimma can't establish a
  connection", as the rest of the error page does.

## Accessibility

Vimma's own parts (the status bar, the `ctrl+b ?` overlay, the pickers, the side and bookmarks
panels, the command line, prompts and notices, the start page and `about:vimma`) work with a
screen reader on top of Firefox's own accessibility support. On Linux that is Orca.

- **What each part says.** The overlay and the pickers are dialogs, their lists listboxes, and
  the bookmarks a tree with levels and open or closed folders; `j`/`k` move the focused row, so
  the screen reader reads each one as you move. Once you mark a tab in the side panel, its rows
  read as checked or not checked, and the count (`2 marked`) is said as it changes. The command
  line is a combobox with its completions, and an error in it is read at once. A `y/N` question
  is an alert dialog that reads the question; a rename prompt reads what it asks for.
- **Focus.** Each overlay, picker, panel and prompt takes focus when it opens and gives it back
  where it was when it closes (to the page you switched to, if you picked a tab).
- **What it announces, and what not.** The status bar is a status bar: your screen reader's
  "read status bar" command reads the mode, tab, title and URL, or move to it as a status
  element. It never announces titles or URLs as they change. It says the mode when it
  changes into normal, insert, visual, hint or resize mode; help, command and panel mode are
  said by the dialog, line or list that takes focus. "Pattern not found" is said once after a
  search. Notices are read politely; errors (a blocked URL, an add-on or bookmark that failed)
  are read at once. The same notice twice in a row is read once.
- **Link hints** are labels drawn over the page, hidden from screen readers; hint mode is
  announced. On a page with a screen reader, its own link navigation may serve better.
- **Contrast.** All text Vimma draws reaches WCAG AA (4.5:1) in both variants of the built-in
  Vimma palette and in Omarchy's dark and light themes: secondary and coloured
  text is darkened or lightened just enough on the theme's backgrounds, so a theme keeps its
  colours where they already read. A `[theme.colors]` foreground you set yourself is used as is,
  with a warning in `about:vimma` when it falls short. Focus rings, and the border of the
  focused pane in a split, reach 3:1 against the chrome around them.
- **Motion.** Nothing in Vimma's own UI animates, so there is nothing for
  `prefers-reduced-motion` to turn off.
- **Every key is remappable** for motor needs: the prefix, the leader and any binding, including
  one-key bindings that avoid chords and the `ctrl+b` prefix altogether. See
  [Every key is yours](#every-key-is-yours) and [config.toml](#configtoml).

## FAQ and troubleshooting

**Vimma says the profile was used by a newer version and refuses to start.** Profiles remember
the version that last used them, and a build refuses a profile that a newer build has used, as
Firefox does. Give each build its own `--profile`, or start with `--allow-downgrade` if you
accept the risk.

**Does Safe Browsing protect me?** Yes, in builds made with a Google API key, where it is on by
default (see [Safe Browsing](#safe-browsing)). A build without a key fetches no phishing or
malware lists; Settings then shows "Block dangerous and deceptive content" unticked, and ticking
it does not help. Mozilla's tracking-protection lists update either way.

**Does Vimma update itself?** The AppImage and the tarball do: the AppImage replaces its own
file, and a tarball whose release lists `vimma-X.Y.Z-linux-x86_64.complete.mar` installs the
update at its next start ([Updates](#updates)). The `.deb`, the `.rpm`, the Arch package and
macOS only notify: from 0.1.2 on, the status bar tells you when a release is out and
`:update` shows the command for your install ([Installing](#installing)). Vimma 0.1.1 shows no
notice: update it once by hand. Every update is checked against a file signed with Vimma's own
key from `updates.vimma.dev`; Vimma never asks Mozilla's update server (`aus5.mozilla.org`) for a
Firefox build.

**I want the tab strip back.** Set `vimma.ui.tabstrip.hidden` to `false` in `about:config`.

**The Browser Toolbox (`ctrl+alt+shift+i`) does nothing, and the Browser Console has no input
line.** Vimma ships Firefox's release defaults for the developer tools: the page's own tools work,
but the tools that run code with the browser's full privileges are off. Code typed there can read
every file, cookie and password the browser can, so a page that asks you to paste something into
the console is a scam. To turn them on deliberately, set `devtools.chrome.enabled` and
`devtools.debugger.remote-enabled` to `true` in `about:config`. When you are done, set them back
to `false` and reset `devtools.selfxss.count` (its reset button in `about:config`): opening a
console while they are on turns the paste warning off for good. The Browser Toolbox still asks
before it connects. A build started with `npm start` has them on.

**"List all tabs" is missing.** Firefox shows it only when the tab strip is visible. Show the
strip, or move the "List all tabs" button to the toolbar in customize mode, or use Vimma's
[tab search](#tab-search-and-tab-rename) (`ctrl+b g`).

**I don't see window controls.** On tiling window managers such as Hyprland there are none, as in
Firefox. On GNOME or KDE with client-side decorations they move to the navigation bar.

**Did `ctrl+b` stop opening bookmarks?** Yes, it is Vimma's prefix. `ctrl+b shift+b`
opens Vimma's [bookmarks panel](#bookmarks), and `ctrl+b a` bookmarks the page.
Firefox's Library (`ctrl+shift+o`) still works for the rest.

**A binding says "not implemented yet".** The message is for a binding whose command does not
exist; every default binding has one. The overlay dims such a binding too.

**Does a playing video keep the screen awake?** Yes, while the video's window is visible. On
Linux, Vimma asks the Wayland compositor directly (its idle-inhibit protocol) instead of
Firefox's D-Bus route, which on Hyprland (Omarchy) reports success without stopping the
screensaver. On Hyprland, `hyprctl -j clients | jq '.[] | select(.class|test("vimma")) |
.inhibitingIdle'` prints `true` while it holds. A `MOZ_WAKE_LOCK_TYPE` you export yourself wins
over Vimma's choice.

**Where are crash reports?** Vimma sends nothing anywhere; your system keeps its own record. On
Linux with systemd-coredump, `coredumpctl list | grep vimma` lists them; on macOS, they are in
`~/Library/Logs/DiagnosticReports/`. [Reporting a crash](#reporting-a-crash) says what to send
and how to get a backtrace without sharing private data.

### Reporting a crash

A crash report with a backtrace lets a crash be found and fixed without guessing. Vimma collects
none itself, so this section shows how to take one from your system and what to send with it.

**What happens on a crash.** Vimma is built without Firefox's crash reporter, so no crash report
is written or sent, to Mozilla or to Vimma: Vimma itself sends nothing. A crashed tab shows
Firefox's "Gah. Your tab just crashed." page with a button to restore it, and no report to
send. Your system may keep its own record of the crash: on Linux a core dump (through systemd-coredump
on Arch, Fedora and most other distributions; Debian and Ubuntu need it installed, below), on
macOS a crash report in `~/Library/Logs/DiagnosticReports/`. Some systems
have their own crash tool (Fedora's ABRT, Ubuntu's apport) that may offer to send a report to
the distribution; that follows the tool's own settings. On macOS, crash reports go to Apple only
when "Share Mac Analytics" is on (System Settings → Privacy & Security → Analytics &
Improvements).

**Keep private data out.** A core dump is a copy of the crashed process's memory: it can hold
the pages you had open, form contents, passwords and cookies. Never attach a core file, a
profile folder or a whole crash file (an `.ips` report, or apport's `.crash` file, which holds a
whole core dump) to a public issue; share only the backtrace text, and read
it before you post it. Remove your user name, host name and anything else you would not publish.
systemd-coredump deletes its cores after a few days; to delete one sooner, `coredumpctl info`
shows its file under `Storage:`. If a web page can make Vimma crash at will, the crash may be a
security bug: report it privately as
[SECURITY.md](https://github.com/vimma-browser/vimma/blob/main/SECURITY.md) describes (Vimma's
private advisory form, or Mozilla's process for a flaw in Firefox itself), not in a public issue.

**What to send.** Open a [bug report](https://github.com/vimma-browser/vimma/issues/new/choose)
(`:bug` does, with the version filled in) with:

- the version: the line `:version` shows and `enter` copies (if Vimma no longer
  starts, the line `vimma --version` prints, `Vimma X.Y.Z · Firefox N`);
- how you installed Vimma (`.deb`, `.rpm`, AppImage, tarball, Arch package, `.dmg` or
  Homebrew, or built from source);
- your system: the Linux distribution and desktop or window manager, or the macOS version;
- what you were doing, and whether it happens again on the same page or with the same keys;
- the backtrace, or at least the crash's signature: the signal or exception and the top few
  frames of the crashed thread (below);
- if the crash may depend on your setup (config, theme, workspaces), the redacted report that
  `:bug` copies ([about:vimma](#aboutvimma)). It has no addresses or page titles, but read it
  before you paste it.

**Linux: a backtrace from systemd-coredump.** Every Vimma process runs Vimma's own binary, but a
tab's process is named `Web Content` or `Isolated Web Co`, so `coredumpctl list vimma` shows only
crashes of the main process. List them all by the binary's path instead. On Debian and Ubuntu,
install systemd-coredump first (`sudo apt install systemd-coredump`) and make the crash happen
again:

```sh
coredumpctl list | grep vimma           # every crash of a Vimma process, newest last
coredumpctl info PID                    # PID from that list: the signal and a stack trace
```

From `coredumpctl info`, copy the `Signal:` line and the `Stack trace of thread` block whose
number matches the `TID:` line (the thread that crashed). Leave out the rest of the header: it
shows your user name, host name, machine ID and the full command line. A `Signal:` line with
`si_code: SI_USER` means another process sent the signal (often Vimma ending a tab that hung), not
a crash of the tab's own. Release builds carry no debug symbols, and Vimma does not publish any
yet, so frames inside Vimma show only as `libxul.so + 0x…`: the signal, the library names and
the steps to reproduce help most. For a fuller backtrace, open the core in gdb:

```sh
coredumpctl debug PID                   # starts gdb on the core
(gdb) bt -frame-arguments none                  # the crashed thread
(gdb) thread apply all bt -frame-arguments none # every thread, when asked for it
```

If your distribution runs a debuginfod server (Arch, Fedora, openSUSE and Ubuntu do, and set
`DEBUGINFOD_URLS` for you), gdb offers to download symbols for system libraries such as glib or
Mesa: answer `y`. Keep `-frame-arguments none` and never use `bt full`: without them gdb prints
the values of arguments and local variables, which can include page text and file paths. If
`coredumpctl` is missing or lists nothing, your system handles crashes
another way: `cat /proc/sys/kernel/core_pattern` names the program that receives them.

**macOS: the crash report.** macOS writes a report for each crash to
`~/Library/Logs/DiagnosticReports/`: `vimma-<date>.ips` for the main process, and
`plugin-container-<date>.ips` for a tab's process. The file itself is JSON: open it in Console
(double-click the file, or Applications → Utilities → Console, then Crash Reports), and from
that view copy the header lines (Process, Version, OS Version, Exception Type, Termination
Reason) and the backtrace of the thread marked `Crashed`.
Paths in the report can contain your user name: remove it before posting.

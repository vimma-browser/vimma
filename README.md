<p align="center">
  <img src="docs/assets/vimma-social.png" alt="Vimma, Vim and Tmux inspired: a keyboard-first browser for people who live in the terminal. vimma.dev, for Linux and macOS." width="800">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MPL--2.0-123532?labelColor=071011" alt="MPL-2.0 licence" /></a>
  <a href="https://github.com/vimma-browser/vimma/stargazers"><img src="https://img.shields.io/github/stars/vimma-browser/vimma?labelColor=071011&color=123532&logo=github" alt="GitHub stars" /></a>
  <a href="https://github.com/vimma-browser/vimma/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/vimma-browser/vimma/ci.yml?branch=main&label=ci&labelColor=071011&color=123532" alt="CI status on main" /></a>
  <a href="surfer.json"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fvimma-browser%2Fvimma%2Fmain%2Fsurfer.json&query=%24.version.version&label=firefox&labelColor=071011&color=123532&logo=firefoxbrowser" alt="Firefox version Vimma is built on" /></a>
  <a href="https://github.com/vimma-browser/vimma/releases/latest"><img src="https://img.shields.io/github/v/release/vimma-browser/vimma?label=release&labelColor=071011&color=2cf5d2" alt="Latest release" /></a>
  <a href="https://github.com/vimma-browser/vimma/releases"><img src="https://img.shields.io/github/downloads/vimma-browser/vimma/total?labelColor=071011&color=123532" alt="Total downloads" /></a>
</p>

# Vimma

**A keyboard-first browser for people who live in the terminal.** You already have the muscle
memory; Vimma puts it to work on the web. Bare keys drive the page, `ctrl+b` drives tabs, panes
and workspaces, and your hands never leave the keyboard.

The docs, every key and the install page are at **[vimma.dev](https://vimma.dev)**.

- **Vim on the page:** `j`/`k` to scroll, `f` for link hints, `/` to find, `:` for commands, and
  `Esc` to get back to normal mode, from the address bar too. Copy a paragraph, list item or
  code block in three keys: `F`, its label, then `y` (or `v` to adjust it first).
- **Logins from the keyboard:** `gl`, or `ctrl+b s` with the caret already in the field, fills
  the page's login from Firefox's saved logins or from your password manager add-on (Bitwarden,
  KeePassXC-Browser, 1Password, Proton Pass and others).
- **PDFs with the same keys:** Vimma's keys work in PDFs too, plus `J`/`K` and `12G` by page,
  zoom and fit, the outline on `Tab`, marks and presentation mode in Firefox's own PDF viewer,
  with the page count in the status bar.
- **tmux-style keys for the window:** `ctrl+b`, tmux's default prefix, then `c` for a new tab,
  `n` / `p` for the next and previous, `v` or `-` to split, `w` to switch workspace. A workspace
  keeps several splits, one shown at a time, and `]s` steps between them. If your fingers know
  tmux, most of the prefix keys will feel familiar.
- **Every key is yours:** every binding, the prefix and the leader can be remapped in
  `config.toml`, Firefox's own keys too: every Firefox shortcut is a Vimma binding with
  Firefox's meaning, listed in `ctrl+b ?`, and `:firefox <id>` runs any other Firefox command.
- **AI agents, kept apart:** Claude Code, Codex, opencode and Copilot reach Vimma through MCP
  (`vimma-ctl mcp`), only in an agent workspace with its own cookies. An agent asks you first,
  and one answer (`a`) lets it work through its task until it quits. There it reads pages (an
  overview first, then the part it needs), opens them, scrolls, searches and follows links with
  Vimma's own keys, clicks buttons and fills forms by hint label (never a password or payment
  card field), sees a page as a screenshot, reads its errors, and shows you a page when it wants
  you to look. Sending a form with text or personal details is a checkpoint, asked under any
  grant, and the question shows what the form sends. An agent never pays: at a payment step it
  stops and the tab is left for you, with the site and the total the page states; so it does at
  a form that holds your password, card number, one-time code or file. A form button you answer with `a always here` sends up to 50 more times
  without asking, until the grant ends.
- **An agent of its own:** `ctrl+b i` opens a chat window where you write a task and watch every
  step, with a local model (Ollama, LM Studio, llama.cpp), a hosted one by API key, or the
  Claude Code, Codex or Gemini CLI you already have, on its own login and plan. It works only in
  the agent workspace, through the same tools and checkpoints as an MCP agent. A checkpoint
  waits for your answer however long you take, and a notice says when a task ends or asks.
  Several conversations run at once, each on its own tabs and logins, and they are kept,
  encrypted, without the page text they read; one key saves a conversation or a reply as a
  Markdown file.
- **APIs for agents:** an agent calls a service's API instead of working through its pages, with
  only the fields it needs. Add a service with `:api add` and the address of its OpenAPI
  description (JSON), or try one an agent proposes before you keep it. Vimma holds the token,
  and a change through the API asks you, unless you allowed more writes like it on an earlier
  question.
- **Recorded site APIs:** for a site that publishes no API, such as a grocery shop,
  `:api record` records the shapes of the requests its own pages make while you use it in the
  agent workspace, and of their values only the few the site sends every time. An agent can
  also ask to record, and only your `y` starts it. An agent proposes the few operations a
  weekly task needs, one key keeps them, and later tasks call them with the sign-in you made
  on the site, each change asked. Requests that read as ordering or paying are left out, and
  `:api export` writes a recording as an OpenAPI document.

## Install

Vimma runs on Linux x86_64 and on macOS 15 or later with Apple Silicon. On Linux, Vimma's signed
package repository lets the system's own upgrade command update Vimma with everything else.

**Arch Linux:**

1. Set up the repository:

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

Step 3 has no `-y` or `-u`, so it never makes a partial upgrade. From then on, your usual system
update upgrades Vimma too.

Without the repository, build the same `vimma-bin` package from the release's `PKGBUILD`; run it
again for each new release:

```sh
mkdir -p ~/.cache/vimma-build && cd ~/.cache/vimma-build && curl -fLO https://github.com/vimma-browser/vimma/releases/latest/download/PKGBUILD && makepkg -si
```

**macOS, with Homebrew:** install from Vimma's own tap; `brew upgrade --cask vimma` updates it.

```sh
brew install --cask vimma-browser/tap/vimma
```

Releases are signed with Vimma's Developer ID and notarised by Apple, so Vimma opens like any
other app. Without Homebrew, open `vimma-X.Y.Z-macos-aarch64.dmg` and drag Vimma to Applications.
For release 0.1.10 or earlier, or a CI test build, which are not notarised, the
guide's [macOS](docs/guide.md#macos) section has the steps to open it the first time.

**NixOS and Nix:** install from Vimma's flake, or add `github:vimma-browser/nix` as a flake input
of your configuration; `nix profile upgrade vimma` updates a profile install. Quit Vimma and start
it again after an update. The guide's [NixOS and Nix](docs/guide.md#nixos-and-nix) section has
every route.

```sh
nix profile add github:vimma-browser/nix#vimma
```

**Debian, Ubuntu, Fedora, openSUSE and other distributions:** the commands for each, and for
the AppImage, tarball, `.deb` and `.rpm` downloads, are at
[vimma.dev/install](https://vimma.dev/install/) and in the guide's
[Installing](docs/guide.md#installing) section. The status bar says when a new release is out,
and `:update` shows the command for your install ([Updates](docs/guide.md#updates)).

## Why

The browser is the one daily tool that ignores Vim and tmux habits. Vimma brings them to a Firefox
base you can trust: sites and add-ons work as they do in Firefox, with quieter privacy defaults.
Each workspace is a container of its own, so work logins stay out of personal ones, and the
window can follow your desktop theme. [See everything it does](docs/guide.md#features-at-a-glance).

## The name

_Vimma_ is Finnish for a burst of eager, focused energy, as in _työvimma_, a spell of work where
the hours slip by. It also happens to start with _Vim_.

## Status

Alpha, with regular releases for Linux x86_64 and macOS on Apple Silicon. Each
[release](https://github.com/vimma-browser/vimma/releases) has a tarball, an AppImage, a `.deb`,
an `.rpm` for Fedora and openSUSE, an Arch Linux `PKGBUILD`, and a macOS `.dmg` that also
installs as a Homebrew cask ([Install](#install)); signed apt, dnf, zypper and pacman
repositories carry every release, and a Nix flake installs it on NixOS. Each carries `vimma-ctl`, the client for
scripts and agents, so it updates with the browser ([where it is](docs/guide.md#installing)); you
can also [build Vimma from source](CONTRIBUTING.md#build-and-run).

Vimma checks a signed update file every 12 hours and shows a newer release in the status bar. The
AppImage and the tarball install the update themselves, once it matches what Vimma's own key
signed, and run it from the next start; a repository install updates with the system, and the
other packages show the command to run
([Updates](docs/guide.md#updates)). Vimma's chat window runs Claude Code, Codex and Gemini CLI on
their own login ([quick start](docs/guide.md#using-an-agent-cli-in-the-chat-window)). What does
not work yet is in [limits.md](docs/limits.md).

Roadmap: <https://github.com/orgs/vimma-browser/projects/1>

Chat with other users on [Discord](https://discord.gg/6rVqBXGjuD). Report bugs and request features
in [GitHub issues](https://github.com/vimma-browser/vimma/issues/new/choose), and security problems
privately as [SECURITY.md](SECURITY.md) describes.

AI coding agents working on this repository follow [AGENTS.md](AGENTS.md); contributors read
[CONTRIBUTING.md](CONTRIBUTING.md) before opening issues or pull requests.
<!-- process-wording: points coding agents at their rules file -->

## Licence

[MPL-2.0](LICENSE), like Firefox; the vendored [smol-toml](https://github.com/squirrelchat/smol-toml) parser is BSD-3-Clause ([ADR-012](docs/adr/012-toml-parser-smol-toml.md)).

## Acknowledgements

[Vim](https://www.vim.org/) and [tmux](https://github.com/tmux/tmux), the models; [Firefox](https://www.mozilla.org/firefox/), underneath; [Surfer](https://github.com/zen-browser/surfer) and [Zen Browser](https://zen-browser.app/), the toolchain; [Herdr](https://herdr.dev/), the `[keys]` syntax; [Omarchy](https://omarchy.org/), the themes; [Tridactyl](https://github.com/tridactyl/tridactyl) and [Vimium](https://github.com/philc/vimium), prior art.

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

**A keyboard-first browser for people who live in the terminal.** Vimma brings Vim and tmux habits
to a Firefox base:

- bare keys drive the page;
- the `ctrl+b` prefix drives tabs, splits and workspaces;
- sites and add-ons work as they do in Firefox.

Every key, the prefix and the leader can be remapped in `config.toml`.

The docs, every key and the install page are at **[vimma.dev](https://vimma.dev)**.

## Features

Keys:

- **[Vim-style keys on the page](docs/guide.md#the-two-layers):** `j`/`k` to scroll,
  [`f` for link hints](docs/guide.md#link-hints), `/` to find, `:` for commands, `Esc` back to
  normal mode.
- **[tmux-style keys for the window](docs/guide.md#keys):** `ctrl+b` then `c` for a new tab,
  `n`/`p` to move, `v` or `-` to split, `w` to switch workspace.
- **[Every key is yours](docs/guide.md#every-key-is-yours):** remap any binding, Firefox's own
  shortcuts included.
- **[Copying in three keys](docs/guide.md#copying-a-paragraph-element-focus):** `F`, a label,
  then `y` copies a paragraph, list item or code block.
- **[Logins from the keyboard](docs/guide.md#the-login-key):** `gl` fills a login from Firefox
  or your password manager add-on.
- **[PDFs with the same keys](docs/guide.md#pdf-viewer)** in Firefox's own viewer.

The browser around them:

- **[Workspaces](docs/guide.md#workspaces):** each one a container of its own, so work logins
  stay out of personal ones.
- **[Quieter privacy defaults](docs/guide.md#privacy-defaults)** than stock Firefox.
- **[Your desktop's colours](docs/guide.md#colours-and-themes):** the window can follow your
  Omarchy theme.

Agents and scripts:

- **[AI agents, kept apart](docs/guide.md#agent-workspace):** Claude Code, Codex and other agents
  work through MCP only in an agent workspace with its own cookies. They ask before sending a
  form with your details, and an agent never pays.
- **[An agent of its own](docs/guide.md#vimmas-own-agent):** `ctrl+b i` opens a chat window for a
  local model, a hosted one, or the agent CLI you already have.
- **[APIs for agents](docs/guide.md#apis-for-agents):** an agent calls a service's API instead of
  clicking through its pages, or [one Vimma recorded](docs/guide.md#recording-a-sites-api) from
  your own use of a site.
- **[Scriptable](docs/guide.md#scripting-with-vimma-ctl)** with `vimma-ctl`, shipped with Vimma.

[Everything it does](docs/guide.md#features-at-a-glance) is in the guide.

## Install

Vimma runs on Linux x86_64 and on macOS 15 or later with Apple Silicon.

**Arch Linux and Omarchy:** set up Vimma's signed repository, update the system as usual
(`sudo pacman -Syu`, or `omarchy update`), then install. Your usual system update upgrades Vimma
from then on.

```sh
curl -fsSL https://updates.vimma.dev/vimma-packages.asc | sudo pacman-key --add - \
  && sudo pacman-key --lsign-key 110649CB2BC11400828DD0D497FD3D2B24AD4390 \
  && { grep -q '^\[vimma\]' /etc/pacman.conf || printf '\n[vimma]\nSigLevel = Required\nServer = https://updates.vimma.dev/arch/$arch\n' | sudo tee -a /etc/pacman.conf >/dev/null; }
sudo pacman -Syu   # on Omarchy: omarchy update
sudo pacman -S --needed vimma-bin
```

Without the repository, the release's `PKGBUILD` builds the same package; run it again for each
release:

```sh
mkdir -p ~/.cache/vimma-build && cd ~/.cache/vimma-build && curl -fLO https://github.com/vimma-browser/vimma/releases/latest/download/PKGBUILD && makepkg -si
```

**macOS, with Homebrew:** `brew upgrade --cask vimma` updates it.

```sh
brew install --cask vimma-browser/tap/vimma
```

**Debian, Ubuntu, Fedora, openSUSE, NixOS and others:** the commands for each, and the AppImage,
tarball, `.deb`, `.rpm` and `.dmg` downloads, are in the guide's
[Installing](docs/guide.md#installing) section and at [vimma.dev/install](https://vimma.dev/install/).

## Status

Alpha, with regular [releases](https://github.com/vimma-browser/vimma/releases) for Linux and
macOS.

- **New releases:** the status bar says when one is out ([Updates](docs/guide.md#updates)).
- **What does not work yet:** [limits.md](docs/limits.md).
- **What comes next:** the [roadmap](https://github.com/orgs/vimma-browser/projects/1).

## Community

- **Chat:** [Discord](https://discord.gg/6rVqBXGjuD).
- **Bugs and feature requests:**
  [GitHub issues](https://github.com/vimma-browser/vimma/issues/new/choose).
- **Security problems:** privately, as [SECURITY.md](SECURITY.md) describes.
- **Contributing:** read [CONTRIBUTING.md](CONTRIBUTING.md); coding agents follow
  [AGENTS.md](AGENTS.md).
  <!-- process-wording: points coding agents at their rules file -->

## Licence and thanks

[MPL-2.0](LICENSE), like Firefox; the vendored [smol-toml](https://github.com/squirrelchat/smol-toml)
parser is BSD-3-Clause ([ADR-012](docs/adr/012-toml-parser-smol-toml.md)).

Thanks to:

- [Vim](https://www.vim.org/) and [tmux](https://github.com/tmux/tmux), the models;
- [Firefox](https://www.mozilla.org/firefox/), underneath;
- [Surfer](https://github.com/zen-browser/surfer) and [Zen Browser](https://zen-browser.app/),
  the toolchain;
- [Herdr](https://herdr.dev/), the `[keys]` syntax;
- [Omarchy](https://omarchy.org/), the themes;
- [Tridactyl](https://github.com/tridactyl/tridactyl) and [Vimium](https://github.com/philc/vimium),
  prior art.

_Vimma_ is Finnish for a burst of eager, focused energy. It also happens to start with _Vim_.

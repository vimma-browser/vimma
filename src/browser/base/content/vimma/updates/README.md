# `vimma/updates/`

Vimma's update check and the AppImage's self-update (`VimmaUpdates.sys.mjs`): it fetches the
signed manifest from `updates.vimma.dev`, checks it against the pinned keys in vimma-core, and
says when a newer version is out. `WhatsNew.sys.mts` keeps what the release notes after an update
need: the feature pref that holds back the message, the seen version as the session found it,
`[updates] whats_new`, the session's decision whether to say once that Vimma is a new version,
and the notes the build carries (`whats-new.json`), for that message, `:whatsnew` and its page.

**Entry points:** `VimmaUpdates`, started by `vimma.js`; the host shows its notices
(`host/update-ui.mts`).

**May import (layer 1, [ADR-026](../../../../../../docs/adr/026-module-layering.md)):** `core/` only.

**Security:** a security-sensitive module;
[docs/security/16-update-check.md](../../../../../../docs/security/16-update-check.md) section 16 is
its contract.

**Read more:** [Updates and release](../../../../../../docs/architecture/updates-and-release.md),
[m6a-updater](../../../../../../docs/specs/m6a-updater.md), [whats-new](../../../../../../docs/specs/whats-new.md).

# `vimma/about/`

`about:vimma`: the current mode, the last keys and what they did, config errors, versions, the
patch count, the control socket and MCP state, and a redacted bug report.
`AboutVimma.sys.mts` registers the page and gathers its data; `about.mts` and `about.html` are
the page. The last key events come from `host/key-log.mjs`, which the host writes.

`about:vimma-whatsnew`, the release notes the build carries: `AboutWhatsNew.sys.mts` registers it
while `vimma.feature.whatsNew` is on, and `whats-new.mts` with `whats-new.html` is the page, which
reads `updates/WhatsNew.sys.mts` and sets every line as text.

**Entry points:** `AboutVimma.register()` and `AboutWhatsNew.init()`, called by `vimma.js`.

**May import (layer 6, [ADR-026](../../../../../../docs/adr/026-module-layering.md)):** every folder below it,
since it reports on all of them. Not `setup/`, `start/` or `omarchy/` (same layer).

**Read more:** [m5-about-vimma](../../../../../../docs/specs/m5-about-vimma.md),
[whats-new](../../../../../../docs/specs/whats-new.md).

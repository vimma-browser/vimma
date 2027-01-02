# `vimma/about/`

`about:vimma`: the current mode, the last keys and what they did, config errors, versions, the
patch count, the control socket and MCP state, and a redacted bug report.
`AboutVimma.sys.mts` gathers its data; `about.mts` and `about.html` are the page. The last key events come from `host/key-log.mts`, which the host writes.

`about:vimma-whatsnew`, the release notes the build carries: `whats-new.mts` with `whats-new.html`
is the page, which reads `updates/WhatsNew.sys.mts` and sets every line as text.

`about:vimma-guide`, the guide the build carries, one section at a time or its contents
(`:help <words>`, `:guide`): `guide.mts` with `guide.html` is the page, which reads
`services/GuideDocs.sys.mts` and draws the guide's Markdown with core's parser, each string as
text. It exists only while `vimma.feature.agent_help` is on.

`about-pages.sys.mts` registers these three pages, `about:vimma-tutor` and `about:vimma-setup` by
their addresses alone, and imports none of their modules, so that it can run before the window's
first paint: each page loads its own module, and `:bug` loads `AboutVimma.sys.mts` through its
`reportNow`.

**Entry points:** `AboutPages.register()`, called by `vimma.js`, and `AboutPages.reportNow`, which
`vimma.js` hands the host for `:bug`.

**May import (layer 6, [ADR-026](../../../../../../docs/adr/026-module-layering.md)):** every folder below it,
since it reports on all of them. Not `setup/`, `start/` or `omarchy/` (same layer).

**Read more:** [m5-about-vimma](../../../../../../docs/specs/m5-about-vimma.md),
[whats-new](../../../../../../docs/specs/whats-new.md),
[agent-help](../../../../../../docs/specs/agent-help.md).

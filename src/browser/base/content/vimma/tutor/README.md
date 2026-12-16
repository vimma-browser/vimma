# `vimma/tutor/`

`about:vimma-tutor`, the tutorial `:tutor` opens: lessons that teach the keys by having the user
press them, each step marked done when its result is there. `Tutor.sys.mts` registers the page
while `vimma.feature.tutor` is on, hands it the lesson `:tutor` asks for, reads the keymap in
force and keeps the progress prefs; `tutor.mts` and `tutor.html` are the page, drawn from core's
lesson table (`core/tutor.mjs`). The command itself is `host/tutor-ops.mts`, which reaches the
page through an observer topic, not an import.

The page only observes: it adds no key listener, imports no host operation and runs no action
([security](../../../../../../docs/security/06-chrome-ui-rendering.md), C6).

**Entry points:** `Tutor.init()`, called by `vimma.js`.

**May import (layer 6, [ADR-026](../../../../../../docs/adr/026-module-layering.md)):** every folder below it;
today only `core/`, `ui/theme-host.mts` and `config/ConfigHost.sys.mts` (the keymap in force), a
list `tools/security/test/chrome-source.test.ts` holds it to. Not `about/`, `setup/`, `start/` or
`omarchy/` (same layer).

**Read more:** [tutor](../../../../../../docs/specs/tutor.md).

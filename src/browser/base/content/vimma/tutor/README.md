# `vimma/tutor/`

`about:vimma-tutor`, the tutorial `:tutor` opens: lessons that teach the keys by having the user
press them, each step marked done when its result is there, then three lessons to read, the last
of which links to the guide. `Tutor.sys.mts`, which loads with the page, hands it the lesson
`:tutor` asks for, reads the keymap in
force, the tab's mode and where the window's focus is, whether the key list is open and filtered,
the ids of the tabs its tab line shows and of the split the tutorial is in, the window's
workspaces by id, with the shown one's name, and which of its two panels is open (read-only), and
keeps the progress prefs;
`tutor.mts` and `tutor.html` are the page, drawn from core's lesson table (`core/tutor.mjs`); the
page reads its own scroll position, address fragment, selection and practice fields. The
command itself is `host/tutor-ops.mts`, which leaves the lesson asked for in `core/tutor.mjs`
until the page takes it and reaches a drawn page through an observer topic, not an import. `about/about-pages.sys.mts`
registers the page.

The page only observes: it adds no key listener, imports no host operation, runs no action and
never reads or writes the clipboard
([security](../../../../../../docs/security/06-chrome-ui-rendering.md), C6).

**Entry points:** the page (`tutor.mts`), which imports `Tutor.sys.mts`.

**May import (layer 6, [ADR-026](../../../../../../docs/adr/026-module-layering.md)):** every folder below it;
today only `core/`, `ui/theme-host.mts`, `config/ConfigHost.sys.mts` (the keymap in force) and
`host/VimmaHost.sys.mts` (only `socketStatus` and `onStateChange`, the mode as the control
socket's `state` reads it, `keyList`, the key list's two flags, `splitOf`, the split by ids, and
`workspaceList`, the workspaces by id and the shown one's name, and `panels`, the side panel's and
the bookmarks panel's two flags), a list `tools/security/test/chrome-source.test.ts` holds it to. Not
`about/`, `setup/`, `start/` or `omarchy/` (same layer).

**Read more:** [tutor](../../../../../../docs/specs/tutor.md).

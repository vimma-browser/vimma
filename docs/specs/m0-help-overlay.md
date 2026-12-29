# Spec: m0-help-overlay

Status: implemented · Milestone: M0 · Area: UI (`src/browser/base/content/vimma/ui/`)

## User story

As a user, `ctrl+b ?` shows every binding over whatever is on screen, including `about:preferences`
and the PDF viewer; I can type `/` to filter and `Esc` to close.

## Scope

- Host wires `createDispatcher(compileKeymap())` into the keydown handler from m0-key-capture:
  `action` and `pending` and `cancel` call `preventDefault()` + `stopPropagation()`; `pass` does nothing.
  `flush()` runs on a `timeoutMs` timer only while `ambiguous()` (ADR-009; a bare prefix never
  times out); `replay: true` re-dispatches the same chord.
- `ui/help-overlay.mjs` + `browser/themes/shared/vimma/help-overlay.css`: a chrome-level panel
  (not in content) rendering `bindingTable(keymap)` grouped by `group`; overrides marked `*`.
- Mode `help` while open: `/` focuses a filter input (`filterBindings`), `Esc`/`q` closes.
- `help.show` while open closes it (toggle).

## Tests (write first)

- `browser_vimma_help_overlay.js`:
  - Given `about:preferences`, when `ctrl+b` `?`, then the overlay is visible and lists `new_tab`.
  - Given a PDF open in pdf.js, when `ctrl+b` `?`, then the overlay is visible.
  - Given the overlay is open, when `/` `rename`, then only rows matching "rename" are shown.
  - Given the overlay is open, when `Esc`, then it is hidden and focus returns to where it was.
  - Given content focused, when `ctrl+b` `?`, then the page receives no keydown for either key.
- Core already covers row content (`help.test.mjs` snapshot).

## Out of scope

Which-key strip (M2), styling beyond legible defaults (M5 theme tokens).

## Settled (2026-10-09, from the engine tree)

- **Base mode is `insert` until M1.** There is no content actor yet to report focus in editable
  elements, so outside the overlay the host dispatches every key as `insert`: only global chords
  (prefix sequences, ctrl/alt/meta bindings) are ours. Dispatching as `normal` would swallow `j`,
  `g` and digits typed into pages, the URL bar and about:preferences (and break m0-key-capture's
  "page still receives `j`"). Mode is `help` while the overlay is open. **Replaced** by
  [m1-actor-insert-scroll](m1-actor-insert-scroll.md): pages are `normal` unless a text field
  has focus; chrome focus (URL bar) is still `insert`.
- **Actions the host cannot run yet are left to Firefox when they are a single key**
  (`esc` → `mode.normal`, `ctrl+i`, `ctrl+u`), so M0 does not regress Esc or those shortcuts.
  Inside a sequence they are consumed: `ctrl+b <anything>` never leaks the second key. The
  runnable set is `RUNNERS` in `VimmaHost.sys.mjs` (`help.show` toggles, `help.close`,
  `help.filter`). `replay` runs the action, then re-dispatches the key, whose result decides
  whether it is consumed. A pending sequence is also reset on `TabSelect`.
- **Filter typing:** while the filter input has focus and nothing is pending, plain keys (no
  ctrl/alt/meta, not `esc`) bypass the dispatcher and go to the input, so `q` and `/` can be typed.
  `esc` from the filter closes the overlay (one press), as does `esc`/`q` outside it.
- **Overlay is an `html:dialog` opened with `showModal()`**, appended to the chrome document's
  body (same mechanism as `#window-modal-dialog` in browser.js): top layer above remote content,
  about:preferences and pdf.js, page inert while open. `dialog.close()` returns focus to the
  element focused before `showModal()` (verified for a remote `<browser>` and for the
  about:preferences search box), so the overlay keeps no focus bookkeeping of its own.
- **No new upstream patch.** Our `jar.mn` registers `ui/help-overlay.mjs` and the stylesheet with
  a topsrcdir path (`(/browser/themes/shared/vimma/help-overlay.css)` → `chrome://browser/skin/
vimma/help-overlay.css`); the overlay loads it with `windowUtils.loadSheetUsingURIString`
  (author sheet) on first open.
- **PDF test fixture:** `tests/browser/file_vimma_test.pdf` is a hand-written one-page PDF (no
  third-party licence); pdf.js tests' own fixtures are not installed when only our manifest runs.
- **Hardening:**
  - A bare prefix no longer times out: the timer is armed only when `dispatcher.ambiguous()`
    (new core API, ADR-009). `ctrl+b`, a pause, `?` still opens help.
  - Help mode is modal for keys too: every key that reaches the dispatcher while the overlay is
    open is consumed, handled or not (`ctrl+w` no longer closes the tab underneath). The filter
    input still gets plain keys. As a fallback, `TabSelect` closes the overlay and focuses the
    newly selected browser (a script closing the tab underneath).
  - `VimmaHost.uninit` removes the `<dialog>`; the stylesheet is loaded once per window.
  - `dialog.focus()` after `showModal()` stays: without it `showModal()` focuses the filter input,
    so `q` and `/` would be typed into it.
  - **Revisit in M1:** "an unrunnable single-key action passes through" is an M0 stopgap. Once
    `normal` mode and the content actor are real, decide per action whether it is consumed.
    Revisited in [m1-actor-insert-scroll](m1-actor-insert-scroll.md) (Settled): unbound keys
    pass; the first key of a sequence with nothing runnable under it passes too (`ctrl+w`).
  - (Since changed: the keys help mode leaves unbound scroll the rows, `j` and `k` a line,
    `ctrl+d`, `ctrl+u` and `space` a page, `gg` (or `g`) and `G` the ends, with the arrow, page,
    `Home` and `End` keys, from the same table as `:mcp request`'s view (`ui/scroll-keys.mts`),
    because a list longer than the window could otherwise be read only through the filter,
    #2517; docs/guide.md, the bindings overlay rows.)

## Looking a key up

(Since changed: the filter reads its text as a key as well as words, because a substring filter
could not answer "what is `p` bound to": `p` matched every row with a p in its name or
description, and the rows stay in their groups, so the one row bound to `p` was lost among
them.)

1. When the filter text is also a key or key sequence in the notation the overlay shows or
   config.toml takes (`p`, `gg`, `ctrl+b c`, `prefix+c`, `<C-d>`, `space n`, `<leader>n`), the
   rows bound to exactly that key move to a section of their own above the groups, headed
   `Bound to <key>`, set off by the theme's focus colour, and showing only the bindings that
   matched. The rows that merely contain the text follow in their groups. Moving the rows,
   rather than marking them in place, puts the answer where the eye starts, whatever group it
   belongs to.
2. The key match is case-sensitive (`P` is `shift+p`, another key), while the text match stays
   case-insensitive, because the key is what the user typed to look up.
3. A filter that starts with `key:` lists only the rows bound to the key, in every mode, and no
   other row. `key:` because a word with a colon reads as a search field's qualifier (`site:`)
   and no key is written that way, while a one-character mark such as `'` is itself a key (the
   PDF viewer's marks), so `'p` would be ambiguous.
4. A binding limited to one mode keeps its mode tag in the section (`v [visual]`,
   `gg [panel]`); a binding without a tag is the keymap's general one, as everywhere else in
   the overlay.
5. A single word that names one key (`tab`, `esc`, `home`, `f1`) counts as a key only after
   `key:`, because as plain text it is far more often the word: `/tab` lists the tab actions,
   `key:tab` the rows bound to the Tab key. `key:` alone, while the key is still to be typed,
   hides no row.
6. Text that is no key in that notation (`<nope>`) finds no key rows; under `key:` it finds
   nothing, and the overlay's empty line says so.

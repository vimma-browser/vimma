# Spec: tab-line-mouse

Status: implemented · Area: core (`packages/vimma-core/src/config/config.mjs`,
`packages/vimma-core/src/config/defaults.mjs`, `packages/vimma-core/src/ui/tabline.mjs`), chrome
(`ui/tabline.mjs`, `host/VimmaHost.sys.mjs`, `host/window-state.mjs`,
`config/ConfigHost.sys.mjs`), `src/browser/themes/shared/vimma/tabline.css`, `docs/guide.md`,
`docs/security/06-chrome-ui-rendering.md`, `docs/security/13-page-modes.md` · Upstream patches:
none · ADR: none

Issue: [#1808](https://github.com/vimma-browser/vimma/issues/1808)

Builds on [tab-line](tab-line.md), which is implemented and frozen: this spec changes its
behaviour 12 and decision 17 (the line does nothing on a click), and only while the new option is
on. It uses the close rules of [close-last-tab](close-last-tab.md) and
[close-active-tab](close-active-tab.md) as they are.

## Summary

A new option in `config.toml`, `[ui] tabline_mouse`, lets the pointer use the tab line: one click
on a tab's entry switches to that tab, and a double click closes it. The option is off by
default, and with it off the line is exactly what it is today, a picture of the tabs that does
nothing on a click. With it on, the line still never takes focus or a key, and it looks the same.
It is for the moments when a hand is already on the mouse, and for people who come from a tabbed
browser and reach for the tab they see.

## Problem

Vimma's tab line lists the tabs at the top of the window, where a tabbed browser has its tab
strip, and it does nothing on a click ([tab-line](tab-line.md), behaviour 12).

- A reader who is scrolling or selecting with the mouse sees the tab they want and has to move a
  hand back to the keyboard for `gb`, `alt+4` or `4gt`.
- Someone new to Vimma clicks the entry, as in every other browser, and nothing happens. Nothing
  on screen says why.
- Closing a tab that is in view has no pointer path either: it takes `x` on the keyboard.

The keys stay the way to work in Vimma, so the answer is an option, not a new default.

## Behaviour

A _press_ is the primary mouse button going down, unless another button is named: the line acts
then, not when the button comes up (decision 5), so a click is a press and a double click is a
double press. An _entry_ is one tab's part of the line: its number, its marks and its name
([tab-line](tab-line.md), behaviour 5).

1. `[ui] tabline_mouse = true` in `config.toml` turns the pointer on for the tab line, in every
   window. Left out, or `false`, it is off. A value that is not a boolean is a config error:
   the status bar shows the file, the line and a message such as
   `ui.tabline_mouse: expected a boolean, got a string`, and the config in force stays, as for
   any other bad line.
2. With the option off, the line **must** behave as it does today: a press, a double press, a
   press of any other button, a drag and the wheel over it do nothing, and the line has no
   pointer handler.
3. A change of the key applies without a restart, in every window, when `config.toml` is next
   read: at the poll (within 2 s) or on `:source`.
4. With the option on, a press on a tab's entry switches to that tab, as typing its `gb` label
   does. A press on the current tab's entry switches nothing.
5. A double press on a tab's entry closes that tab: the first press is behaviour 4, and the
   second closes the tab, as `x` on that tab's row in the side panel does. A double press on the
   current tab's entry closes it.
6. The second press of a double press closes a tab only when it lands on the entry of the tab
   the first press landed on, and that tab is the window's current tab. Otherwise the second
   press **must** do nothing: it closes no tab and switches to none.
7. A third and any later press of the same multi-click **must** do nothing, so a triple press
   closes one tab and touches no other.
8. While the pointer is over the line, a press that switches to a tab in view **must not** move
   the entries: only the current-tab block moves. This matters when the line does not show every
   tab ([tab-line](tab-line.md), behaviour 7), where a switch otherwise slides the entries
   around the new current tab. The line fits itself again when the pointer leaves it, when a tab
   opens, closes or moves, or when the entries it kept no longer fit.
9. A press anywhere else on the line does nothing: on the `‹n` and `n›` marks of hidden tabs and
   on the empty part after the last entry. A press of the secondary or the middle button, the
   wheel over the line and a drag that starts on it do nothing, and no menu opens.
10. No press moves focus to the line. After a press that switches, focus and mode are what they
    are after the same switch by key (`alt+4`, `4gt`). After a press that switches nothing,
    focus, the caret of a text field and the mode **must** be what they were.
11. A press acts while the window is in normal, insert, visual or element mode. While one of
    Vimma's own surfaces or modes holds the keyboard (the help overlay, a picker, the command
    line, the side panel, resize mode, a PDF's outline, and labels on screen from `f`, `gh` or
    `gb`), a press on the line does nothing, and that surface stays as it is.
12. A close by double press follows every rule of a close by key: `[tabs] close_last` for the
    window's last tab, the pane that takes over when the tab was shown in a split, the page's
    "leave this page?" question, and the list of closed tabs, so `ctrl+shift+t` reopens it. A
    pinned tab is not closed; the notice says `pinned tab: unpin it to close it`.
13. The line looks the same with the option on: no close button, no highlight under the
    pointer, no tooltip, and the pointer keeps its arrow shape.
14. Where the line is not drawn there is nothing to press: under `tabline = "off"`, under
    `"auto"` with one tab, in a page's own full screen, in customize mode and with the toolbox
    hidden in browser full screen. When a double press closes one of two tabs under `"auto"`,
    the line hides as it does after the same close by key.
15. A private window and the agent workspace behave the same: the line lists that window's or
    workspace's own tabs, and a press acts on the tab whose entry it lands on.
16. For a screen reader the line is unchanged: it gets no new role, and after a press that
    switches, the status bar's live region says the tab's place ("tab 4 of 6"), as after `gb`.

## Research

Vimma's code is `main` at the time of writing. Firefox is the 161.0 source in `engine/`
(`surfer.json`); its paths below are relative to `engine/`. The Firefox facts were read from the
source and not run, except where a test is named. Nothing here was checked on macOS, with a
touch screen, or against a window manager that raises a window on a press.

### Vimma

- **The line's elements.** `ui/tabline.mjs` builds `<div id="vimma-tabline">` in
  `#navigator-toolbox`, before `#nav-bar`. `draw` makes one
  `<span class="vimma-tabline-tab" data-number="N">` for each entry from a `TabLineItem`, which
  carries the tab's `tabId` (`packages/vimma-core/src/ui/tabline.mjs`), and a
  `<span class="vimma-tabline-more">` for each `‹n` and `n›` mark. The module has no pointer
  listener, and neither has any other module in `src/browser/base/content/vimma/ui/` (a search
  for `click`, `mousedown`, `dblclick`, `pointerdown`, `auxclick`, `wheel` and `contextmenu`
  finds none). `tabline.css` sets `user-select: none` and no `pointer-events`, so a press
  already reaches an entry's element.
- **A redraw replaces the elements.** `render` calls `replaceChildren(...draw(fit))` whenever
  the fit differs, at most once per frame, on `TabSelect`, `TabAttrModified` (a title) and the
  other tab events. After a switch, the element that was pressed is no longer in the document.
- **Entries have no fixed width.** An entry takes two columns of padding, its number, its marks
  and its name cut to at most `[ui] tabline_width` columns (`itemWidth`); a shorter name makes
  a narrower entry. Running `fitTabLine` on Node 22 with five tabs: changing the first tab's
  title from `Inbox` to `(1) Inbox` moves every later entry four columns to the right. A page
  can therefore move other tabs' entries by changing its title. Selecting another tab moves
  nothing when every tab fits: the entries start at the same columns.
- **A line that overflows slides on every switch.** `fitTabLine` grows the run of entries around
  the current tab, right then left. With 30 tabs named `example page N` in 120 columns and tab
  15 current, it shows tabs 13 to 17; with tab 17 current, tabs 15 to 19 (run on Node 22). A
  press on entry 17 thus moves that entry from the right end to the middle.
- **How `gb` reaches a tab.** A label names its tab by `tabId`. `_tabLabelKey` in
  `host/VimmaHost.sys.mjs` resolves it with `tabById` (`host/goto.mjs`) and selects it through
  `_goToTab`, which also has the status bar say "tab N of M".
- **The close paths.** `tab.close` (`x`, `ctrl+b shift+x`, `ctrl+f4`) runs `closeTab`
  (`host/tab-ops.mjs`): it closes the selected tab, and on a pinned tab it selects the first
  unpinned tab instead. The side panel's `x` runs `closeTabById` (`host/window-state.mjs`,
  `closeTab`), which closes the named tab whether or not it is selected; core refuses a pinned
  row first with `pinned tab: unpin it to close it` (`PINNED_TEXT`,
  `packages/vimma-core/src/ui/sidepanel.mjs`). Both end in `removeTab` (`host/tab-ops.mjs`),
  which applies the `[tabs] close_last` rule (`lastTabRule`, `host/close-last-ops.mjs`), names
  the pane that takes over in a split, and calls `gBrowser.removeTab`, where Firefox asks a
  page's `beforeunload` question and records the tab for `ctrl+shift+t` (`restore_tab`, in
  every mode). A private window's closed tab is not kept by the session
  (`host/close-last-ops.mjs`, `lastTabRule`). Vimma has no action that pins a tab, and a window
  with workspaces unpins one that arrives pinned ([m3-workspaces](m3-workspaces.md),
  decision 11).
- **Config.** `[ui]` holds `toolbar`, `bookmarks_toolbar`, `pdf_outline`, `tabline`,
  `tabline_width` and `notice_ms` (`config.mjs`, `UI_KEYS`): words and integers. Booleans exist
  in other tables (`[statusbar] tab`, `[passwords] save`, `[updates] check`). `ConfigHost`
  passes `tabline_width` and `[statusbar] tab` to `TabLineConfig.set` on every load, which
  redraws every window's line (`config/ConfigHost.sys.mjs`, `ui/tabline.mjs`). `[ui] tabline`
  alone goes through the pref `vimma.ui.tabline`, written only when its line changes, which is
  what lets `:tabline` last until then. The file is read again at a poll every 2 s and on
  `:source` ([m5-config-load](m5-config-load.md)).
- **Modes.** `VimmaHost._mode` reports `help` while the help overlay or any picker is open,
  `command` while the `:` line has focus, `panel`, `resize`, `index` (a PDF's outline) and `hint`
  (labels from `f`, `gh` or `gb`), else the focused page's mode, and `insert` while focus is in
  chrome. A picker takes every key before any binding, so that nothing changes under it
  (`_onKeyDown`).
- **No pointer input outside mochitests.** The e2e driver's steps are keys, text, opens, waits
  and screenshots (`tools/e2e/scenario.ts`), and the control socket has `send-keys`, `state`,
  `open` and `reload-theme` (`packages/vimma-core/src/control/control.mjs`, `CONTROL_COMMANDS`).
  Neither can press a mouse button.
- **A sleeping tab wakes when it is selected** ([tab-sleep](tab-sleep.md), behaviour 7).
- **Accessibility today.** The line has `aria-label="Tab line"`, no role and no live region; an
  entry is a `<span>` of text, with words beside its glyphs for a screen reader
  ([tab-line](tab-line.md), decision 18). The table of [m7-a11y](m7-a11y.md) does not list it.
- **Security pages.** No page of `docs/security/` covers input to the tab line. C1 of
  `06-chrome-ui-rendering.md` covers page titles drawn as text in chrome, K12 of
  `13-page-modes.md` says a tab closes only for a key the user pressed, and M26 and M67 of
  `12-agents-mcp.md` say an agent's input to a page is dispatched as the page's own events,
  never through the widget or `nsIDOMWindowUtils`.

### Firefox

- **Focus on a press.** On `mousedown`, Firefox looks from the target upward for a frame that
  the mouse can focus; with none, it clears the window's focus, unless the target's
  `-moz-user-focus` is `ignore`, in which case focus is left where it is
  (`dom/events/EventStateManager.cpp:4180-4198`, `4240-4252`, `4265-4296`). The property is
  inherited (`servo/components/style/properties/longhands.toml:1913-1916`, struct
  `inherited_ui`), and `toolkit/content/xul.css:18-19` sets `ignore` on every XUL element, so
  the line, an HTML `<div>` inside the XUL `<toolbox>`, inherits it. Firefox's own tabs use the
  same property so that a press does not focus them
  (`toolkit/content/widgets/tabbox.js:714-716`,
  `browser/components/tabbrowser/content/tab.mjs:603-604`). The mochitest `never_takes_focus`
  in `tests/browser/browser_vimma_tabline.js` presses the line and finds focus still on the
  page, in a build.
- **The window's drag region.** It is built from the frames whose `-moz-window-dragging` is
  `drag` (`layout/painting/nsDisplayList.cpp:1877-1888`). The property is not inherited
  (`longhands.toml:4232-4241`, struct `ui`); it is `drag` on every XUL `<toolbar>`
  (`xul.css:283-285`) and on `.browser-titlebar`
  (`browser/themes/shared/browser-shared.css:390-391`), a class that `#nav-bar` gets when the
  window draws its own title bar and the tab strip is hidden
  (`browser/components/tabbrowser/content/tab-bar-visibility.js:36-50`, with Vimma's patch
  applied). On GTK a press in the region starts a window move and a double press there runs the
  title bar's double-click action (`widget/gtk/nsWindow.cpp:3082-3084`, `3160-3163`). The line
  is neither a toolbar nor inside one, so it is outside the region.
- **The click count is the platform's.** On GTK the second press of a double press arrives as
  one `mousedown` with a click count of 2 (`nsWindow.cpp:2863-2866`, `2948-2958`), and
  `MouseEvent.detail` is that count (`dom/events/MouseEvent.cpp:52`). The count comes from time
  and distance; it says nothing about which element is under the pointer.
- **`click` and `dblclick` need the pressed element.** Their target is the common ancestor of
  the pressed node and the released-on node, and with none there is no event
  (`EventStateManager.cpp:200-250`, `6328-6385`, `6391-6412`, `6583-6592`). A node that a redraw
  removed between the press and the release has no ancestor in the document.
- **Firefox's own tabs.** A tab is selected on `mousedown` (`tabbox.js:685-707`). A middle click
  closes it (`browser/components/tabbrowser/content/tabs.mjs:523-538`). A double click closes it
  only under `browser.tabs.closeTabByDblclick`, `false` by default
  (`browser/app/profile/firefox.js:1141`), and then only a tab that was already selected at the
  first press (`tab.mjs:599-601`, `771-784`). The wheel switches tabs only under
  `toolkit.tabbox.switchByScrolling`, `false` by default (`modules/libpref/init/all.js:517`,
  `tabbox.js:895-900`). After a close by pointer, the strip keeps its tabs' widths until the
  pointer moves away, "to keep the active tab's close button under the mouse cursor"
  (`browser/components/tabbrowser/Tabbrowser.sys.mjs:6609-6620`, `tabs.mjs:245-265`,
  `1437-1440`).
- **Untrusted events.** A listener added in a chrome document does not get untrusted events
  unless it asks for them (`dom/base/nsINode.cpp:1976-1978`). An event that chrome script
  dispatches is trusted (`dom/events/EventDispatcher.cpp:1499-1505`), so `isTrusted` cannot tell
  the user's press from one that chrome code made.
- **No context menu on the line.** `context="toolbar-context-menu"` is an attribute of each
  toolbar, not of the toolbox (`browser/base/content/navigator-toolbox.inc.xhtml:14`, `31`,
  `120`, `549`).

## Design

### How this fits a keyboard-first browser

The keyboard stays the way to work: every tab key, `gb`, the side panel and tab search are
unchanged, and nothing is taken from them. The option is off by default so that a window is what
it was, with no part of it that reacts to the pointer, until someone asks for one. Turned on, it
adds a pointer path to a surface that already shows the tabs and whose every function has a key;
it adds no button, no row and no state that only the mouse can reach or leave. The line keeps
the property the tab line was built on: it never takes focus or a key, so the page keeps every
key it had.

### How it works

Core gets the config key and one pure function, `tabLinePress`, which turns a press (the tab id
under it or none, the button, the platform's click count, the current tab, the mode) and the id
the last first press landed on into an effect: nothing, select a tab, or close a tab.
`fitTabLine` gets an optional `hold`, the first and last tab of the run to keep.
`ui/tabline.mjs` adds a `mousedown` and a `mouseleave` listener to the line while the option is
on, finds the entry under a press with `closest(".vimma-tabline-tab")`, and hands the press to
the host. The host runs the effect through the paths `gb` and the side panel's `x` already use.
The window's own capture-phase `mousedown` handler, which ends hint mode and a focused block on
any press, leaves alone a press the line takes while the option is on, so that the labels of
`f`, `gh` and `gb` and element mode stay as they are (behaviours 10 and 11). Core judges the
current tab by the window's selected tab, not by the line's rows, because a tab pinned since the
line was drawn has no row (decision 12). A prompt that types over a panel (a rename, a token)
counts as a surface that holds the keyboard, as the panel under it does, and so do the agent
chat in the side panel's slot, link hints shown in another pane and a tab-modal question of the
selected tab, such as "leave this page?" (decision 15): a second close of a tab whose question
is up would skip the question (`Tabbrowser.sys.mjs`, `#tabsPendingPermitUnload`). For the same
reason the line ignores presses while its own close runs, since the question spins a nested
event loop inside the press handler. A `/` search being typed stays open on a press the line
takes. After a close, the line ignores presses until the pointer moves over it or leaves it,
because GTK counts clicks only up to 3 (`widget/gtk/nsWindow.cpp`): the fourth press of a burst
would arrive as a first press on the entry that slid under the pointer (behaviour 7). A tab
without a browser (asleep or never loaded) is named by its workspace id until it is selected,
then by its new panel, so after a switch the line arms and holds the tab under its new id.

### Decisions

1. **Off by default, turned on in `config.toml`.** With the key left out the line has no pointer
   handler and every press does what it does today, because Vimma is driven from the keyboard
   and a window whose top row reacts to a stray press is a change nobody opted into.
2. **The key is `[ui] tabline_mouse`, a boolean.** It sits beside `tabline` and
   `tabline_width`, because every key in `[ui]` names the surface it sets
   ([tab-line](tab-line.md), decision 4), it is the smallest answer, and it leaves room without
   promising more surfaces. It is a boolean because the two gestures are fixed and there is no
   third state to name. Rejected: a new table, `[mouse] tabline = true`, because it would be a
   table with one key and would put the line's settings in two tables; and `[ui] mouse = true`,
   one switch for every surface that ever takes a press, because a later surface would then be
   turned on for readers who did not ask for it.
3. **Applied on every config load, with no pref and no command.** The value reaches the windows
   through `TabLineConfig.set`, as `tabline_width` does, so a saved edit applies within two
   seconds in every window. There is no `:` command and no key to toggle it, because it is a
   standing preference about how a person uses the window, not a state switched during work,
   and a second source for the value would need a rule for which one wins, as `:tabline` needs.
   A command can be added later without changing the key.
4. **One listener pair on the line, only while the option is on.** `mousedown` and `mouseleave`
   are added to `#vimma-tabline` when the option turns on and removed when it turns off, so that
   the default is today's element with no pointer handler, and no entry needs a listener of its
   own across redraws.
5. **A press acts on `mousedown`, not on `click` or `dblclick`.** A switch redraws the line and
   replaces the pressed element before the button is released, and Firefox then dispatches no
   `click` and no `dblclick` (Research), so those events cannot be relied on here. Firefox
   selects its own tabs on `mousedown` too.
6. **An entry names its tab by id.** The element of each entry is mapped to its item's `tabId`
   when it is drawn, and a press resolves it with `tabById`, as a `gb` label does, because the
   number in the entry's text can be one frame old after a tab moved, and text is never the
   source of which tab is meant. A press whose tab no longer exists does nothing.
7. **A press switches as a `gb` label does.** It runs `_goToTab` with that tab, so the selection,
   the focus that follows it and the status bar's "tab N of M" are those of a `gb` jump, and a
   tab shown in a pane of the split is focused in its pane as it is by key. No second way to
   select a tab is written.
8. **A double press is the platform's, checked against the tab.** The second press is the one
   Firefox reports with a click count of 2, so the time and distance that make a double press
   are the desktop's own setting and need no pref of Vimma's. Because that count says nothing
   about what is under the pointer, the press closes a tab only if its entry's tab is the one
   the first press landed on and is the current tab. Otherwise it does nothing, because the
   entries can move between the two presses (a page changes its title, a tab opens), and a
   second press that switched to whichever tab slid under the pointer would let a page move
   the reader to a tab they did not choose. Rejected: Vimma's own timer for the second press,
   because it would disagree with the desktop's double-press setting.
9. **A double press closes any tab, not only one that was current.** The first press switches
   to the tab and the second closes it, because that is the rule that needs no exception to
   explain: a double press on an entry closes that tab. Its cost is decision 10 (about forty
   lines in core and the line), and that a sleeping tab wakes for a moment before it closes.
   Rejected: Firefox's rule under `browser.tabs.closeTabByDblclick`, where a double press closes
   only the tab that was current before the first press, because it would make closing a
   background tab take a press and then a double press, an exception every reader has to learn.
10. **The entries hold still under the pointer.** When a press switches to a tab in view, the
    line records the first and last tab of the run it shows and passes them to `fitTabLine` as
    `hold`; core keeps that run while both tabs are still in the list in that order, the current
    tab is between them and the run still fits, so only the current-tab block moves. The line
    drops the hold on `mouseleave`, when the list of tabs changes, and when core cannot keep it.
    This is needed because a line that overflows slides on every switch (Research), which
    would put another tab under the second press and make it do nothing. The hold lasts while
    the pointer is over the line, and not for switches by key, so that
    [tab-line](tab-line.md) decision 10 is unchanged for the keyboard. Firefox holds its tab
    widths under the pointer in the same way after a close. The hold covers the slide a switch
    causes; it does not freeze an entry's width against a title change (Security and privacy).
11. **A third press does nothing.** A press with a click count above 2 has no effect, because
    after the close another tab's entry is under the pointer, and a shaky triple press must not
    switch to it or close it.
12. **The close is the side panel's `x` on that tab.** The second press runs `closeTabById` with
    `lastTabRule`, and for a pinned tab the host shows the side panel's notice (`PINNED_TEXT`)
    instead, because that is the existing path that closes a tab named by the user, and it
    shares `removeTab` with `tab.close`, so `[tabs] close_last`, the pane that takes over, the
    `beforeunload` question and the closed-tab list apply unchanged. It differs from `tab.close`
    only on a pinned tab, where `tab.close` selects another tab; for a press that names a tab,
    saying why it stays is the better answer. A double press joins the user closes that
    [close-last-tab](close-last-tab.md) lists.
13. **Focus stays where it is, by `-moz-user-focus: ignore`.** `tabline.css` sets the property
    on `#vimma-tabline` instead of relying on the value it inherits from the toolbox, so that
    a press on the line never clears or moves focus even if the line is moved in the document
    later. It is the mechanism Firefox's own tabs use (Research). Rejected: `preventDefault()`
    on the `mousedown`, because it has the same effect only for presses the handler sees, and
    the property also covers the buttons and places the handler ignores.
14. **The line stays outside the window's drag region.** It is not made a toolbar and gets no
    `drag` value, so a press never starts a window move and a double press never runs the title
    bar's action in place of the close (Research). A test pins the computed
    `-moz-window-dragging`.
15. **A press acts only where no surface holds the keyboard.** `tabLinePress`
    returns nothing unless the mode is normal, insert, visual or element, because the other
    modes belong to a surface that stays open until its own key closes it, a picker takes every
    key so that nothing changes under it, and a press that switched or closed a tab beneath one
    would need a rule per surface for what it then shows. It adds no new state to any surface,
    and each keeps its one way out; its cost is a press that does nothing while, for example,
    the side panel is open. While `gb`'s labels show, a press leaves them up for the same reason;
    any key removes them. Rejected: a press that acts in every mode and leaves the surface open
    over the new tab, because the surface would then show over a tab it was not opened for; and
    a press that closes the surface first, as `Esc` would, because it adds a second way out of
    every surface. That second answer is the natural next step if a press that does nothing
    proves annoying, and it changes no config key.
16. **Only an entry reacts.** The `‹n` and `n›` marks do nothing, because the line has no scroll
    position of its own: it always shows the current tab's surroundings, and a mark that jumped
    would pick a tab the reader cannot see. The secondary button opens no menu, because the
    line has none today and a menu is a list of commands that already have keys. The wheel does
    nothing, because a scroll that passes over the top row would switch tabs by accident, which
    is why Firefox ships its own wheel switching off. A drag does nothing, because reordering
    has keys (`ctrl+shift+pageup`, `ctrl+shift+pagedown`) and a drag target needs a design of
    its own. The middle button does nothing in this version, because the two gestures already
    cover switching and closing, and each gesture added is one more thing a stray press can do
    on the window's top row: a middle press would close a tab the reader never saw become
    current, and on Linux the middle button is also the paste button. A middle press that closes
    the tab under it, as in Firefox, can be added later without changing the key.
17. **The line looks the same.** No close button, no highlight under the pointer, no tooltip and
    no hand cursor are added, because the option changes what a press does, not what the window
    shows: a close button costs columns in every entry, a highlight would draw a second block
    beside the current tab's, and Firefox's own tabs keep the arrow. No screenshot baseline
    changes.
18. **Only the tab line.** The status bar and the side panel's rows get no pointer handler,
    because nobody has needed one there, the side panel takes the keyboard while it is open,
    and each surface would need its own answers to this spec's questions. A later surface gets
    its own key in its own table (`<surface>_mouse`), so this key's name does not have to
    change.
19. **No new role for assistive technology.** The entries stay text in a labelled group and do
    not become `role="tab"` in a `tablist`, because that role promises tabs that take focus and
    arrow keys, which the line never does. Every function of a press has a key that a screen
    reader user already has (`gb`, `{N}gt`, `x`), so nothing is reachable only by pointer.
20. **Only the user's own press.** The listener is added without `wantsUntrusted`, and no code
    of Vimma's dispatches a mouse event at the line or forwards one to it from a page, an actor
    or the control socket, because a press made on a page's or an agent's behalf would close a
    tab outside K12 and outside the agent gate. An `isTrusted` check is not what guards this,
    since chrome-made events are trusted (Research); the guard is that no such path exists,
    and Security and privacy records it.
21. **No feature flag.** The change lands in one pull request and is off by default, so `main`
    stays releasable without a `vimma.feature.*` pref.

## Security and privacy

- **Who can press.** The listener is on a chrome element of the browser window. A web page's
  events stay in its content process. A page in the parent process is another document: its
  events travel up through its `<browser>` element, which the line does not contain, and the
  ones its script makes are untrusted, which a chrome listener does not get. Neither the
  control socket nor an agent tool can produce a pointer press in chrome: the full role's
  commands send keys, open URLs and read state, and an agent's input to a page is dispatched as
  that page's own events (Research). The agent gate is therefore not involved and does not
  change. A press on an entry in the agent workspace is the user's own choice of a tab in their
  own window, as `alt+4` there is.
- **A page can move the entries.** A tab's title sets its entry's width, so a page can shift the
  entries to its right at a moment it chooses (Research), though it cannot see the pointer over
  chrome to time it. A press acts on the entry under it at that moment, so a shift just before
  a press makes it switch to a neighbour of the tab that was meant, and a double press then
  closes that neighbour, which the reader sees become current first and can reopen. A shift
  between the two presses closes nothing and switches to nothing (decision 8). Keeping every
  entry's columns fixed while the pointer is over the line would remove the exposure; it is
  left out of this version, because names and marks both change an entry's width and each
  would need a rule, and the result of a misplaced press is bounded and reversible.
- **Titles stay text.** Entries are still built with `textContent`, and the tab a press means
  comes from the id the chrome code attached to the element, never from the entry's text.
- **What a close can lose.** The same as a close by key: a closed tab reopens with
  `ctrl+shift+t`, except a private window's, which the session does not keep.
- **Docs.** The implementing pull request adds an item to
  `docs/security/06-chrome-ui-rendering.md`: a press on the tab line acts only for a mouse
  event on the chrome element that no code of Vimma's dispatches or forwards, only while
  `[ui] tabline_mouse` is on, and closes only the tab under both presses. K12 of
  `13-page-modes.md` links to it.
- No new control socket command, no pref read by content, no network access.

## Tests

Vitest (`packages/vimma-core/test`):

- `config-v2.test.ts`, beside the other `[ui] tabline` tests: `[ui] tabline_mouse accepts true
and false`;
  `tabline_mouse "on", 1 and "true" are errors that expect a boolean`;
  `tabline_mouse left out resolves to false`;
  `the annotated config has a tabline_mouse line`.
- `tabline.test.ts`, `tabLinePress`: `a first press on another tab selects it`;
  `a first press on the current tab selects nothing`;
  `a second press on the same, current tab closes it`;
  `a second press on another tab does nothing`;
  `a second press on a tab that is not current does nothing`;
  `a second press with no first press does nothing`;
  `a third press does nothing`; `a press on no entry does nothing and disarms`;
  `a secondary or middle press does nothing`;
  `a press in help, command, hint, panel, resize and index mode does nothing`.
- `tabline.test.ts`, `fitTabLine` with `hold`:
  `a held run stays when the current tab moves inside it` (30 tabs, 120 columns, tab 15 to
  tab 17: still tabs 13 to 17); `a hold is dropped when a held tab is gone`;
  `a hold is dropped when the current tab is outside it`;
  `a hold is dropped when its run no longer fits`; `without a hold the fit is unchanged` (the
  existing cases); the property test's invariants hold with a random valid hold: the current
  tab shows, the counts add up, the line is never wider.

Mochitest (`tests/browser/browser_vimma_tabline_mouse.js`, new, with synthesized mouse events
and a temporary `vimma.config.path`):

- `off_by_default_a_press_does_nothing`: a press and a double press on another tab's entry
  switch and close nothing, and the line has no pointer handler.
- `a_press_switches_to_the_tab` and `a_press_on_the_current_tab_changes_nothing`.
- `a_double_press_closes_the_tab`: on a background tab and on the current tab;
  `ctrl+shift+t` reopens it.
- `a_second_press_on_another_tab_closes_nothing`: the first tab's title changes between the
  presses, so another entry is under the pointer.
- `a_triple_press_closes_one_tab`; `a_fourth_press_waits_for_the_pointer_to_move`.
- `a_double_press_closes_a_tab_without_a_browser`: a tab that never loaded and one put to sleep.
- `the_entries_hold_still_in_a_line_that_overflows`: 30 tabs, a double press on the last
  entry in view closes that tab; after `mouseleave` the line fits around the current tab.
- `a_press_keeps_focus_and_mode`: with the caret in a page's text field, a press on the
  current tab's entry and on a `n›` mark leaves the field focused, its caret in place and the
  mode `insert`; after a press that switches, focus is where `alt+N` leaves it.
- `marks_gaps_and_other_buttons_do_nothing`: the marks, the empty part, the secondary and the
  middle button, a wheel event and a drag.
- `a_press_under_an_open_surface_does_nothing`: the help overlay, a picker, the command line,
  the side panel and `gb`'s labels.
- `the_last_tab_follows_close_last`, `a_pane_tab_closes_as_by_key`,
  `a_beforeunload_question_keeps_the_tab_when_refused` (a double press while the question is
  up, from a close by press or by key, closes nothing), `a_pinned_tab_stays_with_the_notice`.
- `auto_hides_the_line_after_the_close`.
- `private_and_agent_workspaces_act_on_their_own_tabs`.
- `the_line_is_outside_the_drag_region`: no rule that matches the line or an entry sets
  `-moz-window-dragging`, neither is inside a toolbar or `.browser-titlebar`, and the line's own
  rule sets `-moz-user-focus: ignore`. The rules are read with `InspectorUtils`, because
  `getComputedStyle` reports only properties enabled for all content, and both are chrome-only
  (`layout/style/nsComputedDOMStyle.cpp`).
- `a_press_a_page_dispatches_changes_nothing`: the line's one `mousedown` listener does not
  allow untrusted events, and a page that dispatches `mousedown` events with a click count of 1
  and 2 at the line's coordinates switches and closes nothing.
- `a_saved_change_applies_without_a_restart`: in two windows; removing the key turns it off.
- `browser_vimma_tabline.js`, `never_takes_focus`: unchanged, and still passes with the option
  off.

E2e: none. The driver cannot press a mouse button (Research), and a control socket command
that could is outside this spec. The mochitests carry the behaviour. The existing tab line
scenarios and their baselines **must** pass unchanged, since the line looks the same.

## Docs and changelog

- `docs/guide.md`: the "Tab line" section gains a paragraph on the option, its two gestures,
  what a press does not do, and that the keys are unchanged; its sentence "a click on it does
  nothing" becomes "unless you turn the mouse on"; the `config.toml` reference gains the
  `tabline_mouse` line; the Tab line entry of "Features at a glance" names the option.
- `packages/vimma-core/defaults.toml`: regenerated (`npm run gen-docs`), with the line
  `tabline_mouse = false`.
- `docs/security/06-chrome-ui-rendering.md`: the item above.
- Implemented specs get a `(Since changed: …)` note: [tab-line](tab-line.md) at its summary,
  behaviour 12 and decision 17 (the line does nothing on a click), and
  [close-last-tab](close-last-tab.md) at its list of user closes.
- `CHANGELOG.md` (from the commit):
  `feat(ui): optional mouse support for the tab line, click to switch and double click to close`.

## Delivery

One pull request: the config key, `tabLinePress`, the hold in `fitTabLine`, the listeners, the
host's two effects, the CSS line, the tests and the docs. About 200 lines of product code
outside tests. It changes no default and no key binding. It is not a light-lane change, because
it adds a config key and a new way to close a tab and edits `docs/security/`, so it gets a
separate review.

## Open questions

None.

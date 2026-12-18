# Spec: insert-focus

Status: implemented · Area: `host/VimmaHost.sys.mjs`, `host/page-ops.mjs`,
`actors/VimmaActors.sys.mjs`, `host/VimmaParent.sys.mjs`, `actors/VimmaChild.sys.mjs` · Upstream
patches: none · ADR: none

Issues: [#165](https://github.com/vimma-browser/vimma/issues/165),
[#298](https://github.com/vimma-browser/vimma/issues/298) (the follow-up below),
[#850](https://github.com/vimma-browser/vimma/issues/850) (the second follow-up),
[#1522](https://github.com/vimma-browser/vimma/issues/1522) (the third follow-up),
[#1873](https://github.com/vimma-browser/vimma/issues/1873) (the fourth follow-up),
[#2060](https://github.com/vimma-browser/vimma/issues/2060) (the fifth follow-up)

The sixth follow-up, "Chat-style pages", is built. Its issue,
[#2020](https://github.com/vimma-browser/vimma/issues/2020), also tracks two hint fixes that
belong to [m1-hints](m1-hints.md), so it is not on the `Issues:` line and stays open for them.

## Summary

Insert mode entered with `i` or `gi` now lasts until `Esc`, whatever the page does with focus, so
keys typed into a page never turn into Vimma commands halfway through. `i` goes back to the text
field the user was last in on the page, and only falls back to the page's first field when there
is none. Insert entered by focusing a field keeps following the focus as before.

## Problem

Until this change, every focus report from the page decided the tab's mode, including after an
explicit `i` ([m1-actor-insert-scroll](m1-actor-insert-scroll.md), "Per-browser mode").

- A page that moves focus itself ends insert. GitHub's "Go to file" box moves focus to its result
  list while the user types; YouTube's consent dialog takes focus on load. The focus report then
  put the tab back in normal mode, and the keys that followed ran as Vimma commands: `t` opened a
  tab, `j` scrolled. The site-compat suite's shortcut probe opened stray tabs this way
  ([site-compat](site-compat.md), "Implementation log (sub-PR 1)").
- A page that blurs its field (to show a menu, or after a submit) ends insert the same way.
- `i` always focused the page's first text field. A user who was typing in a comment box, pressed
  `Esc` to scroll, and pressed `i` to continue was put in the search box at the top instead.

## Behaviour

1. **Explicit insert.** `i` (`mode.insert`) and `gi` (`page.focus_input`, when a field took
   focus) enter _explicit insert_. While the tab's top document is the one it was entered on, a
   focus change in the page **must not** end it: focus moving to a non-editable element, to the
   document body, or into another frame leaves the tab in insert, and every key reaches the page.
2. **Leaving it.** `Esc` ends explicit insert as it ends any insert (`mode.normal`: the field is
   blurred and the tab is in normal mode). A new top document in the tab (a navigation or a
   reload) ends its hold: the first focus report from the new document decides the mode by the
   usual rules. A same-document navigation (`history.pushState`) keeps it, and so does going
   back to the same document restored from the back-forward cache, since that keeps its inner
   window.
3. **`i` goes back to the last field.** `i` focuses the text field that last took focus in the
   tab, if its frame still shows the same document and the field is still connected, visible and
   editable,
   including a field in a cross-origin frame and a contenteditable editor. Otherwise it focuses
   the page's first visible text field, as before. With neither, it is the pass-through insert of
   [m1-actor-insert-scroll](m1-actor-insert-scroll.md). (Since changed: the caret goes to the end
   of a field the user has not been in; see "Follow-up: the caret on `i`".)
4. **Focus insert is unchanged.** Insert entered by focusing a field (a click, `Tab`, a page's
   `autofocus`) follows the focus: a page moving focus from one field to another keeps insert,
   and focus moving to a button, a link or the body returns to normal. (Since changed: after
   `Esc`, a focus the page's script makes on its own no longer enters insert; see "Follow-up:
   Esc holds against the page".)
5. `gi` keeps its count: `gi` focuses the first field, `3gi` the third
   ([m1-actor-insert-scroll](m1-actor-insert-scroll.md), "Follow-up: normal-mode extras").

## Research

- **Vim.** `gi` "Insert[s] text in the same position as where Insert mode was stopped last time in
  the current buffer" (`:help gi`, `runtime/doc/insert.txt:1953-1955`, Neovim 0.12.5, read
  locally). Insert mode in Vim ends only on `Esc` (or `ctrl+c`, `ctrl+[`); nothing in the buffer
  ends it for the user.
- **Vimium** (philc/vimium at `5aa29614bf`, after v2.4.2, read with `gh api`): `i` is
  `enterInsertMode`, "Enter insert mode" (`background_scripts/all_commands.js:150-154`), which
  focuses nothing and passes keys to the page; it exits on `Esc` and when a focusable element takes
  focus (`exitOnFocus: true`, `content_scripts/mode_normal.js:208-212`), after which the
  permanent, focus-tracking insert mode takes over (`content_scripts/mode_insert.js:8-10`). `gi`
  is `focusInput`, "Focus the first text input on the page" (`all_commands.js:182-186`).
- **Firefox.** A `WindowGlobalParent` is "a handle in the parent process to a specific
  nsGlobalWindowInner object" (`dom/ipc/WindowGlobalParent.h:70-72`, Firefox 158.0); its
  `innerWindowId` (`dom/chrome-webidl/WindowGlobalActors.webidl:19`) therefore changes with each
  new document in the browsing context and stays the same across `history.pushState`.
- **Vimma.** The child reports `focusin` for the focused element and `recheck` on a `focusout`
  with no related target (`actors/VimmaChild.sys.mjs`, `handleEvent`); the parent takes reports
  only from `Services.focus.focusedContentBrowsingContext` (`actors/VimmaParent.sys.mjs`; since
  changed: `host/VimmaParent.sys.mjs`, ADR-026).

## Design

The host keeps, per tab `<browser>`, the top document's `innerWindowId` at the moment explicit
insert began (`explicitInsert`, a `WeakMap`). `onFocusReport` returns early while the tab is in
insert and that ID is still the top's current one. Every change to a mode other than insert goes
through `setBrowserMode`, which drops the entry, so `Esc`, copy mode and any later normal mode end
it in one place.

For `i`, the child keeps a `WeakRef` to the editable element that last took focus in its document
(not one focused by Firefox's find, [m1-find](m1-find.md)). The host keeps, per tab, the
`BrowsingContext` whose report last named an editable element on `focusin`, with its document's
`innerWindowId`. `i` asks that frame,
if it is not discarded, belongs to the tab and still shows that document, to focus its field (`Vimma:FocusLast`, a query
that answers whether the field took focus); on `false` or an error it sends `Vimma:FocusInput`
to the top frame, as before.

1. **Explicit insert ends only on `Esc` or a new document.** Keys typed after `i` stay the page's,
   because pressing `i` means the next keys are meant for the page, and a page moving focus is the
   page's business, not a request to leave. Rejected: following the focus as Vimium's `i` does
   (exit when an element takes focus, then let the focus-tracking mode decide), because that is
   the behaviour that sent GitHub keystrokes to Vimma; it works in Vimium only because Vimium
   then re-enters insert for the new element when it is editable, which a result list is not.
2. **A new top document ends the hold.** The first focus report from a new document decides the
   mode by the usual rules, so that a search submitted from insert lands in normal mode on the
   result page, where `j` scrolls. The document's `innerWindowId` is the boundary, so a
   single-page app's own navigation, which keeps the document, keeps insert as typing continues.
3. **`gi` is explicit too,** because it is the same request (type into the page) with a choice
   of field, and a page moving focus after `gi` breaks it the same way.
4. **`i` returns to the last field.** The field the user last typed in is the one Vim's `gi`
   would return to and the one a user coming back from scrolling expects, so `i` resumes typing
   there; the first field remains the fallback, so `i` on a fresh page does what it did. The
   choice lives in the frame that owns the field, since only its child can reach the element,
   and in the parent, since only the parent knows which frame that was. Rejected: `i` as a pure
   pass-through that focuses nothing (Vimium's `i`), because on the common page with a search
   box or form it would need a second step to start typing; a per-site pass-through for sites
   with single-key shortcuts is site-compat's open question 3.
5. **Focus insert keeps following the focus,** because a user who clicked into a field and then
   lost it to the page (a submit, a dialog) expects Vimma's keys back without pressing `Esc`, as
   before this change.
6. **One place drops the hold.** `setBrowserMode` drops the explicit entry on any change to a mode
   other than insert, so that no path to normal mode (copy mode's exit, a key runner, a tab's
   mode reset) can leave a stale hold that would swallow a later focus report.

## Security and privacy

A page cannot enter explicit insert: only the parent's key handling runs `mode.insert` and
`page.focus_input`. A page cannot end it either, which is the point: before this change a page
could turn the user's next keys into Vimma commands by moving focus at the right moment. The new
`Vimma:FocusLast` message carries no data and goes only to a frame of the same tab that has
reported focus, and only while that frame still shows the document that reported it (the
host keeps the frame's inner window ID with it), so a frame that has since loaded another site's
page is not asked; the worst a compromised frame can do is focus an element of its own. The frame
check of [m1-actor-insert-scroll](m1-actor-insert-scroll.md) ("only the focused frame may
report") still guards which frame is remembered. Rules K2 and K3 in
[docs/security/13-page-modes.md](../security/13-page-modes.md) hold this with tests.

## Tests

`tests/browser/browser_vimma_insert_focus.js`, fixtures `file_vimma_insert_focus.html` (a page
whose script focuses its result list when "go" is typed), `file_vimma_insert_autofocus.html` (a
login form with `autofocus` that moves to the password on `Enter`) and `file_vimma_frame.html`
(cross-origin):

- Behaviour 1: `after_i_the_page_moving_focus_off_the_field_keeps_insert` (the page gets `t` and
  `j`, no tab opens, nothing scrolls; `Esc` then `j` scrolls),
  `after_i_the_page_blurring_the_field_keeps_insert`,
  `after_i_on_a_page_with_no_field_a_page_focus_keeps_insert`,
  `after_gi_the_page_moving_focus_off_the_field_keeps_insert`.
- Behaviour 2: `explicit_insert_ends_with_the_page`.
- Behaviour 3: `i_focuses_the_field_last_used`, `i_focuses_the_editor_last_used`,
  `i_focuses_the_field_last_used_in_a_cross_origin_frame`,
  `i_falls_back_to_the_first_field_when_the_last_is_gone`,
  `i_falls_back_to_the_first_field_when_the_last_frame_navigated`; the first-field case stays in
  `browser_vimma_insert_scroll.js` (`i_focuses_the_first_input_and_enters_insert`).
- Behaviour 4: `an_autofocused_login_form_opens_in_insert_and_enter_keeps_it`,
  `a_page_moving_focus_from_a_field_to_a_button_leaves_insert`, and the focus cases of
  `browser_vimma_insert_scroll.js`.

The behaviour 1 and 3 tests failed before the change (the page lost `t` and `j`, `t` opened a tab,
`i` focused `#first`); the behaviour 2 and 4 tests guard what already held.

## Docs and changelog

- `docs/guide.md`, "Normal and insert mode" and the key table's `i` row: `i` returns to the last
  field; insert from `i` or `gi` lasts until `Esc`.
- `docs/security/13-page-modes.md`: a section for page modes, rules K1 to K3.
- `CHANGELOG.md`: a Fixed line, added by the maintainer at merge time.

## Delivery

One pull request, closing #165.

## Follow-up: Esc holds against the page

Two cases let `Esc` fail to leave insert ([#298](https://github.com/vimma-browser/vimma/issues/298)),
both against the principle that `Esc` always gets the user out
([m1-core-logic](m1-core-logic.md), "As a user, `Esc` always does the one obvious thing").

### Problem

- **A page that puts focus back.** A modal dialog that traps focus refocuses its field when
  focus leaves the dialog, a task after the blur. `Esc` set normal mode and blurred the field;
  the page focused it again, and that focus report entered focus insert (behaviour 4). Every
  `Esc` repeated this, so the user could not reach normal mode, and because `Esc` in insert is
  Vimma's, the page never saw an `Esc` and its dialog never closed.
- **A late report from a frame.** `Tab` from a field into a cross-origin frame's field, then
  `Esc` at once: the frame's focus report for the `Tab` reached the parent after the `Esc`, and
  entered insert again. Until the blur's own report followed, the next key went to the page; when
  the blur had gone to the other document, nothing followed and the tab stayed in insert.

### Behaviour

6. **After `Esc`, the page cannot put the tab back in insert by itself.** While the top document
   on which `Esc` left insert is shown, a focus the page's script makes on its own (a focus trap,
   a timer, a field focused after a network reply) leaves the tab in normal mode, even when it
   lands in a text field. The user's next action on the page ends this: a click anywhere in it
   (also into the field the page already focused, or on an element that takes no focus), `Tab`
   or any other key the page gets, `i`, `gi`, a hint on a field. A new top document ends it too.
   (Since changed: a key the page gets also lets a field the page focused meanwhile take the
   keys after it; see "Follow-up: chat-style pages", behaviour 13.) A second `Esc`, in normal
   mode, reaches the page first
   ([firefox-keys](firefox-keys.md) decision 6), so a dialog that closes on `Esc` closes.
   (Since changed: when the page leaves that `Esc` alone, Vimma also blurs the page's focused
   element and holds the tab in normal as after the first `Esc`; [m1-core-logic](m1-core-logic.md),
   § Esc.)
7. **A report sent before `Esc` does not undo it.** A focus report that a document sent before
   the `Esc`'s blur reached it, or that a frame sent for focus the user moved before the `Esc`
   (a `Tab` into a cross-origin frame), does not enter insert after that `Esc`.

### Research

- **Firefox.** `nsIDOMWindowUtils.isHandlingUserInput` "Returns true if a user input is being
  handled" (`dom/interfaces/base/nsIDOMWindowUtils.idl:1766-1770`, Firefox 158.0); the child
  already uses it to tell the finder's focus from the user's ([m1-find](m1-find.md), #164). A
  page's script that focuses from a timer or from its `focusout` handler runs outside any input
  event, and so does the focus that Vimma's `Vimma:Blur` causes, since it arrives as an IPC
  message.
- **Firefox.** `Tab` into an out-of-process frame does not run in the frame's process as input:
  the embedding document's process asks the parent (`PBrowserBridge` `NavigateByKey`,
  `dom/ipc/PBrowserBridge.ipdl:107`), which sends the frame's process `NavigateByKey`
  (`dom/ipc/BrowserParent.cpp:3802-3803`), and the frame focuses its first field from that
  message. In a mochitest on Firefox 158.0 the frame's focus report for that `Tab` had
  `isHandlingUserInput` false, and it reached the parent after an `Esc` sent right after the
  `Tab` (`esc_right_after_tab_into_a_cross_origin_frame_stays_in_normal`, which failed 8 of 8
  runs before this change).
- **Firefox.** Messages from one content process to the parent arrive in the order sent, and a
  `JSWindowActor` message to a frame arrives after the input events the parent forwarded to that
  process before it. So a report that a document sent before it handled `Vimma:Blur` reaches the
  parent before that blur's own reports, and possibly after the `Esc`.
- **Firefox.** `Node.flattenedTreeParentNode` is chrome-only (`dom/webidl/Node.webidl:111-112`)
  and walks the flattened tree, so it reaches a text field from the anonymous editor a click
  inside the field lands on, which `Node.contains` does not.

### Design

- **The hold.** `mode.normal` (Esc) records, per tab `<browser>`, the top document's
  `innerWindowId` (`escapeHold`). While it matches, `onFocusReport` drops a `focusin` report
  that is not the user's. A report is the user's when the child sends it while
  `isHandlingUserInput` is true or while it is focusing for a Vimma key (`i`, `gi`, a hint), and
  says so in its `user` field. Such a report ends the hold, as does any keydown the host lets
  through to the page in that tab (not consumed), entering insert (`setBrowserMode`), and a new
  top document. `recheck` reports are not dropped; they can only give normal after `Esc`.
- **A click on the focused field.** The child's `mousedown` handler reports `focusin` for the
  focused element when it is editable and the click is inside it (in the flattened tree), since
  a click on a field that already has focus fires no focus event and would otherwise leave the
  user in normal mode with no way to start typing by clicking.
- **Any other click.** For every other trusted `mousedown`, the child sends `Vimma:Click`, which
  carries no data and is taken only from the focused frame (as `Vimma:Focus` is); the host ends
  the hold. A click on an element that takes no focus (a toolbar item that prevents its
  `mousedown`, a `div` with a click handler) sends no focus report of its own, and a field the
  page focuses after it, from a timer or a network reply, is the user's doing.
- **Blur generations.** Each `Esc` blur carries a generation (`Vimma:Blur { gen }`, counted per
  tab, so that a content process cannot count the `Esc` presses of other tabs). The child keeps the last one it handled and sends it in every report. The host
  keeps, per tab, the document the blur went to (its `innerWindowId`) and the generation, and
  drops a report from that document with an older one.

### Decisions

7. **After `Esc`, only the user's focus enters insert,** because a page that answers a blur by
   focusing again is not the user asking to type, and following it made `Esc` useless there. A
   page that focuses a field because the user acted (a click, a key it handles, `Tab`) still
   enters insert, so ordinary sites behave as before. Rejected: ignoring every focus after `Esc`
   until `i`, because a user who clicks a field or tabs into one expects to type there, and
   because a page's own search shortcut (a key Vimma has no binding for) would no longer type.
   Rejected: limiting the hold to a time window after `Esc`, because a focus trap refocuses
   whenever focus leaves, at any time, and a window would only move the failure.
8. **A key the page gets ends the hold, in the parent,** because a frame in another process
   handles `Tab` from an IPC message, not as input, so its report cannot say it was the user's;
   the host sees every key before the page and knows that the user acted. Keys Vimma consumes
   (`j`, a count, `Esc` in insert) do not end it on their keydown. Their `keyup` still reaches the
   page as user input (Firefox treats a `keyup` other than `Esc` as such), so a page that focuses
   a field on `keyup` ends the hold: that focus answers the user's key, which is the rule.
9. **A click on the field the page focused enters insert,** because after behaviour 6 that field
   can hold focus in normal mode, and clicking a field is the plainest way to say "type here".
10. **Reports carry the blur generation they have seen,** because the parent cannot otherwise
    tell a report sent before the blur from one sent after it: both come from the same frame
    and the same document. The document's `innerWindowId` scopes the generation, so a frame
    that loads a new document (whose actor starts at 0) is not taken as stale. Rejected:
    ignoring every report until the blur's answer comes back, because a blur sent to a document
    that no longer has focus has no report to wait for, and a timeout would drop the user's
    real next focus.
11. **The second `Esc` is the page's,** because in normal mode `Esc` reaches the page first
    (firefox-keys decision 6): with the hold, a focus-trapping dialog behaves like any other, and
    the user closes it with `Esc` `Esc`. Rejected: passing the first `Esc` in insert to the page
    as well, because a page that handles `Esc` in its field (an autocomplete list) would then
    see it and Vimma would also leave insert, doing two things for one key.

### Security and privacy

The new report fields (`user`, `gen`) come from a content process, which may be compromised. A
forged `user: true` or a high `gen` lets a report do what any report could before this change
(enter insert in its own tab, K1); they can only narrow what a report does after `Esc`. `Vimma:Click`
carries no data and only ends the hold, which a forged `user: true` could do as well. A page
cannot set the hold, and ends it only by focusing while it handles the user's input. Rule K4 in
[docs/security/13-page-modes.md](../security/13-page-modes.md) holds behaviour 6 with tests.

### Tests

`tests/browser/browser_vimma_insert_focus.js`, fixtures `file_vimma_insert_trap.html` (a modal
`<dialog>` whose script refocuses its field when focus leaves the dialog; `Esc` closes it) and
`file_vimma_insert_tab_frame.html` (a field, then a cross-origin frame with a field):

- Behaviour 6: `after_esc_a_page_refocusing_its_field_stays_in_normal` (`j` is Vimma's, the second
  `Esc` closes the dialog), `after_esc_on_a_trapping_page_i_click_and_tab_enter_insert`,
  `after_esc_tab_into_a_cross_origin_frame_enters_insert` (a scripted focus stays normal, `Tab`
  into the frame enters insert), `a_page_focusing_a_field_after_a_click_on_no_control_enters_insert`,
  and `a_page_focusing_a_field_after_a_click_enters_insert` (guards what held).
- Behaviour 7: `esc_right_after_tab_into_a_cross_origin_frame_stays_in_normal` (the tab's mode
  changes only once after `Esc`).

All but the guard failed before the change; under CPU load (two CPUs, four busy loops) the tests
failed 8 of 8 runs before and passed 12 of 12 after.

### Docs and changelog

- `docs/guide.md`, "Normal and insert mode": a page cannot pull the tab back into insert after
  `Esc`; a dialog that keeps focus closes with a second `Esc`.
- `docs/security/13-page-modes.md`: rule K4.
- `CHANGELOG.md`: a Fixed line, added by the maintainer at merge time.

## Follow-up: a key right after Esc

`Tab` pressed right after `Esc` sometimes lost its focus
([#850](https://github.com/vimma-browser/vimma/issues/850)): the button it focused was blurred at
once, and nothing in the page had focus. `esc_in_normal_mode_blurs_what_tab_focused` failed this
way in CI, and 3 of 10 runs under CPU load on Firefox 160.0.

### Problem

`Esc` in insert is Vimma's: the parent sets normal mode and sends `Vimma:Blur` to the focused
frame, and the page never sees the `Esc`. A key the user presses next goes to the page as input.
When the page's process is busy, both wait there, and the process handles the key first: `Tab`
moves focus to the next element, then the late blur takes that focus away. A user on a busy page
who presses `Esc` then `Tab` sees no focus at all.

### Behaviour

8. **A key after `Esc` keeps the focus it gave.** In a page of a content process, a key the user
   presses after `Esc` in insert, and that the page gets, keeps its effect on focus even when the
   page handles it before `Esc`'s blur arrives: the element it focused stays focused, and its
   focus decides the mode by the usual rules (behaviours 4 and 6). A key pressed before `Esc`
   does not: the blur takes the focus it gave, as before. Keys that move focus away and back
   (`Tab`, then `shift+Tab`) leave it where it was, and the blur takes it. `Esc` in normal mode
   blurs once the page has had it ([m1-core-logic](m1-core-logic.md), § Esc), after the keys
   typed meanwhile, which it still blurs as before. (Since changed: not the focus of `i` or `gi`
   pressed after it; see "Follow-up: keys sent together with Esc".)

### Research

- **Firefox.** A key event for a remote page is sent with input priority (`[Priority=input]
async RealKeyEvent`, `dom/ipc/PBrowser.ipdl:782-783`, Firefox 160.0, chosen by
  `BrowserParent::SendRealKeyEvent` when input priority is on, `dom/ipc/BrowserParent.cpp:2107-2111`),
  and a `JSWindowActor` message with normal priority. The content process usually runs input
  tasks first (not always: `xpcom/threads/InputTaskManager.cpp:61-79` puts input below normal
  tasks while the refresh driver waits for its next tick), so a key the parent sends after a
  message can run before it. In a mochitest on Firefox 160.0, a page busy for half a second
  when `Esc` and `Tab` arrived handled the `Tab` before `Vimma:Blur` every time
  (`tab_right_after_esc_on_a_busy_page_keeps_its_focus`).
- **Firefox.** `Esc` that Vimma consumes in the parent (`preventDefault` from chrome) is not sent
  to the page at all (`WidgetEvent::PreventDefault` calls `StopCrossProcessForwarding`,
  `widget/BasicEvents.h:196-211`), so the page cannot tell where the `Esc` was among its keys.
- **Firefox.** A page of the parent process (the start page, `about:` pages such as
  about:preferences) gets its keys in the same process, between chrome's capture and bubble
  listeners, and native handlers there (a `<select>`'s arrow keys) prevent them as chrome would,
  so the parent cannot count them as a remote page gets them.

### Design

- **The parent counts the keys it lets through.** In the system group's bubble, after every
  chrome handler, a keydown that chrome did not prevent goes on to the focused remote
  `<browser>`. The host counts it for the focused frame's document (`VimmaActors.keySent`, per
  `WindowGlobalParent`). `Vimma:Blur` carries that count (`keys`) and starts it again. A document
  of the parent process gets no count and no `keys`.
- **The page counts the keys it gets.** The child listens to trusted `keydown` in the capture
  phase, outside the page, without creating the actor. It counts them since its last blur, and
  keeps for the last 16 the element that had focus when each arrived.
- **The blur compares.** The keys beyond the blur's `keys` came after it was asked for. If there
  is one and the focus has changed since the first of them arrived, the child does not blur; it
  sends a `focusin` report for the focused element with the blur's generation, so the mode follows
  the focus that key gave. Otherwise, or with no `keys`, it blurs as before. Either way it starts
  its count again from nothing.

### Decisions

12. **Keys are counted on both sides,** because the page never sees the `Esc` that Vimma took,
    and only the parent knows which of the page's keys came before it. Rejected: blurring only
    the element focused when the `Esc` arrived, because that `Esc` never arrives. Rejected:
    blurring only the element the parent last heard of, because a `Tab` just before `Esc`, whose
    report is still on its way, would then keep its focus in normal mode. Rejected: holding the
    keys typed after `Esc` until the blur is done and pressing them again, because a replayed key
    must carry its modifiers, composition and `keyup` as the user typed them. Rejected: waiting in
    the test for the blur before pressing `Tab`, because a user on a busy page meets the same
    race.
13. **Every count error must make the parent's count the larger,** because then the blur only
    falls back to what it did before this change (a lost `Tab` focus), while a larger count in the
    page would keep a field focused in normal mode after a plain `Tab` then `Esc`. So the page
    starts its count from nothing at every blur, and a page of the parent process, whose keys
    the parent cannot count as the page gets them, gets no count. The parent counts more for a
    key Firefox reserves (`ctrl+t`), which chrome does not prevent but never passes on, and when
    keys go to another frame than the one the blur goes to. The page can count more for at most
    the next blur when the parent's focused frame is behind the page's (focus moved between
    frames of one process, a navigation about to commit).
14. **Only `Esc` in insert,** because in normal mode `Esc` reaches the page first and the blur
    is asked for when the page's answer comes back, after the keys typed meanwhile have been
    counted as before it. Those still lose their focus to a late blur, as before this change.
    (Since changed: `i` and `gi` keep theirs; see "Follow-up: keys sent together with Esc".)

### Security and privacy

The child keeps no key, only a count and up to 16 weak references to elements of its own
document, until its next blur. It counts trusted keydowns only, from a listener outside the page,
so a page can neither add to the count nor hide a key from it; by moving focus between its own
frames it can at most make a frame count more for one blur, which keeps the focus that frame has
in normal mode. The `keys` field goes from the parent to the child; a compromised content process
could skip any blur already, so the field gives it nothing. A kept focus decides the mode through
an ordinary focus report under rules K1 and K4 in
[docs/security/13-page-modes.md](../security/13-page-modes.md): a page's own
focus after `Esc` stays in normal unless a key the page got ended the hold, as before.

### Tests

`tests/browser/browser_vimma_insert_focus.js`, with the page's process kept busy for half a second
so that the keys and the blur wait there together:

- `tab_right_after_esc_on_a_busy_page_keeps_its_focus` (failed every run before the change),
- `tab_right_before_esc_on_a_busy_page_is_blurred` and
  `a_key_right_after_esc_on_a_busy_page_still_blurs` (guards: a key before `Esc`, and a key after
  it that moves no focus). The first checks only a run in which the page had the `Tab` before the
  blur.

### Docs and changelog

- `docs/security/13-page-modes.md`: rule K4 names the three tests.
- `CHANGELOG.md`: a Fixed line, added by the maintainer at merge time.

## Follow-up: the caret on `i`

`i` and `gi` put the caret before the text of a field the page had filled
([#1522](https://github.com/vimma-browser/vimma/issues/1522)).

### Problem

A search results page fills its search field with the query. `i` focused that field, and the
caret landed before the query, so adding a word or deleting the query with backspace took a move
to the end first. A hint on the field (`f`) did the same.

### Behaviour

9. **`i`, `gi` and a hint put the caret at the end of a field the user has not been in.** When
   one of them focuses a text field (`input`, `textarea`) or an editor (`contenteditable`) that
   the user has not been in during this visit to the page, and the field's caret is still where
   a focus leaves it (collapsed at the start of the text), the caret goes to the end of the text:
   in an editor, inside its last block, so typed text joins its last line, and after a
   non-editable element that ends it (a mention chip), never inside one. The caret is scrolled
   into view. A field the user has
   been in keeps its caret: `i` back to the field the user left mid-text resumes there, as Vim's
   `gi` resumes where insert stopped. A field the page focused on its own counts as not been in
   until the user presses a key in it or clicks it. A field whose page moved the selection on
   focus (a search box that selects its text) keeps that selection.

### Research

- **Firefox.** A value from markup leaves a field's selection at 0, and a scripted `focus()` does
  not move it (the red runs of the tests below, Firefox 160.0.1). Setting `value` from script
  moves the caret to the end of the new value (HTML, the `value` attribute's "value" mode), which
  is why a field a page fills from script already worked.
- **Firefox.** `HTMLInputElement.setSelectionRange` throws for types without a selection
  (`email`, `number`), whose `selectionStart` is null, and `nsIEditor.endOfDocument` "Sets the
  selection to the end of the last leaf child/descendant or the root element"
  (`editor/nsIEditor.idl:411-416`, Firefox 160.0.1) for any text editor, which the chrome-only
  `editor` attribute of an input or textarea reaches (`MozEditableElement`,
  `dom/webidl/HTMLInputElement.webidl:214-219`); its `selection` is the field's own.
- **Firefox.** For an HTML editor, `endOfDocument` acts only when the whole document is editable
  (`HTMLEditor::CollapseSelectionToEndOfLastLeafNodeOfDocument`,
  `editor/libeditor/HTMLEditor.cpp`), so a `contenteditable` element gets no help from it. That
  function puts the caret at the end of the last leaf when it is text or a container, and before
  it otherwise (a `<br>`). A caret collapsed after an element's last block (what
  `Selection.collapseToEnd` after `selectAllChildren` gives) makes typed text a new line after
  that block (`gi_puts_the_caret_at_the_end_of_an_editor_s_last_block`).
- **Firefox.** A focus not made with the mouse scrolls the element into view and then, for an
  input or textarea, its selection, with its ancestors (`nsFocusManager::ScrollIntoView`,
  `dom/base/nsFocusManager.cpp`, `ScrollSelectionIntoViewAsync(ScrollAncestors::Yes)`). That
  scroll runs after `#focus` returns, so it shows the caret `endOfDocument` placed: a textarea
  taller than its box shows its last line, and the page scrolls too when the caret is off screen,
  as for any focus (`gi_scrolls_a_long_textarea_to_its_caret`). A field that already had focus
  gets no such scroll. A `contenteditable` element gets only the first part: its box comes into
  view, and in an editor taller than the view its end stays off screen
  (`gi_scrolls_the_caret_at_the_end_of_a_tall_editor_into_view` failed without a scroll of its
  own).
- **Firefox.** `HTMLEditUtils::GetLastLeafContent` with `TreatNonEditableNodeAsLeafNode` takes a
  non-editable element in an editor as a leaf (`editor/libeditor/HTMLEditUtils.h`). A caret
  inside one, such as a mention chip (`contenteditable="false"`), is not editable
  (`EditorBase::IsSelectionEditable`), and typing there does nothing.
- **Vim.** `i` inserts before the cursor, and `gi` where insert last stopped (`:help gi`). A
  browser field has no cursor of its own until the user puts one there, so the end of the text,
  where Vim's `A` appends, is the useful place.

### Design

The child keeps a `WeakSet` of the editable elements the user has been in (`#userFields`): the
focused field on every trusted `keydown` the page gets (Vimma's own keys in normal mode never
reach the page), a field that takes focus while the page handles the user's input (a click,
`Tab`; not Vimma's own `#focus`, not an agent's press), and a focused field a trusted
`mousedown` lands in. `#focusLast`, `#focusInput` and a hint on an editable field call
`#focusAtEnd`. It focuses the field and, when the field took focus, is not in the set, and its
caret is collapsed at the start of the text (`atStart`), moves the caret to the end:

- `input`, `textarea`: the field's editor's `endOfDocument`, checked against the editor's own
  `selection`;
- an element with `isContentEditable`: one `Selection.collapse` at the end of its last leaf
  (`endOfLastLeaf`, after `HTMLEditor`'s rule above), then the document's selection controller
  scrolls the caret into view. The walk skips collapsible white space between blocks, elements
  that are not rendered (`checkVisibility`) and elements whose content is not the editor's text
  (`script`, `style`, `template`, `textarea`, `select`, `iframe`, `object`, `svg`, `math`); it
  stops at a non-editable element and puts the caret after it, and before a void leaf (`<br>`).
  Collapsible white space before the first block also counts as the start;
- anything else (a `select`, an embed): nothing.

### Decisions

15. **The end of the text, not a select-all,** because the common next steps on a filled field
    are adding to it and deleting it with backspace, and both work from the end; a select-all, as
    `Tab` into a field gives, makes the first typed key replace the text, which is the wrong
    default for adding a word to a query.
16. **Only a field the user has not been in,** because a caret the user placed is the place they
    chose, and `i` is how they return to it after scrolling. "Been in" is a key, a click or a
    focus from the user's input, not a focus alone, so that a field the page focused on load, or
    one Vimma's own `i` focused before the user typed, still gets the end on the next `i`.
17. **Per document,** as the child actor is: a new visit to the page starts with no field been
    in, and a page restored from the back-forward cache keeps its set with its fields.
18. **A hint on a field does the same,** because a hint focuses the field from a message, not
    with a click at a point in its text, so the caret it leaves is the one `i` left before this
    change: at 0 in a filled field. The hint is how a user picks the second search box on a page,
    and the reason for the end of the text holds there too.
19. **Only a caret still at the start moves,** because a page that answers focus by selecting the
    text, or by placing the caret itself, chose that state for its field; the start of the text
    is what a focus alone leaves, so it is the only state Vimma takes as nobody's choice.

### Security and privacy

The set holds weak references to elements of the child's own document, filled from trusted
events only; nothing new crosses to the parent. A page can move the caret of its own fields at any
time already, so a page that tricks the set (by moving focus as the user types) changes nothing
it could not change itself.

### Tests

`tests/browser/browser_vimma_insert_focus.js`, fixture `file_vimma_insert_caret.html` (an input,
a textarea, two contenteditable editors (inline text, and two paragraphs), an email input, an
input whose page selects its text on focus, a textarea taller than its box, an editor ending in a
non-editable chip and an editor taller than the window, each with text from markup):

- Failed before the change: `i_puts_the_caret_at_the_end_of_a_prefilled_field` (typed text
  follows the field's text), `gi_puts_the_caret_at_the_end_of_a_prefilled_textarea`,
  `gi_puts_the_caret_at_the_end_of_an_editor`,
  `i_puts_the_caret_at_the_end_of_a_last_field_the_page_focused`,
  `gi_puts_the_caret_at_the_end_of_an_editor_s_last_block`,
  `a_hint_on_a_prefilled_field_puts_the_caret_at_the_end`,
  `gi_keeps_the_selection_a_page_makes_on_focus`.
- Failed while the walk entered non-editable elements and the editor's caret got no scroll:
  `gi_puts_the_caret_after_a_non_editable_chip_at_an_editor_s_end` (the caret went into the chip
  and typing did nothing), `gi_scrolls_the_caret_at_the_end_of_a_tall_editor_into_view`.
- The "been in" marks, each test failing when its mark is removed (checked by removing it):
  `i_keeps_a_caret_the_user_moved_to_the_start_with_keys` (the `keydown` mark),
  `i_keeps_a_caret_a_click_into_the_field_put_at_the_start` (the mark for a focus from the user's
  input), `i_keeps_a_caret_a_click_put_at_the_start_of_a_field_the_page_focused` (the `mousedown`
  mark). Each leaves the caret at 0, the only caret `i` would move.
- Guards: `i_keeps_the_caret_the_user_left_in_the_last_field`,
  `gi_puts_the_caret_at_the_end_of_an_email_field`, `gi_scrolls_a_long_textarea_to_its_caret`.

### Docs and changelog

- `docs/guide.md`, "Normal and insert mode": where the caret goes on `i`, `gi` and a hint.
- `CHANGELOG.md`: from the commit.

## Follow-up: keys right before Esc

Letters typed just before `Esc` were sometimes lost
([#1873](https://github.com/vimma-browser/vimma/issues/1873)): `browser_vimma_popups.js` typed `y`
and `n` into a field, then `Esc`, and the field held only `y`, once on the macOS runner.

### Problem

On a busy page the keys typed into a field and `Esc`'s blur reach the page's process together.
The process usually runs the keys first, but not always: within a refresh interval of its last
paint it runs messages ahead of input, and a letter typed into a field makes the page paint. The
blur then took the field's focus before the last keys, which went to the page's body and were
lost. Under CPU load (two CPUs, four busy loops) the popups test lost the `n` in 1 of 20 runs.

### Behaviour

10. **Keys typed before `Esc` reach the field first.** In a page of a content process, every key
    the user typed before `Esc` in insert, and that the page gets, is handled before `Esc`'s blur:
    a letter lands in the field it was typed into, also on a busy page. Keys typed after `Esc`
    keep behaviour 8.

### Research

- **Firefox.** The content process gives input tasks a priority below normal tasks while
  `nsRefreshDriver::GetNextTickHint` has a time, that is within a refresh interval of its last
  refresh, and no vsync task waits
  (`InputTaskManager::GetPriorityModifierForEventLoopTurnForStrictVsyncAlignment`,
  `xpcom/threads/InputTaskManager.cpp`, Firefox 161.0). Keys are input (`[Priority=input] async
RealKeyEvent`, `dom/ipc/PBrowser.ipdl`) and `Vimma:Blur` is a `JSWindowActor` message of normal
  priority, so a blur received after the keys can run before them. A message channel keeps the
  order of its messages within one priority only (`MessageChannel::RunMessage`).
- **Firefox.** A task dispatched with `nsIRunnablePriority.PRIORITY_INPUT_HIGH`
  (`Services.tm.dispatchToMainThread`) is queued with the key events (`InputTaskManager`), and
  tasks of one priority run in the order they were queued (`Task::PriorityCompare`,
  `xpcom/threads/TaskController.h`): it runs after every key event the process has received.
- **Firefox.** A key's keypress, which types its letter, is an event of its own, sent right after
  its keydown: a page can have had the keydown and not yet the keypress.
- **Measured.** Logged in the popups test under load: when the letter was lost, the blur arrived
  with one of the two keydowns counted, or with both counted and the second key's keypress still
  to come.

### Design

- **The child holds the blur while a key may be on its way.** `Vimma:Blur` carries the keys the
  parent let through before it (`keys`, behaviour 8). When the child has counted fewer keydowns,
  or as many with no `keyup` since the last one (its keypress comes before any later key event),
  it holds the blur and dispatches it as a task of input priority, which runs after the key events
  the process has already received. Otherwise it blurs at once, as before.
- **The child hears keyups.** It listens to trusted `keyup` in the capture phase, outside the
  page, without creating the actor, as it does to `keydown`.
- **Vimma's messages wait behind a held blur.** A message from the parent that comes while a blur
  is held, or while earlier ones wait, waits as a task of the same priority, in order: `i` right
  after `Esc` focuses its field after the blur, and `j` scrolls after the keys typed before `Esc`
  are in. A query's answer comes when it has run. A blur that waited so runs at once when its turn
  comes: the keys sent before it have run, and holding it again would put it behind the messages
  that came after it.
- **Three messages do not wait** (decision 24): a find's anchor and step, and the paint question.
  The anchor reads focus; a blur still to come counts as done for it, since the user has left the
  field.
- **A held blur is a blur that arrived late.** It sets the blur generation and compares the key
  counts (behaviour 8) when it runs: focus reports from keys typed before `Esc` carry the older
  generation, and the parent sets them aside, as it does for a blur still on its way.
- **A page of the parent process is unchanged.** It gets no `keys` and blurs at once: the parent
  has handled its keys before it sends the blur.

### Decisions

20. **The blur waits in the page's process,** because only that process knows which key events it
    has run. Rejected: the parent waiting for the page's reply to each key, because asking for a
    reply holds Firefox's own shortcuts for that key until the page answers.
21. **Only while a key may be on its way,** because another actor's message sent after a held
    blur (a test's read through SpecialPowers, one of Firefox's own actors) can run before it, as
    keys can; a blur with no key pending keeps its place among the messages, as before. A key
    still held down when `Esc` comes has sent no keyup, and `Esc` in normal mode blurs before its
    own keyup, so holds are common. Each costs one task, and Vimma's messages to the page (a
    scroll, hints, an agent's read) wait meanwhile for the input it has already received.
22. **One task of input priority, not a wait for a count,** because a key the parent counted may
    never reach the page (decision 13); the task waits only for input the process already has,
    so a blur is never held longer than that.
23. **Vimma's later messages wait, rather than run the held blur first,** because a message that
    ran it first (the scroll of a `j` typed right after `Esc`) would take the field's focus before
    the keys still on their way, as the blur did before this change.
24. **A find's anchor and step and the paint question do not wait,** because each must reach the
    page before a message of another actor that the parent sends after it on the same channel:
    the Finder's own ([#1307](https://github.com/vimma-browser/vimma/issues/1307),
    [#442](https://github.com/vimma-browser/vimma/issues/442)), and the window's new size
    (native-swap), which a waiting paint question would see before it asked. None moves focus.
    The anchor can then come before a scroll that still waits: after `Esc`, `G` and `/` within one
    drain of input on a busy page, the find starts from where the page was before `G`. A
    `Vimma:PdfOp` jump also goes out before pdf.js's own find, and it waits, because pdf.js
    scrolls to its match later.

### Security and privacy

The child keeps one more flag: whether a trusted keyup has come since its last keydown. A page can
neither make nor hide a trusted event, so it cannot hold the blur, and a held blur, with the
messages behind it, waits only for input the process has already received. While it waits the parent
is already in normal mode, and the page's focus reports carry the older blur generation, which the
parent sets aside under rule K4 in [docs/security/13-page-modes.md](../security/13-page-modes.md). A
compromised content process could skip any blur already.

### Tests

- `tests/browser/browser_vimma_insert_focus.js`,
  `keys_right_before_esc_on_a_busy_page_reach_the_field`: the page paints frames that take most of
  each refresh interval, and the test types `ab` and `Esc` at a refresh of its window, so that the
  keys and the blur wait in the page's process together within a refresh interval of its last
  paint. It failed 7 of 7 runs before the change (the blur ran before both keys, the field stayed
  empty) and passed 7 of 7 after.
- `a_vimma_key_right_after_esc_on_a_busy_page_comes_after_the_keys`: the same with `j` right after
  `Esc`; both keys reach the field before the page scrolls. On `main` it failed 1 of 3 runs, and 1
  of 6 with a version that ran the held blur at Vimma's next message (decision 23); it passed 8 of
  8 with the change.
- `a_blur_queued_behind_a_held_one_runs_before_the_messages_after_it`: with a key held down and the
  page painting busy frames, the test sends two blurs and `i`'s focus as the parent does; `i`'s
  focus stays. With a version that held a queued blur again it failed 4 of 8 runs; it passed 8
  of 8 after.
- The three messages that do not wait (decision 24) have no test of their own: whether one that
  waited would come after another actor's message depends on whether the page runs input or
  messages first at that moment, which a test cannot set. A test that sent the anchor during a
  hold saw it run first in only 3 of 8 runs, with the change.
- `tab_right_before_esc_on_a_busy_page_is_blurred` now always checks that the `Tab` ran before the
  blur; it allowed a run in which the blur came first, which behaviour 10 rules out.
- `tests/browser/browser_vimma_popups.js`, `keys_typed_in_a_field_or_the_command_line_are_theirs`:
  waits for `Esc`'s blur before it reads the field, since its read is a message too and could
  run before the keys.

### Docs and changelog

- `docs/security/13-page-modes.md`: rule K4 names the test.
- `CHANGELOG.md`: from the commit.

## Follow-up: keys sent together with Esc

`gi` and `Esc` sent together (`vimma-ctl send-keys "g i esc"`, or a very fast typist) left the tab
in insert with nothing focused, and every key after it went to the page until the next `Esc`
([#2060](https://github.com/vimma-browser/vimma/issues/2060)). `Esc` then `i` sent together ended
the same way.

### Problem

`Esc` in normal mode goes to the page first, and Vimma blurs the page once the page's reply to the
key comes back ([firefox-keys](firefox-keys.md) decision 6; [m1-core-logic](m1-core-logic.md),
§ Esc). Keys pressed around it
take effect before that reply:

- **`gi` then `Esc`.** `gi` asks the page to focus a field (`Vimma:FocusInput`) before the `Esc`
  goes to it. The page focused the field first: its focus report entered insert, and `gi`'s answer
  entered explicit insert. The reply to `Esc` came next, and its blur took the field's focus but
  left the mode, since the key was pressed in normal mode; the blur's own report found explicit
  insert on the same document and changed nothing (behaviour 1).
- **`Esc` then `i`.** `i` enters explicit insert in the parent at its keydown and asks the page to
  focus its field, before the page's reply to the `Esc`. The blur, sent after that reply, reached
  the page after `i`'s focus and took it: explicit insert, nothing focused.

### Behaviour

11. **Keys sent together with `Esc` keep their order.** The last of them decides: after `gi` then
    `Esc` the tab is in normal mode with nothing focused in the page, as after `Esc` alone; after
    `Esc` then `i` or `gi` the tab is in insert with the key's field focused, as after that key
    alone. This holds whatever the page's process did first, also when the keys come from a
    script. `gi` after `Esc` on a page with no field focuses nothing and leaves the `Esc`'s blur
    undone: a link or button that `Tab` focused keeps its focus. Clicks, `Tab` and hints after the
    `Esc` lose their focus to its blur, as before (decision 14), and the login key is not ordered
    against `Esc` (decision 27). (Since changed: the login key keeps its order with `Esc` as `gi`
    does; see decision 38. Since changed too: a key bound to an add-on's command or button in
    `[addons.keys]` keeps its order with `Esc` as `i` does, so that a menu it focuses in the page
    stays in insert when the page answers the `Esc` after the key ran.)

### Research

- **Firefox.** A key event for a remote page is sent with input priority and a `JSWindowActor`
  message with normal priority (behaviour 8's research), and both come back to the parent in the
  order the page's process sent them. With `g`, `i` and `Esc` synthesized in one go, the page ran
  `Vimma:FocusInput` before the key every time, in a mochitest on Firefox 161.0
  (`gi_and_esc_sent_together_end_in_normal` failed in each run before this change), and with
  `Esc` then `i` it ran the key first and `i`'s focus second, before the blur
  (`esc_and_i_sent_together_end_in_insert`, likewise).
- **Vimma.** The parent sees every key at its keydown, in the order typed, before any of the
  page's answers: only there can it tell a key pressed before `Esc` from one pressed after.

### Design

- **`Esc` in normal mode counts at its keydown.** The host's count of the user's Escs per tab,
  which `gi`'s late answer reads (it enters explicit insert only when no `Esc` came since its key),
  now counts this `Esc` when it is pressed, not when its blur runs, also when the page then takes
  the `Esc` (a dialog that closes on it). `gi` pressed before it then enters no explicit insert on
  its answer, though its field's focus report entered insert.
- **Keys that ask for insert are counted too.** `i` and `gi` count per tab at their key. The
  keydown of `Esc` in normal mode notes that count.
- **The blur compares.** When the page's reply to that `Esc` comes back and the count has not
  changed, the tab leaves insert at once (from `gi`'s focus report, a click's) and the page is
  blurred, as before. When it has changed, a key asking for insert came after the `Esc`: the blur
  is skipped, and that key's insert and focus stay.

### Decisions

25. **The parent's key order decides, not the page's,** because the user typed the keys in that
    order and the page's process may run a message before a key or a key before a message
    (behaviour 8's research). Rejected: ending insert on the blur's own focus report, because
    explicit insert ignores the reports of its document (behaviour 1), and a report cannot tell
    whose insert it is.
26. **A key asking for insert after `Esc` skips the blur,** because the blur would only take the
    focus that key gave; the hold of `Esc` (behaviour 6) has nothing left to hold, since that key
    is the user's next action, which ends it. Rejected: blurring and then focusing the key's field
    again, because the page would see a blur and a focus the user never made.
27. **The login key is not ordered against `Esc` here,** because it enters insert only once its
    manager or Firefox's store answered, and the login guard already decides what an `Esc` does
    to its wait ([keyboard-logins](keyboard-logins.md), behaviour 17); ordering it belongs with
    that guard. It is not counted, so it behaves as before this change. (Since changed: it is
    ordered as `gi` is; see decision 38.)
28. **Only `i` and `gi` keep their insert, not any insert entered after `Esc`,** because Esc in
    normal mode sets no hold before the page's reply: an insert the page's own focus entered
    meanwhile would count as the user's. The insert-mode path (`_escapeReplied`) can keep any
    later insert, since its hold is on from the keydown.

Decision 27 is replaced by:

38. **The login key keeps its order with `Esc` as `gi` does,** because its insert came after an
    `Esc` pressed right after the key: the key focuses its field and enters insert only once the
    frames, the logins' count and the field have answered, and `gl` then `Esc` ended in insert,
    with the field focused or with nothing focused, keys going to the page. The key is counted at
    its keydown as a key asking for insert, and reads the count of Escs when it answers. After
    such an `Esc` it does not focus the field if it has not yet; if it has (the page ran the
    focus first), it enters no insert and leaves the tab in normal with the page blurred, as that
    `Esc` would, since the `Esc`'s blur may have reached the page before the focus. A key asking
    for insert after the last `Esc` (`i`, `gi`, another login key) keeps its own insert and
    focus. A field that took focus after the key keeps the login wait from ending by its time
    ([keyboard-logins](keyboard-logins.md) decision 22), also when the `Esc` took that focus away,
    since a manager may have drawn its list on it. An `Esc` before the key leaves the key's insert
    and focus alone, as behaviour 11 says; a key that then refuses (no login field, no saved login)
    leaves that `Esc`'s blur undone, as `gi` on a page with no field does. A manager's run needs
    nothing more: the field it focuses is the page's own after the `Esc`'s blur, which the hold of
    behaviour 6 keeps in normal mode. Rejected: leaving it to the login guard (decision 27),
    because the guard decides what an `Esc` in insert mode sends the page, not the order of the
    key's own insert. Rejected: focusing the field and only skipping the insert, because Firefox's
    list would then stay open, its first login selected, under keys that are Vimma's.

### Security and privacy

Both counts are the parent's, from the user's trusted keydowns and Vimma's own runners; no message
from a content process changes them. A page can neither enter insert nor keep it through this:
the blur is skipped only for a key of the user's that asked for insert, and an insert a page's
focus entered before the reply still ends. Rule K4 in
[docs/security/13-page-modes.md](../security/13-page-modes.md) names the tests.

### Tests

`tests/browser/browser_vimma_insert_focus.js`, all three failing before this change:

- `gi_and_esc_sent_together_end_in_normal`: `g`, `i` and `Esc` in one go; the tab ends in normal
  with nothing focused, and `j` scrolls.
- `esc_and_i_sent_together_end_in_insert`, `esc_and_gi_sent_together_end_in_insert`: `Esc` then
  `i`, or `2gi`, in one go; the tab ends in insert with the key's field focused, and typed text
  goes into it.

Decision 38, in `tests/browser/browser_vimma_login_fill.js`, the first two failing before it:
`the_key_and_esc_sent_together_end_in_normal` (`gl` then `Esc`),
`the_key_and_esc_sent_together_from_insert_end_in_normal` (`ctrl+b s` then `Esc` in a field), and
`esc_and_the_key_sent_together_end_in_insert` (a guard); in
`tests/browser/browser_vimma_login_fill_addons.js`, `the_key_and_esc_sent_together_end_in_normal`
(a manager's run, a guard).

### Docs and changelog

- `docs/guide.md`, "Normal and insert mode": keys typed in quick succession keep their order.
- `docs/security/13-page-modes.md`: rule K4 names the tests.
- `CHANGELOG.md`: from the commit.

## Follow-up: chat-style pages

Keyboard use of chat-style pages (a composer that is a `contenteditable` editor, dialogs that
close on `Esc`, search boxes that are roles rather than fields) found several cases where the
mode and the focus disagreed ([#2020](https://github.com/vimma-browser/vimma/issues/2020)). Each
lands as its own pull request; this section grows with them.

### Problem

- **`gi` with a search box that is not a field.** A `div` with `role="searchbox"`,
  `contenteditable="false"` and no `tabindex` (Zulip's left sidebar has one) counts as a text
  field by its role, and was the first field `gi` and `i` picked. It cannot take focus, but the
  child answered that a field had taken focus: the tab entered insert with the document's body
  focused, and every key went to the page's own shortcuts until `Esc`.
- **A composer that focuses itself again.** The Lexical playground's and Element's composers
  are a `div contenteditable role=textbox` whose `blur` handler focuses it again, at once, in a
  task or later. After `Esc` the hold kept the tab in normal mode, as behaviour 6 says. The
  user's next key that the page got ended the hold and was typed into the composer, but nothing
  read the focus again, so the tab stayed in normal: typing `hello did` scrolled with `h` and
  `l`, typed `e`, `o` and the space, and scrolled the message list with `d`.
- **A dialog that listens on itself.** Element's `ctrl+k` search is a `div role=dialog
tabindex=-1` with a focused field, and its `Escape` listener is on the dialog element, not on
  the document. `Esc` left insert and blurred the field, so focus went to the document's body;
  the second `Esc`, which the page has first, then went to the body too and never reached the
  dialog's listener. The dialog stayed open, and only a hint on its backdrop closed it.

### Behaviour

12. **`gi` and `i` pick only fields that can take focus.** A field that Firefox would not focus
    (an element with no `tabindex` that is neither a form control nor an editor) is skipped and
    not counted: on such a page `gi` focuses the first real field and `2gi` the second. `gi` enters
    insert only when the field it picked has focus afterwards; with no such field it says so and
    stays in normal mode, as on a page with no field. `i` with no such field is still the
    pass-through insert of behaviour 3.
13. **A key the page gets types on in the field the page focused.** After `Esc`, when the page
    has focused a field on its own (behaviour 6) and the user then presses a key that the page
    gets (one Vimma has no binding for, such as a letter typed into that field), the tab enters
    insert if a field has focus once the key is in, and the keys after it are typed there. Keys
    Vimma has bindings for stay Vimma's until then, as behaviour 6 says, and `Esc` never asks
    for it, so a second `Esc` still reaches a dialog that closes on it.
14. **`Esc` in a dialog leaves focus in the dialog.** When the field `Esc` leaves (or the
    element `Esc` in normal mode blurs) is inside an element with the role `dialog` or
    `alertdialog` that can take focus, that element takes focus instead of the document's body,
    so a second `Esc` reaches a listener on the dialog and closes it. The tab is in normal mode
    as after any `Esc`, also at the next key the page gets. A native `<dialog>`, a dialog that
    cannot take focus (no `tabindex`) and a dialog that is editable itself keep the blur to the
    body.

### Research

- **Firefox.** `nsIFocusManager.elementIsFocusable` checks "if given element (or potentially a
  descendant, see setFocus) is focusable" (`dom/interfaces/base/nsIFocusManager.idl`, Firefox
  161.0.1), after building the document's frames (`nsFocusManager::FlushAndCheckIfFocusable`,
  `dom/base/nsFocusManager.cpp`). A `div` with `contenteditable="false"` and no `tabindex` is
  not; an editor (`contenteditable`) is.
- **Vimma.** `#focusInput` (`actors/VimmaChild.sys.mjs`) answered `true` whenever it found a
  candidate, although `#focusAtEnd` reported that the element had not taken focus.

### Design

For behaviour 13: when the hold drops a `focusin` report, the host marks the tab (`heldFocus`). A keydown the host
lets through to the page in that tab (the place that already ends the hold, decision 8), other
than `Esc`, asks the focused frame to report its focused element again
(`Vimma:ReportFocus`, no data); the child answers with an ordinary `focusin` report, which the
parent handles by the usual rules, now that the hold is gone. Any other end of the hold (the
user's focus report, a click, entering insert, a new `Esc`, a new document) clears the mark.

For behaviour 14: the child's blur (`#blur`, `actors/VimmaChild.sys.mjs`) looks for the nearest
dialog around the focused element, across shadow roots. When it is a role dialog that is not
editable and that the focus manager can focus, it focuses it (`preventScroll`) instead of
blurring the element, and reports that focus as a `recheck`, not a `focusin`; if the element
still has focus after that, it is blurred as before.

### Decisions

29. **Skip what cannot take focus, before counting,** because a field nobody can type into is not
    one a count should land on: `2gi` on Zulip would otherwise reach the first real field, and
    `gi` nothing. Rejected: trying candidates in order until one takes focus, because a focus
    has side effects on the page (its `focus` handlers, a scroll), and a count must name the
    same field each time.
30. **The answer is whether the field has focus,** not whether one was found, because the parent
    enters explicit insert on that answer, and explicit insert with nothing focused is the state
    behaviour 1 cannot get out of without `Esc`.
31. **Ask the frame again rather than replay the report the hold dropped,** because focus may
    have moved since that report (the page's own script, a `Tab` the key itself made), and only
    the frame knows what has focus now. A report that follows the key's own focus change comes
    after it from the same frame, so the last one decides.
32. **Only after a report was dropped,** because otherwise every key the page gets in normal
    mode would cost a message, and with no dropped report the focus reports already in hand
    describe the page.
33. **Not on `Esc`,** because `Esc` in normal mode reaches the page first and is the user's way
    out: a field the page focused must not put the tab in insert on it.
34. **The dialog, not the body,** because a key event's target is the focused element, and a
    dialog's own `Escape` listener hears only keys from inside it; the dialog is the element
    the page itself made focusable for that, and a focus trap that pulls focus back when it
    leaves the dialog is satisfied too, so there is no refocus to hold against. Rejected:
    sending the second `Esc` to the dialog's element from Vimma, because a key Vimma aims at an
    element would be one the user did not press there.
35. **Not a native `<dialog>`,** because the browser closes a modal one on `Esc` from wherever
    focus is (its cancel), so moving focus would change nothing but the page's focus events, and
    the trap test page (`file_vimma_insert_trap.html`) would stop pulling focus back.
36. **Not an editable dialog,** because focus on it would put the tab back in insert at the next
    key the page gets (behaviour 13), a focus Vimma made, not the page.
37. **The dialog's focus is a `recheck`,** because a recheck can only leave insert and the hold of
    `Esc` never sets it aside; as a `focusin`, on a site whose every focus counts as a field
    (`[sites] insert = "always"`), it would be set aside and then take the tab back to insert at
    the next key the page gets. Only the dialog's own focus is reported so: a field a page's handler
    focuses from it is the page's focus after `Esc`, which a key the page gets then types into
    (behaviour 13).

### Security and privacy

Nothing new crosses between processes: the child asks the content process's focus manager about
an element of its own document, and the answer it sends is the same boolean as before, now false
in more cases. A page cannot use this to enter insert. It can make `gi` skip an element of its
own, or, by moving focus away in its field's `focus` handler, leave the tab in normal mode with
the notice; a false answer is the safe direction, since no field has focus then.

The parent sends a message with no data to the frame the tab's focus is in, which a page cannot
cause: only a key the user pressed, that the parent let through to the page, sends it, and only
once after the hold dropped a report. The child's answer is an ordinary focus report under rule
K1 (only the focused frame may report). A page can now have its field take the user's typing
after the user's first unbound key, where before it took only that key; the hold still keeps
the user's bound keys Vimma's until then, and the status bar shows the change to insert. Rule
K4 in [docs/security/13-page-modes.md](../security/13-page-modes.md) states it and names the
test.

For behaviour 14 the page sees its dialog take focus, with its `focus` and `focusin` events,
where it saw the body take it, from the same `Esc`; the page could already focus any element of
its own from its field's `blur` handler. The dialog is never editable (decision 36) and its focus
is reported as a recheck (decision 37), so the tab stays in normal, also at the next key the page
gets, on every site. Only an element the page marked as a dialog and made focusable is focused,
never one outside the focused element's ancestors or its frame.

### Tests

`tests/browser/browser_vimma_normal_extras.js`, a page with that search box before two inputs:

- `gi_and_i_skip_a_field_that_cannot_take_focus`: `i`, `gi` and `2gi` focus the first and second
  input and enter insert. It failed before the change (`i` left the body focused).
- `gi_with_only_a_field_that_cannot_take_focus_stays_normal`: `gi` says there is no text field and
  stays in normal mode. It failed before the change (the tab entered insert).

`tests/browser/browser_vimma_insert_focus.js`,
`a_key_the_page_gets_after_esc_types_on_in_the_field_it_refocused`, with
`file_vimma_insert_chat.html` (a message list above a composer that focuses itself again on
`blur`: at once, in a task, or 400 ms later): `i`, `ab`, `Esc`, the page's refocus, then `z`
(unbound) enters insert and `jd` is typed into the composer, and the list does not scroll. It
failed before the change (the tab stayed in normal after `z`).
`after_esc_a_page_refocusing_its_field_stays_in_normal` guards decision 33: it failed while `Esc`
asked for the focus (the second `Esc` entered insert).

`esc_esc_closes_a_dialog_that_listens_on_itself`, with `file_vimma_insert_dialog.html` (a
`div role=dialog tabindex=-1` whose search field has focus on load, with its `Escape` listener
on the dialog): `Esc` then `Esc` closes the dialog, in normal mode. It failed before the change
(the dialog stayed open). The native `<dialog>` of `file_vimma_insert_trap.html` keeps its
tests (`after_esc_a_page_refocusing_its_field_stays_in_normal` and
`after_esc_on_a_trapping_page_i_click_and_tab_enter_insert` failed while a native dialog took
focus too, decision 35). `esc_in_an_editable_dialog_leaves_no_editable_focus` (`?editable`) and
`esc_in_a_dialog_on_an_always_site_stays_in_normal` (`insert = "always"` for the page's site):
after `Esc`, a key the page gets leaves the tab in normal. Both failed with a first version that
focused any focusable role dialog and reported its focus as a `focusin` (the key entered
insert). `a_field_the_dialog_hands_focus_to_takes_the_keys_after_a_page_key` (`?redirect`, whose
dialog focuses its second field when it takes focus): after `Esc`, a key the page gets enters
insert in that field. It failed while every focus during the dialog's focus was reported as a
`recheck`.

### Docs and changelog

- `docs/guide.md`, "Normal and insert mode": after `Esc`, a key typed into a field the page put
  focus back to carries on typing there.
- `docs/guide.md`, "Normal and insert mode": in a dialog, `Esc` leaves focus on the dialog.
- `docs/security/13-page-modes.md`: rule K4.
- `docs/security/13-page-modes.md`: rule K4.
- `CHANGELOG.md`: from the commit.

## Open questions

None.

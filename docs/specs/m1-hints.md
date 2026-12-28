# Spec: m1-hints

Status: implemented · Milestone: M1 · Area: actors
(`src/browser/base/content/vimma/actors/`), host (`host/VimmaHost.sys.mjs`), ui
(`ui/hint-overlay.mjs`). Builds on [m1-actor-insert-scroll](m1-actor-insert-scroll.md) (the
actor pair) and [m1-core-logic](m1-core-logic.md) § Hints (labels, order, keys).

## User story

As a user, `f` puts a short label on everything I could click in the page on screen. Typing a
label follows the link, presses the button, or focuses the text field (and I am in insert).
`F` does the same for links only and opens the link in a new tab in the background. `Backspace`
takes back a key and `Esc` leaves hint mode. The page cannot tell that hints were shown.
(Since changed: background-tab hints moved from `F` to `gF`, and `F` starts element focus;
[element-focus](element-focus.md), decision 2.)

## Scope

- `actors/hint-collect.mjs`: target collection in one frame (content process).
- `actors/VimmaChild.sys.mjs`: `Vimma:CollectHints` and `Vimma:ActivateHint`.
- `actors/VimmaActors.sys.mjs`: `collectHints` (merges frames), `activateHint`,
  `openInBackground`, `cancelHints`. (Since changed: `openInBackground` is
  `openInNewTab`, which also opens in the foreground; docs/specs/follow-link-switch.md.)
- `packages/vimma-core/src/hints.mjs`: `parseHintReply` and `HINT_REPLY_MAX_*`, the strict
  check of a collection reply (unit tests in `test/hints.test.mjs`).
- `ui/hint-overlay.mjs`, `themes/shared/vimma/hints.css`: labels drawn in chrome.
- `host/VimmaHost.sys.mjs`: `hint.follow` (`f`), `hint.follow_new_tab` (`F`), `hint.cancel`
  (`Esc`, the dispatcher's `hint` mode); every other key in hint mode goes to core `hintKey`.
- Charset `asdfghjkl` (core `DEFAULT_HINT_CHARS`); `[modal] hint_chars` waited for config (M5),
  which now hands it to the host (`VimmaHost` `settings.hintChars`).

## Tests (written first)

`tests/browser/browser_vimma_hints.js`, fixtures `file_vimma_hints.html` (every kind of
target, a link under a fixed header, links below the fold, an open shadow root),
`file_vimma_hints_frame.html` (cross-origin iframe from `example.org`) and
`file_vimma_hints_many.html` (2,000 links, `?dense` puts all of them in the viewport):

- `f` labels the 10 visible targets, one label each, prefix-free, all drawn in chrome; the
  covered link, the off-screen ones, plain text and a `visibility: hidden` link get none.
- A label follows the link (the location changes); one in the cross-origin frame navigates the
  frame only; one in a shadow root follows too.
- A label on a button or on a span with a click listener clicks it; mode stays normal.
- A label on an input focuses it and the tab enters insert (`j` then types). (Since changed: in
  a field the user has not been in, the caret goes to the end of its text;
  [insert-focus](insert-focus.md), "Follow-up: the caret on `i`".)
- `F` labels the 6 links only; a label opens a background tab with that URL, in the same
  container, and the tab itself stays.
- Typing the first key of the two-key labels leaves only those; `Backspace` brings all back;
  `Esc` removes the labels, mode is normal, and the page saw none of the keys.
- A MutationObserver in the page (document and shadow root, subtree, attributes) records
  nothing through `f`, a filter key and `Esc`; nothing with `vimma` in its id or class.
- `f` on a page with no targets stays in normal and the next key reaches the page.
- A cross-origin frame whose process spins for 3 s does not hold up the labels: they show in
  about 200 ms (assert < 1,500 ms) without the framed link, and a label still follows.
- At 150 % page zoom each label's chrome-space left and top match its target's content rect
  times 1.5 (within 1.5 px).
- Two windows collecting at once both get their targets (the live collection is per window).
- 2,000 links: collection round trip under 1,000 ms all on screen and 250 ms down a long page
  (generous, against an order-of-magnitude regression; numbers under Performance), drawing the
  labels under 1,000 ms, all drawn, at most 4 keys each.

Red: before the implementation, all 10 tasks failed (`VimmaHost._hints is not a function`).
Mutation check: with the occlusion check off in `hint-collect.mjs`, the first task fails
(`11 == 10`, `covered has no label - "s" == "undefined"`) and so does `F` (`7 == 6`);
reverted.

Hardening. Red: the busy frame held the labels for 2,942 ms and they
included its link (`10 == 9`); two windows collecting at once voided the first
(`the first window got its targets - 0 == 10`); `parseHintReply` accepted duplicate frame ids
and a negative `ms`. The zoom task passed at once, so it was mutation-checked: without
`* zoom` in `hint-overlay.mjs` it fails (`button: label left - 92.7 <= 1.5`, three more);
reverted.

## Settled (2026-10-09, from the engine tree, Vimium and Tridactyl)

- **Collection in the child, per frame.** Each frame's `VimmaChild` collects in its own
  document, starting from one hit test over the viewport: `windowUtils.nodesFromRect` (an
  area version of `elementsFromPoint`). For event delivery every painted frame gets an item of
  its own, so each box's element is in the list, and the list is not retargeted, so elements in
  open and closed shadow roots are too. Off-screen, `display: none`, `visibility: hidden`,
  scrolled-away and `pointer-events: none` elements never reach the costlier checks. The first
  version walked every element of the document and its shadow roots; on a long page with 91 of
  2,000 links on screen the child went from about 25 ms to 2 ms idle. Candidates among the
  elements on screen:
  - _By what they are_ (the vocabulary of Vimium's `LocalHints` clickable check and Tridactyl's
    `HINTTAGS_selectors`; no code copied): `a[href]`, `button`, `input` (not hidden), `select`,
    `textarea`, `summary`, contenteditable roots.
  - _By behaviour_: `label`, `[onclick]`, `[onmousedown]`, `[tabindex]` ≥ 0, ARIA widget roles
    (`button`, `link`, `checkbox`, `radio`, `switch`, `tab`, `menuitem*`, `option`,
    `treeitem`, `combobox`, `textbox`, `searchbox`), and any element with a `click` or
    `mousedown` listener. Extensions cannot see listeners (Tridactyl wraps `addEventListener`
    in the page to find them); our privileged child asks `Services.els.hasListenersFor`
    (nsIEventListenerService, as devtools' event collector does), so nothing is injected into
    the page. `html` and `body` are never targets (React and jQuery delegate there). A
    behaviour target inside another target is dropped (a link's inner span), and a label whose
    control is itself shown is dropped (one hint per control). (Since changed: an element that
    is a target only by a listener or a non-negative `tabindex` no longer hides the targets its
    markup declares (a role, `label`, `onclick` or `onmousedown`), and gets no label of its own
    when it holds a menu, list, tree or tab entry, so a menu's item list with a click listener
    no longer swallows its entries, and a row that opens on click keeps its label next to its
    checkbox's (#329); described in `actors/hint-collect.mjs`. Since changed again: an element that is a target only by inference gives up its label to a shown part with a click or mousedown listener of its own; see "Follow-up: parts of a listening container".)
  - Not used: `cursor: pointer`. It needs a computed style for every element on screen, which
    is a large share of the budget with 2,000 on screen; left out of the prototype, so
    delegated click handlers without a role stay unhinted (Limits).
    (Since changed: an element whose click handler is on an ancestor is found by its pointer
    cursor or a roving tabindex, reading the cursor only for elements on screen that are
    targets by nothing else; see "Follow-up: delegated click handlers".)
- **Visible and in the viewport.** On screen per the hit test above; not `disabled`; the
  first client rect that meets the viewport (an inline link that wraps gets its first line on
  screen), clipped to it; and not covered: `elementFromPoint` (on the element's own document or
  shadow root) at the centre and at four inner corners must hit the element or a descendant. A
  fixed header, a cookie banner or a modal covers what is under it. The area hit test cannot
  replace this: with `onlyVisible` it drops an item only when one opaque item covers the whole
  queried area (`nsDisplayList.cpp`, `mHitOccludingItem`), so for the viewport it drops nothing.
  (Since changed: the area hit test checks a `clip-path` only at the area's centre, so the
  elements on screen inside an element with a `clip-path` that it left out are found by a walk
  and left to the occlusion check; see "Follow-up: controls under a clip-path".)
- **Frames.** The child reports its visible `<iframe>`/`<frame>` elements as
  `{ browsingContext id, content-box rect }`. The parent queries those frames' children (in
  their own processes for cross-origin frames), offsets their rects by the frame's origin and
  clips them to the frame's visible rect. So same-origin and cross-origin frames work alike, up
  to 8 levels deep and 64 frames per document, each frame at most once. A subframe that has
  not answered in 150 ms (`vimma.hints.frameTimeoutMs`) is left out and the others' labels
  show: a busy or hung frame process (a 3 s loop, tested) no longer holds hint mode, and the
  keys typed meanwhile, for seconds. The top frame gets 2 s. The live collection is per window,
  so `f` in one window does not void another window's collection in flight.
- **Rendering in chrome.** The labels are a `<div id="vimma-hints">` appended to the tab's
  `.browserStack` (a XUL stack, so the layer covers exactly the `<browser>`, also in split
  view), `pointer-events: none`, `overflow: hidden`. Rects go from content to chrome CSS pixels
  by the browser's `fullZoom`, read in the parent. The page cannot see, style, move or remove
  the labels, and a MutationObserver sees nothing (tested). A shadow-root overlay injected into
  the page was the alternative: the page can detect it (layout, `elementFromPoint`, focus)
  and break it with its own CSS (`all: initial` on `*`, `z-index` wars); we drop it.
  Colours: `--vimma-hint-bg` / `--vimma-hint-fg` (m5-core-config-and-theme) with the built-in palette's
  yellow as the fallback until M5 sets the tokens.
- **Messages.** `Vimma:CollectHints { gen, linksOnly }` → `{ targets: [{ id, rect, kind,
href? }], frames: [{ id, rect }], ms }`, and `Vimma:ActivateHint { gen, id }`. (Since changed:
  a wheel over the page while labels show sends the top frame `Vimma:HintsMoved { gen, x, y }`,
  which answers once the wheel's scroll has ended whether the labelled targets or the frames
  moved; issues #1308 and #1337; described under Limits, and in `actors/VimmaChild.sys.mjs`,
  `#hintsMoved`.) Both are queries the parent sends to a frame it chose; the child never
  starts a hint message, so the focused-frame rule of focus reports (m1-actor-insert-scroll)
  has no counterpart here: each reply comes from the frame that was asked. The parent runs
  every reply through core `parseHintReply` (`hints.mjs`, the counterpart of
  `parseDescriptor`), which returns a fresh
  copy with only the known fields or null, and never throws: caps of 5,000 targets, 64 frames
  and 8 KiB per href (`HINT_REPLY_MAX_*`, which the child also applies to its own reply, so a
  page with 65 frames loses its 65th, not all of them), unique non-negative integer ids,
  finite rects with positive size and coordinates under 10^6, `kind` in
  `link`/`input`/`click`, `href` a string (an SVG `<a>` sends none). A null reply drops that
  frame. A reported frame id is taken only when that `BrowsingContext`'s parent is the frame
  that reported it. Labels are made in the parent; content supplies only rects, so the worst a
  page can do is put labels in odd places inside its own content area. An activation goes to
  the target's frame only if that frame still has the same `WindowGlobalParent` as at
  collection; the child acts only if `gen` is its last collection's, and forgets the
  collection after one activation.
- **Activation in the child.** A text field (core `isEditable`, the same rules as insert)
  gets `focus()`, and the actor's `focusin` report enters insert. A `select` gets focus and
  `showPicker()` (which may need activation; Limits). Anything else gets `mouseover`,
  `mousedown`, `mouseup` (created by privileged code, so trusted) and `click()`, whose
  activation behaviour follows links (SVG elements, which have no `click()`, get a click
  event). `windowUtils.sendMouseEvent` would be a real pointer
  click, but Firefox 157 no longer has it outside tests.
  (Since changed: the label the user types is their gesture, so the child gives the target's
  document transient user activation for the press, with `windowUtils.setHandlingUserInput`,
  which calls `Document::NotifyUserGestureActivation` and marks the press as user input. A link
  with `target=_blank`, a button's `window.open`, `requestFullscreen` and a select's
  `showPicker()` now work as after a click, where before the pop-up blocker stopped them or the
  page refused them (issue #1303). Only `Vimma:ActivateHint` does this, which the parent sends
  for a label the user typed; an agent's click (mcp-forms F8) shares the press without it. A
  focus the page's click handler makes during the press counts as the user's
  (`isHandlingUserInput`), so a hinted button that focuses a field enters insert, also after
  `Esc` (insert-focus decision 6), as a mouse click on it does. That was already so before the
  activation: a trusted `click()` from the child runs its listeners in that state.)
  (Since changed: an agent's press through the same child, mcp-forms F8, dispatches the three
  mouse events through the page's own `dispatchEvent`, so the page sees them untrusted and a
  link takes no focus and shows no address in the user's window from them. A label the user
  types keeps them trusted, as described here. Issue #1321.)
- **`F`.** Links only (`a[href]`). The parent opens `href` with `openLinkIn(url, "tab",
{ inBackground: true })`, as the context menu's "Open Link in New Tab" does: the frame's
  document principal triggers the load, after `checkLoadURIWithPrincipal`, so a page cannot
  open what it could not link to; `http:`, `https:` and `file:` only (not `blob:`, `data:` or
  `javascript:`); same container
  (`userContextId`) as the tab; the frame's URL as referrer. Background always: plan §2 says
  "in new tab", and Tridactyl's `F` (`hint -b`) opens in the background too, so several links
  can be collected without leaving the page.
- **Host.** `f`/`F` set hint mode at once and keep keys typed while the children collect,
  then replay them. With no targets, back to normal (the status bar will say "no links", M2).
  Hint mode is modal: every key is a label key or ignored, never the page's. Another binding
  (a `ctrl+b` sequence) leaves hint mode first. A tab switch, a window resize, a mouse click in
  chrome or focus leaving the page leaves hint mode.
- **Performance** (lane, 16 threads, headless, 2026-10-09; the machine shared with other
  lanes' builds, load average 12-22, so only same-run comparisons mean much). Child time /
  round-trip median over 5 runs, 2,000-link fixture:

  | Case                  | Idle          | Two busy CPUs (`taskset -c 0,1`, 4 spinning loops)   |
  | --------------------- | ------------- | ---------------------------------------------------- |
  | 91 of 2,000 on screen | 1.4 / 3 ms    | 3-28 / 10-29 ms (first version: 51-99 / 53-112 ms)   |
  | 2,000 all on screen   | 30 / 40-48 ms | 74-280 / 95-400 ms (first version: 65-126 / 108-251) |
  | Drawing 2,000 labels  | 17-21 ms      | 170-350 ms                                           |
  | Drawing 91 labels     | 1.5 ms        | 8-25 ms                                              |

  So the 50 ms target holds for a screenful of links even under load. 2,000 hintable targets
  all on screen is the extreme case: the cost is per target (a client rect and an
  `elementFromPoint` each, about 10 µs idle through privileged wrappers), and it stays at
  about 30 ms idle, several times that on a starved CPU. Labels are plain text until a key is
  typed, and the layer has `contain: strict`.

## Limits

- Labels are drawn for the layout at `f`: a page that scrolls or moves itself while they show
  leaves them stale (a key or `Esc` still works on the targets).
  (Since changed: a smooth scroll that Vimma started is ended at its destination before the
  targets are collected; one on a scroll-snap container, one the user's wheel took over, and
  one a scrollend came for before it moved (cancelled, or an earlier scroll's end) is waited
  for instead (at most 1 s); and a wheel
  over the page while labels show draws them again once its scroll ends (issue #1308). Only
  the scroll events of that scroller count, or for a wheel those of the page and of the
  scrollers under it, so a carousel the page turns elsewhere neither ends the wait nor holds
  it open. A wheel that moved no labelled target and no frame (the page's end, or a page that
  takes the wheel itself, such as a map) keeps the labels and the keys typed toward them, and
  then takes the keys typed while they were hidden; one that moved them, or one over a subframe,
  draws them again and drops every key typed toward the old labels, including those typed while
  they were hidden, which were aimed at labels that now name other targets. A wheel while the
  labels are being collected is looked at once they arrive. A scroller inside a shadow root
  fires its scroll events only within that tree, so a wait for it ends on the quiet timer and
  can collect while it still moves. Issue #1337; described in `actors/page-scroll.mjs`,
  `finish`, `settled` and `scrollersUnder`, and in `host/VimmaHost.sys.mjs`, `_wheelCheck`.)
  (Since changed: the wait for a smooth scroll Vimma started on a scroll-snap container that
  has not moved yet lets the quiet time count only from its first scroll event, because APZ
  runs that scroll and the page sees no scroll event until APZ has learnt of it at the next
  paint and moved the page, which on a busy machine took longer than the quiet time and had
  the labels collected where the scroll started. On a mandatory snap container whose snap
  point that way is where the page is (none further on for `j` or `d`, or already at the first
  or last one for `gg` or `G`), the scroll does not move and the wait ends at its 1 s limit.
  Issue #1400.)
  (Since changed: after a wheel while labels show, the page first waits for that wheel to
  reach it, and a wheel that can scroll is waited for from its first scroll event, rather than
  the quiet time counting from when the parent asks. Firefox sends a wheel on to the page only
  after the browser window's own listeners have run, so the question can arrive first, and the
  page hands the wheel's smooth scroll to APZ, which starts it at the next paint. On a busy
  machine the quiet time ran out before the first scroll event, and the labels came back where
  the page had been. A wheel the page cancelled (its script may scroll a frame later), one that
  nothing under the pointer can scroll its way, or one whose point the page reads otherwise
  (under a pinch zoom, after 0.5 s) waits for the quiet time from when the page got it, as
  before. A wheel with ctrl, alt or meta, or one over a subframe, is waited for as before.
  Where a scroller can move but the wheel does not move it (`overscroll-behavior` on an inner
  scroller at its end, a mandatory snap point that holds), the labels stay hidden until the
  1 s limit. Issues #1375 and #1430; described in `actors/page-scroll.mjs`, `wheelSeen` and
  `wheelCanScroll`, and in `actors/VimmaChild.sys.mjs`, `#hintsMoved`.)
- Delegated click handlers on elements with no role, tabindex or listener of their own (some
  React apps) get no hint; no `cursor: pointer` heuristic. (Since changed: they get one when they show the
  pointer cursor; see "Follow-up: delegated click handlers".)
- Canvas and WebGL apps (Google Docs, Figma, maps, games) draw their own controls: there are no
  elements to hint.
- Image-map `<area>` links get no hint (no box of their own).
- Frames inside a CSS-transformed or zoomed `<iframe>` get misplaced labels (offsets assume no
  transform); a frame covered by a fixed element in its parent is clipped, not occlusion-checked.
- A `select` may not open from a hint (no user activation for `showPicker`); it has focus, so
  `Alt+Down` opens it. (Since changed: the hint gives activation, so its list opens; issue
  #1303.)
- Pinch zoom (the visual viewport) is not accounted for.
- A frame that takes more than 150 ms to answer (a busy page, a slow process) gets no labels
  that time; press `f` again once it is idle.
- `F` opens `http:`, `https:` and `file:` links only: `blob:` links (downloads made by the page)
  need `f`. (Since changed: `gF` now does this, and on a link it will not open it says so in the
  status bar, naming its key as `config.toml` binds it, such as `gF opens only web and file links
in a new tab`, because a key that did nothing read as broken; the schemes are unchanged.)
- With thousands of targets on screen, labels take a few hundred ms on a starved CPU.

## Out of scope

Yank-link and focus-input hint modes, `[modal] hint_chars` (M5 config, since built), the "no links"
notice (M2 status bar), hints in pages without our actor (extension pages, `data:`).

## Follow-up: controls under a clip-path

Issue [#2020](https://github.com/vimma-browser/vimma/issues/2020), case 4.

### Problem

`f` gave no label to a button or a link with a `clip-path` (`inset(-1px)`, or `inset(0 round
4px)` for rounded corners), nor to anything inside an element clipped so, such as a card with
rounded corners. Zulip's "Copy link to topic" button is one. A point hit test at the control
returned it; the whole-viewport hit test (`onScreenElements`) did not.

### Research

- **Firefox.** The display item of an element with a `clip-path` hit-tests an area by its
  centre: `nsDisplayEffectsBase::HitTest` checks the clip at the centre of the queried rect
  (`SVGIntegrationUtils::HitTestFrameForEffects`, which asks `SVGUtils::HitTestClip`) and only
  then hit-tests its children against the whole rect (`layout/painting/nsDisplayList.cpp`,
  `layout/svg/SVGIntegrationUtils.cpp`, Firefox 161.0.1). For the viewport that centre is the
  viewport's, so an element whose clip does not hold it is left out with everything it holds.
  A mask is not hit-tested, and `filter` and `opacity` have no such item, so they lose nothing
  (`masked` in the fixture below has a label before and after the change).

### Behaviour

1. **A control under a `clip-path` gets a label** like any other: its own `clip-path` or an
   ancestor's, nested or not, in the document or a shadow root. Following the label clicks it.

### Design

After the viewport's hit test, the child walks the children of every element it found (and
those of their shadow roots) that it did not find. A child with no part of its box in the
viewport is skipped. One with a `clip-path`, and every element on screen inside it, is added to
what is on screen; the occlusion check that every target already passes (`elementFromPoint` at
its centre and four inner corners, whose point hit tests check the clip at each point) then
drops what the clip hides, and what neither shows nor takes a click itself or through anything
it holds. A subframe, which
gets no occlusion check later, is checked so before it is added. Any other child on
screen is walked too, since a clipped element can sit inside an element that takes no pointer
events, or one with no box of its own (`display: contents`, whose box reads as empty). The walk
reads at most 10,000 boxes per frame.

### Decisions

1. **A walk and the occlusion check, not a second hit test per clipped element,** because the
   cost of a hit test grows with what overlaps its area: a page with 3,000 boxes over the
   viewport, each clipped to leave out its own centre, took 620 ms to collect with a second hit
   test for each of the first 256 of them, and its controls still lost their labels; with the
   walk it takes about 40 ms. The occlusion check already decides for every target whether a
   click at it lands on it, which is what the hit test's filtering stood in for. Rejected: a
   grid of smaller hit tests over the viewport, because a small clipped button holds no grid
   centre unless the grid is finer than the button, at hundreds of hit tests. Rejected: a style
   sheet that turns `clip-path` off for the hit test, because restyling the whole page twice for
   each `f` costs more than the collection, and the page could see the change through its own
   observers.
2. **The box before the style,** because most children the viewport's hit test leaves out are
   off screen (a long list under a container on screen), and a box is read faster than a
   computed style; inside a clipped element no style is read.
3. **A cap of 10,000 boxes,** as the scroll keys' search has
   ([docs/security/13-page-modes.md](../security/13-page-modes.md), K8), because a page decides
   how many elements the walk meets: past it, a page loses the labels of its remaining clipped
   controls, never the time of a collection.

### Performance

The fixture's long page (91 of 2,000 links on screen, all in one container) gets a box read for
each of the 1,909 links off screen: the child's time went from 2.4 ms to about 5 ms idle,
against the 50 ms target. With all 2,000 on screen nothing is read, as every link is found by
the hit test (40 ms before and after). The page of 3,000 clipped boxes over the viewport
collects in about 40 ms.

### Tests

`tests/browser/browser_vimma_hints.js`, with `file_vimma_hints_clipped.html` (a button with
`clip-path: inset(-1px)`, a link with rounded corners, a masked button, a plain button, a link in
a rounded card, a clipped button in a clipped box, a box clipped to its right half with a
button in each half, and one with a frame in its hidden half, all away from the viewport's
centre):

- `controls_under_a_clip_path_or_a_mask_get_labels`: each of the seven controls on show gets a
  label, the button the clip hides gets none, nor does the link in the hidden frame (it got one
  with the walk's frame check removed), and labels on two buttons and the link click and
  follow. It failed before the change (`own-clip has a label`, and `2 == 6` labels, before the
  half-clipped box was added).
- `many_clipped_boxes_keep_the_collection_within_budget`: with `?many` (3,000 boxes over the
  viewport, each clipped to leave out its own centre) the seven controls keep their labels and a
  collection takes under 1,000 ms. With a second hit test per clipped element, capped at 256, it
  took 620 ms and found 3 targets.
- `a_container_with_many_children_keeps_the_collection_within_budget`: with `?wide` (a container
  on screen with 200,000 children that are not displayed) a collection takes under 250 ms. It
  took about 500 ms while the cap was checked only between one element's children and the
  next's.

### Security and privacy

The child reads boxes and styles of its own document, through the same wrappers as before, so
no page script runs during the walk; it sends nothing new: more targets, under the caps and
checks of `parseHintReply`, each having passed the occlusion check, so a control the clip hides
gets no label, and an agent's element list (which uses the same collection) does not list it.
The walk is bounded by its cap of 10,000 box reads per frame. Subframes, which get no occlusion
check later (Limits), are added by the walk only when a click at them would land on them, so a
frame wholly in the part a clip hides gets no labels from this change; one with any part shown
gets labels over its whole viewport, as any frame does.

## Follow-up: delegated click handlers

Issue [#2020](https://github.com/vimma-browser/vimma/issues/2020), case 5.

### Problem

A list whose rows are plain `div`s with `cursor: pointer`, with one `click` listener on the
list, got one label, on the list; following it clicked whatever the list's centre held, often
nothing, and no row got a label. Also unlabelled: `div role=row tabindex=-1` rows under a
`mousedown` listener on the document, and a `span` with `cursor: pointer` handled by a listener
on the body. On Zulip, reaction pills and mention pills are such; a report says WhatsApp Web's
chat list is too.

### Research

- **Surfingkeys** (brookhong/Surfingkeys at `42bb60ef6f`, read with `gh api`):
  `isElementClickable` (`src/content_scripts/common/utils.js`) counts an element whose computed
  `cursor` is `pointer` (or a `url(...)` cursor) as clickable, beside its selector of tags and
  roles. A pointer cursor is how a page tells a mouse user that something reacts to a click,
  also when the handler is delegated.
- **WAI-ARIA.** A grid's or treegrid's rows that take focus use a roving tabindex: the current
  row has `tabindex="0"`, the others `-1`, and keys or a click move it (WAI-ARIA Authoring
  Practices, "Keyboard Navigation Inside Components"). A `tabindex` attribute on a row says
  the row reacts, whatever its value.
- **Firefox.** `cursor` is inherited, so a row's text has the row's cursor; only the outermost
  element of a run of pointer cursors is the control.
- **Measured.** 2,000 pointer rows on screen (`?many`) collect in about 50 ms round trip, as 2,000
  links do (`?dense`, 54 ms); a cursor is read only for elements on screen that are targets by
  nothing else, so the link pages did not change (40 ms and 5 ms child time).

### Behaviour

1. **A control whose handler is delegated gets a label.** An element on screen that is a target
   by nothing else gets a label when a `click` or `mousedown` listener is on it,
   on an ancestor, on the document or on the window, and either it is a row with a roving
   tabindex (`role=row` with a `tabindex` attribute), or its cursor is `pointer` and its
   parent's is not. Following the label clicks it, and the event reaches the delegated handler
   as a real click would.
2. **The list yields.** An element that is a target only by a listener or a `tabindex` (decision
   above, #329) gets no label of its own when it holds such a control, as it does when it holds
   a menu's entries: its handler is what the rows' clicks reach.

### Decisions

1. **The pointer cursor, with a listener above,** because the cursor is the page's own sign that
   an element reacts to a click, and the listener check keeps a pointer that nothing handles
   (a decorative area, a cursor left on a container) from being labelled. Rejected: any element
   under a delegated listener, because a list's listener makes every element in it a target,
   text included. Rejected: reading the cursor of every element on screen, because only the
   ones that are no target yet need it, and that keeps the pages of links where the original
   budget was measured unchanged.
2. **The outermost of a run,** because `cursor` is inherited: a row's name and preview share its
   cursor, and one label per row is what a click on any of them does.
3. **Roving rows without a cursor,** because grids that move focus with keys often keep the
   default cursor, and the `tabindex` attribute on a `role=row` says as much as a cursor would.
4. **`click` and `mousedown` listeners only,** because those are the events a label's press
   sends (`mouseover`, `mousedown`, `mouseup`, `click`); a row handled only by a `pointerdown`
   listener would get a label that does nothing.
5. **One walk shared by all,** because a page decides how deep it nests its elements: whether a
   listener is above an element is remembered for every element on the way, and each ancestor
   yields once, so the pass is linear in the elements on screen and their ancestors.

### Tests

`tests/browser/browser_vimma_hints.js`, with `file_vimma_hints_delegated.html` (three chat rows
under one list listener, two `role=row tabindex=-1` rows under a document `mousedown` listener,
a pill handled by a body listener, and with `?many` 2,000 pointer rows under one listener):

- `rows_with_a_delegated_click_handler_get_labels`: each of the six gets a label, the list gets
  none, and labels on a chat row, a roving row and the pill click them. It failed before the
  change (`row-1 has a label`, `1 == 6` labels).
- `many_delegated_rows_stay_within_budget`: 2,006 targets, a collection under 1,000 ms. It
  failed before the change (`2 == 2006`).

### Docs and changelog

- `docs/guide.md`, "Link hints": rows and pills of chat apps' lists, and clipped controls.
- `CHANGELOG.md`: from the commit.

### Security and privacy

The child reads the cursor of elements of its own document and asks the event listener service
whether listeners exist on them, their ancestors, the document and the window, as it already does
for every element on screen; neither runs page script. Nothing new crosses to the parent beyond
more targets, under the caps and checks of `parseHintReply`, each having passed the same checks as
any target (visible, not covered, not disabled, the editing host only inside an editor). The
pass is linear in the elements on screen and their ancestors (decision 5). An agent's element list
uses the same collection, so it lists such rows as clickable, with their text cut as any label's,
under the rules of [mcp-forms](mcp-forms.md); a click on one still gets the questions for paying
or sending. A row that holds a rich text editor shows the start of its text in its label, as a
row with a listener of its own already did, and the agent can read that text from the page
anyway (security M31).

## Follow-up: parts of a listening container

Issue [#2681](https://github.com/vimma-browser/vimma/issues/2681).

### Problem

Visual editors draw a board as a container that listens for the mouse itself (`pointerdown`,
`mousedown`, `click` and `wheel` listeners for panning, zooming and a selection box), holding
parts with no name, often SVG shapes with no text, title or label, each with a `click` listener
of its own. A target inside another target was dropped, so the outermost listener won: `f` gave
the whole board one label, and an agent's element list one line, whose text was every mark on
the board. A label sends its events to its own element, so that label reached the container's
handlers and never a part: no part of the board could be clicked by a label.

### Research

- **Firefox.** An area hit test reports an SVG shape only when it holds the area's centre, as it
  does for an element under a `clip-path`: `DisplaySVGItem::HitTest` asks the frame for the
  point at the queried rect's centre (`layout/svg/DisplaySVGItem.cpp`). The shapes inside an
  `svg` on screen were never in the viewport's collection, whatever their listeners.
- **The pattern.** A board's container listens so that dragging pans and the wheel zooms; the
  parts listen so that a click picks one. A click on a part bubbles to the container's listeners
  too, so a label on the part does what a click on it does.

### Behaviour

1. **Each part that listens gets a label.** An element that is a target only by inference (a
   listener or a `tabindex`) gives up its label when it holds a shown element with a `click` or
   `mousedown` listener of its own, as it does for a delegated row (behaviour 2 above); the
   innermost listener wins. A part inside a link or button is dropped as before, and a container
   whose content has no listener of its own keeps its one label.
2. **SVG shapes are walked.** The shapes inside an `svg` on screen are added to what is on
   screen as a clipped element's children are ("Follow-up: controls under a clip-path"), within
   the same cap of 10,000 boxes read, and the occlusion check decides which show.
3. **An agent's list describes a nameless element.** An element listed with no text and no
   caption gets a caption of its role (letters only), else its element name, its place among
   the alike nameless elements on screen in its frame (its run: the same kind, element name, role
   and class), in reading order, and its size in whole CSS pixels: `rect 3 of 68, 54×54 px`. An
   element alone in its run has no place, and one off screen (a query's match) no place either.
4. **A long run is cut.** An unfiltered list gives a run's first 120 elements; the reply's
   `alike` counts the rest of the page's frames together, and the list ends with how many were
   left out and how a query of a place (`rect 121 of 300`) lists one. A list with a `query` keeps
   the run's matches past the cap, so a place is found however far along the run it is, also past
   the list's 200 elements on screen, and says nothing of what it left out.

### Decisions

1. **The innermost listener, not both,** because a container's own label only reaches its own
   handlers (pan, zoom, focus tracking), which a click on a part reaches too by bubbling; keeping
   both would also label each pane of an app whose panes listen for focus. Rejected: a rule that
   keeps the container when its centre is not on a part, because the label's events go to the
   container whatever its centre holds. Cost: a card whose click handler matters and whose part
   stops the event from bubbling loses its own label.
2. **Only a part that shows,** so that a container never gives up its label to a part covered or
   off screen, which would leave its area with none.
3. **A place and a size, never coordinates,** because a model can order nameless parts by their
   places and tell a wide key by its size, while no tool takes a point as input
   ([agent-browser-parity](agent-browser-parity.md), decision 3).
4. **Runs by kind, element name, role and class,** because those are what alike parts share and
   different groups on one page differ in; a part whose page adds a state class (selected) is a
   run of its own.
5. **A cap of 120,** because it is more than a full-size keyboard's keys and leaves room in the
   list's 200 for the page's other controls; the place in each caption keeps every part reachable
   by a query. The content process matches a query against what it describes, without labels,
   so past the cap a part is found by its caption's words, never by its label; a query's words
   are matched anywhere in the caption, so a place's number may also match a size, and the agent
   tells them apart by the captions it is given.
6. **Every SVG shape on screen is walked,** because a shape is a target only through its own or
   an ancestor's listener, which the walk cannot know beforehand. Each shape costs a box read
   and, once it is a candidate, the occlusion check, within the walk's cap of 10,000 boxes read,
   so a page full of icons or charts costs more for each `f` but never more than that cap.

### Tests

- `tests/browser/browser_vimma_hints.js`, with `file_vimma_hints_board.html` (an SVG board of six
  keys under a listening `div` and `svg`, an HTML grid of four cells under a listening `div`, a
  listening card with no listener inside, and with `?many` 300 cells):
  `the_clickable_parts_of_a_listening_board_get_labels`: each key and cell gets a label, the board,
  its `svg` and the grid none, the card one, and labels click a key, a cell and the card. It failed
  before the change (`key-1 has a label of its own`, `3 == 11` labels).
- `tests/browser/browser_vimma_agent_board.js`: the list gives each key and cell a described line
  in reading order and the card one line, and a click by a key's label reaches it; with `?many`
  the run is listed up to 120, `alike` is 180, and a query of a place lists and clicks the 250th,
  the 261st element on screen. It failed before the change (one line for the board, `0 == 120`).
- `packages/vimma-core/test/agent-runs.test.ts`, and `render.rs`'
  `elements_list_says_how_many_nameless_elements_it_left_out`: the places, the caption, the
  note, and the hint reply's, the protocol's and the renderer's checks of `alike`.

### Docs and changelog

- `docs/guide.md`, "Link hints": the parts of a board.
- `CHANGELOG.md`: from the commit.

### Security and privacy

More of a page is labelled and listed, all of it elements a person can click, found by the same
hit tests and checks as any target; a label's click is the same press. The caption Vimma writes
holds only an element name or a role cut at 32, two whole numbers and a size, inside the
untrusted-content delimiters with the page's other strings. `alike` is one whole number a frame,
checked by `parseHintReply`, the validator and `vimma-ctl mcp`, and the note around it is Vimma's
own words ([security M31](../security/12-agents-mcp.md)). The cap bounds what one run adds to the
list.

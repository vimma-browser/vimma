# Spec: statusbar-load-progress

Status: implemented · Area: `packages/vimma-core/src/ui/statusbar.ts`, `ui/load-progress.ts` (new),
`config/config.ts`, `config/defaults.ts`; `src/browser/base/content/vimma/ui/statusbar.mts`,
`ui/load-progress.mts` (new), `config/ConfigHost.sys.mts`;
`src/browser/themes/shared/vimma/statusbar.css`; `docs/guide.md`, `docs/config.md` and
`defaults.toml` (generated) · Upstream patches: none · ADR: none

Issue: [#2568](https://github.com/vimma-browser/vimma/issues/2568)

Builds on the status bar of [m2-statusbar-whichkey](m2-statusbar-whichkey.md) and the config of
[m5-config-load](m5-config-load.md). Firefox facts were checked against the Firefox 162.0.2
engine tree (`engine/`), by reading the source; nothing here was measured in a running build.

## Summary

The status bar can show how far a page load has come: as a thin line along its top edge, as a
percentage in place of the word `loading`, or as both. One key, `[statusbar] progress`, chooses,
and it is `"off"` by default, so the bar of a user who leaves it alone does not change. It is
optional because Firefox's figure is an estimate that can jump or sit still.

## Problem

While a page loads the status bar says `loading` and nothing else (docs/guide.md, "Status bar").
A slow page and a page that is nearly there look the same, and with the toolbar and the tab
strip hidden, no other part of the window says more: Firefox's own indicator is the throbber
of the tab in the tab strip, which Vimma hides ([m0-tabstrip-hidden](m0-tabstrip-hidden.md)).

m2-statusbar-whichkey recorded that "Firefox exposes no page-load fraction". That was wrong: the
tab's progress listener receives one (Research). vimma-core has rendered a `progress` number as
`NN%` since then (`statusSegments` in `packages/vimma-core/src/ui/statusbar.ts`), but the browser
side never passes one (`input()` in `src/browser/base/content/vimma/ui/statusbar.mts` passes
only `loading`).

## Behaviour

"The estimate" below is the selected tab's load estimate, a number from 0 to 1, or none
(Design, decision 3).

1. **The setting.** `[statusbar] progress` in `config.toml` takes `"off"`, `"line"`, `"percent"`
   or `"both"`. The default is `"off"`. Any other value is a config error that names the four
   values, and the default applies. A saved change applies to every open window without a
   restart, as the other settings do.
2. **`"off"`.** The bar **must** be as it is today: the dim word `loading` on the right while the
   selected tab loads, and no line.
3. **`"percent"`.** While the selected tab loads and has an estimate, the `loading` segment
   **must** read `NN%`, a whole number from `1%` to `99%`. While it loads without an estimate
   the segment reads `loading`. The segment keeps its colour, its place and its turn when the
   window narrows.
4. **`"line"`.** While the selected tab loads and has an estimate, a line 2 px high in the
   theme's accent colour (`--vimma-accent`) lies along the top edge of the status bar, from the
   inline start, and its width **must** be the estimate as a share of the bar's width. Without
   an estimate there is no line. The `loading` segment stays as in behaviour 2.
5. **`"both"`.** Behaviours 3 and 4 together. In a narrow window the percentage gives way as the
   word `loading` does today; the line takes no columns and stays.
6. **Only forwards.** Within one page load the line and the percentage **must not** go back: an
   estimate lower than the one shown is ignored. A new page load starts again from nothing.
7. **End of a load.** When the load ends successfully, which is when the `loading` segment goes
   today (after the page's `load` event), the line **must** fill the whole width and then fade
   out, whatever the estimate was, and whatever the page fetches afterwards. The percentage goes
   with the `loading` segment; it never shows `100%`.
8. **A load that does not finish.** When a load is stopped (`Esc`, or another navigation
   replaces it) or fails, the line **must** fade out at the width it has, without filling.
9. **Reduced motion.** With `prefers-reduced-motion: reduce` the line **must** have no
   transition: it steps from one width to the next, and at the end of a load it is removed at
   once, with no fill and no fade.
10. **The selected tab only.** The line and the percentage show the selected tab's load. A load
    in a background tab shows nothing. On a tab switch the bar shows the new tab's state at once,
    without an animation from the old tab's width: the estimate so far if that tab is loading,
    nothing if it is not.
11. **Same-document navigation.** A fragment change or a `pushState` navigation shows no line and
    no percentage, as it shows no `loading` today.
12. **Screen readers.** The line is `aria-hidden`, and nothing new is announced. The bar stays
    `role="status"` with `aria-live="off"`, so the percentage is read on demand, as `loading` is.
13. **Where the bar is hidden.** In DOM fullscreen and in customize mode the status bar is not
    shown, and so neither is the line.

## Research

### Where Firefox's figure comes from

- `nsDocLoader` sums the bytes of the requests in the document's load group. Each progress
  notification adds its delta to `mCurrentTotalProgress` and recomputes `mMaxTotalProgress`, only
  while the document loads (`uriloader/base/nsDocLoader.cpp:1411`, the `mIsLoadingDocument` test
  at 1417). The maximum is the sum of the known lengths of the requests seen so far
  (`CalculateMaxProgress`, 1583), so it grows as the parser finds subresources, and the fraction
  falls when it does.
- A request without a known length (no `Content-Length`, as with a chunked response) sets the
  loader's maximum to `-1` (`nsDocLoader.cpp:1201`) until that request ends, and one such loader
  makes the total `-1` (`GetMaxTotalProgress`, 1122).
- A new document load clears the counters (`nsDocLoader.cpp:444`), and a request that starts
  after the document has loaded does not start a document load again (the same test, which needs
  `LOAD_DOCUMENT_URI`), so a page that fetches after `load` produces neither a network
  `STATE_START` nor total progress.

### How it reaches the parent process, for remote tabs too

- In the content process, `nsDocShell::OnProgressChange` passes on only the top-level context's
  totals (`docshell/base/nsDocShell.cpp:5765`), and `BrowserChild::OnProgressChange` sends
  `aCurTotalProgress` and `aMaxTotalProgress` to the parent
  (`dom/ipc/BrowserChild.cpp:3881`; the message is `OnProgressChange` in
  `dom/ipc/PBrowser.ipdl:543`).
- In the parent, `BrowserParent::RecvOnProgressChange` calls the browsing context's web progress
  with `(nullptr, nullptr, 0, 0, cur, max)` (`dom/ipc/BrowserParent.cpp:3032`), which notifies its
  listeners (`docshell/base/BrowsingContextWebProgress.cpp:292`). So the totals are available in
  the parent for remote (e10s and Fission) tabs, but the web progress and request arguments are
  null and the self-progress arguments are zero. Progress of out-of-process subframes is not
  included; both files carry a `FIXME` saying so.
- Each tab's `TabProgressListener` listens through an `nsBrowserStatusFilter`
  (`browser/components/tabbrowser/Tabbrowser.sys.mjs:878`). The filter
  (`toolkit/components/statusfilter/nsBrowserStatusFilter.cpp`) drops a notification whose
  current total is zero or above the maximum, which includes every notification while the maximum
  is `-1` (line 324); forwards one only when the percentage is more than 3 points above the last
  one it forwarded (332); holds further ones for 160 ms (354); and resets at a top-level document
  start (`ResetMembers`, 314). Within one document load the filter therefore never forwards a
  lower percentage, but a reset in the middle of a load (a subframe document that starts when no
  document load is counted as running, line 141) was not ruled out.
- The percentage test at line 329 multiplies a 32-bit value by 100, so above about 21 MB of
  loaded bytes it overflows and what the filter forwards for such a page is undefined. The values
  it forwards are the raw totals, so a listener that divides them itself is not affected by the
  arithmetic, only by which notifications arrive.
- `TabProgressListener.onProgressChange` stores `cur / max` (0 when the maximum is 0) in
  `_totalProgress`, sets the tab's `progress` attribute when the fraction is above 0 and the tab
  is `busy`, and calls the registered listeners (`Tabbrowser.sys.mjs:10556`). It returns before
  both for a tab on its initial `about:blank` and for an `about:` request
  (`_shouldShowProgress`, 10520).
- `gBrowser.addTabsProgressListener` (`Tabbrowser.sys.mjs:7783`) registers a plain object whose
  `onProgressChange(browser, webProgress, request, curSelf, maxSelf, curTotal, maxTotal)` is
  called for every tab. `gBrowser.addProgressListener` listeners hear the selected tab only, and
  on a tab switch get the stored fraction as the fourth argument of `onUpdateCurrentBrowser`
  (`Tabbrowser.sys.mjs:2042`), but only when the tab's stored state flags are not zero; tabs
  listeners get nothing on a switch (`browser/components/tabbrowser/docs/progress-listeners.md`,
  "What a tab switch replays"). `_totalProgress` is reset at every forwarded `STATE_START` and
  `STATE_STOP` (10850) and is not readable from outside the class.

### What Firefox does with it today

- The only consumer in the browser front end is the tab throbber: `tab[progress]` changes the
  throbber's colour and opacity (`browser/themes/shared/tabbrowser/tabs.css:500` and 530).
  Nothing draws a width from the fraction.
- `XULBrowserWindow.onProgressChange` is empty (`browser/base/content/browser.js:2119`) and
  `onUpdateCurrentBrowser` ignores its `_aTotalProgress` argument (2666). The status-bar progress
  meter that the filter's comment mentions ("The progress meter only updates for increases
  greater than 3 percent") no longer exists in the tree.

### Start, end, stop, errors, same-document navigation

- `busy` is set on a top-level network `STATE_START` that is not a session restore
  (`Tabbrowser.sys.mjs:10713`) and removed on the network `STATE_STOP` (10733), together with
  `progress` (10755). The docloader sends that stop once the load group is empty and the `load`
  event has run (`nsDocLoader.cpp:789` to 803). `TabAttrModified` reports both, which is how the
  status bar learns of `busy` today.
- A stop and a failed load arrive as the same `STATE_STOP` with a failure status in `aStatus`
  (`Tabbrowser.sys.mjs:10760` tests `Components.isSuccessCode(aStatus)`; a load replaced by
  another one ends with `NS_BINDING_CANCELLED_OLD_LOAD`, 10768). An error page that arrives
  without that stop clears `busy` in `onLocationChange` (10897). Which notifications the error
  page's own load sends was not checked.
- A same-document navigation sends only `onLocationChange` with `LOCATION_CHANGE_SAME_DOCUMENT`
  (`docshell/base/nsDocShell.cpp:8615` in `HandleSameDocumentNavigation`;
  `uriloader/base/nsIWebProgressListener.idl:484`): no state change, no `busy`, no progress.

### Vimma facts the design depends on

- `statusSegments` renders `progress` (0 to 1) as `Math.round(progress * 100)%` in the `loading`
  segment, priority 6, on the right (`packages/vimma-core/src/ui/statusbar.ts`). On a narrow
  window the URL (priority 8) gives way before it and the title (5) after it.
- The status bar announces the mode, a search that found nothing, an agent question, a focused
  block, hint outcomes and a hover (`statusAnnouncement`, same file). It does not announce
  `loading`.
- The NORMAL badge takes the accent colour (`BADGE_COLORS` in
  `packages/vimma-core/src/config/theme.ts`), and `--vimma-accent` comes from the theme's `accent`
  for the built-in themes, a theme file and Omarchy alike.
- `[statusbar]` has one key, `tab`, validated in `config.ts` and applied by
  `ConfigHost.sys.mts` on every config load.
- `#vimma-statusbar` is `position: relative` with `z-index: 5`
  (`src/browser/themes/shared/vimma/statusbar.css`), and the command line, notices and questions
  sit directly above it.

## Design

A tabs progress listener keeps one estimate per browser. vimma-core turns the raw totals into
the estimate and into what each setting shows; the status bar module draws it.

1. **One key with four values.** `[statusbar] progress = "off" | "line" | "percent" | "both"`,
   because the two indicators are one feature seen two ways, and one key cannot hold a
   contradictory pair. Rejected: two booleans (`progress_line`, `progress_percent`), because they
   need a rule for which wins nowhere and add a key for the same four states.
2. **Off by default.** The default is `"off"`, because the figure is an estimate: it is absent
   until the lengths are known, it falls as subresources are found, and it ignores
   out-of-process frames (Research). The word `loading` claims nothing it cannot keep. Rejected:
   `"line"` for everyone, because a line that jumps or waits near the end reads as a fault of the
   browser to a user who did not ask for it.
3. **The estimate is `curTotal / maxTotal`, kept per browser, only rising.** A tabs progress
   listener, registered once per window, handles `onProgressChange` with its `curTotal` and
   `maxTotal` arguments: when `maxTotal > 0` and `0 < curTotal <= maxTotal` the fraction replaces
   the browser's stored estimate if it is higher, and any other pair is ignored, because the totals
   are the only arguments that are meaningful for a remote tab and Firefox's own listener
   computes the same quotient. The estimate is cleared when the tab's `busy` attribute appears
   and when it goes, so that each load starts from nothing. The store is a `WeakMap` keyed by
   browser, so a closed tab leaves nothing behind. The rule itself (`nextEstimate`, from the
   previous estimate and the two totals) lives in vimma-core, so that it is unit-tested without a
   browser. Rejected:
   `gBrowser.addProgressListener` with `onUpdateCurrentBrowser`, because its replay is skipped for
   a tab with no stored state flags and it would still need a store for the "only forwards" rule;
   reading `TabProgressListener._totalProgress`, because it is not reachable; a content actor
   that counts resources, because it would add a per-page cost and a message path for a figure
   Firefox already sends to the parent.
4. **`busy` decides whether anything shows.** The line and the percentage show only while the
   selected tab has `busy`, the attribute behind the `loading` segment, so that the three can
   never disagree and a progress notification that arrives outside a load draws nothing.
5. **The line ends with the load, not with the network.** When `busy` goes after a successful
   stop the line fills and fades (behaviour 7), because that moment follows the page's `load`
   event and is the one Firefox's own throbber stops at; a page that keeps fetching afterwards
   starts no new document load (Research), so nothing later could end the line. Rejected:
   following the network until it is quiet, because pages that poll would never finish.
6. **A stopped or failed load does not fill.** The listener reads the status of the top-level
   network `STATE_STOP` in `onStateChange`; when it is a failure the line fades from its width
   (behaviour 8), because a full line says the page arrived. When `busy` goes with no stop seen
   (the error-page path in Research) the line is treated the same way.
7. **Nothing is drawn before the first estimate.** The line starts when Firefox reports a
   fraction, and until then the `loading` word says that a load runs, because a line that creeps
   on a timer shows progress that nobody measured. This matters for pages whose document has no
   known length: their first estimate can come late or not at all. Rejected: a fixed starting
   width or a timed crawl, for that reason.
8. **The percentage never reads `100%`.** The browser side passes `min(estimate, 0.99)` to
   `statusSegments` and nothing when the setting has no percentage, because `100%` beside a page
   that is still loading reads as done, and the segment disappears when the load ends anyway.
   `statusSegments` itself does not change: it already renders the number.
9. **The line is an element of the bar, at its top edge, inside its box.** A child of
   `#vimma-statusbar`, absolutely positioned at `top: 0` from the inline start, 2 px high,
   `aria-hidden="true"`, `pointer-events: none`, drawn above the badges, with its width set as a
   percentage and its state (`loading`, `done`, `stopped`) as an attribute that the style sheet
   and the tests read. The top edge, because it lies between the page and the bar, where the eye
   already is, and the bottom edge is the screen's edge on most layouts. Inside the bar's box, so
   that it never covers page pixels or the command line and notices that sit directly above the
   bar. Rejected: a line above the bar's box, because it would overlay those; a background fill
   of the whole bar, because it changes the contrast of every segment.
10. **The colour is the theme's accent.** `background-color: var(--vimma-accent)`, so that the
    line follows the built-in themes, a theme file and an Omarchy theme with no rule of its own.
    Rejected: the mode badge's colour, because the line would change colour when the mode does,
    which says nothing about the load. Consequence: in NORMAL mode the badge is the accent too,
    so the first columns of the line, where it crosses the badge, cannot be told from it; the
    line is readable from the badge's end onwards. The 2 px height is multiplied by
    `--vimma-font-scale` and rounded up to a whole pixel, as the bar's height is
    ([ui-font-size](ui-font-size.md) decision 4), so that it stays visible at a large font size.
11. **Motion is CSS.** The width has a 250 ms linear transition, short enough to settle between
    two notifications, which are at least 160 ms apart (Research). At a successful end the width
    goes to 100% and the opacity to 0 over 300 ms, after which the element is hidden. A
    `@media (prefers-reduced-motion: reduce)` rule removes the transitions, and the module
    hides the line at the end of a load without the fill (behaviour 9), because a fill that
    appears for one frame is a flash. On a tab switch and at the start of a load the width is set
    with the transition suppressed, so that the line never slides from another tab's value.
12. **No announcement.** The line is `aria-hidden` and `statusAnnouncement` does not change,
    because a figure that changes several times a second is noise in a live region, and the bar
    does not announce `loading` today either.
13. **No feature flag.** The setting defaults to `"off"` and the feature lands in one pull
    request, so `main` stays releasable without `vimma.feature.*`.
14. **Applied as the other `[statusbar]` key.** `ConfigHost.sys.mts` hands the value to the
    status bar on every config load and each window's bar renders again, so that a saved change
    shows at once, also in the middle of a load.

## Security and privacy

No new surface. The listener reads two integers that Firefox already delivers to the parent
process for every tab, stores one number per browser in memory, and draws a width. Nothing is
written to disk, sent anywhere or exposed to pages, the control socket or agents. A page can
influence the figure it produces (by how it serves its resources), which changes only the
length of a line in its own tab's load.

## Tests

Written first and seen to fail.

`packages/vimma-core/test/load-progress.test.ts` (new):

- `nextEstimate` returns `cur / max` for a valid pair, keeps the previous value for a lower
  fraction, and ignores `max <= 0`, `cur <= 0` and `cur > max` (behaviours 6, and decision 3).
- `progressView(setting, loading, estimate)` gives, for each of the four settings: no line and
  no number for `"off"`; a number capped at 0.99 only for `"percent"` and `"both"`; a line width
  only for `"line"` and `"both"`; nothing when not loading or without an estimate (behaviours 2
  to 5, decision 8).

`packages/vimma-core/test/statusbar.test.ts`:

- With `progress` 0.42 the `loading` segment reads `42%`, with 0.99 `99%`, and without it
  `loading` (behaviour 3).
- In a bar too narrow for everything, the URL is dropped before the percentage and the
  percentage before the title is cut (behaviour 5).

`packages/vimma-core/test/config-statusbar.test.ts` (new), and the generated docs' tests:

- `[statusbar] progress` accepts the four values, defaults to `"off"`, and reports any other
  value or type as an error that names them (behaviour 1).

`tests/browser/browser_vimma_statusbar_progress.ts` (new), with `file_vimma_progress.sjs` (new):
a page with a `Content-Length` that sends its body in parts on request, so that the test decides
when the estimate moves and when the load ends.

- `"off"`: while the page loads the segment reads `loading` and the line is hidden (behaviour 2).
- `"percent"`: after the first part the segment matches `/^\d{1,2}%$/`, and no line shows
  (behaviour 3).
- `"line"`: after the first part the line is shown with a width above 0 and below the bar's,
  its colour is the computed `--vimma-accent`, and the segment reads `loading` (behaviour 4).
- `"both"`: the line and the percentage show together (behaviour 5).
- The width after a later part is not below the width before it (behaviour 6).
- When the page finishes, the line's state is `done`, then it is hidden, and the `loading`
  segment is gone (behaviour 7).
- `BrowserStop` in the middle of the load: the state is `stopped` and the line never reaches the
  full width (behaviour 8).
- With `ui.prefersReducedMotion` set to 1 the line's computed `transition-duration` is `0s`, and
  at the end of the load it is hidden without the `done` state (behaviour 9).
- A load in a background tab draws nothing; selecting that tab shows its line at once; selecting
  a loaded tab hides it (behaviour 10).
- A fragment navigation on a loaded page shows neither (behaviour 11).
- The line is `aria-hidden`, and the live region's text does not change during the load
  (behaviour 12).
- Changing the setting through the config while the page loads switches what shows (behaviour 1).

Behaviour 13 is covered by the bar's existing fullscreen and customize-mode tests in
`browser_vimma_statusbar.ts`, since the line is a child of the bar. No e2e baseline changes: with
the default the bar is drawn as before.

## Docs and changelog

- `docs/guide.md`, "Status bar": the `loading` item gains the percentage and the line, a
  `[statusbar] progress` example, and a sentence saying that the figure is Firefox's estimate and
  why the default is off.
- `docs/config.md` and `packages/vimma-core/defaults.toml`: regenerated by `npm run gen-docs`.
- [m2-statusbar-whichkey](m2-statusbar-whichkey.md): a `(Since changed: …)` note beside
  "Firefox exposes no page-load fraction", pointing here.
- Changelog, from the commit subject:
  `feat(statusbar): optional load progress as a line, a percentage or both`.

## Delivery

One pull request: the config key, the core rules, the listener, the line and its style, the
tests above and the docs. It closes #2568 and sets this spec to `implemented`. No feature flag
(decision 13).

## Open questions

None.

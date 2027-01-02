# Spec: download-tab

Status: implemented · Area: `packages/vimma-core/src/ui/downloads.ts`;
`src/browser/base/content/vimma/host/download-ops.mts`, `ui/picker.mts`;
`docs/security/21-downloads-picker.md`, `docs/security/06-chrome-ui-rendering.md` · Upstream
patches: none · ADR: none. No new dependency, pref or config key.

Issue: [#2813](https://github.com/vimma-browser/vimma/issues/2813)

Builds on [downloads](downloads.md) (the `ctrl+b d` picker and its keys) and
[local-text-files](local-text-files.md) (`:viewsource <path>` and `[files] text_extensions`).
Engine paths are relative to `engine/` and were read in Firefox 162.0.2 (`surfer.json`).

## Summary

`t` in the downloads picker shows the highlighted finished file in a new tab next to the current
one, instead of in the app the system has for its type. A file the browser draws (an image, an
SVG, a PDF, a video, plain text) shows as it is; a web page, Markdown, code and other text show as
source, so `t` never renders a downloaded page and its scripts; anything else is refused with a
pointer to `o`.

## Problem

`o` opens a file as Firefox would: a PDF, an SVG and a few image types in a tab, everything else
in the system's app for its type. On a tiling window manager that app takes half the screen in a
new window, though the browser can show the file perfectly well: a PNG, a JPEG, a text file or a
Markdown file are a tab away. Firefox offers no "open this download in a tab" for those types:
Settings → Applications offers "Open in Firefox" only for the types it views internally, and
dragging the file onto the tab strip needs the mouse and the strip, which Vimma hides.

## Behaviour

1. As a Vimma user, `t` on a finished download whose file is still there opens a new tab right
   after the current one, in the current window and workspace, and selects it; the picker
   closes.
2. As a Vimma user, an image, audio, video, PDF, plain text or JSON file the browser can show,
   and an SVG, show in that tab as they are.
3. As a Vimma user, a web page (`.html`, `.htm`, `.shtml`, `.xhtml`, `.xht`, `.xml`, `.xsl`,
   `.xslt`, or a file whose type is HTML, XHTML or XML other than SVG), Markdown, code and other
   text show under `view-source:`, as `:viewsource <path>` shows a local file.
4. As a Vimma user, a file the browser cannot show (an archive, a program, an office document,
   an unknown type), and a file named or typed as text whose first 4096 bytes hold a NUL byte, is
   refused in the notice line (`the browser cannot show this file in a tab; o opens it`,
   `not a text file; o opens it`), and the picker stays open.
5. As a Vimma user, `t` on a download that is not finished or whose file is gone says why
   (`not finished yet`, `the file is missing`), as `o` does.
6. As a Vimma user in a private window, the tab is a private tab of that window.
7. As a Vimma user, `t` on a download of the agent workspace says
   `agent downloads are never opened by Vimma`, as `o` does, and `t` in the agent workspace, or
   on a tab of the agent's container, says `t opens no local file in the agent workspace`. In a
   popup window `t` says `t opens files only in a full browser window`.
8. As a Vimma user, the picker's key line names `t tab`.

## Research

- Firefox opens a download's file in a tab through `DownloadUIHelper.loadFileIn`
  (`toolkit/components/downloads/DownloadUIHelper.sys.mjs:72`): `openTrustedLinkIn` with the
  file's `file:` URI and the system principal, in the download's container.
  `DownloadIntegration.launchDownload` calls it only for a type Firefox views internally: PDF,
  and `browser.download.viewableInternally.enabledTypes` (`browser/app/profile/firefox.js:967`,
  `xml,svg,webp,avif,jxl`). So `o` already shows a downloaded SVG or XML file as a document in a
  tab, its scripts included.
- A `file:` load takes its type from the file's name: `nsFileChannel` asks the MIME service's
  `GetTypeFromFile` (`netwerk/protocol/file/nsFileChannel.cpp:323`), which reads the extension
  and the system's MIME database (`netwerk/mime/nsIMIMEService.idl:66`). The type the server
  sent with the download plays no part. On Linux `[files] text_extensions` adds its names to that
  lookup as `text/plain` ([local-text-files](local-text-files.md)).
- Whether a tab can show a type is `nsIWebNavigationInfo.isTypeSupported`
  (`docshell/base/nsIWebNavigationInfo.idl:41`), which Firefox's own command line asks before it
  opens a file given on it (`browser/components/BrowserContentHandler.sys.mjs:1226`). A type it
  does not support brings Firefox's "what should Firefox do with this file" dialog instead.
- `security.fileuri.strict_origin_policy` (`modules/libpref/init/StaticPrefList.yaml:19301`,
  default `true`) gives each `file:` document an origin of its own, so a local page cannot read
  other local files. It can still run scripts and request the network.
- `view-source:` shows a document's text and runs none of its scripts, which `:viewsource
<path>` relies on (`host/view-source-ops.mts`).
- `browser.tabs.insertRelatedAfterCurrent` (`browser/app/profile/firefox.js:1158`, default
  `true`) places a tab opened with `relatedToCurrent` right after the current one.

## Design

Core `downloadKey` gains `t` (`openTab`), refused as `o` is: an agent download, one not finished,
one whose file is gone. Core `downloadTabView` decides how a file shows from what the host reads
of it on disk (`DownloadFile`: the leaf name, the MIME service's type for it,
`isTypeSupported`, and whether its first 4096 bytes hold a NUL byte). The host's `openInTab`
refreshes the download, asks core again, reads the file, asks `downloadTabView`, and opens the
tab with `openTrustedLinkIn`.

1. **A key of its own, `t`.** `t` sits beside `o` and `O` in the picker, because it is a third
   way to open the same file and the picker had `t` free; `t` already means "a new tab" in the
   side panel's bookmarks list. Rejected: changing `o` to prefer a tab, because `o` follows the user's
   handler choices in Settings → Applications, which `t` leaves alone, and a program must keep
   Firefox's executable prompt.
2. **A document that can run scripts shows as source.** HTML, XHTML and XML other than SVG show
   under `view-source:`, judged by the name and the type alike, so that a name the system maps
   to another type still counts. Reason: a page saved from the web would otherwise run its
   scripts from `file:`, where it can request the network and read itself, and the picker's
   other keys never ran a downloaded page. `:open` still shows such a file as a page on purpose.
3. **An SVG is drawn.** An SVG shows as an image, though its scripts can run, because Firefox's
   own `o` already shows a downloaded SVG the same way (Research), so `t` adds no exposure `o`
   lacks, and a drawing is what an SVG is opened to see. Rejected: source, because it would hide
   the picture `t` is for.
4. **The type comes from the file on disk.** `t` reads the type the MIME service gives the
   file's name, which is the type the `file:` load gets, and never the type the server sent,
   because only the first decides what the tab does. A text type whose first bytes hold a NUL
   byte is refused, because it is not text and a page of it shows nothing useful. Images,
   audio, video, PDF, plain text and JSON the browser can show open as they are; other text
   (Markdown, CSV, code), known by its type or, on a system whose MIME database lacks it, by a
   fixed list of names, shows as source; anything else is refused, so that `t` never brings the
   "what should Firefox do" dialog.
5. **The current window and workspace, next to the current tab.** The tab opens with
   `relatedToCurrent` in the window the key was pressed in, in its current tab's container, because
   `t` asks to see the file beside the page in use, and a `file:` page keeps no cookies, so the
   download's own container adds nothing. A private window's picker lists only its private
   downloads, so a private file stays private. Rejected: the download's own workspace, as `o`
   does through `loadFileIn` ([downloads](downloads.md) decision 19), because it would switch
   workspaces to show a file that does not need one.
6. **Never where agents read.** `t` is refused while the agent workspace is shown or the current
   tab is in the agent's container, and the check runs again after the file is read, before the
   tab opens, as `:viewsource <path>` does, because agents read those tabs and a local file is
   never put there for them. It is refused in a popup window too, because Firefox sends a popup's
   new tab to another window (`browser/modules/URILoadingHelper.sys.mjs`,
   `getTargetWindow` with `skipPopups`), whose workspace the check does not see.

## Security and privacy

`t` is the one way a download's file reaches a tab besides Firefox's own open; it never hands a
file to the OS, so no program runs and no app starts. Its rules are
[§21](../security/21-downloads-picker.md) D9 (with D4 for agent downloads and D2 for private
windows), and C2 in [§06](../security/06-chrome-ui-rendering.md) names it. A file shown as a page
is one the browser draws without scripts, or an SVG, which Firefox's own open already shows that
way; a document that can run scripts shows as source. Nothing new is stored, and no control
socket or MCP command reaches the picker (D6).

## Tests

- vitest (`packages/vimma-core/test/downloads.test.ts`): `t needs a finished file that is still
there`; `an agent download refuses o, shift+o, t, u, r and !`; `downloadTabView` cases: `an
image, a video, a PDF and plain text the browser shows open as they are`, `an SVG is drawn as
an image, as Firefox's own open shows it in a tab`, `HTML, XHTML and XML show as source, so a
downloaded page's scripts never run`, `text the browser cannot show as a page shows as source`,
  `a binary file, or text with NUL bytes, is refused and o is named`.
- vitest (`tools/security/test/chrome-source.test.ts`): `t loads a download's file into a tab
only as core's view allows, outside the agent workspace`.
- mochitest (`tests/browser/browser_vimma_downloads.ts`):
  `test_t_shows_an_image_an_svg_and_text_in_a_tab_next_to_this_one` (the server's type says
  HTML; the tab's document type is the file's), `test_t_shows_html_and_markdown_as_source`,
  `test_t_refuses_a_file_the_browser_cannot_show`,
  `test_t_in_a_private_window_opens_a_private_tab_there`,
  `test_t_opens_no_local_file_in_the_agent_workspace`,
  `test_t_opens_nothing_from_an_agent_containers_tab`, and `t` in
  `test_the_picker_never_opens_an_agent_download`.

## Docs and changelog

`docs/guide.md`: the downloads key table, a paragraph on `t`, and Features at a glance.
`CHANGELOG.md` comes from the commit: `feat(downloads): t in the downloads picker shows a file in
a tab`.

## Delivery

One pull request, with the security rules and their tests.

## Open questions

None.

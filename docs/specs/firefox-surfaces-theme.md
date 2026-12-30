# Spec: firefox-surfaces-theme

Status: implemented · Area: `ui/theme-host.mjs`,
`browser/themes/shared/vimma/firefox-chrome.css` (new),
`browser/themes/shared/vimma/firefox-pages.css` (new), `vimma/jar.mn`,
`tests/browser/browser_vimma_firefox_surfaces_theme.js` (new), `tools/test/chrome-css.test.ts` ·
Upstream patches: none · ADR: none

Issue: [#227](https://github.com/vimma-browser/vimma/issues/227)

## Summary

The Firefox surfaces Vimma shows besides the toolbar follow the Vimma theme: the find bar, the
menu bar and every menu, the dialogs a page or Firefox opens, the print settings, and Firefox's
own privileged pages (Settings, Add-ons, Downloads, Troubleshooting, `about:config`,
`about:profiles`, `about:processes`). Under a dark Omarchy theme they no longer show Firefox's
light colours. It builds on [toolbar-toggle](toolbar-toggle.md) decision 21, which themed the
navigation toolbar, the URL bar and its suggestions and the arrow panels (permission prompts,
the downloads panel).

## Problem

With Vimma's theme dark, these Firefox surfaces stayed light (Firefox 158.0, the built-in Firefox
colours with the GTK Adwaita light theme):

- the find bar at the bottom of the page (`/` search);
- the menu bar (`F10`) and its menus, the page's context menu and every other XUL menu;
- a page's `alert()`, `confirm()` and `prompt()` dialog over the tab, and prompts that open as a
  window of their own (the "close tabs?" confirmation);
- `about:preferences` (with Firefox's mascot in its default-browser card), `about:addons`,
  `about:downloads`, `about:support`, `about:config`, `about:profiles`, `about:processes`, the
  dialogs Settings opens, and the print settings beside the print preview.

Their accent was Firefox's violet, not the theme's.

## Behaviour

1. The find bar is on `--vimma-bg-dark` with `--vimma-fg` text, its field on `--vimma-bg`, its
   border `--vimma-muted`, in the theme's colour scheme. (Since changed: the bar `/` opens is a
   floating prompt framed in `--vimma-muted` on every side, [m1-find](m1-find.md).)
2. Every `menupopup` (context menus, the menu bar's menus, the toolbar's drop-downs) is on
   `--vimma-bg-dark` with `--vimma-fg` text and a `--vimma-muted` border and separators; the
   active item is `--vimma-selection` with `--vimma-fg-bright` text; disabled items are
   `--vimma-fg-dim`. A page's `<select>` drop-down keeps the page's colours.
3. The menu bar is on `--vimma-bg-dark` with `--vimma-fg` text; the open menu is underlined in
   `--vimma-focus`.
4. A prompt over a tab, a prompt in a window of its own, and the dialogs Settings opens are on
   `--vimma-bg-dark` with `--vimma-fg` text; the main button is `--vimma-mode-normal` with
   `--vimma-mode-normal-fg` text, the others the text colour tinted.
   (Since changed: the import wizard Settings shows for Import browser data is such a dialog,
   bordered `--vimma-muted`; its list of browsers has a menu's surface, text and border
   (behaviour 2), the chosen browser on `--vimma-selection` with `--vimma-fg-bright`, and a
   hovered entry tinted with the text colour so that it stays apart from the chosen one. A
   hovered or pressed button that is not the main one is the text colour tinted on every page
   and dialog, where Nova tints it violet. The wizard in a window of its own (at startup or a
   profile refresh) and in Firefox View keeps Firefox's colours, as those documents are not
   themed. Issue [#905](https://github.com/vimma-browser/vimma/issues/905).) (Since changed:
   Tab Overview is themed, behaviour 5; the wizard its History view opens takes the theme's
   buttons and checkboxes from its tokens, while its dialog and list of browsers sit in the
   view's shadow root, out of the page sheet's reach, and keep the UA's Canvas and CanvasText
   and the system's Menu colours. Issue
   [#912](https://github.com/vimma-browser/vimma/issues/912).) (Since changed: on every page
   and dialog these sheets reach, a button that is not the main one is bordered `--vimma-muted`,
   as a prompt in a window of its own draws it, where Nova outlines it in the accent and makes it
   look like the main one; a disabled main button, such as Change Primary Password's OK while its
   fields are empty, is the accent dimmed by the disabled opacity instead of Nova's desaturated
   violet. Issue [#1617](https://github.com/vimma-browser/vimma/issues/1617).) (Since changed:
   text selected on these pages and dialogs, a prompt's field included, is on `--vimma-selection`
   with `--vimma-fg-bright`, as a selected row is, where the UA paints the system's Highlight,
   a blue that belongs to no theme. Issue
   [#1617](https://github.com/vimma-browser/vimma/issues/1617).) (Since changed: a destructive
   button, such as Clear data's Delete, is `--vimma-error` with `--vimma-error-fg` text, where
   Firefox paints its own red; the theme's error red keeps it recognisable as destructive and
   apart from the accent of a main button. Issue
   [#1617](https://github.com/vimma-browser/vimma/issues/1617).) (Since changed: a XUL tree's
   scrollbar in these pages and dialogs, such as the certificate manager's and the device
   manager's, is `--vimma-muted` on `--vimma-bg-dark`, as the dialog's own scrollbar is, where it
   showed the system's GTK scrollbar. The tree keeps its `<scrollbar>` in its shadow root, reset
   by the UA's `scrollbars.css` to initial values, so no document sheet reaches it: `ThemeHost`
   adopts the sidebar trees' sheet into each tree's shadow root once the document is parsed.
   Issue [#1617](https://github.com/vimma-browser/vimma/issues/1617).)
5. Firefox's privileged pages listed in Summary, and the print settings, are on `--vimma-bg`,
   their cards on `--vimma-bg-dark` bordered `--vimma-muted`, their text `--vimma-fg` and
   `--vimma-fg-dim`, their links `--vimma-text-accent`, their accent (the selected category,
   checkboxes, toggles, primary buttons, the selected row) `--vimma-mode-normal` with
   `--vimma-mode-normal-fg` text. Every design token not mapped takes its light or dark value
   from the theme's colour scheme.
   (Since changed: Tab Overview, `about:firefoxview`, is one of these pages: its page on
   `--vimma-bg`, its cards on `--vimma-bg-dark`, their links `--vimma-text-accent`, and the
   selected item of its navigation the accent, where Nova painted Firefox's violet pill. The
   History sidebar's import promo, shown again with
   `browser.tabs.firefox-view.importHistory.dismissed` set to `false`, is a card on `--vimma-bg`
   bordered `--vimma-muted` with `--vimma-fg` text instead of Firefox's violet. Issue
   [#912](https://github.com/vimma-browser/vimma/issues/912).)
   (Since changed: the area around the paper in the print preview is `--vimma-bg`, and the
   preview's scrollbar `--vimma-muted` on `--vimma-bg`, where Firefox paints a grey gradient
   under every theme. The preview is a static copy of the page in its web content process, and
   the grey is the page sequence's background, an anonymous box only a user-agent sheet can
   style (`ua.css`, `::-moz-page-sequence`), so `ThemeHost` registers one agent sheet with the
   style sheet service, with the tokens inside `@media (-moz-print-preview)`: it applies to no
   other document, and a web page cannot query that media feature. A preview already open takes
   a theme change when it is opened again. Issue
   [#1617](https://github.com/vimma-browser/vimma/issues/1617).)
   (Since changed: the backdrop behind a tab's page until the page paints, which shows while a
   slow page loads, a new tab or the start page opens, or a window opens, is `--vimma-bg`, in
   private windows too. Firefox paints it from `--tabpanel-background-color`
   (`content-area.css`), near-white or grey by its own content scheme, which does not see the
   scheme Vimma fixes on the `<browser>`, so a dark theme on a desktop that reports light flashed
   near-white before each page. The rule is in `firefox-chrome.css`, tested by
   `browser_vimma_tab_backdrop.js`. What a page paints itself, its own white first paint
   included, stays the page's, and no separate colour key was added, because the theme's
   `background` already names this colour. Issue
   [#2769](https://github.com/vimma-browser/vimma/issues/2769).)
6. Settings' default-browser card shows its text and button without Firefox's mascot.
7. All of it follows a theme change (`omarchy-theme-set`, `:theme`) without reopening the surface.
8. With the system's high-contrast setting on (`prefers-contrast` or `forced-colors`), every
   surface keeps Firefox's own high-contrast colours.
9. Pages Firefox loads in a web content process (`about:logins`, `about:newtab`, error pages)
   and web pages are not touched.

## Research

Checked against the Firefox 158.0 source in `engine/` (`surfer.json`).

- The find bar paints `var(--toolbar-background-color)` and its field
  `var(--toolbar-field-background-color)`, with `-moz-dialogtext` text and, without Nova,
  `-moz-dialog` (`toolkit/themes/shared/findbar.css:27`, `:28`, `:32`). It is in the browser
  window's document, so a window author sheet reaches it.
- Menus take `--panel-background-color: Menu` and `--panel-text-color: MenuText`
  (`toolkit/themes/shared/popup.css:15-16`); the active item is `-moz-menuhover` with
  `-moz-menuhovertext` (`toolkit/themes/shared/menu.css:280-281`); on Linux the open menu bar
  item is underlined `AccentColor` (`menu.css:215`). The arrow panels are themed by
  `firefox-toolbar.css` already.
- The design-system tokens are declared on `:root` (and anonymous-content hosts) only, inside
  cascade layers, many as `light-dark()` pairs
  (`toolkit/themes/shared/design-system/dist/tokens-shared.css:8-11`, `tokens-brand.css`), so
  an unlayered author sheet on `:root` overrides them and shadow trees inherit the result.
  In-content pages read them through `toolkit/themes/shared/in-content/common-shared.css`: the
  primary button (`:265-271`) and the selected list row, `--color-accent-primary-selected` with
  `--text-color-accent-primary-selected` (`:769-773`).
- The privileged pages load in the parent process with the system principal: their about:
  entries have `IS_SECURE_CHROME_UI` and no `URI_MUST_LOAD_IN_CHILD`
  (`browser/components/about/AboutRedirector.cpp:68`, `:104`, `:137`;
  `docshell/base/nsAboutRedirector.cpp:97`, `:107`, `:179`, `:197`, `:207`). The window's sheets
  do not reach their documents, and their CSP refuses a `data:` style element, as for the
  sidebar's documents ([firefox-sidebar-theme](firefox-sidebar-theme.md)).
- A prompt over a tab, the print settings and Settings' dialogs are documents in a SubDialog
  `browser.dialogFrame`; SubDialog sets `subdialog` on the document's root after it loads
  (`toolkit/modules/SubDialog.sys.mjs:382`). A dialog with `subdialog` draws in-content buttons
  (`toolkit/content/widgets/dialog.js:56`); in a window of its own it draws native buttons from
  `button.css` (`dialog.js:82`) inside the `<dialog>`'s shadow root.
- The default-browser card is a `moz-promo` whose image is
  `chrome://global/skin/illustrations/kit-concerned.svg` or `kit-happy.svg`
  (`browser/components/preferences/main.js:469`, `:491`); its image box is
  `width: var(--promo-image-size)` (`toolkit/content/widgets/moz-promo/moz-promo.css:57`).
- With the system high-contrast setting (`ui.useAccessibilityTheme`), chrome documents and these
  pages match `prefers-contrast` (`layout/style/nsMediaFeatures.cpp:323-344`); content documents
  also match `forced-colors`.

## Design

`ThemeHost` (`ui/theme-host.mjs`) loads one more window sheet, `firefox-chrome.css`, next to
`firefox-toolbar.css`, and gives Firefox's own pages and dialogs the token sheet, `focus.css` and
`firefox-pages.css` as author sheets, as it does for the sidebar's documents. Both sheets point
Firefox's tokens at Vimma's inside `@media not ((prefers-contrast) or (forced-colors))`.

1. **Tokens, not per-element rules.** The sheets set Firefox's own tokens (`--toolbar-*`,
   `--panel-*`, the design-system tokens) and the colour scheme, and set a property directly only
   where Firefox paints a system colour (`-moz-dialog`, `-moz-menuhover`), because every widget
   reading a token then follows, including ones added in later Firefox versions. Rejected: rules
   per page and widget, because they break with each Firefox redesign.
2. **The colour scheme follows the theme.** Each surface gets `color-scheme:
var(--vimma-color-scheme)`, so that every token left unmapped takes its own light or dark
   value. Rejected: mapping every token, because most only need the right scheme.
3. **Surfaces as Vimma lays them out.** Pages are on `--vimma-bg` with cards on
   `--vimma-bg-dark`, as `about:vimma` is; dialogs, menus and the find bar are on
   `--vimma-bg-dark`, as the pickers and the status bar are, so the dialog stands off the page
   behind it.
4. **The accent is the normal-mode badge's pair.** `--color-accent-primary` and the primary
   button are `--vimma-mode-normal` with `--vimma-mode-normal-fg` text, as the arrow panels'
   main buttons are (`firefox-toolbar.css`), because that pair is chosen to be readable. Links
   are `--vimma-text-accent`, a text token whose contrast is checked.
5. **Which documents.** A document gets `firefox-pages.css` when it has the system principal and
   is (a) one of the parent-process about: pages listed in `THEMED_PAGES` in a `<browser>` of a
   themed window, (b) in a SubDialog frame of a themed window or of a themed page, or (c)
   `commonDialog.xhtml` in a window of its own while a window is themed. They are found through
   `document-element-inserted`, before they are styled, as the sidebar's documents are. The
   system-principal check is there so that no web page is ever touched. Rejected: every
   system-principal document, because DevTools and other chrome documents have their own
   themes. (Since changed: `firefoxview` joins `THEMED_PAGES`; its entry has
   `IS_SECURE_CHROME_UI` and neither `URI_CAN_LOAD_IN_CHILD` nor
   `URI_MUST_LOAD_IN_CHILD` (its `{"firefoxview", …}` entry in `AboutRedirector.cpp`), so it loads
   in the parent process with the system principal. It paints its page and cards from the new
   tab page's tokens, which it sets itself (`firefoxview.css`: `--newtab-background-color`,
   `--newtab-background-color-secondary`, `--newtab-text-primary-color`,
   `--newtab-primary-action-background`), so
   `firefox-pages.css` points those at Vimma's as well; no other page it reaches reads them.
   Issue [#912](https://github.com/vimma-browser/vimma/issues/912).)
   (Since changed: the History sidebar's import promo is a `moz-promo` of type `vibrant`, whose
   colours are tokens set on `:host` in its own shadow root (`moz-promo.tokens.css`, built from
   `--color-violet-*`), inside `sidebar-history`'s shadow root. No author sheet of the document
   reaches it, and a sheet adopted into its shadow root would need a hook after Lit renders it.
   `ThemeHost` loads `firefox-sidebar-promo.css` as an agent sheet into the sidebar's documents
   of a themed window: a document's agent sheets apply inside its shadow trees, and their
   `!important` declarations win over the shadow root's author rules. It sets only the promo's
   four `--promo-*-vibrant` tokens, inside the high-contrast guard. Rejected: remapping
   `--color-violet-*` on the sidebar documents' root, because those tokens also feed Nova's
   buttons, text and accent. Issue [#912](https://github.com/vimma-browser/vimma/issues/912).)
6. **The mascot is hidden, not replaced.** `moz-promo` cards whose image is a
   `illustrations/kit-*` file get `--promo-image-size: 0`, because the image is Mozilla's
   branding and the card reads the same without it. Rejected: a Vimma image in its place,
   because the `src` is set in the card's shadow root and only a patch to `main.js` could change
   it.
7. **Native dialog buttons get an adopted sheet.** A prompt in a window of its own draws native
   buttons in the `<dialog>`'s shadow root, where `::part(dialog-button)` cannot select the
   default one, so one sheet is adopted into that shadow root (as the sidebar's trees get one)
   with the tinted and primary looks. It is decided by the window having no embedder, because
   the `subdialog` attribute arrives only after the document loads. (Since changed: the import
   wizard's list of browsers is a XUL `<panel>` in the `<migration-wizard>`'s shadow root, which
   the wizard's own sheet fills with the system's `Menu` colour, so a sheet is adopted into that
   shadow root as well, when the wizard asks for its state (`MigrationWizard:RequestState`),
   before its dialog shows. Issue [#905](https://github.com/vimma-browser/vimma/issues/905).)
8. **`<select>` drop-downs keep the page's colours.** `#ContentSelectDropdown > menupopup` is
   excluded, because it belongs to the page and Firefox fills it from the `<select>`'s own
   styles.
9. **Content-process pages are out of reach.** `about:logins`, `about:newtab` and error pages
   load in a content process, where `ThemeHost` has no document to attach to. Theming them
   needs a content actor and is not part of this spec.

## Security and privacy

No new surface: the change adds CSS to documents of Firefox's own front end, through the same
`windowUtils.loadSheetUsingURIString` author sheets used for the sidebar. No script runs in those
documents and nothing is read from them. The system-principal check keeps web pages out.
(Since changed: each themed page's window has one capturing `MigrationWizard:RequestState`
listener, added from the parent's own code, that reads only the event target's local name and
shadow root and adopts a constant sheet into a `<migration-wizard>`'s shadow root; it parses no
page content and restyles none of the wizard's status, error or permission messages. Issue
[#905](https://github.com/vimma-browser/vimma/issues/905).)
(Since changed: Tab Overview gets the same author sheets as the other privileged pages, and the
sidebar's documents one more agent sheet, `firefox-sidebar-promo.css`; both are constant files
loaded only into parent-process, system-principal documents, never a web page. They change
colours only: no security or permission UI lives in Tab Overview or the promo, and under high
contrast Firefox's own colours stay. Issue
[#912](https://github.com/vimma-browser/vimma/issues/912).)
(Since changed: Settings and the dialogs these sheets reach get one more agent sheet,
`firefox-settings-controls.css`, a constant file loaded only into those parent-process,
system-principal documents; it sets the font family of a visual picker's item and of checkboxes,
nothing else. Issue [#1617](https://github.com/vimma-browser/vimma/issues/1617).) (Since changed:
it also sets the font family of a drop-down list, `panel-list`, with `!important`, still in
those documents only. Issue [#1617](https://github.com/vimma-browser/vimma/issues/1617).)
(Since changed: it also colours Privacy & Security's status shield, which `jar.mn` overrides with
a context-paint copy ([firefox-surfaces-trim](firefox-surfaces-trim.md) decision 9): the
accent and the card's surface, or under high contrast the system's text and canvas colours, as
Firefox's purple gradients are no longer in the file. Issue
[#1617](https://github.com/vimma-browser/vimma/issues/1617).)

## Tests

- `tests/browser/browser_vimma_firefox_surfaces_theme.js`, `firefox_surfaces_follow_the_theme`:
  in the built-in palette dark and light and in a base-only Omarchy theme, the find bar
  (computed and painted, from a `drawSnapshot`), a menu and its active item, the menu bar, a
  tab-modal and a window-modal alert, and `about:preferences`, `about:addons`,
  `about:downloads`, `about:support`, `about:config` (tokens, text, and the canvas painted from
  a `drawSnapshot`), and the hidden mascot.
- Same file, `high_contrast_keeps_firefox_colours`: with `ui.useAccessibilityTheme` the find bar
  and `about:preferences` keep Firefox's colours.
- `tests/browser/browser_vimma_firefox_wizard_theme.js` (since added, #905): the import wizard's
  dialog, text, buttons, checkboxes and list of browsers in the same three themes and after it
  is reopened, and Firefox's colours with high contrast. The wizard reads only Firefox's test
  migrator.
- `tests/browser/browser_vimma_firefoxview_theme.js` (since added, #912): Tab Overview's page
  (computed and painted), cards, links, accent, selected and other navigation items and button
  tints, and the History sidebar's import promo, in the same three themes with Nova on; with
  high contrast both keep Firefox's colours.
- `tests/browser/browser_vimma_firefox_dialogs_look.js` (since added, #1617): Change Primary
  Password's other button bordered `--vimma-muted` and its disabled OK the accent, with the
  corners and font of [firefox-surfaces-trim](firefox-surfaces-trim.md) decision 8, and selected
  text in its field and a prompt's on `--vimma-selection` with `--vimma-fg-bright`, and Clear
  data's Delete on `--vimma-error` with `--vimma-error-fg` text, and the certificate and device
  managers' tree scrollbars `--vimma-muted` on `--vimma-bg-dark`.
- `tools/test/chrome-css.test.ts`: every Firefox text-colour token the sheets set
  (`--*text-color*`, `--*link-color*`, `--*icon-color*`, `--*icon-fill*`) is set to a Vimma
  text token whose contrast `packages/vimma-core/test/a11y.test.mjs` checks.

## Docs and changelog

- `docs/guide.md`, "Colours and themes" and "Features at a glance": the surfaces that follow the
  theme, the hidden mascot, high contrast, and the content-process pages that do not.
- `CHANGELOG.md` [Unreleased]: Firefox's find bar, menus, dialogs and settings pages follow the
  theme.

## Delivery

One PR: the two sheets, the `ThemeHost` changes, the tests and the guide.

## Open questions

None.

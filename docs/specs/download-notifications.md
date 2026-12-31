# Spec: download-notifications

Status: implemented · Area: `packages/vimma-core/src/ui/downloads.ts`,
`ui/statusbar.ts`, `config/defaults.ts`, `config/config.ts`, `keys/actions.ts`, `keys/cmdline.ts`;
`src/browser/base/content/vimma/host/download-ops.mts`, `host/VimmaHost.sys.mts`,
`ui/statusbar.mts`; `docs/security/21-downloads-picker.md`; generated `docs/config.md`,
`docs/bindings.md`, `packages/vimma-core/defaults.toml` · Upstream patches: none · ADR: none.
No new dependency.

Issue: [#2707](https://github.com/vimma-browser/vimma/issues/2707)

Builds on [downloads](downloads.md) (the picker and the status bar's `downloads` segment),
[m2-tab-keys](m2-tab-keys.md) (notices), [vimma-mcp](vimma-mcp.md) (decision 15: the desktop
notification for an agent's question) and [agent-one-question](agent-one-question.md) (what an
agent is told about its downloads). Vimma paths were checked on `main` at 0bafbaba. Engine paths
are relative to `engine/` and were read in Firefox 162.0.2 (`surfer.json`).

## Summary

When a download finishes, fails or is blocked, Vimma says so with the file's name in a notice at
the foot of the window, and two commands open the last finished file or show it in its folder.
When no Vimma window is in use, a desktop notification says that the downloads ended, so a long
download can be left alone. While a download runs, the status bar says how long it has left.
Nothing here opens a file by itself, and agents get no new access.

## Problem

- The end of a download shows as `↓ done` on the status bar for 10 seconds
  (`packages/vimma-core/src/ui/downloads.ts`, `DONE_MS`), in the dim colour, among the other
  segments. A reader looking at the page misses it. The file's name reaches only screen readers,
  through the status bar's live region (`downloadEnds` in the same module).
- Acting on the file takes the picker: `ctrl+b d`, find the row, `Enter` or `s`. The row is the
  first one only while no other download is active, since the picker lists active downloads
  before recent ones.
- With Vimma on another Hyprland workspace, minimised or behind another window, nothing says
  that a download ended. A 20-minute download is checked by switching back to look.
- While a download runs, the status bar shows a percentage (`↓ 42%`). The time left and the
  file's name are in the picker only, which covers the page while it is open.

## Behaviour

1. As a Vimma user, when a download ends in a normal window, the window in use shows a notice:
   `downloaded report.pdf (3.1 MB) · :downloadopen · :downloadshow`,
   `download failed: report.pdf · ctrl+b d` or `download blocked: report.pdf · ctrl+b d`. The
   first is an ordinary notice, the other two are error notices (at least 6 seconds). `:messages`
   keeps them. The keys named are the user's own bindings. (Decisions 8 and 9.)
2. As a Vimma user, `:downloadopen` opens the last download that finished in this window's kind
   (normal or private) since Vimma started, as `o` does in the picker, and `:downloadshow` shows
   it in its folder, as `s` does. With none, or with the file gone, the notice says why
   (`no finished download`, `the file is missing`). Both are actions (`download_open_last`,
   `download_show_last`) that can be bound in `config.toml`; neither has a default key.
   (Decision 9.)
3. As a Vimma user, a download I canceled raises no notice, and neither does one that ended
   before Vimma started.
4. As a Vimma user, several downloads that end in the same second share one notice
   (`downloaded 3 files · ctrl+b d`), and a notice for a failed or blocked download is not
   replaced by a later `downloaded` one while it shows. (Decision 13.)
5. As a Vimma user with no Vimma window in use (another application has the focus, or Vimma is
   minimised or on another workspace), a desktop notification titled `Vimma` says
   `Download finished` when the last running download ends, or `2 downloads finished`,
   `1 download failed` or `1 download blocked`. A failed or blocked download notifies at once,
   without waiting for the others. A later notification replaces the earlier one. (Decisions 10
   and 13.)
6. As a Vimma user, the desktop notification carries no file name, site or path unless
   `[downloads] notify = "names"`, which makes it `Download finished: report.pdf`. A private
   window's download is never named in it. (Decisions 11 and 15.)
7. As a Vimma user, clicking the desktop notification brings Vimma's window to the front and
   opens the downloads picker there. It never opens the file. On a notification server without
   actions the notification is shown without a click action. (Decision 12.)
8. As a Vimma user, `[downloads] notify = "off"` turns the desktop notification off, and
   `[downloads] notice = false` turns the in-window notice off. The status bar's segment and the
   screen reader's announcement stay. (Decisions 8 and 10.)
9. As a Vimma user, a download of the agent workspace raises none of these: its own notice
   (`saved "hello.sig" to ~/Downloads/vimma-agent, scanned (ClamAV)`) and the agent's reply
   already report it, and `:downloadopen` never opens one. (Decision 14.)
10. As a Vimma user, while one download runs the status bar shows `↓ 42% · 3:10 left`, and
    `↓ report.iso 42% · 3:10 left` when the bar has room; for several, `↓ 3 · 42% · 3:10 left`
    with the time the last one needs. The segment falls back to `↓ 42%` before it takes room from
    the title. (Decision 16.)
11. As a Vimma user on macOS, behaviours 1 to 10 are the same; the desktop notification goes to
    Notification Centre, and the Dock icon shows Firefox's own progress bar, as today.
    (Decision 17.)
12. As a screen-reader user, the notice is announced once in place of today's status bar
    announcement, so a download's end is not read twice.
13. As a Vimma user, the notice follows the window's theme (Omarchy or stock), and nothing added
    here moves or animates.
14. As an agent, no tool or `vimma_keys` action runs `download_open_last` or
    `download_show_last`, and no desktop notification is raised on an agent's behalf by this
    feature.

## Research

**Vimma today.**

- The window's `DownloadStatus` (`host/download-ops.mts`) is a view on the window's download
  list: the private session's list in a private window, the profile's otherwise (`listFor`). On
  each change it calls core `downloadEnds`, which returns the announcements
  (`download finished: report.pdf`) for downloads that ended since the last call, skips canceled
  ones and those that ended before the list was first read, and joins several into one text.
  The host writes that text to the status bar's live region; nothing is drawn.
- The segment is core `downloadSegment` (`packages/vimma-core/src/ui/downloads.ts`): `↓ 42%`,
  `↓ 3 · 42%`, `↓ 3`, `↓ paused`, then `↓ done` for `DONE_MS` (10 s), or `↓ failed` and
  `↓ blocked` until the picker opens. Its summary already holds the time left
  ([downloads](downloads.md), decision 9), which the segment does not show. Agent downloads are in
  the normal window's list and count in its segment.
- A notice (`ui/notice.mts`) is a popover above the status bar that never takes focus or keys.
  It stays 3 to 10 seconds by its length, an error at least 6 seconds, scaled by
  `[ui] notice_ms`; each window keeps its last 50 for `:messages`; a polite and an assertive live
  region announce it. One notice shows per window, and a new one replaces it. Its colours are
  the theme's variables (`src/browser/themes/shared/vimma/notice.css`: `--vimma-bg-dark`,
  `--vimma-fg`, `--vimma-muted`, `--vimma-radius`), and the stylesheet has no transition or
  animation.
- Vimma already raises desktop notifications for agents: `desktopAlert` in `host/agent-ui.mts`
  creates an `nsIAlertNotification` titled `Vimma` and shows it through `nsIAlertsService`,
  only when the asking window is not `Services.focus.activeWindow`, unless
  `[mcp] notify = false`. Its text names who asks and what kind of step, never a URL or a title,
  and it has no click action or buttons ([vimma-mcp](vimma-mcp.md), decision 15), because it can
  show on a lock screen or a shared screen.
- An agent workspace download raises its own notices from `ctl/AgentDownloads.sys.mts`
  (`downloadSavedNotice`, `downloadRefusedNotice` in
  `packages/vimma-core/src/agent/agent-downloads.ts`), and
  [agent-one-question](agent-one-question.md) (behaviour 10 and decision 11) adds each file's
  outcome to the
  result of the agent's step. Vimma never opens such a file
  ([downloads](downloads.md), decision 8).

**Firefox.**

- Firefox raises no system notification when a download ends: no caller of the alerts service
  exists under `browser/components/downloads/` or `toolkit/components/downloads/`, and no
  `browser.download.*` pref in `browser/app/profile/firefox.js:948-993` controls one. Its only
  signals are the downloads panel and the toolbar button's animation, which Vimma's hidden
  toolbar does not show ([downloads](downloads.md), Problem).
- **Alerts.** `nsIAlertNotification.init` takes a name, a title, a text, `aTextClickable`,
  `aInPrivateBrowsing`, `aRequireInteraction` and `aSilent`
  (`toolkit/components/alerts/nsIAlertsService.idl:80-93`). `nsIAlertsService.showAlert` takes
  an observer that hears `alertclickcallback` and `alertfinished` (`:306-335`). With
  `alerts.useSystemBackend` at its default `true` (`modules/libpref/init/StaticPrefList.yaml:337`)
  the platform's backend shows it, and its failure is returned to the caller with no fallback
  (`toolkit/components/alerts/nsAlertsService.cpp:273-278`).
- **Linux.** The backend loads libnotify (`toolkit/system/gnome/nsAlertsIconListener.cpp:130-135`),
  which talks to the desktop's `org.freedesktop.Notifications` server. A clickable alert adds the
  `default` action, which makes the whole bubble clickable (`:195-200`). When the server does not
  list the `actions` capability, a clickable alert fails with `NS_ERROR_FAILURE` (`:379-383`),
  so a caller must be ready to show it again without the click. A later alert with the same name
  closes the earlier one (`toolkit/system/gnome/nsSystemAlertsService.cpp:144-157`): a
  notification is replaced by closing and showing again, not updated in place, which a
  notification server may draw as a new bubble each time. The backend sets the `suppress-sound`
  and `desktop-entry` hints only (`nsAlertsIconListener.cpp:221-237`); it does not pass the
  private flag or a lock-screen visibility hint, so whether a notification's text shows on a
  locked screen is the notification server's choice. How Omarchy's shell and other servers treat
  a locked screen was not checked.
- **macOS.** The backend is `widget/cocoa/MacOSNotificationCenter.mm`, on
  `NSUserNotificationCenter` (`:139-142`, `:196-197`): title, text, sound unless silent. An alert
  flagged private is removed from Notification Centre when the last private window closes
  (`PbmTeardown`, `:358-368`). macOS decides per application whether notifications show at all
  and whether a locked screen previews their text. This was read in the source, not run on a
  Mac.
- **Taskbar and Dock progress.** Firefox already reports the downloads' summed progress to the
  platform: `DownloadsCommon.initializeForWindow`
  (`browser/components/downloads/DownloadsCommon.sys.mjs:228-234`) registers each window with
  `DownloadsTaskbar` (`DownloadsTaskbar.sys.mjs`), whose `onSummaryChanged` (`:265-289`) sets no
  progress, an indeterminate state or current and total bytes. On macOS the target is the Dock
  icon (`@mozilla.org/widget/macdocksupport;1`, `:51-56`; `widget/cocoa/nsMacDockSupport.mm:222`),
  one bar for normal and private downloads together (`:320-328`), and
  `DownloadsMacFinderProgress.sys.mjs` also shows each file's progress on its icon in Finder. On
  Linux the target is the X11 window property `_NET_WM_XAPP_PROGRESS`
  (`widget/gtk/nsWindowX11.cpp:210-230`), which XApp panels such as Cinnamon's read; the base
  window class's `SetProgress` does nothing (`widget/gtk/nsWindow.h:358`), and Firefox's own
  comment says there is no Wayland equivalent (`DownloadsTaskbar.sys.mjs:323-327`). So on
  Hyprland and every other Wayland compositor, Firefox shows no progress outside its window.
  Vimma's code does not touch any of this, so a Vimma build behaves as Firefox does; it was not
  run on a Mac.

## Design

`DownloadStatus` already knows when a download of its window ends and why. This feature gives
that event two more outputs (a notice and a desktop notification) and gives the segment the time
left. The text of each is built in core, so that it is unit tested without a browser.

1. **Core decides, the host shows.** Core `downloadEnds` returns, with its announcements, the
   structured ends (`{ id, name, size, end, agent }`); new pure functions `downloadEndNotice`
   and `downloadAlert` turn them, the config and the window's state (in use or not, private or
   not) into the notice's text and the notification's text or `null`, because the rules about
   names, private windows and agent downloads are the security-relevant part and must be tested
   without a build. `host/download-ops.mts` only calls `Notice` and `nsIAlertsService`.
2. **The notice replaces the status bar announcement.** When the notice is on, the host does not
   also write the end to the status bar's live region, because the notice has its own live
   region and the same sentence twice is noise for a screen-reader user. With
   `[downloads] notice = false` the announcement stays as today, so that turning the visual
   notice off never removes the spoken one.
3. **Nothing opens by itself.** No file, folder or picker opens when a download ends, because
   the picker takes every key and would swallow what the user is typing
   ([downloads](downloads.md), decision 11), and a file that opens itself is the behaviour
   Firefox's executable prompt exists to stop. A notice never takes keys either, so the notice
   names a command to run, not a key it listens for.
4. **The notice shows in one window.** The end of a download is shown in the most recent
   browser window of the download's kind (normal or private), not in every window, because each
   window keeps its own `:messages` list and four windows showing the same notice is four times
   the interruption. A private download never raises a notice in a normal window, so that a
   private file's name stays inside the private session, as the picker already keeps it
   ([downloads](downloads.md), decision 3).
5. **The same alert path as the agent notifications.** The desktop notification is an
   `nsIAlertNotification` through `nsIAlertsService`, as `desktopAlert` in `host/agent-ui.mts`,
   because that path already works on Linux (libnotify) and macOS (Notification Centre), is
   themed by the desktop and needs no new dependency or patch. It is `silent`, because a sound
   for a finished download is more than was asked for and the desktop's own settings cannot add
   one back per kind. A private download's alert is created with `aInPrivateBrowsing`, so that
   macOS removes it when the private session ends. Rejected: calling `notify-send` or D-Bus from
   Vimma's code, because it would be a second notification path to keep safe, for no feature the
   alerts service lacks.
6. **Theming and motion need no new code.** The notice is the existing `Notice`, which reads
   the theme's variables and has no transition, and the desktop notification is drawn by the
   desktop (on Omarchy, by its themed shell), so that the feature follows the Omarchy theme and
   `prefers-reduced-motion` without a rule of its own. The status bar's time left changes at
   most once a second, as the picker's rows do ([downloads](downloads.md), decision 12), so
   that the bar does not flicker.
7. **Agents get nothing new.** `download_open_last` and `download_show_last` stay off
   `AGENT_KEY_ACTIONS`, and both refuse an agent download with the picker's own words, because
   the last download in a normal window can be the agent's, and Vimma never opens one
   (docs/security/12-agents-mcp.md, M12). No MCP tool reads the notice or the notification.
8. **A notice in the window when a download ends.** The window shows a notice with the file's
   name and the commands that act on it, by the notices' usual times (an error notice for a
   failed or blocked download), kept in `:messages`, and `[downloads] notice = false` turns it
   off, because the notice is where Vimma already says what just happened, it never takes keys,
   and `↓ failed` and `↓ blocked` already stay on the bar until the picker is opened, so nothing
   is lost when the notice goes. Rejected: the status bar only, because a reader looking at the
   page misses a dim `↓ done`. Rejected: a notice that stays until the next key, because it
   would cover the foot of the page for as long as the user only reads.
9. **Two commands without default keys.** `:downloadopen` and `:downloadshow`, the actions
   `download_open_last` and `download_show_last`, act on the last finished download of this
   window's kind, and the notice names them, because the file's row is not first in the picker
   while another download runs, a command costs no default key, and a user who wants a key
   binds one in `config.toml`. A default key can follow in a keymap change of its own once the
   commands have been used. Rejected: the picker only, because it takes three keys and a search
   for the row. Rejected: default keys now, because a key is harder to take back than to add.
10. **A desktop notification, on by default, only while no Vimma window is in use.**
    `[downloads] notify = "off"` turns it off. It is on because this is the case the status bar
    cannot cover, the agent notifications already set the precedent of on by default with one
    key to turn them off, and a notification raised only while Vimma is not in use cannot
    interrupt work in Vimma. Rejected: none, and off by default, because the user who leaves a
    long download is the one who would not know the setting exists. Rejected: only for a
    download that ran longer than 30 seconds, because it adds a threshold to explain for little
    gain: a short download rarely ends after the user has left.
11. **The desktop notification names no file by default.** `[downloads] notify` takes `"plain"`
    (the default: `Download finished`), `"names"` (`Download finished: report.pdf`) or `"off"`,
    because a notification can show on a lock screen, a shared screen and in the notification
    history, the agent notifications leave titles and sites out for that reason, and Vimma's
    defaults lean to privacy; a user on a private desk sets `"names"` once. The site and the
    path are never shown, whatever the value. Rejected: always naming the file, and `"names"` as
    the default, because the name would then reach a lock screen without the user having chosen
    it. Rejected: never naming it, because on a private desk the name is the useful part.
12. **A click focuses Vimma and opens the downloads picker.** It never opens the file, because
    the click is the user's own act, so the picker opening does not swallow typing, and the
    picker is where the open keys and Firefox's executable prompt are. Where the notification
    server has no actions, the notification is shown without the click. Rejected: no click
    action, as the agent notifications, because the user who clicks wants to get to the file.
    Rejected: opening the file or its folder, because a habitual click would open a file a page
    chose.
13. **Several downloads: joined notices, one replaced desktop notification.** In the window each
    end has its notice, joined into one when they end in the same second; on the desktop one
    notification is replaced, raised when the last running download ends
    (`3 downloads finished`) and at once for a failed or blocked one, because in the window each
    file's end is news while the user is there, and outside it the moment worth coming back for
    is when everything is done or something needs a decision; one replaced notification also
    keeps the notification history short. Rejected: a notification for each download, because
    ten files would be ten bubbles. Rejected: the notice also waiting for the last download,
    because a user at the window would hear of a finished file late.
14. **Agent workspace downloads stay quiet here.** They raise no download notice and no desktop
    notification and are never a target of `:downloadopen` or `:downloadshow`; they keep their
    own notice (`saved "…" to …, scanned (ClamAV)`), the `◇ agent` row in the picker and their
    place in the status bar's count. This is because the agent workspace already reports each
    file to the user and to the agent, a second notice would replace the first within the same
    second, and a desktop notification for a file the user did not ask for by hand is noise. The
    count stays, since a running agent download still uses the connection. Rejected: the same
    notice and notification marked `◇ agent`, for those reasons. Rejected: also leaving them out
    of the count, because the bar would then show nothing while the connection is in use.
    (Since changed: a file Vimma writes at the user's command, `:api export` and
    `:agent export`, raises no download notice, desktop notification or status-bar end either,
    because the command's own notice already names the file and its folder, and a `downloaded`
    notice given as the file is listed would flash before it and add a second line to
    `:messages`.)
15. **A private window's download notifies without a name.** Its desktop notification carries no
    name whatever `notify` says, and its in-window notice, with the name, shows in the private
    window only, because the end of a long private download is as worth knowing, the plain text
    reveals nothing but that a download ended, and the name stays inside the private session, as
    in the picker. Rejected: no notification for a private download, because the user would
    have to switch back to look. Rejected: as a normal window, because `"names"` would then put
    a private file's name in the notification history.
16. **The status bar shows the time left.** The segment gains the time left, and for a single
    download its name when the bar has room (`↓ report.iso 42% · 3:10 left`); several show the
    count, the percentage and the longest time left. This is because the status bar is already
    the persistent line, the summary already holds the time left, and no threshold is needed
    when the text simply appears with the first estimate. Rejected: a second, persistent
    progress line above the status bar, because it spends a line of the page on what fits in
    the bar. Rejected: a desktop notification that updates with the percentage, because the
    Linux backend replaces a notification by closing it and showing a new one (Research), which
    a notification server may draw as a new bubble at every step and which fills its history.
    The name is cut in the middle, keeping its end, to at most 32 columns, and to no fewer than
    8 before it is left out, because a long name would otherwise crowd out the title and a type
    such as `.iso` tells the most. An agent workspace download is counted but never named here,
    as decision 14 keeps it to the count. A private window's bar names its own download, which
    stays inside the private session (decision 15).
    The taskbar and Dock progress Firefox already sets stays as it is and costs nothing: it
    works on macOS (the Dock icon, and the file's icon in Finder) and on X11 desktops whose
    panel reads `_NET_WM_XAPP_PROGRESS`, but not on Wayland, so it cannot be the answer on
    Hyprland.
17. **macOS in the same deliveries.** The behaviour is the same on macOS, and the macOS-only
    points (the notification appears in Notification Centre, the click focuses Vimma, a private
    one is removed with its session) are checked on a Mac before delivery 2 is called done,
    because the alerts service hides the platform and no code here is platform-specific; only
    the check on real hardware differs. Rejected: Linux first with macOS in a later delivery,
    because it would split one platform-neutral change in two.

## Security and privacy

- **File names outside the window.** A desktop notification can show on a lock screen, on a
  shared screen and in the notification server's history, which Vimma cannot clear. A file name
  can be private (`payslip-2026-11.pdf`, `test-results.pdf`). This is why the default
  leaves the name out (decision 11) and why a private window's download is never named
  whatever the setting (decision 15). The site and the path never appear in it.
- **Untrusted text.** A file name is chosen by the site. The notice and the notification are
  plain text: the name is cut to 60 characters and made one line, as agent notices already do
  (`oneLine` in `packages/vimma-core/src/agent/agent-downloads.ts`), and the alert is created
  without markup, so a name cannot add a link, a second line that reads as Vimma's own words, or
  a control character.
- **A click never opens a file.** Clicking the notification only focuses Vimma and opens the
  picker (decision 12), where `o` keeps Firefox's executable prompt and the agent refusals. So a
  page that starts a download and a user who clicks the bubble out of habit do not together run
  a program.
- **The new commands** act on a file already on disk through the same `downloadKey` reducer as
  the picker's `o` and `s`, so rules D1 to D6 of `docs/security/21-downloads-picker.md` hold
  unchanged; the implementing pull request adds the rules above to that page (the notification's
  text, private windows, the click) and gets the separate security review.
- **Agents.** No new surface: no tool, no key action, and agent downloads stay out of the new
  outputs (decision 14).

## Tests

Written first and seen to fail.

- Vitest, `packages/vimma-core/test/downloads.test.ts`:
  `a finished download's notice names the file, its size and the commands`;
  `a failed or blocked download's notice is an error and names the picker's key`;
  `ends in the same second share one notice`; `a canceled download raises no notice`;
  `an agent download raises no notice and no alert`;
  `the alert is null while a Vimma window is in use`;
  `the alert carries no name unless notify is "names"`;
  `a private download's alert never carries a name`;
  `the alert waits for the last running download, but not for a failure`;
  `a name is cut to 60 characters and one line`;
  `notify "off" gives no alert, notice false gives no notice`;
  `the segment shows the time left, and the name when it fits`;
  `the segment for several shows the count, the percentage and the longest time left`;
  `download_open_last refuses an agent download`.
- Vitest, `config.test.ts`: `[downloads] notify takes "plain", "names" or "off"`,
  `an unknown [downloads] key is a config error`. `agent-keys.test.ts`:
  `download_open_last and download_show_last are not agent key actions`.
- Mochitest, `tests/browser/browser_vimma_download_notices.ts` (with the alerts service
  replaced by a mock, as Firefox's own tests do):
  `test_a_finished_download_shows_a_notice_with_its_name`,
  `test_the_end_is_announced_once`,
  `test_no_alert_while_the_window_is_active`,
  `test_an_alert_without_a_name_while_no_window_is_active`,
  `test_a_private_download_is_never_named_and_never_noticed_in_a_normal_window`,
  `test_clicking_the_alert_opens_the_picker_and_no_file`,
  `test_an_alert_the_server_refuses_as_clickable_is_shown_without_the_click`,
  `test_downloadopen_opens_the_last_finished_file`,
  `test_downloadshow_refuses_a_missing_file`,
  `test_an_agent_download_raises_neither`.
- e2e, `tests/e2e/scenarios/download-notice.json`: a fixture download ends, with baselines of
  the notice and of the status bar's time left, in the stock theme and the Omarchy theme.

## Docs and changelog

- `docs/guide.md`, "Downloads": the notice, `:downloadopen` and `:downloadshow`, the desktop
  notification with its `[downloads]` keys and what it never shows, the time left on the status
  bar, and a line on the Dock's progress on macOS. "Features at a glance" gains the
  notification.
- `docs/security/21-downloads-picker.md`: the rules under "Security and privacy".
- `docs/config.md`, `docs/bindings.md` and `defaults.toml`, regenerated.
- Changelog, from the commit subjects: `feat(downloads): a notice names a finished download`,
  `feat(downloads): a desktop notification when downloads end while Vimma is not in use`,
  `feat(downloads): the status bar shows a download's time left`.

## Delivery

Each is independently mergeable and behind no feature flag, because each is complete and
useful alone.

1. **The notice and the two commands.** Core `downloadEndNotice`, the structured ends,
   `[downloads] notice`, `download_open_last` and `download_show_last` (a keymap change:
   regenerated bindings docs), behaviours 1 to 4, 9 and 12 to 14.
2. **The desktop notification.** Core `downloadAlert`, `[downloads] notify`, the click, the
   security rules and the separate review; behaviours 5 to 8 and 11.
3. **Time left on the status bar.** `downloadSegment`'s new texts and their fitting
   (behaviour 10). It depends on neither of the others.

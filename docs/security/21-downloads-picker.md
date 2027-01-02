## 21. Downloads picker (`host/download-ops.mts`)

`ctrl+b d` (or `:downloads`) opens a picker over the window's downloads, where one key opens a
file, opens it in the system's app, shows it in a tab, shows it in its folder, copies its link or path, opens the
page it came from, pauses, resumes, cancels or retries a download, removes it from the list,
deletes its file, allows or removes a blocked download through Firefox's own dialog, or opens
Firefox's full downloads view. It lists files on your disk and
hands them to the OS, so these rules keep it to Firefox's own download code and out of an
agent's reach. Spec: [downloads](../specs/downloads.md).

**Reach:** only you, with `ctrl+b d`, `:downloads` or a key you bind. No control-socket or MCP
command reaches it, and an agent's keys are a fixed list without it (S7, M16). A `full`-role
connection holds your token and can press `ctrl+b d` as your keyboard can (§1). It shows what
Firefox's panel and Library show already, and stores nothing of its own. File names and
referring pages are chosen by the sites the files came from.

- D1. A row's file name, host, verdict and path **must** be set as text (C1), and a row **must**
  show the host a download came from, **never** its URL, so a token in a download link is not on
  screen; a download with no file path is named by its URL's last path segment or host. `y`
  copies the full link only on request.
  [`test_names_with_html_stay_text`](../../tests/browser/browser_vimma_downloads.ts),
  [`a row shows the host, never the URL`](../../packages/vimma-core/test/downloads.test.ts),
  [`a download with no file path is named by its URL's last segment, never the URL`](../../packages/vimma-core/test/downloads.test.ts)
- D2. A private window **must** list only its own private session's downloads, and a normal
  window **never** a private one; the status bar's segment counts the same way. A private
  download is gone with its session, as in Firefox.
  [`test_a_private_window_lists_only_private_downloads`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_a_private_window_counts_only_its_private_downloads`](../../tests/browser/browser_vimma_downloads.ts)
- D3. A download Firefox blocked by a verdict **must** be released only through Firefox's own
  dialog, `DownloadsCommon.confirmUnblockDownload` with the `chooseUnblock` type, opened by `!`
  with the picker closed first: that dialog words the warning by verdict, its default button
  (`Enter`) removes the file, and `Esc` cancels. Vimma **must never** use `chooseOpen`, whose
  default opens the file, and an allow **must** open nothing: a download whose question was
  answered "open" is released without opening, and the file is opened afterwards only with `o`,
  through Firefox's executable prompt. `!` **must** do nothing with
  `browser.safebrowsing.allowOverride` off, for a `Malware` verdict (which can only be removed,
  as in Firefox's Library), for an agent download (D4), or without blocked data. `Enter` on a
  blocked row **must** only show Firefox's reason and the keys that apply. The dialog's answer
  **must** act only on the download asked about, as in D5: if its state, data or file changed,
  or `allowOverride` was turned off, before the answer, nothing is done. Removing (`d`) and
  deleting (`shift+d`) blocked data **must** confirm the block (`Download.confirmBlock`), as
  Firefox's own remove does, and a content-analysis `Malware` download **must never** be removed
  or deleted from the picker, because the scanner, not the user, owns it. Firefox's dialog keeps
  Vimma's dialog keys (firefox-dialogs): `y` runs its first button, "Allow download", only once
  the keys are armed after `security.notification_enable_delay` with no key in between, so a key
  typed on into the dialog cannot allow it.
  [`test_a_blocked_download_unblocks_only_through_firefoxs_dialog`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_enter_in_firefoxs_unblock_dialog_never_reaches_the_picker`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_enter_on_a_blocked_download_says_why_and_the_keys`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_no_unblock_when_allowOverride_is_false`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_a_malware_verdict_can_only_be_removed`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_a_content_analysis_malware_verdict_cannot_be_unblocked_removed_or_deleted`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_d_on_a_blocked_download_deletes_its_data`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_D_on_a_blocked_download_confirms_the_block`](../../tests/browser/browser_vimma_downloads.ts),
  [`unblock needs blocked data and allowOverride`](../../packages/vimma-core/test/downloads.test.ts),
  [`a Malware verdict refuses !`](../../packages/vimma-core/test/downloads.test.ts),
  [`a content-analysis Malware verdict refuses !, d and shift+d`](../../packages/vimma-core/test/downloads.test.ts),
  [`an answer in Firefox's unblock dialog stands only while it still applies`](../../packages/vimma-core/test/downloads.test.ts)
- D4. An agent download (M11's test: its container, its tab's container, or a path in the
  quarantine folder) **must never** be opened, opened in the system's app, shown in a tab (D9),
  retried, allowed or
  followed to its referring page from the picker, because its file is admitted only under M12
  and its page was chosen by the agent; `o` is refused twice, by the picker and by M12's
  `launchDownload` override. Showing it in its folder, copying its link or path and removing it
  stay. A history entry with no file path is **never** retried from the picker either, because
  without its folder it cannot be told apart from an agent download. For any download, `u`
  **must** open only an `http:` or `https:` page, never a script,
  `data:` or `file:` address a page chose as its referrer, and **must** open it in the
  download's own container (the window's non-agent one for a history entry), **never** the agent
  workspace's, even with that workspace on screen: the full referrer may carry a token. The
  picker asks M11's test through `host/host-services.mts`, because `ctl/` sits above the host
  (ADR-026): `vimma.js` provides it there before the first window's host starts, and once it is
  provided nothing can replace it, because the registry is frozen and refuses a second value. Its
  check that the caller is `vimma.js` only catches mistakes: code that already runs with the
  system principal can run under that file name. Asked before it is provided, every download
  counts as an agent's. `vimma.js` hands it over as a loader (`agent/host-loaders.mts`), called on
  the picker's first question; a loader is provided once like a value, and if `AgentDownloads`
  fails to load, every download counts as an agent's too. The registry has no observer topic, control-socket command or agent
  command, and pages cannot load chrome modules.
  [`test_the_picker_never_opens_an_agent_download`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_vimma_js_provided_every_service_before_the_window_started`](../../tests/browser/browser_vimma_host_services.ts),
  [`test_only_vimma_js_provides_and_nothing_swaps_a_service`](../../tests/browser/browser_vimma_host_services.ts),
  [`test_code_named_vimma_js_still_cannot_replace_a_service`](../../tests/browser/browser_vimma_host_services.ts),
  [`test_a_service_that_fails_to_load_does_the_least`](../../tests/browser/browser_vimma_host_services.ts),
  [`test_before_it_is_provided_each_service_does_the_least`](../../tests/browser/browser_vimma_host_services.ts),
  [`test_the_question_then_yes_saves_to_the_quarantine_0600_unopened`](../../tests/browser/browser_vimma_mcp_downloads.ts),
  [`test_u_opens_the_referring_page`](../../tests/browser/browser_vimma_downloads.ts),
  [`an agent download refuses o, shift+o, t, u, r and !`](../../packages/vimma-core/test/downloads.test.ts),
  [`the keys that apply follow isCommandEnabled for each state`](../../packages/vimma-core/test/downloads.test.ts)
- D5. `shift+d` (delete the file) and `c` (cancel, which removes the partial data) **must** ask
  `y/N` first, and the picker **must** close before the question shows, because an open picker
  takes every key first and a `y` meant for the question would otherwise reach it. A yes **must**
  act only on the download asked about: if it left the list, changed state, or its file moved or
  went before the answer, nothing is done and the notice says so. Both run through Firefox's own
  commands (`Download.cancel` and `removePartialData`, `DownloadsCommon.deleteDownloadFiles`);
  `d` removes only the list and history entry, keeps the file, and does not ask, as in Firefox.
  [`test_cancel_asks_and_removes_the_partial_file`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_D_asks_and_deletes_the_file`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_the_y_answer_goes_to_the_question_never_to_the_picker`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_an_answer_does_nothing_if_the_download_changed`](../../tests/browser/browser_vimma_downloads.ts),
  [`shift+d and c need a y/N; d does not`](../../packages/vimma-core/test/downloads.test.ts),
  [`a yes stands only for the download asked about (docs/security/21-downloads-picker.md D5)`](../../packages/vimma-core/test/downloads.test.ts)
- D6. No agent role **may** reach the picker or the downloads list: `downloads.picker` is not
  one of `vimma_keys`' actions, no control or MCP command lists or opens a download, and no
  `ctl/` or `agent/` module imports the picker's ops.
  [`downloads.picker is not an agent key action (docs/specs/downloads.md decision 16)`](../../packages/vimma-core/test/agent-keys.test.ts),
  [`opens and reveals downloads only through Firefox's Download, from download-ops`](../../tools/security/test/chrome-source.test.ts)
- D7. The notice when a download ends and `:downloadopen` / `:downloadshow`
  ([download-notifications](../specs/download-notifications.md), delivery 1). The notice's file
  name **must** be one line without control or bidi characters and cut at 60 characters, set as
  text, and **never** carry the URL, the host or the path, because the site chose the name and it
  must not read as a second line of Vimma's own. A private download's notice **must** show only in
  a private window, and an agent download **must** raise none. Nothing **may** open by itself
  when a download ends: the notice takes no key and names a command. `download_open_last` and
  `download_show_last` **must** act only on the newest download of the window's own kind that
  finished since Vimma started, **never** on an agent download, and **must** run through the
  picker's own `downloadKey`, so D2 and D4 hold, and Firefox's executable prompt stays on `o`;
  neither is one of `vimma_keys`' actions (D6).
  [`a name is cut to 60 characters and one line`](../../packages/vimma-core/test/downloads.test.ts),
  [`an agent download raises no notice`](../../packages/vimma-core/test/downloads.test.ts),
  [`the last finished download is the newest to end since Vimma started, never an agent's`](../../packages/vimma-core/test/downloads.test.ts),
  [`download_open_last and download_show_last are not agent key actions`](../../packages/vimma-core/test/agent-keys.test.ts),
  [`test_a_private_download_is_never_noticed_in_a_normal_window`](../../tests/browser/browser_vimma_download_notices.ts),
  [`test_an_agent_download_raises_no_notice_and_is_never_the_last`](../../tests/browser/browser_vimma_download_notices.ts)
- D8. The desktop notification when downloads end
  ([download-notifications](../specs/download-notifications.md), delivery 2). It can show on a
  lock screen, a shared screen and in the notification server's history, which Vimma cannot
  clear, so what reaches it is kept to the least. It **must** be raised only while no Vimma
  window has the focus, and **never** for an agent download. Its title **must** be `Vimma` and
  its text a count and an outcome (`Download finished`, `2 downloads ended: 1 failed`), with no
  file name unless `[downloads] notify = "names"`; even then only a single download's own file
  name, made one line without control or bidi characters and cut at 60 characters as in D7, and
  **never** a private download's name, the URL, the host or the path: a download that ended
  before it had a file, whose row is named from its URL, is counted, not named. Firefox's libnotify
  backend escapes `&`, `<` and `>` in the text for a server that renders markup
  (`nsAlertsIconListener.cpp`), so a name cannot add a link or formatting. The ends a
  notification waits to report **must** be dropped with the private session (Firefox's
  `last-pb-context-exited`) and once their download leaves the list, so a later notification
  never counts an earlier private session's downloads. It **must** be plain text, silent, and
  flagged private for a private download, so that macOS removes it with the private session. A
  click **must** only focus Vimma's most recent window of the download's kind and open the
  downloads picker there, **never** open a file or its folder, so a page that starts a download
  and a habitual click on the bubble do not together run a program: `o` in the picker keeps
  Firefox's executable prompt and D4. On Linux a notification server without the `actions`
  capability refuses a clickable alert, and Vimma then shows the same text without the click.
  It goes through Firefox's alerts service only (`nsIAlertsService`), never a second path such
  as `notify-send` or D-Bus. No agent role, control-socket or MCP command raises, reads or
  clicks it (D6).
  [`the alert carries no name unless notify is names`](../../packages/vimma-core/test/downloads.test.ts),
  [`a private download's alert never carries a name`](../../packages/vimma-core/test/downloads.test.ts),
  [`a named alert cuts the name to 60 characters and one line`](../../packages/vimma-core/test/downloads.test.ts),
  [`the alert is null while a Vimma window is in use`](../../packages/vimma-core/test/downloads.test.ts),
  [`an agent download raises no alert and is not waited for`](../../packages/vimma-core/test/downloads.test.ts),
  [`test_no_alert_while_the_window_is_active`](../../tests/browser/browser_vimma_download_alerts.ts),
  [`test_an_alert_without_a_name_while_no_window_is_active`](../../tests/browser/browser_vimma_download_alerts.ts),
  [`a named alert never shows a host in place of a file name`](../../packages/vimma-core/test/downloads.test.ts),
  [`test_a_private_download_is_never_named`](../../tests/browser/browser_vimma_download_alerts.ts),
  [`test_a_private_sessions_ends_go_with_it`](../../tests/browser/browser_vimma_download_alerts.ts),
  [`test_clicking_the_alert_opens_the_picker_and_no_file`](../../tests/browser/browser_vimma_download_alerts.ts),
  [`test_an_agent_download_raises_no_alert`](../../tests/browser/browser_vimma_download_alerts.ts)
- D9. `t` shows a finished download's file in a tab ([download-tab](../specs/download-tab.md)).
  It is the one way a download's file reaches a tab besides Firefox's own open (`o`, through
  `DownloadsCommon.openDownload`), and it **never** hands the file to the OS, so no program or
  script runs and no app starts. It **must** run only from `openInTab` in `host/download-ops.mts`,
  on the user's key, after core `downloadKey` allows it: a finished file that is still there,
  **never** an agent download (D4). It **must** decide how to show the file from the file on
  disk, its name's type from the MIME service and its first 4096 bytes, **never** from the type
  the server sent. A document that can run scripts (`text/html`, XHTML, XML other than SVG, or a
  name ending in `.html`, `.htm`, `.shtml`, `.xhtml`, `.xht`, `.xml`, `.xsl` or `.xslt`, whatever
  its type) **must** show only under `view-source:`, which runs no script, because a page saved
  from the web would otherwise run its scripts from `file:`, where it can request the network and
  read itself. An image, audio, video, PDF, plain text or JSON the browser can show
  (`nsIWebNavigationInfo.isTypeSupported`), and an SVG, show as they are: the SVG's scripts can
  run, as they do when Firefox's own open shows a downloaded SVG in a tab
  (`browser.download.viewableInternally.enabledTypes`), and `security.fileuri.strict_origin_policy`
  keeps the file in an origin of its own, so it cannot read other local files. Any other type, and
  text whose first bytes hold a NUL byte, **must** be refused with a pointer to `o`, so the
  browser's "what should Firefox do with this file" dialog never comes from `t`. The check that
  the file is a regular file, not a device or a pipe, is best-effort: a file swapped by a local
  process between the check and the load is read by the content process, as in LT7. `t` itself
  **never** renders HTML, XHTML or XML; an SVG it shows can still run script and navigate to
  another `file:` page, with the same reach as under `o`. JSON shows in Firefox's JSON viewer and
  a PDF in PDF.js, whose scripting is sandboxed, as `o` and a typed `file:` address show them. The
  tab **must** open in the window the key was pressed in, so a private download stays in its
  private window (D2), in that tab's container, with the system principal as Firefox's
  `DownloadUIHelper.loadFileIn` opens one. `t` **must** be refused in a popup window, whose new
  tab Firefox sends to another window, and **never** open where agents read: it is refused while
  the agent workspace is shown or the current tab is in the agent's container, and checked again
  after the file is read, before the tab opens, so a switch while it waits cannot receive the
  file.
  [`t needs a finished file that is still there`](../../packages/vimma-core/test/downloads.test.ts),
  [`HTML, XHTML and XML show as source, so a downloaded page's scripts never run`](../../packages/vimma-core/test/downloads.test.ts),
  [`a binary file, or text with NUL bytes, is refused and o is named`](../../packages/vimma-core/test/downloads.test.ts),
  [`test_t_shows_an_image_an_svg_and_text_in_a_tab_next_to_this_one`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_t_shows_html_and_markdown_as_source`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_t_refuses_a_file_the_browser_cannot_show`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_t_in_a_private_window_opens_a_private_tab_there`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_t_opens_no_local_file_in_the_agent_workspace`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_t_opens_nothing_from_an_agent_containers_tab`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_the_picker_never_opens_an_agent_download`](../../tests/browser/browser_vimma_downloads.ts),
  [`t loads a download's file into a tab only as core's view allows, outside the agent workspace`](../../tools/security/test/chrome-source.test.ts)

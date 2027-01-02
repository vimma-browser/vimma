/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What each action does (docs/specs/m0-key-capture.md, docs/specs/m1-cmdline.md): the host's
// RUNNERS, which act on the window, and CONTENT_RUNNERS, which act on the focused page.
// VimmaHost.sys.mts builds both tables from here and dispatches to them. The host is passed in,
// never imported, so this module and the *-ops.mts modules it reaches load without a cycle;
// every runner calls the host only when it runs.

import { VimmaActors } from "../actors/VimmaActors.sys.mjs";
import { HoverOps } from "./hover-ops.mjs";
import { ScrollAreaOps } from "./scroll-area-ops.mjs";
import { describeAction } from "../core/actions.mjs";
import {
  noTabText,
  TABMOVE_REFUSAL,
  parseBookmarksToolbarCommand,
  parseChain,
  parseSettingsCommand,
  parseStatusbarCommand,
  parseToolbarCommand,
} from "../core/cmdline.mjs";
import { parsePrivateCommand } from "../core/privatews.mjs";
import { findWorkspace } from "../core/workspaces.mjs";
import { ThemeHost } from "../ui/theme-host.mjs";
import { TabLine } from "../ui/tabline.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { openAddonByName, openAddonCommands, runAddonKey, sayAddon } from "./addon-ops.mjs";
import { LoginGuard } from "./login-guard.mjs";
import { fillLogin } from "./login-ops.mjs";
import { downloadLastKey } from "./download-ops.mjs";
import { runAgentCommand } from "./agent-chat-ops.mjs";
import { AgentUi } from "./agent-ui.mjs";
import {
  bookmarkAllTabs,
  bookmarkContext,
  chooseSetTarget,
  openBookmarkByTitle,
  openBookmarkFolder,
  openBookmarkFolderTabs,
  openBookmarkSet,
  quickAdd,
} from "./bookmark-actions.mjs";
import {
  BROWSER_KEYS,
  browserRunners,
  openSettings,
  runKey,
  xulElementById,
} from "./browser-ops.mjs";
import { lastTabRule } from "./close-last-ops.mjs";
import { dropTab } from "./drop-ops.mjs";
import { ControlHost } from "./control-ops.mjs";
import { HostServices } from "./host-services.mjs";
import { copyModeRunners, yankLink } from "./copy-mode.mjs";
import { McpHost } from "./mcp-ops.mjs";
import { openOutline } from "./outline-ops.mjs";
import { tabById } from "./goto.mjs";
import { goHistory, pageRunners } from "./page-ops.mjs";
import {
  closePane,
  cyclePanes,
  cycleZoomPanes,
  focusPane,
  hasPanes,
  layoutRunner,
  newPane,
  paneRunner,
  resizePane,
  selectView,
  splitPane,
  splitPickerRows,
  stepSplits,
  swapPane,
  zoomPane,
} from "./pane-ops.mjs";
import { pdfRunners } from "./pdf-ops.mjs";
import { isSplitLimitRefusal } from "../split/PaneView.mjs";
import { openSitePermissions } from "./permission-ops.mjs";
import {
  MOVE_OUT_REFUSED,
  closePrivate,
  cycleOutOfPrivate,
  isPrivateWorkspace,
  leavePrivate,
  switchFromPrivate,
  togglePrivate,
} from "./private-ops.mjs";
import { reportBug, requestFeature, showVersion } from "./issue-ops.mjs";
import { restartAsking } from "./restart.mjs";
import { runRoute } from "./route-ops.mjs";
import { runApi } from "./api-ops.mjs";
import { runSiteKeys } from "./site-keys-ops.mjs";
import { sleepCommand, wakeCommand } from "./sleep-ops.mjs";
import {
  closeTab,
  duplicateTab,
  moveTabTo,
  newTab,
  NewTabPlacement,
  openOrSay,
  renameTab,
  restoreTab,
  selectAlternateTab,
  selectTab,
  selectableTabs,
} from "./tab-ops.mjs";
import { NO_ALTERNATE_TAB } from "../core/tabs.mjs";
import { setBookmarksToolbar, setStatusbar, setToolbar } from "./toolbar-ops.mjs";
import { openTutor } from "./tutor-ops.mjs";
import { openWhatsNew } from "./whats-new-ops.mjs";
import { loadUpdateUi } from "./window-state.mjs";
import {
  NO_WORKSPACES,
  activeWorkspaceName,
  closeWorkspace,
  moveTabToWorkspace,
  newUnnamedWorkspace,
  newWorkspace,
  openTemporaryPane,
  openTemporaryTab,
  renameWorkspace,
  workspaceRef,
} from "./workspace-ops.mjs";

import type { Action } from "../core/dispatcher.mjs";
import type { BookmarkItem } from "../core/bookmark-open.mjs";
import type { SetDestination } from "./bookmark-actions.mjs";
import type { ElementFocus } from "./element-focus.mjs";
import type { Find } from "./find.mjs";
import type { LoginInsert } from "./login-ops.mjs";
import type { OutlineHost } from "./outline-ops.mjs";
import type { PageMode, VimmaHost, WindowState } from "./VimmaHost.sys.mjs";
import type { ScrollKind } from "../actors/VimmaActors.sys.mjs";

type Host = typeof VimmaHost;
/**
 * What a runner returns is read only for `:open` and `:tabnew` with text: a promise settled once
 * the page is opened, which a chain waits for (docs/specs/command-chains.md decision 6).
 */
type Runner = (state: WindowState, action: Action, text?: string) => unknown;

/** The host's module state the runners reach, through functions the host passes in. */
export interface HostState {
  /** a window's state */
  stateOf: (win: BrowserWindow) => WindowState | undefined;
  /** absent: normal */
  browserMode: (browser: MozBrowser) => PageMode | undefined;
  setBrowserMode: (browser: MozBrowser, mode: PageMode) => void;
  /** Esc: focus out of the page, held in normal */
  blurPage: (browser: MozBrowser) => void;
  /**
   * `i`: explicit insert, ordered against a normal-mode Esc pressed before it (insert-focus
   * behaviour 11)
   */
  insertByKey: (browser: MozBrowser) => void;
  /** `gi`: enters it once a field took focus, unless Esc came first */
  explicitInsertLater: (browser: MozBrowser) => () => void;
  /**
   * the login key's: the same, and an Esc after the key takes the field's focus away again
   * (insert-focus decision 38)
   */
  loginInsertLater: (browser: MozBrowser) => LoginInsert;
  /** the frame whose text field last took focus */
  lastFieldFrame: (
    browser: MozBrowser,
  ) => { frame: CanonicalBrowsingContext; windowId: number } | undefined;
  /** while in ELEMENT mode */
  elementOf: (browser: MozBrowser) => ElementFocus | null;
  /** the window's find state */
  findOf: (browser: MozBrowser) => Find | undefined;
  /** the owning window's notice */
  noticeFor: (browser: MozBrowser, text: string) => void;
  /** what the PDF outline needs from the host */
  outline: OutlineHost;
}

/** `:api <text>` in this window, its outcome on the notice line (docs/specs/agent-apis.md). */
function api(s: WindowState, text: string) {
  s.notice.hide();
  const said = runApi(s.win, text, (line, options) => s.notice.show(line, options), {
    field: s.apiToken,
    openList: () => s.apiList.open(),
    openLog: (service) => s.mcpLog.openWith({ service }),
    ask: (question, yes, no) => s.rename.ask(question, yes, no),
    choose: (question, choices, options) => s.rename.choose(question, choices, options),
    clear: () => s.notice.hide(),
  });
  if (said) s.notice.show(said.text, { error: said.error, ms: said.ms });
}

/** Told by `:source` (config.reload); ConfigHost observes it, so the host never imports it. */
export const CONFIG_RELOAD_TOPIC = "vimma-config-reload";
/** Told by `:config` (config.edit), with the window as the subject; ConfigHost observes it. */
export const CONFIG_EDIT_TOPIC = "vimma-config-edit";

/**
 * `workspace.switch`: by number (`:workspace 2`) or name (`:workspace work`), `#` the previous
 * workspace as Vim's `:b#` (unless a workspace is named `#`); a key bound to switch_workspace
 * asks on the command line.
 */
function switchWorkspace(s: WindowState, text?: string) {
  if (!text) {
    s.cmdline.open("workspace ");
    return;
  }
  // docs/specs/private-workspace.md: from private, `:ws name` is the normal window's workspace.
  if (isPrivateWorkspace(s.win)) {
    const back = text === "#";
    const refused = back
      ? leavePrivate()
      : switchFromPrivate((m) => findWorkspace(m, workspaceRef(text, m))?.id ?? null, text);
    if (refused) s.notice.show(refused, { error: true });
    return;
  }
  const ww = WindowWorkspaces.get(s.win);
  const alternate = text === "#" && !ww?.model?.workspaces.some((w) => w.name === "#");
  // null is success, not "no model": `?? NO_WORKSPACES` would show it after every switch.
  let refused: string | null = NO_WORKSPACES;
  if (ww) refused = alternate ? ww.last() : ww.switchTo(workspaceRef(text, ww.model));
  // An error, so that a chain ends here (docs/specs/command-chains.md decision 16).
  if (refused) s.notice.show(refused, { error: true });
}

/**
 * A workspace operation (workspace-ops.mts) that takes the rest of a command line; without one
 * (its key) it asks on the command line, starting with `prompt`.
 * @param op  returns why it was refused, or null; `say`: the notice, for what it did
 * @param emit  the host's redraw
 */
function workspaceRunner(
  op: (win: BrowserWindow, text: string, say: (text: string) => void) => string | null,
  prompt: (win: BrowserWindow) => string,
  emit: (s: WindowState) => void,
): (state: WindowState, action: Action, text?: string) => void {
  return (s, _a, text) => {
    if (!text) {
      s.cmdline.open(prompt(s.win));
      return;
    }
    const refused = op(s.win, text, (t: string) => s.notice.show(t));
    if (refused) s.notice.show(refused, { error: true });
    emit(s);
  };
}

/**
 * `workspace.move_tab` in a normal window: `:wsmove name`, or its key asks. A move into the agent
 * workspace asks y/N first (docs/specs/vimma-mcp.md, decision 11).
 * @param emit  the host's redraw
 */
const moveTab = (
  s: WindowState,
  a: Action,
  text: string | undefined,
  emit: (s: WindowState) => void,
) =>
  workspaceRunner(
    (win, t) =>
      moveTabToWorkspace(
        win,
        t,
        (question, yes) => s.rename.ask(question, yes),
        (said) => s.notice.show(said),
      ),
    () => "wsmove ",
    emit,
  )(s, a, text);

/**
 * A workspace step (ctrl+b ) / ctrl+b (, ]w / [w, ctrl+^); shows its refusal, if any.
 */
function workspaceStep(step: "next" | "previous" | "last"): (state: WindowState) => void {
  return (s) => {
    // docs/specs/private-workspace.md decision 5: from private, ) and ( go to the first and
    // last normal workspace, ctrl+^ back to the one left; in a normal window private is never
    // a target.
    if (isPrivateWorkspace(s.win)) {
      const refused = step === "last" ? leavePrivate() : cycleOutOfPrivate(step);
      if (refused) s.notice.show(refused, { error: true });
      return;
    }
    const ww = WindowWorkspaces.get(s.win);
    const refused = ww ? ww[step]() : NO_WORKSPACES;
    if (refused) s.notice.show(refused, { error: true });
  };
}

/**
 * The open panel `j`, `k`, `Enter`, `Esc` and digits go to: the bookmarks panel's, else the
 * side panel's (only one is open at a time).
 */
function panelAction(s: WindowState, a: Action) {
  if (s.bookmarks.isOpen) s.bookmarks.action(a);
  else s.panel.action(a);
}

/** An `[modal.index]` action, for the outline panel when it is open. */
function outlineAction(s: WindowState, a: Action) {
  s.outline.action(a);
}

/**
 * The bookmarks panel's own keys (`[modal.panel]` h, l, t, s, S, a, A, r, m, d, y, /); nothing
 * while it is closed (the side panel shares the mode).
 */
function bookmarksAction(s: WindowState, a: Action) {
  if (s.bookmarks.isOpen) s.bookmarks.action(a);
}

/** `:bookmarkopen [title]` and `:bookmarktab [title]` (docs/specs/bookmark-open.md). */
function openByTitle(s: WindowState, text: string | undefined, where: "current" | "tab") {
  s.notice.hide();
  const say = (t: string) => s.notice.show(t, { error: true });
  openBookmarkByTitle({ ...bookmarkContext(s), say }, text, where, (items, query, page) => {
    // Read while the bookmarks loaded: another picker, the help or a prompt opened since keeps
    // the keys, so this one stays shut rather than show over it.
    const busy =
      s.cmdline.isOpen || s.rename.isOpen || !!s.win.document.querySelector("dialog[open]");
    if (!busy) s.bookmarkPicker.openWith(items, query, where, page);
  }).catch((e) => {
    console.error("vimma: bookmark failed", e);
    say(`bookmark: ${e?.message ?? e}`);
  });
}

/**
 * `:bookmarkfolder [path]` (docs/specs/bookmark-folder-open.md, behaviours 1 to 5, 8 and 9): the
 * view, whose Enter with marks opens the marked bookmarks as a set, and whose ctrl+o opens the
 * target picker for them; a set that asks and is answered no, and Esc in the target picker,
 * bring the view back with its marks and query (behaviours 9 and 15).
 */
function openFolder(s: WindowState, text: string | undefined) {
  s.notice.hide();
  const say = (t: string) => s.notice.show(t, { error: true });
  const ctx = { ...bookmarkContext(s), say };
  openBookmarkFolder(ctx, text, (items, title, page, name) => {
    const show = (marks: ReadonlySet<string>, query: string) => {
      // As openByTitle's: another picker, the help or a prompt opened while the bookmarks loaded
      // keeps the keys.
      const busy =
        s.cmdline.isOpen || s.rename.isOpen || !!s.win.document.querySelector("dialog[open]");
      if (busy) return;
      const open =
        (rows: BookmarkItem[], kept: ReadonlySet<string>, typed: string) =>
        (to?: SetDestination) => {
          openBookmarkSet(bookmarkContext(s), rows, {
            declined: () => show(kept, typed),
            ...(to ? { to } : {}),
          }).catch((e) => {
            console.error("vimma: a bookmark set could not be opened", e);
            say(`bookmark folder: ${e?.message ?? e}`);
          });
        };
      s.bookmarkPicker.openWith(items, query, "current", page, null, title, {
        marks,
        onSet: (rows, kept, typed) => open(rows, kept, typed)(),
        onTarget: (rows, kept, typed) =>
          chooseSetTarget(ctx, rows.length, name, open(rows, kept, typed), () => show(kept, typed)),
      });
    };
    show(new Set(), "");
  }).catch((e) => {
    console.error("vimma: bookmark folder failed", e);
    say(`bookmark folder: ${e?.message ?? e}`);
  });
}

/** `:bookmarkfoldertabs [path] [target]` (docs/specs/bookmark-folder-open.md, behaviour 11). */
function openFolderTabs(s: WindowState, text: string | undefined) {
  s.notice.hide();
  const say = (t: string) => s.notice.show(t, { error: true });
  openBookmarkFolderTabs(bookmarkContext(s), text, say).catch((e) => {
    console.error("vimma: bookmark folder tabs failed", e);
    say(`bookmark folder: ${e?.message ?? e}`);
  });
}

/**
 * `I` (focus_urlbar): Firefox's ctrl+l, the Browser:OpenLocation command (browser.js
 * openLocation: select the URL bar's text, open its results as a click would). The URL bar is
 * the selected tab's, so in a split the focused pane's. An open side or bookmarks panel closes
 * first, and copy mode ends, so neither is waiting when focus comes back to the page.
 */
function focusUrlbar(s: WindowState, host: Host, page: HostState) {
  s.panel.close();
  s.bookmarks.close();
  const browser = host._contentBrowser(s);
  if (browser && page.browserMode(browser) === "visual") {
    VimmaActors.caret(browser, "exit");
    page.setBrowserMode(browser, "normal");
  }
  xulElementById(s.win, "Browser:OpenLocation")?.doCommand();
}

/**
 * What the host can execute so far, with CONTENT_RUNNERS. An action without an entry is left to
 * Firefox when it is a single key outside help; inside a sequence (or after a count) it is
 * consumed and shows "<action>: not implemented yet", so `ctrl+b <key>` never leaks the second key to the page and is never silent
 * (m2-tab-keys). Unbound keys always pass (m1-actor-insert-scroll, Settled). `text` is a
 * command's free-text argument (`:open example.com`, m1-cmdline); keys never carry one.
 */
export function hostRunners(host: Host, page: HostState): Readonly<Record<string, Runner>> {
  const emit = (s: WindowState) => host._emit(s);
  const layout = layoutRunner(emit);
  return Object.freeze({
    // The overlay is the one list of bindings on screen: a toast from an earlier key gives way.
    "help.show": (s: WindowState) => {
      s.notice.hide();
      s.help.toggle();
    },
    "help.close": (s: WindowState) => s.help.close(),
    // `:messages` (issue #1686): the toast gives way to the list it is in.
    "notice.messages": (s: WindowState) => {
      s.notice.hide();
      s.messages.open();
    },
    // Run from a key, they wait for the page (`_runAfterPage`); from anywhere else (the `:` line)
    // there is no chord to fall back to.
    "page.suggestion_next": (s: WindowState, a) => host._suggest(s, a, null, host._mode(s)),
    "page.suggestion_prev": (s: WindowState, a) => host._suggest(s, a, null, host._mode(s)),
    "help.filter": (s: WindowState) => s.help.focusFilter(),
    "hint.cancel": (s: WindowState) => host._cancelHints(s),
    "tab.new": (s: WindowState, _a, text: string | undefined) =>
      text ? openOrSay(s, text, "tab") : newTab(s.win),
    // docs/specs/new-tab-place.md behaviour 9: one tab beside this one, whatever the key says.
    "tab.new_after": (s: WindowState) => NewTabPlacement.beside("after", () => newTab(s.win)),
    "tab.new_before": (s: WindowState) => NewTabPlacement.beside("before", () => newTab(s.win)),
    // docs/specs/drop.md: the key alone asks for the pattern, as `:open`'s does for a URL.
    "tab.drop": (s: WindowState, _a, text: string | undefined) =>
      text ? dropTab(s, text) : s.cmdline.open("drop "),
    // `:tab N` passes N as typed: a typed command that does nothing reads as a typo, so it says
    // there is no such tab; `{N}gt` stays silent, as in Vim (m1-cmdline, issue #1302).
    "tab.next": (s: WindowState, a: Action, text: string | undefined) => {
      if (selectTab(s.win, a) || !text) return;
      // Only a number past the last tab is "no tab N"; anything else that selected nothing (no
      // tabs at all) is not the user's typo.
      const length = selectableTabs(s.win).length;
      if (length > 0 && (a.count ?? 0) > length) {
        s.notice.show(noTabText(text, length), { error: true });
      }
    },
    "tab.previous": (s: WindowState, a: Action) => selectTab(s.win, a),
    "tab.goto": (s: WindowState, a: Action) => selectTab(s.win, a),
    // docs/specs/next-view.md: a split is one stop.
    "tab.next_view": (s: WindowState, a: Action) => selectView(s.win, a),
    "tab.previous_view": (s: WindowState, a: Action) => selectView(s.win, a),
    "tab.goto_view": (s: WindowState, a: Action) => selectView(s.win, a),
    // Firefox's alt+9: the workspace's last visible tab (docs/specs/firefox-keys.md).
    "tab.goto_last": (s: WindowState, a: Action) => selectTab(s.win, a),
    // tmux's last-window, Vim's alternate buffer (issue #2615).
    "tab.alternate": (s: WindowState) => {
      if (!selectAlternateTab(s.win)) s.notice.show(NO_ALTERNATE_TAB, { error: true });
    },
    // The window's last tab follows `[tabs] close_last` (docs/specs/close-last-tab.md).
    "tab.close": (s: WindowState) => closeTab(s.win, lastTabRule(s)),
    // Issue #2842: as tab.close, left out of the recently closed tabs and the session.
    "tab.close_forget": (s: WindowState) => closeTab(s.win, lastTabRule(s), { forget: true }),
    // `:tabmove [N|+N|-N|$]` (issue #2356); the notice says where the tab ended up.
    "tab.move_to": (s: WindowState, a: Action, text: string | undefined) => {
      const said = moveTabTo(s.win, a, text);
      if (said) s.notice.show(said, { error: said === TABMOVE_REFUSAL });
    },
    // `:sleep [all|N]` (docs/specs/tab-sleep.md Behaviour 9-13); the notice says what it did.
    "tab.sleep": (s: WindowState, a: Action, text: string | undefined) => {
      sleepCommand(s.win, a, text).then(
        (said) => s.notice.show(said),
        (e) => console.error("vimma: :sleep", e),
      );
    },
    // `:wake [all|N]` (issue #2357); `:wake all` asks on the prompt line above 20 tabs.
    "tab.wake": (s: WindowState, a: Action, text: string | undefined) => {
      try {
        wakeCommand(
          s.win,
          a,
          text,
          (question, yes) => s.rename.ask(question, yes),
          (said, error) => s.notice.show(said, { error: !!error }),
        );
      } catch (e) {
        console.error("vimma: :wake", e);
      }
    },
    // The focused pane; the last pane closes the tab (`:q`, prefix+x; m4-split-panes).
    "pane.close": (s: WindowState, a: Action) =>
      paneRunner((win, action) => closePane(win, action, lastTabRule(s)), emit)(s, a),
    "pane.split_vertical": paneRunner(splitPane, emit),
    "pane.split_horizontal": paneRunner(splitPane, emit),
    "pane.focus_left": paneRunner(focusPane, emit),
    "pane.focus_down": paneRunner(focusPane, emit),
    "pane.focus_up": paneRunner(focusPane, emit),
    "pane.focus_right": paneRunner(focusPane, emit),
    "pane.next": paneRunner(cyclePanes, emit),
    "pane.previous": paneRunner(cyclePanes, emit),
    "pane.zoom": paneRunner(zoomPane, emit),
    "pane.zoom_next": paneRunner(cycleZoomPanes, emit),
    "pane.zoom_previous": paneRunner(cycleZoomPanes, emit),
    "pane.swap_left": paneRunner(swapPane, emit),
    "pane.swap_down": paneRunner(swapPane, emit),
    "pane.swap_up": paneRunner(swapPane, emit),
    "pane.swap_right": paneRunner(swapPane, emit),
    "pane.resize_narrower": paneRunner(resizePane, emit),
    "pane.resize_wider": paneRunner(resizePane, emit),
    "pane.resize_taller": paneRunner(resizePane, emit),
    "pane.resize_shorter": paneRunner(resizePane, emit),
    // docs/specs/multiple-splits.md behaviours 7 and 8.
    "pane.split_picker": (s: WindowState) => {
      s.notice.hide();
      const rows = splitPickerRows(s.win);
      if ("refused" in rows) s.notice.show(rows.refused, { error: true });
      else s.splitPicker.open();
    },
    "pane.next_split": paneRunner(stepSplits, emit),
    "pane.previous_split": paneRunner(stepSplits, emit),
    // docs/specs/tiling-layouts.md: dwindle's new pane, tmux's presets; the notice names the
    // preset.
    "pane.new": paneRunner(newPane, emit),
    "pane.next_layout": layout,
    "pane.layout_even_horizontal": layout,
    "pane.layout_even_vertical": layout,
    "pane.layout_main_vertical": layout,
    "pane.layout_main_horizontal": layout,
    "pane.layout_tiled": layout,
    "pane.layout_dwindle": layout,
    // A key bound to select_layout asks for the name on the command line.
    "pane.select_layout": (s: WindowState, a: Action, text) =>
      text ? layout(s, a, text) : s.cmdline.open("layout "),
    // Resize mode (ADR-014): modal, window-wide, while the window shows two panes or more.
    "pane.resize_mode": (s: WindowState, a: Action) => {
      if (!hasPanes(s.win)) {
        s.notice.show(`${describeAction(a)}: only one pane`, { error: true });
        return;
      }
      s.notice.hide();
      s.resize = true;
    },
    "pane.resize_exit": (s: WindowState) => {
      s.resize = false;
    },
    // Without text (a key bound to open_url) it asks for the URL on the command line.
    "page.open": (s: WindowState, _a, text: string | undefined) =>
      text ? openOrSay(s, text, "current") : s.cmdline.open("open "),
    "urlbar.focus": (s: WindowState) => focusUrlbar(s, host, page),
    "command.open": (s: WindowState) => s.cmdline.open(),
    "command.cancel": (s: WindowState) => s.cmdline.close(),
    // Tab search (docs/specs/tab-search.md); `:tabsearch text` opens it with the text typed.
    "goto.picker": (s: WindowState, _a, text: string | undefined) => {
      s.notice.hide();
      s.picker.open({ query: text ?? "" });
    },
    // docs/specs/live-grep.md: the key opens it empty, `:grep text` with that query.
    "grep.open": (s: WindowState, _a, text: string | undefined) => {
      s.notice.hide();
      s.grep.open(text);
    },
    "grep.resume": (s: WindowState) => {
      s.notice.hide();
      s.grep.resume();
    },
    "grep.next": (s: WindowState) => void s.grep.step(1),
    "grep.previous": (s: WindowState) => void s.grep.step(-1),
    "tab.rename": (s: WindowState, _a, text: string | undefined) => renameTab(s, text, emit),
    // m3-workspaces 5: prefix+w (and `:workspace` without a name).
    "workspace.picker": (s: WindowState) => {
      s.notice.hide();
      // The private workspace lists the normal ones too (private-workspace decision 5).
      if (WindowWorkspaces.get(s.win)?.model || isPrivateWorkspace(s.win)) s.wsPicker.open();
      else s.notice.show(NO_WORKSPACES, { error: true });
    },
    // m3-workspaces 2b: one workspace's tabs visible at a time (WindowWorkspaces).
    "workspace.next": workspaceStep("next"),
    "workspace.previous": workspaceStep("previous"),
    // Vim's ctrl+^ (alternate buffer), tmux's last session: the window's previous workspace.
    "workspace.last": workspaceStep("last"),
    "workspace.switch": (s: WindowState, _a, text: string | undefined) => switchWorkspace(s, text),
    // m3-workspaces 4a/4b: new, rename, close (asks y/N), move the tab (workspace-ops.mts).
    "workspace.new": workspaceRunner(newWorkspace, () => "wsnew ", emit),
    // Issue #2674: `:wsnew` without a name, so Enter on the key's empty `wsnew ` makes one.
    "workspace.new_unnamed": (s: WindowState) => {
      const refused = newUnnamedWorkspace(s.win);
      if (refused) s.notice.show(refused, { error: true });
      emit(s);
    },
    "workspace.rename": workspaceRunner(
      renameWorkspace,
      (win) => `wsrename ${activeWorkspaceName(win) ?? ""}`,
      emit,
    ),
    "workspace.move_tab": (s: WindowState, a: Action, text) => {
      // private-workspace decision 5: a private tab never leaves the private workspace.
      if (isPrivateWorkspace(s.win)) s.notice.show(MOVE_OUT_REFUSED, { error: true });
      else moveTab(s, a, text, emit);
    },
    // docs/specs/private-workspace.md: toggles; `:private close` closes it after y/N.
    "workspace.private": (s: WindowState, _a, text: string | undefined) => {
      s.notice.hide();
      const command = parsePrivateCommand(text);
      const said =
        command.kind === "refuse"
          ? command.text
          : command.kind === "close"
            ? closePrivate((q, yes) => s.rename.ask(q, yes))
            : togglePrivate(s.win);
      if (said) s.notice.show(said);
    },
    // docs/specs/temporary-containers.md: `:tmp [text]`, a tab in a new temporary container.
    "workspace.temporary_tab": (s: WindowState, _a, text: string | undefined) => {
      s.notice.hide();
      const said = openTemporaryTab(s.win, text ?? "");
      // A split's refusal at `[panes] max_splits` stays until the next key, as :vsplit's does.
      if (said) s.notice.show(said, { error: true, untilKey: isSplitLimitRefusal(said) });
      // `:tmp vsplit` changed the panes: redraw, as the pane keys do.
      emit(s);
    },
    // Decision 14 (since changed): ctrl+b enter's pane, in a new temporary container.
    "workspace.temporary_pane": paneRunner(openTemporaryPane, emit),
    // workspace-routing: `:route` lists the rules (about:vimma); `add [workspace]`, `move`.
    "workspace.route": (s: WindowState, _a, text: string | undefined) => {
      s.notice.hide();
      const said = runRoute(s.win, text ?? "", (t) => s.notice.show(t));
      if (said) s.notice.show(said);
    },
    "workspace.close": (s: WindowState, _a, text: string | undefined) => {
      s.notice.hide();
      // In private, ctrl+b shift+d and `:wd` close the private workspace (decision 3).
      if (!text && isPrivateWorkspace(s.win)) {
        const refused = closePrivate((q, yes) => s.rename.ask(q, yes));
        if (refused) s.notice.show(refused, { error: true });
        return;
      }
      const refused = closeWorkspace(
        s.win,
        text,
        (question, yes) => s.rename.ask(question, yes),
        (said) => s.notice.show(said),
        (question, choices) => s.rename.choose(question, choices),
      );
      if (refused) s.notice.show(refused, { error: true });
    },
    // m3-workspaces 6: the side panel; its own keys run in `panel` mode while it is open.
    "sidebar.toggle": (s: WindowState) => {
      s.notice.hide();
      if (s.panel.isOpen) s.panel.close();
      else {
        s.bookmarks.close(); // one panel in the slot at a time
        s.outline.close();
        s.agentChat.close();
        if (!s.panel.open()) s.notice.show(NO_WORKSPACES, { error: true });
      }
    },
    "toolbar.toggle": (s: WindowState, _a, text: string | undefined) =>
      setToolbar(s, parseToolbarCommand(text)),
    "toolbar.show": (s: WindowState) => setToolbar(s, { kind: "show" }),
    // docs/specs/statusbar-hide.md behaviour 8: `[statusbar] show` in every window, until restart.
    "statusbar.toggle": (s: WindowState, _a, text: string | undefined) =>
      setStatusbar(s, parseStatusbarCommand(text)),
    // docs/specs/tab-line.md: gb's labels, or with a count that tab; `:tabline` in every window.
    "tabline.hint": (s: WindowState, a: Action) => host._tabLineHint(s, a),
    "tabline.toggle": (s: WindowState) =>
      s.notice.show(TabLine.toggle(s.win) ? "tab line shown" : "tab line hidden"),
    "toolbar.hide": (s: WindowState) => setToolbar(s, { kind: "hide" }),
    "panel.down": panelAction,
    "panel.up": panelAction,
    "panel.first": panelAction,
    "panel.last": panelAction,
    "panel.half_down": panelAction,
    "panel.half_up": panelAction,
    "panel.open": panelAction,
    "panel.select": panelAction,
    "panel.close": panelAction,
    // key-handling-batch § 4: x in the side panel; nothing in the bookmarks panel (d deletes
    // there).
    "panel.close_tab": (s: WindowState, a: Action) => {
      if (!s.bookmarks.isOpen) s.panel.action(a);
    },
    // docs/specs/close-active-tab.md decision 2: the tab the window shows, the panel kept open.
    // Without the side panel (the bookmarks panel lists no tabs, or a global binding in another
    // mode) it is tab.close (decision 3).
    // The shown tab is named by its row: a pinned tab has none, and the model's active row is
    // then another tab (pinned tabs are in no workspace), which must not close.
    "panel.close_active_tab": (s: WindowState, a: Action) => {
      if (!s.panel.isOpen) return closeTab(s.win, lastTabRule(s));
      const shown = s.win.gBrowser.selectedTab;
      const row = s.panel.state?.rows.find((r) => tabById(s.win, r.tabId) === shown);
      s.panel.action({ ...a, shown: row?.tabId ?? null });
    },
    // m4-side-panel-multiselect: marks in the side panel, and in the bookmarks panel
    // (docs/specs/bookmark-folder-open.md behaviour 6).
    "panel.mark": panelAction,
    "panel.visual": panelAction,
    // tab-sleep Behaviour 12: `z` in the side panel; nothing in the bookmarks panel.
    "panel.sleep": (s: WindowState, a: Action) => {
      if (!s.bookmarks.isOpen) s.panel.action(a);
    },
    // `m`: the bookmarks panel's move to a folder, or the side panel's move to a workspace.
    "panel.move": panelAction,
    // Firefox's ctrl+shift+t, in every mode (docs/specs/firefox-keys.md decision 7).
    "tab.restore": (s: WindowState) => restoreTab(s.win),
    // Issue #2842: no default key; `:tabduplicate`.
    "tab.duplicate": (s: WindowState) => duplicateTab(s.win),
    // docs/specs/firefox-keys.md decision 4: the Browser and Developer tools actions, each what
    // Firefox's key ran (browser-ops.mts).
    // What they say is a refusal, an error so that a chain ends there (command-chains decision 16).
    ...browserRunners((win, text) => page.stateOf(win)?.notice.show(text, { error: true })),
    // Firefox's dialog, but filed in the workspace's bookmarks folder (bookmark-actions.mts).
    "browser.bookmark_all_tabs": (s: WindowState) => {
      const key = () => void runKey(s.win, BROWSER_KEYS["browser.bookmark_all_tabs"]);
      bookmarkAllTabs(bookmarkContext(s), key).catch((e) => {
        console.error("vimma: bookmark all tabs failed", e);
        s.notice.show(`bookmark: ${e?.message ?? e}`, { error: true });
      });
    },
    // ctrl+shift+b and `:bookmarkstoolbar [show|hide|newtab]` (bookmarks-toolbar-hidden decision
    // 5): Firefox's own toggle, or a known state, with a notice.
    "browser.bookmarks_toolbar": (s: WindowState, _a: Action, text: string | undefined) =>
      setBookmarksToolbar(s, parseBookmarksToolbarCommand(text)),
    // A `:` binding in config.toml (docs/specs/firefox-keys.md decision 5): its line, as typed,
    // one command or a chain (docs/specs/command-chains.md). The count is not read (behaviour 9).
    "cmdline.run": (s: WindowState, a: Action) => {
      // Parsed again as the typed line is, so a feature whose pref is off has no command here.
      // `[commands]` come with the keymap the binding came from (command-chains decision 17).
      const result = parseChain(a.line ?? "", {
        hidden: s.cmdline.hidden(),
        commands: s.keymap.userCommands(),
      });
      if (result.kind === "run") void host._runChain(s, result.steps);
      else if (result.kind === "error") s.notice.show(result.error.message, { error: true });
    },
    // `:restart`: asks first when tabs would be lost (private ones, or all of them).
    "app.restart": (s: WindowState) => {
      s.notice.hide();
      restartAsking(s).catch((e) => {
        console.error("vimma: :restart failed", e);
        s.notice.show(`restart failed: ${e?.message ?? e}`, { error: true });
      });
    },
    "app.update_check": (s: WindowState) => {
      // Loaded on `:update`, not before the first paint (startup-lazy-modules, decision 4).
      loadUpdateUi()
        .checkUpdates(s)
        .catch((e) => {
          console.error("vimma: :update failed", e);
          s.notice.show(`update check failed: ${e?.message ?? e}`, { error: true });
        });
    },
    // `:whatsnew` (docs/specs/whats-new.md behaviour 4).
    "app.whats_new": (s: WindowState) => {
      s.notice.hide();
      const said = openWhatsNew(s);
      if (said) s.notice.show(said, { error: true });
    },
    // `:bug`, `:feature` and `:version` (issue #2533).
    "app.report_bug": (s: WindowState) => reportBug(s),
    "app.request_feature": (s: WindowState) => requestFeature(s),
    "app.version": (s: WindowState) => showVersion(s),
    // `:viewsource <path>` (docs/specs/local-text-files.md behaviour 11); a key bound to it asks
    // for the path on the command line.
    "file.view_source": (s: WindowState, _a, text: string | undefined) => {
      if (!text) return s.cmdline.open("viewsource ");
      // Loaded at first use, not before the first paint (docs/specs/startup-lazy-modules.md).
      const { viewSourceFile } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/host/view-source-ops.mjs",
      );
      return viewSourceFile(s, text).catch((e) => {
        console.error("vimma: :viewsource failed", e);
        s.notice.show(`:viewsource failed: ${e?.message ?? e}`, { error: true });
      });
    },
    // `:guide [words]` and `:help <words>` (docs/specs/agent-help.md behaviours 4 to 6).
    "help.guide": (s: WindowState, _a, text: string | undefined) => {
      s.notice.hide();
      // Loaded at first use, not before the first paint (docs/specs/startup-lazy-modules.md).
      const { openGuide } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/host/guide-ops.mjs",
      );
      return openGuide(s, text).then(
        (said: string | null) => {
          if (said) s.notice.show(said, { error: true });
        },
        (e: Error) => {
          console.error("vimma: the guide did not open", e);
          s.notice.show(`the guide did not open: ${e?.message ?? e}`, { error: true });
        },
      );
    },
    // `:tutor [N]` (docs/specs/tutor.md behaviour 1).
    "app.tutor": (s: WindowState, _a, text: string | undefined) => {
      s.notice.hide();
      const said = openTutor(s, text);
      if (said) s.notice.show(said, { error: true });
    },
    // docs/specs/bookmarks.md: the bookmarks panel, in the side panel's slot and mode.
    "bookmarks.toggle": (s: WindowState, _a, text: string | undefined) => {
      s.notice.hide();
      const word = text?.trim() ?? "";
      if (word) {
        // docs/specs/bookmarks-file.md Behaviour 17 and 19, while the feature is on.
        const words = HostServices.bookmarksFileWords();
        if (!words.includes(word)) {
          s.notice.show(
            words.length
              ? `:bookmarks takes ${words.join(", ")} or nothing`
              : ":bookmarks takes no argument",
            { error: true },
          );
          return;
        }
        const done =
          word === "forget"
            ? HostServices.bookmarksFileForget()
            : HostServices.bookmarksFileExport(s.win, word === "export!");
        // An export's notice says what it wrote and left out, or what `!` replaces: it stays
        // until the next key, since the file's tab opens over it.
        done.then(
          (said: string) => s.notice.show(said, { untilKey: word !== "forget" }),
          (e: Thrown) => s.notice.show(`:bookmarks ${word}: ${e?.message ?? e}`, { error: true }),
        );
        return;
      }
      if (s.bookmarks.isOpen) s.bookmarks.close();
      else {
        s.panel.close();
        s.outline.close();
        s.agentChat.close();
        s.bookmarks.open();
      }
    },
    "bookmark.add": (s: WindowState, _a, text: string | undefined) => {
      quickAdd(bookmarkContext(s), text).catch((e) => {
        console.error("vimma: bookmark failed", e);
        s.notice.show(`bookmark: ${e?.message ?? e}`, { error: true });
      });
    },
    // docs/specs/bookmark-open.md: by title; several matches or none typed open the picker.
    "bookmark.open": (s: WindowState, _a, text: string | undefined) =>
      openByTitle(s, text, "current"),
    "bookmark.open_tab": (s: WindowState, _a, text: string | undefined) =>
      openByTitle(s, text, "tab"),
    "bookmark.open_folder": (s: WindowState, _a, text: string | undefined) => openFolder(s, text),
    "bookmark.open_folder_tabs": (s: WindowState, _a, text: string | undefined) =>
      openFolderTabs(s, text),
    "bookmarks.collapse": bookmarksAction,
    "bookmarks.expand": bookmarksAction,
    "bookmarks.open_tab": bookmarksAction,
    "bookmarks.open_in_workspace": bookmarksAction,
    "bookmarks.open_vsplit": bookmarksAction,
    "bookmarks.open_hsplit": bookmarksAction,
    "bookmarks.add": bookmarksAction,
    "bookmarks.add_folder": bookmarksAction,
    "bookmarks.rename": bookmarksAction,
    "bookmarks.move": bookmarksAction,
    "bookmarks.delete": bookmarksAction,
    "bookmarks.yank": bookmarksAction,
    "bookmarks.filter": bookmarksAction,
    // docs/specs/pdf-mode.md decision 10: Tab in the PDF viewer, the outline in the side panel's
    // slot; its keys run in `index` mode while it is open.
    "pdf.outline": (s: WindowState) => openOutline(s, page.outline),
    "index.down": outlineAction,
    "index.up": outlineAction,
    "index.expand": outlineAction,
    "index.collapse": outlineAction,
    "index.expand_subtree": outlineAction,
    "index.collapse_subtree": outlineAction,
    "index.expand_all": outlineAction,
    "index.collapse_all": outlineAction,
    "index.first": outlineAction,
    "index.last": outlineAction,
    "index.half_down": outlineAction,
    "index.half_up": outlineAction,
    "index.follow": outlineAction,
    "index.close": outlineAction,
    "index.filter": outlineAction,
    // docs/specs/addon-manager.md: prefix+e / :addons, and :addon <name> (without one it asks).
    "addons.picker": (s: WindowState) => {
      s.notice.hide();
      s.addonPicker.open();
    },
    // docs/specs/site-permissions.md: `:site`, the selected page's permissions (security.md §19).
    "site.permissions": (s: WindowState) => {
      s.notice.hide();
      const opened = openSitePermissions(s.win);
      if ("refused" in opened) s.notice.show(opened.refused, { error: true });
      else s.permissionPicker.openWithTitle(opened.title);
    },
    // docs/specs/popup-blocked.md: :popups (no default key), the pop-up blocked bar's options.
    "popups.picker": (s: WindowState) => {
      s.notice.hide();
      s.popups.open();
    },
    // docs/specs/downloads.md: prefix+d / :downloads.
    "downloads.picker": (s: WindowState) => {
      s.notice.hide();
      // The segment's `done`, `failed` and `blocked` have been seen once the picker opens.
      s.downloads.clearEnd();
      s.downloadPicker.open();
    },
    // docs/specs/download-notifications.md decision 9: no default keys; :downloadopen, :downloadshow.
    "downloads.open_last": (s: WindowState) => {
      s.notice.hide();
      const say = (text: string, error?: boolean) => s.notice.show(text, { error: !!error });
      downloadLastKey(s.win, s.downloads, "o", say).catch(console.error);
    },
    "downloads.show_last": (s: WindowState) => {
      s.notice.hide();
      const say = (text: string, error?: boolean) => s.notice.show(text, { error: !!error });
      downloadLastKey(s.win, s.downloads, "s", say).catch(console.error);
    },
    // docs/specs/site-unbind-command.md: the selected tab's site gets keys, or gives them back.
    "site.unbind": (s: WindowState, _a, t: string | undefined) => {
      s.notice.hide();
      runSiteKeys(host, s, "siteunbind", t, (text, error) => s.notice.show(text, { error }));
    },
    "site.bind": (s: WindowState, _a, t: string | undefined) => {
      s.notice.hide();
      runSiteKeys(host, s, "sitebind", t, (text, error) => s.notice.show(text, { error }));
    },
    // `:settings [pane]` (m1-cmdline, Since changed): an unknown pane is refused as a notice.
    "browser.settings": (s: WindowState, _a, t: string | undefined) => {
      const settings = parseSettingsCommand(t);
      if (settings.kind === "refuse") s.notice.show(settings.text, { error: true });
      else openSettings(s.win, settings.url);
    },
    "addons.popup": (s: WindowState, _a, text: string | undefined) => {
      if (!text) s.cmdline.open("addon ");
      else sayAddon(s, openAddonByName(s.win, text));
    },
    // docs/specs/keyboard-logins.md: the login key, the command picker and the keys of
    // [addons.keys].
    "login.fill": (s: WindowState) => {
      s.notice.hide();
      // From the key on, whichever store fills, the tab's agent commands wait (behaviour 16): the
      // user's key alone arms it, before a manager can draw its list in the page.
      const browser = s.win.gBrowser.selectedBrowser;
      if (browser) LoginGuard.arm(browser, page.browserMode(browser) === "insert");
      sayAddon(
        s,
        fillLogin(s, {
          // At the key, so that an Esc pressed after it is ordered against the insert its late
          // answer enters (insert-focus decision 38).
          insert: browser ? page.loginInsertLater(browser) : null,
          // The manager's list under the field (keyboard-logins decision 24): its entries alone.
          labelList: (b, frames) =>
            new Promise((settled) => {
              try {
                host._startHints(b, { id: "hint.follow" }, { frames, settled });
              } catch (e) {
                console.error("vimma: the login key's labels failed", e);
                settled(false);
              }
            }),
        }),
      );
    },
    "addons.commands": (s: WindowState) => {
      s.notice.hide();
      sayAddon(s, openAddonCommands(s));
    },
    "addons.run": (s: WindowState, a: Action) => sayAddon(s, runAddonKey(s, a.addon)),
    // `:source` (m5-config-load): ConfigHost reads config.toml now instead of at the next poll;
    // `:source <path>` passes the path as typed, which ConfigHost expands.
    // The window goes along, for ConfigHost's word that the file was read.
    "config.reload": (s: WindowState, _a, text: string | undefined) =>
      Services.obs.notifyObservers(s.win, CONFIG_RELOAD_TOPIC, text ?? ""),
    // `:setup` (first-run-setup decision 14): the setup page in a new tab, at the welcome screen.
    "setup.open": (s: WindowState) => openOrSay(s, "about:vimma-setup", "tab"),
    // `:config`: ConfigHost opens config.toml in a tab of this window (creating it if missing).
    "config.edit": (s: WindowState) => Services.obs.notifyObservers(s.win, CONFIG_EDIT_TOPIC),
    // `:mcp [on|off|forget|log [<text>]|request|sites]` (docs/specs/vimma-mcp.md): agents and the agent
    // workspace; `request` shows the waiting question's text whole (agent-export behaviour 7).
    "mcp.command": (s: WindowState, _a, text: string | undefined) => {
      s.notice.hide();
      const said = McpHost.run(
        text,
        (question, yes) => s.rename.ask(question, yes),
        (t) => s.notice.show(t),
        (filter) => s.mcpLog.openWith(filter),
        (view, waits) =>
          s.request.open(view, waits, () =>
            s.notice.show("mcp: that question is no longer waiting"),
          ),
        s.private,
        () => s.mcpSites.open(),
        () => s.mcpNotes.open(),
      );
      if (said) s.notice.show(said);
    },
    // `:api [list | add [<address>] [<name>] | keep <name> | drop <name> | refresh <name> |
    // token <name> [--forget] | remove <name> | restore <name> | rename <name> <new name> |
    // log <name>]`
    // (docs/specs/agent-apis.md behaviours 5, 26, 32 to 34, 75 and 77, decisions 59 and 60), behind
    // its feature pref.
    "api.command": (s: WindowState, _a, t: string | undefined) => api(s, t ?? ""),
    // The api_record action (docs/specs/recorded-apis.md), for a key bound in config.toml: what
    // `:api record` does.
    "api.record": (s: WindowState, _a, t: string | undefined) => api(s, `record ${t ?? ""}`.trim()),
    // `:agent [word]` and prefix+i (docs/specs/builtin-agent.md Behaviour 14, B13): the built-in
    // agent's window, in the side panel's slot, one panel at a time.
    "agent.command": (s: WindowState, _a, t: string | undefined) => {
      s.notice.hide();
      s.panel.close();
      s.bookmarks.close();
      s.outline.close();
      runAgentCommand(s.openChat(), t, (text, error) => s.notice.show(text, { error: !!error }));
    },
    // prefix+shift+a (docs/specs/vimma-mcp.md decision 14): the waiting agent question, or with
    // none, revoke the grants after y/N.
    "mcp.answer": (s: WindowState) => {
      s.notice.hide();
      AgentUi.answer(s.win);
    },
    // `:control [on <minutes>|off]` (decision 29 D): full control for a while.
    "control.command": (s: WindowState, _a, t: string | undefined) => {
      s.notice.hide();
      const said = ControlHost.run(
        t,
        (question, yes) => s.rename.ask(question, yes),
        (text) => s.notice.show(text),
        () => (McpHost.state.enabled ? McpHost.workspaceName : null),
      );
      if (said) s.notice.show(said);
    },
    // `:theme [dark|light|system]` (docs/specs/theme-appearance.md): the built-in palette.
    "theme.appearance": (s: WindowState, _a, t: string | undefined) => {
      const said = ThemeHost.setAppearance(s.win, t);
      s.notice.show(said.text, { error: said.error });
    },
  });
}

/** A scroll key, once a `gs` typed before it has chosen its area (docs/specs/scroll-area.md). */
function scrollAfterArea(browser: MozBrowser, kind: ScrollKind, count?: number) {
  // At once when no gs runs: a later key's message (f's collection after d) must not overtake it.
  const wait = ScrollAreaOps.pending(browser);
  return wait
    ? wait.then(() => VimmaActors.scroll(browser, kind, count))
    : VimmaActors.scroll(browser, kind, count);
}

/**
 * Actions on the focused page (m1-actor-insert-scroll). Runnable only while a content browser
 * with our actor has focus; elsewhere (the URL bar) they count as not runnable, so Esc there
 * still reaches Firefox. Every runnable id is a key of RUNNERS or CONTENT_RUNNERS; whether one
 * runs right now is `VimmaHost._runnable(state, id)`.
 */
export function contentRunners(
  host: Host,
  page: HostState,
): Readonly<Record<string, (browser: MozTabBrowser, action: Action) => void>> {
  return Object.freeze({
    "scroll.down": (b, a) => scrollAfterArea(b, "down", a.count),
    "scroll.up": (b, a) => scrollAfterArea(b, "up", a.count),
    "scroll.left": (b, a) => scrollAfterArea(b, "left", a.count),
    "scroll.right": (b, a) => scrollAfterArea(b, "right", a.count),
    "scroll.half_down": (b, a) => scrollAfterArea(b, "half_down", a.count),
    "scroll.half_up": (b, a) => scrollAfterArea(b, "half_up", a.count),
    "scroll.top": (b) => scrollAfterArea(b, "top"),
    "scroll.bottom": (b) => scrollAfterArea(b, "bottom"),
    // docs/specs/scroll-area.md: which scroll area the keys above move.
    "scroll.area_next": (b, a) => host._cycleScrollArea(b, 1, a.count),
    "scroll.area_prev": (b, a) => host._cycleScrollArea(b, -1, a.count),
    // History and reload act on the focused page's <browser>, so in a split the focused pane's
    // (docs/bindings.md, "Navigation"). In insert mode the keys are the page's (normal-only
    // bindings).
    "history.back": (b, a) => goHistory(b, -(a.count ?? 1)),
    "history.forward": (b, a) => goHistory(b, a.count ?? 1),
    "page.reload": (b) => b.reload(),
    // Esc in insert (escape.ts: blur); the focusout recheck that follows stays in normal.
    "mode.normal": (b) => {
      // Esc in copy mode: the frame drops its selection and caret first.
      if (page.browserMode(b) === "visual") VimmaActors.caret(b, "exit");
      page.setBrowserMode(b, "normal");
      page.blurPage(b);
    },
    "hint.follow": (b, a) => host._startHints(b, a),
    "hint.follow_new_tab": (b, a) => host._startHints(b, a),
    "hint.follow_new_tab_fg": (b, a) => host._startHints(b, a),
    "hint.element": (b, a) => host._startHints(b, a),
    "hint.show_target": (b, a) => host._startHints(b, a),
    "hint.copy_target": (b, a) => host._startHints(b, a),
    // docs/specs/hover.md: hover with a label, and let the hover go.
    "hint.hover": (b, a) => host._startHints(b, a),
    "hover.release": (b) => HoverOps.release(b),
    // The ELEMENT mode's keys (docs/specs/element-focus.md decision 7).
    "element.visual": (b) => page.elementOf(b)?.visual(false),
    "element.visual_line": (b) => page.elementOf(b)?.visual(true),
    "element.yank": (b) => page.elementOf(b)?.yank(),
    "element.parent": (b, a) => page.elementOf(b)?.move("parent", a.count),
    "element.child": (b, a) => page.elementOf(b)?.move("child", a.count),
    "element.next": (b, a) => page.elementOf(b)?.move("next", a.count),
    "element.prev": (b, a) => page.elementOf(b)?.move("prev", a.count),
    // gy (docs/specs/copy-link-url.md): one action, run on what the mode points at; no count.
    "link.yank": (b) => {
      const element = page.elementOf(b);
      if (element) return element.yankLink();
      return yankLink(b, page.browserMode, page.setBrowserMode, page.noticeFor);
    },
    // Explicit insert, even with no text field to focus (pass-through for pages that take keys).
    // The field the user was last in comes first, then the page's first one (insert-focus).
    "mode.insert": (b) => {
      page.insertByKey(b);
      VimmaActors.focusInput(b, page.lastFieldFrame(b));
    },
    // Find in page over Firefox's find bar (m1-find).
    "find.forward": (b) => page.findOf(b)?.start(b, false),
    "find.backward": (b) => page.findOf(b)?.start(b, true),
    "find.next": (b) => page.findOf(b)?.again(b, false),
    "find.previous": (b) => page.findOf(b)?.again(b, true),
    // Copy mode: caret, selection and yank in the focused frame (m1-copy-mode).
    ...copyModeRunners(page.setBrowserMode, page.noticeFor),
    // yy, p / P, gi, gu / gU, gf (m1-actor-insert-scroll, follow-up: normal-mode extras).
    ...pageRunners(page.explicitInsertLater, page.noticeFor),
    // The PDF viewer's page, zoom and layout keys (docs/specs/pdf-mode.md).
    ...pdfRunners(page.noticeFor),
  });
}

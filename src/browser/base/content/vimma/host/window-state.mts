/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A window's widgets (help, command line, pickers, prompts, panels, element focus, the agent
// chat), each wired to the host through callbacks. VimmaHost.init builds the state here, then
// adds the listeners and registrations whose order matters. Every picker or prompt added later
// lands in this literal, so it lives apart from key dispatch. It never imports
// VimmaHost.sys.mts: the host is an argument, as in runners.mts, and what it needs from the host
// is `WindowHost` and `WindowStateEnv` below. The `:mcp log` picker reads the agent gate, so
// `init` builds it and hands it in: only the modules tools/layering's RESTRICTED lists import
// the gate.

import { HoverOps } from "./hover-ops.mjs";
import { createDispatcher } from "../core/dispatcher.mjs";
import { PageFirstQueue } from "../core/page-first.mjs";
import { messageItems } from "../core/notice.mjs";
import { guideTyped, viewSourceTyped } from "../core/cmdline.mjs";
import { AGENT_HELP_PREF } from "../core/tutor.mjs";
import { displayLabel } from "../core/tablabels.mjs";
import { candidateKeys } from "../core/key-hints.mjs";
import { CommandLine } from "../ui/cmdline.mjs";
import { HelpOverlay } from "../ui/help-overlay.mjs";
import { HintOverlay } from "../ui/hint-overlay.mjs";
import { Notice } from "../ui/notice.mjs";
import {
  ADDON_COMMANDS_HINT,
  AddonPicker,
  ApiListPicker,
  BookmarkPicker,
  CommandPicker,
  DownloadPicker,
  GotoPicker,
  MCP_NOTES,
  MCP_SITES,
  MESSAGES,
  PermissionPicker,
  PopupPicker,
  SplitPicker,
  WorkspacePicker,
} from "../ui/picker.mjs";
import { McpHost } from "./mcp-ops.mjs";
import { RenamePrompt } from "../ui/rename-prompt.mjs";
import { ApiTokenField } from "../ui/api-token-field.mjs";
import {
  apiCompletions,
  apiListRows,
  apiPick,
  apiView,
  askForgetUnused,
  askKeepPicked,
  keepRepicked,
  askForgetRecording,
  askRemove,
  runApiRowKey,
} from "./api-ops.mjs";
import { SEEN_ID, TOKEN_ID, TRIED_ID, shownName } from "../core/api-list.mjs";
import { RequestView } from "../ui/request-view.mjs";
import { focusOpener } from "../ui/toolbar.mjs";
import { SidePanel } from "../ui/side-panel.mjs";
import { TabColors } from "../ui/tab-colors.mjs";
import { BookmarksPanel } from "../ui/bookmarks-panel.mjs";
import { OutlinePanel } from "../ui/pdf-outline.mjs";
import { AgentPrompt } from "../ui/agent-prompt.mjs";
import { getTabLabel, setTabLabel } from "../workspaces/tab-labels.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { PaneViews } from "../split/PaneView.mjs";
import { tabAsleep } from "../services/TabSleep.sys.mjs";
import { SearchHost } from "../search/SearchHost.sys.mjs";
import { DownloadRows, DownloadWatch, downloadPickerKey } from "./download-ops.mjs";
import { HostServices } from "./host-services.mjs";
import { Find } from "./find.mjs";
import { OpenMenus } from "./open-menus.mjs";
import { ElementFocus } from "./element-focus.mjs";
import {
  CHAT_SERVICES,
  giveSelectedTab,
  openReplyLink,
  releaseSelectedTab,
  showConversationTab,
} from "./agent-chat-ops.mjs";
import {
  bookmarkContext,
  bookmarkFolderCompletions,
  openUserBookmark,
  pageSeen,
  refreshBookmarkFolderCompletions,
  runBookmarkEffect,
} from "./bookmark-actions.mjs";
import { bookmarkletsSetting, loadTree, observeBookmarks } from "./bookmark-ops.mjs";
import { pickerWorkspaces, selectedTabId, tabById } from "./goto.mjs";
import {
  TabSearch,
  closeListedTab,
  goToTab,
  reopenClosed,
  tabSearchList,
  watchClosed,
} from "./tab-search.mjs";
import { GrepSession } from "./grep.mjs";
import { closeTabById, noteTabSelect, selectableTabs } from "./tab-ops.mjs";
import { lastTabRule } from "./close-last-ops.mjs";
import { sleepRows } from "./sleep-ops.mjs";
import { firefoxIds } from "./browser-ops.mjs";
import {
  hasPanes,
  showAlone,
  showSplit,
  showTabs,
  shownSplit,
  splitPickerRows,
} from "./pane-ops.mjs";
import { moveTabFromPicker, workspaceNames } from "./workspace-ops.mjs";
import {
  PRIVATE_WORKSPACE_ID,
  isPrivateBrowsing,
  isPrivateWorkspace,
  pickerItemsWithPrivate,
  pickerMove,
  pickerSelect,
  privatePanel,
} from "./private-ops.mjs";
import { AgentUi } from "./agent-ui.mjs";
import {
  addonNames,
  addonOp,
  addonPickerItems,
  openAddonById,
  runCommandRow,
  sayAddon,
} from "./addon-ops.mjs";
import { sitePermissionItems, sitePermissionKey } from "./permission-ops.mjs";
import { popupPickerItems, popupRefusal, runPopupRow } from "./popup-ops.mjs";
import { PdfOps } from "./pdf-ops.mjs";
import { siteBindCompletions } from "./site-keys-ops.mjs";
import {
  dropOutlineAsk,
  followOutline,
  outlineClosed,
  showOutline,
  showOutlineBeside,
} from "./outline-ops.mjs";

import type { Keymap } from "../core/keymap.mjs";
import type { OutlineHost } from "./outline-ops.mjs";
import type { PageMode, VimmaHost, WindowState } from "./VimmaHost.sys.mjs";
import type { McpLogPicker } from "../ui/picker.mjs";
import type { AgentChatWindow } from "../ui/agent-chat.mjs";

// The chat window loads when `:agent` first opens it (docs/specs/startup-lazy-modules.md,
// decision 4), not with every window.
const lazy = {} as Lazy<"AgentChatWindow">;
ChromeUtils.defineESModuleGetters(lazy, {
  AgentChatWindow: "chrome://browser/content/vimma/ui/agent-chat.mjs",
});

/**
 * The guide's commands wait behind this pref while the feature is built (docs/specs/agent-help.md,
 * decision 19). Read at each use, so that a pref flipped in about:config applies without a
 * restart.
 */
const guideOn = () => Services.prefs.getBoolPref(AGENT_HELP_PREF, false);
/** While it is off: the action the command line hides, and its row in the key list. */
const GUIDE_IDS: readonly string[] = Object.freeze(["help.guide"]);
const GUIDE_NAMES: readonly string[] = Object.freeze(["guide"]);

let updateUi: VimmaModules["chrome://browser/content/vimma/host/update-ui.mjs"] | null = null;

/**
 * The update line's module, loaded on first call: when a window has started up (VimmaHost.init)
 * or on `:update`, not before the first paint (decision 4).
 */
export const loadUpdateUi = () =>
  (updateUi ??= ChromeUtils.importESModule("chrome://browser/content/vimma/host/update-ui.mjs"));

/** The update line once loaded; before that it has no window and no question, so null. */
export const loadedUpdateUi = () => updateUi?.UpdateUi ?? null;

/**
 * The chat window as the host reads it on every key and redraw. Until `:agent` builds it, these
 * read as a closed window's, so a window that never opens it never loads its module.
 */
export type ChatSurface = Pick<
  AgentChatWindow,
  | "isOpen"
  | "focused"
  | "inNormal"
  | "conn"
  | "input"
  | "log"
  | "view"
  | "onKey"
  | "close"
  | "destroy"
  | "render"
  | "normal"
  | "slotChanged"
> & { readonly slot: AgentChatWindow["slot"] | undefined };

/** A chat window not built yet: closed, with no slot, taking no key. */
const CLOSED_CHAT: ChatSurface = Object.freeze({
  isOpen: false,
  focused: false,
  inNormal: false,
  conn: null,
  input: null,
  log: null,
  view: "chat" as const,
  slot: undefined,
  onKey: () => false,
  close: () => {},
  destroy: () => {},
  render: () => {},
  normal: () => {},
  slotChanged: () => {},
});

/** What the widgets' callbacks call on the host. */
type WindowHost = Pick<
  typeof VimmaHost,
  | "_onKeyDown"
  | "_onKeyDownAfter"
  | "_onKeyPress"
  | "_onKeyPressAfter"
  | "_cancelPending"
  | "_cancelHints"
  | "_hintsScrolled"
  | "_runChain"
  | "_emit"
  | "_mode"
  | "baseKeymap"
>;

/**
 * The host's module state the widgets reach: VimmaHost.sys.mts keeps it, and this module does
 * not import that file.
 */
interface WindowStateEnv {
  /** the action ids the host runs (the help's dimmed rows) */
  runnable: ReadonlySet<string>;
  setBrowserMode: (browser: MozBrowser, mode: PageMode) => void;
  stateOfBrowser: (browser: MozBrowser | null | undefined) => WindowState | undefined;
  /** what the PDF outline needs from the host */
  outline: OutlineHost;
  /** `:mcp log`, built in `init` beside its gate import */
  mcpLog: McpLogPicker;
}

/**
 * A new window's state: its widgets, built and wired, with the slots `init` fills afterwards
 * (Firefox's keys, the tab strip, the toolbar, the status bar) still null.
 */
export function newWindowState(
  host: WindowHost,
  win: BrowserWindow,
  keymap: Keymap,
  env: WindowStateEnv,
): WindowState {
  /** the window of each tab tab search listed (tab-search.mts) */
  let tabWindows = new Map<string, BrowserWindow>();
  /** whether the command line was open at its last change, so its folders are read as it opens */
  let cmdlineWasOpen = false;
  /**
   * this window's tab while `ctrl+x` in tab search closes it: the tab Firefox selects in its place
   * leaves tab search open
   */
  let searchClosing: MozTabbrowserTab | null = null;
  /** the chat window, once `:agent` has built it */
  let chat: AgentChatWindow | null = null;
  const hintOverlay = new HintOverlay(win);
  const state: WindowState = {
    win,
    keymap,
    onKeyDown: (e) => host._onKeyDown(win, state, e),
    onKeyDownAfter: (e) => host._onKeyDownAfter(state, e),
    onKeyPress: (e) => host._onKeyPress(state, e),
    onKeyPressAfter: (e) => host._onKeyPressAfter(state, e),
    pageFirst: new PageFirstQueue(),
    menus: new OpenMenus(win),
    firefoxKeys: null,
    private: isPrivateBrowsing(win),
    // The overlay is modal, but tabs can still change underneath it (a script closes the
    // selected tab): close it and focus the newly selected browser.
    onTabSelect: (e) => {
      noteTabSelect(e);
      host._cancelPending(win, state);
      host._cancelHints(state);
      state.find.onTabSelect();
      state.element.leave();
      HoverOps.onTabSelect(win);
      state.help.close({ tabChanged: true });
      state.cmdline.close({ tabChanged: true });
      if (searchClosing) state.picker.relist();
      else state.picker.close({ tabChanged: true });
      state.wsPicker.close({ tabChanged: true });
      state.addonPicker.close({ tabChanged: true });
      state.commandPicker.close({ tabChanged: true });
      state.permissionPicker.close({ tabChanged: true });
      state.popups.close({ tabChanged: true });
      state.splitPicker.close({ tabChanged: true });
      state.bookmarkPicker.close({ tabChanged: true });
      state.downloadPicker.close({ tabChanged: true });
      state.mcpLog.close({ tabChanged: true });
      state.mcpSites.close({ tabChanged: true });
      state.mcpNotes.close({ tabChanged: true });
      state.messages.close({ tabChanged: true });
      state.grep.close({ tabChanged: true });
      state.rename.close({ tabChanged: true });
      state.apiToken.close({ restoreFocus: false });
      state.request.close();
      state.apiList.close({ tabChanged: true });
      // The outline belongs to its tab's document; the new tab's PDF shows its own.
      if (state.outline.isOpen && state.outline.browser !== win.gBrowser?.selectedBrowser) {
        state.outline.close();
      }
      showOutlineBeside(state, env.outline);
    },
    // What had focus when a dialog opened. A window dialog (gDialogBox) has taken focus by the
    // time `dialogopen` comes, so the element focused before the current one is kept as well.
    focusNow: null,
    focusBefore: null,
    onFocusIn: (e: FocusEvent) => {
      const el = e.target as Element | null;
      if (!el || el === state.focusNow) return;
      state.focusBefore = state.focusNow;
      state.focusNow = el;
    },
    dialogOpener: null,
    // An element of a dialog that closed just before this one opened is no opener (focusin from
    // a dialog's frame reaches the window, so it can be in the frame's document): the opener
    // onDialogClose handed on from that dialog is kept.
    onDialogOpen: () => {
      const el = win.document.activeElement;
      const opener = el?.closest("dialog, .dialogOverlay") ? state.focusBefore : el;
      if (
        !opener ||
        opener.ownerDocument !== win.document ||
        opener.closest("dialog, .dialogOverlay")
      ) {
        return;
      }
      state.dialogOpener = opener;
    },
    // SubDialog gives focus back on close to what had it when the first dialog opened
    // (SubDialog.sys.mjs, `_onDialogClose` and `_topLevelPrevActiveElement`). One of Vimma's
    // surfaces closed since (a `:` line closed by a tab switch under its dialog, or open when a
    // background tab's dialog opened) is hidden and takes no focus: focus is then nowhere, the
    // mode insert with no field and every binding dead (#1304). The selected page gets it. The
    // hidden toolbar's address bar refuses that direct focus too; focusOpener reveals it first.
    // A window that is not the active one when its dialog closes (another window in front, or a
    // window manager slow to give the activation back) is looked at once it is active again,
    // after the focus manager has given its focused element the focus back (#1423). A window
    // dialog (gDialogBox) sits in a modal <dialog> that keeps the rest of the window inert until
    // its `close`, after the dialog's frame has unloaded (gDialogBox.open): the focus is looked
    // at only then. A window dialog opening as soon as one closes (a caller asking again straight
    // after the answer) inherits the first's opener until it closes.
    onDialogClose: (e: Event) => {
      const opener = state.dialogOpener;
      state.dialogOpener = null;
      const modal = (e.target as Element | null)?.closest?.("dialog") as
        HTMLDialogElement | null | undefined;
      const doc = win.document;
      const check = () => {
        if (modal?.open) {
          state.dialogOpener ??= opener;
          // Never outlives that dialog, should it close without its own dialogclose.
          const drop = () => {
            if (state.dialogOpener === opener) state.dialogOpener = null;
          };
          modal.addEventListener("close", drop, { once: true });
          return;
        }
        const lost = () => {
          const el = doc.activeElement;
          return (
            !el ||
            el === doc.documentElement ||
            el === doc.body ||
            !el.isConnected ||
            !el.checkVisibility()
          );
        };
        if (!lost()) return;
        // SubDialog's own focus() on it failed; focusOpener reveals a hidden address bar.
        if (opener?.isConnected) focusOpener(win, opener);
        if (lost()) win.gBrowser?.selectedBrowser.focus();
      };
      const settle = () =>
        win.setTimeout(() => {
          if (doc.hasFocus()) check();
          else win.addEventListener("activate", () => win.setTimeout(check, 0), { once: true });
        }, 0);
      if (modal?.open) modal.addEventListener("close", settle, { once: true });
      else settle();
    },
    dispatcher: createDispatcher(keymap),
    help: new HelpOverlay(
      win,
      keymap,
      env.runnable,
      () => state.firefoxKeys?.status().on ?? [],
      // docs/specs/agent-help.md decision 19: no guide row while its feature is off.
      () => (guideOn() ? [] : GUIDE_NAMES),
      () => host._emit(state),
    ),
    notice: new Notice(win),
    cmdline: new CommandLine(win, {
      run: (result) => void host._runChain(state, result.steps),
      changed: () => {
        // `:bookmarkfolder`'s Tab reads the folders synchronously: read them as the line opens.
        const open = state.cmdline.isOpen;
        if (open && !cmdlineWasOpen) refreshBookmarkFolderCompletions(win);
        cmdlineWasOpen = open;
        host._emit(state);
      },
      commands: () => state.keymap.userCommands(),
      // docs/specs/agent-help.md decision 19: no `:guide` or `:help <words>` while it is off.
      hidden: () => (guideOn() ? [] : GUIDE_IDS),
      keys: (c) => candidateKeys(state.keymap, c),
      args: (line) => ({
        addon: addonNames(),
        firefox: firefoxIds(win),
        workspace: workspaceNames(win),
        // `:tab ` completes the workspace's tabs by number, each with the name its tab line shows
        // (docs/specs/tab-colors.md, behaviour 19), and the page's title that still finds it.
        tab: selectableTabs(win).map((t) => {
          const title = t.linkedBrowser?.contentTitle || t.label;
          const url = t.linkedBrowser?.currentURI?.spec ?? "";
          const name = TabColors.nameOf(t.linkedBrowser);
          return { name: displayLabel({ label: getTabLabel(t), title, url, name }), title };
        }),
        search: SearchHost.completions,
        sitebind: siteBindCompletions(win, host.baseKeymap()),
        bookmarksfile: HostServices.bookmarksFileWords(),
        api: apiCompletions(),
        bookmarkfolder: bookmarkFolderCompletions(win),
        // `:help <words>` lists the guide's sections that match (docs/specs/agent-help.md,
        // behaviour 4); the search loads with the first words typed, not before the first paint.
        guide: ((words) =>
          words === null || !guideOn()
            ? []
            : ChromeUtils.importESModule(
                "chrome://browser/content/vimma/host/guide-ops.mjs",
              ).guideCompletions(words, () => state.cmdline.refresh()))(guideTyped(line)),
        viewsource:
          viewSourceTyped(line) === null
            ? []
            : // Loaded once a `:viewsource` path is typed, not before the first paint.
              ChromeUtils.importESModule(
                "chrome://browser/content/vimma/host/view-source-ops.mjs",
              ).viewSourceCompletions(win, line, () => state.cmdline.refresh()),
      }),
    }),
    tabStrip: null,
    toolbar: null,
    urlbarQueries: null,
    urlbarCommands: null,
    promptKeys: null,
    timer: null,
    onCancelHints: () => host._cancelHints(state),
    onMouseDown: (e) => {
      // A press the tab line takes leaves the labels and the focused block as they are
      // (docs/specs/tab-line-mouse.md behaviours 10 and 11).
      // A click ends the guard after an automatic follow (hint-text-filter decision 10).
      state.hintGuardUntil = 0;
      if (state.tabLine?.takes(e)) return;
      host._cancelHints(state);
      state.element.leave();
    },
    onWheel: (e) => host._hintsScrolled(state, e),
    hint: null,
    hintGuardUntil: 0,
    element: new ElementFocus({
      overlay: hintOverlay,
      notify: (text) => state.notice.show(text),
      changed: () => host._emit(state),
      setMode: env.setBrowserMode,
    }),
    resize: false,
    hintOverlay,
    listeners: new Set(),
    statusBar: null,
    tabLine: null,
    tabLabels: null,
    picker: new GotoPicker(win, {
      items: () => {
        const { items, windowOf } = tabSearchList(win);
        tabWindows = windowOf;
        return items;
      },
      activeId: () => selectedTabId(win),
      select: (tabId) => goToTab(win, tabWindows.get(tabId), tabId),
      reopen: (id) => reopenClosed(win, id),
      closeTab: (tabId, listed) => {
        const refused = closeListedTab(win, tabWindows.get(tabId), tabId, {
          // A user close in that window, by its own rule (docs/specs/close-last-tab.md 11).
          rule: (w) => {
            const s = env.stateOfBrowser(w.gBrowser.selectedBrowser);
            return s ? lastTabRule(s) : null;
          },
          closeList: () => state.picker.close(),
          holding: (tab) => (searchClosing = tab),
          listed,
        });
        if (refused) state.notice.show(refused);
      },
      refused: (text) => state.notice.show(text),
      watch: watchClosed,
      closedLast: () => TabSearch.closedLast,
    }),
    // The private workspace is the last row (docs/specs/private-workspace.md decision 5).
    wsPicker: new WorkspacePicker(win, {
      items: () => pickerItemsWithPrivate(win),
      activeId: () =>
        isPrivateWorkspace(win)
          ? PRIVATE_WORKSPACE_ID
          : (WindowWorkspaces.get(win)?.model?.active ?? null),
      select: (id) => {
        const said = pickerSelect(win, id);
        const refused = said === undefined ? WindowWorkspaces.get(win)?.switchTo({ id }) : said;
        if (refused) state.notice.show(refused);
      },
      move: (id) => {
        const ask = (q: string, yes: () => void) => state.rename.ask(q, yes);
        const said = pickerMove(win, id, ask, (text) => state.notice.show(text));
        if (said !== undefined) {
          if (said) state.notice.show(said);
          return;
        }
        const refused = moveTabFromPicker(
          win,
          id,
          (question, yes) => state.rename.ask(question, yes),
          (said) => state.notice.show(said),
        );
        if (refused) state.notice.show(refused);
      },
      // `m` on a side-panel row: that tab, which may be in the background (and lazy).
      moveRow: (tab, id) => {
        const ask = (q: string, yes: () => void) => state.rename.ask(q, yes);
        const say = (text: string) => state.notice.show(text);
        // The picker types its rows' tabs as elements: each is a tab of this window's strip.
        const row = tab as MozTabbrowserTab;
        const said = pickerMove(win, id, ask, say, row);
        const refused = said === undefined ? moveTabFromPicker(win, id, ask, say, row) : said;
        if (refused) state.notice.show(refused);
      },
    }),
    mcpLog: env.mcpLog,
    // `:mcp sites` (docs/specs/agent-browser-parity.md behaviour 14): read when it opens and
    // again whenever the gate changes; `d` ends the selected row's allowance and stays open.
    mcpSites: new GotoPicker(
      win,
      {
        items: () => McpHost.sitesItems(),
        activeId: () => null,
        select: () => {},
        watch: (changed) => McpHost.watchSites(changed),
        allowance: (id) => {
          state.notice.show(McpHost.endSitesRow(id));
          state.mcpSites.relist();
        },
      },
      MCP_SITES,
    ),
    // `:mcp notes` (docs/specs/agent-site-notes.md behaviour 11): read when it opens and again
    // whenever the notes change; `d` removes the selected row's site and stays open.
    mcpNotes: new GotoPicker(
      win,
      {
        items: () => McpHost.notesItems(),
        activeId: () => null,
        select: () => {},
        watch: (changed) => McpHost.watchNotes(changed),
        allowance: (id) => {
          void McpHost.endNotesRow(id).then((said) => {
            state.notice.show(said);
            state.mcpNotes.relist();
          });
        },
      },
      MCP_NOTES,
    ),
    // `:messages` (issue #1686): read only, as `:mcp log`.
    messages: new GotoPicker(
      win,
      { items: () => messageItems(state.notice.history), activeId: () => null, select: () => {} },
      MESSAGES,
    ),
    addonPicker: new AddonPicker(win, {
      load: addonPickerItems,
      select: (id) => void sayAddon(state, openAddonById(win, id)),
      addon: (op, id) => addonOp(state, op, id),
      // `c` opens the command picker (keyboard-logins behaviour 11).
      hint: () => ADDON_COMMANDS_HINT,
    }),
    commandPicker: new CommandPicker(win, {
      select: (id) => void sayAddon(state, runCommandRow(win, id)),
    }),
    permissionPicker: new PermissionPicker(win, {
      items: () => sitePermissionItems(win),
      activeId: () => null,
      select: () => {},
      permission: (op, id) => {
        const { notice, close } = sitePermissionKey(win, op, id);
        if (close) state.permissionPicker.close();
        else state.permissionPicker.setItems(sitePermissionItems(win));
        if (notice) state.notice.show(notice, { error: true });
      },
    }),
    downloads: new DownloadWatch(
      win,
      () => host._emit(state),
      (text) => state.statusBar?.announce(text),
      {
        show: (text, error) => state.notice.show(text, { error }),
        showing: (text) => state.notice.showing(text),
        keys: () => ({
          open: state.keymap.howToRun("download_open_last"),
          show: state.keymap.howToRun("download_show_last"),
          picker: state.keymap.howToRun("downloads_picker"),
        }),
        // As `downloads.picker` in runners.mts: the click on the desktop notification.
        openPicker: () => {
          state.notice.hide();
          state.downloads.clearEnd();
          state.downloadPicker.open();
        },
      },
    ),
    downloadRows: new DownloadRows(win, (rows) => state.downloadPicker.update(rows)),
    downloadPicker: new DownloadPicker(win, {
      load: () => state.downloadRows.open(),
      select: () => {},
      download: (key, id) =>
        downloadPickerKey(win, state.downloadRows, key, id, {
          say: (text, error) => state.notice.show(text, { error: !!error }),
          close: () => state.downloadPicker.close(),
          ask: (question, yes) => state.rename.ask(question, yes),
        }),
      closed: () => state.downloadRows.close(),
    }),
    splitPicker: new SplitPicker(win, {
      items: () => {
        const rows = splitPickerRows(win);
        return "items" in rows ? rows.items : [];
      },
      activeId: () => PaneViews.get(win)?.splits.shown?.toString() ?? null,
      select: (id) => {
        showSplit(win, Number(id));
        host._emit(state);
      },
    }),
    // docs/specs/bookmark-open.md: Enter opens the row as the panel's Enter does, or in a new tab.
    bookmarkPicker: new BookmarkPicker(win, {
      select: (id) => {
        const say = (t: string) => state.notice.show(t, { error: true });
        const picker = state.bookmarkPicker;
        openUserBookmark({ ...bookmarkContext(state), say }, id, picker.where, {
          from: "command",
          listed: picker.row(id)?.listed,
          page: picker.page ?? pageSeen(win),
        }).catch((e) => {
          console.error("vimma: the bookmark could not open", e);
          say(`bookmark: ${e?.message ?? e}`);
        });
      },
    }),
    popups: new PopupPicker(win, {
      load: () => popupPickerItems(win),
      refuse: (rows) => popupRefusal(win, rows),
      notice: (text) => state.notice.show(text),
      select: (id) => {
        runPopupRow(win, id);
        host._emit(state);
      },
    }),
    grep: new GrepSession(win, {
      notice: (text) => state.notice.show(text),
      emit: () => host._emit(state),
    }),
    rename: new RenamePrompt(win, {
      apply: (tab, text) => {
        setTabLabel(tab, text);
        host._emit(state);
      },
      changed: () => host._emit(state),
    }),
    apiToken: new ApiTokenField(win, { changed: () => host._emit(state) }),
    request: new RequestView(win, { changed: () => host._emit(state) }),
    // `:api` and `:api list` (docs/specs/agent-apis.md decision 60). `d` closes it for its y/N
    // question, as the downloads picker's `D` does, so the `y` reaches the question; it opens
    // again on the answer, with the rows read again. The other row keys are behaviour 61's.
    apiList: new ApiListPicker(win, {
      load: apiListRows,
      view: apiView,
      // docs/specs/recorded-apis.md behaviour 20: `p` in a seen list's view picks its
      // operations; Enter there closes the list for the purpose prompt, and Esc on the prompt
      // shows the picker again as it was.
      pick: apiPick,
      keep: (id, keep, pick) => {
        // Decision 61: a kept service's marks are kept at once, and its view shows again.
        if (pick.kept) {
          keepRepicked(keep, pick, {
            say: (text, options) => state.notice.show(text, options),
            done: () => {
              state.apiList.reread().catch((e) => console.error("vimma: api view", e));
            },
          });
          return;
        }
        state.apiList.close();
        askKeepPicked(keep, pick, {
          say: (text, options) => state.notice.show(text, options),
          prompt: (o) => state.rename.prompt(o),
          back: () => {
            state.apiList.openPickWith(id, pick).catch((e) => console.error("vimma: api pick", e));
          },
        });
      },
      select: () => {},
      notice: (text) => state.notice.show(text, { error: true }),
      api: (key, id) => {
        // Behaviour 64: a token without a service has no view, and `d` forgets it. Its id starts
        // with `token:/`, which no file name does.
        if (id.startsWith(TOKEN_ID)) {
          const name = id.slice(TOKEN_ID.length);
          if (key !== "d") {
            // The row keys of behaviour 61 act on a service, which this row has none of.
            state.notice.show(
              key === "enter"
                ? `${shownName(name)}: a token without a service has no view; d forgets it`
                : `${shownName(name)}: a token without a service; only d applies, and forgets it`,
              { error: true },
            );
            return;
          }
          state.apiList.close();
          askForgetUnused(
            name,
            (text, options) => state.notice.show(text, options),
            (question, yes, no) => state.rename.ask(question, yes, no),
            () => state.apiList.open(),
          ).catch((e) => console.error("vimma: api forget", e));
          return;
        }
        // Behaviour 60: Enter shows the row's view in place of the list.
        if (key === "enter") {
          state.apiList.openView(id).catch((e) => {
            console.error("vimma: api view", e);
            state.notice.show("the service's view could not be read", { error: true });
          });
          return;
        }
        if (key !== "d") {
          // Behaviour 61: the keys that act on the row's service, from the list or its view.
          runApiRowKey(win, key, id, {
            say: (text, options) => state.notice.show(text, options),
            close: () => state.apiList.close(),
            reopen: () => state.apiList.openAt(id),
            reread: () => {
              state.apiList.reread().catch((e) => console.error("vimma: api list", e));
            },
            openLog: (service) => state.mcpLog.openWith({ service }),
            field: state.apiToken,
            ask: (question, yes, no, options) => state.rename.ask(question, yes, no, options),
          });
          return;
        }
        // A tried service has no file to move aside (docs/specs/agent-apis.md behaviour 34).
        // A file's id ends in `.toml`, which no service name does.
        if (id.startsWith(TRIED_ID) && !id.endsWith(".toml")) {
          const name = id.slice(TRIED_ID.length);
          state.notice.show(`${name} is tried, not kept: :api drop ${name} ends the try`, {
            error: true,
          });
          return;
        }
        // docs/specs/recorded-apis.md behaviour 14, decision 67: a recording that was not kept
        // has no file to move aside; `d` asks before it forgets it, as `:api remove` does.
        if (id.startsWith(SEEN_ID) && !id.endsWith(".toml")) {
          const name = id.slice(SEEN_ID.length);
          state.apiList.close();
          const said = askForgetRecording(
            name,
            (text, options) => state.notice.show(text, options),
            (question, yes, no) => state.rename.ask(question, yes, no),
            () => state.apiList.open(),
          );
          if (said) state.notice.show(said.text, { error: said.error, ms: said.ms });
          return;
        }
        state.apiList.close();
        const said = askRemove(
          id,
          (text, options) => state.notice.show(text, options),
          (question, yes, no) => state.rename.ask(question, yes, no),
          () => state.apiList.open(),
        );
        if (said) state.notice.show(said.text, { error: said.error, ms: said.ms });
      },
    }),
    find: new Find(win, () => host._emit(state)),
    // The PDF viewer's page and match count (docs/specs/pdf-mode.md decision 13).
    stopPdf: PdfOps.subscribe((browser) => {
      if (env.stateOfBrowser(browser) !== state) return;
      // pdf.js opened another PDF in the viewer: the outline of the last one closes (V11).
      if (state.outline.isOpen && state.outline.browser === browser && !PdfOps.outline(browser)) {
        state.outline.close();
      }
      if (state.outline.browser === browser) {
        state.outline.followPage(PdfOps.state(browser)?.page ?? 1);
      }
      if (browser === win.gBrowser?.selectedBrowser) {
        showOutlineBeside(state, env.outline);
      }
      host._emit(state);
    }),
    // The outline Tab asked for: shown if its tab is still the selected one.
    outlineFor: null,
    stopOutline: PdfOps.subscribeOutline((browser, outline) => {
      if (browser !== state.outlineFor?.browser) {
        // The outline asked for as the PDF opened (decision 19): shown if it still may be.
        if (browser === win.gBrowser?.selectedBrowser) {
          showOutlineBeside(state, env.outline);
          host._emit(state);
        }
        return;
      }
      dropOutlineAsk(state);
      // Only into the state Tab was pressed in: its tab selected, in normal mode or with a panel
      // in the slot, which the outline replaces; never under a picker, prompt or the help.
      const selected = browser === win.gBrowser?.selectedBrowser;
      const mode = host._mode(state);
      if (selected && (mode === "normal" || mode === "panel")) {
        showOutline(state, browser, outline);
      }
      host._emit(state);
    }),
    // Resize mode ends once the window is down to one pane or its split hides (a tab closed,
    // another tab picked): cleared where the panes change, so reading the mode stays a read
    // (docs/security/01-control-socket.md S9).
    // The panes reconcile a task after Firefox's own split UI changes them, often with no tab
    // event after it, so the status bar's `view` and `pane` segments and the tab line are told
    // here (#2798). No listener reconciles the panes, so this cannot loop, and the bar draws at
    // most once a frame.
    stopPanes: PaneViews.watch(win, () => {
      if (state.resize && !hasPanes(win)) state.resize = false;
      host._emit(state);
    }),
    // docs/specs/tab-colors.md behaviours 9, 11 and 20: a tab that takes another colour or name,
    // background tabs too, and a change of the rules, list the tabs again; the tab line and the
    // status bar follow the emit.
    stopTabColors: TabColors.watch(win, () => {
      state.panel.refresh();
      host._emit(state);
    }),
    agentPrompt: new AgentPrompt(win),
    updatePrompt: new AgentPrompt(win, {
      id: "vimma-update-prompt",
      color: "var(--vimma-text-error)",
    }),
    onFocus: () => {
      AgentUi.onFocusChange(win);
      loadedUpdateUi()?.onFocusChange(win);
      showOutlineBeside(state, env.outline);
    },
    panel: new SidePanel(win, {
      keymap: () => state.keymap,
      // A private window lists its tabs as the private workspace (private-workspace 6).
      model: () => {
        if (isPrivateWorkspace(win)) return privatePanel(pickerWorkspaces(win)).model;
        return WindowWorkspaces.get(win)?.model ? pickerWorkspaces(win) : null;
      },
      // The header names the cycle's targets, past the agent workspace (vimma-mcp decision 9).
      where: () =>
        isPrivateWorkspace(win)
          ? privatePanel(pickerWorkspaces(win)).options
          : { skip: WindowWorkspaces.get(win)?.cycleSkip },
      info: (tabId) => {
        const tab = tabById(win, tabId);
        if (!tab) return undefined;
        const browser = tab.linkedBrowser;
        return {
          title: browser?.contentTitle || tab.label,
          url: browser?.currentURI?.spec ?? "",
          label: getTabLabel(tab),
          foreign: !!WindowWorkspaces.get(win)?.isForeign(tab),
          // docs/specs/temporary-containers.md decision 16: `tmp1` in the panel and tab line.
          temporary: WindowWorkspaces.get(win)?.temporaryNumber(tab) ?? null,
          playing: !!tab.soundPlaying,
          pinned: !!tab.pinned,
          asleep: tabAsleep(tab),
          // docs/specs/tab-colors.md: kept per address, so a redraw looks nothing up.
          color: TabColors.of(browser),
          name: TabColors.nameOf(browser),
        };
      },
      closeTab: (tabId) => {
        const tab = tabById(win, tabId);
        // `x` in the side panel is a user close (docs/specs/close-last-tab.md, decision 11).
        if (tab) closeTabById(win, tab, lastTabRule(state));
      },
      sleep: (rows) => {
        const named: { tab: MozTabbrowserTab; number: number }[] = [];
        for (const { id, number } of rows) {
          const tab = tabById(win, id);
          if (tab) named.push({ tab, number });
        }
        sleepRows(win, named).then(
          (said) => state.notice.show(said),
          (e) => console.error("vimma: z in the side panel", e),
        );
      },
      move: (tabId) => {
        const tab = tabById(win, tabId);
        if (tab) state.wsPicker.openFor(tab, tab.linkedBrowser?.contentTitle || tab.label);
      },
      color: () => WindowWorkspaces.get(win)?.status()?.color,
      select: (tabId) => {
        const tab = tabById(win, tabId);
        if (!tab) return;
        (win as unknown as { gBrowser: { selectedTab: Element } }).gBrowser.selectedTab = tab;
      },
      say: (text) => state.notice.show(text),
      together: (tabIds, focus, alone) => showTabs(win, tabIds, focus, alone),
      // docs/specs/side-panel-unsplit.md: the split's panes start marked.
      split: () => shownSplit(win),
      alone: (tabId) => showAlone(win, tabId),
      clicked: () => host._emit(state),
    }),
    outline: new OutlinePanel(win, {
      keymap: () => state.keymap,
      effect: (browser, effect) => {
        if (effect.type === "follow") followOutline(state, browser, effect.index);
      },
      left: (browser) => PdfOps.forget(browser),
      hidden: (browser) => outlineClosed(browser),
    }),
    bookmarks: new BookmarksPanel(win, {
      keymap: () => state.keymap,
      load: () => loadTree(win),
      observe: observeBookmarks,
      effect: (effect) => runBookmarkEffect(bookmarkContext(state), effect),
      bookmarklets: bookmarkletsSetting,
      clicked: () => host._emit(state),
    }),
    get agentChat() {
      return chat ?? CLOSED_CHAT;
    },
    openChat: () =>
      (chat ??= new lazy.AgentChatWindow(
        win,
        {
          ask: (question, yes, no, options) => state.rename.ask(question, yes, no, options),
          say: (text, error) => state.notice.show(text, { error: !!error }),
          give: (id) =>
            giveSelectedTab(
              win,
              id,
              (question, yes) => state.rename.ask(question, yes),
              (text) => state.notice.show(text),
            ),
          tab: (id) => showConversationTab(win, id, (text) => state.notice.show(text)),
          release: (id) => releaseSelectedTab(win, id, (text) => state.notice.show(text)),
          copy: (text) =>
            Cc["@mozilla.org/widget/clipboardhelper;1"]
              .getService(Ci.nsIClipboardHelper)
              .copyString(text),
          openLink: (id, href) =>
            openReplyLink(win, id, href, (text, error) =>
              state.notice.show(text, { error: !!error }),
            ),
          // docs/specs/agent-help.md behaviour 24: loaded at the first gx on a source line.
          openGuide: (url) => {
            const said = ChromeUtils.importESModule(
              "chrome://browser/content/vimma/host/guide-ops.mjs",
            ).openGuideSection(state, url);
            if (said) state.notice.show(said, { error: true });
          },
          rearm: () => AgentUi.rearmSlot(win),
          prompt: (o) => state.rename.prompt(o),
          changed: () => {
            AgentUi.refresh();
            host._emit(state);
          },
        },
        CHAT_SERVICES,
      )),
    onAgentChat: () => host._emit(state),
  };
  return state;
}

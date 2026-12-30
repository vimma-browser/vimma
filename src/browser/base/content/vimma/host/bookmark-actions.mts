/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the bookmark keys do (docs/specs/bookmarks.md): `ctrl+b a` / `:bookmark`, the
// bookmarks panel's effects (open, add, rename, move, delete, copy) and `:bookmarkopen` /
// `:bookmarktab` (docs/specs/bookmark-open.md), over the rename prompt, the notice, the split
// code and bookmark-ops.mts (Places).

import {
  NEW_WORKSPACE_ROW,
  PRIVATE_SET_TEXT,
  bookmarkFolderPaths,
  bookmarkFolderView,
  bookmarkSetNotice,
  bookmarkSetQuestion,
  bookmarkSetTargets,
  panelSetItems,
  panelSetName,
  planBookmarkSet,
  resolveSetTarget,
  setTargetTitle,
  splitFolderTarget,
} from "../core/bookmark-folder.mjs";
import { workspaceOfTab } from "../core/workspaces.mjs";
import { unnamedWorkspaceName } from "../core/workspacedefs.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { bookmarkOpenItems, bookmarkOpenTarget } from "../core/bookmark-open.mjs";
import {
  bookmarkletDecision,
  completeWorkspacePath,
  folderPath,
  formatBookmarkPath,
  rootLabel,
} from "../core/bookmarks.mjs";
import {
  addBookmark,
  addFolder,
  bookmarkTabsInWorkspace,
  bookmarkletsSetting,
  currentPage,
  fetchBookmark,
  findBookmark,
  mirroredRefusalFor,
  loadAllBookmarks,
  loadScope,
  moveItem,
  placeBookmark,
  removeItem,
  renameItem,
  runBookmarklet,
} from "./bookmark-ops.mjs";
import { splitPane } from "./pane-ops.mjs";
import { workspacePickerItems } from "./workspace-ops.mjs";

import type { BookmarksEffect, Folder } from "../core/bookmarks.mjs";
import type { Scope } from "./bookmark-ops.mjs";
import type { RenamePrompt } from "../ui/rename-prompt.mjs";
import type { WindowState } from "./VimmaHost.sys.mjs";
import type { BookmarksPanel } from "../ui/bookmarks-panel.mjs";
import type { BookmarkItem } from "../core/bookmark-open.mjs";
import type { SetBookmark, SetPlan, SetTargetRef } from "../core/bookmark-folder.mjs";
import type { WorkspaceItem } from "../core/picker.mjs";

/** Where a set opens: this workspace, another one, or one made for it (`name` null: `ws-N`). */
export type SetDestination = Exclude<SetTargetRef, { kind: "refuse" }>;

const lazy = {} as Lazy<"PrivateBrowsingUtils">;
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

interface BookmarkContext {
  win: BrowserWindow;
  prompt: RenamePrompt;
  panel: BookmarksPanel;
  /** The notice. */
  say: (text: string) => void;
  /**
   * The workspace picker as a target picker (docs/specs/bookmark-folder-open.md behaviour 9):
   * `choose` gets the row's id, `back` runs on Esc.
   */
  pickTarget: (
    rows: WorkspaceItem[],
    title: string,
    choose: (id: string) => void,
    back: () => void,
  ) => void;
}

const NOT_BOOKMARKABLE = "bookmark: only http, https, file and about: pages";

/** Runs a Places change and says its outcome (or its error) on the notice. */
function apply(ctx: BookmarkContext, change: () => Promise<string | null | void>) {
  change()
    .then((said) => said && ctx.say(said))
    .catch((e) => {
      console.error("vimma: bookmark change failed", e);
      ctx.say(`bookmark: ${e?.message ?? e}`);
    });
}

/**
 * Tab completion of a path from folder `base` of the scope's tree; `@` completes workspace
 * names, then their folders (spec decision 11).
 */
const completer = (scope: Scope, base: string) => (before: string) =>
  completeWorkspacePath({ current: scope.tree, workspaces: scope.workspaces }, base, before);

/** How the notice names the top of the tree: "@work", "the bookmarks toolbar". */
const topName = (tree: Folder) =>
  tree.root === "workspace" ? rootLabel(tree) : `the ${rootLabel(tree)}`;

/**
 * `ctrl+b a` and `:bookmark [path]`: files the selected page under a typed path from the
 * tree's top, the current workspace's folder by default (a trailing `/`: under its own title;
 * `@name/…`: another workspace's). Already bookmarked, it says where and offers to move or
 * rename that bookmark instead (spec decision 7); one outside every workspace folder is
 * offered at the top under its title.
 */
export async function quickAdd(ctx: BookmarkContext, text?: string) {
  const page = currentPage(ctx.win);
  if (!page) {
    ctx.say(NOT_BOOKMARKABLE);
    return;
  }
  const [existing, scope] = await Promise.all([
    findBookmark(ctx.win, page.url),
    loadScope(ctx.win),
  ]);
  const complete = completer(scope, scope.tree.guid);
  const refused = existing ? await mirroredRefusalFor(ctx.win, existing.guid) : null;
  if (existing && refused) {
    // docs/specs/bookmarks-file.md Behaviour 11, 12: no move/rename prompt for a bookmark the
    // file holds while it is not written.
    ctx.say(`already bookmarked: ${existing.path}; ${refused}`);
    return;
  }
  if (existing) {
    ctx.say(
      existing.outside
        ? `already bookmarked outside ${topName(scope.tree)}: ${existing.path}`
        : `already bookmarked: ${existing.path}`,
    );
    ctx.prompt.prompt({
      label: "move/rename: ",
      value: text || existing.value,
      complete,
      submit: (t) => apply(ctx, () => placeBookmark(ctx.win, existing.guid, t)),
    });
    return;
  }
  if (text) {
    apply(ctx, () => addBookmark(ctx.win, text, page));
    return;
  }
  ctx.prompt.prompt({
    label: scope.current ? `bookmark in ${rootLabel(scope.tree)}: ` : "bookmark: ",
    value: page.title,
    caret: 0,
    placeholder: "folder/folder/title",
    complete,
    submit: (t) => apply(ctx, () => addBookmark(ctx.win, t, page)),
  });
}

/** Opens a prompt over the window's scope, read fresh (the `@name/` folders included). */
function withScope(ctx: BookmarkContext, fn: (scope: Scope) => void) {
  loadScope(ctx.win)
    .then((scope) => {
      if (ctx.panel.isOpen) fn(scope);
    })
    .catch((e) => console.error("vimma: bookmarks could not be read", e));
}

/** A folder's path for a prompt's label: `work/docs/`, or "" for the tree's top. */
function where(tree: Folder, guid: string) {
  const names = folderPath(tree, guid);
  return names.length ? `${formatBookmarkPath(names)}/` : "";
}

/**
 * Loads `url` in the panel's window (spec decision 6): this tab, a background tab (the
 * workspace's container, by the m3 routing), or a new split pane. `foreground`: the new tab is
 * selected, as `:tabnew`'s is (bookmark-open decision 3).
 */
function openBookmark(
  ctx: BookmarkContext,
  url: string,
  at: "current" | "tab" | "vertical" | "horizontal",
  foreground = false,
) {
  const win = ctx.win;
  if (at === "tab") {
    win.openTrustedLinkIn(url, "tab", { inBackground: !foreground });
    if (foreground) ctx.panel.close();
    return;
  }
  ctx.panel.close();
  if (at !== "current") {
    const id = at === "vertical" ? "pane.split_vertical" : "pane.split_horizontal";
    const refused = splitPane(ctx.win, { id });
    if (refused) {
      ctx.say(refused);
      return;
    }
  }
  win.openTrustedLinkIn(url, "current", {});
  win.gBrowser.selectedBrowser.focus();
}

/**
 * Opens or runs a stored bookmark the user picked (docs/specs/bookmarklets.md B10): read again
 * from Places by its guid, decided by core `bookmarkletDecision` as the user at the level in
 * force, then loaded (decision 6) or, a bookmarklet, run in the selected tab's page (B7, B8).
 * The bookmarks panel's Enter and l come here, and so do `:bookmarkopen` and `:bookmarktab`
 * (`from: "command"`, docs/specs/bookmark-open.md) with the guid of the bookmark the user
 * picked: typed text picks a stored bookmark and never becomes the URL.
 * Options: `from: "command"`: the new tab is in front and the refusals name the command;
 * `listed`: the bookmark's URL when its row was listed, refused if it changed since; `page`: the
 * tab and page the command was given on, which a bookmarklet must still run on (bookmark-open
 * decision 6).
 */
export async function openUserBookmark(
  ctx: BookmarkContext,
  guid: string,
  where: "current" | "tab" | "vertical" | "horizontal",
  {
    from = "panel",
    listed,
    page,
  }: { from?: "panel" | "command"; listed?: string; page?: PageSeen } = {},
) {
  const bm = await fetchBookmark(guid);
  if (!bm) {
    ctx.say("bookmark: it is no longer there");
    return;
  }
  if (listed !== undefined && bm.url !== listed) {
    ctx.say("bookmark: it changed since it was listed: pick it again");
    return;
  }
  const d = bookmarkletDecision({
    url: bm.url,
    setting: bookmarkletsSetting(),
    by: "user",
    where,
    from,
  });
  if (d.kind === "refuse") {
    ctx.say(d.text);
    return;
  }
  if (d.kind === "open") {
    openBookmark(ctx, bm.url, where, from === "command");
    return;
  }
  const browser = ctx.win.gBrowser.selectedBrowser;
  if (page && !samePage(page, browser)) {
    ctx.say("bookmark: the page changed: run it again");
    return;
  }
  const refused = runBookmarklet(browser, bm.url, { popups: true });
  if (refused) {
    ctx.say(refused);
    return;
  }
  ctx.panel.close();
  browser.focus();
}

/** The tab and page a command or picker was asked on. */
type PageSeen = { browser: MozBrowser; uri: string };

/** The selected tab's page now, for openUserBookmark's `page`. */
export function pageSeen(win: BrowserWindow): PageSeen {
  const browser = win.gBrowser.selectedBrowser;
  return { browser, uri: browser.currentURI?.spec ?? "" };
}

/** Whether `browser` is the tab, still on the page, the command was given on. */
const samePage = (page: PageSeen, browser: MozBrowser) =>
  page.browser === browser && (browser.currentURI?.spec ?? "") === page.uri;

/**
 * `:bookmarkopen [title]` (`where` "current") and `:bookmarktab [title]` ("tab"), docs/specs/
 * bookmark-open.md: every bookmark is read afresh; one titled exactly `text` opens at once
 * through openUserBookmark, several or a part of a title go to `pick` with the text as its
 * query, none is said on the notice. `pick` opens the bookmark picker; its `page` is where the
 * command was given.
 */
export async function openBookmarkByTitle(
  ctx: BookmarkContext,
  text: string | undefined,
  where: "current" | "tab",
  pick: (items: BookmarkItem[], query: string, page: PageSeen) => void,
) {
  const page = pageSeen(ctx.win);
  const items = bookmarkOpenItems(await loadAllBookmarks());
  const target = bookmarkOpenTarget(items, text);
  if (target.kind === "refuse") ctx.say(target.text);
  else if (target.kind === "pick") pick(items, target.query, page);
  else {
    const listed = items.find((i) => i.bookmarkId === target.id)?.listed;
    await openUserBookmark(ctx, target.id, where, { from: "command", listed, page });
  }
}

/**
 * `:bookmarkfolder [path]` (docs/specs/bookmark-folder-open.md, behaviours 1 to 3): the folder
 * the path names in the window's scope, read afresh, goes to `show` with its rows and heading;
 * a path that names no folder, or an empty folder, is said on the notice and opens nothing.
 * Enter in the view opens through openUserBookmark, as `:bookmarkopen`'s picker does (4).
 */
export async function openBookmarkFolder(
  ctx: BookmarkContext,
  text: string | undefined,
  show: (items: BookmarkItem[], title: string, page: PageSeen, name: string) => void,
) {
  const page = pageSeen(ctx.win);
  const scope = await loadScope(ctx.win);
  const view = bookmarkFolderView({ current: scope.tree, workspaces: scope.workspaces }, text);
  if (view.kind === "refuse") ctx.say(view.text);
  else show(view.items, view.title, page, view.name);
}

/**
 * `:bookmarkfoldertabs [path] [target]` (docs/specs/bookmark-folder-open.md behaviour 11): every
 * bookmark of the folder the path names, as one set, without the view: in this workspace, or in
 * the target (a name or number, `+name`, `+`; core resolveSetTarget). A path that names no folder,
 * or a target that is refused, goes to `refuse`.
 */
export async function openBookmarkFolderTabs(
  ctx: BookmarkContext,
  text: string | undefined,
  refuse: (text: string) => void,
) {
  const scope = await loadScope(ctx.win);
  const trees = { current: scope.tree, workspaces: scope.workspaces };
  const { path, target } = splitFolderTarget(trees, text);
  const view = bookmarkFolderView(trees, path);
  if (view.kind === "refuse") {
    refuse(view.text);
    return;
  }
  const to = resolveSetTarget(target, {
    model: windowModel(ctx.win),
    agentId: WorkspaceStore.agent?.id ?? null,
    folderName: view.name,
  });
  if (to.kind === "refuse") refuse(to.text);
  else await openBookmarkSet(ctx, view.items, { to });
}

/** The window's workspaces, or null in a private window, which has none (behaviour 16). */
function windowModel(win: BrowserWindow) {
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
  return WindowWorkspaces.get(win)?.model ?? null;
}

/** Whether `win` is private: a set opens only there (behaviour 16). */
export const privateSetRefusal = (win: BrowserWindow) =>
  lazy.PrivateBrowsingUtils.isWindowPrivate(win) ? PRIVATE_SET_TEXT : null;

/**
 * The target picker for a set of `count` bookmarks (behaviours 9 and 10): the window's
 * workspaces without the agent's (decision 12), then a row that makes one named `name`. Enter
 * gives `open` where the set goes; Esc runs `back`. A private window opens a set only in itself
 * (behaviour 16): it says so and runs `back`.
 */
export function chooseSetTarget(
  ctx: BookmarkContext,
  count: number,
  name: string,
  open: (to: SetDestination) => void,
  back: () => void,
) {
  const refused = privateSetRefusal(ctx.win);
  if (refused) {
    ctx.say(refused);
    back();
    return;
  }
  const targets = bookmarkSetTargets(workspacePickerItems(ctx.win), name);
  ctx.pickTarget(
    targets,
    setTargetTitle(count),
    (id) => {
      const row = targets.find((t) => t.workspaceId === id);
      if (!row) return;
      // The workspace shown now, not when the picker opened: a switch meanwhile must not make
      // "here" another workspace than the row named (M136); any other row goes through
      // openSetIn's own agent-container check.
      const active = WindowWorkspaces.get(ctx.win)?.model?.active ?? null;
      open(
        id === NEW_WORKSPACE_ROW
          ? { kind: "new", name: row.workspaceName || null }
          : id === active
            ? { kind: "here" }
            : { kind: "workspace", id, name: row.workspaceName },
      );
    },
    back,
  );
}

/**
 * `bookmark_all_tabs`: this workspace's tabs, without the pinned ones as Firefox's key leaves
 * them out, in a new folder in the workspace's bookmarks folder (bookmarkTabsInWorkspace). With
 * no workspace folder (a private window, `[bookmarks] root` other than "workspace") it runs
 * `firefoxKey`, Firefox's own "Bookmark All Tabs".
 */
export async function bookmarkAllTabs(ctx: BookmarkContext, firefoxKey: () => void) {
  const scope = await loadScope(ctx.win);
  const ww = WindowWorkspaces.get(ctx.win);
  const model = ww?.model;
  const { current } = scope;
  if (!current || !ww || !model) {
    firefoxKey();
    return;
  }
  const tabs = (ctx.win.gBrowser.tabs as MozTabbrowserTab[]).filter(
    (t) => !t.closing && !t.pinned && workspaceOfTab(model, ww.idOf(t))?.id === model.active,
  );
  const said = await bookmarkTabsInWorkspace(ctx.win, { ...scope, current }, tabs);
  if (said) ctx.say(said);
}

/**
 * The workspace a set opens in: this window's active one, another, the private window (`id`
 * null), or one to make (`make`, `id` null).
 */
type SetTarget = { id: string | null; name: string; agent: boolean; make?: true };

function setTarget(win: BrowserWindow): SetTarget {
  const model = WindowWorkspaces.get(win)?.model;
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win) || !model) {
    return { id: null, name: "private", agent: false };
  }
  const ws = model.workspaces.find((w) => w.id === model.active);
  return {
    id: model.active,
    name: ws?.name ?? "",
    agent: !!WorkspaceStore.agent && model.active === WorkspaceStore.agent.id,
  };
}

/**
 * The address each tab a set opened was given: until its page commits, its browser shows
 * about:blank, and a set pressed again meanwhile must still find it open (behaviour 13).
 */
const setTabUrls = new WeakMap<MozTabbrowserTab, string>();

/**
 * The addresses the tabs of workspace `id` show (the active one when null), asleep ones included
 * (behaviour 13); a set's tab whose page has not committed yet counts with the address it is
 * loading.
 */
function targetUrls(win: BrowserWindow, id: string | null = null): string[] {
  const ww = WindowWorkspaces.get(win);
  const model = ww?.model;
  const here = (t: MozTabbrowserTab) =>
    !ww || !model || workspaceOfTab(model, ww.idOf(t))?.id === (id ?? model.active);
  return (win.gBrowser.tabs as MozTabbrowserTab[])
    .filter((t) => !t.closing && here(t))
    .map((t) => {
      const spec = t.linkedBrowser?.currentURI?.spec ?? "";
      return spec === "about:blank" ? (setTabUrls.get(t) ?? spec) : spec;
    })
    .filter(Boolean);
}

/**
 * Each listed bookmark read again by its guid, in the rows' (tree) order (decision 11), against
 * the addresses `urls` the target's tabs show.
 */
async function planOf(rows: readonly BookmarkItem[], urls: readonly string[]): Promise<SetPlan> {
  const read = await Promise.all(rows.map((r) => fetchBookmark(r.bookmarkId)));
  return planBookmarkSet(
    rows.map((r, i) => ({
      id: r.bookmarkId,
      title: r.title || r.display,
      listed: r.listed,
      url: read[i]?.url ?? null,
    })),
    urls,
  );
}

/**
 * The workspace a set opens in, as it stands now: `id` null for this window's active one (or the
 * private window), a workspace to make for "new". Null when an existing target is gone.
 */
function destinationNow(win: BrowserWindow, to: SetDestination): SetTarget | null {
  if (to.kind === "here") return setTarget(win);
  if (to.kind === "workspace") {
    const w = windowModel(win)?.workspaces.find((x) => x.id === to.id);
    return w ? { id: w.id, name: w.name, agent: false } : null;
  }
  const names = WorkspaceStore.definitions.workspaces.map((d) => d.name);
  return { id: null, name: to.name ?? unnamedWorkspaceName(names), agent: false, make: true };
}

/** The addresses already open in the target: none in a workspace still to be made. */
const urlsOf = (win: BrowserWindow, target: SetTarget) =>
  target.make ? [] : targetUrls(win, target.id);

const sameSet = (a: readonly SetBookmark[], b: readonly SetBookmark[]) =>
  a.length === b.length && a.every((x, i) => x.id === b[i]?.id && x.url === b[i]?.url);

/**
 * Opens a set of bookmarks as tabs (docs/specs/bookmark-folder-open.md, behaviours 8 to 16): in
 * the rows' order, the first selected and loaded and the rest asleep with their titles (decision
 * 18); with `background` (the bookmarks panel's `t`) in this workspace, every tab loading and
 * none selected. In this workspace they go after the selected tab; in another (`to`), after its last tab,
 * and the window switches there (decision 16); a workspace to make is made only once the set is
 * sure to open, so a no or a set with nothing to open leaves none behind. Bookmarklets,
 * unopenable addresses and bookmarks changed since listed are skipped, and those a tab of the
 * target already shows are left out (behaviour 13). A large set, or one of two or more in the
 * agent workspace, asks first; the yes stands only for the set and the workspace it named, so
 * one that changed by then opens nothing (behaviour 15). `declined`: what a no runs (the view
 * comes back with its marks); `settled`: what runs once the set is past its question, before
 * its tabs open or its notice says there was nothing to open (the bookmarks panel closes, or
 * drops its marks).
 */
export async function openBookmarkSet(
  ctx: BookmarkContext,
  rows: readonly BookmarkItem[],
  {
    declined,
    settled,
    background = false,
    to = { kind: "here" },
  }: {
    declined?: () => void;
    settled?: () => void;
    background?: boolean;
    to?: SetDestination;
  } = {},
) {
  const win = ctx.win;
  const target = destinationNow(win, to);
  if (!target) {
    ctx.say("bookmark folder: that workspace is gone");
    return;
  }
  const plan = await planOf(rows, urlsOf(win, target));
  // A switch while the bookmarks were read: "here" is no longer the workspace the set was for.
  if (to.kind === "here" && setTarget(win).id !== target.id) {
    ctx.say("bookmark folder: the set or the workspace changed: open it again");
    return;
  }
  if (!plan.open.length) {
    settled?.();
    ctx.say(bookmarkSetNotice(target.name, plan));
    if (target.id !== null && to.kind === "workspace") showWorkspace(win, target.id);
    return;
  }
  const question = bookmarkSetQuestion({
    count: plan.open.length,
    name: target.name,
    warnOnOpen: Services.prefs.getBoolPref("browser.tabs.warnOnOpen", true),
    maxOpenBeforeWarn: Services.prefs.getIntPref("browser.tabs.maxOpenBeforeWarn", 15),
    agent: target.agent,
  });
  if (!question) {
    settled?.();
    openPlanned(ctx, target, plan, background);
    return;
  }
  const asked = ctx.prompt.ask(
    question,
    () => {
      const there = destinationNow(win, to);
      if (!there) {
        ctx.say("bookmark folder: the set or the workspace changed: open it again");
        return;
      }
      planOf(rows, urlsOf(win, there))
        .then((now) => {
          if (win.closed) return;
          const same =
            there.id === target.id && there.name === target.name && sameSet(now.open, plan.open);
          if (!same || destinationNow(win, to)?.id !== there.id) {
            ctx.say("bookmark folder: the set or the workspace changed: open it again");
            return;
          }
          settled?.();
          openPlanned(ctx, there, now, background);
        })
        .catch((e) => {
          console.error("vimma: a bookmark set could not be opened", e);
          ctx.say(`bookmark folder: ${e?.message ?? e}`);
        });
    },
    () => declined?.(),
  );
  if (!asked) declined?.();
}

/** Opens a planned set in its target, making the workspace first when it is new, and says so. */
function openPlanned(ctx: BookmarkContext, target: SetTarget, plan: SetPlan, background = false) {
  const win = ctx.win;
  const here = setTarget(win);
  if (!target.make && target.id === here.id) {
    openSet(win, plan.open, background);
    ctx.say(bookmarkSetNotice(target.name, plan));
    return;
  }
  let id = target.id;
  if (target.make) {
    try {
      id = WorkspaceStore.newWorkspace(target.name).id;
    } catch (e) {
      ctx.say(`new workspace: ${(e as Error).message}`);
      return;
    }
  }
  const refused =
    id === null ? "bookmark folder: that workspace is gone" : openSetIn(win, id, plan.open);
  ctx.say(refused ?? bookmarkSetNotice(target.name, plan));
}

/** Shows workspace `id`, its selected tab as it was: a set with nothing new still goes there. */
function showWorkspace(win: BrowserWindow, id: string) {
  WindowWorkspaces.get(win)?.switchTo({ id });
}

/**
 * The set's tabs after the last tab of workspace `id`, in order and in its container, then that
 * workspace shown with the first selected and loading, the others asleep (decision 18). The
 * tabs open quietly: the set's own notice says where they went. Returns why not, or null.
 */
function openSetIn(win: BrowserWindow, id: string, open: readonly SetBookmark[]): string | null {
  const ww = WindowWorkspaces.get(win);
  const w = ww?.model?.workspaces.find((x) => x.id === id);
  const userContextId = WorkspaceStore.definitions.workspaces.find(
    (d) => d.id === id,
  )?.userContextId;
  if (!ww || !w || userContextId == null) return "bookmark folder: that workspace is gone";
  // The last check before a tab is made, whatever the target picker and resolveSetTarget did:
  // the store's own test also knows the agent containers recorded before this start (M136).
  if (WorkspaceStore.isAgentContainer(userContextId)) {
    return "bookmark folder: the agent workspace is not a target: open the set from inside it";
  }
  const gBrowser = win.gBrowser;
  const tabs = gBrowser.tabs as MozTabbrowserTab[];
  let last = -1;
  tabs.forEach((t, i) => {
    if (w.tabs.includes(ww.idOf(t))) last = i;
  });
  const at = last < 0 ? tabs.length : last + 1;
  const made = ww.quietly(() =>
    open.map((bm, i) => {
      const tab = gBrowser.addTrustedTab(bm.url, {
        tabIndex: at + i,
        skipAnimation: true,
        userContextId,
        ...(i === 0 ? {} : { createLazyBrowser: true, lazyTabTitle: bm.title }),
      }) as MozTabbrowserTab;
      setTabUrls.set(tab, bm.url);
      return tab;
    }),
  );
  const first = made[0];
  if (!first) return null;
  const refused = ww.showTab(first);
  if (refused) return refused;
  gBrowser.selectedBrowser.focus();
  return null;
}

/**
 * The set's tabs after the selected tab, in order; the first is selected and loads, the others
 * open asleep (a lazy browser) with the bookmark's title, as session restore's tabs do, and load
 * when first selected (decision 18). `background` (the bookmarks panel's `t`, behaviour 12): every
 * tab loads, for reading next, and the selected tab stays. No container is given: the
 * workspace's own is the default new tabs take (Tabbrowser-sys-mjs.patch), and the private
 * window's tabs stay private.
 */
function openSet(win: BrowserWindow, open: readonly SetBookmark[], background = false) {
  const gBrowser = win.gBrowser;
  const at = (gBrowser.tabs as MozTabbrowserTab[]).indexOf(gBrowser.selectedTab) + 1;
  let first: MozTabbrowserTab | null = null;
  open.forEach((bm, i) => {
    const asleep = i > 0 && !background;
    const tab = gBrowser.addTrustedTab(bm.url, {
      tabIndex: at + i,
      skipAnimation: true,
      ...(background ? { inBackground: true } : {}),
      ...(asleep ? { createLazyBrowser: true, lazyTabTitle: bm.title } : {}),
    }) as MozTabbrowserTab;
    setTabUrls.set(tab, bm.url);
    first ??= tab;
  });
  if (first && !background) {
    gBrowser.selectedTab = first;
    gBrowser.selectedBrowser.focus();
  }
}

/** The folder paths `:bookmarkfolder` completes, by window, as last read. */
const folderPaths = new WeakMap<BrowserWindow, string[]>();
/** The windows whose folder paths are being read, with whether to read them once more after. */
const readingPaths = new WeakMap<BrowserWindow, { again: boolean }>();

/** The folder paths `:bookmarkfolder` completes in `win` (behaviour 1). */
export const bookmarkFolderCompletions = (win: BrowserWindow) => folderPaths.get(win) ?? [];

/**
 * Reads the folder paths again for `win`'s command line. Tab completion is synchronous and the
 * bookmarks are read asynchronously, so the command line reads them as it opens; asked while a
 * read is under way, it reads once more after it, so a folder made meanwhile is not missed.
 */
export function refreshBookmarkFolderCompletions(win: BrowserWindow) {
  const reading = readingPaths.get(win);
  if (reading) {
    reading.again = true;
    return;
  }
  const state = { again: false };
  readingPaths.set(win, state);
  loadScope(win)
    .then((scope) => {
      folderPaths.set(
        win,
        bookmarkFolderPaths({ current: scope.tree, workspaces: scope.workspaces }),
      );
    })
    .catch((e) => console.error("vimma: bookmark folders could not be read", e))
    .finally(() => {
      readingPaths.delete(win);
      if (state.again) refreshBookmarkFolderCompletions(win);
    });
}

/** One effect of the bookmarks panel's keys. */
export function runBookmarkEffect(ctx: BookmarkContext, effect: BookmarksEffect) {
  const tree = ctx.panel.tree;
  if (!tree) return;
  // In a folder bookmarks.toml mirrors, the panel's changes refuse before their prompt opens
  // while the file is not written or the window is private (docs/specs/bookmarks-file.md
  // Behaviour 11, 12); bookmark-ops checks again when they run.
  const target =
    effect.type === "add" || effect.type === "add_folder"
      ? effect.folder
      : effect.type === "rename" || effect.type === "move" || effect.type === "delete"
        ? effect.guid
        : null;
  if (target !== null) {
    mirroredRefusalFor(ctx.win, target)
      .then((refused) => (refused ? ctx.say(refused) : runEffect(ctx, effect)))
      .catch((e) => console.error("vimma: bookmarks could not be read", e));
    return;
  }
  runEffect(ctx, effect);
}

/** runBookmarkEffect, once a change is allowed. */
function runEffect(ctx: BookmarkContext, effect: BookmarksEffect) {
  switch (effect.type) {
    case "open":
      openBookmark(ctx, effect.url, effect.where);
      return;
    case "run":
      openUserBookmark(ctx, effect.guid, "current").catch((e) =>
        console.error("vimma: the bookmarklet could not run", e),
      );
      return;
    case "refuse":
      ctx.say(effect.text);
      return;
    case "openSet":
      openPanelSet(ctx, effect.guids, effect.where);
      return;
    case "target":
      choosePanelTarget(ctx, effect.guids);
      return;
    case "yank":
      Cc["@mozilla.org/widget/clipboardhelper;1"]
        .getService(Ci.nsIClipboardHelper)
        .copyString(effect.url);
      ctx.say(`copied ${effect.url}`);
      return;
    case "add": {
      const page = currentPage(ctx.win);
      if (!page) {
        ctx.say(NOT_BOOKMARKABLE);
        return;
      }
      const base = effect.folder;
      withScope(ctx, (scope) =>
        ctx.prompt.prompt({
          label: `add in ${where(scope.tree, base) || `${rootLabel(scope.tree)}/`}: `,
          value: page.title,
          caret: 0,
          placeholder: "folder/title, or folder/ for a folder",
          complete: completer(scope, base),
          submit: (t) =>
            apply(ctx, () => addBookmark(ctx.win, t, page, { base, folderOnly: true })),
        }),
      );
      return;
    }
    case "add_folder": {
      const base = effect.folder;
      withScope(ctx, (scope) =>
        ctx.prompt.prompt({
          label: `new folder in ${where(scope.tree, base) || `${rootLabel(scope.tree)}/`}: `,
          complete: completer(scope, base),
          submit: (t) => apply(ctx, () => addFolder(ctx.win, t, base)),
        }),
      );
      return;
    }
    case "rename":
      ctx.prompt.prompt({
        label: "rename: ",
        value: effect.title,
        submit: (t) => apply(ctx, () => renameItem(effect.guid, t, ctx.win)),
      });
      return;
    case "move":
      withScope(ctx, (scope) =>
        ctx.prompt.prompt({
          label: "move to: ",
          value: where(scope.tree, effect.from),
          placeholder: scope.current ? "folder/folder/, or @workspace/folder/" : "folder/folder/",
          complete: completer(scope, scope.tree.guid),
          submit: (t) => apply(ctx, () => moveItem(ctx.win, effect.guid, t)),
        }),
      );
      return;
    case "delete": {
      const what =
        effect.kind === "folder"
          ? `folder ${effect.title} and its ${effect.count} items`
          : effect.title;
      ctx.prompt.ask(`delete ${what}? y/N`, () =>
        apply(ctx, () => removeItem(effect.guid, ctx.win)),
      );
    }
  }
}

/** The bookmarks panel's set fails on the notice; a no keeps the panel open with its marks. */
function panelSetFailed(ctx: BookmarkContext) {
  return (e: Thrown) => {
    console.error("vimma: a bookmark set could not be opened", e);
    ctx.say(`bookmark folder: ${e?.message ?? e}`);
  };
}

/**
 * The bookmarks panel's Enter and `t` with marks, and `t` on a folder
 * (docs/specs/bookmark-folder-open.md behaviour 8): the bookmarks the rows stand for, as a set in
 * this workspace. Enter closes the panel once the set is past its question; `t` opens in
 * background tabs, drops the marks and keeps the panel open. A no keeps the marks (behaviour 15).
 */
function openPanelSet(ctx: BookmarkContext, guids: string[], where: "current" | "background") {
  const tree = ctx.panel.tree;
  if (!tree) return;
  const rows = panelSetItems(tree, guids);
  const background = where === "background";
  openBookmarkSet(ctx, rows, {
    background,
    declined: () => ctx.panel.focus(),
    settled: () => (background ? ctx.panel.clearMarks() : ctx.panel.close()),
  }).catch(panelSetFailed(ctx));
}

/**
 * The bookmarks panel's `w` (behaviour 9): the target picker over the panel, for the set the
 * rows stand for; the new-workspace row is named after the folder that holds them. Esc, and a
 * no to the set's question, give the keys back to the panel with its marks; the set opening
 * closes it.
 */
function choosePanelTarget(ctx: BookmarkContext, guids: string[]) {
  const tree = ctx.panel.tree;
  if (!tree) return;
  const rows = panelSetItems(tree, guids);
  const back = () => ctx.panel.focus();
  chooseSetTarget(
    ctx,
    rows.length,
    panelSetName(tree, guids),
    (to) =>
      openBookmarkSet(ctx, rows, { to, declined: back, settled: () => ctx.panel.close() }).catch(
        panelSetFailed(ctx),
      ),
    back,
  );
}

/** What the bookmark effects run with. */
export function bookmarkContext(s: WindowState) {
  return {
    win: s.win,
    prompt: s.rename,
    panel: s.bookmarks,
    say: (text: string) => s.notice.show(text),
    pickTarget: (
      rows: WorkspaceItem[],
      title: string,
      choose: (id: string) => void,
      back: () => void,
    ) => s.wsPicker.openTarget(rows, title, choose, back),
  };
}

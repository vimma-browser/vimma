/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Workspace operations (docs/specs/m3-workspaces.md, sub-specs 4a, 4b and 5): new, rename, close
// (after a y/N question), moving the current tab (from the picker after a y/N warning) and the
// picker's rows, over the app's WorkspaceStore and the window's WindowWorkspaces. Each operation
// returns the text to show in the notice, or null.

import { refusedScheme } from "../core/pageurl.mjs";
import { workspaceItems } from "../core/picker.mjs";
import { describeAction } from "../core/actions.mjs";
import { TEMPORARY_REFUSALS, temporaryRefusal, temporarySplit } from "../core/tempcontainers.mjs";
import { PaneViews, isSplitLimitRefusal } from "../split/PaneView.mjs";
import {
  closeWorkspaceQuestion,
  deleteBookmarksQuestion,
  moveTabQuestion,
  unnamedWorkspaceName,
} from "../core/workspacedefs.mjs";
import { findWorkspace, workspaceRefFor } from "../core/workspaces.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import {
  isMirrored,
  mirrorWritable,
  moveWorkspaceBookmarks,
  removeWorkspaceFolder,
  renameWorkspaceFolder,
  workspaceFolder,
} from "./bookmark-ops.mjs";
import { BLOCKED_URL_TEXT } from "./tab-ops.mjs";

import type { Action } from "../core/dispatcher.mjs";
import type { WorkspaceItem } from "../core/picker.mjs";
import type { TemporaryPane } from "../core/tempcontainers.mjs";
import type { PaneResult, Tab as PaneTab } from "../split/PaneView.mjs";
import type { WorkspaceRef, Workspaces } from "../core/workspaces.mjs";
import type { WorkspaceDefinition } from "../core/workspacedefs.mjs";

export const NO_WORKSPACES = "no workspaces in this window";

const lazy = {} as Lazy<"PrivateBrowsingUtils">;
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

/**
 * The workspace a new temporary container goes in: the window's active one, or why none may
 * (behaviour 8: not in the private or the agent workspace).
 */
function temporaryWorkspace(win: BrowserWindow): { workspace: string } | { refused: string } {
  const ww = WindowWorkspaces.get(win);
  const refusal = temporaryRefusal({
    privateWindow: lazy.PrivateBrowsingUtils.isWindowPrivate(win),
    agentWorkspace: !!ww?.model && ww.model.active === WorkspaceStore.agent?.id,
  });
  if (refusal) return { refused: TEMPORARY_REFUSALS[refusal] };
  if (!ww?.model) return { refused: NO_WORKSPACES };
  return { workspace: ww.model.active };
}

/**
 * `:tmp [text]` (docs/specs/temporary-containers.md, behaviour 1): a new tab, selected, in a new
 * temporary container of the window's workspace, showing the new-tab page or what was typed
 * (a URL, or words for the default search engine, as `:tabnew` loads them). Refused in the
 * private and the agent workspace (behaviour 8). The container is given explicitly, so neither
 * a routing rule nor the selected tab's container decides it. `:tmp vsplit` / `:tmp split`
 * split the focused pane instead, as `:vsplit` / `:split` do, and `:tmp pane` opens a pane as
 * `ctrl+b enter` does, with the new pane's tab in the new container (behaviour 2, decision 14);
 * a refused split makes no container. Returns why not, or null.
 */
export function openTemporaryTab(win: BrowserWindow, text = ""): string | null {
  const target = temporaryWorkspace(win);
  if ("refused" in target) return target.refused;
  const typed = text.trim();
  const direction = temporarySplit(typed);
  if (direction) return splitTemporary(win, target.workspace, direction, `:tmp ${typed}`);
  if (typed && refusedScheme(typed)) {
    return BLOCKED_URL_TEXT;
  }
  let userContextId: number;
  try {
    userContextId = WorkspaceStore.createTemporary(target.workspace);
  } catch (e) {
    return `:tmp: ${(e as Error).message}`;
  }
  (
    win as unknown as {
      openTrustedLinkIn: (url: string, where: string, params: object) => void;
    }
  ).openTrustedLinkIn(typed || win.BROWSER_NEW_TAB_URL, "tab", {
    userContextId,
    inBackground: false,
    ...(typed ? { allowThirdPartyFixup: true } : {}),
  });
  return null;
}

/**
 * `temporary_pane` (`ctrl+b t`, decision 14 since changed): `ctrl+b enter`'s new pane, along the
 * focused pane's longer side and within `[panes] max`, with its tab in a new temporary container;
 * refused as `:tmp` is, and past the limits as `ctrl+b enter` is. Returns why not, or null.
 */
export function openTemporaryPane(win: BrowserWindow, action: Action): string | null {
  const target = temporaryWorkspace(win);
  if ("refused" in target) return target.refused;
  return splitTemporary(win, target.workspace, "new", describeAction(action));
}

/**
 * `:tmp vsplit` / `:tmp split` (decision 9), `:tmp pane` and `ctrl+b t` (decision 14): the
 * focused pane split right / down, or along its longer side (`new`, as PaneView's `newPane`), the
 * new pane on the new-tab page in a new temporary container of `workspace`, focused, its URL bar
 * ready for an address as after `:vsplit`. The container is made only once the split is allowed.
 * `name` starts a refusal, as the command or action that asked. Returns why not, or null.
 */
function splitTemporary(
  win: BrowserWindow,
  workspace: string,
  direction: TemporaryPane,
  name: string,
): string | null {
  const view = PaneViews.get(win);
  if (!view) return `${name}: no panes in this window`;
  // A new tab has its panel at once (addTab), as PaneView's own new pane does.
  const open = () =>
    win.gBrowser.addTrustedTab(win.BROWSER_NEW_TAB_URL, {
      inBackground: true,
      userContextId: WorkspaceStore.createTemporary(workspace),
    }) as unknown as PaneTab;
  let result: PaneResult;
  try {
    result = direction === "new" ? view.newPane({ open }) : view.split(direction, { open });
  } catch (e) {
    return `${name}: ${(e as Error).message}`;
  }
  if (!result.ok) {
    // It already says what happened; the command's name would only lengthen it (pane-ops).
    return isSplitLimitRefusal(result.reason) ? result.reason : `${name}: ${result.reason}`;
  }
  win.gURLBar?.select();
  return null;
}

/**
 * What the user typed as a workspace: a workspace of exactly that name first (config.toml
 * accepts names of digits), else a number is its place in workspace order, else a name.
 * `model` is the window's.
 */
export function workspaceRef(text: string, model: Workspaces | null | undefined): WorkspaceRef {
  return workspaceRefFor(model, text);
}

const reason = (e: unknown) => (e as Error).message;

/** The definition of the window's active workspace, or of `text`'s. */
function definitionOf(win: BrowserWindow, text?: string) {
  const model = WindowWorkspaces.get(win)?.model;
  if (!model) return { refused: NO_WORKSPACES };
  const id = !text ? model.active : findWorkspace(model, workspaceRefFor(model, text))?.id;
  const def = WorkspaceStore.definitions.workspaces.find((d) => d.id === id);
  return def ? { def } : { refused: `no workspace "${text}"` };
}

/** `prefix+shift+n` / `:wsnew name`: a runtime workspace with its own container, shown at once. */
export function newWorkspace(win: BrowserWindow, name: string): string | null {
  const ww = WindowWorkspaces.get(win);
  if (!ww?.model) return NO_WORKSPACES;
  try {
    // The store tells every window (synchronously), so the model has it before the switch.
    const def = WorkspaceStore.newWorkspace(name);
    return ww.switchTo({ id: def.id });
  } catch (e) {
    return `new workspace: ${reason(e)}`;
  }
}

/** `:wsnew` without a name: the first free `ws-N` (issue #2674), shown at once. */
export function newUnnamedWorkspace(win: BrowserWindow): string | null {
  const names = WorkspaceStore.definitions.workspaces.map((d) => d.name);
  return newWorkspace(win, unnamedWorkspaceName(names));
}

/** The active workspace's name, for `prefix+shift+w` to put on the command line. */
export function activeWorkspaceName(win: BrowserWindow) {
  return definitionOf(win).def?.name ?? null;
}

/**
 * `:wsrename name`: renames the active workspace (and its container), in every window. `say` is
 * the notice, for what the folder's rename says later.
 */
export function renameWorkspace(
  win: BrowserWindow,
  name: string,
  say?: (text: string) => void,
): string | null {
  const { def, refused } = definitionOf(win);
  if (!def) return refused ?? NO_WORKSPACES;
  try {
    WorkspaceStore.renameWorkspace(def.id, name);
  } catch (e) {
    return `rename workspace: ${reason(e)}`;
  }
  // Its bookmarks folder takes the new name; the link is by guid (docs/specs/bookmarks.md).
  // A folder bookmarks.toml mirrors: its table's header is renamed (bookmarks-file Behaviour 10).
  renameWorkspaceFolder(def, name).then(
    (said) => said && say?.(said),
    (e) => console.error("vimma: the workspace's bookmarks folder kept its name", e),
  );
  return null;
}

/**
 * `prefix+shift+d` / `:wsdelete [name]`: asks first (decision 7), through `ask(question, yes)`.
 * On yes, the window leaves the workspace if it shows it, then the store closes it: a runtime
 * one with its container and site data, a config one only its tabs (in every window). A
 * runtime one whose bookmarks folder has items asks next, through `choose`, what becomes of
 * them (docs/specs/bookmarks.md, decision 12): keep the folder (Enter), move them to another
 * workspace, or delete them; Esc or another key closes nothing. `say` is the notice, for a
 * refusal after the answer.
 */
export function closeWorkspace(
  win: BrowserWindow,
  text: string | undefined,
  ask: (question: string, yes: () => void) => void,
  say: (text: string) => void,
  choose?: (question: string, choices: Record<string, () => void>) => void,
): string | null {
  const { def, refused } = definitionOf(win, text);
  if (!def) return refused ?? NO_WORKSPACES;
  // The agent workspace is only emptied, never deleted (docs/specs/vimma-mcp.md, decision 8),
  // and never counts as the workspace left.
  const agent = def.name === WorkspaceStore.agentName;
  const others = WorkspaceStore.definitions.workspaces.filter(
    (d) => d.name !== WorkspaceStore.agentName,
  );
  if (!agent && others.length === 1) return "cannot close the last workspace";
  const tabs = def.userContextId === null ? 0 : countTabs(def.id);
  if (agent && tabs === 0) {
    return `"${def.name}" has no tabs, and stays: it is the agent workspace ([mcp] workspace)`;
  }
  if (def.source === "config" && tabs === 0) {
    return `"${def.name}" has no tabs, and stays: it is in config.toml`;
  }
  // The yes stands for the workspace as asked about, not as it may be by the time of the `y`.
  const asked = { source: def.source, name: def.name, userContextId: def.userContextId };
  /** The yes stands for the workspace as asked about: refuses (and says so) once it changed. */
  const unchanged = () => {
    const now = WorkspaceStore.definitions.workspaces.find((d) => d.id === def.id);
    if (
      now?.source !== asked.source ||
      now.name !== asked.name ||
      now.userContextId !== asked.userContextId
    ) {
      say(`close workspace: "${asked.name}" changed since you were asked; nothing was closed`);
      return null;
    }
    return now;
  };
  const close = () => {
    const ww = WindowWorkspaces.get(win);
    if (ww?.model?.active === def.id) ww.previous();
    return WorkspaceStore.closeWorkspace(def.id, { confirmed: true, asked }).then(
      ({ cleared }) => {
        if (asked.source === "runtime" && !agent && !cleared) {
          say(
            `closed "${asked.name}"; its container is no longer vimma's (renamed in Settings?), ` +
              "so its tabs and site data were kept",
          );
        }
        return true;
      },
      (e) => {
        say(`close workspace: ${reason(e)}`);
        return false;
      },
    );
  };
  ask(closeWorkspaceQuestion(def, tabs, { agent: WorkspaceStore.agentName }), () => {
    const now = unchanged();
    if (!now) return;
    // Its bookmarks stay with it: only a deleted workspace asks about them.
    if (asked.source !== "runtime" || agent || !choose) {
      close();
      return;
    }
    workspaceFolder(now).then(
      (folder) => {
        if (!folder?.count) {
          if (unchanged()) close();
          return;
        }
        // A folder bookmarks.toml mirrors while the file is not written can only be kept
        // (docs/specs/bookmarks-file.md Behaviour 11), so there is nothing to ask; written, its
        // table moves or goes with the answer (Behaviour 10).
        return isMirrored(folder.guid).then(async (fileOwned) => {
          if (!fileOwned || mirrorWritable()) {
            const other = WorkspaceStore.definitions.workspaces.find((d) => d.id !== now.id);
            const into = other ? await workspaceFolder(other) : null;
            const noMove = !!into && !mirrorWritable() && (await isMirrored(into.guid));
            askBookmarks(now, folder, { unchanged, close, say, choose, noMove });
            return;
          }
          if (!unchanged()) return;
          close().then((done) => {
            if (done) say(`closed "${now.name}"; bookmarks.toml keeps its bookmarks`);
          });
        });
      },
      (e) => say(`close workspace: ${reason(e)}`),
    );
  });
  return null;
}

/**
 * The second question of a runtime workspace's delete: its bookmarks folder (decision 12).
 * Each answer stands for the workspace, its folder and the move's target as asked about.
 */
function askBookmarks(
  def: WorkspaceDefinition,
  folder: { guid: string; count: number },
  {
    unchanged,
    close,
    say,
    choose,
    noMove = false,
  }: {
    unchanged: () => WorkspaceDefinition | null;
    close: () => Promise<boolean>;
    say: (text: string) => void;
    noMove?: boolean;
    choose: (question: string, choices: Record<string, () => void>) => void;
  },
) {
  const count = (n: number) => `${n} bookmark${n === 1 ? "" : "s"}`;
  // A destination bookmarks.toml mirrors cannot take them (docs/specs/bookmarks-file.md
  // Behaviour 11): then only k and d are offered.
  const to = noMove
    ? null
    : (WorkspaceStore.definitions.workspaces.find((d) => d.id !== def.id) ?? null);
  /** `act` is what is done with the folder, said after. */
  const answer = (act: (guid: string) => Promise<string>) => () => {
    if (!unchanged()) return;
    workspaceFolder(def)
      .then(async (now) => {
        if (now?.guid !== folder.guid) {
          say(`close workspace: the bookmarks of "${def.name}" changed; nothing was closed`);
          return;
        }
        // The workspace first: its bookmarks change only once it is closed.
        if (!(await close())) return;
        say(await act(folder.guid));
      })
      .catch((e) => say(`close workspace: ${reason(e)}`));
  };
  const keep = answer(
    async () => `closed "${def.name}"; its bookmarks folder stays in the toolbar`,
  );
  const choices: Record<string, () => void> = {
    k: keep,
    Enter: keep,
    d: answer(async (guid) => {
      const refused = await removeWorkspaceFolder(guid);
      if (refused) return `closed "${def.name}"; ${refused}`;
      return `closed "${def.name}" and deleted its ${count(folder.count)}`;
    }),
  };
  if (to) {
    const name = to.name;
    const move = answer(async (guid) => {
      const moved = await moveWorkspaceBookmarks(guid, to.id);
      return `closed "${def.name}"; moved its ${count(moved)} to "${name}"`;
    });
    choices.m = () => {
      if (!WorkspaceStore.definitions.workspaces.some((d) => d.id === to.id && d.name === name)) {
        say(`close workspace: "${name}" changed since you were asked; nothing was closed`);
        return;
      }
      move();
    };
  }
  choose(deleteBookmarksQuestion(def.name, folder.count, to?.name ?? null), choices);
}

/**
 * Tabs in workspace `id`'s containers, in every browser window: its own, and for the agent
 * workspace its conversations' (docs/specs/agent-chat-v2.md V22).
 */
function countTabs(id: string) {
  let n = 0;
  for (const w of Services.wm.getEnumerator("navigator:browser")) {
    const tabs = (w.gBrowser?.tabs ?? []) as { userContextId: number; closing?: boolean }[];
    n += tabs.filter(
      (t) => !t.closing && WorkspaceStore.workspaceOfContainer(t.userContextId)?.id === id,
    ).length;
  }
  return n;
}

/**
 * `:wsmove name|number`: the selected tab to that workspace (decision 6), reopened there. Into
 * the agent workspace it asks first, through `ask` (docs/specs/vimma-mcp.md, decision 11):
 * agents can read it there. `say` is the notice, after the answer, and for a move done at once.
 * Returns why not, or null; without `say`, what happened too.
 */
export function moveTabToWorkspace(
  win: BrowserWindow,
  text: string,
  ask?: (question: string, yes: () => void) => void,
  say?: (text: string) => void,
): string | null {
  const ww = WindowWorkspaces.get(win);
  if (!ww?.model) return NO_WORKSPACES;
  const ref = workspaceRef(text, ww.model);
  const target = findWorkspace(ww.model, ref);
  if (target && ask && say && target.id === WorkspaceStore.agent?.id) {
    const refused = moveTabFromPicker(win, target.id, ask, say);
    return refused;
  }
  const to = target?.name;
  const tab = win.gBrowser.selectedTab;
  const refused = ww.moveTab(tab, ref);
  if (refused) return refused;
  const moved = `moved to "${to}": reopened there, without its back/forward history`;
  if (!say) return moved;
  say(moved);
  return null;
}

/** The window's workspace names in workspace order, for Tab after `:ws`, `:wd` and `:wsmove`. */
export function workspaceNames(win: BrowserWindow): string[] {
  return WindowWorkspaces.get(win)?.model?.workspaces.map((w) => w.name) ?? [];
}

/** The `prefix+w` picker's rows: the window's workspaces, with their tab counts. */
export function workspacePickerItems(win: BrowserWindow): WorkspaceItem[] {
  const ww = WindowWorkspaces.get(win);
  const model = ww?.model;
  if (!ww || !model) return [];
  return workspaceItems(
    model,
    (id) => {
      const tab = ww.tabOf(id);
      return !!tab && ww.isForeign(tab);
    },
    WorkspaceStore.agent?.id ?? null,
    // docs/specs/temporary-containers.md behaviour 4: `2 temporary` in the row's count.
    (id) => {
      const tab = ww.tabOf(id);
      return !!tab && ww.isTemporary(tab);
    },
  );
}

/**
 * `m` in the workspace picker: moves the selected tab to workspace `id` once the user has
 * answered y to the warning that its history stays behind (decision 6). The yes stands for this
 * tab and the workspace as asked about: a tab no longer selected, or a workspace renamed or gone
 * by the time of the `y`, moves nothing. `say` is the notice, after the answer; `row` is a
 * side-panel row's tab (`m` there) instead of the selected one, which need not stay selected until
 * the answer, only open. Returns why not, before asking.
 */
export function moveTabFromPicker(
  win: BrowserWindow,
  id: string,
  ask: (question: string, yes: () => void) => void,
  say: (text: string) => void,
  row?: MozTabbrowserTab,
): string | null {
  const ww = WindowWorkspaces.get(win);
  const model = ww?.model;
  if (!ww || !model) return NO_WORKSPACES;
  const target = model.workspaces.find((w) => w.id === id);
  if (!target) return "that workspace is gone";
  const gBrowser = win.gBrowser;
  const tab = row ?? gBrowser.selectedTab;
  // Before the question: the move would be refused after the yes (temporary-containers 4).
  if (ww.isTemporary(tab)) return TEMPORARY_REFUSALS["move-temporary"];
  if (target.tabs.includes(ww.idOf(tab)) && !ww.isForeign(tab)) {
    return `already in "${target.name}"`;
  }
  const name = target.name;
  ask(moveTabQuestion(name, { agent: WorkspaceStore.agentName }), () => {
    const now = ww.model?.workspaces.find((w) => w.id === id);
    const moved = !tab.isConnected || (!row && gBrowser.selectedTab !== tab);
    if (now?.name !== name || moved) {
      say(`move: the tab or "${name}" changed since you were asked; nothing was moved`);
      return;
    }
    say(ww.moveTab(tab, { id }) ?? `moved to "${name}": reopened there, without its history`);
  });
  return null;
}

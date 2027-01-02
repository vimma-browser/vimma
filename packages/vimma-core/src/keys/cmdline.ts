/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The `:` command line: parsing, completion and history. See docs/specs/m1-core-logic.md
 * § Command line.
 */
import { ACTIONS, closest, resolveActionName } from "./actions.ts";
import { scoreField } from "../ui/picker.ts";
import { LAYOUTS } from "../panes/layouts.ts";
import { TEMPORARY_SPLIT_WORDS } from "../workspaces/tempcontainers.ts";
import { parseDrop } from "../ui/drop.ts";
import { STATUSBAR_SHOW_SETTINGS } from "../config/defaults.ts";

import type { Action } from "./dispatcher.ts";
import type { BookmarksToolbarSetting } from "../ui/bookmarks-toolbar.ts";
import type { StatusbarShowSetting } from "../config/defaults.ts";
import type { TabMove } from "../workspaces/tabs.ts";

export interface CommandDef {
  name: string;
  aliases: readonly string[];
  argument: "none" | "optional" | "required";
  /** the action id, run without text (or with it, absent textAction) */
  action: string;
  /** the action id when text is given, if it differs */
  textAction?: string;
  /** fixed text the action always runs with (`:about`) */
  text?: string;
  /** its name and aliases run only typed in full, never abbreviated */
  exact?: boolean;
  /** its text as typed, quotes kept: the command splits it into arguments itself */
  raw?: boolean;
  /**
   * Its textAction is a feature of its own (`:help <words>`): while that action is hidden, the
   * command stays and takes no argument, where every other command with a hidden action is gone.
   */
  textFeature?: boolean;
  /**
   * It may open a prompt, picker or question after its runner has returned, so a chain ends at
   * it (docs/specs/command-chains.md decision 15): always, or only with a bookmark's title.
   */
  endsChain?: "always" | "title";
  description: string;
}
export interface CommandError {
  code: string;
  message: string;
  suggestions: readonly string[];
}
export type CommandResult =
  | { kind: "run"; command: string; action: Action; text?: string }
  | { kind: "user"; command: string; line: string }
  | { kind: "empty" }
  | { kind: "error"; error: CommandError };
/** One command of a chain, ready to run. */
export type ChainStep = Extract<CommandResult, { kind: "run" }>;
/**
 * `[commands]` of config.toml: a name and the line it runs (docs/specs/command-chains.md
 * behaviour 13). The host passes them in from its keymap; core keeps no config of its own.
 */
export type UserCommands = Readonly<Record<string, string>>;
/** A whole line: every step parsed, or the first error (docs/specs/command-chains.md). */
export type ChainResult =
  | { kind: "run"; steps: readonly ChainStep[] }
  | { kind: "empty" }
  | { kind: "error"; error: CommandError };
/**
 * `value` replaces the whole line; `label`, if any, is what the list shows (an argument's text
 * without its command).
 */
export interface Candidate {
  value: string;
  kind: "command" | "action" | "argument";
  description: string;
  label?: string;
}
export interface AliasCompletion {
  name: string;
  description: string;
}
/** A tab `:tab ` lists: the name its tab line shows, and the page's own title. */
export interface TabCompletion {
  name: string;
  title: string;
}
/**
 * What arguments complete to: names by `ARGUMENT_KINDS` key, `search`, the `@aliases` `:open`
 * completes, as AliasCompletion, `tab`, the workspace's tabs, as TabCompletion, and `guide`, the
 * guide's sections that match the words typed, as GuideCompletion.
 */
export type CompletionArgs = Readonly<
  Record<
    string,
    | readonly string[]
    | readonly AliasCompletion[]
    | readonly TabCompletion[]
    | readonly GuideCompletion[]
  >
>;
export interface History {
  /** oldest first */
  entries: readonly string[];
  limit: number;
  /** the recalled entry, null when not browsing */
  index: number | null;
  /** the line as typed before the first Up */
  draft: string;
}

interface CommandExtra {
  aliases?: string[];
  textAction?: string;
  text?: string;
  exact?: boolean;
  raw?: boolean;
  textFeature?: boolean;
  endsChain?: CommandDef["endsChain"];
}

const cmd = (
  name: string,
  argument: CommandDef["argument"],
  action: string,
  description: string,
  { aliases = [], textAction, text, exact, raw, textFeature, endsChain }: CommandExtra = {},
): CommandDef =>
  Object.freeze({
    name,
    aliases: Object.freeze(aliases),
    argument,
    action,
    ...(textAction ? { textAction } : {}),
    ...(text ? { text } : {}),
    ...(exact ? { exact } : {}),
    ...(raw ? { raw } : {}),
    ...(textFeature ? { textFeature } : {}),
    ...(endsChain ? { endsChain } : {}),
    description,
  });

/**
 * The Vim-style commands (docs/guide.md, "The command line"; spec m1-cmdline). Any action name is
 * a command too. `endsChain` marks a command that may ask after its runner has returned
 * (command-chains decision 15): `:restart` after the AppImage check; `:bookmark`,
 * `:bookmarkopen`, `:bookmarktab`, `:bookmarkfolder`, `:bookmarkfoldertabs` and `:drop` with a
 * title once the bookmarks have loaded; `:addon`, `:addoncommands` and `:login` once the add-ons
 * have answered; `:api` and `:agent` after a download, a plan or the agent's restore; `:bookmarks export!` after reading the file;
 * `:firefox`, whose command may open a Firefox dialog (print, save) a moment later.
 */
export const COMMANDS: readonly CommandDef[] = Object.freeze([
  cmd("open", "required", "page.open", "Open a URL in this tab"),
  cmd("tabnew", "optional", "tab.new", "New tab, optionally opening a URL"),
  cmd("tabrename", "optional", "tab.rename", "Rename tab (without a name: prompt)"),
  // Issue #1302: `{N}gt` as a command, Vim's `:tabnext N` its alias. Only in full, so `:tabn`
  // stays `:tabnew` and `:ta` stays ambiguous, as they were before `:tab` came.
  cmd("tab", "optional", "tab.next", "Go to tab N of this workspace, $ the last (alone: next)", {
    aliases: ["tabnext"],
    exact: true,
  }),
  // Issue #2356: Vim's `:tabmove`; `:tabm` reaches it, as nothing else starts so.
  cmd(
    "tabmove",
    "optional",
    "tab.move_to",
    "Move the tab to place N of this workspace ($, +N, -N)",
  ),
  // Issue #2842: named as `:tabnew` and `:tabmove`; `:tabd` reaches it, as nothing else starts so.
  cmd(
    "tabduplicate",
    "none",
    "tab.duplicate",
    "Open the tab again right after it, with its history",
  ),
  // docs/specs/drop.md: Vim's `:drop`; two arguments, so the quotes are its own to read.
  cmd("drop", "required", "tab.drop", "Go to the tab showing a URL, or open it (pattern [url])", {
    raw: true,
    endsChain: "title",
  }),
  cmd("q", "none", "pane.close", "Take the pane out of the split (the last pane closes the tab)", {
    aliases: ["quit"],
  }),
  cmd("vsplit", "none", "pane.split_vertical", "Split right", { aliases: ["vs"] }),
  cmd("split", "none", "pane.split_horizontal", "Split down", { aliases: ["sp"] }),
  // docs/specs/tiling-layouts.md: without a name the next preset, as ctrl+b space.
  cmd("layout", "optional", "pane.next_layout", "Next layout, or the named one (Tab completes)", {
    textAction: "pane.select_layout",
  }),
  // `wsn`, as Vim's `:wsn[ext]`: the prefix was unique before `wsnew` came. The short aliases
  // follow Vim's buffer commands (`:b`, `:bn`, `:bp`, `:bd`, `:badd`, `:ls`; m3-workspaces).
  cmd("wsnext", "none", "workspace.next", "Next workspace", { aliases: ["wsn", "wn"] }),
  cmd("wsprev", "none", "workspace.previous", "Previous workspace", { aliases: ["wp"] }),
  cmd(
    "workspace",
    "optional",
    "workspace.picker",
    "Switch workspace by name or number, # the previous one (without: picker)",
    { aliases: ["ws"], textAction: "workspace.switch" },
  ),
  cmd("workspaces", "none", "workspace.picker", "Workspace picker (as :ls lists buffers)"),
  // m3-workspaces 4a/4b. Without text, rename / move ask on the command line; new names the
  // workspace itself, ws-1, ws-2, … (issue #2674), so Enter on the key's `wsnew ` is enough.
  cmd("wsnew", "optional", "workspace.new_unnamed", "New workspace (and switch to it)", {
    aliases: ["wa"],
    textAction: "workspace.new",
  }),
  cmd("wsrename", "optional", "workspace.rename", "Rename this workspace"),
  cmd("wsdelete", "optional", "workspace.close", "Close this (or the named) workspace; asks", {
    aliases: ["wd"],
  }),
  cmd("wsmove", "optional", "workspace.move_tab", "Move the tab to a workspace (name or number)"),
  // workspace-routing: without text, the rules (about:vimma); `add [workspace]`, `move`.
  cmd("route", "optional", "workspace.route", "Routing rules (add [workspace] | move)"),
  // docs/specs/private-workspace.md: toggles; `:private close` closes it (asks y/N).
  cmd("private", "optional", "workspace.private", "Private workspace; again goes back (close)", {
    aliases: ["priv"],
  }),
  // docs/specs/temporary-containers.md behaviour 1: with text, that page in it.
  cmd("tmp", "optional", "workspace.temporary_tab", "New tab in a new temporary container", {
    aliases: ["temporary"],
  }),
  // docs/specs/firefox-keys.md decision 5: any command or key of the window, by its id.
  cmd(
    "firefox",
    "required",
    "firefox.command",
    "Run a Firefox command or key by id (Tab completes)",
    { endsChain: "always" },
  ),
  // docs/specs/tab-sleep.md Behaviour 9-11: this workspace, `all` of them, or tab N.
  cmd(
    "sleep",
    "optional",
    "tab.sleep",
    "Put this workspace's tabs to sleep (all: every one; N: tab N)",
  ),
  // Issue #2357: `:sleep`'s counterpart, with its forms.
  cmd(
    "wake",
    "optional",
    "tab.wake",
    "Load this workspace's sleeping tabs (all: every one; N: tab N)",
  ),
  cmd("ls", "none", "goto.picker", "Tab search: every tab, every window, recently closed"),
  // docs/specs/tab-search.md decision 2: the same picker, the text as its query.
  cmd("tabsearch", "optional", "goto.picker", "Tab search, with the text as its query", {
    aliases: ["ts", "b"],
  }),
  // docs/specs/live-grep.md decision 2: with text opens with that query; alone resumes.
  cmd("grep", "optional", "grep.resume", "Live grep (with text: that query; alone: the last)", {
    textAction: "grep.open",
  }),
  cmd("sidebar", "none", "sidebar.toggle", "Open / close the side panel"),
  // docs/specs/tab-line.md decision 6: shows the line where it is not drawn, else hides it.
  cmd("tabline", "none", "tabline.toggle", "Show / hide the tab line"),
  // docs/specs/toolbar-toggle.md decision 2: show / hide set a known state (vimma-ctl).
  cmd("toolbar", "optional", "toolbar.toggle", "Show / hide the toolbar (show | hide)"),
  // docs/specs/statusbar-hide.md behaviour 8: always / auto set a known state.
  cmd("statusbar", "optional", "statusbar.toggle", "Show / hide the status bar (always | auto)"),
  // docs/specs/bookmarks.md: with a path, files the page without the prompt.
  cmd("bookmark", "optional", "bookmark.add", "Bookmark this page (optionally folders/title)", {
    endsChain: "always",
  }),
  // docs/specs/bookmarks-file.md Behaviour 17, 19: `export`, `export!`, `forget` while it is on.
  cmd("bookmarks", "optional", "bookmarks.toggle", "Open / close the bookmarks panel", {
    endsChain: "always",
  }),
  // docs/specs/bookmark-open.md: one exact title opens; otherwise a picker with the text typed.
  // No short alias: `:bo` stays `:bookmark`, which it has abbreviated since that came.
  cmd("bookmarkopen", "optional", "bookmark.open", "Open a bookmark by title (without: picker)", {
    endsChain: "always",
  }),
  cmd("bookmarktab", "optional", "bookmark.open_tab", "Open a bookmark by title in a new tab", {
    endsChain: "always",
  }),
  // docs/specs/bookmark-folder-open.md behaviour 1: the picker over one folder, named exactly.
  cmd("bookmarkfolder", "optional", "bookmark.open_folder", "Pick from one bookmark folder", {
    endsChain: "always",
  }),
  // docs/specs/bookmark-folder-open.md behaviour 11: the whole folder, without the view.
  cmd(
    "bookmarkfoldertabs",
    "optional",
    "bookmark.open_folder_tabs",
    "Open every bookmark of a folder as tabs",
    { endsChain: "always" },
  ),
  // docs/specs/bookmarks-toolbar-hidden.md decision 5: Firefox's toggle; a word sets a state.
  cmd(
    "bookmarkstoolbar",
    "optional",
    "browser.bookmarks_toolbar",
    "Firefox's Bookmarks Toolbar (show | hide | newtab)",
  ),
  cmd("map", "none", "help.show", "Show all bindings"),
  // docs/specs/agent-help.md behaviours 3 to 5: alone the key list; with words, or as `:guide`,
  // the guide's section that matches them, and `:guide` alone its contents (decision 24).
  cmd("help", "optional", "help.show", "Show all bindings", {
    aliases: ["h"],
    textAction: "help.guide",
    textFeature: true,
  }),
  cmd("guide", "optional", "help.guide", "The guide: its contents, or the section that matches"),
  // Issue #1686: as Vim's `:messages`, the notices that went by.
  cmd("messages", "none", "notice.messages", "The window's last notices, with their time", {
    aliases: ["mes"],
  }),
  // m5-config-load: with a path, that file replaces the config in force (all or nothing).
  cmd("source", "optional", "config.reload", "Reload config (or load the given file)"),
  // docs/specs/local-text-files.md behaviour 11: a local file of any kind as text; alone, `gf`.
  cmd(
    "viewsource",
    "optional",
    "page.view_source",
    "View a local file's source (alone: the page's)",
    {
      textAction: "file.view_source",
    },
  ),
  cmd("setup", "none", "setup.open", "Set up add-ons and the search engine again"),
  cmd("config", "none", "config.edit", "Open config.toml in a tab (created if missing)"),
  // docs/specs/theme-appearance.md: without a word, the other of dark and light.
  cmd("theme", "optional", "theme.appearance", "Built-in theme: dark, light or system (Tab)"),
  // about:vimma (m5-about-vimma): a fixed URL for tab.new, so no new action or host runner.
  cmd("about", "none", "tab.new", "Open about:vimma (diagnostics)", {
    aliases: ["vimma"],
    text: "about:vimma",
  }),
  // docs/specs/m6a-updater.md: checks now; an update opens about:vimma's steps.
  cmd("update", "none", "app.update_check", "Check for a newer Vimma and how to update"),
  cmd("restart", "none", "app.restart", "Restart Vimma (tabs come back); applies an update", {
    endsChain: "always",
  }),
  // docs/specs/whats-new.md behaviour 4: about:vimma-whatsnew, never in the agent workspace.
  cmd("whatsnew", "none", "app.whats_new", "What changed since the version you last ran"),
  // docs/specs/tutor.md behaviour 1: about:vimma-tutor at lesson N, or after the last one done.
  cmd("tutor", "optional", "app.tutor", "The tutorial: learn the keys (or open lesson N)", {
    aliases: ["tutorial"],
  }),
  // Issue #2533: GitHub's forms and the version. `:feature` only in full, so `:f` stays `:firefox`.
  cmd("bug", "none", "app.report_bug", "Report a bug: opens the form, copies a redacted report"),
  cmd("feature", "none", "app.request_feature", "Request a feature: opens the form on GitHub", {
    exact: true,
  }),
  cmd("version", "none", "app.version", "Vimma's and Firefox's versions (enter copies them)"),
  // docs/specs/addon-manager.md. Without a name, :addon asks on the command line.
  cmd("addons", "none", "addons.picker", "Add-on picker"),
  cmd("addon", "optional", "addons.popup", "Open an add-on's popup (Tab completes names)", {
    endsChain: "always",
  }),
  // docs/specs/keyboard-logins.md behaviours 1 and 11.
  cmd("login", "none", "login.fill", "Fill the login form from your password manager", {
    endsChain: "always",
  }),
  cmd("addoncommands", "none", "addons.commands", "Picker of every add-on's commands", {
    endsChain: "always",
  }),
  // m1-cmdline (Since changed): Firefox's Settings, or one pane (SETTINGS_PANES).
  cmd("settings", "optional", "browser.settings", "Firefox Settings, or a pane (Tab completes)", {
    aliases: ["preferences", "prefs"],
  }),
  cmd("site", "none", "site.permissions", "Site permissions of this page: allow, block, reset", {
    aliases: ["permissions"],
  }),
  // docs/specs/site-unbind-command.md: keys the page gets on this site, until restart or saved.
  cmd("siteunbind", "optional", "site.unbind", "Give keys to this site's page (--save keeps them)"),
  cmd("sitebind", "required", "site.bind", "Give keys back to Vimma on this site (--delete)"),
  // docs/specs/popup-blocked.md
  cmd("popups", "none", "popups.picker", "Blocked pop-ups picker"),
  // docs/specs/downloads.md decision 2.
  cmd("downloads", "none", "downloads.picker", "Downloads picker"),
  // docs/specs/download-notifications.md decision 9.
  cmd("downloadopen", "none", "downloads.open_last", "Open the last finished download"),
  cmd("downloadshow", "none", "downloads.show_last", "Show the last finished download's folder"),
  // docs/specs/pdf-mode.md decision 21: zathura's r, d and F5, whose keys stay Vimma's.
  cmd("rotate", "none", "pdf.rotate", "PDF viewer: rotate the pages 90 degrees clockwise"),
  cmd("dual", "none", "pdf.dual_page", "PDF viewer: two pages side by side, or one"),
  cmd("present", "none", "pdf.presentation", "PDF viewer: presentation mode, or leave it"),
  // docs/specs/vimma-mcp.md: AI agents and the agent workspace (on, off, revoke, forget);
  // log: docs/specs/mcp-drive.md D14.
  cmd(
    "mcp",
    "optional",
    "mcp.command",
    "Agents (MCP): on, off, revoke, forget, log, sites; without: the status",
  ),
  // docs/specs/vimma-mcp.md decision 29 D: full control (vimma.control.enabled) for a while.
  cmd(
    "control",
    "optional",
    "control.command",
    "Full control: on <minutes>, off; without: the status",
  ),
  // docs/specs/agent-apis.md behaviour 26: the services in about:vimma, or one refreshed.
  cmd(
    "api",
    "optional",
    "api.command",
    "APIs for agents: the list; refresh, token, remove or restore <name>",
    { endsChain: "always" },
  ),
  // docs/specs/builtin-agent.md Behaviour 14: without a word, the window.
  cmd(
    "agent",
    "optional",
    "agent.command",
    "Built-in agent: its window; stop, new, model, list, clear, give, forget all",
    { endsChain: "always" },
  ),
]);

/**
 * Action ids the commands use that actions.ts does not define yet. The host spec adds them
 * (with `npm run gen-docs`) and empties this list.
 */
export const PENDING_ACTIONS = Object.freeze<string[]>([]);

/** `:toolbar`'s words, in completion order. */
const TOOLBAR_WORDS = Object.freeze<["show", "hide"]>(["show", "hide"]);

/**
 * `:toolbar [show|hide]` (docs/specs/toolbar-toggle.md decision 2): toggle without a word.
 */
export function parseToolbarCommand(
  text: string | undefined,
): { kind: "toggle" | "show" | "hide" } | { kind: "refuse"; text: string } {
  const word = (text ?? "").trim().toLowerCase();
  if (!word) return { kind: "toggle" };
  if (word === "show" || word === "hide") return { kind: word };
  const near = closest(word, [...TOOLBAR_WORDS]);
  const refusal = ':toolbar takes "show", "hide" or nothing';
  return { kind: "refuse", text: near ? `${refusal}: did you mean "${near}"?` : refusal };
}

/**
 * `:statusbar [always|auto]` (docs/specs/statusbar-hide.md behaviour 8): switches between the
 * two without a word; a word sets `[statusbar] show`'s value until a restart or a changed line.
 */
export function parseStatusbarCommand(
  text: string | undefined,
):
  | { kind: "toggle" }
  | { kind: "set"; setting: StatusbarShowSetting }
  | { kind: "refuse"; text: string } {
  const word = (text ?? "").trim().toLowerCase();
  if (!word) return { kind: "toggle" };
  if ((STATUSBAR_SHOW_SETTINGS as readonly string[]).includes(word)) {
    return { kind: "set", setting: word as StatusbarShowSetting };
  }
  const near = closest(word, [...STATUSBAR_SHOW_SETTINGS]);
  const refusal = ':statusbar takes "always", "auto" or nothing';
  return { kind: "refuse", text: near ? `${refusal}: did you mean "${near}"?` : refusal };
}

/**
 * `:settings`' panes, in completion order: the ones a keyboard user goes to most (the start
 * page, search engines, privacy, sync). Each is about:preferences' own `#pane` name.
 */
const SETTINGS_PANES = Object.freeze<["home", "search", "privacy", "sync"]>([
  "home",
  "search",
  "privacy",
  "sync",
]);

/**
 * `:settings [pane]`: about:preferences, or the pane's `#pane` URL.
 */
export function parseSettingsCommand(
  text: string | undefined,
): { kind: "open"; url: string } | { kind: "refuse"; text: string } {
  const word = (text ?? "").trim().toLowerCase();
  if (!word) return { kind: "open", url: "about:preferences" };
  if ((SETTINGS_PANES as readonly string[]).includes(word)) {
    return { kind: "open", url: `about:preferences#${word}` };
  }
  const near = closest(word, [...SETTINGS_PANES]);
  const refusal = `:settings takes ${SETTINGS_PANES.join(", ")} or nothing`;
  return { kind: "refuse", text: near ? `${refusal}: did you mean "${near}"?` : refusal };
}

interface BookmarksToolbarWords {
  show: "shown";
  hide: "hidden";
  newtab: "newtab";
}

/** `:bookmarkstoolbar`'s words, in completion order, and the `[ui]` word each sets. */
const BOOKMARKS_TOOLBAR_WORDS = Object.freeze<BookmarksToolbarWords>({
  show: "shown",
  hide: "hidden",
  newtab: "newtab",
});

/**
 * `:bookmarkstoolbar [show|hide|newtab]` (docs/specs/bookmarks-toolbar-hidden.md decision 5):
 * Firefox's own toggle without a word.
 */
export function parseBookmarksToolbarCommand(
  text: string | undefined,
):
  | { kind: "toggle" }
  | { kind: "set"; setting: BookmarksToolbarSetting }
  | { kind: "refuse"; text: string } {
  const word = (text ?? "").trim().toLowerCase();
  if (!word) return { kind: "toggle" };
  if (Object.hasOwn(BOOKMARKS_TOOLBAR_WORDS, word)) {
    return {
      kind: "set",
      setting: BOOKMARKS_TOOLBAR_WORDS[word as keyof typeof BOOKMARKS_TOOLBAR_WORDS],
    };
  }
  const near = closest(word, Object.keys(BOOKMARKS_TOOLBAR_WORDS));
  const refusal = ':bookmarkstoolbar takes "show", "hide", "newtab" or nothing';
  return { kind: "refuse", text: near ? `${refusal}: did you mean "${near}"?` : refusal };
}

/** The one argument `:tab` refuses with, whatever was typed. */
const TAB_REFUSAL = ":tab takes a tab number (1, 2, …) or $";

/**
 * `:tab [N|$]`: tab N of the workspace as `{N}gt` runs it, the last tab as `select_last_tab`,
 * the next tab without a number. The typed text goes along, so the host can say when there is
 * no tab N (`noTabText`), which `{N}gt` leaves unsaid as Vim does.
 * @param text  the argument, trimmed
 */
function tabCommand(text: string): CommandResult {
  if (!text) return runResult("tab", { id: "tab.next" });
  if (text === "$") return runResult("tab", { id: "tab.goto_last" }, text);
  // Six digits at most, as `:{n}`: a longer number is no tab count anyone has.
  if (/^[1-9]\d{0,5}$/.test(text))
    return runResult("tab", { id: "tab.next", count: Number(text) }, text);
  return fail("invalid-argument", TAB_REFUSAL);
}

/** What `:tabmove` says to an argument it does not take. */
export const TABMOVE_REFUSAL = ":tabmove takes a tab number (1, 2, …), +N, -N or $";

/**
 * `:tabmove`'s argument (issue #2356), or null for one it does not take: nothing and `$` move
 * the tab last, a number to that place (`0` the first, as in Vim), `+N` and `-N` along.
 * @param text  the argument, trimmed
 */
export function parseTabMove(text: string): TabMove | null {
  if (!text || text === "$") return { last: true };
  // Six digits at most, as `:tab N`.
  const m = /^([+-]?)(\d{1,6})$/.exec(text);
  if (!m) return null;
  const n = Number(m[2]);
  if (!m[1]) return { to: n };
  return { by: m[1] === "-" ? -n : n };
}

/**
 * `:tabmove [N|+N|-N|$]`: the text goes along as typed, for the host to read with parseTabMove.
 * @param text  the argument, trimmed
 */
function tabmoveCommand(text: string): CommandResult {
  if (!parseTabMove(text)) return fail("invalid-argument", TABMOVE_REFUSAL);
  return runResult("tabmove", { id: "tab.move_to" }, text || undefined);
}

/**
 * `:sleep [all|N]` (docs/specs/tab-sleep.md Behaviour 9-11) and `:wake [all|N]` (issue #2357):
 * the workspace's tabs, every workspace's with `all`, or tab N as `{N}gt` numbers it, which goes
 * along as typed for the host's "no tab N".
 * @param name  the command, sleep or wake
 * @param text  the argument, trimmed
 */
function scopeCommand(name: "sleep" | "wake", text: string): CommandResult {
  const id = `tab.${name}`;
  if (!text) return runResult(name, { id });
  if (text.toLowerCase() === "all") return runResult(name, { id }, "all");
  if (/^[1-9]\d{0,5}$/.test(text)) return runResult(name, { id, count: Number(text) }, text);
  return fail("invalid-argument", `:${name} takes all or a tab number (1, 2, …)`);
}

/**
 * What `:tab N` says when the workspace has fewer than N tabs.
 * @param typed  N as typed
 * @param length  the workspace's tabs
 */
export const noTabText = (typed: string, length: number) =>
  `no tab ${typed} (this workspace has ${length})`;

const byWord = new Map<string, CommandDef>();
for (const c of COMMANDS) for (const w of [c.name, ...c.aliases]) byWord.set(w, c);

/** The command a word names, by its name or one of its aliases. */
export function commandNamed(word: string): CommandDef | undefined {
  return byWord.get(word);
}

/** Config names of actions, once each (aliases are left out of completion). */
const ACTION_NAMES = [...new Set(ACTIONS.map((a) => a.name))];

/**
 * The action ids a word runs as a command (and its text action), or as an action's name. A word
 * can be both: `:downloads` is the downloads picker's command and the Library action's name.
 */
function wordIds(word: string, kind: "command" | "action"): string[] {
  if (kind === "action") {
    // Stryker disable next-line OptionalChaining: every ACTION_NAMES entry resolves
    const id = ACTION_NAMES.includes(word) ? resolveActionName(word)?.id : undefined;
    return id ? [id] : [];
  }
  const c = byWord.get(word);
  return c ? hiddenIds(c) : [];
}

/** The action ids that hide `c` when one is hidden: both, or its own alone for a textFeature. */
const hiddenIds = (c: CommandDef) => (c.textFeature ? [c.action] : idsOf(c));

/** Whether `c` runs text with an action that is hidden now, and so takes no argument. */
const textHidden = (c: CommandDef, hidden: readonly string[]) =>
  !!c.textFeature && !!c.textAction && hidden.includes(c.textAction);

function idsOf(c: CommandDef) {
  return c.textAction ? [c.action, c.textAction] : [c.action];
}

/**
 * Whether `word`, as a command or as an action's name (`kind`), runs one of the `hidden`
 * action ids: an unfinished feature's, while its pref is off (CONTRIBUTING.md, "Unfinished
 * features": no command of it shows). Without a kind, whether every meaning of it is hidden.
 */
const isHidden = (
  word: string,
  hidden: readonly string[],
  kind?: "command" | "action",
): boolean => {
  if (!hidden.length) return false;
  if (!kind) {
    const kinds = (["command", "action"] satisfies ("command" | "action")[]).filter(
      (k) => wordIds(word, k).length > 0,
    );
    return kinds.length > 0 && kinds.every((k) => isHidden(word, hidden, k));
  }
  return wordIds(word, kind).some((id) => hidden.includes(id));
};

/**
 * A free-text argument: the rest of the line, trimmed, unquoted only when one pair of quotes
 * wraps all of it (`"my  tab"`), so apostrophes inside text (`Juuso's tab`) stay as typed.
 */
function unwrap(raw: string) {
  const q = raw[0];
  if (raw.length >= 2 && (q === '"' || q === "'") && raw.endsWith(q)) {
    const inner = raw.slice(1, -1);
    if (!inner.includes(q)) return inner;
  }
  return raw;
}

const fail = (code: string, message: string, suggestions: string[] = []): CommandResult =>
  Object.freeze({
    kind: "error",
    error: Object.freeze({ code, message, suggestions: Object.freeze(suggestions) }),
  });

const runResult = (command: string, action: Action, text?: string): CommandResult =>
  Object.freeze({
    kind: "run",
    command,
    action: Object.freeze(action),
    ...(text ? { text } : {}),
  });

/** The action `:{n}` runs, with n as its count. */
const PAGE_ACTION = "pdf.first_page";

/** Every word a user can type, for suggestions. */
const ALL_WORDS = [...byWord.keys(), ...ACTION_NAMES];
/**
 * A word more than twice the longest is further from every word than `closest` allows, so it
 * is not compared: the edit distance is quadratic, and a pasted megabyte froze the window.
 */
const MAX_SUGGEST = 2 * Math.max(...ALL_WORDS.map((w) => w.length));

/**
 * Commands whose name or alias starts with `word`, once each.
 */
const commandsWithPrefix = (word: string, hidden: readonly string[] = []) => [
  ...new Set(
    [...byWord]
      .filter(
        ([w, c]) =>
          w.startsWith(word) && !c.exact && !hiddenIds(c).some((id) => hidden.includes(id)),
      )
      .map(([, c]) => c),
  ),
];

/**
/**
 * parseCommandLine's options: `hidden`, action ids whose commands and names do not exist now (an
 * unfinished feature's, while its pref is off).
 */
interface ParseOptions {
  hidden?: readonly string[];
  /** `[commands]`: names that run a chain (docs/specs/command-chains.md behaviour 13) */
  commands?: UserCommands;
}

/** A `[commands]` name (docs/specs/command-chains.md behaviour 14). */
export const USER_COMMAND_NAME = /^[a-z][a-z0-9_]{0,31}$/;

/**
 * What a `[commands]` name clashes with, or undefined (behaviour 15): a built-in command, one of
 * its aliases or an action's name, hidden ones included, so that a feature turned on later
 * cannot change what a name of the user's runs.
 */
export function userCommandClash(name: string): string | undefined {
  const c = byWord.get(name);
  if (c)
    return c.name === name
      ? `Vimma's command :${name}`
      : `Vimma's command :${c.name} (as :${name})`;
  const a = resolveActionName(name);
  if (a) return `the name of Vimma's action ${a.name}`;
  return undefined;
}

/** The names of `[commands]` that start with `word`, in order. */
const userWithPrefix = (word: string, commands: UserCommands) =>
  Object.keys(commands)
    .filter((name) => name.startsWith(word))
    .sort();

/**
 * Parse one command line (with or without leading colons, which Vim also accepts). A name of
 * `commands` gives `kind: "user"` with the line it runs, for parseChain to expand.
 */
export function parseCommandLine(line: string, options: ParseOptions = {}): CommandResult {
  // Stryker disable next-line ArrayDeclaration: a default naming no action id hides nothing, as [] does
  const { hidden = [], commands = {} } = options;
  const m = /^[\s:]*([^\s:]\S*)([\s\S]*)$/.exec(line);
  if (!m) return Object.freeze({ kind: "empty" });
  const word = m[1]!.toLowerCase();
  const raw = m[2]!.trim();
  const text = unwrap(raw);

  // `:12` goes to page 12 of the PDF (docs/specs/pdf-mode.md Behaviour 2), as Vim's `:12` goes
  // to a line; the host says so outside the PDF viewer.
  if (/^[1-9]\d{0,5}$/.test(word) && !hidden.includes(PAGE_ACTION)) {
    if (raw) return unexpected(word);
    return runResult(word, { id: PAGE_ACTION, count: Number(word) });
  }
  let command = isHidden(word, hidden, "command") ? undefined : byWord.get(word);
  if (!command) {
    const found = resolveActionName(word);
    const def = found && !hidden.includes(found.id) ? found : undefined;
    if (def) {
      if (raw) return actionWithText(word, def, raw, hidden);
      const action: Action = { id: def.id };
      if (def.arg !== undefined) action.arg = def.arg;
      return runResult(word, action);
    }
    // A name of yours, typed whole; no built-in command or action has it (config.ts refuses
    // one that does), so it changes nothing Vimma names (command-chains decision 17).
    if (Object.hasOwn(commands, word)) return userResult(word, raw, commands);
    let candidates = commandsWithPrefix(word, hidden);
    if (candidates.length > 1) {
      // `:wor` is `:workspace`, not also `:workspaces`: a command whose name begins a word of
      // every other match wins, as Vim's shortest abbreviation does.
      const outer = candidates.filter(
        (c) =>
          c.name.startsWith(word) &&
          candidates.every((o) => [o.name, ...o.aliases].some((w) => w.startsWith(c.name))),
      );
      if (outer.length === 1) candidates = outer;
    }
    if (candidates.length > 1) {
      const names = candidates.map((c) => c.name);
      return fail("ambiguous-command", `ambiguous command "${word}": ${names.join(", ")}`, names);
    }
    command = candidates[0];
    // An abbreviation of a name of yours only when no built-in command has it (behaviour 16).
    const mine = command ? [] : userWithPrefix(word, commands);
    if (mine.length > 1) {
      return fail("ambiguous-command", `ambiguous command "${word}": ${mine.join(", ")}`, mine);
    }
    if (mine.length === 1) return userResult(mine[0]!, raw, commands);
  }
  if (!command) {
    const builtIn = hidden.length ? ALL_WORDS.filter((w) => !isHidden(w, hidden)) : ALL_WORDS;
    const words = [...builtIn, ...Object.keys(commands)];
    const prefixed = words.filter((w) => w.startsWith(word)).slice(0, 3);
    const near = word.length <= MAX_SUGGEST ? closest(word, words) : undefined;
    const suggestions = prefixed.length ? prefixed : near ? [near] : [];
    return fail("unknown-command", `not a command: "${word}"`, suggestions);
  }

  if ((command.argument === "none" || textHidden(command, hidden)) && raw) {
    return unexpected(
      command.name,
      command.name === "map" ? "; bindings are set in config.toml" : "",
    );
  }
  if (command.argument === "required" && !text) {
    return fail("missing-argument", `:${command.name} needs an argument`);
  }
  if (command.name === "tab") return tabCommand(raw);
  if (command.name === "sleep" || command.name === "wake") return scopeCommand(command.name, raw);
  if (command.name === "tabmove") return tabmoveCommand(raw);
  const id = text && command.textAction ? command.textAction : command.action;
  return runResult(command.name, { id }, command.text ?? (command.raw ? raw : text));
}

const unexpected = (name: string, hint = "") =>
  fail("unexpected-argument", `:${name} takes no argument${hint}`);

/**
 * An action typed with text (issue #2777): actions take none, but when a command runs the same
 * action with its text (`:new_workspace work` against `:wsnew work`), the refusal names it, so
 * one keybinding's name leads to the command that takes the argument.
 */
function actionWithText(
  word: string,
  def: { id: string; arg?: unknown },
  raw: string,
  hidden: readonly string[],
): CommandResult {
  const command =
    def.arg === undefined ? COMMANDS.find((c) => takesTextFor(c, def.id, hidden)) : undefined;
  if (!command) return unexpected(word);
  return fail("unexpected-argument", `:${word} takes no argument; use :${command.name} ${raw}`, [
    command.name,
  ]);
}

/** Whether `c` runs action `id` with the text typed after it, and is not hidden. */
const takesTextFor = (c: CommandDef, id: string, hidden: readonly string[]) =>
  c.argument !== "none" &&
  (c.textAction ?? c.action) === id &&
  !idsOf(c).some((i) => hidden.includes(i));

/** A name of `[commands]`, which takes no argument (behaviour 17). */
function userResult(name: string, raw: string, commands: UserCommands): CommandResult {
  if (raw) return unexpected(name);
  return Object.freeze({ kind: "user", command: name, line: commands[name]! });
}

/** The most steps one chain runs (docs/specs/command-chains.md decision 4). */
export const CHAIN_LIMIT = 16;

/**
 * A `|` with a space, a tab or an end of the line on each side (decision 12): a bar inside a word,
 * as in a URL, never splits.
 */
const SEPARATOR = /(?<=^|[ \t])\|(?=[ \t]|$)/;
/** The same, written `\|`: a literal bar, the backslash dropped. */
const LITERAL_BAR = /(?<=^|[ \t])\\\|(?=[ \t]|$)/g;

/**
 * A line's steps, as typed around the separators, each `\|` standing alone made a bar. The split
 * comes before any unquoting, so quotes do not hide a separator (decision 12).
 */
export function splitChain(line: string): string[] {
  return line.split(SEPARATOR).map((step) => step.replace(LITERAL_BAR, "|"));
}

const chainFail = (code: string, message: string): ChainResult =>
  Object.freeze({
    kind: "error",
    error: Object.freeze({ code, message, suggestions: Object.freeze([]) }),
  });

/**
 * Parse a line of one or more commands (docs/specs/command-chains.md behaviours 1 to 5): every
 * step, before anything runs, so that a typo in a later step leaves nothing half done. A line of
 * one step gives that command's own error; in a longer one the error names its step. A step that
 * names a command of `[commands]` is replaced by that command's steps (behaviour 13).
 */
export function parseChain(line: string, options: ParseOptions = {}): ChainResult {
  return chainOf(line, options, false);
}

/**
 * A `[commands]` value's steps, as parseChain gives them, except that a step naming one of
 * `commands` is an error: a named command never runs another, so a config can neither loop nor
 * nest, and CHAIN_LIMIT bounds what one name runs (behaviour 18).
 */
export function parseUserCommand(line: string, options: ParseOptions = {}): ChainResult {
  return chainOf(line, options, true);
}

/** The error a step gives, named by its step when the line has more than one. */
const stepError = (error: CommandError, i: number, parts: readonly string[]): ChainResult => {
  if (parts.length === 1) return Object.freeze({ kind: "error", error });
  const shown = parts[i]!.replace(/^[\s:]*/, "").trim();
  return Object.freeze({
    kind: "error",
    error: Object.freeze({ ...error, message: `step ${i + 1} (:${shown}): ${error.message}` }),
  });
};

function chainOf(line: string, options: ParseOptions, nested: boolean): ChainResult {
  if (/^[\s:]*$/.test(line)) return Object.freeze({ kind: "empty" });
  const parts = splitChain(line);
  if (parts.length > CHAIN_LIMIT) {
    return chainFail(
      "chain-too-long",
      `a chain runs at most ${CHAIN_LIMIT} commands; this one has ${parts.length}`,
    );
  }
  const steps: ChainStep[] = [];
  for (const [i, part] of parts.entries()) {
    const r = parseCommandLine(part, options);
    if (r.kind === "empty") return chainFail("empty-step", "empty command in a chain");
    if (r.kind === "error") return stepError(r.error, i, parts);
    if (r.kind === "user") {
      const name = `:${r.command}`;
      if (nested) {
        const message = `${name} is a name in [commands]; one cannot run another`;
        return stepError({ code: "nested-command", message, suggestions: [] }, i, parts);
      }
      // config.ts checked the line when it loaded; a feature turned off since may hide a step.
      const inner = chainOf(r.line, options, true);
      if (inner.kind === "error") {
        const error = { ...inner.error, message: `${name}: ${inner.error.message}` };
        return parts.length === 1
          ? Object.freeze({ kind: "error", error })
          : stepError(inner.error, i, parts);
      }
      // Stryker disable next-line ConditionalExpression: config.ts refuses an empty value
      if (inner.kind === "run") steps.push(...inner.steps);
      continue;
    }
    steps.push(r);
  }
  // Named commands count by their steps, so one line or key never runs more than CHAIN_LIMIT
  // commands, however many names it holds (decision 4). Hidden commands are left out at run time
  // only, so a binding checked at load may still meet a gone command then, as before.
  if (steps.length > CHAIN_LIMIT) {
    return chainFail(
      "chain-too-long",
      `a chain runs at most ${CHAIN_LIMIT} commands; this one has ${steps.length} with its named ones`,
    );
  }
  return Object.freeze({ kind: "run", steps: Object.freeze(steps) });
}

/**
 * Action ids, run by their names, that hand the keys to hints, the find prompt or a Firefox
 * dialog (print, save) that opens after the action returns.
 */
const KEY_TAKING_ACTIONS = /^(?:hint\.|find\.(?:forward|backward)$|page\.(?:print|save)$)/;

/**
 * Whether the chain ends after this step, whatever happens (decision 15): its command is marked
 * as one that may ask after it returns (`:drop` only with a bookmark's title), or it starts
 * hints or a find, whose prompt may open once the page has answered.
 */
export function stepEndsChain(step: ChainStep): boolean {
  if (KEY_TAKING_ACTIONS.test(step.action.id)) return true;
  const def = byWord.get(step.command);
  if (def?.name === step.command && def.endsChain) {
    return def.endsChain === "always" || parseDrop(step.text ?? "").kind === "title";
  }
  // An action name that runs a marked command's action asks as the command does.
  return COMMANDS.some((c) => c.endsChain === "always" && idsOf(c).includes(step.action.id));
}

/**
 * The text after the last separator, and what goes before it, so completion works on the step
 * being typed (behaviour 10). A line ending in a separator gets a space after it.
 */
function lastStep(line: string): { head: string; tail: string } {
  const all = new RegExp(SEPARATOR.source, "g");
  let end = -1;
  for (const m of line.matchAll(all)) end = m.index + 1;
  if (end < 0) return { head: "", tail: line };
  const rest = line.slice(end);
  const lead = /^[ \t]*/.exec(rest)![0];
  return { head: line.slice(0, end) + (lead || " "), tail: rest.slice(lead.length) };
}

/**
 * Subsequence match: the span of `text` the letters of `word` cover, or -1.
 */
function fuzzy(word: string, text: string): { span: number; start: number } | null {
  let start = -1;
  let i = 0;
  for (const ch of word) {
    const at = text.indexOf(ch, i);
    if (at < 0) return null;
    if (start < 0) start = at;
    i = at + 1;
  }
  return { span: i - start, start };
}

const CANDIDATES: Candidate[] = [
  ...COMMANDS.flatMap<Candidate>((c) => [
    { value: c.name, kind: "command", description: c.description },
    ...c.aliases.map<Candidate>((a) => ({
      value: a,
      kind: "command",
      description: `${c.description} (short for :${c.name})`,
    })),
  ]),
  // An action whose name is a command running that same action would only repeat its row (#1414).
  // Stryker disable next-line OptionalChaining: every ACTION_NAMES entry resolves
  ...ACTION_NAMES.filter((name) => byWord.get(name)?.action !== resolveActionName(name)?.id).map(
    (name): Candidate => ({
      value: name,
      kind: "action",
      description: ACTIONS.find((a) => a.name === name)!.description,
    }),
  ),
].map((c) => Object.freeze(c));

/**
 * What each `:api` subcommand does, by its first word, for the line under its candidate: a list
 * that said only "API command" left `record` and `export` among a dozen words to guess.
 */
const API_SUBCOMMANDS: Readonly<Record<string, string>> = Object.freeze({
  list: "list the services",
  add: "add a service from its OpenAPI address",
  refresh: "download a service's description again",
  token: "enter a service's token",
  set: "change a service's setting",
  rename: "rename a service",
  log: "show the agents' calls to a service",
  confirm: "confirm a service an agent proposed",
  keep: "keep a tried service",
  drop: "end a try",
  remove: "remove a service, or end a try",
  restore: "bring back a removed service",
  record: "record the current site's own requests",
  export: "save a recorded service as an OpenAPI file",
});

/**
 * The description of an `:api` candidate (`record stop`, `refresh` alone and `--forget` do
 * something else than their first word's).
 * @param words  the candidate after `api `
 */
function describeApi(words: string): string {
  const w = words.trim();
  if (w === "record stop") return "end the recording";
  if (w === "refresh") return "download every description again";
  if (/^token \S+ --forget$/.test(w)) return "remove a service's token";
  const verb = w.split(" ")[0] ?? "";
  // The fallback covers a word added to the host's list before it gets a description here.
  return Object.hasOwn(API_SUBCOMMANDS, verb) ? API_SUBCOMMANDS[verb]! : "API command";
}

/**
 * Commands that complete their argument: the list of names the host passes (its key in
 * `args`), or a fixed list core knows (`fixed`), and what a candidate says it is (`kind`, or
 * `describe` of the candidate when it differs from one to the next).
 */
const ARGUMENT_KINDS: Readonly<
  Record<
    string,
    { names: string; kind: string; fixed?: readonly string[]; describe?: (name: string) => string }
  >
> = Object.freeze({
  addon: { names: "addon", kind: "add-on" },
  firefox: { names: "firefox", kind: "Firefox command" },
  // docs/specs/search-engines.md, decision 11: `@alias`, while it is the only word.
  open: { names: "search", kind: "search engine" },
  tabnew: { names: "search", kind: "search engine" },
  layout: { names: "layout", kind: "layout", fixed: LAYOUTS },
  sleep: { names: "sleep", kind: "every workspace", fixed: ["all"] },
  wake: { names: "wake", kind: "every workspace", fixed: ["all"] },
  private: { names: "private", kind: "private workspace", fixed: ["close"] },
  // docs/specs/temporary-containers.md behaviour 2: a split with a temporary pane.
  tmp: { names: "tmp", kind: "temporary pane", fixed: TEMPORARY_SPLIT_WORDS },
  // Only the words the host offers: export, export! and forget while bookmarks.toml is on.
  bookmarks: { names: "bookmarksfile", kind: "bookmarks file" },
  // The two a first-time user reaches for, then back to following the system.
  theme: { names: "theme", kind: "appearance", fixed: ["dark", "light", "system"] },
  toolbar: { names: "toolbar", kind: "toolbar", fixed: TOOLBAR_WORDS },
  statusbar: { names: "statusbar", kind: "status bar", fixed: STATUSBAR_SHOW_SETTINGS },
  settings: { names: "settings", kind: "settings pane", fixed: SETTINGS_PANES },
  bookmarkstoolbar: {
    names: "bookmarkstoolbar",
    kind: "bookmarks toolbar",
    fixed: Object.keys(BOOKMARKS_TOOLBAR_WORDS),
  },
  // docs/specs/site-unbind-command.md decision 9: the option, and the site's keys to give back.
  siteunbind: { names: "siteunbind", kind: "option", fixed: ["--save"] },
  sitebind: { names: "sitebind", kind: "key or option" },
  workspace: { names: "workspace", kind: "workspace" },
  // docs/specs/agent-apis.md decision 62: its subcommands, with the service names where one goes.
  api: { names: "api", kind: "API command", describe: describeApi },
  wsdelete: { names: "workspace", kind: "workspace" },
  wsmove: { names: "workspace", kind: "workspace" },
  // docs/specs/bookmark-folder-open.md behaviour 1: the folders, `@name/…` for other workspaces.
  bookmarkfolder: { names: "bookmarkfolder", kind: "bookmark folder" },
  bookmarkfoldertabs: { names: "bookmarkfolder", kind: "bookmark folder" },
});

/**
 * Candidates for a command's argument (`:addon bit` → `addon Bitwarden`): `names` matched
 * fuzzily (the pickers' scoring), best first; a blank argument lists them all in order.
 * @param command  the command word as typed (`ws`, `workspace`)
 * @param kind     what a candidate is, for its description
 * @param text  the argument typed so far
 * @param describe  a candidate's own description, in place of `kind`
 */
function argumentCandidates(
  command: string,
  kind: string,
  text: string,
  names: readonly string[],
  describe?: (name: string) => string,
): Candidate[] {
  const t = text.trim();
  const ranked = t
    ? names
        .flatMap((name) => {
          const m = scoreField(name, t);
          return m ? [{ name, score: m.score }] : [];
        })
        // Array.prototype.sort is stable: equal scores keep the order of `names`.
        .sort((a, b) => b.score - a.score)
        .map((r) => r.name)
    : [...names];
  return ranked.map((name) =>
    Object.freeze<Candidate>({
      value: `${command} ${name}`,
      kind: "argument",
      description: describe ? describe(name) : kind,
      label: name,
    }),
  );
}

/**
 * `:tab ` lists the workspace's tabs by number, each with the name its tab line shows
 * (`args.tab`, in tab order): digits keep the numbers they begin, other text the tabs it matches
 * fuzzily, best first. As in tab search, a page's title that a rename or a rule's `label` hides
 * still finds its tab (docs/specs/tab-colors.md, behaviour 19).
 * @param command  as typed (`tab`, `tabnext`)
 */
function tabCandidates(command: string, text: string, tabs: readonly TabCompletion[]): Candidate[] {
  const t = text.trim();
  const numbered = tabs.map((tab, i) => ({ n: String(i + 1), ...tab }));
  const shown = /^\d+$/.test(t)
    ? numbered.filter((r) => r.n.startsWith(t))
    : t
      ? numbered
          .flatMap((r) => {
            const texts = r.title && !r.name.includes(r.title) ? [r.name, r.title] : [r.name];
            const scores = texts.flatMap((text) => scoreField(text, t)?.score ?? []);
            return scores.length ? [{ r, score: Math.max(...scores) }] : [];
          })
          .sort((a, b) => b.score - a.score)
          .map((x) => x.r)
      : numbered;
  return shown.map(({ n, name }) =>
    Object.freeze<Candidate>({
      value: `${command} ${n}`,
      kind: "argument",
      description: name,
      label: n,
    }),
  );
}

/**
 * `:viewsource ~/no` → `viewsource ~/notes/`, as a shell completes a path: the host lists the
 * typed folder (`args.viewsource`, each name written as typed, a folder's ending in `/`), and the
 * names that start with what is typed are kept, in the host's order. A name starting with a dot
 * shows only once a dot is typed, as `ls` hides it.
 */
function pathCandidates(command: string, text: string, names: readonly string[]): Candidate[] {
  const typed = text.replace(/^\s+/, "");
  const leaf = typed.slice(typed.lastIndexOf("/") + 1);
  return names
    .filter((name) => name.startsWith(typed))
    .flatMap((name) => {
      const label = name.slice(name.lastIndexOf("/", name.length - 2) + 1);
      if (label.startsWith(".") && !leaf.startsWith(".")) return [];
      return [
        Object.freeze<Candidate>({
          value: `${command} ${name}`,
          kind: "argument",
          description: name.endsWith("/") ? "folder" : "file",
          label,
        }),
      ];
    });
}

/**
 * The argument typed so far when the line's last step is `:viewsource` with a space after it,
 * else null: the host lists the folder it names for completion (pathCandidates).
 */
export function viewSourceTyped(line: string): string | null {
  const rest = lastStep(line).tail.replace(/^[\s:]*/, "");
  const m = /^(\S*)\s/.exec(rest);
  if (!m || byWord.get(m[1]!.toLowerCase())?.name !== "viewsource") return null;
  return rest.slice(m[1]!.length + 1).replace(/^\s+/, "");
}

/**
 * The argument typed so far when the line's last step is `:help` or `:guide` with a space after
 * it, else null (also while `hidden` holds the guide's action): the host searches the guide for
 * it and passes the sections as `args.guide` (docs/specs/agent-help.md, behaviour 4).
 */
export function guideTyped(line: string, hidden: readonly string[] = []): string | null {
  const rest = lastStep(line).tail.replace(/^[\s:]*/, "");
  const m = /^(\S*)\s/.exec(rest);
  const c = m ? byWord.get(m[1]!.toLowerCase()) : undefined;
  if (!c || (c.name !== "help" && c.name !== "guide")) return null;
  if (isHidden(m![1]!.toLowerCase(), hidden, "command") || textHidden(c, hidden)) return null;
  return rest.slice(m![1]!.length + 1).trim();
}

/** A section of the guide for completion: its name (what `:help <name>` opens) and the titles
 * above it, joined by ` › `, empty for a document's own title. */
export interface GuideCompletion {
  name: string;
  path: string;
}

/** The sections `:help` completes to, at most (behaviour 4). */
const GUIDE_LIMIT = 10;

/**
 * `:help rename wo` → `help Rename a workspace`: the sections the host found for the words, in its
 * order (best first), each with the titles above it.
 * @param command  as typed (`h`, `help`, `guide`)
 */
function guideCandidates(command: string, sections: readonly GuideCompletion[]): Candidate[] {
  return sections.map((s) =>
    Object.freeze<Candidate>({
      value: `${command} ${s.name}`,
      kind: "argument",
      description: s.path || "the guide",
      label: s.name,
    }),
  );
}

/**
 * `:open @g` → `open @gh ` (search-engines decision 11): the aliases starting with the one word
 * typed, each with its engine, the words to follow after the space.
 * @param aliases  from searchCompletions
 */
function aliasCandidates(
  command: string,
  text: string,
  aliases: readonly AliasCompletion[],
): Candidate[] {
  if (!/^@\S*$/.test(text)) return [];
  const typed = text.toLowerCase();
  return aliases
    .filter((a) => a.name.startsWith(typed))
    .map((a) =>
      Object.freeze<Candidate>({
        value: `${command} ${a.name} `,
        kind: "argument",
        description: a.description,
        label: a.name,
      }),
    );
}

/**
 * completeCommandLine's options. The name is short so that the function's signature, with its
 * `hidden` default, stays on the one line the Stryker comment above it covers.
 */
interface CL {
  limit?: number;
  args?: CompletionArgs;
  hidden?: readonly string[];
  commands?: UserCommands;
}

/**
 * Completion candidates for the command word, or for the argument of a command that completes
 * one, from the names the host passes in `args` (`{ addon: [...], workspace: [...] }`, and
 * `search`: the `@aliases` with their engines).
 * @param options  `hidden`: action ids whose commands are left out (parseCommandLine);
 *   `commands`: `[commands]`, each listed with the line it runs (command-chains behaviour 19)
 */
export function completeCommandLine(line: string, options: CL = {}) {
  // Stryker disable next-line ArrayDeclaration: a default naming no action id hides nothing, as [] does
  const { limit = 20, args = {}, hidden = [], commands = {} } = options;
  const { head, tail } = lastStep(line);
  const found = completeStep(tail, limit, args, hidden, commands);
  if (!head) return found;
  // The earlier steps stay as typed; the list shows only the step's own candidate.
  return {
    word: found.word,
    candidates: found.candidates.map((c) =>
      Object.freeze<Candidate>({ ...c, value: head + c.value, label: c.label ?? c.value }),
    ),
  };
}

/** Completion of one step (a whole line without a separator). */
function completeStep(
  line: string,
  limit: number,
  args: CompletionArgs,
  hidden: readonly string[],
  commands: UserCommands,
): { word: string; candidates: Candidate[] } {
  const rest = line.replace(/^[\s:]*/, "");
  const m = /^(\S*)(\s?)/.exec(rest);
  // Stryker disable next-line OptionalChaining,StringLiteral: the pattern matches every string, so `m[1]` is a string
  const word = (m?.[1] ?? "").toLowerCase();
  // Stryker disable next-line OptionalChaining: the pattern matches every string, so `m` is set
  if (m?.[2]) {
    const entry = byWord.get(word);
    // A hidden command (an unfinished feature's) completes no argument, as it does not run.
    // Stryker disable next-line StringLiteral: no command word is also an action name, so with no kind isHidden reads the same command meaning
    const command = entry && !isHidden(word, hidden, "command") ? entry.name : undefined;
    if (command === "viewsource") {
      const text = rest.slice(m[1]!.length + 1);
      const names = (args.viewsource as readonly string[] | undefined) ?? [];
      return { word, candidates: pathCandidates(word, text, names).slice(0, limit) };
    }
    if ((command === "help" || command === "guide") && !textHidden(entry!, hidden)) {
      const sections = (args.guide as readonly GuideCompletion[] | undefined) ?? [];
      return { word, candidates: guideCandidates(word, sections).slice(0, GUIDE_LIMIT) };
    }
    if (command === "tab") {
      const text = rest.slice(m[1]!.length + 1);
      const tabs = (args.tab as readonly TabCompletion[] | undefined) ?? [];
      return { word, candidates: tabCandidates(word, text, tabs).slice(0, limit) };
    }
    // Stryker disable next-line LogicalOperator: no command name is an Object.prototype key: spec is undefined, as null
    const spec = command && Object.hasOwn(ARGUMENT_KINDS, command) ? ARGUMENT_KINDS[command] : null;
    const names =
      spec && Object.hasOwn(args, spec.names)
        ? (args[spec.names] as readonly string[])
        : (spec?.fixed ?? undefined);
    if (!spec || !names) return { word, candidates: [] };
    const text = rest.slice(m[1]!.length + 1);
    if (spec.names === "search") {
      return {
        word,
        candidates: aliasCandidates(
          word,
          text,
          // Stryker disable next-line ArrayDeclaration: only reached when args.search is set (it is `names`)
          (args.search as readonly AliasCompletion[] | undefined) ?? [],
        ).slice(0, limit),
      };
    }
    return {
      word,
      candidates: argumentCandidates(word, spec.kind, text, names, spec.describe).slice(0, limit),
    };
  }
  const exact: Candidate[] = [];
  const prefix: Candidate[] = [];
  const loose: Array<{ c: Candidate; span: number; start: number }> = [];
  const mine = Object.entries(commands).map(([value, description]) =>
    Object.freeze<Candidate>({ value, kind: "command", description }),
  );
  // After Vimma's commands, which win over a name of the user's (behaviour 16), and before the
  // action names, which a user rarely types.
  const ordered = [
    ...CANDIDATES.filter((c) => c.kind === "command"),
    ...mine,
    ...CANDIDATES.filter((c) => c.kind === "action"),
  ];
  ordered.forEach((c) => {
    if (isHidden(c.value, hidden, c.kind === "action" ? "action" : "command")) return;
    if (c.value === word) exact.push(c);
    else if (c.value.startsWith(word)) prefix.push(c);
    else {
      const f = fuzzy(word, c.value);
      if (f) loose.push({ c, ...f });
    }
  });
  // Array.prototype.sort is stable: ties keep CANDIDATES' order.
  loose.sort((a, b) => a.span - b.span || a.start - b.start);
  return { word, candidates: [...exact, ...prefix, ...loose.map((l) => l.c)].slice(0, limit) };
}

export function createHistory({ limit = 100 }: { limit?: number } = {}): History {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`history limit must be a positive integer, got ${limit}`);
  }
  return Object.freeze({ entries: Object.freeze([]), limit, index: null, draft: "" });
}

/**
 * Store an executed line: trimmed, once (the newest copy), at most `limit` lines; never an
 * `:api token` line.
 */
export function pushHistory(h: History, line: string): History {
  const l = line.trim();
  // No `:api token` line is kept (docs/specs/agent-apis.md behaviour 5): a token pasted there,
  // after the name or in its place, would come back with Up, and one shaped like a name cannot
  // be told from it. Parsed as the command line parses it, so an abbreviation (`:ap`) or another
  // case is caught too.
  // Each step on its own (docs/specs/command-chains.md): a chain with a token step, even one
  // whose other steps do not parse, is not kept either.
  const isToken = (parsed: CommandResult) =>
    parsed.kind === "run" &&
    parsed.command === "api" &&
    // Stryker disable next-line StringLiteral: with no text, the placeholder does not start with the word token, as "" does not
    /^token(?:\s|$)/i.test((parsed.text ?? "").trim());
  // Only a step whose first word can be `:api` is parsed, so a pasted line of thousands of steps
  // never runs the suggestions' edit distance; and a Vim-style bar without spaces, which runs as
  // one command's text (`:tabnew|api token x`), is not kept either.
  const mayBeApi = /^[\s:]*(?:a|ap|api)(?:\s|$)/i;
  if (
    /\|[\s:]*(?:a|ap|api)\s+token(?:\s|$)/i.test(l) ||
    splitChain(l).some((part) => mayBeApi.test(part) && isToken(parseCommandLine(part)))
  ) {
    return Object.freeze({ ...h, index: null, draft: "" });
  }
  const entries = l ? [...h.entries.filter((e) => e !== l), l].slice(-h.limit) : h.entries;
  return Object.freeze({ ...h, entries: Object.freeze(entries), index: null, draft: "" });
}

/**
 * Up: the next older entry starting with the draft (the line as it was before the first Up).
 */
export function historyPrevious(h: History, current: string): { history: History; text: string } {
  const draft = h.index === null ? current : h.draft;
  const from = h.index === null ? h.entries.length - 1 : h.index - 1;
  for (let i = from; i >= 0; i--) {
    const e = h.entries[i]!;
    if (e.startsWith(draft)) return { history: Object.freeze({ ...h, index: i, draft }), text: e };
  }
  return { history: h, text: current };
}

/**
 * Down: the next newer matching entry, or past the newest the draft.
 */
export function historyNext(h: History, current: string): { history: History; text: string } {
  if (h.index === null) return { history: h, text: current };
  for (let i = h.index + 1; i < h.entries.length; i++) {
    const e = h.entries[i]!;
    if (e.startsWith(h.draft)) return { history: Object.freeze({ ...h, index: i }), text: e };
  }
  return { history: resetHistoryCursor(h), text: h.draft };
}

/**
 * After Enter or Esc: stop browsing.
 */
export function resetHistoryCursor(h: History): History {
  return Object.freeze({ ...h, index: null, draft: "" });
}

export interface ArrowState {
  /** the input's text */
  line: string;
  /** candidates the list holds (the cycle's while one runs) */
  shown: number;
  /** the selected row while Up / Down or Tab cycle, else null */
  selected: number | null;
  /** an Up has recalled a history line, with no edit since */
  browsing: boolean;
  /** an arrow has left the list for the typed text, with no edit since: a stop of the cycle */
  atTyped: boolean;
}

/**
 * Up / Down on the command line (docs/specs/cmdline-arrow-completion.md, #1222): whether the
 * key walks history or the completion list. Down with typed text and a list selects its first
 * row, as Tab; in the list Down moves on and Up back. Down on the last row and Up on the first
 * leave the list for the typed text, and from there Down goes to the first row and Up to the
 * last, as Vim's wildmenu cycles (#2355). Otherwise history: an empty line, a line with no matches,
 * Up before the list is entered (Vim's prefix search), and Down while a recalled line is shown.
 * @param direction  Down 1, Up -1
 */
export function cmdlineArrow(
  { line, shown, selected, browsing, atTyped }: ArrowState,
  direction: 1 | -1,
): { kind: "history" } | { kind: "select"; index: number } | { kind: "leave" } {
  if (selected !== null && shown > 0) {
    const index = selected + direction;
    return index < 0 || index >= shown ? { kind: "leave" } : { kind: "select", index };
  }
  if (atTyped && shown > 0) return { kind: "select", index: direction > 0 ? 0 : shown - 1 };
  const typed = line.replace(/^[\s:]*/, "") !== "";
  if (direction > 0 && typed && shown > 0 && !browsing) return { kind: "select", index: 0 };
  return { kind: "history" };
}

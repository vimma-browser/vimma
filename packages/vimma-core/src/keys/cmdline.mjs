/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The `:` command line: parsing, completion and history. See docs/specs/m1-core-logic.md
 * § Command line.
 */
import { ACTIONS, closest, resolveActionName } from "./actions.mjs";
import { scoreField } from "../ui/picker.mjs";
import { LAYOUTS } from "../panes/layouts.mjs";
import { TEMPORARY_SPLIT_WORDS } from "../workspaces/tempcontainers.mjs";

/** @import { Action } from "./dispatcher.mjs" */

/**
 * @typedef {object} CommandDef
 * @property {string} name
 * @property {readonly string[]} aliases
 * @property {"none" | "optional" | "required"} argument
 * @property {string} action       the action id, run without text (or with it, absent textAction)
 * @property {string} [textAction] the action id when text is given, if it differs
 * @property {string} [text]       fixed text the action always runs with (`:about`)
 * @property {boolean} [exact]     its name and aliases run only typed in full, never abbreviated
 * @property {string} description
 */
/** @typedef {{ code: string, message: string, suggestions: readonly string[] }} CommandError */
/**
 * @typedef {{ kind: "run", command: string, action: Action, text?: string }
 *   | { kind: "empty" }
 *   | { kind: "error", error: CommandError }} CommandResult
 */
/**
 * `value` replaces the whole line; `label`, if any, is what the list shows (an argument's text
 * without its command).
 * @typedef {{ value: string, kind: "command" | "action" | "argument", description: string,
 *   label?: string }} Candidate
 */
/** @typedef {{ name: string, description: string }} AliasCompletion */
/**
 * What arguments complete to: names by `ARGUMENT_KINDS` key, and `search`, the `@aliases`
 * `:open` completes, as AliasCompletion.
 * @typedef {Readonly<Record<string, readonly string[] | readonly AliasCompletion[]>>}
 *   CompletionArgs
 */
/**
 * @typedef {object} History
 * @property {readonly string[]} entries oldest first
 * @property {number} limit
 * @property {number | null} index      the recalled entry, null when not browsing
 * @property {string} draft             the line as typed before the first Up
 */

/**
 * @param {string} name
 * @param {CommandDef["argument"]} argument
 * @param {string} action
 * @param {string} description
 * @param {{ aliases?: string[], textAction?: string, text?: string, exact?: boolean }} [extra]
 * @returns {CommandDef}
 */
const cmd = (name, argument, action, description, { aliases = [], textAction, text, exact } = {}) =>
  Object.freeze({
    name,
    aliases: Object.freeze(aliases),
    argument,
    action,
    ...(textAction ? { textAction } : {}),
    ...(text ? { text } : {}),
    ...(exact ? { exact } : {}),
    description,
  });

/**
 * The Vim-style commands (docs/guide.md, "The command line"; spec m1-cmdline). Any action name is
 * a command too.
 */
/** @type {readonly CommandDef[]} */
export const COMMANDS = Object.freeze([
  cmd("open", "required", "page.open", "Open a URL in this tab"),
  cmd("tabnew", "optional", "tab.new", "New tab, optionally opening a URL"),
  cmd("tabrename", "optional", "tab.rename", "Rename tab (without a name: prompt)"),
  // Issue #1302: `{N}gt` as a command, Vim's `:tabnext N` its alias. Only in full, so `:tabn`
  // stays `:tabnew` and `:ta` stays ambiguous, as they were before `:tab` came.
  cmd("tab", "optional", "tab.next", "Go to tab N of this workspace, $ the last (alone: next)", {
    aliases: ["tabnext"],
    exact: true,
  }),
  cmd("q", "none", "pane.close", "Close pane (the last one closes the tab)", {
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
  // m3-workspaces 4a/4b. Without text, new / rename / move ask on the command line.
  cmd("wsnew", "optional", "workspace.new", "New workspace (and switch to it)", {
    aliases: ["wa"],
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
  ),
  // docs/specs/tab-sleep.md Behaviour 9-11: this workspace, `all` of them, or tab N.
  cmd(
    "sleep",
    "optional",
    "tab.sleep",
    "Put this workspace's tabs to sleep (all: every one; N: tab N)",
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
  // docs/specs/bookmarks.md: with a path, files the page without the prompt.
  cmd("bookmark", "optional", "bookmark.add", "Bookmark this page (optionally folders/title)"),
  // docs/specs/bookmarks-file.md Behaviour 17, 19: `export`, `export!`, `forget` while it is on.
  cmd("bookmarks", "optional", "bookmarks.toggle", "Open / close the bookmarks panel"),
  // docs/specs/bookmark-open.md: one exact title opens; otherwise a picker with the text typed.
  // No short alias: `:bo` stays `:bookmark`, which it has abbreviated since that came.
  cmd("bookmarkopen", "optional", "bookmark.open", "Open a bookmark by title (without: picker)"),
  cmd("bookmarktab", "optional", "bookmark.open_tab", "Open a bookmark by title in a new tab"),
  // docs/specs/bookmarks-toolbar-hidden.md decision 5: Firefox's toggle; a word sets a state.
  cmd(
    "bookmarkstoolbar",
    "optional",
    "browser.bookmarks_toolbar",
    "Firefox's Bookmarks Toolbar (show | hide | newtab)",
  ),
  cmd("map", "none", "help.show", "Show all bindings"),
  cmd("help", "none", "help.show", "Show all bindings", { aliases: ["h"] }),
  // Issue #1686: as Vim's `:messages`, the notices that went by.
  cmd("messages", "none", "notice.messages", "The window's last notices, with their time", {
    aliases: ["mes"],
  }),
  // m5-config-load: with a path, that file replaces the config in force (all or nothing).
  cmd("source", "optional", "config.reload", "Reload config (or load the given file)"),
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
  cmd("restart", "none", "app.restart", "Restart Vimma (tabs come back); applies an update"),
  cmd("bug", "none", "tab.new", "Copy a redacted about:vimma report", {
    text: "about:vimma#bug",
  }),
  // docs/specs/addon-manager.md. Without a name, :addon asks on the command line.
  cmd("addons", "none", "addons.picker", "Add-on picker"),
  cmd("addon", "optional", "addons.popup", "Open an add-on's popup (Tab completes names)"),
  // docs/specs/keyboard-logins.md behaviours 1 and 11.
  cmd("login", "none", "login.fill", "Fill the login form from your password manager"),
  cmd("addoncommands", "none", "addons.commands", "Picker of every add-on's commands"),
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
    "Agents (MCP): on, off, revoke, forget, log; without: the status",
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
  ),
  // docs/specs/builtin-agent.md Behaviour 14: without a word, the window.
  cmd(
    "agent",
    "optional",
    "agent.command",
    "Built-in agent: its window; stop, new, model, list, clear, give, forget all",
  ),
]);

/**
 * Action ids the commands use that actions.mjs does not define yet. The host spec adds them
 * (with `npm run gen-docs`) and empties this list.
 */
export const PENDING_ACTIONS = Object.freeze(/** @type {string[]} */ ([]));

/** `:toolbar`'s words, in completion order. */
const TOOLBAR_WORDS = Object.freeze(/** @type {const} */ (["show", "hide"]));

/**
 * `:toolbar [show|hide]` (docs/specs/toolbar-toggle.md decision 2): toggle without a word.
 * @param {string | undefined} text
 * @returns {{ kind: "toggle" | "show" | "hide" } | { kind: "refuse", text: string }}
 */
export function parseToolbarCommand(text) {
  const word = (text ?? "").trim().toLowerCase();
  if (!word) return { kind: "toggle" };
  if (word === "show" || word === "hide") return { kind: word };
  const near = closest(word, [...TOOLBAR_WORDS]);
  const refusal = ':toolbar takes "show", "hide" or nothing';
  return { kind: "refuse", text: near ? `${refusal}: did you mean "${near}"?` : refusal };
}

/**
 * `:settings`' panes, in completion order: the ones a keyboard user goes to most (the start
 * page, search engines, privacy, sync). Each is about:preferences' own `#pane` name.
 */
const SETTINGS_PANES = Object.freeze(/** @type {const} */ (["home", "search", "privacy", "sync"]));

/**
 * `:settings [pane]`: about:preferences, or the pane's `#pane` URL.
 * @param {string | undefined} text
 * @returns {{ kind: "open", url: string } | { kind: "refuse", text: string }}
 */
export function parseSettingsCommand(text) {
  const word = (text ?? "").trim().toLowerCase();
  if (!word) return { kind: "open", url: "about:preferences" };
  if (/** @type {readonly string[]} */ (SETTINGS_PANES).includes(word)) {
    return { kind: "open", url: `about:preferences#${word}` };
  }
  const near = closest(word, [...SETTINGS_PANES]);
  const refusal = `:settings takes ${SETTINGS_PANES.join(", ")} or nothing`;
  return { kind: "refuse", text: near ? `${refusal}: did you mean "${near}"?` : refusal };
}

/** `:bookmarkstoolbar`'s words, in completion order, and the `[ui]` word each sets. */
const BOOKMARKS_TOOLBAR_WORDS = Object.freeze(
  /** @type {const} */ ({ show: "shown", hide: "hidden", newtab: "newtab" }),
);

/**
 * `:bookmarkstoolbar [show|hide|newtab]` (docs/specs/bookmarks-toolbar-hidden.md decision 5):
 * Firefox's own toggle without a word.
 * @param {string | undefined} text
 * @returns {{ kind: "toggle" }
 *   | { kind: "set", setting: import("../ui/bookmarks-toolbar.mjs").BookmarksToolbarSetting }
 *   | { kind: "refuse", text: string }}
 */
export function parseBookmarksToolbarCommand(text) {
  const word = (text ?? "").trim().toLowerCase();
  if (!word) return { kind: "toggle" };
  if (Object.hasOwn(BOOKMARKS_TOOLBAR_WORDS, word)) {
    return {
      kind: "set",
      setting: BOOKMARKS_TOOLBAR_WORDS[/** @type {keyof typeof BOOKMARKS_TOOLBAR_WORDS} */ (word)],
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
 * @param {string} text  the argument, trimmed
 * @returns {CommandResult}
 */
function tabCommand(text) {
  if (!text) return runResult("tab", { id: "tab.next" });
  if (text === "$") return runResult("tab", { id: "tab.goto_last" }, text);
  // Six digits at most, as `:{n}`: a longer number is no tab count anyone has.
  if (/^[1-9]\d{0,5}$/.test(text))
    return runResult("tab", { id: "tab.next", count: Number(text) }, text);
  return fail("invalid-argument", TAB_REFUSAL);
}

/** What `:sleep` says to an argument it does not take. */
const SLEEP_REFUSAL = ":sleep takes all or a tab number (1, 2, …)";

/**
 * `:sleep [all|N]` (docs/specs/tab-sleep.md Behaviour 9-11): the workspace's tabs, every
 * workspace's with `all`, or tab N as `{N}gt` numbers it, which goes along as typed for the
 * host's "no tab N".
 * @param {string} text  the argument, trimmed
 * @returns {CommandResult}
 */
function sleepCommand(text) {
  if (!text) return runResult("sleep", { id: "tab.sleep" });
  if (text.toLowerCase() === "all") return runResult("sleep", { id: "tab.sleep" }, "all");
  if (/^[1-9]\d{0,5}$/.test(text))
    return runResult("sleep", { id: "tab.sleep", count: Number(text) }, text);
  return fail("invalid-argument", SLEEP_REFUSAL);
}

/**
 * What `:tab N` says when the workspace has fewer than N tabs.
 * @param {string} typed  N as typed
 * @param {number} length  the workspace's tabs
 */
export const noTabText = (typed, length) => `no tab ${typed} (this workspace has ${length})`;

/** @type {Map<string, CommandDef>} */
const byWord = new Map();
for (const c of COMMANDS) for (const w of [c.name, ...c.aliases]) byWord.set(w, c);

/** Config names of actions, once each (aliases are left out of completion). */
const ACTION_NAMES = [...new Set(ACTIONS.map((a) => a.name))];

/**
 * The action ids a word runs as a command (and its text action), or as an action's name. A word
 * can be both: `:downloads` is the downloads picker's command and the Library action's name.
 * @param {string} word @param {"command" | "action"} kind
 * @returns {string[]}
 */
function wordIds(word, kind) {
  if (kind === "action") {
    // Stryker disable next-line OptionalChaining: every ACTION_NAMES entry resolves
    const id = ACTION_NAMES.includes(word) ? resolveActionName(word)?.id : undefined;
    return id ? [id] : [];
  }
  const c = byWord.get(word);
  return c ? idsOf(c) : [];
}

/** @param {CommandDef} c */
function idsOf(c) {
  return c.textAction ? [c.action, c.textAction] : [c.action];
}

/**
 * Whether `word`, as a command or as an action's name (`kind`), runs one of the `hidden`
 * action ids: an unfinished feature's, while its pref is off (CONTRIBUTING.md, "Unfinished
 * features": no command of it shows). Without a kind, whether every meaning of it is hidden.
 * @param {string} word @param {readonly string[]} hidden
 * @param {"command" | "action"} [kind]
 * @returns {boolean}
 */
const isHidden = (word, hidden, kind) => {
  if (!hidden.length) return false;
  if (!kind) {
    const kinds = /** @type {const} */ (["command", "action"]).filter(
      (k) => wordIds(word, k).length > 0,
    );
    return kinds.length > 0 && kinds.every((k) => isHidden(word, hidden, k));
  }
  return wordIds(word, kind).some((id) => hidden.includes(id));
};

/**
 * A free-text argument: the rest of the line, trimmed, unquoted only when one pair of quotes
 * wraps all of it (`"my  tab"`), so apostrophes inside text (`Juuso's tab`) stay as typed.
 * @param {string} raw
 */
function unwrap(raw) {
  const q = raw[0];
  if (raw.length >= 2 && (q === '"' || q === "'") && raw.endsWith(q)) {
    const inner = raw.slice(1, -1);
    if (!inner.includes(q)) return inner;
  }
  return raw;
}

/**
 * @param {string} code
 * @param {string} message
 * @param {string[]} [suggestions]
 * @returns {CommandResult}
 */
const fail = (code, message, suggestions = []) =>
  Object.freeze({
    kind: "error",
    error: Object.freeze({ code, message, suggestions: Object.freeze(suggestions) }),
  });

/**
 * @param {string} command
 * @param {Action} action
 * @param {string} [text]
 * @returns {CommandResult}
 */
const runResult = (command, action, text) =>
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
 * @param {string} word
 */
const commandsWithPrefix = (word, hidden = /** @type {readonly string[]} */ ([])) => [
  ...new Set(
    [...byWord]
      .filter(
        ([w, c]) => w.startsWith(word) && !c.exact && !idsOf(c).some((id) => hidden.includes(id)),
      )
      .map(([, c]) => c),
  ),
];

/**
 * Parse one command line (with or without leading colons, which Vim also accepts).
 * @param {string} line
 * @param {{ hidden?: readonly string[] }} [options]  action ids whose commands and names do
 *   not exist now (an unfinished feature's, while its pref is off)
 * @returns {CommandResult}
 */
// Stryker disable next-line ArrayDeclaration: a default naming no action id hides nothing, as [] does
export function parseCommandLine(line, { hidden = [] } = {}) {
  const m = /^[\s:]*([^\s:]\S*)([\s\S]*)$/.exec(line);
  if (!m) return Object.freeze({ kind: "empty" });
  const word = /** @type {string} */ (m[1]).toLowerCase();
  const raw = /** @type {string} */ (m[2]).trim();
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
      if (raw) return unexpected(word);
      /** @type {Action} */
      const action = { id: def.id };
      if (def.arg !== undefined) action.arg = def.arg;
      return runResult(word, action);
    }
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
  }
  if (!command) {
    const words = hidden.length ? ALL_WORDS.filter((w) => !isHidden(w, hidden)) : ALL_WORDS;
    const prefixed = words.filter((w) => w.startsWith(word)).slice(0, 3);
    const near = word.length <= MAX_SUGGEST ? closest(word, words) : undefined;
    const suggestions = prefixed.length ? prefixed : near ? [near] : [];
    return fail("unknown-command", `not a command: "${word}"`, suggestions);
  }

  if (command.argument === "none" && raw) {
    return unexpected(
      command.name,
      command.name === "map" ? "; bindings are set in config.toml" : "",
    );
  }
  if (command.argument === "required" && !text) {
    return fail("missing-argument", `:${command.name} needs an argument`);
  }
  if (command.name === "tab") return tabCommand(raw);
  if (command.name === "sleep") return sleepCommand(raw);
  const id = text && command.textAction ? command.textAction : command.action;
  return runResult(command.name, { id }, command.text ?? text);
}

/**
 * @param {string} name
 * @param {string} [hint]
 */
const unexpected = (name, hint = "") =>
  fail("unexpected-argument", `:${name} takes no argument${hint}`);

/**
 * Subsequence match: the span of `text` the letters of `word` cover, or -1.
 * @param {string} word
 * @param {string} text
 * @returns {{ span: number, start: number } | null}
 */
function fuzzy(word, text) {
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

/** @type {Candidate[]} */
const CANDIDATES = [
  ...COMMANDS.flatMap((c) => [
    { value: c.name, kind: /** @type {const} */ ("command"), description: c.description },
    ...c.aliases.map((a) => ({
      value: a,
      kind: /** @type {const} */ ("command"),
      description: `${c.description} (short for :${c.name})`,
    })),
  ]),
  // An action whose name is a command running that same action would only repeat its row (#1414).
  // Stryker disable next-line OptionalChaining: every ACTION_NAMES entry resolves
  ...ACTION_NAMES.filter((name) => byWord.get(name)?.action !== resolveActionName(name)?.id).map(
    (name) => ({
      value: name,
      kind: /** @type {const} */ ("action"),
      description: /** @type {import("./actions.mjs").ActionDef} */ (
        ACTIONS.find((a) => a.name === name)
      ).description,
    }),
  ),
].map((c) => Object.freeze(c));

/**
 * What each `:api` subcommand does, by its first word, for the line under its candidate: a list
 * that said only "API command" left `record` and `export` among a dozen words to guess.
 * @type {Readonly<Record<string, string>>}
 */
const API_SUBCOMMANDS = Object.freeze({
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
 * @param {string} words  the candidate after `api `
 * @returns {string}
 */
function describeApi(words) {
  const w = words.trim();
  if (w === "record stop") return "end the recording";
  if (w === "refresh") return "download every description again";
  if (/^token \S+ --forget$/.test(w)) return "remove a service's token";
  const verb = w.split(" ")[0] ?? "";
  // The fallback covers a word added to the host's list before it gets a description here.
  return Object.hasOwn(API_SUBCOMMANDS, verb)
    ? /** @type {string} */ (API_SUBCOMMANDS[verb])
    : "API command";
}

/**
 * Commands that complete their argument: the list of names the host passes (its key in
 * `args`), or a fixed list core knows (`fixed`), and what a candidate says it is (`kind`, or
 * `describe` of the candidate when it differs from one to the next).
 * @type {Readonly<Record<string, { names: string, kind: string, fixed?: readonly string[],
 *   describe?: (name: string) => string }>>}
 */
const ARGUMENT_KINDS = Object.freeze({
  addon: { names: "addon", kind: "add-on" },
  firefox: { names: "firefox", kind: "Firefox command" },
  // docs/specs/search-engines.md, decision 11: `@alias`, while it is the only word.
  open: { names: "search", kind: "search engine" },
  tabnew: { names: "search", kind: "search engine" },
  layout: { names: "layout", kind: "layout", fixed: LAYOUTS },
  sleep: { names: "sleep", kind: "every workspace", fixed: ["all"] },
  private: { names: "private", kind: "private workspace", fixed: ["close"] },
  // docs/specs/temporary-containers.md behaviour 2: a split with a temporary pane.
  tmp: { names: "tmp", kind: "temporary pane", fixed: TEMPORARY_SPLIT_WORDS },
  // Only the words the host offers: export, export! and forget while bookmarks.toml is on.
  bookmarks: { names: "bookmarksfile", kind: "bookmarks file" },
  // The two a first-time user reaches for, then back to following the system.
  theme: { names: "theme", kind: "appearance", fixed: ["dark", "light", "system"] },
  toolbar: { names: "toolbar", kind: "toolbar", fixed: TOOLBAR_WORDS },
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
});

/**
 * Candidates for a command's argument (`:addon bit` → `addon Bitwarden`): `names` matched
 * fuzzily (the pickers' scoring), best first; a blank argument lists them all in order.
 * @param {string} command  the command word as typed (`ws`, `workspace`)
 * @param {string} kind     what a candidate is, for its description
 * @param {string} text  the argument typed so far
 * @param {readonly string[]} names
 * @param {(name: string) => string} [describe]  a candidate's own description, in place of `kind`
 * @returns {Candidate[]}
 */
function argumentCandidates(command, kind, text, names, describe) {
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
    Object.freeze({
      value: `${command} ${name}`,
      kind: /** @type {const} */ ("argument"),
      description: describe ? describe(name) : kind,
      label: name,
    }),
  );
}

/**
 * `:tab ` lists the workspace's tabs by number, each with its title (`args.tab`, in tab order):
 * digits keep the numbers they begin, other text the titles it matches fuzzily, best first.
 * @param {string} command  as typed (`tab`, `tabnext`)
 * @param {string} text
 * @param {readonly string[]} titles
 * @returns {Candidate[]}
 */
function tabCandidates(command, text, titles) {
  const t = text.trim();
  const numbered = titles.map((title, i) => ({ n: String(i + 1), title }));
  const shown = /^\d+$/.test(t)
    ? numbered.filter((r) => r.n.startsWith(t))
    : t
      ? numbered
          .flatMap((r) => {
            const m = scoreField(r.title, t);
            return m ? [{ r, score: m.score }] : [];
          })
          .sort((a, b) => b.score - a.score)
          .map((x) => x.r)
      : numbered;
  return shown.map(({ n, title }) =>
    Object.freeze({
      value: `${command} ${n}`,
      kind: /** @type {const} */ ("argument"),
      description: title,
      label: n,
    }),
  );
}

/**
 * `:open @g` → `open @gh ` (search-engines decision 11): the aliases starting with the one word
 * typed, each with its engine, the words to follow after the space.
 * @param {string} command
 * @param {string} text
 * @param {readonly AliasCompletion[]} aliases  from searchCompletions
 * @returns {Candidate[]}
 */
function aliasCandidates(command, text, aliases) {
  if (!/^@\S*$/.test(text)) return [];
  const typed = text.toLowerCase();
  return aliases
    .filter((a) => a.name.startsWith(typed))
    .map((a) =>
      Object.freeze({
        value: `${command} ${a.name} `,
        kind: /** @type {const} */ ("argument"),
        description: a.description,
        label: a.name,
      }),
    );
}

/**
 * Completion candidates for the command word, or for the argument of a command that completes
 * one, from the names the host passes in `args` (`{ addon: [...], workspace: [...] }`, and
 * `search`: the `@aliases` with their engines).
 * @param {string} line
 * @param {{ limit?: number, args?: CompletionArgs, hidden?: readonly string[] }} [options]
 *   `hidden`: action ids whose commands are left out (parseCommandLine)
 * @returns {{ word: string, candidates: Candidate[] }}
 */
// Stryker disable next-line ArrayDeclaration: a default naming no action id hides nothing, as [] does
export function completeCommandLine(line, { limit = 20, args = {}, hidden = [] } = {}) {
  const rest = line.replace(/^[\s:]*/, "");
  const m = /^(\S*)(\s?)/.exec(rest);
  // Stryker disable next-line OptionalChaining,StringLiteral: the pattern matches every string, so `m[1]` is a string
  const word = (m?.[1] ?? "").toLowerCase();
  // Stryker disable next-line OptionalChaining: the pattern matches every string, so `m` is set
  if (m?.[2]) {
    const entry = byWord.get(word);
    // A hidden command (an unfinished feature's) completes no argument, as it does not run.
    const command = entry && !isHidden(word, hidden, "command") ? entry.name : undefined;
    if (command === "tab") {
      const text = rest.slice(/** @type {string} */ (m[1]).length + 1);
      const titles = /** @type {readonly string[]} */ (args.tab ?? []);
      return { word, candidates: tabCandidates(word, text, titles).slice(0, limit) };
    }
    // Stryker disable next-line LogicalOperator: no command name is an Object.prototype key: spec is undefined, as null
    const spec = command && Object.hasOwn(ARGUMENT_KINDS, command) ? ARGUMENT_KINDS[command] : null;
    const names =
      spec && Object.hasOwn(args, spec.names)
        ? /** @type {readonly string[]} */ (args[spec.names])
        : (spec?.fixed ?? undefined);
    if (!spec || !names) return { word, candidates: [] };
    const text = rest.slice(/** @type {string} */ (m[1]).length + 1);
    if (spec.names === "search") {
      return {
        word,
        candidates: aliasCandidates(
          word,
          text,
          // Stryker disable next-line ArrayDeclaration: only reached when args.search is set (it is `names`)
          /** @type {readonly AliasCompletion[]} */ (args.search ?? []),
        ).slice(0, limit),
      };
    }
    return {
      word,
      candidates: argumentCandidates(word, spec.kind, text, names, spec.describe).slice(0, limit),
    };
  }
  /** @type {Candidate[]} */
  const exact = [];
  /** @type {Candidate[]} */
  const prefix = [];
  /** @type {Array<{ c: Candidate, span: number, start: number }>} */
  const loose = [];
  CANDIDATES.forEach((c) => {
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

/**
 * @param {{ limit?: number }} [options]
 * @returns {History}
 */
export function createHistory({ limit = 100 } = {}) {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`history limit must be a positive integer, got ${limit}`);
  }
  return Object.freeze({ entries: Object.freeze([]), limit, index: null, draft: "" });
}

/**
 * Store an executed line: trimmed, once (the newest copy), at most `limit` lines; never an
 * `:api token` line.
 * @param {History} h
 * @param {string} line
 * @returns {History}
 */
export function pushHistory(h, line) {
  const l = line.trim();
  // No `:api token` line is kept (docs/specs/agent-apis.md behaviour 5): a token pasted there,
  // after the name or in its place, would come back with Up, and one shaped like a name cannot
  // be told from it. Parsed as the command line parses it, so an abbreviation (`:ap`) or another
  // case is caught too.
  const parsed = parseCommandLine(l);
  if (
    parsed.kind === "run" &&
    parsed.command === "api" &&
    /^token(?:\s|$)/i.test((parsed.text ?? "").trim())
  ) {
    return Object.freeze({ ...h, index: null, draft: "" });
  }
  const entries = l ? [...h.entries.filter((e) => e !== l), l].slice(-h.limit) : h.entries;
  return Object.freeze({ ...h, entries: Object.freeze(entries), index: null, draft: "" });
}

/**
 * Up: the next older entry starting with the draft (the line as it was before the first Up).
 * @param {History} h
 * @param {string} current
 * @returns {{ history: History, text: string }}
 */
export function historyPrevious(h, current) {
  const draft = h.index === null ? current : h.draft;
  const from = h.index === null ? h.entries.length - 1 : h.index - 1;
  for (let i = from; i >= 0; i--) {
    const e = /** @type {string} */ (h.entries[i]);
    if (e.startsWith(draft)) return { history: Object.freeze({ ...h, index: i, draft }), text: e };
  }
  return { history: h, text: current };
}

/**
 * Down: the next newer matching entry, or past the newest the draft.
 * @param {History} h
 * @param {string} current
 * @returns {{ history: History, text: string }}
 */
export function historyNext(h, current) {
  if (h.index === null) return { history: h, text: current };
  for (let i = h.index + 1; i < h.entries.length; i++) {
    const e = /** @type {string} */ (h.entries[i]);
    if (e.startsWith(h.draft)) return { history: Object.freeze({ ...h, index: i }), text: e };
  }
  return { history: resetHistoryCursor(h), text: h.draft };
}

/**
 * After Enter or Esc: stop browsing.
 * @param {History} h
 * @returns {History}
 */
export function resetHistoryCursor(h) {
  return Object.freeze({ ...h, index: null, draft: "" });
}

/**
 * @typedef {object} ArrowState
 * @property {string} line              the input's text
 * @property {number} shown             candidates the list holds (the cycle's while one runs)
 * @property {number | null} selected   the selected row while Up / Down or Tab cycle, else null
 * @property {boolean} browsing         an Up has recalled a history line, with no edit since
 */

/**
 * Up / Down on the command line (docs/specs/cmdline-arrow-completion.md, #1222): whether the
 * key walks history or the completion list. Down with typed text and a list selects its first
 * row, as Tab; in the list Down moves on (wrapping, as Tab) and Up back, and Up on the first row
 * leaves the list for the typed text. Otherwise history: an empty line, a line with no matches,
 * Up before the list is entered (Vim's prefix search), and Down while a recalled line is shown.
 * @param {ArrowState} state
 * @param {1 | -1} direction  Down 1, Up -1
 * @returns {{ kind: "history" } | { kind: "select", index: number } | { kind: "leave" }}
 */
export function cmdlineArrow({ line, shown, selected, browsing }, direction) {
  if (selected !== null && shown > 0) {
    if (direction > 0) return { kind: "select", index: (selected + 1) % shown };
    return selected === 0 ? { kind: "leave" } : { kind: "select", index: selected - 1 };
  }
  const typed = line.replace(/^[\s:]*/, "") !== "";
  if (direction > 0 && typed && shown > 0 && !browsing) return { kind: "select", index: 0 };
  return { kind: "history" };
}

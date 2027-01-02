import { describe, test, expect } from "vitest";
import {
  COMMANDS,
  PENDING_ACTIONS,
  parseCommandLine,
  completeCommandLine,
  createHistory,
  pushHistory,
  historyPrevious,
  historyNext,
  resetHistoryCursor,
  parseToolbarCommand,
  parseStatusbarCommand,
  parseBookmarksToolbarCommand,
  parseSettingsCommand,
  cmdlineArrow,
  noTabText,
  parseTabMove,
} from "../src/keys/cmdline.ts";
import { ACTIONS, getAction } from "../src/keys/actions.ts";
import type { History } from "../src/keys/cmdline.ts";

/** The error a command line gives; throws when it gives none. */
const errorOf = (text: string, options?: Parameters<typeof parseCommandLine>[1]) => {
  const r = parseCommandLine(text, options);
  if (r.kind !== "error") throw new Error(`${text} parsed as ${r.kind}`);
  return r.error;
};

const run = (command: string, id: string, extra: { arg?: number; text?: string } = {}) => ({
  kind: "run",
  command,
  action: { id, ...(extra.arg !== undefined ? { arg: extra.arg } : {}) },
  ...(extra.text !== undefined ? { text: extra.text } : {}),
});

describe("parseCommandLine: the Vim-style commands", () => {
  test.each([
    [":tabnew", run("tabnew", "tab.new")],
    ["tabnew https://x.org/?q=1", run("tabnew", "tab.new", { text: "https://x.org/?q=1" })],
    [':tabrename "my  tab"', run("tabrename", "tab.rename", { text: "my  tab" })],
    [":tabrename my   tab ", run("tabrename", "tab.rename", { text: "my   tab" })],
    [":tabrename Juuso's tab", run("tabrename", "tab.rename", { text: "Juuso's tab" })],
    [":open https://x.com/?q=it's", run("open", "page.open", { text: "https://x.com/?q=it's" })],
    [":tabrename 'my tab'", run("tabrename", "tab.rename", { text: "my tab" })],
    [':workspace "my ws"', run("workspace", "workspace.switch", { text: "my ws" })],
    [':tabrename "a" and "b"', run("tabrename", "tab.rename", { text: '"a" and "b"' })],
    [':tabrename "oops', run("tabrename", "tab.rename", { text: '"oops' })],
    [":tabrename '", run("tabrename", "tab.rename", { text: "'" })],
    ["::q", run("q", "pane.close")],
    [" :: :tabnew x", run("tabnew", "tab.new", { text: "x" })],
    [":tabrename", run("tabrename", "tab.rename")],
    [":q", run("q", "pane.close")],
    [":quit", run("q", "pane.close")],
    [":vsplit", run("vsplit", "pane.split_vertical")],
    [":vs", run("vsplit", "pane.split_vertical")],
    [":split", run("split", "pane.split_horizontal")],
    [":sp", run("split", "pane.split_horizontal")],
    [":wsnext", run("wsnext", "workspace.next")],
    [":wsprev", run("wsprev", "workspace.previous")],
    [":workspace", run("workspace", "workspace.picker")],
    [":workspace work", run("workspace", "workspace.switch", { text: "work" })],
    // Sub-specs 4a/4b (m3-workspace-lifecycle, m3-workspace-move).
    [":wsnew shop", run("wsnew", "workspace.new", { text: "shop" })],
    // Issue #2674: without a name, `:wsnew` names the workspace itself (ws-1, ws-2, ...).
    [":wsnew", run("wsnew", "workspace.new_unnamed")],
    [":wa", run("wsnew", "workspace.new_unnamed")],
    [":wsrename market", run("wsrename", "workspace.rename", { text: "market" })],
    [":wsrename", run("wsrename", "workspace.rename")],
    [":wsdelete", run("wsdelete", "workspace.close")],
    [":wsdelete shop", run("wsdelete", "workspace.close", { text: "shop" })],
    [":wsmove 2", run("wsmove", "workspace.move_tab", { text: "2" })],
    [":wsmove", run("wsmove", "workspace.move_tab")],
    [":move_to_workspace", run("move_to_workspace", "workspace.move_tab")],
    // workspace-routing: list the rules, add one for this site, move the tab where its rule says.
    [":route", run("route", "workspace.route")],
    [":route add work", run("route", "workspace.route", { text: "add work" })],
    [":route move", run("route", "workspace.route", { text: "move" })],
    [":route_rules", run("route_rules", "workspace.route")],
    // docs/specs/private-workspace.md decision 2: toggles; `close` closes it after y/N.
    [":private", run("private", "workspace.private")],
    [":priv", run("private", "workspace.private")],
    [":private close", run("private", "workspace.private", { text: "close" })],
    [":private_workspace", run("private_workspace", "workspace.private")],
    // docs/specs/temporary-containers.md behaviour 1: a new tab in a new temporary container.
    [":tmp", run("tmp", "workspace.temporary_tab")],
    [":temporary", run("tmp", "workspace.temporary_tab")],
    [":tmp example.com", run("tmp", "workspace.temporary_tab", { text: "example.com" })],
    [":temporary cats", run("tmp", "workspace.temporary_tab", { text: "cats" })],
    [":temporary_tab", run("temporary_tab", "workspace.temporary_tab")],
    // Behaviour 2: the host reads these words as a split with a temporary pane.
    [":tmp vsplit", run("tmp", "workspace.temporary_tab", { text: "vsplit" })],
    [":tmp vs", run("tmp", "workspace.temporary_tab", { text: "vs" })],
    [":tmp split", run("tmp", "workspace.temporary_tab", { text: "split" })],
    // Decision 14 (since changed): a pane along the longer side, as ctrl+b t opens.
    [":tmp pane", run("tmp", "workspace.temporary_tab", { text: "pane" })],
    [":temporary_pane", run("temporary_pane", "workspace.temporary_pane")],
    // docs/specs/agent-apis.md behaviour 26: the services, or one description downloaded again.
    [":api", run("api", "api.command")],
    [":api refresh petstore", run("api", "api.command", { text: "refresh petstore" })],
    [":api_command", run("api_command", "api.command")],
    [":temporary sp", run("tmp", "workspace.temporary_tab", { text: "sp" })],
    [":ls", run("ls", "goto.picker")],
    // docs/specs/tab-search.md decision 2: tab search, with the text as its query.
    [":tabsearch", run("tabsearch", "goto.picker")],
    [":ts", run("tabsearch", "goto.picker")],
    [":tabsearch jira 412", run("tabsearch", "goto.picker", { text: "jira 412" })],
    // Vim's :b {name} goes to a buffer by name: here, tab search with the name typed.
    [":b", run("tabsearch", "goto.picker")],
    [":b jira", run("tabsearch", "goto.picker", { text: "jira" })],
    // docs/specs/live-grep.md decision 2: with text opens with that query; alone resumes.
    [":grep", run("grep", "grep.resume")],
    [":grep retry budget", run("grep", "grep.open", { text: "retry budget" })],
    [":live_grep", run("live_grep", "grep.open")],
    [":sidebar", run("sidebar", "sidebar.toggle")],
    // docs/specs/tab-line.md decision 6: shows or hides the tab line until restart.
    [":tabline", run("tabline", "tabline.toggle")],
    [":toggle_tabline", run("toggle_tabline", "tabline.toggle")],
    [":map", run("map", "help.show")],
    [":help", run("help", "help.show")],
    [":h", run("help", "help.show")],
    [":source", run("source", "config.reload")],
    [":source ~/work.toml", run("source", "config.reload", { text: "~/work.toml" })],
    [':so "my config.toml"', run("source", "config.reload", { text: "my config.toml" })],
    [":config", run("config", "config.edit")],
    [":edit_config", run("edit_config", "config.edit")],
    // docs/specs/theme-appearance.md B3: bare :theme switches dark <-> light in the host.
    [":theme", run("theme", "theme.appearance")],
    [":theme light", run("theme", "theme.appearance", { text: "light" })],
    [":theme_appearance", run("theme_appearance", "theme.appearance")],
    // docs/specs/toolbar-toggle.md decision 2: toggles; show / hide set a known state.
    [":toolbar", run("toolbar", "toolbar.toggle")],
    [":toolbar show", run("toolbar", "toolbar.toggle", { text: "show" })],
    [":toolbar hide", run("toolbar", "toolbar.toggle", { text: "hide" })],
    [":toggle_toolbar", run("toggle_toolbar", "toolbar.toggle")],
    [":show_toolbar", run("show_toolbar", "toolbar.show")],
    [":hide_toolbar", run("hide_toolbar", "toolbar.hide")],
    // docs/specs/statusbar-hide.md behaviour 8: toggles; always / auto set a known state.
    [":statusbar", run("statusbar", "statusbar.toggle")],
    [":statusbar always", run("statusbar", "statusbar.toggle", { text: "always" })],
    [":statusbar auto", run("statusbar", "statusbar.toggle", { text: "auto" })],
    [":toggle_statusbar", run("toggle_statusbar", "statusbar.toggle")],
    // docs/specs/bookmarks-toolbar-hidden.md decision 5: Firefox's toggle; a word sets a state.
    [":bookmarkstoolbar", run("bookmarkstoolbar", "browser.bookmarks_toolbar")],
    [
      ":bookmarkstoolbar show",
      run("bookmarkstoolbar", "browser.bookmarks_toolbar", { text: "show" }),
    ],
    [
      ":bookmarkstoolbar newtab",
      run("bookmarkstoolbar", "browser.bookmarks_toolbar", { text: "newtab" }),
    ],
    // docs/specs/vimma-mcp.md decision 29 D: full control for a while.
    [":control", run("control", "control.command")],
    [":control on 15", run("control", "control.command", { text: "on 15" })],
    [":control off", run("control", "control.command", { text: "off" })],
    [":agent_prompt", run("agent_prompt", "mcp.answer")],
    [":about", run("about", "tab.new", { text: "about:vimma" })],
    [":vimma", run("about", "tab.new", { text: "about:vimma" })],
    // Issue #2533: the bug form, the feature form, and the version to read or copy.
    [":bug", run("bug", "app.report_bug")],
    [":feature", run("feature", "app.request_feature")],
    [":version", run("version", "app.version")],
    [":ver", run("version", "app.version")],
    [":open example.com", run("open", "page.open", { text: "example.com" })],
    ["  :  open   example.com  ", run("open", "page.open", { text: "example.com" })],
    [":TABNEW", run("tabnew", "tab.new")],
    // docs/specs/downloads.md decision 2.
    [":downloads", run("downloads", "downloads.picker")],
    // docs/specs/pdf-mode.md decision 21: the PDF layouts zathura keeps on Vimma's keys.
    [":rotate", run("rotate", "pdf.rotate")],
    [":dual", run("dual", "pdf.dual_page")],
    [":present", run("present", "pdf.presentation")],
    [":pdf_page_top", run("pdf_page_top", "pdf.page_top")],
    [":show_link_target", run("show_link_target", "hint.show_target")],
  ])("%j", (text, expected) => {
    expect(parseCommandLine(text)).toEqual(expected);
  });

  test.each([
    [":open", "missing-argument"],
    [':open ""', "missing-argument"],
    [":open ''", "missing-argument"],
    [":open    ", "missing-argument"],
    [":q now", "unexpected-argument"],
    [":map j k", "unexpected-argument"],
    [":ls x", "unexpected-argument"],
    [":about x", "unexpected-argument"],
    [":config work.toml", "unexpected-argument"],
  ])("%j → %s", (text, code) => {
    const r = parseCommandLine(text);
    expect(r.kind).toBe("error");
    if (r.kind !== "error") return;
    expect(r.error.code).toBe(code);
    expect(r.error.message).toEqual(expect.any(String));
    expect(r.error.suggestions).toEqual(expect.any(Array));
  });

  test(":map with arguments says bindings live in config.toml", () => {
    expect(errorOf(":map j k").message).toMatch(/config\.toml/);
  });

  test.each(["", ":", "  :  ", "::"])("%j is empty", (text) => {
    expect(parseCommandLine(text)).toEqual({ kind: "empty" });
  });
});

describe("parseCommandLine: actions, abbreviations, errors", () => {
  test.each([
    [":scroll_down", run("scroll_down", "scroll.down")],
    [":tab.next", run("tab.next", "tab.next")],
    [":select_tab_3", run("select_tab_3", "tab.goto", { arg: 3 })],
    [":prev_workspace", run("prev_workspace", "workspace.previous")],
  ])("%j runs the action", (text, expected) => {
    expect(parseCommandLine(text)).toEqual(expected);
  });

  test("actions take no arguments", () => {
    expect(errorOf(":scroll_down 3").code).toBe("unexpected-argument");
  });

  // Issue #2533: the new names take no abbreviation that ran, or was refused, before them.
  test(":f, :b and :bu run what they did; :v stays ambiguous", () => {
    expect(parseCommandLine(":f cmd_print")).toEqual(
      run("firefox", "firefox.command", { text: "cmd_print" }),
    );
    expect(parseCommandLine(":b")).toEqual(run("tabsearch", "goto.picker"));
    expect(parseCommandLine(":bu")).toEqual(run("bug", "app.report_bug"));
    expect(errorOf(":v").code).toBe("ambiguous-command");
    expect(errorOf(":fe")).toMatchObject({
      code: "unknown-command",
      suggestions: ["feature"],
    });
  });

  test("an ambiguous dotted id is unknown", () => {
    expect(errorOf(":tab.goto").code).toBe("unknown-command");
  });

  test.each([
    [":tabr x", run("tabrename", "tab.rename", { text: "x" })],
    [":wsn", run("wsnext", "workspace.next")],
    [":sideb", run("sidebar", "sidebar.toggle")],
  ])("%j is a unique prefix", (text, expected) => {
    expect(parseCommandLine(text)).toEqual(expected);
  });

  test(":w is ambiguous and lists the candidates", () => {
    const r = errorOf(":w");
    expect(r.code).toBe("ambiguous-command");
    expect([...r.suggestions].sort()).toEqual([
      "wake",
      "whatsnew",
      "workspace",
      "workspaces",
      "wsdelete",
      "wsmove",
      "wsnew",
      "wsnext",
      "wsprev",
      "wsrename",
    ]);
    // docs/specs/whats-new.md: while its feature is off, :whatsnew is no candidate.
    const hidden = parseCommandLine(":w", { hidden: ["app.whats_new"] });
    expect(hidden.kind === "error" && hidden.error.suggestions).not.toContain("whatsnew");
  });

  // docs/specs/tutor.md behaviours 1 and 7: `:tutor [N]`, `:tutorial` the same command, and
  // neither while its feature is off.
  test(":tutor and :tutorial run app.tutor with the lesson as text; hidden, neither exists", () => {
    expect(parseCommandLine(":tutor")).toEqual(run("tutor", "app.tutor"));
    expect(parseCommandLine(":tutor 5")).toEqual(run("tutor", "app.tutor", { text: "5" }));
    expect(parseCommandLine(":tutorial")).toEqual(run("tutor", "app.tutor"));
    expect(parseCommandLine(":tutorial 3")).toEqual(run("tutor", "app.tutor", { text: "3" }));
    const words = (opts?: Parameters<typeof completeCommandLine>[1]) =>
      completeCommandLine(":tut", opts).candidates.map((c) => c.value);
    expect(words()).toContain("tutor");
    const hidden = { hidden: ["app.tutor"] };
    expect(errorOf(":tutor", hidden).code).toBe("unknown-command");
    expect(errorOf(":tutorial 2", hidden).code).toBe("unknown-command");
    expect(words(hidden)).not.toContain("tutor");
  });

  test(":tabnwe is unknown and suggests tabnew", () => {
    const r = errorOf(":tabnwe");
    expect(r.code).toBe("unknown-command");
    expect(r.suggestions).toEqual(["tabnew"]);
    expect(r.message).toContain("tabnwe");
  });

  test(":scroll_dwn suggests scroll_down", () => {
    expect(errorOf(":scroll_dwn").suggestions).toEqual(["scroll_down"]);
  });

  test("an unknown word with no near match suggests nothing", () => {
    expect(errorOf(":xyzzyplugh").suggestions).toEqual([]);
  });

  test("results are frozen", () => {
    const r = parseCommandLine(":tabnew x");
    expect(Object.isFrozen(r)).toBe(true);
    expect(r.kind === "run" && Object.isFrozen(r.action)).toBe(true);
  });
});

describe("command table", () => {
  const ids = new Set(ACTIONS.map((a) => a.id));

  test("every command maps to an action in actions.mjs or in PENDING_ACTIONS", () => {
    for (const c of COMMANDS) {
      for (const id of [c.action, c.textAction].flatMap((a) => (a ? [a] : []))) {
        expect(ids.has(id) || PENDING_ACTIONS.includes(id), `${c.name} → ${id}`).toBe(true);
      }
    }
  });

  test(":q's action says the last pane closes the tab", () => {
    expect(getAction("break_pane")?.description).toBe(
      "Take the pane out of the split (its tab stays open); the last pane closes the tab",
    );
    expect(COMMANDS.find((c) => c.name === "q")?.description).toBe(
      "Take the pane out of the split (the last pane closes the tab)",
    );
  });

  test("PENDING_ACTIONS are exactly the missing ones, not yet in actions.mjs", () => {
    // :agent's action came with its key, ctrl+b i (docs/specs/builtin-agent.md B13).
    expect(PENDING_ACTIONS).toEqual([]);
    for (const id of PENDING_ACTIONS) expect(ids.has(id)).toBe(false);
  });

  test(":open's page.open is an action now (m1-cmdline): open_url, unbound by default", () => {
    expect(getAction("open_url")).toMatchObject({ id: "page.open", group: "Navigation" });
  });

  test("command names and aliases are unique and every command has a description", () => {
    const names = COMMANDS.flatMap((c) => [c.name, ...c.aliases]);
    expect(new Set(names).size).toBe(names.length);
    for (const c of COMMANDS) expect(c.description.length).toBeGreaterThan(0);
  });
});

describe("completeCommandLine", () => {
  const values = (text: string, opts?: { limit?: number }) =>
    completeCommandLine(text, opts).candidates.map((c) => c.value);

  test("tab → tab itself, then the other tab commands, then actions", () => {
    const v = values(":tab");
    expect(v.slice(0, 8)).toEqual([
      "tab",
      "tabnew",
      "tabrename",
      "tabnext",
      "tabmove",
      "tabduplicate",
      "tabsearch",
      "tabline",
    ]);
    expect(completeCommandLine(":tab").word).toBe("tab");
    expect(completeCommandLine(":tab").candidates[8]?.kind).toBe("action");
  });

  test("a command and an action of one word that run the same action show once (#1414)", () => {
    for (const word of ["setup", "restart", "settings"]) {
      const rows = completeCommandLine(`:${word}`).candidates.filter((c) => c.value === word);
      expect(rows.map((c) => c.kind)).toEqual(["command"]);
    }
    // Different actions keep both rows: :quit closes a pane, the quit action quits Vimma.
    const quit = completeCommandLine(":quit").candidates.filter((c) => c.value === "quit");
    expect(quit.map((c) => c.kind)).toEqual(["command", "action"]);
  });

  test("wsp → wsprev", () => {
    expect(values("wsp")[0]).toBe("wsprev");
    expect(values("::wsp")[0]).toBe("wsprev");
  });

  test("fuzzy scd → scroll_down before scroll_half_down", () => {
    const v = values(":scd");
    expect(v).toContain("scroll_down");
    expect(v.indexOf("scroll_down")).toBeLessThan(v.indexOf("scroll_half_down"));
  });

  test("prefix matches come before fuzzy matches", () => {
    const v = values(":sp");
    expect(v[0]).toBe("sp");
    const firstFuzzy = v.findIndex((x) => !x.startsWith("sp"));
    expect(v.slice(firstFuzzy).every((x) => !x.startsWith("sp"))).toBe(true);
  });

  test("an empty word lists commands then actions, cut at limit", () => {
    const all = completeCommandLine(":", { limit: 1000 }).candidates;
    const commandCount = COMMANDS.reduce((n, c) => n + 1 + c.aliases.length, 0);
    // setup, restart, settings (#1414), messages (#1686), tutor (docs/specs/tutor.md), version
    // (#2533) and guide (docs/specs/agent-help.md): their command runs the action of that name.
    expect(all).toHaveLength(commandCount + new Set(ACTIONS.map((a) => a.name)).size - 7);
    expect(all.slice(0, commandCount).every((c) => c.kind === "command")).toBe(true);
    expect(values("")).toHaveLength(20);
    expect(values("", { limit: 3 })).toEqual(["open", "tabnew", "tabrename"]);
  });

  test("case-insensitive", () => {
    expect(values("TABN")[0]).toBe("tabnew");
  });

  test("after the command word there is nothing to complete", () => {
    expect(completeCommandLine(":tabnew x")).toEqual({ word: "tabnew", candidates: [] });
    expect(completeCommandLine(":tabnew ").candidates).toEqual([]);
  });

  test("each candidate has a description; an alias says what it is short for", () => {
    for (const c of completeCommandLine("", { limit: 1000 }).candidates) {
      expect(c.description.length).toBeGreaterThan(0);
    }
    const vs = completeCommandLine(":vs").candidates.find((c) => c.value === "vs");
    expect(vs?.description).toContain("vsplit");
  });

  test(":theme completes dark, light and system", () => {
    expect(values(":theme ")).toEqual(["theme dark", "theme light", "theme system"]);
    expect(values(":theme li")).toEqual(["theme light"]);
    const c = completeCommandLine(":theme sy").candidates[0];
    expect(c).toMatchObject({ label: "system", kind: "argument", description: "appearance" });
  });

  test(":tmp completes pane, vsplit and split (temporary-containers behaviour 2)", () => {
    expect(values(":tmp ")).toEqual(["tmp pane", "tmp vsplit", "tmp split"]);
    expect(values(":tmp pa")[0]).toBe("tmp pane");
    expect(values(":temporary vs")).toEqual(["temporary vsplit"]);
    const c = completeCommandLine(":tmp sp").candidates[0];
    expect(c).toMatchObject({ label: "split", kind: "argument", description: "temporary pane" });
    const hidden = ["workspace.temporary_tab"];
    expect(completeCommandLine(":tmp ", { hidden }).candidates).toEqual([]);
  });

  test(":settings completes its panes", () => {
    expect(values(":settings ")).toEqual([
      "settings home",
      "settings search",
      "settings privacy",
      "settings sync",
    ]);
    expect(values(":settings pri")).toEqual(["settings privacy"]);
    const c = completeCommandLine(":settings sy").candidates[0];
    expect(c).toMatchObject({ label: "sync", kind: "argument", description: "settings pane" });
  });

  test(":toolbar completes show and hide", () => {
    expect(values(":toolbar ")).toEqual(["toolbar show", "toolbar hide"]);
    expect(values(":toolbar hi")[0]).toBe("toolbar hide");
    const c = completeCommandLine(":toolbar sh").candidates[0];
    expect(c).toMatchObject({ label: "show", kind: "argument", description: "toolbar" });
  });

  test(":statusbar completes always and auto", () => {
    expect(values(":statusbar ")).toEqual(["statusbar always", "statusbar auto"]);
    expect(values(":statusbar au")[0]).toBe("statusbar auto");
    const c = completeCommandLine(":statusbar al").candidates[0];
    expect(c).toMatchObject({ label: "always", kind: "argument", description: "status bar" });
  });

  test(":bookmarkstoolbar completes show, hide and newtab", () => {
    expect(values(":bookmarkstoolbar ")).toEqual([
      "bookmarkstoolbar show",
      "bookmarkstoolbar hide",
      "bookmarkstoolbar newtab",
    ]);
    expect(values(":bookmarkstoolbar sho")).toEqual(["bookmarkstoolbar show"]);
    const c = completeCommandLine(":bookmarkstoolbar ne").candidates[0];
    expect(c).toMatchObject({
      label: "newtab",
      kind: "argument",
      description: "bookmarks toolbar",
    });
  });

  test("no match gives no candidates", () => {
    expect(values(":qqqqqqqq")).toEqual([]);
  });
});

describe(":settings [pane]", () => {
  test("parses to browser.settings, with the pane as text", () => {
    expect(parseCommandLine(":settings")).toEqual(run("settings", "browser.settings"));
    expect(parseCommandLine(":settings privacy")).toEqual(
      run("settings", "browser.settings", { text: "privacy" }),
    );
  });

  test("browser.settings is an action", () => {
    expect(getAction("settings")?.id).toBe("browser.settings");
  });

  test("the pane gives about:preferences' URL", () => {
    expect(parseSettingsCommand(undefined)).toEqual({ kind: "open", url: "about:preferences" });
    expect(parseSettingsCommand(" ")).toEqual({ kind: "open", url: "about:preferences" });
    expect(parseSettingsCommand("search")).toEqual({
      kind: "open",
      url: "about:preferences#search",
    });
    expect(parseSettingsCommand(" Privacy ")).toEqual({
      kind: "open",
      url: "about:preferences#privacy",
    });
    expect(parseSettingsCommand("home")).toHaveProperty("url", "about:preferences#home");
    expect(parseSettingsCommand("sync")).toHaveProperty("url", "about:preferences#sync");
  });

  test("an unknown pane is refused, with the nearest name", () => {
    expect(parseSettingsCommand("serch")).toEqual({
      kind: "refuse",
      text: ':settings takes home, search, privacy, sync or nothing: did you mean "search"?',
    });
    expect(parseSettingsCommand("zzzzzz")).toEqual({
      kind: "refuse",
      text: ":settings takes home, search, privacy, sync or nothing",
    });
  });
});

describe("parseToolbarCommand: :toolbar [show|hide]", () => {
  test("without text it toggles; show and hide set the state, in any case", () => {
    expect(parseToolbarCommand(undefined)).toEqual({ kind: "toggle" });
    expect(parseToolbarCommand("  ")).toEqual({ kind: "toggle" });
    expect(parseToolbarCommand("show")).toEqual({ kind: "show" });
    expect(parseToolbarCommand(" HIDE ")).toEqual({ kind: "hide" });
  });

  test("an unknown word is refused, with the closest name when one is close", () => {
    expect(parseToolbarCommand("hid")).toEqual({
      kind: "refuse",
      text: ':toolbar takes "show", "hide" or nothing: did you mean "hide"?',
    });
    expect(parseToolbarCommand("sideways")).toEqual({
      kind: "refuse",
      text: ':toolbar takes "show", "hide" or nothing',
    });
  });
});

// docs/specs/statusbar-hide.md behaviour 8.
describe("parseStatusbarCommand: :statusbar toggles, and takes always and auto", () => {
  test("without text it toggles; always and auto set the setting, in any case", () => {
    expect(parseStatusbarCommand(undefined)).toEqual({ kind: "toggle" });
    expect(parseStatusbarCommand("  ")).toEqual({ kind: "toggle" });
    expect(parseStatusbarCommand("always")).toEqual({ kind: "set", setting: "always" });
    expect(parseStatusbarCommand(" AUTO ")).toEqual({ kind: "set", setting: "auto" });
  });

  test("an unknown word is refused, with the closest name when one is close", () => {
    expect(parseStatusbarCommand("alwys")).toEqual({
      kind: "refuse",
      text: ':statusbar takes "always", "auto" or nothing: did you mean "always"?',
    });
    expect(parseStatusbarCommand("never")).toEqual({
      kind: "refuse",
      text: ':statusbar takes "always", "auto" or nothing',
    });
  });
});

describe("parseBookmarksToolbarCommand: :bookmarkstoolbar [show|hide|newtab]", () => {
  test("without text it toggles; each word sets its state, in any case", () => {
    expect(parseBookmarksToolbarCommand(undefined)).toEqual({ kind: "toggle" });
    expect(parseBookmarksToolbarCommand(" ")).toEqual({ kind: "toggle" });
    expect(parseBookmarksToolbarCommand("show")).toEqual({ kind: "set", setting: "shown" });
    expect(parseBookmarksToolbarCommand(" HIDE ")).toEqual({ kind: "set", setting: "hidden" });
    expect(parseBookmarksToolbarCommand("newtab")).toEqual({ kind: "set", setting: "newtab" });
  });

  test("an unknown word is refused, with the closest one when it is close", () => {
    const refusal = ':bookmarkstoolbar takes "show", "hide", "newtab" or nothing';
    expect(parseBookmarksToolbarCommand("shw")).toEqual({
      kind: "refuse",
      text: `${refusal}: did you mean "show"?`,
    });
    expect(parseBookmarksToolbarCommand("blue")).toEqual({ kind: "refuse", text: refusal });
  });
});

describe("history", () => {
  const push = (h: History, ...lines: string[]) => lines.reduce(pushHistory, h);

  test("push trims, drops empty lines, dedupes to newest, honours limit", () => {
    let h = push(createHistory({ limit: 3 }), "a", "  ", " b ", "c", "a");
    expect(h.entries).toEqual(["b", "c", "a"]);
    h = pushHistory(h, "d");
    expect(h.entries).toEqual(["c", "a", "d"]);
    expect(createHistory().limit).toBe(100);
  });

  test("Up walks back saving the draft; Down returns to it", () => {
    let h = push(createHistory(), "tabnew", "ls", "source");
    let out = historyPrevious(h, "");
    expect(out.text).toBe("source");
    out = historyPrevious(out.history, out.text);
    expect(out.text).toBe("ls");
    out = historyNext(out.history, out.text);
    expect(out.text).toBe("source");
    out = historyNext(out.history, out.text);
    expect(out.text).toBe("");
    expect(out.history.index).toBe(null);
  });

  test("Up recalls only lines starting with the draft, and does not wrap", () => {
    const h = push(createHistory(), "tabnew a", "ls", "tabnew b");
    let out = historyPrevious(h, "tab");
    expect(out.text).toBe("tabnew b");
    out = historyPrevious(out.history, out.text);
    expect(out.text).toBe("tabnew a");
    out = historyPrevious(out.history, out.text);
    expect(out.text).toBe("tabnew a");
    out = historyNext(out.history, out.text);
    expect(out.text).toBe("tabnew b");
    out = historyNext(out.history, out.text);
    expect(out.text).toBe("tab");
  });

  test("Up with no match keeps the current text; Down with no cursor returns it", () => {
    const h = push(createHistory(), "ls");
    expect(historyPrevious(h, "zz").text).toBe("zz");
    expect(historyNext(h, "typed")).toEqual({ history: h, text: "typed" });
    expect(historyPrevious(createHistory(), "x").text).toBe("x");
  });

  test("reset clears the cursor; push resets it too", () => {
    const h = push(createHistory(), "ls", "q");
    const up = historyPrevious(h, "").history;
    expect(up.index).not.toBe(null);
    expect(resetHistoryCursor(up)).toMatchObject({ index: null, draft: "" });
    expect(pushHistory(up, "x")).toMatchObject({ index: null, draft: "" });
  });

  test("histories are frozen and never mutated", () => {
    const h = createHistory();
    pushHistory(h, "a");
    expect(h.entries).toEqual([]);
    expect(Object.isFrozen(h)).toBe(true);
  });

  // docs/specs/agent-apis.md behaviour 5: a token pasted after `:api token <name>` by mistake is
  // refused, and the line is not kept for Up to bring back.
  test("no :api token line is kept, so a token typed there never comes back", () => {
    const h = push(
      createHistory(),
      "ls",
      "api token github ghp_secret",
      "  api   token gh x y",
      // A token typed in place of the name: refused or not, never kept.
      "api token GHP_Secret0123",
      "api token 0123456789abcdef0123456789abcdef",
      // An abbreviation or another case runs the same command.
      "ap token abcd1234",
      "API token x",
      "Api   TOKEN y",
    );
    expect(h.entries).toEqual(["ls"]);
    // A token that looks like a name cannot be told from one, so no :api token line is kept.
    expect(push(createHistory(), "api token github", "api token github --forget").entries).toEqual(
      [],
    );
    expect(push(createHistory(), "api", "api refresh github").entries).toEqual([
      "api",
      "api refresh github",
    ]);
  });

  test("an :api token line alone or quoted is not kept; token elsewhere in a line is", () => {
    expect(push(createHistory(), "api token", 'api " token ghp_x"').entries).toEqual([]);
    expect(push(createHistory(), "api github token", "open token").entries).toEqual([
      "api github token",
      "open token",
    ]);
  });

  test("an :api token line left out still ends browsing", () => {
    const up = historyPrevious(push(createHistory(), "ls"), "l").history;
    expect(up).toMatchObject({ index: 0, draft: "l" });
    expect(pushHistory(up, "api token x")).toEqual({ ...up, index: null, draft: "" });
  });

  test("a bad limit throws", () => {
    expect(() => createHistory({ limit: 0 })).toThrow(RangeError);
    expect(() => createHistory({ limit: 1.5 })).toThrow(RangeError);
  });
});

describe("workspace commands like Vim's buffer commands", () => {
  test.each([
    [":ws", run("workspace", "workspace.picker")],
    [":ws work", run("workspace", "workspace.switch", { text: "work" })],
    [":ws 2", run("workspace", "workspace.switch", { text: "2" })],
    [":ws #", run("workspace", "workspace.switch", { text: "#" })],
    [":wn", run("wsnext", "workspace.next")],
    [":wsn", run("wsnext", "workspace.next")],
    [":wp", run("wsprev", "workspace.previous")],
    [":wd", run("wsdelete", "workspace.close")],
    [":wd shop", run("wsdelete", "workspace.close", { text: "shop" })],
    [":wa shop", run("wsnew", "workspace.new", { text: "shop" })],
    [":workspaces", run("workspaces", "workspace.picker")],
    [":last_workspace", run("last_workspace", "workspace.last")],
  ])("%j", (text, expected) => {
    expect(parseCommandLine(text)).toEqual(expected);
  });

  test.each([":wn x", ":wp x", ":workspaces x"])("%j takes no argument", (text) => {
    expect(errorOf(text).code).toBe("unexpected-argument");
  });

  test("no command word is two commands' (aliases included)", () => {
    const words = COMMANDS.flatMap((c) => [c.name, ...c.aliases]);
    expect(new Set(words).size).toBe(words.length);
  });

  test("a command whose name begins every other match wins a shared prefix", () => {
    // :wor could be :workspace or :workspaces; Vim takes the shorter, so do we.
    expect(parseCommandLine(":wor")).toEqual(run("workspace", "workspace.picker"));
    expect(parseCommandLine(":workspac 2")).toEqual(
      run("workspace", "workspace.switch", { text: "2" }),
    );
    expect(parseCommandLine(":bookm")).toEqual(run("bookmark", "bookmark.add"));
    expect(parseCommandLine(":addo")).toEqual(run("addon", "addons.popup"));
    expect(parseCommandLine(":wsr")).toEqual(run("wsrename", "workspace.rename"));
    // still ambiguous when no candidate begins all the others
    expect(errorOf(":s").code).toBe("ambiguous-command");
  });

  test("Tab completes workspace names after :ws, :workspace, :wd, :wsdelete and :wsmove", () => {
    const names = ["work", "personal", "my ws"];
    const complete = (line: string) =>
      completeCommandLine(line, { args: { workspace: names } }).candidates;
    expect(complete(":ws ").map((c) => c.value)).toEqual(["ws work", "ws personal", "ws my ws"]);
    expect(complete(":ws per").map((c) => c.value)).toEqual(["ws personal"]);
    expect(complete(":ws per")[0]).toMatchObject({
      kind: "argument",
      label: "personal",
      description: "workspace",
    });
    expect(complete(":workspace wo").map((c) => c.value)).toEqual(["workspace work"]);
    expect(complete(":wd my").map((c) => c.value)).toEqual(["wd my ws"]);
    expect(complete(":wsdelete wo").map((c) => c.value)).toEqual(["wsdelete work"]);
    expect(complete(":wsmove wo").map((c) => c.value)).toEqual(["wsmove work"]);
    // :wa names a new workspace: nothing to complete
    expect(complete(":wa wo")).toEqual([]);
    // workspace names never complete :addon
    expect(completeCommandLine(":addon wo", { args: { workspace: names } }).candidates).toEqual([]);
  });
});

describe(":firefox (docs/specs/firefox-keys.md decision 5)", () => {
  test("runs firefox.command with the id as its text", () => {
    expect(parseCommandLine(":firefox Tools:Downloads")).toEqual(
      run("firefox", "firefox.command", { text: "Tools:Downloads" }),
    );
  });

  test("needs an id", () => {
    expect(parseCommandLine(":firefox")).toMatchObject({
      kind: "error",
      error: { code: "missing-argument" },
    });
  });

  test("Tab completes the window's ids the host supplies", () => {
    const { candidates } = completeCommandLine(":firefox down", {
      args: { firefox: ["Browser:Reload", "Tools:Downloads"] },
    });
    expect(candidates.map((c) => c.value)).toEqual(["firefox Tools:Downloads"]);
    expect(candidates[0]?.description).toBe("Firefox command");
  });
});

describe(":agent (docs/specs/builtin-agent.md Behaviour 14)", () => {
  test("runs agent.command, with its words as text", () => {
    expect(parseCommandLine(":agent")).toEqual(run("agent", "agent.command"));
    expect(parseCommandLine(":agent stop")).toEqual(
      run("agent", "agent.command", { text: "stop" }),
    );
  });

  test("a hidden action's commands do not exist: not run, not completed, not suggested", () => {
    const hidden = ["agent.command"];
    expect(parseCommandLine(":agent", { hidden })).toMatchObject({
      kind: "error",
      error: { code: "unknown-command" },
    });
    expect(parseCommandLine(":agent_command", { hidden })).toMatchObject({
      kind: "error",
      error: { code: "unknown-command" },
    });
    const error = errorOf(":agen", { hidden });
    expect(error.suggestions).not.toContain("agent");
    const words = completeCommandLine(":agen", { hidden }).candidates.map((c) => c.value);
    expect(words).not.toContain("agent");
    expect(words).not.toContain("agent_command");
    expect(completeCommandLine(":agen").candidates.map((c) => c.value)).toContain("agent");
  });

  test("a hidden command that is also an action's name runs that action (:downloads)", () => {
    // `downloads` is the picker's command and the Library action's name (docs/specs/downloads.md).
    const hidden = ["downloads.picker"];
    expect(parseCommandLine(":downloads", { hidden })).toEqual(
      run("downloads", "browser.downloads"),
    );
    const listed = completeCommandLine(":downloads", { hidden }).candidates;
    // The hidden picker command is not listed; `:downloadshow` and the actions it fuzzily
    // matches follow the Library action.
    expect(listed[0] && [listed[0].value, listed[0].kind]).toEqual(["downloads", "action"]);
    expect(listed.filter((c) => c.value === "downloads")).toHaveLength(1);
    expect(
      completeCommandLine(":downloads")
        .candidates.slice(0, 2)
        .map((c) => c.kind),
    ).toEqual(["command", "action"]);
  });
});

describe(":{n} (docs/specs/pdf-mode.md Behaviour 2)", () => {
  test("a number goes to that page of the PDF", () => {
    expect(parseCommandLine(":12")).toEqual({
      kind: "run",
      command: "12",
      action: { id: "pdf.first_page", count: 12 },
    });
    expect(parseCommandLine("3")).toMatchObject({ action: { id: "pdf.first_page", count: 3 } });
  });

  test("zero, text after it or the PDF mode hidden is not a page", () => {
    expect(parseCommandLine(":0")).toMatchObject({ kind: "error" });
    expect(parseCommandLine(":12 x")).toMatchObject({ kind: "error" });
    expect(parseCommandLine(":12", { hidden: ["pdf.first_page"] })).toMatchObject({
      kind: "error",
      error: { code: "unknown-command" },
    });
  });
});

describe("parseCommandLine: messages and edges", () => {
  test("an ambiguous abbreviation lists its commands", () => {
    expect(errorOf("ta")).toEqual({
      code: "ambiguous-command",
      message:
        'ambiguous command "ta": tabnew, tabrename, tabmove, tabduplicate, tabsearch, tabline',
      suggestions: ["tabnew", "tabrename", "tabmove", "tabduplicate", "tabsearch", "tabline"],
    });
  });

  test("errors that suggest nothing say so with an empty list", () => {
    expect(errorOf("open")).toEqual({
      code: "missing-argument",
      message: ":open needs an argument",
      suggestions: [],
    });
    expect(errorOf("quit x")).toEqual({
      code: "unexpected-argument",
      message: ":q takes no argument",
      suggestions: [],
    });
    expect(errorOf("map x").message).toBe(
      ":map takes no argument; bindings are set in config.toml",
    );
  });

  test("a lone quote is the argument itself, not an empty pair", () => {
    expect(parseCommandLine('open "')).toEqual(run("open", "page.open", { text: '"' }));
  });

  test("only quotes unwrap an argument, not any character that starts and ends it", () => {
    expect(parseCommandLine("open xyzx")).toEqual(run("open", "page.open", { text: "xyzx" }));
  });

  test("an action named with an argument says it takes none", () => {
    expect(errorOf("scroll_down x").message).toBe(":scroll_down takes no argument");
  });

  // Issue #2777: an action whose command takes the text names that command.
  test.each([
    ["new_workspace work", ":new_workspace takes no argument; use :wsnew work", "wsnew"],
    ["new_tab x", ":new_tab takes no argument; use :tabnew x", "tabnew"],
    ["rename_tab x", ":rename_tab takes no argument; use :tabrename x", "tabrename"],
    ["workspace.rename x", ":workspace.rename takes no argument; use :wsrename x", "wsrename"],
  ])("%j names the command that takes the text", (line, message, command) => {
    expect(errorOf(line)).toEqual({
      code: "unexpected-argument",
      message,
      suggestions: [command],
    });
  });

  test("an action that runs a command only without text names no command", () => {
    // `:wsnew` alone is new_workspace_unnamed; with text it is new_workspace.
    expect(errorOf("new_workspace_unnamed x").message).toBe(
      ":new_workspace_unnamed takes no argument",
    );
  });

  test("a hidden command is not named", () => {
    const options = { hidden: ["workspace.new_unnamed"] };
    expect(errorOf("new_workspace work", options).message).toBe(":new_workspace takes no argument");
  });

  test("an unknown word suggests at most three words it begins", () => {
    expect(errorOf("caret_").suggestions).toEqual(["caret_browsing", "caret_left", "caret_down"]);
  });

  test("a page number has at most six digits and nothing after them", () => {
    expect(errorOf("1234567").code).toBe("unknown-command");
    expect(errorOf("12x").code).toBe("unknown-command");
    expect(parseCommandLine("123456")).toEqual({
      kind: "run",
      command: "123456",
      action: { id: "pdf.first_page", count: 123456 },
    });
  });

  test("an action run by name carries only its id when it has no argument", () => {
    expect(parseCommandLine("new_tab")).toStrictEqual({
      kind: "run",
      command: "new_tab",
      action: { id: "tab.new" },
    });
  });
});

describe("parseCommandLine: hidden actions", () => {
  test(":api does not exist while agent APIs are off (CONTRIBUTING, unfinished)", () => {
    const hidden = ["api.command"];
    for (const line of [":api", ":api refresh petstore", ":api_command"]) {
      expect(errorOf(line, { hidden }).code).toBe("unknown-command");
    }
    expect(completeCommandLine(":ap", { hidden }).candidates.map((c) => c.value)).not.toContain(
      "api",
    );
    expect(completeCommandLine(":ap").candidates.map((c) => c.value)).toContain("api");
  });

  test("a hidden action's commands do not exist (CONTRIBUTING, unfinished features)", () => {
    const hidden = ["workspace.temporary_tab"];
    for (const line of [":tmp", ":temporary", ":tmp example.com", ":temporary_tab"]) {
      expect(errorOf(line, { hidden }).code).toBe("unknown-command");
    }
    const words = completeCommandLine(":tm", { hidden }).candidates.map((c) => c.value);
    expect(words).not.toContain("tmp");
    expect(completeCommandLine(":tm").candidates.map((c) => c.value)).toContain("tmp");
  });

  test("a hidden action's name neither runs nor is suggested", () => {
    expect(errorOf("new_tab", { hidden: ["tab.new"] }).code).toBe("unknown-command");
    expect(errorOf("new_tabb", { hidden: ["tab.new"] }).suggestions).not.toContain("new_tab");
  });

  test("a word whose command is hidden runs its action's meaning", () => {
    expect(parseCommandLine("downloads", { hidden: ["downloads.picker"] })).toEqual(
      run("downloads", "browser.downloads"),
    );
  });

  test("a word stays a suggestion while one of its meanings is shown", () => {
    for (const hidden of [["downloads.picker"], ["browser.downloads"]]) {
      expect(errorOf("downloadz", { hidden }).suggestions).toEqual(["downloads"]);
    }
  });

  test("a command is hidden when either of its actions is, abbreviated or not", () => {
    expect(errorOf("grep", { hidden: ["grep.open"] }).code).toBe("unknown-command");
    expect(errorOf("gre", { hidden: ["grep.open"] }).code).toBe("unknown-command");
  });
});

describe("completeCommandLine: order and limits", () => {
  const values = (line: string, options?: Parameters<typeof completeCommandLine>[1]) =>
    completeCommandLine(line, options).candidates.map((c) => c.value);

  test("an exact match comes before the longer words it begins", () => {
    expect(values("addon")[0]).toBe("addon");
  });

  test("loose matches rank by the span they cover, then where it starts", () => {
    expect(values("dl", { limit: 8 })).toEqual([
      "wsdelete",
      "command_line",
      "bookmarks_delete",
      "dual",
      // Span 4 from index 0, before pdf_last_page's span 4 from 1.
      "duplicate_tab",
      "pdf_last_page",
      "tabduplicate",
      // Span 4 from index 7, after tabduplicate's span 4 from 3, before downloads' span 5.
      "copy_mode_line",
    ]);
  });

  test("loose matches of the same span rank by where they start", () => {
    expect(values("ach")).toEqual(["web_search", "agent_chat", "tabsearch", "caret_first_char"]);
  });

  test("arguments that score the same keep the host's order", () => {
    expect(values("workspace ab", { args: { workspace: ["ab2", "ab1", "abz"] } })).toEqual([
      "workspace ab2",
      "workspace ab1",
      "workspace abz",
    ]);
  });

  test("a blank argument lists every name, and the limit applies", () => {
    expect(values("layout  ")).toHaveLength(values("layout ").length);
    expect(values("layout ", { limit: 1 })).toHaveLength(1);
  });

  test("a word after a non-command completes nothing", () => {
    expect(values("nosuch x")).toEqual([]);
  });

  const search = [
    { name: "@gh", description: "GitHub" },
    { name: "@g", description: "Google" },
  ];

  test("search aliases complete while the alias is the only word, up to the limit", () => {
    expect(completeCommandLine("open @g", { args: { search }, limit: 1 }).candidates).toEqual([
      { value: "open @gh ", kind: "argument", description: "GitHub", label: "@gh" },
    ]);
    expect(values("open x @g", { args: { search } })).toEqual([]);
    expect(values("open @g x", { args: { search } })).toEqual([]);
  });

  test("an alias with a space in it is not completed past the first word", () => {
    // Firefox's own engines' aliases come as they are; one could hold a space.
    const spaced = [{ name: "@a b@c", description: "Spaced" }];
    expect(values("open @a b@", { args: { search: spaced } })).toEqual([]);
  });

  test("a hidden action's name is left out while its command stays", () => {
    const kinds = completeCommandLine("downloads", { hidden: ["browser.downloads"] })
      .candidates.filter((c) => c.value === "downloads")
      .map((c) => c.kind);
    expect(kinds).toEqual(["command"]);
  });
});

describe("history: edges", () => {
  test("a limit of one is allowed; less is refused with the value", () => {
    expect(createHistory({ limit: 1 }).limit).toBe(1);
    expect(() => createHistory({ limit: 0 })).toThrow(
      new RangeError("history limit must be a positive integer, got 0"),
    );
  });

  test("a new history has no draft", () => {
    expect(createHistory().draft).toBe("");
  });

  test("a repeated line keeps only its newest copy, and a blank line is not stored", () => {
    let h = createHistory();
    for (const l of ["a", "b", "a", "   "]) h = pushHistory(h, l);
    expect(h.entries).toEqual(["b", "a"]);
  });
});

// docs/specs/cmdline-arrow-completion.md (#1222).
describe("Up / Down: the completion list or history", () => {
  const at = (
    line: string,
    shown: number,
    selected: number | null = null,
    browsing = false,
    atTyped = false,
  ) => ({ line, shown, selected, browsing, atTyped });

  test("an empty line browses history, both ways", () => {
    expect(cmdlineArrow(at("", 0), 1)).toEqual({ kind: "history" });
    expect(cmdlineArrow(at("", 0), -1)).toEqual({ kind: "history" });
    expect(cmdlineArrow(at(" : ", 0), 1)).toEqual({ kind: "history" });
  });

  test("Down with typed text and a list selects its first match, as Tab", () => {
    expect(cmdlineArrow(at("move", 4), 1)).toEqual({ kind: "select", index: 0 });
  });

  test("Up with typed text before entering the list keeps the history prefix search", () => {
    expect(cmdlineArrow(at("move", 4), -1)).toEqual({ kind: "history" });
  });

  test("typed text with no matches keeps history", () => {
    expect(cmdlineArrow(at("zzzz", 0), 1)).toEqual({ kind: "history" });
    expect(cmdlineArrow(at("zzzz", 0), -1)).toEqual({ kind: "history" });
  });

  test("while history is being browsed, Down walks history, not the recalled line's list", () => {
    expect(cmdlineArrow(at("tabnew", 3, null, true), 1)).toEqual({ kind: "history" });
    expect(cmdlineArrow(at("tabnew", 3, null, true), -1)).toEqual({ kind: "history" });
  });

  test("in the list, Down moves on, and from the last leaves it for the typed text", () => {
    expect(cmdlineArrow(at("move_tab_right", 4, 0), 1)).toEqual({ kind: "select", index: 1 });
    expect(cmdlineArrow(at("x", 4, 3), 1)).toEqual({ kind: "leave" });
  });

  test("in the list, Up moves back, and from the first leaves it for the typed text", () => {
    expect(cmdlineArrow(at("x", 4, 2), -1)).toEqual({ kind: "select", index: 1 });
    expect(cmdlineArrow(at("x", 4, 0), -1)).toEqual({ kind: "leave" });
  });

  test("a line of colons and blanks is empty: Down browses history, even with a list", () => {
    expect(cmdlineArrow(at("", 5), 1)).toEqual({ kind: "history" });
    expect(cmdlineArrow(at("::", 5), 1)).toEqual({ kind: "history" });
    expect(cmdlineArrow(at(" :", 5), 1)).toEqual({ kind: "history" });
  });

  test("a selected row in a list that has emptied browses history", () => {
    expect(cmdlineArrow(at("x", 0, 0), 1)).toEqual({ kind: "history" });
    expect(cmdlineArrow(at("x", 0, 0), -1)).toEqual({ kind: "history" });
  });

  test("a one-row list: Down and Up both leave it", () => {
    expect(cmdlineArrow(at("tabnew", 1, 0), 1)).toEqual({ kind: "leave" });
    expect(cmdlineArrow(at("tabnew", 1, 0), -1)).toEqual({ kind: "leave" });
  });

  // #2355: the typed text is one stop of the cycle, as in Vim's wildmenu, so one key too many
  // at either end is undone by the other key.
  test("back on the typed text after leaving the list, Down goes to the first, Up to the last", () => {
    expect(cmdlineArrow(at("bookmar", 4, null, false, true), 1)).toEqual({
      kind: "select",
      index: 0,
    });
    expect(cmdlineArrow(at("bookmar", 4, null, false, true), -1)).toEqual({
      kind: "select",
      index: 3,
    });
  });

  test("the typed text stop with a list that has emptied browses history", () => {
    expect(cmdlineArrow(at("x", 0, null, false, true), -1)).toEqual({ kind: "history" });
  });
});

describe(":tab N and :tabnext N (#1302)", () => {
  const tabRun = (command: string, action: object, text?: string) => ({
    kind: "run",
    command,
    action,
    ...(text !== undefined ? { text } : {}),
  });

  test("a number goes to that tab, as {N}gt does", () => {
    expect(parseCommandLine(":tab 12")).toEqual(tabRun("tab", { id: "tab.next", count: 12 }, "12"));
    expect(parseCommandLine("tab 1")).toEqual(tabRun("tab", { id: "tab.next", count: 1 }, "1"));
  });

  test(":tabnext N, Vim's form, is the same command", () => {
    expect(parseCommandLine(":tabnext 3")).toEqual(
      tabRun("tab", { id: "tab.next", count: 3 }, "3"),
    );
  });

  test("$ goes to the last tab", () => {
    expect(parseCommandLine(":tab $")).toEqual(tabRun("tab", { id: "tab.goto_last" }, "$"));
    expect(parseCommandLine(":tabnext $")).toEqual(tabRun("tab", { id: "tab.goto_last" }, "$"));
  });

  test("without a number the next tab, as gt and Vim's :tabnext", () => {
    expect(parseCommandLine(":tab")).toEqual(tabRun("tab", { id: "tab.next" }));
    expect(parseCommandLine(":tabnext")).toEqual(tabRun("tab", { id: "tab.next" }));
  });

  test("zero, a word or a second number is refused", () => {
    for (const line of [":tab 0", ":tab x", ":tab 1 2", ":tab -1", ":tab 3x", ":tabnext 0"]) {
      expect(errorOf(line)).toEqual({
        code: "invalid-argument",
        message: ":tab takes a tab number (1, 2, …) or $",
        suggestions: [],
      });
    }
  });

  test("a number is at most six digits, as :{n} is", () => {
    expect(parseCommandLine(":tab 999999")).toEqual(
      tabRun("tab", { id: "tab.next", count: 999999 }, "999999"),
    );
    expect(errorOf(":tab 1234567")).toEqual({
      code: "invalid-argument",
      message: ":tab takes a tab number (1, 2, …) or $",
      suggestions: [],
    });
  });

  test("the abbreviations typed before :tab came keep their meaning", () => {
    expect(parseCommandLine(":tabn")).toEqual(run("tabnew", "tab.new"));
    expect(parseCommandLine(":tabne x")).toEqual(run("tabnew", "tab.new", { text: "x" }));
    expect(errorOf(":ta").code).toBe("ambiguous-command");
    expect(parseCommandLine(":tabs")).toEqual(run("tabsearch", "goto.picker"));
    expect(parseCommandLine(":ts x")).toEqual(run("tabsearch", "goto.picker", { text: "x" }));
    expect(parseCommandLine(":b")).toEqual(run("tabsearch", "goto.picker"));
    expect(parseCommandLine(":tabr x")).toEqual(run("tabrename", "tab.rename", { text: "x" }));
  });

  test("out of range says how many tabs the workspace has", () => {
    expect(noTabText("12", 4)).toBe("no tab 12 (this workspace has 4)");
    expect(noTabText("2", 1)).toBe("no tab 2 (this workspace has 1)");
  });

  /** Tabs no rule or rename names: each shows its page's title. */
  const asTabs = (pages: readonly string[]) => pages.map((title) => ({ name: title, title }));
  const titles = ["Inbox", "GitHub", "Docs", "Vimma issues"];
  const complete = (line: string) =>
    completeCommandLine(line, { args: { tab: asTabs(titles) } }).candidates;

  test("completion offers each tab, by number and title", () => {
    expect(complete(":tab ").map((c) => c.value)).toEqual(["tab 1", "tab 2", "tab 3", "tab 4"]);
    expect(complete(":tab ")[1]).toEqual({
      value: "tab 2",
      kind: "argument",
      description: "GitHub",
      label: "2",
    });
  });

  test("a typed title narrows to its tabs; a typed number to the tabs it begins", () => {
    expect(complete(":tab git").map((c) => c.value)).toEqual(["tab 2"]);
    expect(complete(":tabnext vim").map((c) => c.value)).toEqual(["tabnext 4"]);
    const many = Array.from({ length: 12 }, (_, i) => `t${i + 1}`);
    expect(
      completeCommandLine(":tab 1", { args: { tab: asTabs(many) } }).candidates.map((c) => c.value),
    ).toEqual(["tab 1", "tab 10", "tab 11", "tab 12"]);
  });

  test("tabs whose titles match rank best first, whatever their order", () => {
    const ranked = ["the docs", "docs list", "docs"];
    expect(
      completeCommandLine(":tab docs", { args: { tab: asTabs(ranked) } }).candidates.map(
        (c) => c.value,
      ),
    ).toEqual(["tab 3", "tab 2", "tab 1"]);
  });

  test("only digits alone are a number; digits with letters match titles", () => {
    const named = ["x2 notes", "2x speed", "Inbox"];
    const of = (line: string) =>
      completeCommandLine(line, { args: { tab: asTabs(named) } }).candidates.map((c) => c.value);
    expect(of(":tab x2")).toEqual(["tab 1"]);
    expect(of(":tab 2x")).toEqual(["tab 2"]);
    const pages = Array.from({ length: 12 }, () => "page");
    expect(
      completeCommandLine(":tab 12", { args: { tab: asTabs(pages) } }).candidates.map(
        (c) => c.value,
      ),
    ).toEqual(["tab 12"]);
  });

  test("blanks around a typed number are ignored", () => {
    expect(complete(":tab 2 ").map((c) => c.value)).toEqual(["tab 2"]);
    expect(complete(":tab  3").map((c) => c.value)).toEqual(["tab 3"]);
  });

  // docs/specs/tab-colors.md, behaviour 19 (Since changed): the list shows each tab's name.
  const ruled = [
    { name: "[GH] Pull requests", title: "Pull requests" },
    { name: "calendar", title: "Week 12 - Calendar" },
    { name: "mine", title: "Inbox" },
  ];
  const ofNamed = (line: string) =>
    completeCommandLine(line, { args: { tab: ruled } }).candidates.map((c) => c.value);

  test("each tab shows the name its tab line shows, not the page's title", () => {
    expect(
      completeCommandLine(":tab ", { args: { tab: ruled } }).candidates.map((c) => c.description),
    ).toEqual(["[GH] Pull requests", "calendar", "mine"]);
  });

  test("typing finds a tab by its name, and by the page's title that a label or rename hides", () => {
    expect(ofNamed(":tab gh")).toEqual(["tab 1"]);
    expect(ofNamed(":tab calendar")).toEqual(["tab 2"]);
    expect(ofNamed(":tab week")).toEqual(["tab 2"]);
    expect(ofNamed(":tab inbox")).toEqual(["tab 3"]);
    expect(ofNamed(":tab mine")).toEqual(["tab 3"]);
  });

  test("without the host's titles there are no tabs to offer; the limit applies", () => {
    expect(completeCommandLine(":tab ").candidates).toEqual([]);
    expect(
      completeCommandLine(":tab ", { args: { tab: asTabs(titles) }, limit: 2 }).candidates.map(
        (c) => c.value,
      ),
    ).toEqual(["tab 1", "tab 2"]);
  });
});

// docs/specs/tab-sleep.md, Behaviour 9-12.
describe(":sleep, :sleep all and :sleep N", () => {
  const sleepRun = (action: object, text?: string) => ({
    kind: "run",
    command: "sleep",
    action,
    ...(text !== undefined ? { text } : {}),
  });

  test(":sleep, :sleep all and :sleep N parse to tab.sleep with their scope", () => {
    expect(parseCommandLine(":sleep")).toEqual(sleepRun({ id: "tab.sleep" }));
    expect(parseCommandLine(":sleep all")).toEqual(sleepRun({ id: "tab.sleep" }, "all"));
    expect(parseCommandLine(":sleep ALL")).toEqual(sleepRun({ id: "tab.sleep" }, "all"));
    expect(parseCommandLine(":sleep 4")).toEqual(sleepRun({ id: "tab.sleep", count: 4 }, "4"));
    expect(parseCommandLine(":sleep 12")).toEqual(sleepRun({ id: "tab.sleep", count: 12 }, "12"));
    expect(parseCommandLine(":sl")).toEqual(sleepRun({ id: "tab.sleep" }));
  });

  test("sleep_tabs, the action's name, runs it too", () => {
    expect(parseCommandLine(":sleep_tabs")).toEqual(run("sleep_tabs", "tab.sleep"));
    expect(getAction("sleep_tabs")).toMatchObject({ id: "tab.sleep", group: "Tabs" });
  });

  test(":sleep with any other argument is an error that names the forms", () => {
    for (const line of [":sleep 0", ":sleep x", ":sleep all 2", ":sleep 1 2", ":sleep -1"]) {
      expect(errorOf(line)).toEqual({
        code: "invalid-argument",
        message: ":sleep takes all or a tab number (1, 2, …)",
        suggestions: [],
      });
    }
  });

  test(":sleep completes all", () => {
    expect(completeCommandLine("sleep a").candidates.map((c) => c.value)).toEqual(["sleep all"]);
  });
});

// Issue #2357: `:wake`, the counterpart of `:sleep`, with the same forms.
describe(":wake, :wake all and :wake N", () => {
  const wakeRun = (action: object, text?: string) => ({
    kind: "run",
    command: "wake",
    action,
    ...(text !== undefined ? { text } : {}),
  });

  test(":wake, :wake all and :wake N parse to tab.wake with their scope", () => {
    expect(parseCommandLine(":wake")).toEqual(wakeRun({ id: "tab.wake" }));
    expect(parseCommandLine(":wake all")).toEqual(wakeRun({ id: "tab.wake" }, "all"));
    expect(parseCommandLine(":wake ALL")).toEqual(wakeRun({ id: "tab.wake" }, "all"));
    expect(parseCommandLine(":wake 4")).toEqual(wakeRun({ id: "tab.wake", count: 4 }, "4"));
    expect(parseCommandLine(":wake 12")).toEqual(wakeRun({ id: "tab.wake", count: 12 }, "12"));
    expect(parseCommandLine(":wak")).toEqual(wakeRun({ id: "tab.wake" }));
  });

  test("wake_tabs, the action's name, runs it too, in the Tabs group", () => {
    expect(parseCommandLine(":wake_tabs")).toEqual(run("wake_tabs", "tab.wake"));
    expect(getAction("wake_tabs")).toMatchObject({ id: "tab.wake", group: "Tabs" });
  });

  test(":wake with any other argument is an error that names the forms", () => {
    for (const line of [":wake 0", ":wake x", ":wake all 2", ":wake 1 2", ":wake -1"]) {
      expect(errorOf(line)).toEqual({
        code: "invalid-argument",
        message: ":wake takes all or a tab number (1, 2, …)",
        suggestions: [],
      });
    }
  });

  test(":wake completes all", () => {
    expect(completeCommandLine("wake a").candidates.map((c) => c.value)).toEqual(["wake all"]);
  });

  test("the abbreviations of the workspace commands stay theirs", () => {
    expect(parseCommandLine(":wa")).toMatchObject({ command: "wsnew" });
    expect(parseCommandLine(":wa shop")).toMatchObject({ action: { id: "workspace.new" } });
  });
});

// Issue #2356: Vim's `:tabmove`, numbered as `{N}gt` numbers the tabs.
describe(":tabmove", () => {
  const moveRun = (text?: string) => ({
    kind: "run",
    command: "tabmove",
    action: { id: "tab.move_to" },
    ...(text !== undefined ? { text } : {}),
  });

  test("a number, 0, $, +N, -N and nothing parse to tab.move_to with the text as typed", () => {
    expect(parseCommandLine(":tabmove")).toEqual(moveRun());
    for (const text of ["3", "0", "12", "$", "+2", "-1", "+0"]) {
      expect(parseCommandLine(`:tabmove ${text}`)).toEqual(moveRun(text));
    }
    expect(parseCommandLine(":tabm 3")).toEqual(moveRun("3"));
  });

  test("move_tab_to, the action's name, runs it too, in the Tabs group", () => {
    expect(parseCommandLine(":move_tab_to")).toEqual(run("move_tab_to", "tab.move_to"));
    expect(getAction("move_tab_to")).toMatchObject({ id: "tab.move_to", group: "Tabs" });
  });

  // Issue #2842: the current tab again, right after it, with its history; no default key.
  test(":tabduplicate and duplicate_tab run tab.duplicate, in the Tabs group", () => {
    expect(parseCommandLine(":tabduplicate")).toEqual(run("tabduplicate", "tab.duplicate"));
    expect(parseCommandLine(":tabd")).toEqual(run("tabduplicate", "tab.duplicate"));
    expect(parseCommandLine(":duplicate_tab")).toEqual(run("duplicate_tab", "tab.duplicate"));
    expect(getAction("duplicate_tab")).toMatchObject({ id: "tab.duplicate", group: "Tabs" });
    expect(parseCommandLine(":tabduplicate x")).toMatchObject({ kind: "error" });
  });

  // docs/specs/new-tab-place.md behaviour 9, decision 6: run by their names, no default key.
  test("new_tab_after and new_tab_before run from the command line, in the Tabs group", () => {
    expect(parseCommandLine(":new_tab_after")).toEqual(run("new_tab_after", "tab.new_after"));
    expect(parseCommandLine(":new_tab_before")).toEqual(run("new_tab_before", "tab.new_before"));
    expect(getAction("new_tab_after")).toMatchObject({ id: "tab.new_after", group: "Tabs" });
    expect(getAction("new_tab_before")).toMatchObject({ id: "tab.new_before", group: "Tabs" });
  });

  test("anything else is an error that names the forms", () => {
    for (const line of [
      ":tabmove x",
      ":tabmove 1 2",
      ":tabmove +",
      ":tabmove 2.5",
      ":tabmove $1",
    ]) {
      expect(errorOf(line)).toEqual({
        code: "invalid-argument",
        message: ":tabmove takes a tab number (1, 2, …), +N, -N or $",
        suggestions: [],
      });
    }
  });

  test("parseTabMove reads each form", () => {
    expect(parseTabMove("")).toEqual({ last: true });
    expect(parseTabMove("$")).toEqual({ last: true });
    expect(parseTabMove("3")).toEqual({ to: 3 });
    expect(parseTabMove("0")).toEqual({ to: 0 });
    expect(parseTabMove("+2")).toEqual({ by: 2 });
    expect(parseTabMove("-1")).toEqual({ by: -1 });
    expect(parseTabMove("x")).toBeNull();
    expect(parseTabMove("1234567")).toBeNull();
  });
});

// docs/specs/agent-apis.md decision 62: `:api ` completes its subcommands, and the service names
// after the ones that take one, from the words the host passes.
describe(":api completion", () => {
  const api = ["list", "refresh github", "remove github", "remove petstore", "restore old"];
  test("subcommands and service names complete", () => {
    expect(completeCommandLine("api ", { args: { api } }).candidates.map((c) => c.value)).toEqual(
      api.map((w) => `api ${w}`),
    );
    expect(
      completeCommandLine("api remove pet", { args: { api } }).candidates.map((c) => c.value),
    ).toEqual(["api remove petstore"]);
    expect(completeCommandLine("api rest", { args: { api } }).candidates[0]?.value).toBe(
      "api restore old",
    );
  });

  // Each candidate says what its subcommand does, not only that it is one.
  test("each subcommand says what it does", () => {
    const words = [
      "list",
      "add ",
      "refresh",
      "token ",
      "token github --forget",
      "set github write off",
      "rename github ",
      "log github",
      "confirm github",
      "keep github",
      "drop github",
      "remove github",
      "restore old",
      "record ",
      "record stop",
      "export shop",
    ];
    const said = Object.fromEntries(
      completeCommandLine("api ", { args: { api: words } }).candidates.map((c) => [
        c.label,
        c.description,
      ]),
    );
    expect(said).toEqual({
      list: "list the services",
      "add ": "add a service from its OpenAPI address",
      refresh: "download every description again",
      "token ": "enter a service's token",
      "token github --forget": "remove a service's token",
      "set github write off": "change a service's setting",
      "rename github ": "rename a service",
      "log github": "show the agents' calls to a service",
      "confirm github": "confirm a service an agent proposed",
      "keep github": "keep a tried service",
      "drop github": "end a try",
      "remove github": "remove a service, or end a try",
      "restore old": "bring back a removed service",
      "record ": "record the current site's own requests",
      "record stop": "end the recording",
      "export shop": "save a recorded service as an OpenAPI file",
    });
  });

  test("only the whole of token <name> --forget removes a token; an unknown word is a command", () => {
    const words = ["token github --forget now", "retoken github --forget", "record stop ", "later"];
    const said = Object.fromEntries(
      completeCommandLine("api ", { args: { api: words } }).candidates.map((c) => [
        c.label,
        c.description,
      ]),
    );
    expect(said).toEqual({
      "token github --forget now": "enter a service's token",
      "retoken github --forget": "API command",
      "record stop ": "end the recording",
      later: "API command",
    });
  });
});

// docs/specs/keyboard-logins.md behaviours 1 and 11: `:login` and `:addoncommands`, and the
// command line's `hidden` option, which hides an unfinished feature's commands by their ids.
describe("parseCommandLine: keyboard logins' commands", () => {
  test(":login runs login.fill and :addoncommands runs addons.commands", () => {
    expect(parseCommandLine(":login")).toStrictEqual(run("login", "login.fill"));
    expect(parseCommandLine(":addoncommands")).toStrictEqual(
      run("addoncommands", "addons.commands"),
    );
    expect(COMMANDS.find((c) => c.name === "login")).toMatchObject({
      argument: "none",
      description: "Fill the login form from your password manager",
    });
    expect(COMMANDS.find((c) => c.name === "addoncommands")).toMatchObject({
      argument: "none",
      description: "Picker of every add-on's commands",
    });
  });

  test(":login and :addoncommands are hidden by their ids: not run, completed or suggested", () => {
    const hidden = ["login.fill", "addons.commands"];
    for (const line of [":login", ":login_fill", ":addoncommands", ":addon_commands"]) {
      expect(errorOf(line, { hidden })).toMatchObject({
        code: "unknown-command",
        message: `not a command: "${line.slice(1)}"`,
      });
    }
    const words = (line: string, options?: { hidden: string[] }) =>
      completeCommandLine(line, options).candidates.map((c) => c.value);
    expect(words(":logi", { hidden })).not.toContain("login");
    expect(words(":addonc", { hidden })).not.toContain("addoncommands");
    expect(words(":addon_c", { hidden })).not.toContain("addon_commands");
    expect(words(":logi")).toContain("login");
    expect(words(":addonc")).toContain("addoncommands");
    expect(words(":addon_c")).toContain("addon_commands");
    // A typo suggests none of them.
    const named = /^(login|addoncommands|addon_commands)/;
    for (const typo of [":logn", ":login_fil", ":addoncomands", ":addon_command"]) {
      const { suggestions } = errorOf(typo, { hidden });
      expect(suggestions.filter((w) => named.test(w))).toEqual([]);
    }
    expect(errorOf(":logn").suggestions).toContain("login");
    // :addon and :addons are another action's, and stay.
    expect(parseCommandLine(":addons", { hidden })).toStrictEqual(run("addons", "addons.picker"));
  });
});

import { describe, test, expect } from "vitest";
import * as fc from "fast-check";
import { ACTIONS, closest, getAction, resolveActionName } from "../src/keys/actions.ts";
import { compileKeymap } from "../src/keys/keymap.ts";
// Imported here, not inside a test: a module first loaded inside a test gives Stryker per-test
// coverage of its module-level code, and those mutants then run (and survive) instead of being
// ignored as static.
import { createDispatcher } from "../src/keys/dispatcher.ts";
import { parseKey } from "../src/keys/keys.ts";
import { budget } from "./budget.ts";

describe("actions", () => {
  test("every action has a unique id+arg, a unique config name, a group and a description", () => {
    const names = new Set();
    const ids = new Set();
    for (const a of ACTIONS) {
      expect(a.name).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(a.id).toMatch(/^[a-z]+(\.[a-z_]+)+$/);
      expect(a.description.length).toBeGreaterThan(3);
      expect(a.group.length).toBeGreaterThan(0);
      expect(names.has(a.name)).toBe(false);
      names.add(a.name);
      const key = `${a.id}:${a.arg ?? ""}`;
      expect(ids.has(key)).toBe(false);
      ids.add(key);
    }
  });

  test("Herdr's documented action names exist", () => {
    for (const n of [
      "new_tab",
      "split_vertical",
      "split_horizontal",
      "focus_pane_left",
      "zoom",
      "resize_mode",
      "copy_mode",
      "next_tab",
      "previous_tab",
      "rename_tab",
      "close_tab",
      "new_workspace",
      "rename_workspace",
      "close_workspace",
      "move_to_workspace",
      "route_rules",
      "goto_picker",
      "toggle_sidebar",
    ]) {
      expect(getAction(n), n).toBeDefined();
    }
  });

  test("actions resolve by config name, by dotted id and by alias", () => {
    expect(resolveActionName("new_tab")?.id).toBe("tab.new");
    expect(resolveActionName("tab.new")?.name).toBe("new_tab");
    expect(resolveActionName("prev_workspace")?.name).toBe("previous_workspace");
    expect(resolveActionName("select_tab_3")).toMatchObject({ id: "tab.goto", arg: 3 });
    expect(resolveActionName("nope")).toBeUndefined();
  });

  test("ACTIONS is frozen so the closed set cannot be extended at runtime", () => {
    expect(Object.isFrozen(ACTIONS)).toBe(true);
  });

  test("every M2 tab action of plan §2 exists with its default binding (m2-core-logic)", () => {
    const km = compileKeymap();
    const want: Record<string, string[]> = {
      show_keybinds: ["prefix+?"],
      // Firefox's own tab keys too (docs/specs/firefox-keys.md).
      new_tab: ["prefix+c", "ctrl+t", "t"],
      // The prefix's n, p and digits step between views (docs/specs/next-view.md decision 11).
      next_view: ["prefix+n"],
      previous_view: ["prefix+p"],
      ...Object.fromEntries(
        Array.from({ length: 9 }, (_, i) => [`select_view_${i + 1}`, [`prefix+${i + 1}`]]),
      ),
      next_tab: ["ctrl+tab", "ctrl+pagedown", "gt"],
      previous_tab: ["ctrl+shift+tab", "ctrl+pageup", "gT"],
      ...Object.fromEntries(
        Array.from({ length: 9 }, (_, i) => [`select_tab_${i + 1}`, i < 8 ? [`alt+${i + 1}`] : []]),
      ),
      rename_tab: ["prefix+shift+t"],
      close_tab: ["prefix+shift+x", "ctrl+f4", "x"],
      goto_picker: ["prefix+g", "ctrl+shift+a", "b"],
    };
    for (const [name, bindings] of Object.entries(want)) {
      expect(getAction(name), name).toBeDefined();
      expect(km.bindingsFor(name), name).toEqual(bindings);
    }
    expect(getAction("select_tab_3")).toMatchObject({ id: "tab.goto", arg: 3 });
  });

  // docs/specs/vimma-mcp.md decisions 14 and 25: answer the waiting agent question.
  test("agent_prompt: prefix+shift+a, in every mode, in the Agents group (vimma-mcp)", () => {
    const km = compileKeymap();
    expect(getAction("agent_prompt")).toMatchObject({ id: "mcp.answer", group: "Agents" });
    expect(getAction("control_command")).toMatchObject({ id: "control.command", group: "Agents" });
    expect(km.bindingsFor("agent_prompt")).toEqual(["prefix+shift+a"]);
    expect(km.bindingsFor("control_command")).toEqual([]);
    for (const mode of ["normal", "insert", "visual", "panel", "help"] as const) {
      const node = km.trie(mode).children.get("ctrl+b")?.children.get("shift+a");
      expect(node?.action?.id, mode).toBe("mcp.answer");
    }
  });

  // docs/specs/live-grep.md decision 2: ctrl+b f is the find group; ]q and [q step the results.
  test("live_grep on prefix+f g, grep_next / grep_previous on ]q / [q (live-grep)", () => {
    const km = compileKeymap();
    expect(getAction("live_grep")).toMatchObject({ id: "grep.open", group: "Find" });
    expect(getAction("grep_next")).toMatchObject({ id: "grep.next", group: "Find" });
    expect(getAction("grep_previous")).toMatchObject({ id: "grep.previous", group: "Find" });
    expect(getAction("grep_resume")).toMatchObject({ id: "grep.resume", group: "Find" });
    expect(km.bindingsFor("grep_resume")).toEqual([]);
    expect(km.bindingsFor("live_grep")).toEqual(["prefix+f g"]);
    expect(km.bindingsFor("grep_next")).toEqual(["]q"]);
    expect(km.bindingsFor("grep_previous")).toEqual(["[q"]);
    for (const mode of ["normal", "insert", "visual", "panel", "help"] as const) {
      const f = km.trie(mode).children.get("ctrl+b")?.children.get("f");
      expect(f?.children.get("g")?.action?.id, mode).toBe("grep.open");
    }
  });

  test("private_workspace: prefix+shift+p and ctrl+shift+p, in every mode (private-workspace)", () => {
    const km = compileKeymap();
    expect(getAction("private_workspace")).toMatchObject({
      id: "workspace.private",
      group: "Workspaces",
    });
    expect(km.bindingsFor("private_workspace")).toEqual(["prefix+shift+p", "ctrl+shift+p"]);
    for (const mode of ["normal", "insert", "visual", "panel", "help"] as const) {
      const node = km.trie(mode).children.get("ctrl+shift+p");
      expect(node?.action?.id, mode).toBe("workspace.private");
    }
  });

  test("temporary_pane: prefix+t, in every mode (temporary-containers decision 14, since changed)", () => {
    const km = compileKeymap();
    expect(getAction("temporary_pane")).toMatchObject({
      id: "workspace.temporary_pane",
      group: "Workspaces",
    });
    expect(km.bindingsFor("temporary_pane")).toEqual(["prefix+t"]);
    for (const mode of ["normal", "insert", "visual", "panel", "help"] as const) {
      const node = km.trie(mode).children.get("ctrl+b")?.children.get("t");
      expect(node?.action?.id, mode).toBe("workspace.temporary_pane");
    }
  });

  test("temporary_tab: still an action, with no default key (:tmp runs it)", () => {
    const km = compileKeymap();
    expect(getAction("temporary_tab")).toMatchObject({
      id: "workspace.temporary_tab",
      group: "Workspaces",
    });
    expect(km.bindingsFor("temporary_tab")).toEqual([]);
  });

  // docs/specs/statusbar-hide.md behaviour 8, decision 13: bound only in the user's config.toml.
  test("toggle_statusbar: statusbar.toggle, with no default key on either platform", () => {
    expect(getAction("toggle_statusbar")).toMatchObject({
      id: "statusbar.toggle",
      description: "Show / hide the status bar",
    });
    expect(compileKeymap().bindingsFor("toggle_statusbar")).toEqual([]);
    expect(compileKeymap({}, { mac: true }).bindingsFor("toggle_statusbar")).toEqual([]);
  });

  // docs/specs/tutor.md behaviour 2 and decision 3: an action a user can bind, with no default key.
  test("tutor: app.tutor in Browser, with no default key on either platform", () => {
    expect(getAction("tutor")).toMatchObject({ id: "app.tutor", group: "Browser" });
    expect(compileKeymap().bindingsFor("tutor")).toEqual([]);
    expect(compileKeymap({}, { mac: true }).bindingsFor("tutor")).toEqual([]);
  });
});

// The "did you mean" suggestion for config keys and values (config.ts, routes.ts, cmdline.ts).
describe("closest", () => {
  /** Plain Levenshtein distance, the reference closest() must agree with. */
  function distance(a: string, b: string) {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(
          (prev[j] as number) + 1,
          (cur[j - 1] as number) + 1,
          (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
      }
      prev = cur;
    }
    return prev[b.length] as number;
  }
  function reference(text: string, pool: string[]) {
    let best;
    let bestD = Infinity;
    for (const cand of pool) {
      const d = distance(text, cand);
      if (d < bestD) [best, bestD] = [cand, d];
    }
    return bestD <= Math.max(2, Math.floor(text.length / 3)) ? best : undefined;
  }

  test("suggests the nearest candidate, first one on a tie, only when near enough", () => {
    expect(closest("colr", ["color", "icon", "home"])).toBe("color");
    expect(closest("ab", ["ax", "ay"])).toBe("ax");
    expect(closest("zzzzzz", ["color", "icon"])).toBeUndefined();
    expect(closest("x", [])).toBeUndefined();
  });

  test("agrees with a plain edit-distance search, for any text and pool", async () => {
    const word = fc.string({ unit: fc.constantFrom("a", "b", "c", "-", "é"), maxLength: 12 });
    await fc.assert(
      fc.property(word, fc.array(word, { maxLength: 8 }), (text, pool) => {
        expect(closest(text, pool)).toBe(reference(text, pool));
      }),
      { seed: 20261014, numRuns: 2000 },
    );
  });

  // Regression (#196): a 1 MiB unknown config key ran a full edit-distance table against every
  // known key (seconds under coverage) for a suggestion that can never be close enough.
  test("costs nothing for a text far longer than every candidate", () => {
    const pool = ACTIONS.map((a) => a.name);
    const huge = "k".repeat(4 * 1024 * 1024);
    const start = performance.now();
    expect(closest(huge, pool)).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(budget(50));
  });
});

// docs/specs/toolbar-toggle.md, decision 1.
describe("toolbar toggle", () => {
  test("ctrl+b u runs toggle_toolbar (toolbar.toggle) through the dispatcher", () => {
    expect(getAction("toggle_toolbar")).toMatchObject({
      id: "toolbar.toggle",
      group: "Navigation",
    });
    const d = createDispatcher(compileKeymap());
    for (const mode of ["normal", "insert"] as const) {
      expect(d.dispatch(mode, parseKey("ctrl+b"))).toEqual({ kind: "pending" });
      expect(d.dispatch(mode, parseKey("u"))).toEqual({
        kind: "action",
        action: { id: "toolbar.toggle" },
      });
    }
  });

  test("show_toolbar and hide_toolbar exist, unbound by default", () => {
    expect(getAction("show_toolbar")?.id).toBe("toolbar.show");
    expect(getAction("hide_toolbar")?.id).toBe("toolbar.hide");
    const km = compileKeymap();
    expect(km.bindingsFor("show_toolbar")).toEqual([]);
    expect(km.bindingsFor("hide_toolbar")).toEqual([]);
  });

  test("focus_element (hint.element) is a Hints action on F, in normal and element mode", () => {
    const a = getAction("focus_element");
    expect(a).toMatchObject({
      id: "hint.element",
      group: "Hints",
      description: "Focus a text block: v selects it, y copies it",
    });
    expect(resolveActionName("hint.element")?.name).toBe("focus_element");
    // In ELEMENT mode, F picks another block.
    expect(compileKeymap().bindingsFor("focus_element")).toEqual(["F", "F [element]"]);
  });

  // docs/specs/tab-line.md decisions 6, 12 and 15.
  test("tabline_hint (tabline.hint) is gb in normal mode only; toggle_tabline is unbound", () => {
    expect(getAction("tabline_hint")).toMatchObject({ id: "tabline.hint", group: "Tabs" });
    expect(getAction("toggle_tabline")).toMatchObject({ id: "tabline.toggle", group: "Tabs" });
    expect(compileKeymap().bindingsFor("tabline_hint")).toEqual(["gb"]);
    expect(compileKeymap().bindingsFor("toggle_tabline")).toEqual([]);
    const g = compileKeymap().trie("normal").children.get("g");
    expect(g?.children.get("b")?.action?.id).toBe("tabline.hint");
    // b alone is still tab search, and gb stays free in the PDF viewer's own table.
    expect(compileKeymap().trie("normal").children.get("b")?.action?.id).toBe("goto.picker");
    expect(
      compileKeymap().trie("normal", "pdf").children.get("g")?.children.get("b")?.action?.id,
    ).toBe("tabline.hint");
  });

  test("follow_link_new_tab (hint.follow_new_tab) moved from F to gF", () => {
    expect(compileKeymap().bindingsFor("follow_link_new_tab")).toEqual(["gF"]);
  });

  // docs/specs/follow-link-switch.md decision 2.
  test("follow_link_new_tab_fg is hint.follow_new_tab_fg, in Hints, unbound", () => {
    expect(getAction("follow_link_new_tab_fg")).toMatchObject({
      id: "hint.follow_new_tab_fg",
      group: "Hints",
      description: "Follow link in new tab and switch to it",
    });
    expect(resolveActionName("hint.follow_new_tab_fg")?.name).toBe("follow_link_new_tab_fg");
    expect(compileKeymap().bindingsFor("follow_link_new_tab_fg")).toEqual([]);
  });

  test("the ELEMENT mode's actions are grouped, and bound only in [modal.element]", () => {
    const km = compileKeymap();
    for (const [name, id, key] of [
      ["element_visual", "element.visual", "v"],
      ["element_visual_line", "element.visual_line", "V"],
      ["element_yank", "element.yank", "y"],
      ["element_parent", "element.parent", "+"],
      ["element_child", "element.child", "-"],
      ["element_next", "element.next", "j"],
      ["element_prev", "element.prev", "k"],
    ] as const) {
      expect(getAction(name)).toMatchObject({ id, group: "Element focus" });
      expect(km.bindingsFor(name)).toEqual([`${key} [element]`]);
    }
  });

  // docs/specs/copy-link-url.md decisions 1, 11, 14 and 15.
  test("yank_link is link.yank in Copy mode, bound to gy in normal, visual and element mode", () => {
    expect(getAction("yank_link")).toMatchObject({ id: "link.yank", group: "Copy mode" });
    expect(resolveActionName("link.yank")?.name).toBe("yank_link");
    expect(compileKeymap().bindingsFor("yank_link")).toEqual(["gy", "gy [visual]", "gy [element]"]);
  });

  test("prefix+u is the only default binding of toggle_toolbar, and no other action has it", () => {
    // compileKeymap throws on a conflict between default bindings.
    const km = compileKeymap();
    expect(km.bindingsFor("toggle_toolbar")).toEqual(["prefix+u"]);
    const others = ACTIONS.filter((a) => a.name !== "toggle_toolbar").flatMap((a) =>
      km.bindingsFor(a.name),
    );
    expect(others).not.toContain("prefix+u");
    const bound = ACTIONS.filter((a) => a.id.startsWith("toolbar."));
    expect(bound.map((a) => a.name).sort()).toEqual([
      "hide_toolbar",
      "show_toolbar",
      "toggle_toolbar",
    ]);
  });
});

describe("the built-in agent's window (docs/specs/builtin-agent.md B13)", () => {
  test("agent_chat (agent.command) is an Agents action on ctrl+b i, and :agent runs it", () => {
    expect(getAction("agent_chat")).toMatchObject({ id: "agent.command", group: "Agents" });
    expect(resolveActionName("agent.command")?.name).toBe("agent_chat");
    expect(compileKeymap().bindingsFor("agent_chat")).toEqual(["prefix+i"]);
  });
});

describe("the downloads picker (docs/specs/downloads.md decision 2)", () => {
  test("downloads_picker is downloads.picker, in Browser, on prefix+d", () => {
    expect(getAction("downloads_picker")).toMatchObject({
      id: "downloads.picker",
      group: "Browser",
    });
    expect(compileKeymap().bindingsFor("downloads_picker")).toEqual(["prefix+d"]);
    // ctrl+shift+y keeps Firefox's meaning, the Library (firefox-keys).
    expect(compileKeymap().bindingsFor("downloads")).toEqual(["ctrl+shift+y"]);
  });
});

// docs/specs/firefox-surfaces-trim.md decision 12: Firefox's chatbot is off, so its sidebar key
// would open a panel that does nothing. The other two sidebar actions reach features Vimma keeps.
describe("Firefox's sidebar actions (firefox-surfaces-trim decision 12)", () => {
  test("ai_chatbot_sidebar is gone and ctrl+alt+x is unbound", () => {
    expect(getAction("ai_chatbot_sidebar")).toBeUndefined();
    expect(resolveActionName("browser.sidebar_chatbot")).toBeUndefined();
    const km = compileKeymap();
    for (const mode of ["normal", "insert", "visual", "panel", "help"] as const) {
      expect(km.trie(mode).children.get("ctrl+alt+x"), mode).toBeUndefined();
    }
  });

  test("open_tabs_sidebar and toggle_firefox_sidebar keep their keys", () => {
    const km = compileKeymap();
    expect(km.bindingsFor("open_tabs_sidebar")).toEqual(["ctrl+alt+u"]);
    expect(km.bindingsFor("toggle_firefox_sidebar")).toEqual(["ctrl+alt+z"]);
  });
});

describe("the split actions (docs/specs/multiple-splits.md decision 13, Delivery 4 to 6)", () => {
  test("split_picker, next_split and previous_split are pane actions", () => {
    for (const [name, id] of [
      ["split_picker", "pane.split_picker"],
      ["next_split", "pane.next_split"],
      ["previous_split", "pane.previous_split"],
    ] as const) {
      expect(getAction(name)).toMatchObject({ id, group: "Panes" });
    }
  });

  test("ctrl+b S opens the split picker; ]s and [s step between splits", () => {
    const keymap = compileKeymap();
    expect(keymap.bindingsFor("split_picker")).toEqual(["prefix+shift+s"]);
    expect(keymap.bindingsFor("next_split")).toEqual(["]s"]);
    expect(keymap.bindingsFor("previous_split")).toEqual(["[s"]);
  });
});

// docs/specs/keyboard-logins.md behaviours 1 and 11: the login key has its default keys from
// Delivery part 9 (defaults.test.ts); the command picker has none.
describe("keyboard logins' actions (docs/specs/keyboard-logins.md)", () => {
  test("login_fill is login.fill in Page, and addon_commands is addons.commands in Add-ons", () => {
    expect(getAction("login_fill")).toMatchObject({
      id: "login.fill",
      group: "Page",
      description: "Fill the login form from your password manager (:login)",
    });
    expect(getAction("addon_commands")).toMatchObject({
      id: "addons.commands",
      group: "Add-ons",
      description: "Picker of every add-on's commands (:addoncommands)",
    });
    expect(resolveActionName("login.fill")?.name).toBe("login_fill");
    expect(resolveActionName("addons.commands")?.name).toBe("addon_commands");
  });

  test("addon_commands has no default key, and addons.run is no named action", () => {
    expect(compileKeymap().bindingsFor("addon_commands")).toEqual([]);
    expect(ACTIONS.some((a) => a.id === "addons.run")).toBe(false);
  });
});

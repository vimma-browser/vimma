import { describe, test, expect } from "vitest";
import {
  PINNED_MARK_TEXT,
  gutterOf,
  inRange,
  markSummary,
  markedRows,
  openPanel,
  panelKey,
  refreshPanel,
  rowNumber,
  rowSplitName,
} from "../src/ui/sidepanel.ts";
import { compileKeymap } from "../src/keys/keymap.ts";
import { createDispatcher } from "../src/keys/dispatcher.ts";
import { parseKey } from "../src/keys/keys.ts";

import type { PanelState, PanelTabInfo } from "../src/ui/sidepanel.ts";
import type { Workspaces } from "../src/workspaces/workspaces.ts";
import type { Mode } from "../src/keys/modes.ts";

const model: Workspaces = {
  active: "w2",
  next: 4,
  workspaces: [
    { id: "w1", name: "work", container: "1", tabs: ["t1"], activeTab: "t1", panes: null },
    {
      id: "w2",
      name: "admin",
      container: "2",
      tabs: ["t2", "t3", "t4"],
      activeTab: "t3",
      panes: null,
    },
    { id: "w3", name: "personal", container: "3", tabs: [], activeTab: null, panes: null },
  ],
};

const tabs: Record<string, PanelTabInfo> = {
  t1: { title: "GitHub", url: "https://github.com/" },
  t2: { title: "Mail", url: "https://mail.example.com/inbox" },
  t3: { title: "", url: "about:blank", label: "scratch", playing: true },
  t4: { title: "Bank", url: "https://bank.fi/", foreign: true },
};
const info = (id: string) => tabs[id];

function press(
  s: PanelState,
  actions: {
    id: string;
    arg?: number;
    count?: number;
    page?: number;
    shown?: string | null;
  }[],
) {
  let effect: ReturnType<typeof panelKey>["effect"] = null;
  for (const a of actions) ({ state: s, effect } = panelKey(s, a));
  return { state: s, effect };
}

describe("openPanel", () => {
  test("Given the active workspace, then the header names it and its ctrl+u / ctrl+i neighbours", () => {
    const s = openPanel(model, info, { color: "green" });
    expect(s.workspace).toEqual({ id: "w2", name: "admin", index: 2, color: "green" });
    expect(s.previous).toBe("work");
    expect(s.next).toBe("personal");
  });

  test("Given its tabs, then one numbered row each: label, host, active, foreign, playing", () => {
    const s = openPanel(model, info);
    expect(s.rows).toEqual([
      {
        tabId: "t2",
        number: 1,
        display: "Mail",
        host: "mail.example.com",
        active: false,
        foreign: false,
        playing: false,
        pinned: false,
        asleep: false,
        split: null,
      },
      {
        tabId: "t3",
        number: 2,
        display: "scratch",
        host: "about:blank",
        active: true,
        foreign: false,
        playing: true,
        pinned: false,
        asleep: false,
        split: null,
      },
      {
        tabId: "t4",
        number: 3,
        display: "Bank",
        host: "bank.fi",
        active: false,
        foreign: true,
        playing: false,
        pinned: false,
        asleep: false,
        split: null,
      },
    ]);
  });

  test("a sleeping tab's item is marked asleep and keeps its width (tab-sleep, behaviour 14)", () => {
    const sleepy = (id: string) => (id === "t4" ? { ...tabs.t4, asleep: true } : tabs[id]);
    const rows = openPanel(model, sleepy).rows;
    expect(rows.map((r) => r.asleep)).toEqual([false, false, true]);
    const awake = openPanel(model, info).rows;
    // Only the flag differs: number, label and host, which the row's columns hold, stay.
    expect({ ...rows[2], asleep: false }).toEqual(awake[2]);
  });

  // docs/specs/tab-colors.md, behaviour 6.
  test("a row carries its tab's colour, and none without a rule", () => {
    const coloured = (id: string) => (id === "t2" ? { ...tabs.t2, color: "red" } : tabs[id]);
    const rows = openPanel(model, coloured).rows;
    expect(rows.map((r) => r.color)).toEqual(["red", undefined, undefined]);
    expect(openPanel(model, info).rows.some((r) => "color" in r)).toBe(false);
    // A null colour (no rule) is no field either, and only the colour differs.
    const none = (id: string) => ({ ...tabs[id], color: null });
    expect(openPanel(model, none).rows).toEqual(openPanel(model, info).rows);
    const { color, ...rest } = rows[0] as (typeof rows)[number];
    expect(color).toBe("red");
    expect(rest).toEqual(openPanel(model, info).rows[0]);
  });

  test("a temporary tab's row carries its number (temporary-containers decision 16)", () => {
    const temp = (id: string) => (id === "t3" ? { ...tabs.t3, temporary: 2 } : tabs[id]);
    const rows = openPanel(model, temp).rows;
    expect(rows.map((r) => r.temporary)).toEqual([undefined, 2, undefined]);
    expect(openPanel(model, info).rows.some((r) => "temporary" in r)).toBe(false);
  });

  test("Given no selection asked for, then the active tab's row is highlighted", () => {
    expect(openPanel(model, info).selected).toBe(1);
  });

  test("Given the last workspace, then the neighbours wrap as ctrl+i / ctrl+u do", () => {
    const s = openPanel({ ...model, active: "w3" }, info);
    expect([s.previous, s.next]).toEqual(["admin", "work"]);
    expect(s.rows).toEqual([]);
    expect(s.selected).toBe(0);
  });

  test("Given one workspace, then it has no neighbours", () => {
    const one = { ...model, active: "w1", workspaces: model.workspaces.slice(0, 1) };
    const s = openPanel(one, info);
    expect([s.previous, s.next]).toEqual([null, null]);
  });

  test("Given the agent workspace, then the header names the ctrl+b ( / ctrl+b ) targets past it", () => {
    // docs/specs/vimma-mcp.md decision 9: the cycle skips the agent workspace (w3 here), so the
    // header must not name it as a neighbour.
    const skip = new Set(["w3"]);
    const last = openPanel({ ...model, active: "w2" }, info, { skip });
    expect([last.previous, last.next]).toEqual(["work", "work"]);
    const first = openPanel({ ...model, active: "w1" }, info, { skip });
    expect([first.previous, first.next]).toEqual(["admin", "admin"]);
    const again = refreshPanel(last, { ...model, active: "w2" }, info, { skip });
    expect([again.previous, again.next]).toEqual(["work", "work"]);
  });

  test("Given only the agent workspace besides this one, then there are no neighbours", () => {
    const two = {
      ...model,
      active: "w1",
      workspaces: model.workspaces.filter((w) => w.id !== "w2"),
    };
    const s = openPanel(two, info, { skip: new Set(["w3"]) });
    expect([s.previous, s.next]).toEqual([null, null]);
  });

  test("Given the agent workspace is the active one, then its neighbours are the cycle's", () => {
    const s = openPanel({ ...model, active: "w3" }, info, { skip: new Set(["w3"]) });
    expect([s.previous, s.next]).toEqual(["admin", "work"]);
  });

  test("Given the private workspace, then its head says so and its neighbours are the host's", () => {
    const priv = {
      active: "◆ private",
      next: 1,
      workspaces: [
        {
          id: "◆ private",
          name: "private",
          container: "",
          tabs: ["t1", "t2"],
          activeTab: "t2",
          panes: null,
        },
      ],
    };
    const s = openPanel(priv, info, { private: true, neighbours: ["home", "work"] });
    expect(s.workspace).toMatchObject({ id: "◆ private", name: "private", private: true });
    expect([s.previous, s.next]).toEqual(["home", "work"]);
    expect(s.rows.map((r) => r.tabId)).toEqual(["t1", "t2"]);
    const again = refreshPanel(s, priv, info, { private: true, neighbours: ["home", "work"] });
    expect(again.workspace.private).toBe(true);
    expect([again.previous, again.next]).toEqual(["home", "work"]);
  });

  test("Given a tab the host no longer knows, then its row still says something", () => {
    const s = openPanel({ ...model, active: "w1" }, () => undefined);
    expect(s.rows[0]).toMatchObject({ display: "New Tab", host: "" });
  });
});

describe("panelKey", () => {
  const s = openPanel(model, info);

  test("j / k move the highlight and stop at the ends", () => {
    expect(press(s, [{ id: "panel.down" }]).state.selected).toBe(2);
    expect(press(s, [{ id: "panel.down" }, { id: "panel.down" }]).state.selected).toBe(2);
    expect(press(s, [{ id: "panel.up" }, { id: "panel.up" }]).state.selected).toBe(0);
  });

  test("Enter selects the highlighted tab", () => {
    expect(press(s, [{ id: "panel.up" }, { id: "panel.open" }]).effect).toEqual({
      type: "select",
      id: "t2",
    });
  });

  test("Enter without a range leaves the panel's state as it was", () => {
    // The panel redraws only when panelKey hands back another state (ui/side-panel.mts).
    expect(press(s, [{ id: "panel.open" }]).state).toBe(s);
  });

  test("a digit selects that row's tab", () => {
    expect(press(s, [{ id: "panel.select", arg: 3 }]).effect).toEqual({ type: "select", id: "t4" });
  });

  test("a digit past the last row selects nothing and says so", () => {
    const { state, effect } = press(s, [{ id: "panel.select", arg: 4 }]);
    expect(state).toBe(s);
    expect(effect).toEqual({ type: "refuse", text: "no tab 4 in admin" });
  });

  test("Enter in an empty workspace does nothing", () => {
    const empty = openPanel({ ...model, active: "w3" }, info);
    expect(press(empty, [{ id: "panel.open" }]).effect).toBeNull();
  });

  test("Esc closes", () => {
    expect(press(s, [{ id: "panel.close" }]).effect).toEqual({ type: "close" });
  });

  test("an action that is not the panel's leaves it as it is", () => {
    expect(press(s, [{ id: "tab.new" }])).toEqual({ state: s, effect: null });
  });

  // docs/specs/key-handling-batch.md § 4
  test("x closes the highlighted tab and moves the highlight to the next row", () => {
    const { state, effect } = press(s, [{ id: "panel.up" }, { id: "panel.close_tab" }]);
    expect(effect).toEqual({ type: "closeTab", id: "t2" });
    expect(state.rows[state.selected]?.tabId).toBe("t3");
  });

  test("x on the last row moves the highlight to the row before it", () => {
    const { state, effect } = press(s, [{ id: "panel.down" }, { id: "panel.close_tab" }]);
    expect(effect).toEqual({ type: "closeTab", id: "t4" });
    expect(state.rows[state.selected]?.tabId).toBe("t3");
  });

  test("x after the refresh closes the next tab: three x close three rows", () => {
    let state = press(s, [{ id: "panel.up" }]).state;
    const closed: string[] = [];
    let left = model;
    for (let i = 0; i < 3; i++) {
      const r = panelKey(state, { id: "panel.close_tab" });
      if (r.effect?.type !== "closeTab") throw new Error("x closed no tab");
      closed.push(r.effect.id);
      left = {
        ...left,
        workspaces: left.workspaces.map((w) =>
          w.id === "w2" ? { ...w, tabs: w.tabs.filter((t) => t !== closed.at(-1)) } : w,
        ),
      };
      state = refreshPanel(r.state, left, info);
    }
    expect(closed).toEqual(["t2", "t3", "t4"]);
    expect(state.rows).toEqual([]);
  });

  test("x on a pinned tab refuses and closes nothing", () => {
    const pinned = openPanel(model, (id) => ({ ...tabs[id], pinned: id === "t3" }));
    expect(pinned.rows[1]?.pinned).toBe(true);
    const { state, effect } = press(pinned, [{ id: "panel.close_tab" }]);
    expect(state).toBe(pinned);
    expect(effect).toEqual({ type: "refuse", text: "pinned tab: unpin it to close it" });
  });

  // docs/specs/close-active-tab.md
  test("close_active_tab closes the active tab, not the highlighted one", () => {
    const { state, effect } = press(s, [{ id: "panel.up" }, { id: "panel.close_active_tab" }]);
    expect(effect).toEqual({ type: "closeTab", id: "t3" });
    expect(state.rows[state.selected]?.tabId).toBe("t2");
  });

  test("close_active_tab on the highlighted active tab moves the highlight as x does", () => {
    const { state, effect } = press(s, [{ id: "panel.close_active_tab" }]);
    expect(effect).toEqual({ type: "closeTab", id: "t3" });
    expect(state.rows[state.selected]?.tabId).toBe("t4");
    const last = openPanel(
      {
        ...model,
        workspaces: model.workspaces.map((w) => ({ ...w, activeTab: w.tabs.at(-1) ?? null })),
      },
      info,
    );
    const r = press(last, [{ id: "panel.close_active_tab" }]);
    expect(r.effect).toEqual({ type: "closeTab", id: "t4" });
    expect(r.state.rows[r.state.selected]?.tabId).toBe("t3");
  });

  test("close_active_tab keeps the highlight's tab after the refresh", () => {
    const r = press(s, [{ id: "panel.up" }, { id: "panel.close_active_tab" }]);
    const left = {
      ...model,
      workspaces: model.workspaces.map((w) =>
        w.id === "w2" ? { ...w, tabs: ["t2", "t4"], activeTab: "t4" } : w,
      ),
    };
    const next = refreshPanel(r.state, left, info);
    expect(next.rows[next.selected]?.tabId).toBe("t2");
  });

  test("close_active_tab on a pinned active tab refuses as x does", () => {
    const pinned = openPanel(model, (id) => ({ ...tabs[id], pinned: id === "t3" }));
    const { state, effect } = press(pinned, [{ id: "panel.close_active_tab" }]);
    expect(state).toBe(pinned);
    expect(effect).toEqual({ type: "refuse", text: "pinned tab: unpin it to close it" });
  });

  test("close_active_tab with no active row (an empty workspace) does nothing", () => {
    const empty = openPanel({ ...model, active: "w3" }, info);
    expect(press(empty, [{ id: "panel.close_active_tab" }]).effect).toBeNull();
  });

  // The host passes the tab the window shows: a pinned tab is in no workspace, so the model's
  // active tab can be another, unpinned one (docs/specs/close-active-tab.md decision 2).
  test("close_active_tab closes the shown tab the host names, not the model's active row", () => {
    const { effect } = press(s, [{ id: "panel.close_active_tab", shown: "t2" }]);
    expect(effect).toEqual({ type: "closeTab", id: "t2" });
  });

  test("close_active_tab finds the shown tab the host names wherever its row is", () => {
    const { effect } = press(s, [{ id: "panel.close_active_tab", shown: "t4" }]);
    expect(effect).toEqual({ type: "closeTab", id: "t4" });
  });

  test("close_active_tab with no shown row (a pinned tab is shown) closes nothing", () => {
    const { state, effect } = press(s, [{ id: "panel.close_active_tab", shown: null }]);
    expect(state).toBe(s);
    expect(effect).toEqual({ type: "refuse", text: "pinned tab: unpin it to close it" });
  });

  test("a count before close_active_tab closes one tab", () => {
    expect(panelKey(s, { id: "panel.close_active_tab", count: 3 }).effect).toEqual({
      type: "closeTab",
      id: "t3",
    });
  });

  test("x in an empty workspace does nothing", () => {
    const empty = openPanel({ ...model, active: "w3" }, info);
    expect(press(empty, [{ id: "panel.close_tab" }]).effect).toBeNull();
  });

  // docs/specs/m3-workspaces.md, "Settled: moving a background tab from the side panel"
  test("m moves the highlighted tab, not the selected one: the host asks where", () => {
    const { state, effect } = press(s, [{ id: "panel.up" }, { id: "panel.move" }]);
    expect(effect).toEqual({ type: "move", id: "t2" });
    expect(state.rows[state.selected]?.tabId).toBe("t2");
  });

  test("m on a pinned tab refuses", () => {
    const pinned = openPanel(model, (id) => ({ ...tabs[id], pinned: id === "t3" }));
    expect(press(pinned, [{ id: "panel.move" }]).effect).toEqual({
      type: "refuse",
      text: "pinned tab: unpin it to move it",
    });
  });

  test("m in an empty workspace does nothing", () => {
    const empty = openPanel({ ...model, active: "w3" }, info);
    expect(press(empty, [{ id: "panel.move" }]).effect).toBeNull();
  });

  test("m is panel.move in panel mode", () => {
    const d = createDispatcher(compileKeymap());
    expect(d.dispatch("panel", parseKey("m"))).toEqual({
      kind: "action",
      action: { id: "panel.move" },
    });
  });
});

describe("refreshPanel", () => {
  test("Given the highlighted tab is still listed, then the highlight stays on it", () => {
    const s = press(openPanel(model, info), [{ id: "panel.down" }]).state;
    const moved = {
      ...model,
      workspaces: model.workspaces.map((w) =>
        w.id === "w2" ? { ...w, tabs: ["t5", "t2", "t3", "t4"] } : w,
      ),
    };
    const next = refreshPanel(s, moved, info);
    expect(next.rows[next.selected]?.tabId).toBe("t4");
  });

  // docs/specs/tab-sleep.md decision 23: a tab's row id is its browser's panel, which a discard
  // takes away, so after `z` the row is listed under a new id in the same place.
  test("Given the highlighted tab is listed under a new id in the same place, then the highlight stays on its row", () => {
    const s = press(openPanel(model, info), [{ id: "panel.down" }]).state;
    expect(s.rows[s.selected]?.tabId).toBe("t4");
    const slept = {
      ...model,
      workspaces: model.workspaces.map((w) =>
        w.id === "w2" ? { ...w, tabs: ["t2", "t3", "t4b"] } : w,
      ),
    };
    const asleep = (id: string) => (id === "t4b" ? { ...tabs.t4, asleep: true } : info(id));
    const next = refreshPanel(s, slept, asleep);
    expect(next.rows[next.selected]?.tabId).toBe("t4b");
  });

  test("Given the highlighted tab closed as another opened, then the highlight goes to the active tab", () => {
    const s = press(openPanel(model, info), [{ id: "panel.down" }]).state;
    expect(s.rows[s.selected]?.tabId).toBe("t4");
    const swapped = {
      ...model,
      workspaces: model.workspaces.map((w) =>
        w.id === "w2" ? { ...w, tabs: ["t3", "t2", "t5"] } : w,
      ),
    };
    // Even asleep (a tab restored lazily), the new row is another tab: its name differs.
    const next = refreshPanel(s, swapped, (id) =>
      id === "t5" ? { ...tabs.t1, asleep: true } : info(id),
    );
    expect(next.rows[next.selected]?.tabId).toBe("t3");
  });

  test("Given the highlighted tab closed and a tab listed before fell asleep in its place, then the highlight goes to the active tab", () => {
    const first = {
      ...model,
      workspaces: model.workspaces.map((w) => ({ ...w, activeTab: w.tabs[0] ?? null })),
    };
    const s = press(openPanel(first, info), [{ id: "panel.last" }]).state;
    expect(s.rows[s.selected]?.tabId).toBe("t4");
    const moved = {
      ...first,
      workspaces: first.workspaces.map((w) =>
        w.id === "w2" ? { ...w, tabs: ["t2", "t5", "t3"] } : w,
      ),
    };
    // t3 was listed already: it is not t4 under a new id, even asleep under t4's name.
    const next = refreshPanel(s, moved, (id) =>
      id === "t3" ? { ...tabs.t4, asleep: true } : id === "t5" ? tabs.t1 : info(id),
    );
    expect(next.rows[next.selected]?.tabId).toBe("t2");
  });

  test("Given the highlighted tab slept as another tab opened, then the highlight goes to the active tab", () => {
    const s = press(openPanel(model, info), [{ id: "panel.down" }]).state;
    const more = {
      ...model,
      workspaces: model.workspaces.map((w) =>
        w.id === "w2" ? { ...w, tabs: ["t2", "t3", "t4b", "t6"] } : w,
      ),
    };
    const asleep = (id: string) =>
      id === "t4b" ? { ...tabs.t4, asleep: true } : id === "t6" ? tabs.t1 : info(id);
    const next = refreshPanel(s, more, asleep);
    expect(next.rows[next.selected]?.tabId).toBe("t3");
  });

  test("Given the highlighted tab is still listed, then the highlight follows it, whatever sleeps in its old place", () => {
    const s = press(openPanel(model, info), [{ id: "panel.down" }]).state;
    const moved = {
      ...model,
      workspaces: model.workspaces.map((w) =>
        w.id === "w2" ? { ...w, tabs: ["t2", "t4", "t9"] } : w,
      ),
    };
    const next = refreshPanel(s, moved, (id) =>
      id === "t9" ? { ...tabs.t4, asleep: true } : info(id),
    );
    expect(next.rows[next.selected]?.tabId).toBe("t4");
  });

  test("Given the highlighted tab closed, then the highlight goes to the active tab, as before", () => {
    const s = press(openPanel(model, info), [{ id: "panel.down" }]).state;
    const closed = {
      ...model,
      workspaces: model.workspaces.map((w) => (w.id === "w2" ? { ...w, tabs: ["t2", "t3"] } : w)),
    };
    const next = refreshPanel(s, closed, info);
    expect(next.rows[next.selected]?.tabId).toBe("t3");
  });

  test("Given another workspace (ctrl+i), then it lists that one, its active tab highlighted", () => {
    const s = press(openPanel(model, info), [{ id: "panel.down" }]).state;
    const next = refreshPanel(s, { ...model, active: "w1" }, info, { color: "blue" });
    expect(next.workspace).toEqual({ id: "w1", name: "work", index: 1, color: "blue" });
    expect(next.rows.map((r) => r.tabId)).toEqual(["t1"]);
    expect(next.selected).toBe(0);
  });
});

describe("panel keys in the keymap", () => {
  const keymap = compileKeymap();
  const feed = (mode: Mode, keys: string) => {
    const d = createDispatcher(keymap);
    return keys.split(" ").map((k) => d.dispatch(mode, parseKey(k)));
  };

  test("space n (a leader binding from config.toml) closes the panel from panel mode", () => {
    const d = createDispatcher(
      compileKeymap({ keys: { toggle_sidebar: ["prefix+b", "<leader>n"] } }),
    );
    const r = ["space", "n"].map((k) => d.dispatch("panel", parseKey(k)));
    expect(r.at(-1)).toEqual({
      kind: "action",
      action: { id: "sidebar.toggle" },
    });
  });

  test("prefix b toggles it from panel mode", () => {
    expect(feed("panel", "ctrl+b b").at(-1)).toMatchObject({ action: { id: "sidebar.toggle" } });
  });

  test("z puts the highlighted or marked tabs to sleep (tab-sleep decision 15)", () => {
    expect(feed("panel", "z")[0]).toEqual({ kind: "action", action: { id: "panel.sleep" } });
  });

  test("x closes the tab and ctrl+shift+t reopens one in panel mode", () => {
    expect(feed("panel", "x")[0]).toEqual({ kind: "action", action: { id: "panel.close_tab" } });
    expect(feed("panel", "ctrl+shift+t")[0]).toEqual({
      kind: "action",
      action: { id: "tab.restore" },
    });
  });

  // docs/specs/side-panel-counts.md decision 1: a digit is a count, as in normal mode.
  test("a digit is a count: 4 j, 3 k, 1 2 G, 3 Enter", () => {
    expect(feed("panel", "4 j")).toEqual([
      { kind: "pending" },
      { kind: "action", action: { id: "panel.down", count: 4 } },
    ]);
    expect(feed("panel", "3 k").at(-1)).toEqual({
      kind: "action",
      action: { id: "panel.up", count: 3 },
    });
    expect(feed("panel", "1 2 shift+g").at(-1)).toEqual({
      kind: "action",
      action: { id: "panel.last", count: 12 },
    });
    expect(feed("panel", "3 enter").at(-1)).toEqual({
      kind: "action",
      action: { id: "panel.open", count: 3 },
    });
  });

  test("g g, G, ctrl+d and ctrl+u in panel mode", () => {
    expect(feed("panel", "g g").at(-1)).toEqual({ kind: "action", action: { id: "panel.first" } });
    expect(feed("panel", "shift+g")[0]).toEqual({ kind: "action", action: { id: "panel.last" } });
    expect(feed("panel", "ctrl+d")[0]).toEqual({
      kind: "action",
      action: { id: "panel.half_down" },
    });
    expect(feed("panel", "ctrl+u")[0]).toEqual({
      kind: "action",
      action: { id: "panel.half_up" },
    });
  });

  test("a count before x is dropped by the panel: x closes one tab", () => {
    expect(feed("panel", "3 x").at(-1)).toEqual({
      kind: "action",
      action: { id: "panel.close_tab", count: 3 },
    });
    const s = openPanel(model, info);
    expect(panelKey(s, { id: "panel.close_tab", count: 3 }).effect).toEqual({
      type: "closeTab",
      id: "t3",
    });
  });

  test("leader bindings still do not fire in insert mode", () => {
    expect(feed("insert", "space")[0]).toEqual({ kind: "pass" });
  });
});

// docs/specs/side-panel-counts.md: counts, gg, G, {N}G, ctrl+d / ctrl+u and row numbers.
describe("counts and jumps", () => {
  const ids = Array.from({ length: 12 }, (_, i) => `n${i + 1}`);
  const long = {
    ...model,
    workspaces: model.workspaces.map((w) =>
      w.id === "w2" ? { ...w, tabs: ids, activeTab: "n1" } : w,
    ),
  };
  const s = openPanel(long, (id) => ({ title: id }));
  const at = (st: PanelState) => st.selected;

  test("4 j moves down four rows and 3 k up three, clamped at the ends", () => {
    expect(at(press(s, [{ id: "panel.down", count: 4 }]).state)).toBe(4);
    expect(
      at(
        press(s, [
          { id: "panel.down", count: 4 },
          { id: "panel.up", count: 3 },
        ]).state,
      ),
    ).toBe(1);
    expect(at(press(s, [{ id: "panel.down", count: 40 }]).state)).toBe(11);
    expect(at(press(s, [{ id: "panel.up", count: 5 }]).state)).toBe(0);
  });

  test("gg goes to the first row, G to the last", () => {
    expect(at(press(s, [{ id: "panel.last" }]).state)).toBe(11);
    expect(at(press(s, [{ id: "panel.last" }, { id: "panel.first" }]).state)).toBe(0);
  });

  test("{N}G goes to row N, past 9 too, and past the end to the last row", () => {
    expect(at(press(s, [{ id: "panel.last", count: 10 }]).state)).toBe(9);
    expect(at(press(s, [{ id: "panel.last", count: 99 }]).state)).toBe(11);
    expect(press(s, [{ id: "panel.last", count: 10 }]).effect).toBeNull();
  });

  test("{N} Enter goes to tab N; past the last row it says so", () => {
    expect(press(s, [{ id: "panel.open", count: 11 }]).effect).toEqual({
      type: "select",
      id: "n11",
    });
    expect(press(s, [{ id: "panel.open", count: 13 }]).effect).toEqual({
      type: "refuse",
      text: "no tab 13 in admin",
    });
  });

  test("ctrl+d / ctrl+u move half the rows shown; a count moves that many rows", () => {
    expect(at(press(s, [{ id: "panel.half_down", page: 8 }]).state)).toBe(4);
    expect(
      at(
        press(s, [
          { id: "panel.half_down", page: 8 },
          { id: "panel.half_up", page: 8 },
        ]).state,
      ),
    ).toBe(0);
    expect(at(press(s, [{ id: "panel.half_down", page: 1 }]).state)).toBe(1);
    expect(at(press(s, [{ id: "panel.half_down" }]).state)).toBe(1);
    expect(at(press(s, [{ id: "panel.half_down", page: 8, count: 3 }]).state)).toBe(3);
  });

  test("a count does not change what space, V and m act on", () => {
    const r = press(s, [{ id: "panel.mark", count: 3 }]);
    expect(r.state.marked).toEqual(["n1"]);
  });
});

describe("rowNumber", () => {
  test("absolute: the tab's number", () => {
    expect([0, 1, 2].map((i) => rowNumber("absolute", i, 1))).toEqual([1, 2, 3]);
  });
  test("relative: the distance from the highlight, 0 on it", () => {
    expect([0, 1, 2, 3].map((i) => rowNumber("relative", i, 1))).toEqual([1, 0, 1, 2]);
  });
  test("hybrid: the highlighted row its own number, the others their distance", () => {
    expect([0, 1, 2, 3].map((i) => rowNumber("hybrid", i, 1))).toEqual([1, 2, 1, 2]);
  });
});

// docs/specs/m4-side-panel-multiselect.md: marks, a line-wise range, and Enter showing the
// marked tabs together as panes.
describe("marks", () => {
  const five: Workspaces = {
    ...model,
    workspaces: model.workspaces.map((w) =>
      w.id === "w2" ? { ...w, tabs: ["t2", "t3", "t4", "t5", "t6"], activeTab: "t2" } : w,
    ),
  };
  const more: Record<string, PanelTabInfo> = {
    ...tabs,
    t5: { title: "Docs" },
    t6: { title: "Pinned", pinned: true },
  };
  const info5 = (id: string) => more[id];
  const open = () => openPanel(five, info5);
  const withTabs = (list: string[]): typeof five => ({
    ...five,
    workspaces: five.workspaces.map((w) => (w.id === "w2" ? { ...w, tabs: list } : w)),
  });
  const SPACE = { id: "panel.mark" };
  const V = { id: "panel.visual" };
  const J = { id: "panel.down" };
  const K = { id: "panel.up" };
  const ENTER = { id: "panel.open" };
  const ESC = { id: "panel.close" };

  test("a new panel has no marks and no range", () => {
    const s = open();
    expect(s.marked).toEqual([]);
    expect(s.anchor).toBeNull();
    expect(markSummary(s)).toBe("");
  });

  test("space marks the highlighted row and leaves the highlight on it", () => {
    const { state } = press(open(), [SPACE]);
    expect(state.marked).toEqual(["t2"]);
    expect(state.selected).toBe(0);
    expect(markSummary(state)).toBe("1 marked");
  });

  test("space again on the same row unmarks it, the highlight still there", () => {
    const { state } = press(open(), [J, SPACE, SPACE]);
    expect(state.marked).toEqual([]);
    expect(state.selected).toBe(1);
  });

  test("only j / k move the highlight between marks", () => {
    let { state } = press(open(), [SPACE, J, SPACE]);
    expect(state.marked).toEqual(["t2", "t3"]);
    expect(state.selected).toBe(1);
    expect(markSummary(state)).toBe("2 marked");
    ({ state } = press(state, [K, SPACE]));
    expect(state.marked).toEqual(["t3"]);
    expect(state.selected).toBe(0);
  });

  test("space on the last row marks it and stays there", () => {
    const once = press(openPanel(model, info), [J, SPACE]).state;
    expect(once.marked).toEqual(["t4"]);
    expect(once.selected).toBe(2);
    expect(press(once, [SPACE]).state.marked).toEqual([]);
  });

  test("space on a pinned row refuses and marks nothing", () => {
    const { state, effect } = press(open(), [J, J, J, J, SPACE]);
    expect(state.marked).toEqual([]);
    expect(effect).toEqual({ type: "refuse", text: PINNED_MARK_TEXT });
  });

  test("V starts a range that j / k stretch; V again marks every row in it", () => {
    let { state } = press(open(), [J, V, J, J]);
    expect(state.anchor).toBe("t3");
    expect(inRange(state, 0)).toBe(false);
    expect([1, 2, 3].map((i) => inRange(state, i))).toEqual([true, true, true]);
    expect(inRange(state, 4)).toBe(false);
    expect(markSummary(state)).toBe("range: 3");
    ({ state } = press(state, [V]));
    expect(state.anchor).toBeNull();
    expect(state.marked).toEqual(["t3", "t4", "t5"]);
    expect(markSummary(state)).toBe("3 marked");
  });

  test("a range upward, ended by space, adds to the marks already there", () => {
    const { state } = press(open(), [SPACE, J, J, V, K, SPACE]);
    expect(state.marked).toEqual(["t2", "t3", "t4"]);
    expect(state.anchor).toBeNull();
    expect(state.selected).toBe(1);
  });

  test("a range skips a pinned row", () => {
    const { state, effect } = press(open(), [J, J, J, V, J, V]);
    expect(state.marked).toEqual(["t5"]);
    expect(effect).toBeNull();
  });

  test("the summary counts the range and the marks while both exist", () => {
    const { state } = press(open(), [SPACE, J, V, J]);
    expect(markSummary(state)).toBe("range: 2 · 1 marked");
  });

  test("Esc ends the range first, then clears the marks, then closes", () => {
    let r = press(open(), [SPACE, J, V, J, ESC]);
    expect(r.state.anchor).toBeNull();
    expect(r.state.marked).toEqual(["t2"]);
    expect(r.effect).toBeNull();
    r = press(r.state, [ESC]);
    expect(r.state.marked).toEqual([]);
    expect(r.effect).toBeNull();
    r = press(r.state, [ESC]);
    expect(r.effect).toEqual({ type: "close" });
  });

  test("Enter with two marks or more shows them together, in row order", () => {
    const { effect } = press(open(), [J, J, SPACE, K, K, SPACE, J, ENTER]);
    expect(effect).toEqual({ type: "together", ids: ["t2", "t4"], focus: "t2" });
  });

  test("Enter focuses the highlighted row when it is marked, else the first marked", () => {
    const on = press(open(), [SPACE, J, SPACE, J, SPACE, K, ENTER]).effect;
    expect(on).toEqual({ type: "together", ids: ["t2", "t3", "t4"], focus: "t3" });
    const off = press(open(), [J, SPACE, J, SPACE, J, ENTER]).effect;
    expect(off).toEqual({ type: "together", ids: ["t3", "t4"], focus: "t3" });
  });

  test("Enter with one mark goes to that tab, as Enter on its row", () => {
    const { effect } = press(open(), [J, SPACE, J, J, ENTER]);
    expect(effect).toEqual({ type: "select", id: "t3" });
  });

  test("Enter in a range marks it, then shows the marks together", () => {
    const { effect } = press(open(), [V, J, J, ENTER]);
    expect(effect).toEqual({ type: "together", ids: ["t2", "t3", "t4"], focus: "t4" });
  });

  test("Enter without marks still goes to the highlighted tab; a digit ignores the marks", () => {
    expect(press(open(), [J, ENTER]).effect).toEqual({ type: "select", id: "t3" });
    expect(press(open(), [SPACE, J, SPACE, J, { id: "panel.select", arg: 4 }]).effect).toEqual({
      type: "select",
      id: "t5",
    });
  });

  test("x keeps the marks of the other rows; the refresh drops a closed tab's mark", () => {
    let { state } = press(open(), [SPACE, J, SPACE]);
    expect(state.marked).toEqual(["t2", "t3"]);
    ({ state } = press(state, [{ id: "panel.close_tab" }]));
    state = refreshPanel(state, withTabs(["t2", "t4", "t5", "t6"]), info5);
    expect(state.marked).toEqual(["t2"]);
  });

  test("a refresh in the same workspace keeps marks and the range on listed tabs", () => {
    const s = press(open(), [SPACE, J, V]).state;
    const next = refreshPanel(s, five, info5);
    expect(next.marked).toEqual(["t2"]);
    expect(next.anchor).toBe("t3");
  });

  test("a refresh whose range anchor closed ends the range", () => {
    const s = press(open(), [J, V, J]).state;
    expect(refreshPanel(s, withTabs(["t2", "t4", "t5", "t6"]), info5).anchor).toBeNull();
  });

  test("marks follow their tabs when the order changes, and stay in row order", () => {
    const s = press(open(), [SPACE, J, J, SPACE]).state;
    expect(s.marked).toEqual(["t2", "t4"]);
    expect(refreshPanel(s, withTabs(["t4", "t3", "t2", "t5", "t6"]), info5).marked).toEqual([
      "t4",
      "t2",
    ]);
  });

  test("another workspace (ctrl+b )) clears the marks and the range", () => {
    const s = press(open(), [SPACE, J, V]).state;
    const next = refreshPanel(s, { ...five, active: "w1" }, info5);
    expect(next.marked).toEqual([]);
    expect(next.anchor).toBeNull();
  });

  test("markedRows lists the marked rows in row order", () => {
    const s = press(open(), [J, J, SPACE, K, K, SPACE]).state;
    expect(markedRows(s).map((r) => r.tabId)).toEqual(["t2", "t4"]);
  });

  test("the default keys: space marks, V starts a range, in panel mode", () => {
    const d = createDispatcher(compileKeymap());
    expect(d.dispatch("panel", parseKey("space"))).toEqual({
      kind: "action",
      action: { id: "panel.mark" },
    });
    expect(d.dispatch("panel", parseKey("V"))).toEqual({
      kind: "action",
      action: { id: "panel.visual" },
    });
  });

  test("they are rebindable under [modal.panel]", () => {
    const d = createDispatcher(
      compileKeymap({ modal: { panel: { m: "panel_mark", v: "panel_visual" } } }),
    );
    expect(d.dispatch("panel", parseKey("m"))).toEqual({
      kind: "action",
      action: { id: "panel.mark" },
    });
    expect(d.dispatch("panel", parseKey("v"))).toEqual({
      kind: "action",
      action: { id: "panel.visual" },
    });
  });

  test("with a leader binding added, space waits for the next key and then marks", () => {
    const d = createDispatcher(
      compileKeymap({ keys: { toggle_sidebar: ["prefix+b", "<leader>n"] } }),
    );
    expect(d.dispatch("panel", parseKey("space"))).toEqual({ kind: "pending" });
    expect(d.ambiguous()).toBe(true);
    expect(d.flush()).toEqual({ kind: "action", action: { id: "panel.mark" } });
  });
});

// docs/specs/side-panel-unsplit.md: the split's panes start marked; Enter applies a change.
describe("a split in the panel", () => {
  const five = {
    ...model,
    workspaces: model.workspaces.map((w) =>
      w.id === "w2" ? { ...w, tabs: ["t2", "t3", "t4", "t5", "t6"], activeTab: "t3" } : w,
    ),
  };
  const more: Record<string, PanelTabInfo> = {
    ...tabs,
    t5: { title: "Docs" },
    t6: { title: "Chat" },
  };
  const info5 = (id: string) => more[id];
  /** t2, t3, t4 are the panes, t3's has focus; the highlight starts on t3 (the active tab). */
  const split = { panes: ["t4", "t2", "t3"], paneFocus: "t3" };
  const open = () => openPanel(five, info5, split);
  const SPACE = { id: "panel.mark" };
  const V = { id: "panel.visual" };
  const J = { id: "panel.down" };
  const K = { id: "panel.up" };
  const ENTER = { id: "panel.open" };
  const ESC = { id: "panel.close" };

  test("the panes start marked, in row order, and the header names the split", () => {
    const s = open();
    expect(s.panes).toEqual(["t2", "t3", "t4"]);
    expect(s.marked).toEqual(["t2", "t3", "t4"]);
    expect(s.anchor).toBeNull();
    expect(markSummary(s)).toBe("split: 3 panes");
  });

  test("without a split nothing is marked, as before", () => {
    for (const s of [openPanel(five, info5), openPanel(five, info5, { panes: [] })]) {
      expect(s.panes).toEqual([]);
      expect(s.marked).toEqual([]);
      expect(markSummary(s)).toBe("");
    }
  });

  test("a pane tab not listed in the workspace is not marked", () => {
    const s = openPanel(five, info5, { panes: ["t2", "t3", "gone"], paneFocus: "t2" });
    expect(s.panes).toEqual(["t2", "t3"]);
    expect(s.marked).toEqual(["t2", "t3"]);
  });

  test("space unmarks a pane and marks another tab; the header says what Enter will do", () => {
    let { state } = press(open(), [SPACE, J]);
    expect(state.marked).toEqual(["t2", "t4"]);
    expect(markSummary(state)).toBe("split: 3 → 2");
    ({ state } = press(state, [J, SPACE]));
    expect(state.marked).toEqual(["t2", "t4", "t5"]);
    expect(markSummary(state)).toBe("split: 3 → 3");
    ({ state } = press(state, [K, K, K, K, SPACE, J, J, SPACE, J]));
    expect(state.marked).toEqual(["t5"]);
    expect(markSummary(state)).toBe("split: 3 → 1 (unsplit)");
    ({ state } = press(state, [SPACE]));
    expect(state.marked).toEqual([]);
    expect(markSummary(state)).toBe("split: 3 → 0 (unsplit)");
  });

  test("marking back to the panes reads as unchanged", () => {
    const { state } = press(open(), [SPACE, SPACE]);
    expect(state.marked).toEqual(["t2", "t3", "t4"]);
    expect(markSummary(state)).toBe("split: 3 panes");
  });

  test("an open range is counted before the split", () => {
    const { state } = press(open(), [J, V, J]);
    expect(markSummary(state)).toBe("range: 2 · split: 3 panes");
  });

  test("the gutter: ● marked, ○ a pane that will leave, │ in a range, else blank", () => {
    let { state } = press(open(), [SPACE, J]);
    expect([0, 1, 2, 3, 4].map((i) => gutterOf(state, i))).toEqual(["●", "○", "●", "", ""]);
    ({ state } = press(state, [J, V, J]));
    expect([0, 1, 2, 3, 4].map((i) => gutterOf(state, i))).toEqual(["●", "○", "●", "│", "│"]);
  });

  test("Enter with the marks unchanged goes to the highlighted tab (decision 12)", () => {
    expect(press(open(), [ENTER]).effect).toEqual({ type: "select", id: "t3" });
    expect(press(open(), [J, J, ENTER]).effect).toEqual({ type: "select", id: "t5" });
    expect(press(open(), [SPACE, SPACE, J, ENTER]).effect).toEqual({
      type: "select",
      id: "t4",
    });
  });

  test("Enter after unmarking a pane shows the rest; the focused pane keeps focus", () => {
    const { effect } = press(open(), [J, SPACE, J, ENTER]);
    expect(effect).toEqual({ type: "together", ids: ["t2", "t3"], focus: "t3" });
  });

  test("the focused pane unmarked: focus on the highlighted row if marked, else the first", () => {
    const on = press(open(), [SPACE, J, J, SPACE, ENTER]).effect;
    expect(on).toEqual({ type: "together", ids: ["t2", "t4", "t5"], focus: "t5" });
    const off = press(open(), [SPACE, J, J, J, ENTER]).effect;
    expect(off).toEqual({ type: "together", ids: ["t2", "t4"], focus: "t2" });
  });

  test("Enter after marking another tab adds it", () => {
    const { effect } = press(open(), [J, J, SPACE, J, ENTER]);
    expect(effect).toEqual({ type: "together", ids: ["t2", "t3", "t4", "t5"], focus: "t3" });
  });

  test("Enter after removing one and adding another applies both at once", () => {
    const { effect } = press(open(), [K, SPACE, J, J, J, SPACE, J, ENTER]);
    expect(effect).toEqual({ type: "together", ids: ["t3", "t4", "t5"], focus: "t3" });
  });

  test("Enter with one mark left ends the split and shows that tab alone", () => {
    const { effect } = press(open(), [K, SPACE, J, J, SPACE, J, ENTER]);
    expect(effect).toEqual({ type: "alone", id: "t3" });
  });

  // Decision 25: Enter applies the marks, then goes to the highlighted row.
  test("the user's flow: space on pane C, Enter on C: C alone, the rest a hidden view", () => {
    const { effect } = press(open(), [J, SPACE, ENTER]);
    expect(effect).toEqual({ type: "together", ids: ["t2", "t3"], focus: "t3", alone: "t4" });
  });

  test("one mark left with the highlight on a removed pane: that pane shows alone", () => {
    const { effect } = press(open(), [K, SPACE, J, J, SPACE, ENTER]);
    expect(effect).toEqual({ type: "alone", id: "t4" });
  });

  test("the highlighted row has focus when it is marked, before the kept focused pane", () => {
    const { effect } = press(open(), [J, J, SPACE, ENTER]);
    expect(effect).toEqual({ type: "together", ids: ["t2", "t3", "t4", "t5"], focus: "t5" });
  });

  test("a hidden view's panes are marked, and the header says it is hidden", () => {
    const s = openPanel(five, info5, { ...split, paneHidden: true });
    expect(s.marked).toEqual(["t2", "t3", "t4"]);
    expect(s.hidden).toBe(true);
    expect(markSummary(s)).toBe("split: 3 panes (hidden)");
    expect(markSummary(press(s, [SPACE]).state)).toBe("split: 3 → 2");
    expect(open().hidden).toBe(false);
  });

  test("Enter with no mark left ends the split and shows the highlighted tab alone", () => {
    const { effect } = press(open(), [K, SPACE, J, SPACE, J, SPACE, J, J, ENTER]);
    expect(effect).toEqual({ type: "alone", id: "t6" });
  });

  test("Enter in a range marks it first, then compares with the split", () => {
    expect(press(open(), [K, V, J, ENTER]).effect).toEqual({ type: "select", id: "t3" });
    expect(press(open(), [J, J, V, ENTER]).effect).toEqual({
      type: "together",
      ids: ["t2", "t3", "t4", "t5"],
      focus: "t5",
    });
  });

  test("a digit still goes to its row, whatever is marked", () => {
    expect(press(open(), [SPACE, J, { id: "panel.select", arg: 5 }]).effect).toEqual({
      type: "select",
      id: "t6",
    });
  });

  test("Esc with the marks unchanged closes at once", () => {
    expect(press(open(), [ESC]).effect).toEqual({ type: "close" });
  });

  test("Esc with changed marks puts the panes' marks back, then closes", () => {
    let r = press(open(), [SPACE, J, SPACE, J, ESC]);
    expect(r.state.marked).toEqual(["t2", "t3", "t4"]);
    expect(r.effect).toBeNull();
    r = press(r.state, [ESC]);
    expect(r.effect).toEqual({ type: "close" });
  });

  test("Esc ends a range first, even on an unchanged split", () => {
    const r = press(open(), [V, J, ESC]);
    expect(r.state.anchor).toBeNull();
    expect(r.state.marked).toEqual(["t2", "t3", "t4"]);
    expect(r.effect).toBeNull();
  });

  test("a refresh follows the split while the marks are unchanged", () => {
    const next = refreshPanel(open(), five, info5, { panes: ["t2", "t3"], paneFocus: "t2" });
    expect(next.panes).toEqual(["t2", "t3"]);
    expect(next.marked).toEqual(["t2", "t3"]);
    expect(next.paneFocus).toBe("t2");
  });

  test("a refresh keeps the user's changes, dropping tabs no longer listed", () => {
    const s = press(open(), [SPACE, J, J, SPACE]).state;
    expect(s.marked).toEqual(["t2", "t4", "t5"]);
    const fewer = {
      ...five,
      workspaces: five.workspaces.map((w) =>
        w.id === "w2" ? { ...w, tabs: ["t2", "t3", "t5", "t6"] } : w,
      ),
    };
    const next = refreshPanel(s, fewer, info5, { panes: ["t2", "t3"], paneFocus: "t3" });
    expect(next.panes).toEqual(["t2", "t3"]);
    expect(next.marked).toEqual(["t2", "t5"]);
  });

  test("another workspace starts from its own split", () => {
    const s = press(open(), [SPACE]).state;
    const two = {
      ...five,
      active: "w1",
      workspaces: five.workspaces.map((w) => (w.id === "w1" ? { ...w, tabs: ["t1", "t7"] } : w)),
    };
    const next = refreshPanel(s, two, info5, { panes: ["t1", "t7"], paneFocus: "t7" });
    expect(next.marked).toEqual(["t1", "t7"]);
    expect(next.paneFocus).toBe("t7");
    expect(refreshPanel(s, two, info5).marked).toEqual([]);
  });
});

describe("several splits in the panel (multiple-splits)", () => {
  const six = {
    ...model,
    workspaces: model.workspaces.map((w) =>
      w.id === "w2" ? { ...w, tabs: ["t2", "t3", "t4", "t5", "t6", "t7"], activeTab: "t7" } : w,
    ),
  };
  const more: Record<string, PanelTabInfo> = {
    ...tabs,
    t5: { title: "Docs" },
    t6: { title: "Chat" },
    t7: { title: "News" },
  };
  const info6 = (id: string) => more[id];
  /** S1: t2 t3; S2: t4 t5 t6; t7 in no split. */
  const splits = [
    { number: 1, tabs: ["t3", "t2"] },
    { number: 2, tabs: ["t4", "t5", "t6"] },
  ];
  const SPACE = { id: "panel.mark" };
  const J = { id: "panel.down" };
  const ENTER = { id: "panel.open" };

  test("each row carries its split's number, and its accessible name says it", () => {
    const s = openPanel(six, info6, { splits, shownSplit: null });
    expect(s.rows.map((r) => r.split)).toEqual([1, 1, 2, 2, 2, null]);
    expect(s.rows.map(rowSplitName)).toEqual([
      ", split 1",
      ", split 1",
      ", split 2",
      ", split 2",
      ", split 2",
      "",
    ]);
    expect(openPanel(six, info6).rows.every((r) => r.split === null)).toBe(true);
  });

  test("the shown split's header names it and counts the splits", () => {
    const s = openPanel(six, info6, {
      panes: ["t4", "t5", "t6"],
      paneFocus: "t5",
      splits: [...splits, { number: 3, tabs: ["t7", "t1"] }],
      shownSplit: 2,
    });
    expect(s.marked).toEqual(["t4", "t5", "t6"]);
    expect(markSummary(s)).toBe("S2: 3 panes · 3 splits");
    const { state } = press(s, [{ id: "panel.first" }, J, J, SPACE]);
    expect(markSummary(state)).toBe("S2: 3 → 2 · 3 splits");
  });

  test("with one split the header reads as before", () => {
    const s = openPanel(six, info6, {
      panes: ["t3", "t2"],
      paneFocus: "t2",
      splits: [{ number: 1, tabs: ["t3", "t2"] }],
      shownSplit: 1,
    });
    expect(markSummary(s)).toBe("split: 2 panes");
    const lone = openPanel(six, info6, {
      splits: [{ number: 2, tabs: ["t4", "t5", "t6"] }],
      shownSplit: null,
    });
    expect(lone.marked).toEqual([]);
    expect(markSummary(lone)).toBe("split: 3 panes (hidden)");
  });

  test("on a lone tab nothing starts marked, and two marks make a new split", () => {
    const s = openPanel(six, info6, { splits, shownSplit: null });
    expect(s.marked).toEqual([]);
    expect(markSummary(s)).toBe("2 splits (none shown)");
    const { state, effect } = press(s, [{ id: "panel.first" }, SPACE, J, J, J, J, SPACE, ENTER]);
    expect(markSummary(state)).toBe("2 marked · 2 splits (none shown)");
    expect(effect).toEqual({ type: "together", ids: ["t2", "t6"], focus: "t6" });
  });
});

describe("edge cases of the panel's state", () => {
  test("a URL that does not parse is its own host", () => {
    const odd = (id: string) => (id === "t2" ? { title: "Odd", url: "not a url" } : tabs[id]);
    expect(openPanel(model, odd).rows[0]?.host).toBe("not a url");
  });

  test("the highlight can be on the first row while another tab is active", () => {
    expect(openPanel(model, info, { selectedId: "t2" }).selected).toBe(0);
  });

  test("a focused pane that is not one of the panes is no focus", () => {
    const s = openPanel(model, info, { panes: ["t2", "t3"], paneFocus: "t4" });
    expect(s.paneFocus).toBeNull();
  });

  test("a hidden view of one pane is not hidden", () => {
    expect(openPanel(model, info, { panes: ["t2"], paneHidden: true }).hidden).toBe(false);
    expect(openPanel(model, info, { panes: ["t2", "t3"], paneHidden: true }).hidden).toBe(true);
  });

  test("a shown split that is not among the splits is none", () => {
    const s = openPanel(model, info, {
      splits: [{ number: 1, tabs: ["t2", "t3"] }],
      shownSplit: 4,
    });
    expect(s.shownSplit).toBeNull();
  });

  test("several splits, a view and no shown split: the header says split", () => {
    const s = openPanel(model, info, {
      panes: ["t2", "t3"],
      splits: [
        { number: 1, tabs: ["t2", "t3"] },
        { number: 2, tabs: ["t4", "t1"] },
      ],
      shownSplit: null,
    });
    expect(markSummary(s)).toBe("split: 2 panes · 2 splits");
  });

  test("an anchor no longer listed opens no range", () => {
    const s = { ...openPanel(model, info, { selectedId: "t4" }), anchor: "gone" };
    expect([0, 1, 2].map((i) => inRange(s, i))).toEqual([false, false, false]);
  });

  test("a row past the end has an empty gutter", () => {
    expect(gutterOf(openPanel(model, info), 3)).toBe("");
  });

  test("a workspace with no tabs: no rows, and the keys that act on a row do nothing", () => {
    const empty: Workspaces = { ...model, active: "w3" };
    const s = openPanel(empty, info);
    expect(s.rows).toEqual([]);
    expect(refreshPanel(s, empty, info).selected).toBe(0);
    expect(gutterOf(s, 0)).toBe("");
    for (const id of ["panel.mark", "panel.visual", "panel.close_tab", "panel.move"]) {
      expect(panelKey(s, { id }), id).toEqual({ state: s, effect: null });
    }
  });
});

// docs/specs/tab-sleep.md, Behaviour 12: `z` puts the highlighted tab, or the marked ones, to sleep.
describe("panel.sleep", () => {
  const five: Workspaces = {
    ...model,
    workspaces: model.workspaces.map((w) =>
      w.id === "w2" ? { ...w, tabs: ["t2", "t3", "t4", "t5", "t6"], activeTab: "t2" } : w,
    ),
  };
  const more: Record<string, PanelTabInfo> = {
    ...tabs,
    t5: { title: "Docs" },
    t6: { title: "Pinned", pinned: true },
  };
  const info5 = (id: string) => more[id];
  const Z = { id: "panel.sleep" };
  const SPACE = { id: "panel.mark" };
  const V = { id: "panel.visual" };
  const J = { id: "panel.down" };

  test("without marks, the highlighted row's tab; the highlight stays", () => {
    const { state, effect } = press(openPanel(five, info5), [J, Z]);
    expect(effect).toEqual({ type: "sleep", tabs: [{ id: "t3", number: 2 }] });
    expect(state.selected).toBe(1);
  });

  test("a pinned row is named, so core leaves the refusal to the rules (decision 14)", () => {
    const { effect } = press(openPanel(five, info5), [J, J, J, J, Z]);
    expect(effect).toEqual({ type: "sleep", tabs: [{ id: "t6", number: 5 }] });
  });

  test("with marks, the marked tabs in row order, and the marks are cleared", () => {
    const { state, effect } = press(openPanel(five, info5), [J, J, SPACE, J, SPACE, Z]);
    expect(effect).toEqual({
      type: "sleep",
      tabs: [
        { id: "t4", number: 3 },
        { id: "t5", number: 4 },
      ],
    });
    expect(state.marked).toEqual([]);
  });

  test("an open range is marked first, then its tabs sleep", () => {
    const { state, effect } = press(openPanel(five, info5), [V, J, J, Z]);
    expect(effect).toEqual({
      type: "sleep",
      tabs: [
        { id: "t2", number: 1 },
        { id: "t3", number: 2 },
        { id: "t4", number: 3 },
      ],
    });
    expect(state.anchor).toBeNull();
    expect(state.marked).toEqual([]);
  });

  test("with a split and its panes still the marks, the highlighted row's tab", () => {
    const split = openPanel(five, info5, { panes: ["t2", "t3"], paneFocus: "t2" });
    const { state, effect } = press(split, [J, J, Z]);
    expect(effect).toEqual({ type: "sleep", tabs: [{ id: "t4", number: 3 }] });
    expect(state.marked).toEqual(["t2", "t3"]);
  });

  test("with a split and changed marks, the marked tabs; the marks go back to the panes", () => {
    const split = openPanel(five, info5, { panes: ["t2", "t3"], paneFocus: "t2" });
    const { state, effect } = press(split, [J, J, J, SPACE, Z]);
    expect(effect).toEqual({
      type: "sleep",
      tabs: [
        { id: "t2", number: 1 },
        { id: "t3", number: 2 },
        { id: "t5", number: 4 },
      ],
    });
    expect(state.marked).toEqual(["t2", "t3"]);
  });

  test("a count does not repeat it, as for x", () => {
    const { effect } = press(openPanel(five, info5), [{ ...Z, count: 3 }]);
    expect(effect).toEqual({ type: "sleep", tabs: [{ id: "t2", number: 1 }] });
  });

  test("an empty workspace has nothing to put to sleep", () => {
    const empty: Workspaces = { ...model, active: "w3" };
    const s = openPanel(empty, info);
    expect(panelKey(s, Z)).toEqual({ state: s, effect: null });
  });
});

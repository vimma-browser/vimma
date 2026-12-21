import { describe, test, expect } from "vitest";
import * as fc from "fast-check";
import { planWorkspaceSwitch } from "../src/workspaces/switchplan.ts";
import { PlanError } from "../src/panes/splitplan.ts";
import {
  createWorkspaces,
  openTab,
  selectTab,
  switchWorkspace,
} from "../src/workspaces/workspaces.ts";

import type { TabsState, SwitchPlan } from "../src/workspaces/switchplan.ts";
import type { Workspaces } from "../src/workspaces/workspaces.ts";

const three = () =>
  createWorkspaces([
    { name: "work", container: "1" },
    { name: "personal", container: "2" },
    { name: "admin", container: "3" },
  ]);

/** work: a, b (b active); personal: c, d (c active); admin: empty. work is active. */
function model() {
  let s = three();
  for (const t of ["a", "b"]) s = openTab(s, t);
  for (const t of ["c", "d"]) s = openTab(s, t, { workspace: { index: 2 }, activate: false });
  return s;
}

const state = (
  tabs: Array<[string, { hidden?: boolean; pinned?: boolean; group?: string }?]>,
  selected: string | null,
): TabsState => ({
  tabs: tabs.map(([id, o = {}]) => ({
    id,
    hidden: o.hidden ?? false,
    pinned: o.pinned ?? false,
    group: o.group ?? null,
  })),
  selected,
});

/**
 * Firefox, as far as a switch is concerned: selecting shows the tab; hideTab does nothing to a
 * pinned or selected tab and hides a split member's whole group (except a selected member);
 * showTab shows one tab.
 */
function apply(st: TabsState, plan: SwitchPlan): TabsState {
  const tabs = st.tabs.map((t) => ({ ...t }));
  const byId = (id: string) => {
    const t = tabs.find((x) => x.id === id);
    expect(t).toBeDefined();
    return t as (typeof tabs)[number];
  };
  let selected = st.selected;
  if (plan.select !== null) {
    selected = plan.select;
    byId(plan.select).hidden = false;
  }
  for (const id of plan.show) byId(id).hidden = false;
  for (const id of plan.hide) {
    const t = byId(id);
    if (t.pinned || t.id === selected) continue;
    const members = t.group ? tabs.filter((x) => x.group === t.group) : [t];
    for (const m of members) if (m.id !== selected && !m.pinned) m.hidden = true;
  }
  return { tabs, selected };
}

describe("planWorkspaceSwitch", () => {
  test("switching shows the target's tabs, hides the others and selects its active tab", () => {
    const s = switchWorkspace(model(), { index: 2 });
    const st = state([["a"], ["b"], ["c", { hidden: true }], ["d", { hidden: true }]], "b");
    expect(planWorkspaceSwitch(s, { index: 2 }, st)).toEqual({
      select: "c",
      show: ["c", "d"],
      hide: ["a", "b"],
      unsplit: [],
    });
  });

  test("the target defaults to the model's active workspace", () => {
    const s = switchWorkspace(model(), { index: 2 });
    const st = state([["a"], ["b"], ["c", { hidden: true }], ["d", { hidden: true }]], "b");
    expect(planWorkspaceSwitch(s, undefined, st)).toEqual(planWorkspaceSwitch(s, { index: 2 }, st));
  });

  test("pinned tabs are never hidden; tabs the model does not know are left alone", () => {
    const st = state([["p", { pinned: true }], ["a"], ["b"], ["u"], ["c"], ["d"]], "a");
    const plan = planWorkspaceSwitch(model(), { index: 1 }, st);
    expect(plan).toEqual({ select: "b", show: [], hide: ["c", "d"], unsplit: [] });
  });

  test("a split group is hidden through one member, since hideTab hides the whole group", () => {
    const st = state([["a"], ["b"], ["c", { group: "g1" }], ["d", { group: "g1" }]], "c");
    const plan = planWorkspaceSwitch(model(), { index: 1 }, st);
    expect(plan).toEqual({ select: "b", show: [], hide: ["c"], unsplit: [] });
    expect(
      apply(st, plan)
        .tabs.filter((t) => t.hidden)
        .map((t) => t.id),
    ).toEqual(["c", "d"]);
  });

  test("the target's split group stays whole: a foreign member is not hidden but unsplit", () => {
    // decision 14 was broken outside vimma: c (personal) is in work's split with a and b
    const st = state(
      [["a", { group: "g" }], ["b", { group: "g" }], ["c", { group: "g" }], ["d"]],
      "b",
    );
    const plan = planWorkspaceSwitch(model(), { index: 1 }, st);
    expect(plan).toEqual({ select: "b", show: [], hide: ["d"], unsplit: ["c"] });
  });

  test("switching to an empty workspace selects nothing (the host opens its home first)", () => {
    const st = state([["a"], ["b"], ["c", { hidden: true }], ["d", { hidden: true }]], "b");
    expect(planWorkspaceSwitch(model(), { index: 3 }, st)).toEqual({
      select: null,
      show: [],
      hide: ["a", "b"],
      unsplit: [],
    });
  });

  test("nothing to do when Firefox already shows exactly the target", () => {
    const st = state([["a"], ["b"], ["c", { hidden: true }], ["d", { hidden: true }]], "b");
    expect(planWorkspaceSwitch(model(), { index: 1 }, st)).toEqual({
      select: "b",
      show: [],
      hide: [],
      unsplit: [],
    });
  });

  test("an unknown workspace or a tab listed twice is refused", () => {
    const st = state([["a"]], "a");
    expect(() => planWorkspaceSwitch(model(), { name: "nope" }, st)).toThrow(PlanError);
    expect(() => planWorkspaceSwitch(model(), { index: 1 }, state([["a"], ["a"]], "a"))).toThrow(
      expect.objectContaining({ code: "bad-state" }),
    );
  });
});

// ---- properties ----

const N = 9;
const IDS = Array.from({ length: N }, (_, i) => `t${i}`);

/** Tabs t0..t8 spread over three workspaces, some selected; a random target. */
const modelArb = fc
  .record({
    homes: fc.array(fc.integer({ min: 1, max: 3 }), { minLength: N, maxLength: N }),
    picks: fc.array(fc.nat({ max: N - 1 }), { maxLength: 6 }),
    active: fc.integer({ min: 1, max: 3 }),
  })
  .map(({ homes, picks, active }) => {
    let s = three();
    IDS.forEach((id, i) => {
      s = openTab(s, id, {
        workspace: { index: homes[i] as number },
        activate: false,
      });
    });
    for (const p of picks) s = selectTab(s, IDS[p] as string);
    return switchWorkspace(s, { index: active });
  });

/** Firefox's tabs: the model's, two pinned and one unknown, shuffled, with random state. */
const tabsArb = fc
  .record({
    order: fc.shuffledSubarray([...IDS, "p0", "p1", "u0"], { minLength: N + 3 }),
    hidden: fc.array(fc.boolean(), { minLength: N + 3, maxLength: N + 3 }),
    groups: fc.array(fc.constantFrom(null, null, "g1", "g2", "g3"), {
      minLength: N + 3,
      maxLength: N + 3,
    }),
    selected: fc.nat({ max: N + 2 }),
  })
  .map(({ order, hidden, groups, selected }) => {
    const tabs = order.map((id, i) => {
      const pinned = id.startsWith("p");
      return {
        id,
        pinned,
        hidden: !pinned && !!hidden[i],
        group: pinned ? null : (groups[i] ?? null),
      };
    });
    const sel = tabs[selected % tabs.length] as (typeof tabs)[number];
    sel.hidden = false;
    return { tabs, selected: sel.id };
  });

const tabsOf = (s: Workspaces) => new Set(s.workspaces.find((w) => w.id === s.active)?.tabs);

describe("planWorkspaceSwitch properties", () => {
  test("afterwards exactly the target's tabs (and pinned, unknown, mixed-group ones) are visible", async () => {
    await fc.assert(
      fc.property(modelArb, tabsArb, (s, st) => {
        const plan = planWorkspaceSwitch(s, undefined, st);
        const after = apply(st, plan);
        const mine = tabsOf(s);
        const known = new Set(s.workspaces.flatMap((w) => w.tabs));
        const active = s.workspaces.find((w) => w.id === s.active)?.activeTab ?? null;
        expect(plan.select).toBe(active);
        if (active) expect(after.selected).toBe(active);
        const mixed = (g: string | null) =>
          !!g && st.tabs.some((t) => t.group === g && mine.has(t.id));
        for (const t of after.tabs) {
          const before = st.tabs.find((x) => x.id === t.id) as any;
          if (mine.has(t.id)) expect(t.hidden).toBe(false);
          else if (t.pinned) expect(t.hidden).toBe(before.hidden);
          else if (mixed(t.group)) {
            expect(t.hidden).toBe(before.hidden);
            if (known.has(t.id)) expect(plan.unsplit).toContain(t.id);
          } else if (known.has(t.id) && t.id !== after.selected) expect(t.hidden).toBe(true);
        }
        // a split group ends all hidden or all shown (except a selected member, as upstream)
        for (const g of ["g1", "g2", "g3"]) {
          const members = after.tabs.filter((t) => t.group === g && t.id !== after.selected);
          if (!mixed(g) && members.some((t) => known.has(t.id))) {
            expect(new Set(members.map((t) => t.hidden)).size).toBeLessThanOrEqual(1);
          }
        }
      }),
    );
  });

  test("never hides a pinned tab, a target tab or more than one member per group", async () => {
    await fc.assert(
      fc.property(modelArb, tabsArb, (s, st) => {
        const plan = planWorkspaceSwitch(s, undefined, st);
        const mine = tabsOf(s);
        const groups = plan.hide
          .map((id) => st.tabs.find((t) => t.id === id)?.group)
          .filter(Boolean);
        expect(new Set(groups).size).toBe(groups.length);
        for (const id of plan.hide) {
          expect(mine.has(id)).toBe(false);
          expect(st.tabs.find((t) => t.id === id)?.pinned).toBe(false);
        }
      }),
    );
  });

  test("idempotent: planning again after applying shows and hides nothing", async () => {
    await fc.assert(
      fc.property(modelArb, tabsArb, (s, st) => {
        const after = apply(st, planWorkspaceSwitch(s, undefined, st));
        const again = planWorkspaceSwitch(s, undefined, after);
        if (again.select !== null) {
          expect(again.show).toEqual([]);
          expect(again.hide).toEqual([]);
        }
      }),
    );
  });
});

// #1119: mutants the tests above let through.
describe("planWorkspaceSwitch: edges", () => {
  test("a split group of tabs the model does not know is left alone", () => {
    const st = state([["a"], ["b"], ["u", { group: "g" }], ["v", { group: "g" }]], "b");
    expect(planWorkspaceSwitch(model(), { index: 1 }, st).hide).toEqual([]);
  });

  test("a group is hidden through a member other than the selected tab, which Firefox keeps", () => {
    // admin is empty, so nothing is selected yet and c, the selected tab, stays selected.
    const st = state([["a"], ["b"], ["c", { group: "g" }], ["d", { group: "g" }]], "c");
    expect(planWorkspaceSwitch(model(), { index: 3 }, st).hide).toEqual(["a", "b", "d"]);
  });

  test("the refusals name the workspace and the tabs", () => {
    const st = state([["a"]], "a");
    expect(() => planWorkspaceSwitch(model(), { name: "nope" }, st)).toThrow(
      expect.objectContaining({
        code: "unknown-workspace",
        message: 'no workspace {"name":"nope"}',
      }),
    );
    expect(() => planWorkspaceSwitch(model(), { index: 1 }, state([["a"], ["a"]], "a"))).toThrow(
      expect.objectContaining({ message: 'tabs list a tab twice: ["a","a"]' }),
    );
  });
});

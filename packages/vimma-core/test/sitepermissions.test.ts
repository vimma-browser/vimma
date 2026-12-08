import { describe, test, expect, vi } from "vitest";
import {
  PERMISSION_STATE,
  permissionItems,
  permissionPlan,
  permissionTitle,
} from "../src/ui/sitepermissions.ts";
import { filterItems, itemId, openPicker, pickerKey } from "../src/ui/picker.ts";
import { parseCommandLine } from "../src/keys/cmdline.mjs";
import { getAction } from "../src/keys/actions.mjs";
import { DEFAULT_CONFIG } from "../src/config/defaults.ts";

import type { PermissionRecord } from "../src/ui/sitepermissions.ts";

const { UNKNOWN, ALLOW, BLOCK, PROMPT } = PERMISSION_STATE;

const rec = (over: Partial<PermissionRecord> = {}): PermissionRecord => ({
  id: "camera",
  label: "Use the camera",
  state: UNKNOWN,
  stateLabel: "Always Ask",
  states: [UNKNOWN, ALLOW, BLOCK],
  set: false,
  scope: "persistent",
  locked: false,
  ...over,
});

describe("permissionItems", () => {
  test("one row per permission, by Firefox's label, with its real state", () => {
    const items = permissionItems([
      rec({
        id: "geo",
        label: "Access your location",
        state: BLOCK,
        stateLabel: "Block",
        set: true,
      }),
      rec(),
      rec({
        id: "popup",
        label: "Open pop-up windows",
        state: BLOCK,
        stateLabel: "Block",
        states: [ALLOW, BLOCK],
      }),
    ]);
    expect(items.map((i) => [i.permissionId, i.display, i.detail])).toEqual([
      ["geo", "Access your location", "Block"],
      ["popup", "Open pop-up windows", "Block · default"],
      ["camera", "Use the camera", "Always Ask · default"],
    ]);
    expect(items.every((i) => i.kind === "permission" && i.active === false)).toBe(true);
    expect(items.map((i) => i.set)).toEqual([true, false, false]);
  });

  test("says how long a setting lasts and when it cannot be changed", () => {
    const detail = (over: Partial<PermissionRecord>) =>
      permissionItems([rec({ set: true, state: ALLOW, stateLabel: "Allow", ...over })])[0]?.detail;
    expect(detail({})).toBe("Allow");
    expect(detail({ scope: "temporary" })).toBe("Allow · temporary");
    expect(detail({ scope: "session" })).toBe("Allow · this session");
    expect(detail({ scope: "policy", locked: true })).toBe("Allow · set by policy");
    expect(detail({ scope: "global", state: BLOCK, stateLabel: "Block", locked: true })).toBe(
      "Block · temporary · locked",
    );
    expect(detail({ set: false, locked: true })).toBe("Allow · default · locked");
  });

  test("rows are picker items: selected by permission id, matched by their label", () => {
    const items = permissionItems([rec(), rec({ id: "geo", label: "Access your location" })]);
    expect(items.map(itemId)).toEqual(["geo", "camera"]);
    expect(filterItems(items, "camera").map((m) => itemId(m.item))).toEqual(["camera"]);
  });
});

describe("picker keys", () => {
  const items = permissionItems([rec(), rec({ id: "geo", label: "Access your location" })]);

  test("a, b and r ask to allow, block or reset the selected row; the picker stays", () => {
    const state = openPicker(items, { activeId: null });
    expect(pickerKey(state, "a").effect).toEqual({ type: "permission", op: "allow", id: "geo" });
    expect(pickerKey(state, "b").effect).toEqual({ type: "permission", op: "block", id: "geo" });
    expect(pickerKey(state, "r").effect).toEqual({ type: "permission", op: "reset", id: "geo" });
    const next = pickerKey(state, "j").state;
    expect(pickerKey(next, "enter").effect).toEqual({
      type: "permission",
      op: "next",
      id: "camera",
    });
  });

  test("in search, a, b and r type", () => {
    let state = pickerKey(openPicker(items, { activeId: null }), "/").state;
    for (const key of ["c", "a", "b", "r"]) {
      const { state: s, effect } = pickerKey(state, key);
      expect(effect).toBeNull();
      state = s;
    }
    expect(state.query).toBe("cabr");
  });

  test("other pickers' rows get no permission effect", () => {
    const tab = {
      tabId: "t1",
      workspaceId: "w",
      workspaceName: "main",
      workspaceIndex: 1,
      tabIndex: 1,
      title: "x",
      url: "https://x.test/",
      label: null,
      display: "x",
      active: false,
    };
    const state = openPicker([tab], { activeId: null });
    for (const key of ["a", "b", "r"]) expect(pickerKey(state, key).effect).toBeNull();
  });
});

describe("permissionPlan", () => {
  test("allow and block set Firefox's state, when Firefox offers it", () => {
    expect(permissionPlan(rec(), "allow")).toEqual({ type: "set", state: ALLOW });
    expect(permissionPlan(rec(), "block")).toEqual({ type: "set", state: BLOCK });
  });

  test("a state Firefox does not offer for the permission is refused", () => {
    const screen = rec({ id: "screen", label: "Share the screen", states: [UNKNOWN, BLOCK] });
    expect(permissionPlan(screen, "allow")).toEqual({
      type: "refuse",
      text: "Share the screen cannot be set to allow",
    });
    const handler = rec({ label: "Open apps", states: [UNKNOWN, ALLOW] });
    expect(permissionPlan(handler, "block")).toEqual({
      type: "refuse",
      text: "Open apps cannot be set to block",
    });
  });

  test("reset removes the site's setting, and says when there is none", () => {
    expect(permissionPlan(rec({ set: true, state: ALLOW }), "reset")).toEqual({ type: "remove" });
    expect(permissionPlan(rec(), "reset")).toEqual({
      type: "refuse",
      text: "Use the camera is already the default",
    });
  });

  test("next steps through Firefox's states for the permission, in its order", () => {
    const autoplay = rec({ state: BLOCK, states: [ALLOW, BLOCK, 5] });
    expect(permissionPlan(autoplay, "next")).toEqual({ type: "set", state: 5 });
    expect(permissionPlan({ ...autoplay, state: 5 }, "next")).toEqual({
      type: "set",
      state: ALLOW,
    });
    // A state outside the list (a persisted PROMPT) starts at the first.
    expect(permissionPlan(rec({ state: PROMPT, states: [ALLOW, BLOCK] }), "next")).toEqual({
      type: "set",
      state: ALLOW,
    });
  });

  test("a locked row changes nothing", () => {
    const policy = rec({ set: true, scope: "policy", locked: true });
    for (const op of ["allow", "block", "reset", "next"] as const) {
      expect(permissionPlan(policy, op)).toEqual({
        type: "refuse",
        text: "Use the camera is set by policy",
      });
      expect(permissionPlan(rec({ locked: true }), op)).toEqual({
        type: "refuse",
        text: "Use the camera is locked",
      });
    }
  });
});

describe("permissionTitle", () => {
  test("names the site, and says a private one lasts until the private workspace closes", () => {
    expect(permissionTitle({ site: "example.com", isPrivate: false })).toBe(
      "Site permissions · example.com",
    );
    expect(permissionTitle({ site: "example.com", isPrivate: true })).toBe(
      "Site permissions · example.com · private: until the private workspace closes",
    );
  });
});

describe("reach", () => {
  test(":site and :permissions open the picker; no default key", () => {
    expect(getAction("site_permissions")?.id).toBe("site.permissions");
    expect(DEFAULT_CONFIG.keys?.site_permissions).toBeUndefined();
    expect(parseCommandLine(":site")).toMatchObject({ action: { id: "site.permissions" } });
    expect(parseCommandLine(":permissions")).toMatchObject({ action: { id: "site.permissions" } });
  });
});

describe("row order and the empty state list", () => {
  test("equal labels go by id, also when the larger id comes first", () => {
    for (const ids of [
      ["h", "g", "f", "e", "d", "c", "b", "a"],
      ["d", "a", "g", "c", "h", "b", "f", "e"],
      ["a", "b", "c", "d", "e", "f", "g", "h"],
    ]) {
      const items = permissionItems(ids.map((id) => rec({ id, label: "Same" })));
      expect(items.map((i) => i.permissionId)).toEqual([...ids].sort());
    }
  });

  test("the order holds whichever row the sort passes first, and a full tie compares equal", () => {
    // V8 passes the later element first, so Node's sort alone cannot tell a comparison that is
    // only right one way round; Firefox runs this under SpiderMonkey's sort. Each pair is
    // compared both ways, and a row with itself (as two records that tie on label and id).
    const sorted = [
      rec({ id: "a", label: "Same" }),
      rec({ id: "b", label: "Same" }),
      rec({ id: "c", label: "Same" }),
      rec({ id: "a", label: "Use the camera" }),
    ];
    const sort = vi.spyOn(Array.prototype, "sort");
    let compare: ((a: PermissionRecord, b: PermissionRecord) => number) | undefined;
    try {
      permissionItems(sorted);
      compare = sort.mock.calls[0]?.[0] as typeof compare;
    } finally {
      sort.mockRestore();
    }
    if (!compare) throw new Error("permissionItems did not sort");
    const cmp = compare;
    sorted.forEach((a, i) =>
      sorted.forEach((b, j) => {
        expect(Math.sign(cmp(a, b)), `${a.label}/${a.id} vs ${b.label}/${b.id}`).toBe(
          Math.sign(i - j),
        );
      }),
    );
    expect(cmp(sorted[0]!, { ...sorted[0]! })).toBe(0);
  });

  test("next on a permission Firefox offers no states for is refused", () => {
    expect(permissionPlan(rec({ states: [] }), "next")).toEqual({
      type: "refuse",
      text: "Use the camera cannot be changed",
    });
  });
});

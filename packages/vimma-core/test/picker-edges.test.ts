// Edges of tab search's ctrl+x (picker.ts closeSelected) that the weekly mutation run (#1693)
// found unpinned: the selection skips every row that is not an open tab, after the closed tab
// and, at the end of the list, before it. docs/specs/tab-search.md decision 7; the main suite is
// picker.test.ts.
import { describe, expect, test } from "vitest";
import {
  openPicker,
  pickerItems,
  pickerKey,
  pickerSelection,
  workspaceItems,
} from "../src/ui/picker.ts";
import type { AnyItem, PickerItem, PickerState } from "../src/ui/picker.ts";
import type { Workspaces } from "../src/workspaces/workspaces.ts";

const model: Workspaces = {
  active: "w1",
  next: 2,
  workspaces: [
    { id: "w1", name: "work", tabs: ["t1", "t2"], activeTab: "t1", container: "w1", panes: null },
  ],
};
const [t1, t2] = pickerItems(model, (id) => ({ title: id, url: `https://${id}.example/` }), {});
const closedRow = {
  ...t1,
  tabId: "closed:7",
  title: "Old",
  display: "Old",
  closed: true,
  tabIndex: 0,
  active: false,
} as PickerItem;
const [workspaceRow] = workspaceItems(model);

const selected = (s: PickerState) => {
  const item = pickerSelection(s)?.item;
  return item && "tabId" in item
    ? item.tabId
    : item && "workspaceId" in item
      ? item.workspaceId
      : null;
};
const closeFrom = (items: AnyItem[], activeId: string) =>
  pickerKey(openPicker(items, { activeId, typeFirst: true }), "ctrl+x");

describe("ctrl+x moves the selection to an open tab's row (tab-search decision 7)", () => {
  test("after the closed tab, rows that are not open tabs are passed over", () => {
    const { state, effect } = closeFrom([t1!, workspaceRow!, closedRow, t2!], "t1");
    expect(effect).toEqual({ type: "closeTab", id: "t1" });
    expect(selected(state)).toBe("t2");
  });

  test("at the end of the list, the open tab before it is selected, past a closed row", () => {
    const { state, effect } = closeFrom([t1!, closedRow, t2!], "t2");
    expect(effect).toEqual({ type: "closeTab", id: "t2" });
    expect(selected(state)).toBe("t1");
  });
});

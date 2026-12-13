import { describe, test, expect } from "vitest";
import { pickerItems } from "../src/ui/picker.ts";
import {
  CLOSED_TAB_CAP,
  CLOSED_WINDOW_CAP,
  ROW_CAP,
  TAB_SEARCH_CLOSED_DEFAULT,
  TAB_SEARCH_CLOSED_VALUES,
  accessibleName,
  closedTabItem,
  closedWindowItem,
  countText,
  rowRange,
  sectionHeading,
  sectionOf,
  tabSearchItems,
} from "../src/ui/tabsearch.ts";

import type { PickerItem } from "../src/ui/picker.ts";
import type { Workspaces } from "../src/workspaces/workspaces.ts";

/**
 * A workspaces model from what the pickers read of each workspace: its id, name, tabs and active
 * tab. The container and panes, which they do not read, are filled in.
 */
const fixture = ({
  active,
  workspaces,
}: {
  active: string;
  workspaces: { id: string; name: string; tabs: string[]; activeTab: string | null }[];
}): Workspaces => ({
  active,
  next: workspaces.length + 1,
  workspaces: workspaces.map((w) => ({ ...w, container: w.id, panes: null })),
});

const model = fixture({
  active: "w1",
  workspaces: [
    { id: "w1", name: "work", tabs: ["t1", "t2"], activeTab: "t1" },
    { id: "w2", name: "personal", tabs: ["t3"], activeTab: "t3" },
  ],
});
const info = (id: string) => ({ title: `Title ${id}`, url: `https://${id}.example.com/` });
const here = pickerItems(model, info, {});
const there = pickerItems(
  fixture({ ...model, workspaces: [{ id: "w1", name: "work", tabs: ["u1"], activeTab: "u1" }] }),
  info,
  {},
  { window: 2 },
);
const secret = pickerItems(
  fixture({
    active: "window",
    workspaces: [{ id: "window", name: "private", tabs: ["p1"], activeTab: "p1" }],
  }),
  info,
  {},
);

const closedTab = (closedId: number, extra: Partial<Parameters<typeof closedTabItem>[0]> = {}) => ({
  closedId,
  title: `Closed ${closedId}`,
  url: `https://c${closedId}.example.com/`,
  closedAt: closedId,
  private: false,
  workspaceName: "work",
  ...extra,
});

describe("tab search lists (docs/specs/tab-search.md, decisions 3 and 5)", () => {
  test("tabs closed in the same millisecond list the last closed first", () => {
    // SessionStore keeps such ties oldest first (it inserts before the first strictly older
    // entry) and stamps closedAt in whole milliseconds; closedId grows with every close.
    const items = tabSearchItems({
      private: false,
      windows: [{ private: false, items: here }],
      closedTabs: [
        closedTab(4, { closedAt: 7 }),
        closedTab(5, { closedAt: 7 }),
        closedTab(6, { closedAt: 7 }),
      ],
      closedWindows: [
        { closedId: 8, title: "A", tabCount: 1, closedAt: 9 },
        { closedId: 9, title: "B", tabCount: 1, closedAt: 9 },
      ],
    });
    expect(items.filter((i) => i.closed).map((i) => i.tabId)).toEqual([
      "closed:6",
      "closed:5",
      "closed:4",
      "closedwin:9",
      "closedwin:8",
    ]);
  });

  test("this window, then other windows, then recently closed newest first, then windows", () => {
    const items = tabSearchItems({
      private: false,
      windows: [
        { private: false, items: here },
        { private: false, items: there },
      ],
      closedTabs: [closedTab(1), closedTab(3), closedTab(2)],
      closedWindows: [{ closedId: 9, title: "Old window", tabCount: 3, closedAt: 5 }],
    });
    expect(items.map((i) => i.tabId)).toEqual([
      "t1",
      "t2",
      "t3",
      "u1",
      "closed:3",
      "closed:2",
      "closed:1",
      "closedwin:9",
    ]);
    expect(items.find((i) => i.tabId === "u1")?.window).toBe(2);
    expect(items.find((i) => i.tabId === "closedwin:9")).toMatchObject({
      closed: true,
      closedWindow: true,
      tabCount: 3,
      display: "Old window",
      markers: "closed window",
    });
  });

  test("a normal window never lists a private tab, and the private window only private ones", () => {
    const normalWindow = { private: false, items: here };
    const privateWindow = { private: true, items: secret };
    const input = {
      windows: [normalWindow, privateWindow],
      closedTabs: [closedTab(1), closedTab(2, { private: true, title: "Secret closed" })],
      closedWindows: [{ closedId: 9, title: "Old window", tabCount: 1, closedAt: 5 }],
    };
    const normal = tabSearchItems({ ...input, private: false });
    expect(normal.map((i) => i.tabId)).toEqual(["t1", "t2", "t3", "closed:1", "closedwin:9"]);
    const inPrivate = tabSearchItems({
      ...input,
      private: true,
      windows: [privateWindow, normalWindow],
    });
    expect(inPrivate.map((i) => i.tabId)).toEqual(["p1", "closed:2"]);
    expect(JSON.stringify(normal)).not.toContain("Secret");
  });

  test("closed tabs and windows are capped as Firefox caps them (25 and 5)", () => {
    expect([CLOSED_TAB_CAP, CLOSED_WINDOW_CAP]).toEqual([25, 5]);
    const items = tabSearchItems({
      private: false,
      windows: [{ private: false, items: [] }],
      closedTabs: Array.from({ length: 40 }, (_, i) => closedTab(i)),
      closedWindows: Array.from({ length: 8 }, (_, i) => ({
        closedId: 100 + i,
        title: `W${i}`,
        tabCount: 1,
        closedAt: i,
      })),
    });
    expect(items.filter((i) => i.closed && !i.closedWindow)).toHaveLength(25);
    expect(items[0]?.tabId).toBe("closed:39");
    expect(items.filter((i) => i.closedWindow)).toHaveLength(5);
  });

  test("a closed agent tab is marked as one", () => {
    const item = closedTabItem(closedTab(4, { workspaceName: "agent", agent: true }));
    expect(item).toMatchObject({ agent: true, closed: true, markers: "agent closed" });
    expect(closedWindowItem({ closedId: 1, title: "", tabCount: 2, closedAt: 0 }).display).toBe(
      "Closed window",
    );
  });
});

// `[tabs] search_closed`: "off" lists no recently closed tab or window at all; "last" (the
// default) and "ranked" list them as before, and differ only in how a query orders them.
describe("[tabs] search_closed", () => {
  const input = (searchClosed?: "last" | "ranked" | "off") => ({
    private: false,
    windows: [{ private: false, items: here }],
    closedTabs: [closedTab(1)],
    closedWindows: [{ closedId: 9, title: "Old window", tabCount: 3, closedAt: 5 }],
    ...(searchClosed ? { searchClosed } : {}),
  });

  test('its values, "last" first as the default', () => {
    expect(TAB_SEARCH_CLOSED_VALUES).toEqual(["last", "ranked", "off"]);
    expect(TAB_SEARCH_CLOSED_DEFAULT).toBe("last");
  });

  test('"off" lists open tabs only; "last", "ranked" and the default list the closed ones', () => {
    expect(tabSearchItems(input("off")).map((i) => i.tabId)).toEqual(["t1", "t2", "t3"]);
    const all = ["t1", "t2", "t3", "closed:1", "closedwin:9"];
    expect(tabSearchItems(input("last")).map((i) => i.tabId)).toEqual(all);
    expect(tabSearchItems(input("ranked")).map((i) => i.tabId)).toEqual(all);
    expect(tabSearchItems(input()).map((i) => i.tabId)).toEqual(all);
  });
});

describe("sections, names and the row cap", () => {
  const all = tabSearchItems({
    private: false,
    windows: [
      { private: false, items: here },
      { private: false, items: there },
    ],
    closedTabs: [closedTab(1)],
    closedWindows: [],
  });
  const byId = (id: string) => all.find((i) => i.tabId === id) as PickerItem;

  test("a section is a window's workspace, or recently closed", () => {
    expect(sectionOf(byId("t1"))).toBe(sectionOf(byId("t2")));
    expect(sectionOf(byId("t1"))).not.toBe(sectionOf(byId("t3")));
    expect(sectionOf(byId("t1"))).not.toBe(sectionOf(byId("u1")));
    expect(sectionOf(byId("closed:1"))).toBe("closed");
    expect(sectionHeading(byId("t1"), 12)).toBe("work · 12");
    expect(sectionHeading(byId("u1"), 40)).toBe("work · 40 · w2");
    expect(sectionHeading(byId("closed:1"), 9)).toBe("Recently closed · 9");
    const agent = pickerItems(model, info, {}, { agentId: "w2" }).find((i) => i.agent);
    if (!agent) throw new Error("no agent item");
    expect(sectionHeading(agent, 1)).toBe("◇ personal · 1");
  });

  test("accessible names say the workspace, the window or recently closed, and the markers", () => {
    expect(accessibleName(byId("t1"))).toBe("Title t1, work");
    expect(accessibleName(byId("u1"))).toBe("Title u1, work, window 2");
    expect(accessibleName(byId("closed:1"))).toBe("Closed 1, work, recently closed");
    const playing = { ...byId("t1"), playing: true as const, markers: "playing" };
    expect(accessibleName(playing)).toBe("Title t1, work, playing");
    const win = closedWindowItem({ closedId: 1, title: "Mail", tabCount: 3, closedAt: 0 });
    expect(accessibleName(win)).toBe("Mail, closed window, 3 tabs");
  });

  test("the live region's count", () => {
    expect(countText(0)).toBe("no tabs match");
    expect(countText(1)).toBe("1 tab");
    expect(countText(12)).toBe("12 tabs");
  });

  test("at most 200 rows are rendered, a window that follows the selection", () => {
    expect(ROW_CAP).toBe(200);
    expect(rowRange(50, 10)).toEqual({ start: 0, end: 50 });
    expect(rowRange(500, 0)).toEqual({ start: 0, end: 200 });
    expect(rowRange(500, 150)).toEqual({ start: 50, end: 250 });
    expect(rowRange(500, 499)).toEqual({ start: 300, end: 500 });
  });
});

describe("closed rows in full, window numbers and the agent marker", () => {
  test("a closed tab's item: an id of its own, no workspace slot, its label from title and URL", () => {
    expect(closedTabItem(closedTab(4, { title: "" }))).toStrictEqual({
      tabId: "closed:4",
      workspaceId: "",
      workspaceName: "work",
      workspaceIndex: 0,
      tabIndex: 0,
      title: "",
      url: "https://c4.example.com/",
      label: null,
      display: "https://c4.example.com/",
      active: false,
      markers: "closed",
      closed: true,
    });
  });

  test("a closed window's item", () => {
    expect(
      closedWindowItem({ closedId: 7, title: "Mail", tabCount: 1, closedAt: 3 }),
    ).toStrictEqual({
      tabId: "closedwin:7",
      workspaceId: "",
      workspaceName: "",
      workspaceIndex: 0,
      tabIndex: 0,
      title: "Mail",
      url: "",
      label: null,
      display: "Mail",
      active: false,
      markers: "closed window",
      closed: true,
      closedWindow: true,
      tabCount: 1,
    });
  });

  test("this window's tabs carry no window number; the next one is window 2", () => {
    const local = pickerItems(model, info, {});
    const items = tabSearchItems({
      private: false,
      windows: [
        { private: false, items: local },
        { private: false, items: local },
      ],
      closedTabs: [],
      closedWindows: [],
    });
    expect(items.map((i) => i.window)).toEqual([undefined, undefined, undefined, 2, 2, 2]);
    expect(items.slice(0, 3).some((i) => "window" in i)).toBe(false);
  });

  test("a section without a workspace name is headed tabs", () => {
    const first = pickerItems(model, info, {})[0];
    if (!first) throw new Error("no item");
    expect(sectionHeading({ ...first, workspaceName: "" }, 3)).toBe("tabs · 3");
  });

  test("a closed window of one tab says tab", () => {
    const win = closedWindowItem({ closedId: 1, title: "Mail", tabCount: 1, closedAt: 0 });
    expect(accessibleName(win)).toBe("Mail, closed window, 1 tab");
  });

  test("a closed tab with no workspace names none", () => {
    const item = closedTabItem(closedTab(2, { workspaceName: "" }));
    expect(accessibleName(item)).toBe("Closed 2, recently closed");
  });

  test("the agent marker is said unless the workspace name says it already", () => {
    const named = closedTabItem(closedTab(3, { workspaceName: "agent", agent: true }));
    expect(accessibleName(named)).toBe("Closed 3, agent, recently closed");
    const renamed = closedTabItem(closedTab(3, { workspaceName: "bots", agent: true }));
    expect(accessibleName(renamed)).toBe("Closed 3, bots, recently closed, agent");
    // A workspace called agent that is not the agent workspace has no marker to drop.
    const plain = closedTabItem(closedTab(3, { workspaceName: "agent" }));
    expect(accessibleName(plain)).toBe("Closed 3, agent, recently closed");
    // Only the agent marker is dropped there: the others are still said.
    const first = pickerItems(model, info, {})[0];
    if (!first) throw new Error("no item");
    const playing = { ...first, workspaceName: "agent", markers: "agent playing" };
    expect(accessibleName(playing)).toBe("Title t1, agent, playing");
  });
});

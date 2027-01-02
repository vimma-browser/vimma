// docs/specs/builtin-agent.md B17, Behaviour 30: each conversation has its own tabs of the
// agent workspace; MCP agents see only the tabs no conversation owns.
import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  IDLE_TAB_LOADED,
  MAX_TABS,
  NOT_YOUR_TAB,
  SessionTabs,
  TAB_CONVERSATION_KEY,
  TabOwners,
  idleHistory,
  pickIdleTab,
  planTabsEnd,
  sessionOfTabsKey,
  sessionTabsKey,
  tabCapRefusal,
  tabsEndNotice,
  tabsOpenNote,
  taskTabsKey,
  agentTabVisible,
  conversationContainerName,
  conversationOfContainer,
  planConversationCleanup,
  restoredTabsQuestion,
  transcriptTabTitle,
} from "../src/agent/agent-owners.ts";

/** A tab as the browser has one: an element, with the tab a page or the user opened it from. */
interface FakeTab {
  id: number;
  openerTab?: FakeTab | null;
}

/** The model as agent-tabs.mts builds it, recording each tab it comes to own (its mark, V11). */
function model() {
  const owned: [number, string][] = [];
  const o = new TabOwners<FakeTab, string>({
    opener: (t) => t.openerTab,
    onOwn: (t, conv) => owned.push([t.id, conv]),
  });
  return { o, owned };
}

describe("TabOwners", () => {
  test("a tab belongs to the conversation that opened it", () => {
    const { o, owned } = model();
    const a = { id: 12 };
    o.own(a, "builtin:1");
    expect(o.ownerOf(a)).toBe("builtin:1");
    expect(o.tabsOf("builtin:1")).toEqual([a]);
    expect(o.tabsOf("builtin:2")).toEqual([]);
    expect(owned).toEqual([[12, "builtin:1"]]);
    // A tab no conversation opened belongs to none.
    expect(o.ownerOf({ id: 13 })).toBe(null);
  });

  test("a tab a page opened belongs to its opener's conversation", () => {
    const { o, owned } = model();
    const a = { id: 12 };
    const b = { id: 13, openerTab: a };
    const c = { id: 14, openerTab: b };
    o.own(a, "builtin:1");
    // Asked about first, the grandchild walks through its unasked opener.
    expect(o.ownerOf(c)).toBe("builtin:1");
    expect(o.ownerOf(b)).toBe("builtin:1");
    // Each comes to be owned when first asked about, so it is listed and carries its mark.
    expect(o.tabsOf("builtin:1")).toEqual([a, c, b]);
    expect(owned).toEqual([
      [12, "builtin:1"],
      [14, "builtin:1"],
      [13, "builtin:1"],
    ]);
    // Owned now, a tab is not owned again when asked again.
    expect(o.ownerOf(c)).toBe("builtin:1");
    expect(owned).toHaveLength(3);
    // An opener no conversation owns passes on no owner.
    const free = { id: 15, openerTab: { id: 16 } };
    expect(o.ownerOf(free)).toBe(null);
    expect(owned).toHaveLength(3);
  });

  // The browser's tab ids change when a tab is unloaded and are not reused as keys: ownership
  // goes with the tab element (test_an_unloaded_tab_stays_its_conversations).
  test("a tab's owner goes with the tab, not its id", () => {
    const { o } = model();
    const a = { id: 12 };
    o.own(a, "builtin:1");
    expect(o.ownerOf({ id: 12 })).toBe(null);
    a.id = 40;
    expect(o.ownerOf(a)).toBe("builtin:1");
  });

  test("a tab keeps its opener's conversation after the opener is given to another", () => {
    const { o } = model();
    const a = { id: 1 };
    const b = { id: 2, openerTab: a };
    o.own(a, "builtin:1");
    expect(o.ownerOf(b)).toBe("builtin:1");
    o.own(a, "builtin:2");
    expect(o.ownerOf(b)).toBe("builtin:1");
  });

  test("a given tab belongs to the conversation it was given to", () => {
    const { o, owned } = model();
    const a = { id: 20 };
    o.own(a, "builtin:1");
    o.own(a, "builtin:2");
    expect(o.ownerOf(a)).toBe("builtin:2");
    expect(o.tabsOf("builtin:1")).toEqual([]);
    expect(o.tabsOf("builtin:2")).toEqual([a]);
    expect(owned).toEqual([
      [20, "builtin:1"],
      [20, "builtin:2"],
    ]);
  });

  test("a tab given again and again is listed once", () => {
    const { o } = model();
    const a = { id: 20 };
    o.own(a, "builtin:1");
    o.own(a, "builtin:1");
    expect(o.tabsOf("builtin:1")).toEqual([a]);
    // The set of WeakRefs does not grow either.
    expect(o.ownedBy.get("builtin:1")?.size).toBe(1);
    expect(o.release(a, "builtin:1", [a])).toBe(true);
    expect(o.ownedBy.get("builtin:1")?.size).toBe(0);
    o.own(a, "builtin:1");
    expect(o.tabsOf("builtin:1")).toEqual([a]);
    expect(o.ownedBy.get("builtin:1")?.size).toBe(1);
  });

  test("a tab given away and back is listed once, where it came back", () => {
    const { o } = model();
    const [a, b] = [{ id: 1 }, { id: 2 }];
    o.own(a, "builtin:1");
    o.own(b, "builtin:1");
    o.own(a, "builtin:2");
    o.own(a, "builtin:1");
    expect(o.tabsOf("builtin:1")).toEqual([b, a]);
  });

  test("tabs are listed in the order they came to be owned", () => {
    const { o } = model();
    const [a, b, c] = [{ id: 1 }, { id: 2 }, { id: 3 }];
    o.own(b, "builtin:1");
    o.own(a, "builtin:1");
    o.own(c, "builtin:1");
    expect(o.tabsOf("builtin:1")).toEqual([b, a, c]);
  });

  // agent-chat-v2 Behaviour 18; security M36: a release moves exactly that tab.
  test("a released tab belongs to none, and its opener's conversation does not take it back", () => {
    const { o, owned } = model();
    const a = { id: 1 };
    const b = { id: 2, openerTab: a };
    o.own(a, "builtin:1");
    expect(o.release(b, "builtin:1", [a, b])).toBe(true);
    expect(o.ownerOf(b)).toBe(null);
    expect(o.ownerOf(a)).toBe("builtin:1");
    expect(o.tabsOf("builtin:1")).toEqual([a]);
    // A tab opened from the released one since belongs to none and is never marked.
    const c = { id: 3, openerTab: b };
    expect(o.ownerOf(c)).toBe(null);
    expect(owned.map(([id]) => id)).toEqual([1, 2]);
    expect(o.ownedBy.has(null as unknown as string)).toBe(false);
  });

  test("the tabs opened from a released tab stay the conversation's", () => {
    const { o, owned } = model();
    const a = { id: 1 };
    const b = { id: 2, openerTab: a };
    const c = { id: 3, openerTab: b };
    const d = { id: 4, openerTab: c };
    o.own(a, "builtin:1");
    // c and d were never asked about: the release fixes their owner before b is let go.
    expect(o.release(b, "builtin:1", [a, b, c, d])).toBe(true);
    expect(o.ownerOf(b)).toBe(null);
    expect(o.ownerOf(c)).toBe("builtin:1");
    expect(o.ownerOf(d)).toBe("builtin:1");
    expect(o.tabsOf("builtin:1")).toEqual([a, c, d]);
    expect(owned.map(([id]) => id)).toEqual([1, 2, 3, 4]);
  });

  test("only the conversation that owns a tab releases it", () => {
    const { o } = model();
    const a = { id: 1 };
    const free = { id: 2 };
    o.own(a, "builtin:1");
    expect(o.release(a, "builtin:2", [a])).toBe(false);
    expect(o.ownerOf(a)).toBe("builtin:1");
    expect(o.release(free, "builtin:1", [free])).toBe(false);
    expect(o.ownerOf(free)).toBe(null);
    // Released, it is no one's, so its old owner cannot release it again.
    expect(o.release(a, "builtin:1", [a])).toBe(true);
    expect(o.release(a, "builtin:1", [a])).toBe(false);
  });

  // builtin-agent B17: a conversation that left memory gives its tabs back to no one.
  test("a forgotten conversation's tabs belong to none", () => {
    const { o } = model();
    const [a, b, c] = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const child = { id: 4, openerTab: a };
    o.own(a, "builtin:1");
    o.own(b, "builtin:1");
    o.own(c, "builtin:2");
    // Given to another conversation since, it stays that one's.
    o.own(b, "builtin:2");
    o.forget("builtin:1");
    expect(o.ownerOf(a)).toBe(null);
    expect(o.ownerOf(child)).toBe(null);
    expect(o.ownerOf(b)).toBe("builtin:2");
    expect(o.ownerOf(c)).toBe("builtin:2");
    expect(o.tabsOf("builtin:1")).toEqual([]);
    expect(o.ownedBy.has("builtin:1")).toBe(false);
    expect(o.tabsOf("builtin:2")).toEqual([c, b]);
    // A conversation that owned nothing is forgotten without harm.
    o.forget("builtin:9");
    expect(o.ownerOf(c)).toBe("builtin:2");
  });

  test("a forgotten conversation's released tab is not taken back by a new owner of its opener", () => {
    const { o } = model();
    const a = { id: 1 };
    const b = { id: 2, openerTab: a };
    o.own(a, "builtin:1");
    o.release(b, "builtin:1", [a, b]);
    o.forget("builtin:1");
    o.own(a, "builtin:3");
    expect(o.ownerOf(b)).toBe(null);
  });

  test("an opener chain that loops belongs to none", () => {
    const { o } = model();
    const a: FakeTab = { id: 1 };
    const b: FakeTab = { id: 2, openerTab: a };
    a.openerTab = b;
    expect(o.ownerOf(a)).toBe(null);
    expect(o.ownerOf(b)).toBe(null);
  });

  test("a model made without onOwn owns tabs all the same", () => {
    const o = new TabOwners<FakeTab, string>({ opener: (t) => t.openerTab });
    const a = { id: 1 };
    o.own(a, "builtin:1");
    expect(o.ownerOf({ id: 2, openerTab: a })).toBe("builtin:1");
  });
});

// docs/specs/agent-chat-v2.md Behaviour 20, V11: a reopened conversation is offered the tabs it
// owned before a restart, which carry its stored id in the session.
describe("tabs offered back after a restart", () => {
  test("the question names how many tabs", () => {
    expect(restoredTabsQuestion(1)).toBe("Give the agent tab this conversation had? y/N");
    expect(restoredTabsQuestion(3)).toBe("Give the 3 agent tabs this conversation had? y/N");
  });

  test("the session key is Vimma's own", () => {
    expect(TAB_CONVERSATION_KEY).toBe("vimma-agent-conversation");
  });

  test("a tab is named in the transcript on one line, cut at 60 characters", () => {
    expect(transcriptTabTitle("  Maito\n  · Kauppa ")).toBe("Maito · Kauppa");
    expect(transcriptTabTitle("x".repeat(70))).toBe("x".repeat(60));
    expect(transcriptTabTitle(undefined)).toBe("");
  });
});

// docs/specs/agent-chat-v2.md Behaviours 36-41, V22-V28: each conversation's tabs are in a
// container of its own inside the agent workspace; MCP agents keep the shared one.
describe("a container for each conversation", () => {
  const UID = "0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0";
  const OTHER = "11111111-2222-4333-8444-555555555555";

  test("a conversation's container is named by its id", () => {
    expect(conversationContainerName(UID)).toBe(`vimma agent ${UID}`);
    expect(conversationOfContainer(`vimma agent ${UID}`)).toBe(UID);
    // Only an id Vimma gives, so a path or a name of the user's is never taken for one.
    expect(() => conversationContainerName("../x")).toThrow();
    expect(() => conversationContainerName(UID.toUpperCase())).toThrow();
    expect(conversationOfContainer("vimma agent")).toBe(null);
    expect(conversationOfContainer(`vimma agent ${UID} copy`)).toBe(null);
    expect(conversationOfContainer(`Vimma agent ${UID}`)).toBe(null);
    expect(conversationOfContainer("agent")).toBe(null);
    expect(conversationOfContainer(undefined)).toBe(null);
  });

  test("a tab in a conversation's container is listed for that conversation only", () => {
    const shared = 7;
    const mine = { conn: "builtin:1", container: 12 };
    const theirs = { conn: "builtin:2", container: 13 };
    const mcp = { conn: null, container: shared };
    const owned = { container: 12, owner: "builtin:1" };
    expect(agentTabVisible(owned, mine)).toBe(true);
    expect(agentTabVisible(owned, theirs)).toBe(false);
    expect(agentTabVisible(owned, mcp)).toBe(false);
    // Behaviour 41: owned by none (after a restart, before the y), it is no agent's at all.
    const restored = { container: 12, owner: null };
    expect(agentTabVisible(restored, mine)).toBe(false);
    expect(agentTabVisible(restored, theirs)).toBe(false);
    expect(agentTabVisible(restored, mcp)).toBe(false);
    // The shared container's tabs owned by none are the MCP agents'.
    const free = { container: shared, owner: null };
    expect(agentTabVisible(free, mcp)).toBe(true);
    expect(agentTabVisible(free, mine)).toBe(false);
    // A conversation reaches no tab outside its container, even one it owns.
    expect(agentTabVisible({ container: shared, owner: "builtin:1" }, mine)).toBe(false);
    expect(agentTabVisible({ container: shared, owner: "builtin:1" }, mcp)).toBe(false);
    // A conversation with no container yet sees nothing.
    expect(agentTabVisible(free, { conn: "builtin:3", container: null })).toBe(false);
    expect(agentTabVisible({ container: 0, owner: null }, { conn: null, container: null })).toBe(
      false,
    );
  });

  test("a viewer with no real container sees no tab, even one whose container matches", () => {
    // Container 0 is Firefox's default (no container), and below it is no container at all: an
    // MCP connection before the agent workspace has one must not see the default's tabs.
    expect(agentTabVisible({ container: 0, owner: null }, { conn: null, container: 0 })).toBe(
      false,
    );
    expect(agentTabVisible({ container: -1, owner: null }, { conn: null, container: -1 })).toBe(
      false,
    );
    const noContainer = { container: null as unknown as number, owner: null };
    expect(agentTabVisible(noContainer, { conn: null, container: null })).toBe(false);
  });

  test("a container name that is not a stored id is refused with its reason", () => {
    expect(() => conversationContainerName("x")).toThrow(
      "a conversation's container is named by its stored id",
    );
  });

  test("the default container is never deleted, whatever its name", () => {
    const identities = [{ userContextId: 0, name: `vimma agent ${OTHER}` }];
    expect(
      planConversationCleanup(identities as never, {
        stored: [],
        workspaceContainers: [],
        keep: [],
      }),
    ).toEqual([]);
  });

  test("a container whose conversation is no longer stored is deleted at startup", () => {
    const identities = [
      { userContextId: 5, name: "agent", color: "purple", icon: "fingerprint" },
      { userContextId: 20, name: `vimma agent ${UID}`, color: "purple", icon: "fingerprint" },
      { userContextId: 21, name: `vimma agent ${OTHER}`, color: "purple", icon: "fingerprint" },
      // A workspace of the user's that happens to have such a name is never deleted.
      { userContextId: 22, name: `vimma agent ${"a".repeat(8)}-aaaa-4aaa-8aaa-${"a".repeat(12)}` },
      { userContextId: 23, name: "Personal", color: "blue", icon: "fingerprint" },
    ];
    const plan = planConversationCleanup(identities as never, {
      stored: [UID],
      workspaceContainers: [5, 22],
      keep: [],
    });
    expect(plan).toEqual([21]);
    // One made this session (a conversation not saved yet) is kept.
    expect(
      planConversationCleanup(identities as never, {
        stored: [UID],
        workspaceContainers: [5, 22],
        keep: [OTHER],
      }),
    ).toEqual([]);
  });
});

// docs/specs/agent-one-question.md behaviours 15 to 19, decisions 15 to 18 (security.md M6 and
// the rules on a session's tabs): the tabs each agent session opened, which it alone may close,
// which count toward `[mcp] max_tabs` and which Vimma closes when the session ends.
describe("the tabs an agent session opened", () => {
  const sessions = () => new SessionTabs<FakeTab>({ opener: (t) => t.openerTab });

  test("an MCP session owns the tabs it opened and those opened from them", () => {
    const s = sessions();
    const key = sessionTabsKey(7, "ab".repeat(32));
    const [a, b] = [{ id: 1 }, { id: 2 }];
    const child = { id: 3, openerTab: a };
    const grandchild = { id: 4, openerTab: child };
    s.opened(a, key);
    expect(s.isOwn(a, key)).toBe(true);
    expect(s.isOwn(child, key)).toBe(true);
    expect(s.isOwn(grandchild, key)).toBe(true);
    expect(s.isOwn(b, key)).toBe(false);
    expect(s.sessionOf(b)).toBe(null);
    // Another session's tab is not this one's, nor this one's that one's.
    const other = sessionTabsKey(8, "cd".repeat(32));
    s.opened(b, other);
    expect(s.isOwn(b, key)).toBe(false);
    expect(s.isOwn(a, other)).toBe(false);
    // In the order the browser lists them, only the session's.
    expect(s.of(key, [b, grandchild, a, child])).toEqual([grandchild, a, child]);
  });

  test("a session is its vimma-ctl mcp process when it has one, else its connection", () => {
    // A reconnect of the same process is the same session (mcp-session-grants S3).
    expect(sessionTabsKey(1, "ab".repeat(32))).toBe(sessionTabsKey(2, "ab".repeat(32)));
    expect(sessionTabsKey(1)).not.toBe(sessionTabsKey(2));
    expect(sessionTabsKey(1)).not.toBe(sessionTabsKey(1, "ab".repeat(32)));
    // A conversation is its connection, and each of its tasks a key of that session.
    expect(sessionTabsKey("builtin:3")).toBe("builtin:3");
    expect(sessionOfTabsKey(taskTabsKey("builtin:3", 2))).toBe("builtin:3");
    expect(taskTabsKey("builtin:3", 2)).not.toBe(taskTabsKey("builtin:3", 3));
    expect(sessionOfTabsKey(sessionTabsKey(4, "ab".repeat(32)))).toBe(
      sessionTabsKey(4, "ab".repeat(32)),
    );
  });

  test("a task's tabs are its conversation's, and listed for that task alone", () => {
    const s = sessions();
    const [a, b] = [{ id: 1 }, { id: 2 }];
    s.opened(a, taskTabsKey("builtin:1", 1));
    s.opened(b, taskTabsKey("builtin:1", 2));
    expect(s.isOwn(a, "builtin:1")).toBe(true);
    expect(s.isOwn(b, "builtin:1")).toBe(true);
    expect(s.ofKey(taskTabsKey("builtin:1", 1), [a, b])).toEqual([a]);
    expect(s.of("builtin:1", [a, b])).toEqual([a, b]);
    // The tab the first task's agent used last goes on into the next task.
    s.opened(a, taskTabsKey("builtin:1", 2));
    expect(s.ofKey(taskTabsKey("builtin:1", 1), [a, b])).toEqual([]);
    expect(s.ofKey(taskTabsKey("builtin:1", 2), [a, b])).toEqual([a, b]);
  });

  test("the idle tab a session started in is its own", () => {
    const s = sessions();
    const key = sessionTabsKey(1);
    const idle = { id: 1 };
    expect(s.sessionOf(idle)).toBe(null);
    s.opened(idle, key);
    expect(s.isOwn(idle, key)).toBe(true);
    expect(s.sessionOf(idle)).toBe(key);
  });

  test("a forgotten session owns nothing, its tasks' tabs included", () => {
    const s = sessions();
    const [a, b, c] = [{ id: 1 }, { id: 2 }, { id: 3 }];
    s.opened(a, taskTabsKey("builtin:1", 1));
    s.opened(b, taskTabsKey("builtin:1", 2));
    s.opened(c, "builtin:2");
    s.forget("builtin:1");
    expect(s.sessionOf(a)).toBe(null);
    expect(s.sessionOf(b)).toBe(null);
    expect(s.sessionOf({ id: 4, openerTab: b })).toBe(null);
    expect(s.sessionOf(c)).toBe("builtin:2");
  });

  test("property: no sequence of opens and closes makes a session own a tab the user opened", async () => {
    type Step =
      | { kind: "agent"; session: number; from: number | null }
      | { kind: "user"; from: number | null; agentPage: boolean }
      | { kind: "close"; at: number }
      | { kind: "forget"; session: number };
    const step = fc.oneof(
      fc.record({
        kind: fc.constant("agent" as const),
        session: fc.integer({ min: 0, max: 2 }),
        from: fc.option(fc.nat(30)),
      }),
      fc.record({
        kind: fc.constant("user" as const),
        from: fc.option(fc.nat(30)),
        agentPage: fc.boolean(),
      }),
      fc.record({ kind: fc.constant("close" as const), at: fc.nat(30) }),
      fc.record({ kind: fc.constant("forget" as const), session: fc.integer({ min: 0, max: 2 }) }),
    );
    await fc.assert(
      fc.property(fc.array(step, { maxLength: 40 }), (steps: Step[]) => {
        const s = sessions();
        const open: FakeTab[] = [];
        /** Tabs the user opened from no agent's tab: no session may come to own them. */
        const users: FakeTab[] = [];
        let id = 0;
        /** Tabs an agent opened, or a page of one opened. */
        const agents: FakeTab[] = [];
        const pick = (list: FakeTab[], n: number | null) =>
          n === null || !list.length ? null : (list[n % list.length] as FakeTab);
        for (const st of steps) {
          if (st.kind === "agent") {
            // A new tab of the session's own, or one a page of an agent tab opened.
            const from = pick(agents, st.from);
            const tab = { id: ++id, openerTab: from };
            if (!from) s.opened(tab, sessionTabsKey(st.session));
            agents.push(tab);
            open.push(tab);
          } else if (st.kind === "user") {
            // The user opens a tab, from one of theirs or from nothing (Ctrl+T).
            const tab = { id: ++id, openerTab: st.agentPage ? null : pick(users, st.from) };
            users.push(tab);
            open.push(tab);
          } else if (st.kind === "close") {
            open.splice(st.at % (open.length || 1), 1);
          } else s.forget(sessionTabsKey(st.session));
        }
        for (const tab of users) {
          for (const n of [0, 1, 2]) {
            if (s.isOwn(tab, sessionTabsKey(n))) return false;
          }
          if (s.sessionOf(tab) !== null) return false;
        }
        return true;
      }),
    );
  });
});

describe("an agent's open tabs", () => {
  test("a tab that has shown only a blank or start page is idle", () => {
    expect(idleHistory([])).toBe(true);
    expect(idleHistory(["about:blank"])).toBe(true);
    expect(idleHistory(["about:newtab"])).toBe(true);
    expect(idleHistory(["about:home"])).toBe(true);
    expect(idleHistory(["chrome://browser/content/vimma/start/start.html"])).toBe(true);
    expect(idleHistory(["about:blank", "about:newtab"])).toBe(true);
    expect(idleHistory(["about:newtab", "https://example.com/"])).toBe(false);
    expect(idleHistory(["https://example.com/", "about:newtab"])).toBe(false);
    expect(idleHistory(["about:preferences"])).toBe(false);
    expect(idleHistory(["about:newtab#x"])).toBe(false);
  });

  test("of several idle tabs, the selected one, else the one selected last", () => {
    const a = { id: 1 };
    const b = { id: 2 };
    const c = { id: 3 };
    expect(pickIdleTab([])).toBe(null);
    expect(
      pickIdleTab([
        { tab: a, selected: false, lastAccessed: 30 },
        { tab: b, selected: true, lastAccessed: 10 },
        { tab: c, selected: false, lastAccessed: 20 },
      ]),
    ).toBe(b);
    expect(
      pickIdleTab([
        { tab: a, selected: false, lastAccessed: 10 },
        { tab: b, selected: false, lastAccessed: 30 },
        { tab: c, selected: false, lastAccessed: 20 },
      ]),
    ).toBe(b);
    // Two selected (two windows): the one selected last.
    expect(
      pickIdleTab([
        { tab: a, selected: true, lastAccessed: 40 },
        { tab: b, selected: false, lastAccessed: 50 },
        { tab: c, selected: true, lastAccessed: 45 },
      ]),
    ).toBe(c);
  });

  test("the cap names the open tabs and both ways on", () => {
    expect(MAX_TABS).toEqual({ default: 6, min: 1, max: 30 });
    expect(tabCapRefusal(["1", "4", "7", "9", "12", "15"])).toBe(
      "you have 6 tabs open (1, 4, 7, 9, 12, 15): close one with vimma_close_tab, or load the address into one of them with tab",
    );
    expect(tabCapRefusal(["3"])).toBe(
      "you have 1 tab open (3): close it with vimma_close_tab, or load the address into it with tab",
    );
  });

  test("an open's result says how many tabs the session has", () => {
    expect(tabsOpenNote(1)).toBe("you have 1 tab open");
    expect(tabsOpenNote(3)).toBe("you have 3 tabs open: close those you no longer need");
    expect(IDLE_TAB_LOADED).toBe("loaded into the agent workspace's open tab");
    expect(NOT_YOUR_TAB).toBe(
      "this tab is not one you opened, so the user closes it: leave it open",
    );
  });

  test("a session's end closes its tabs but those left for the user and the last", () => {
    const t = (id: number) => ({ id });
    const [a, b, c, d, e] = [t(1), t(2), t(3), t(4), t(5)];
    // One window: a handed over, b selected, c the user's, d and e to close.
    expect(
      planTabsEnd([
        [
          { tab: a, mine: true, handed: true, selected: false },
          { tab: b, mine: true, handed: false, selected: true },
          { tab: c, mine: false, handed: false, selected: false },
          { tab: d, mine: true, handed: false, selected: false },
          { tab: e, mine: true, handed: false, selected: false },
        ],
      ]),
    ).toEqual({ close: [d, e], keep: [a, b], blank: [] });
    // A window whose agent workspace holds only the session's tabs keeps one, blanked.
    expect(
      planTabsEnd([
        [
          { tab: a, mine: true, handed: false, selected: false },
          { tab: b, mine: true, handed: false, selected: false },
        ],
        [{ tab: c, mine: true, handed: false, selected: false }],
      ]),
    ).toEqual({ close: [a], keep: [], blank: [b, c] });
    // A window with nothing of the session's is left as it is.
    expect(planTabsEnd([[{ tab: a, mine: false, handed: false, selected: false }]])).toEqual({
      close: [],
      keep: [],
      blank: [],
    });
    // A kept tab is the workspace's last already: nothing is blanked.
    expect(
      planTabsEnd([
        [
          { tab: a, mine: true, handed: true, selected: false },
          { tab: b, mine: true, handed: false, selected: false },
        ],
      ]),
    ).toEqual({ close: [b], keep: [a], blank: [] });
  });

  test("the notice says what was closed and what was kept", () => {
    expect(tabsEndNotice("claude-code", 3, 1)).toBe(
      "closed 3 tabs of claude-code · kept 1 it left for you",
    );
    expect(tabsEndNotice("claude-code", 1, 0)).toBe("closed 1 tab of claude-code");
    expect(tabsEndNotice("claude-code", 0, 2)).toBe("kept 2 tabs of claude-code it left for you");
    expect(tabsEndNotice("claude-code", 0, 0)).toBe(null);
  });
});

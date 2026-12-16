// docs/specs/builtin-agent.md B17, Behaviour 30: each conversation has its own tabs of the
// agent workspace; MCP agents see only the tabs no conversation owns.
import { describe, expect, test } from "vitest";
import {
  TAB_CONVERSATION_KEY,
  TabOwners,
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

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

describe("TabOwners", () => {
  test("a tab belongs to the conversation that opened it", () => {
    const o = new TabOwners();
    o.opened(12, "builtin:1");
    expect(o.owner(12)).toBe("builtin:1");
    expect(o.tabsOf("builtin:1")).toEqual([12]);
    expect(o.visible(12, "builtin:1")).toBe(true);
    expect(o.visible(12, "builtin:2")).toBe(false);
    // An MCP connection (no conversation) does not see it.
    expect(o.visible(12, null)).toBe(false);
  });

  test("a tab a page opened belongs to its opener's conversation", () => {
    const o = new TabOwners();
    o.opened(12, "builtin:1");
    o.openedBy(13, 12);
    expect(o.owner(13)).toBe("builtin:1");
    // An opener no conversation owns passes on no owner.
    o.openedBy(15, 14);
    expect(o.owner(15)).toBe(null);
    expect(o.visible(15, null)).toBe(true);
    expect(o.visible(15, "builtin:1")).toBe(false);
  });

  test("a given tab belongs to the open conversation", () => {
    const o = new TabOwners();
    o.opened(20, "builtin:1");
    o.given(20, "builtin:2");
    expect(o.owner(20)).toBe("builtin:2");
    expect(o.tabsOf("builtin:1")).toEqual([]);
    expect(o.tabsOf("builtin:2")).toEqual([20]);
  });

  test("a moved tab belongs to none", () => {
    const o = new TabOwners();
    o.moved(30);
    expect(o.owner(30)).toBe(null);
    o.opened(31, "builtin:1");
    o.moved(31);
    expect(o.owner(31)).toBe(null);
    expect(o.visible(31, null)).toBe(true);
  });

  test("ownership ends when the tab closes", () => {
    const o = new TabOwners();
    o.opened(40, "builtin:1");
    o.opened(41, "builtin:1");
    o.closed(40);
    expect(o.owner(40)).toBe(null);
    expect(o.tabsOf("builtin:1")).toEqual([41]);
  });

  test("tab ids compare as numbers or strings alike", () => {
    const o = new TabOwners();
    o.opened("12", "builtin:1");
    expect(o.owner(12)).toBe("builtin:1");
    expect(o.tabsOf("builtin:1")).toEqual([12]);
  });

  // Issue #1119: a tab id is reused by a page's opening; the old owner must not stay.
  test("a tab a page opened from a tab no conversation owns loses any owner it had", () => {
    const o = new TabOwners();
    o.opened(50, "builtin:1");
    o.openedBy(50, 51);
    expect(o.owner(50)).toBe(null);
    expect(o.visible(50, "builtin:1")).toBe(false);
    expect(o.visible(50, null)).toBe(true);
  });
});

// Issue #1119: a tab no conversation owns leaves no entry behind, so the map holds only owned
// tabs however many tabs pages open.
test("a tab opened from a tab no conversation owns keeps no entry", () => {
  const o = new TabOwners();
  o.opened(60, "builtin:1");
  o.openedBy(60, 61);
  o.openedBy(62, 61);
  expect([...o.owners.keys()]).toEqual([]);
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

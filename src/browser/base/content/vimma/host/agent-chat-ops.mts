/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The built-in agent's chat window, run (docs/specs/builtin-agent.md Behaviour 14, 17): `:agent`
// and its words, and giving the selected tab to a conversation, which moves it to the agent
// workspace after a y/N, as the workspace picker's `m` does (host/workspace-ops.mjs), so that
// one rule describes sharing a tab with any agent (B16); going to the conversation's tab and
// releasing it (docs/specs/agent-chat-v2.md Behaviours 17-19). A tab that changes hands is
// reopened by its address in the container it moves to: the conversation's own on a give, the
// agent workspace's own on a release (agent-chat-v2 Behaviours 38-39, V25).

import { parseAgentCommand } from "../core/agent-chat.mjs";
import { NO_TAB, givenReopenedNotice, ownerRefusal } from "../core/agent-chat-tabs.mjs";
import { transcriptTabTitle } from "../core/agent-owners.mjs";
import { moveTabQuestion } from "../core/workspacedefs.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { HostServices } from "./host-services.mjs";
import { McpHost } from "./mcp-ops.mjs";

/** @import { AgentChatServices } from "../ui/agent-chat.mjs" */
/** @import { WindowWorkspacesImpl } from "../workspaces/WindowWorkspaces.sys.mjs" */

/**
 * What the chat window (ui/agent-chat.mts) uses of the agent, config.toml and `[agent]`, which
 * the host hands it when it builds it: ui/ may import none of those folders (ADR-026). Each is
 * read from the registry (or from McpHost, in host/) at the moment the window calls, never kept.
 * @type {Readonly<AgentChatServices>}
 */
export const CHAT_SERVICES = Object.freeze({
  get chat() {
    return HostServices.agentChat;
  },
  get cli() {
    return HostServices.agentCli;
  },
  get keys() {
    return HostServices.agentKeys;
  },
  configRefused: () => HostServices.configRefused(),
  addAgentProvider: (
    /** @type {Parameters<AgentChatServices["addAgentProvider"]>[0]} */ provider,
    /** @type {{ makeDefault: boolean }} */ opts,
  ) => HostServices.addAgentProvider(provider, opts),
  agentConfig: () => McpHost.agentConfig,
});

/** What a tab is called in the transcript. @param {MozTabbrowserTab} tab */
const tabTitle = (tab) => transcriptTabTitle(tab.label);

/**
 * Whether `tab` is in the agent workspace: in its container or a conversation's, and not adopted
 * there as a foreign tab.
 * @param {WindowWorkspacesImpl} ww @param {MozTabbrowserTab} tab
 * @param {{ id: string, userContextId: number | null }} agent
 */
const inAgentWorkspace = (ww, tab, agent) =>
  (tab.userContextId === agent.userContextId ||
    WorkspaceStore.conversationWorkspace(tab.userContextId) === agent.id) &&
  !ww.isForeign(tab);

/**
 * Reopens `tab` by its address in container `container` of the agent workspace (V25), and
 * hands the copy to `then` before the original closes. Returns why not, or null.
 * @param {WindowWorkspacesImpl} ww @param {MozTabbrowserTab} tab
 * @param {{ id: string }} agent @param {number} container
 * @param {(fresh: MozTabbrowserTab) => void} then
 */
function reopenIn(ww, tab, agent, container, then) {
  return ww.moveTab(
    tab,
    { id: agent.id },
    {
      container,
      onMoved: (fresh) => {
        // Inside moveTab, before the old tab closes: a throw here would leave both open.
        try {
          then(fresh);
        } catch (e) {
          console.error("vimma agent: the reopened tab could not be handed on", e);
        }
      },
    },
  );
}

/**
 * `P`, `:agent give` (Behaviour 17): the browser window's selected tab becomes conversation
 * `id`'s. It is reopened by its address in the conversation's own container, without its
 * history and signed out (agent-chat-v2 Behaviour 38), so that no login of the user's or of MCP
 * agents reaches the model. A tab of another workspace moves to the agent workspace after a y;
 * the agent never reads it where it is (B16). A tab of the agent workspace that no conversation
 * owns needs no question, as before: it is already the agents'.
 * @param {BrowserWindow} win @param {number} id
 * @param {(question: string, yes: () => void) => void} ask
 * @param {(text: string) => void} say
 */
export function giveSelectedTab(win, id, ask, say) {
  const agent = WorkspaceStore.agent;
  const ww = WindowWorkspaces.get(win);
  if (!agent || !ww?.model) {
    say("agent: there is no agent workspace (containers off?)");
    return;
  }
  const gBrowser = win.gBrowser;
  const tab = gBrowser.selectedTab;
  const title = tabTitle(tab);
  const chat = HostServices.agentChat;
  /** Reopens it in the conversation's container; whether it was. */
  const reopen = () => {
    let container;
    try {
      container = chat.container(id);
    } catch (e) {
      say(`agent: ${/** @type {Error} */ (e).message}`);
      return false;
    }
    // A tab of the conversation's container owned by none (restored after a restart, V12) is
    // already where it belongs: it is given as it is.
    if (tab.userContextId === container && inAgentWorkspace(ww, tab, agent)) {
      chat.give(id, tab, title);
      return false;
    }
    let given = false;
    const refused = reopenIn(ww, tab, agent, container, (fresh) => {
      chat.give(id, fresh, title, givenReopenedNotice(title));
      given = true;
    });
    if (refused) say(`agent: ${refused}`);
    return given;
  };
  if (inAgentWorkspace(ww, tab, agent)) {
    const owner = chat.ownerOf(tab);
    if (owner === id) say("agent: that tab is this conversation's already");
    // Another conversation's tab stays its own: one model never reaches another's pages (B17).
    // The user is told whose it is, to release it there (agent-chat-v2 Behaviour 19, V10).
    else if (owner !== null) {
      const { title: ownerTitle, provider } = chat.get(owner);
      say(`agent: ${ownerRefusal(title, ownerTitle, provider)}`);
    } else reopen();
    return;
  }
  ask(moveTabQuestion(agent.name, { agent: WorkspaceStore.agentName }), () => {
    // The yes stands for this tab and this agent workspace, as the picker's m does.
    if (!tab.isConnected || gBrowser.selectedTab !== tab || WorkspaceStore.agent?.id !== agent.id) {
      say("agent: the tab changed since you were asked; nothing was moved");
      return;
    }
    // A conversation deleted meanwhile gets nothing: the tab stays where it was.
    if (!chat.list().some((c) => c.id === id)) {
      say("agent: that conversation is gone; nothing was moved");
      return;
    }
    if (reopen()) say(`agent: gave "${title}" to the agent; it was reopened in "${agent.name}"`);
  });
}

/**
 * `gt`, `:agent tab` (agent-chat-v2 Behaviour 17): the tab conversation `id`'s agent used last,
 * selected in its window and workspace, so that the alternate workspace (`ctrl+b ^`) returns.
 * @param {BrowserWindow} win @param {number} id @param {(text: string) => void} say
 */
export function showConversationTab(win, id, say) {
  const tab = HostServices.agentChat.lastTab(id);
  const at = /** @type {BrowserWindow | null} */ (
    /** @type {unknown} */ (tab?.ownerDocument?.defaultView ?? null)
  );
  const ww = at && WindowWorkspaces.get(at);
  if (!tab || !ww) {
    say(`agent: ${NO_TAB}`);
    return;
  }
  const refused = ww.showTab(tab);
  if (refused) say(`agent: ${refused}`);
  else if (at !== win) at.focus();
}

/**
 * `:agent release` (agent-chat-v2 Behaviours 18 and 39): the browser window's selected tab, when
 * conversation `id` owns it, goes to no one, so that MCP agents can use it. It is reopened by
 * its address in the agent workspace's own container, the one MCP agents share, so that none of
 * the conversation's logins goes with it; the conversation keeps its container and other tabs.
 * @param {BrowserWindow} win @param {number} id @param {(text: string) => void} say
 */
export function releaseSelectedTab(win, id, say) {
  const tab = win.gBrowser.selectedTab;
  const title = tabTitle(tab);
  const chat = HostServices.agentChat;
  const refused = chat.releaseRefusal(id, tab, title);
  if (refused) {
    say(`agent: ${refused}`);
    return;
  }
  const agent = WorkspaceStore.agent;
  const ww = WindowWorkspaces.get(win);
  if (!agent || agent.userContextId === null || !ww?.model) {
    say("agent: there is no agent workspace (containers off?)");
    return;
  }
  // Already in the shared container: released where it is.
  if (tab.userContextId === agent.userContextId) {
    chat.release(id, tab, title);
    return;
  }
  // The original is released inside the move, before it closes: the tabs opened from it stay
  // the conversation's (AgentTabOwners.release). The copy is new, so no conversation owns it.
  const moved = reopenIn(ww, tab, agent, agent.userContextId, () => chat.release(id, tab, title));
  if (moved) say(`agent: ${moved}`);
}

/**
 * `gx` in the chat (agent-chat-v2 Behaviour 33, V19), after the user's y to the whole URL: a
 * reply's link opens as conversation `id`'s tab in the agent workspace, and is shown there. A
 * link in a reply is model output, so it never opens in the user's own workspaces, where it
 * would carry their cookies, and only as an http or https address, loaded with a principal of no
 * authority in the agent's container, as an agent's own `vimma_open` loads one. core's
 * linkTarget checked the URL before the question; it is checked again here, where it opens.
 * @param {BrowserWindow} win @param {number} id @param {string} href
 * @param {(text: string, error?: boolean) => void} say
 */
export function openReplyLink(win, id, href, say) {
  /** @type {URL} */
  let uri;
  try {
    uri = new URL(href);
  } catch {
    say("agent: the link is not a valid web address", true);
    return;
  }
  if ((uri.protocol !== "http:" && uri.protocol !== "https:") || uri.username || uri.password) {
    say("agent: only http and https links open", true);
    return;
  }
  const agent = WorkspaceStore.agent;
  const ww = WindowWorkspaces.get(win);
  if (!agent || agent.userContextId === null || agent.userContextId === undefined || !ww?.model) {
    say("agent: there is no agent workspace (containers off?)", true);
    return;
  }
  // A conversation deleted while the question was open gets no tab.
  if (!HostServices.agentChat.list().some((c) => c.id === id)) {
    say("agent: that conversation is gone; nothing was opened");
    return;
  }
  // The conversation's own container (agent-chat-v2 Behaviour 36), as its agent's own opens.
  let userContextId;
  try {
    userContextId = HostServices.agentChat.container(id);
  } catch (e) {
    say(`agent: ${/** @type {Error} */ (e).message}`, true);
    return;
  }
  // No AgentDownloads.openedBy and no gate or rate limit, unlike an agent's own open: the user,
  // not the model, asked for this load, and a download from it is then the page's own (M11),
  // the stricter case.
  const tab = ww.quietly(() =>
    win.gBrowser.addTab(uri.href, {
      triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({ userContextId }),
      userContextId,
      inBackground: true,
      skipAnimation: true,
    }),
  );
  const shown = [...uri.href].slice(0, 60).join("");
  HostServices.agentChat.give(id, tab, shown, `you opened ${shown} from a reply`);
  const refused = ww.showTab(tab);
  if (refused) say(`agent: opened in "${agent.name}", but not shown: ${refused}`);
}

/**
 * `:agent [word]` (Behaviour 14) for a window's chat.
 * @param {import("../ui/agent-chat.mjs").AgentChatWindow} chat
 * @param {string | undefined} text
 * @param {(text: string, error?: boolean) => void} say
 */
export function runAgentCommand(chat, text, say) {
  const command = parseAgentCommand(text);
  switch (command.kind) {
    case "open":
      chat.open();
      return;
    case "stop":
      chat.stop();
      return;
    case "new":
      chat.newConversation();
      return;
    case "model":
      chat.open({ view: "models" });
      return;
    case "list":
      chat.open({ view: "list" });
      return;
    case "clear":
      chat.clear();
      return;
    case "give":
      chat.open({
        then: () => chat.give(),
        // Giving asks a y/N on the prompt line, which would take focus from where the user went.
        ifMoved: () => say("agent: not given: focus moved while the conversations were read"),
      });
      return;
    case "tab":
      chat.open({ then: () => chat.tab() });
      return;
    case "release":
      chat.open({
        then: () => chat.release(),
        // The selected tab is the one released: not one the user went to while waiting.
        ifMoved: () => say("agent: not released: focus moved while the conversations were read"),
      });
      return;
    case "forget":
      chat.forgetAll();
      return;
    case "export":
      chat.exportFile();
      return;
    case "export-reply":
      chat.exportFile({ reply: true });
      return;
    default:
      say(command.text, true);
  }
}

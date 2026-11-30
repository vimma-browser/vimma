/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The built-in agent's chat window, run (docs/specs/builtin-agent.md Behaviour 14, 17): `:agent`
// and its words, and giving the selected tab to a conversation, which moves it to the agent
// workspace after a y/N, as the workspace picker's `m` does (host/workspace-ops.mjs), so that
// one rule describes sharing a tab with any agent (B16); going to the conversation's tab and
// releasing it (docs/specs/agent-chat-v2.md Behaviours 17-19).

import { parseAgentCommand } from "../core/agent-chat.mjs";
import { NO_TAB, ownerRefusal } from "../core/agent-chat-tabs.mjs";
import { moveTabQuestion } from "../core/workspacedefs.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { HostServices } from "./host-services.mjs";
import { McpHost } from "./mcp-ops.mjs";

/** @import { AgentChatServices } from "../ui/agent-chat.mjs" */

/**
 * What the chat window (ui/agent-chat.mjs) uses of the agent, config.toml and `[agent]`, which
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

/** What a tab is called in the transcript: its label, on one line, cut. @param {MozTabbrowserTab} tab */
const tabTitle = (tab) =>
  [
    ...String(tab.label ?? "")
      .replace(/\s+/g, " ")
      .trim(),
  ]
    .slice(0, 60)
    .join("");

/**
 * `P`, `:agent give` (Behaviour 17): the browser window's selected tab becomes conversation
 * `id`'s. A tab of another workspace moves to the agent workspace after a y, reopened there with
 * its cookies and without its history; the agent never reads it where it is (B16).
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
  if (tab.userContextId === agent.userContextId && !ww.isForeign(tab)) {
    const owner = HostServices.agentChat.ownerOf(tab);
    if (owner === id) say("agent: that tab is this conversation's already");
    // Another conversation's tab stays its own: one model never reaches another's pages (B17).
    // The user is told whose it is, to release it there (agent-chat-v2 Behaviour 19, V10).
    else if (owner !== null) say(`agent: ${ownerRefusal(title, ownerTitle(owner))}`);
    else HostServices.agentChat.give(id, tab, title);
    return;
  }
  ask(moveTabQuestion(agent.name, { agent: WorkspaceStore.agentName }), () => {
    // The yes stands for this tab and this agent workspace, as the picker's m does.
    if (!tab.isConnected || gBrowser.selectedTab !== tab || WorkspaceStore.agent?.id !== agent.id) {
      say("agent: the tab changed since you were asked; nothing was moved");
      return;
    }
    // A conversation deleted meanwhile gets nothing: the tab stays where it was.
    if (!HostServices.agentChat.list().some((c) => c.id === id)) {
      say("agent: that conversation is gone; nothing was moved");
      return;
    }
    let given = false;
    const refused = ww.moveTab(
      tab,
      { id: agent.id },
      {
        onMoved: (fresh) => {
          // Inside moveTab, before the old tab closes: a throw here would leave both open.
          try {
            HostServices.agentChat.give(id, fresh, title);
            given = true;
          } catch (e) {
            console.error("vimma agent: giving the tab failed", e);
          }
        },
      },
    );
    if (refused) say(`agent: ${refused}`);
    else if (given) say(`agent: gave "${title}" to the agent; it was reopened in "${agent.name}"`);
  });
}

/** A conversation's title, "" before its first task. @param {number} id */
const ownerTitle = (id) => HostServices.agentChat.get(id).title;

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
 * `:agent release` (agent-chat-v2 Behaviour 18): the browser window's selected tab, when
 * conversation `id` owns it, goes to no one, so that MCP agents can use it.
 * @param {BrowserWindow} win @param {number} id @param {(text: string) => void} say
 */
export function releaseSelectedTab(win, id, say) {
  const tab = win.gBrowser.selectedTab;
  const refused = HostServices.agentChat.release(id, tab, tabTitle(tab));
  if (refused) say(`agent: ${refused}`);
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
  const userContextId = agent.userContextId;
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

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// AI agents and the agent workspace (docs/specs/vimma-mcp.md): `[mcp]` from config.toml,
// the pref `vimma.mcp.enabled` that `:mcp on|off` sets, `:mcp off`'s hold for the session
// (docs/specs/setup-v2.md decision 16), `:mcp forget`, `:mcp revoke` and `:mcp sites`. The
// control socket's agent role (ctl/VimmaControl.sys.mts) runs while `state.enabled` is true and
// hears of every change through MCP_CHANGED_TOPIC.

import {
  MCP_FORGET_QUESTION,
  MCP_USAGE,
  mcpActivity,
  mcpOnQuestion,
  mcpState,
  mcpStatus,
  parseMcpCommand,
  planMcpSwitch,
} from "../core/agent.mjs";
import { clientName, logMatches, requestView, triesEnded } from "../core/agent-prompt.mjs";
import { sitesEndText, sitesItems, sitesRow } from "../core/mcp-sites.mjs";
import { MCP_NOTES_CLEAR_QUESTION, noteItemSite, noteItems } from "../core/agent-site-notes.mjs";
import { AgentSiteNotes, SITE_NOTES_TOPIC } from "../services/AgentSiteNotes.sys.mjs";
import { siteKey } from "../core/task-sites.mjs";
import { ApiHooks } from "../services/api-hooks.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { ControlHost } from "./control-ops.mjs";

import type { AgentConfig, McpConfig, ResolvedConfig } from "../core/config.mjs";
import type { Keymap } from "../core/keymap.mjs";
import type { LogFilter } from "../core/agent-prompt.mjs";
import type { AllowanceItem } from "../core/mcp-sites.mjs";
import type { AskMode, ConnId } from "../core/agent.mjs";

/** `:mcp on|off` (decision 3); `[mcp] enabled` in config.toml wins over it (decision 26). */
export const MCP_ENABLED_PREF = "vimma.mcp.enabled";
/** Told when `[mcp]` was (re)read: the socket's agent role may have to start or stop. */
export const MCP_CHANGED_TOPIC = "vimma-mcp-changed";
/** Told when `[agent]` was (re)read: the built-in agent's `keep_days` may have to run. */
export const AGENT_CONFIG_TOPIC = "vimma-agent-config";

const lazy = {} as Lazy<"AgentGate" | "ApiHost">;
// Lazily, at call time: AgentGate reads `[mcp]` from this module too.
ChromeUtils.defineESModuleGetters(lazy, {
  AgentGate: "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
  ApiHost: "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
});

/**
 * The sites each agent's task holds outside its grant, for `:mcp sites`: ctl/agent-sites.mts
 * hands them in as it loads, since host/ may not import ctl/ (ADR-026 decision 4). Before it
 * loads no agent has connected, so there are none.
 */
type TaskSitesApi = {
  of(conn: ConnId): { answered: string[]; planned: string[]; named: string[]; config: string[] };
  everyTask(conn: ConnId, site: string): boolean;
  inConfig(site: string): boolean;
  end(conn: ConnId, site: string): boolean;
};
let taskSites: TaskSitesApi = {
  of: () => ({ answered: [], planned: [], named: [], config: [] }),
  everyTask: () => false,
  inConfig: () => false,
  end: () => false,
};
/**
 * Each connected MCP agent's open tabs (docs/specs/agent-one-question.md behaviour 19), handed in
 * by ctl/agent-commands.mts as it loads (ADR-026 decision 4).
 */
let agentTabs: () => { who: string; ids: string[] }[] = () => [];
/** Told by ctl/agent-sites.mts when a task's sites change, so an open `:mcp sites` relists. */
export const TASK_SITES_TOPIC = "vimma-task-sites-changed";

/** config.toml's `[mcp]`, once read; until then the defaults apply. */
let config: McpConfig | null = null;
/** McpHost._askForTests. */
let askForTests: AskMode | null = null;

/** Automation only (Cu.isInAutomation, read as restart.mts does): a release reads config.toml. */
const inAutomation = () =>
  (globalThis as { Cu?: { isInAutomation?: unknown } }).Cu?.isInAutomation === true;
/** config.toml's `[agent]` (docs/specs/builtin-agent.md), once read. */
let agentConfig: AgentConfig | null = null;
/**
 * The settings and keymap in force, for `vimma_help`'s key and setting rows
 * (docs/specs/agent-help.md behaviours 16 to 18): the agent commands may not reach ConfigHost,
 * of their own layer (ADR-026).
 */
let helpProfile: { config: ResolvedConfig | null; keymap: Keymap | null } = {
  config: null,
  keymap: null,
};
/**
 * `:mcp off` this session (setup-v2 decision 16): in memory only, so that a restart clears it,
 * and never touched by `configure`, so that no read of config.toml clears it; `:mcp on` does.
 */
let heldOff = false;
/** How many times `:mcp off` ran: a yes to an `:mcp on` asked before the latest one is refused. */
let offs = 0;

/**
 * How many `:mcp off`s had run, and the agent workspace, when the setup's agents step was drawn.
 */
export type McpConsentTicket = Readonly<{ offs: number; agent: string | null }>;

const reason = (e: unknown) => (e as Error).message;

export const McpHost = {
  /**
   * `[mcp]` from config.toml (ConfigHost, at every read).
   * @param mcp  null: the defaults (tests)
   */
  configure(mcp: McpConfig | null) {
    config = mcp;
    Services.obs.notifyObservers(null, MCP_CHANGED_TOPIC);
  },

  /** `[mcp]` in force, or null before config.toml was read. */
  get config() {
    return config;
  },

  /**
   * `[mcp] ask` in force (docs/specs/agent-one-question.md decision 9, new rule D): read only from
   * config.toml, never set by an agent, a page or a command (M118). `sends` while `[mcp]` is
   * unknown, before the first read and after a read with errors, so that a mistake elsewhere in
   * the file never widens what a grant covers.
   */
  get askMode(): AskMode {
    if (inAutomation() && askForTests !== null) return askForTests;
    return config?.ask === "start" ? "start" : "sends";
  },

  /**
   * For tests only (Cu.isInAutomation): the mode in force whatever config.toml says, or null for
   * the file's. The shared head sets `sends`, which the tests of the questions it keeps were
   * written for; a test of the mode `start` sets it for its own run.
   */
  set _askForTests(mode: AskMode | null) {
    askForTests = mode;
  },

  /**
   * Whether an agent connection is open, as `:mcp` counts them: tab sleep keeps the agent
   * workspace's tabs loaded meanwhile, so that the ids agents name them by stay valid
   * (docs/specs/tab-sleep.md decision 8). Only the count leaves the gate.
   */
  get agentConnected() {
    return lazy.AgentGate.connections.length > 0;
  },

  /**
   * Calls `fn` whenever `agentConnected` changes, and tells it nothing else: tab sleep marks the
   * agent workspace's tabs for Firefox's low-memory unloader meanwhile (docs/specs/tab-sleep.md
   * decision 21). Returns the call that stops it.
   */
  watchAgentConnected(fn: () => void): () => void {
    let was = this.agentConnected;
    const listener = () => {
      const now = this.agentConnected;
      if (now === was) return;
      was = now;
      fn();
    };
    lazy.AgentGate.addListener(listener);
    return () => lazy.AgentGate.removeListener(listener);
  },

  /**
   * `[agent]` from config.toml (ConfigHost, at every read): the built-in agent's providers and
   * limits.
   * @param agent  null: the defaults (tests)
   */
  configureAgent(agent: AgentConfig | null) {
    agentConfig = agent;
    Services.obs.notifyObservers(null, AGENT_CONFIG_TOPIC);
  },

  /** `[agent]` in force, or null before config.toml was read. */
  get agentConfig() {
    return agentConfig;
  },

  /**
   * The resolved config and keymap in force (ConfigHost, at every read), which `agent-help`
   * reads its rows from (docs/specs/agent-help.md behaviours 16 to 18).
   */
  configureHelp(config: ResolvedConfig | null, keymap: Keymap | null) {
    helpProfile = { config, keymap };
  },

  /** What configureHelp was last given. */
  get helpProfile() {
    return helpProfile;
  },

  /**
   * Whether agents may connect, and what decides it: `:mcp off` this session ("session"), else
   * `[mcp] enabled` when the file sets it, else the pref.
   */
  get state(): { enabled: boolean; from: "session" | "config" | "pref" } {
    return mcpState(switchState());
  },

  /**
   * Tests only: ends `:mcp off`'s hold, so that a test file stopped between its `:mcp off` and
   * `:mcp on` does not leave agents off for the files after it. Not reachable from a page, the
   * control socket or an agent.
   */
  _clearHoldForTests() {
    heldOff = false;
    Services.obs.notifyObservers(null, MCP_CHANGED_TOPIC);
  },

  /** `:mcp on|off`'s pref and whether `:mcp off` holds agents off (setup-v2 behaviour 9). */
  get switchState() {
    const { pref, off } = switchState();
    return { pref, off };
  },

  /**
   * What `:mcp on`'s question remembers when it is asked, taken when the setup's agents step is
   * drawn: that step's `enter` on "on" is the consent a yes is (setup-v2 behaviour 28), and is
   * checked against it as the yes is (docs/security/12-agents-mcp.md M65).
   */
  consentTicket(): McpConsentTicket {
    return Object.freeze({ offs, agent: WorkspaceStore.agent?.id ?? null });
  },

  /**
   * Why a consent given on `ticket` may not turn agents on now, where `:mcp on`'s yes would be
   * refused too: no agent workspace, another one since, or an `:mcp off` since. Null when it may.
   */
  consentRefusal(ticket: McpConsentTicket): string | null {
    const agent = WorkspaceStore.agent;
    if (!agent) return "there is no agent workspace (containers off?)";
    if (ticket.agent !== agent.id) return `"${agent.name}" changed since this step was drawn`;
    // An `:mcp off` typed after the step was drawn (in another window, say) is the newer word.
    if (ticket.offs !== offs) return ":mcp off ran since this step was drawn";
    return null;
  },

  /**
   * The setup's agents step turned agents on (its `[mcp] enabled = true` written and read):
   * ends `:mcp off`'s hold, as `:mcp on`'s yes does, after the same checks. Refused here, after
   * the write (the workspace changed or went away meanwhile), it holds agents off as `:mcp off`
   * does, so that the file just written does not turn them on without a consent that counts.
   * @returns why not, or null once agents may connect
   */
  consentFromSetup(ticket: McpConsentTicket): string | null {
    const why = this.consentRefusal(ticket);
    if (why) {
      heldOff = true;
      Services.obs.notifyObservers(null, MCP_CHANGED_TOPIC);
      return why;
    }
    heldOff = false;
    // Always: the file's read already told the topic while the hold still stood.
    Services.obs.notifyObservers(null, MCP_CHANGED_TOPIC);
    return null;
  },

  /**
   * The agent workspace as the agents step shows it: missing (containers off), or one Vimma
   * did not make, with its tabs, as `:mcp on`'s question names it (decision 8).
   */
  setupAgent(): { missing?: boolean; adopted?: { name: string; tabs: number } | null } {
    const agent = WorkspaceStore.agent;
    if (!agent) return { missing: true };
    if (WorkspaceStore.agentIsOurs()) return { adopted: null };
    return { adopted: { name: agent.name, tabs: countTabs(agent.id) } };
  },

  /** The agent workspace's name, as questions and notices show it. */
  get workspaceName() {
    return WorkspaceStore.agent?.name ?? WorkspaceStore.agentName ?? "agent";
  },

  /** ctl/agent-sites.mts's task sites, handed in as it loads (ADR-026 decision 4). */
  useTaskSites(api: TaskSitesApi) {
    taskSites = api;
  },

  /** ctl/agent-commands.mts's list of each MCP agent's open tabs, for `:mcp`. */
  useAgentTabs(list: () => { who: string; ids: string[] }[]) {
    agentTabs = list;
  },

  /**
   * `:mcp sites`' rows (docs/specs/agent-browser-parity.md behaviour 14): each connected agent's
   * grant, the sites its task may use and the buttons `a` allowed, read now.
   */
  sitesItems(): AllowanceItem[] {
    const agents = lazy.AgentGate.allowanceList().map((a) => ({
      ...a,
      ...taskSites.of(a.conn),
      everyTask: (site: string) => taskSites.everyTask(a.conn, site),
    }));
    return sitesItems(agents, Date.now());
  },

  /**
   * Calls `changed` whenever the gate or a task's sites change (a grant made or ended, an agent
   * gone, a site answered or named), while
   * `:mcp sites` is open; returns what stops it.
   */
  watchSites(changed: () => void): () => void {
    const gate = lazy.AgentGate;
    const listener = () => changed();
    gate.addListener(listener);
    // A task's sites change outside the gate: a yes's site, a site named in a conversation,
    // and a new read of config.toml's `[mcp] sites` (P24).
    Services.obs.addObserver(listener, TASK_SITES_TOPIC);
    Services.obs.addObserver(listener, MCP_CHANGED_TOPIC);
    return () => {
      gate.removeListener(listener);
      Services.obs.removeObserver(listener, TASK_SITES_TOPIC);
      Services.obs.removeObserver(listener, MCP_CHANGED_TOPIC);
    };
  },

  /**
   * `:mcp notes`' rows (docs/specs/agent-site-notes.md behaviour 11), as last read; the command
   * reads the file before it opens the list.
   */
  notesItems() {
    return noteItems(AgentSiteNotes.rowsNow(), Date.now());
  },

  /** Calls `changed` whenever the notes change while `:mcp notes` is open; returns its stop. */
  watchNotes(changed: () => void): () => void {
    const listener = () => changed();
    Services.obs.addObserver(listener, SITE_NOTES_TOPIC);
    return () => Services.obs.removeObserver(listener, SITE_NOTES_TOPIC);
  },

  /** `d` on a row of `:mcp notes`: that site's notes go; returns what the notice says. */
  async endNotesRow(id: string): Promise<string> {
    const site = noteItemSite(id);
    if (!site) return "mcp: those notes were already removed";
    await AgentSiteNotes.remove(site);
    return `mcp: removed the notes of ${site}`;
  },

  /**
   * `d` on a row of `:mcp sites` (behaviour 14): ends that one allowance, and returns what the
   * notice says. A site ends whatever made it the task's: a yes to its address, its name in a
   * conversation, and the grant's `y`.
   * @param id  the row's id
   */
  endSitesRow(id: string): string {
    const row = sitesRow(id);
    if (!row) return "mcp: that allowance had already ended";
    const gate = lazy.AgentGate;
    const label = gate.allowanceList().find((a) => a.conn === row.conn)?.label;
    if (label === undefined) return "mcp: that agent is no longer connected";
    const name = clientName(label);
    let ended: boolean;
    if (row.what === "grant") ended = gate.endGrant(row.conn);
    // P24: config.toml lists it, and only the user's edit of the file takes it away; `ended`
    // says whether the file still lists it. The row stands for the site's other sources too (an
    // answer, a name, the grant's `y`), so those end here, which only takes away: once the file
    // no longer lists it, writing there asks, as the notice says.
    else if (row.what === "config") {
      gate.endAllowance(row.conn, siteKey(row.site));
      taskSites.end(row.conn, row.site);
      ended = taskSites.inConfig(row.site);
    } else if (row.what === "button") ended = gate.endAllowance(row.conn, row.key);
    else {
      // Both, not the first that held it: a site held twice must not stay by its other source.
      const byGrant = gate.endAllowance(row.conn, siteKey(row.site));
      const byUser = taskSites.end(row.conn, row.site);
      ended = byGrant || byUser;
    }
    return sitesEndText(row, name, ended);
  },

  /**
   * `:mcp [on|off|forget|revoke|log [<text>]|request|sites]`: returns the notice's text, or null
   * while a y/N question, the log, the request or the sites' list is open.
   * @param say  the notice, after the answer
   * @param showLog  opens `:mcp log`'s list (docs/specs/mcp-drive.md D14), with
   *   `:mcp log <text>`'s filter (docs/specs/agent-apis.md behaviour 62)
   * @param showRequest  opens the view of the waiting question's text
   *   (docs/specs/agent-export.md behaviour 7); it stays open only while `waits` holds
   * @param isPrivate  the command was typed in a private window
   * @param showSites  opens `:mcp sites`' list (docs/specs/agent-browser-parity.md behaviour 14)
   * @param showNotes  opens `:mcp notes`' list (docs/specs/agent-site-notes.md behaviour 11)
   */
  run(
    text: string | undefined,
    ask: (question: string, yes: () => void) => void,
    say: (text: string) => void,
    showLog?: (filter: LogFilter | null) => void,
    showRequest?: (view: { title: string; body: string }, waits: () => boolean) => boolean,
    isPrivate = false,
    showSites?: () => void,
    showNotes?: () => void,
  ): string | null {
    const command = parseMcpCommand(text);
    const agent = WorkspaceStore.agent;
    const name = this.workspaceName;
    switch (command.kind) {
      case "refuse":
        return command.text;
      case "status": {
        const gate = lazy.AgentGate;
        const activity = mcpActivity({
          connections: gate.connections.length,
          waiting: gate.waiting.length,
          grants: gate.grants(),
          now: Date.now(),
          // agent-apis behaviour 42: each standing write allowance with its count.
          allowances: gate.writeAllowances(),
          tabs: agentTabs(),
        });
        // Decision 29: full control's state too, since an agent could use it.
        return `${mcpStatus({ ...this.state, workspace: name })}${activity} · ${ControlHost.status()}`;
      }
      case "revoke": {
        const n = lazy.AgentGate.revoke();
        // agent-apis decision 36: every agent's tried API ends with its grants; a try the user
        // made with `:api add` stays.
        const tries = lazy.ApiHost.endAgentTries();
        return n || tries
          ? `mcp: ended ${n} agent grant${n === 1 ? "" : "s"}${triesEnded(tries)}`
          : "mcp: no agent grants to end";
      }
      case "forget":
        return forget(ask, say);
      case "request": {
        // Agent questions are shown and answered in a normal window only.
        if (isPrivate) return "mcp: agent requests are shown in a normal window";
        // The question asked now, whole, when it has a text a line cannot show (a save's file).
        // Its `what` is the gate's frozen copy (M62), what a yes acts on. The view lasts only
        // while that question waits, so a later question never sits behind its text.
        const head = lazy.AgentGate.waiting[0];
        if (!head) return "mcp: no agent question is waiting";
        const view = requestView(head);
        if (!view) return "mcp: the waiting question has no text to show";
        const waits = () => lazy.AgentGate.waiting.some((q) => q.id === head.id);
        if (!showRequest || !showRequest(view, waits)) {
          return "mcp request: leave full screen to see it";
        }
        return null;
      }
      case "notes": {
        // Behind its feature pref, nothing of it shows: the word is refused as any other.
        if (!AgentSiteNotes.on) return MCP_USAGE;
        if (command.clear) {
          ask(MCP_NOTES_CLEAR_QUESTION, () => {
            void AgentSiteNotes.clear().then(() => say("mcp: removed every site note"));
          });
          return null;
        }
        // Read first, so the list opens with the notes on disk.
        void AgentSiteNotes.rows().then((rows) => {
          if (showNotes) showNotes();
          else say(`mcp notes: ${rows.length} site${rows.length === 1 ? "" : "s"} with notes`);
        });
        return null;
      }
      case "sites": {
        if (showSites) {
          showSites();
          return null;
        }
        const n = lazy.AgentGate.allowanceList().length;
        return `mcp sites: ${n} agent${n === 1 ? "" : "s"} connected`;
      }
      case "log": {
        const filter = command.filter === undefined ? null : { text: command.filter };
        if (showLog) {
          showLog(filter);
          return null;
        }
        const n = lazy.AgentGate.log.filter((e) => !filter || logMatches(e, filter)).length;
        return `mcp log: ${n} agent call${n === 1 ? "" : "s"}`;
      }
      case "on":
      case "off": {
        const plan = planMcpSwitch(command.kind, switchState());
        if (plan.kind === "say") return plan.text;
        if (plan.kind === "off") {
          const was = this.state.enabled;
          heldOff = true;
          offs++;
          // The pref's observers hear the pref; the hold alone is told through the topic.
          if (plan.pref) Services.prefs.setBoolPref(MCP_ENABLED_PREF, false);
          else if (was) Services.obs.notifyObservers(null, MCP_CHANGED_TOPIC);
          return plan.text;
        }
        if (!agent) return "mcp: there is no agent workspace (containers off?)";
        // A workspace of yours that took the name: agents would read what is already in it.
        const adopted = WorkspaceStore.agentIsOurs() ? null : { tabs: countTabs(agent.id) };
        const asked = offs;
        ask(mcpOnQuestion(agent.name, adopted), () => {
          if (WorkspaceStore.agent?.id !== agent.id) {
            say(`mcp: "${agent.name}" changed since you were asked; MCP stays off`);
            return;
          }
          // An `:mcp off` typed after this question (in another window, say) is the newer word.
          if (offs !== asked) {
            say("mcp: :mcp off ran since you were asked; MCP stays off");
            return;
          }
          heldOff = false;
          // With `[mcp] enabled = true` the file turns agents on: the pref stays as it is.
          if (config?.enabled !== true) Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
          // Always: a pref that was already true (set under the hold) tells no observer.
          Services.obs.notifyObservers(null, MCP_CHANGED_TOPIC);
          // agent-one-question behaviour 1: in the mode `start` an agent asks once a task.
          const asks =
            McpHost.askMode === "start"
              ? "an agent asks you once, when its task starts"
              : "each request asks you first";
          say(`mcp on: agents may ask to use "${agent.name}"; ${asks}`);
        });
        return null;
      }
    }
  },
};

// The notices of a keep and of `:api set <name> write on` say what `[mcp] ask` does to a write.
ApiHooks.useAskMode(() => McpHost.askMode);

/** What `:mcp on|off` and `state` decide from: the pref, the file, and `:mcp off`'s hold. */
function switchState() {
  return {
    pref: Services.prefs.getBoolPref(MCP_ENABLED_PREF, false),
    ...(config?.enabled === undefined ? {} : { config: config.enabled }),
    off: heldOff,
  };
}

/**
 * `:mcp forget` (decision 8): after a yes, the agent workspace's cookies and site data go; the
 * workspace and its tabs stay.
 */
function forget(
  ask: (question: string, yes: () => void) => void,
  say: (text: string) => void,
): string | null {
  const agent = WorkspaceStore.agent;
  if (!agent) return "mcp: there is no agent workspace (containers off?)";
  const asked = { id: agent.id, userContextId: agent.userContextId };
  ask(MCP_FORGET_QUESTION, () => {
    try {
      WorkspaceStore.forgetAgent({ confirmed: true, asked });
      // docs/specs/agent-site-notes.md behaviour 10: the notes go with the site data.
      void AgentSiteNotes.clear();
      say(`mcp: deleted the cookies and site data of "${agent.name}"; it stays, logged out`);
    } catch (e) {
      say(`mcp forget: ${reason(e)}`);
    }
  });
  return null;
}

/**
 * The agent workspace's open tabs, in every browser window, its conversations' included
 * (docs/specs/agent-chat-v2.md V22).
 * @param id  the agent workspace's
 */
function countTabs(id: string) {
  let n = 0;
  for (const w of Services.wm.getEnumerator("navigator:browser")) {
    const tabs = (w.gBrowser?.tabs ?? []) as { userContextId: number; closing?: boolean }[];
    n += tabs.filter(
      (t) => !t.closing && WorkspaceStore.workspaceOfContainer(t.userContextId)?.id === id,
    ).length;
  }
  return n;
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The workspace definitions of the app (spec m3-workspaces, sub-spec 1): one per app, shared by
 * every window. Loads and saves `<profile>/vimma-workspaces.json` (JSONFile: debounced, atomic,
 * with a backup and a shutdown flush), reconciles it with `[workspaces]` and with Firefox's
 * containers, and owns the container lifecycle: create, adopt, update, and remove only through
 * an explicit, confirmed delete (decision 7). The pure part is core's workspacedefs.mjs.
 * It also owns the temporary containers (docs/specs/temporary-containers.md): it creates them,
 * records them in the same file, deletes each when its last tab is gone, and deletes what a
 * crash left at the next start; core's tempcontainers.mjs holds their rules.
 * And the agent conversations' containers (docs/specs/agent-chat-v2.md Behaviours 36-41): one
 * for each conversation of the built-in agent, inside the agent workspace, found by its name,
 * which core's agent-owners.mjs makes from the conversation's stored id.
 */

import {
  addRuntimeWorkspace,
  canWriteDefinitions,
  emptyDefinitions,
  lostContainersAlert,
  newWorkspaceLooks,
  planContainers,
  readDefinitions,
  reconcileDefinitions,
  removeWorkspaceDefinition,
  renameWorkspaceDefinition,
  setLastActive,
  userWorkspace,
  withBookmarksFolder,
  withContainer,
} from "../core/workspacedefs.mjs";
import {
  TEMPORARY_LOOKS,
  canRemoveTemporary,
  planTemporaryCleanup,
  readTemporaryRecords,
  temporaryName,
  temporaryWorkspaceOf,
  withTemporary,
  withoutTemporary,
} from "../core/tempcontainers.mjs";
import {
  conversationContainerName,
  conversationOfContainer,
  planConversationCleanup,
} from "../core/agent-owners.mjs";

/** @import { Definitions, WorkspaceDefinition } from "../core/workspacedefs.mjs" */
/** @import { RecordedTemporary, TemporaryRecord } from "../core/tempcontainers.mjs" */
/** @import { Workspace } from "../core/config.mjs" */

/**
 * @typedef {"BrowserWindowTracker" | "ContextualIdentityService" | "JSONFile"
 *   | "PrivateBrowsingUtils" | "WorkspaceRouter"} LazyName
 */
// System modules have no timer globals.
const { clearTimeout, setTimeout } = ChromeUtils.importESModule(
  "resource://gre/modules/Timer.sys.mjs",
);

const lazy = /** @type {Lazy<LazyName>} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  ContextualIdentityService:
    "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
  JSONFile: "resource://gre/modules/JSONFile.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  WorkspaceRouter: "chrome://browser/content/vimma/workspaces/WorkspaceRouter.sys.mjs",
});

export const DEFINITIONS_FILE = "vimma-workspaces.json";
/** Observer topic: the definitions changed (subject null, data a JSON list of workspace ids). */
export const CHANGED_TOPIC = "vimma-workspaces-changed";
const CONTAINERS_PREF = "privacy.userContext.enabled";
/** The status bar's persistent error while containers are off at startup. */
export const CONTAINERS_OFF_ALERT =
  "workspaces off: containers are disabled (set privacy.userContext.enabled to true, restart)";
const DELETED_TOPIC = "contextual-identity-deleted";
/** A content process's browser is gone (subject: its nsIRemoteTab): it writes no more site data. */
const BROWSER_DESTROYED_TOPIC = "ipc:browser-destroyed";
/**
 * SessionStore has a closed tab's last session update (subject: its `<browser>`) and has listed
 * the tab as closed if the update makes it worth listing (SessionStore's
 * #onFinalTabStateUpdateComplete). The update waits for the content process's flush reply and a
 * round trip to the background thread for the tab's session storage
 * (SessionStoreParent::FlushAllSessionStoreChildren,
 * CanonicalBrowsingContext::UpdateSessionStoreSessionStorage), so it can come after
 * ipc:browser-destroyed.
 */
const SESSION_FLUSHED_TOPIC = "sessionstore-browser-shutdown-flush";
/**
 * A tab's content process crashed (subject: its nsFrameLoader, whose ownerElement is the
 * `<browser>`). A browser that crashes before its frame loader is torn down gets no last session
 * update (nsFrameLoader::RequestFinalTabStateFlush finds no window global), and SessionStore
 * ignores a crashed browser's updates (its #crashedBrowsers).
 */
const FRAMELOADER_CRASHED_TOPIC = "oop-frameloader-crashed";
/**
 * A window closed (subject: the window), its tabs with it: they fire no TabClose. SessionStore
 * records the closed window at this point and again once its tabs' last session updates came.
 */
const WINDOW_CLOSED_TOPIC = "domwindowclosed";
/**
 * How long a deletion waits for a closing tab's last session update once its content browser is
 * gone. The update comes within milliseconds; the limit is for a browser that never gets one
 * (nsFrameLoader::RequestFinalTabStateFlush sends nothing for a replaced browsing context), so a
 * deletion is not held for good once the browser is gone: a workspace's container is deleted
 * with nothing left to delete it later. An update later than the limit lists the tab again.
 */
const SESSION_UPDATE_LIMIT_MS = 5000;

/**
 * Whether an extension opened this tab or window: `tabs.create` and `windows.create` pass the
 * extension's principal, or for its own pages a moz-extension: one, as the triggering principal
 * (browser/components/extensions/parent/ext-tabs.js, ext-windows.js). Such an open with no
 * `cookieStoreId` stays in no container, as in Firefox: an extension's sign-in page must share
 * the cookies its background's requests carry, and a workspace's container would hide them
 * (#1221). A page cannot ask for this: what a page opens carries its origin attributes (even an
 * extension page a web page frames, whose principal has an add-on policy), so its container is
 * set before Vimma's default is asked.
 * An about: URL from `tabs.create`, and `windows.create` with no URL (the start page), get a
 * content principal of that page instead (setContentTriggeringPrincipal), so they take the
 * workspace's container as ctrl+t and ctrl+n do; `tabs.create` with no URL is told apart by its
 * URL (defaultUserContextId). Only a page's principal, never what loads in the tab later, picks
 * the container.
 * @param {unknown} principal
 */
function openedByExtension(principal) {
  try {
    return principal instanceof Ci.nsIPrincipal && !!principal.addonPolicy;
  } catch {
    return false;
  }
}

/**
 * The container of the last workspace used that is not the agent's, so a start routes its first
 * tab without reading the file (never the agent's: docs/specs/vimma-mcp.md, decision 42).
 */
const STARTUP_PREF = "vimma.workspaces.startupUserContextId";
/** The agent workspace's container at the last save, so a start can trust STARTUP_PREF. */
const STARTUP_AGENT_PREF = "vimma.workspaces.startupAgentUserContextId";
/**
 * The id of the agent workspace Vimma made (docs/specs/vimma-mcp.md, decision 8): one of that
 * name with another id is the user's own, adopted, and `:mcp on` warns about it.
 */
export const AGENT_ID_PREF = "vimma.mcp.agentWorkspaceId";
/** `[mcp] workspace`'s default. */
export const DEFAULT_AGENT_WORKSPACE = "agent";

/** @param {string} code @param {string} message */
const storeError = (code, message) => Object.assign(new Error(message), { code });

/** @returns {string} */
const mintId = () => `ws-${Services.uuid.generateUUID().toString().slice(1, -1)}`;

export class WorkspaceStoreImpl {
  /** @type {Definitions} */
  definitions = emptyDefinitions();
  /** A newer vimma wrote the file: nothing is written, created or removed this session. */
  readOnly = false;
  /** Containers are off (`privacy.userContext.enabled`): no workspaces, upstream behaviour. */
  disabled = false;
  /** Names of workspaces whose container was gone or reused at startup and got a new one. */
  /** @type {string[]} */
  lostContainers = [];

  /** The status bar's persistent error, or null: containers off at startup. */
  get alert() {
    return this.disabled ? CONTAINERS_OFF_ALERT : null;
  }

  /** Every persistent status-bar error: containers off, then containers lost at startup. */
  get alerts() {
    const lost = lostContainersAlert(this.lostContainers);
    return [this.alert, lost].filter((a) => a !== null);
  }

  #path;
  #config;
  #enabled;
  /** @type {string | null} */
  #cachePref;
  /** @type {string | null} */
  #agentCachePref;
  #watch;
  #watching = false;
  /** @type {JSONFileInstance | null} */
  #file = null;
  /** @type {Promise<void> | null} */
  #ready = null;
  /** Active workspace id per window (WindowWorkspaces sets it, sub-spec 2b). */
  /** @type {WeakMap<Window, string>} */
  #active = new WeakMap();
  /** `[mcp] workspace`: the agent workspace's name, or null (a test's store has none). */
  /** @type {string | null} */
  #agent;
  /** The last workspace a window switched to that is not the agent's, this session. */
  /** @type {string | null} */
  #lastUser = null;
  /** Where the store records the id of an agent workspace it made, or null. */
  /** @type {string | null} */
  #agentPref;
  /** The temporary containers open this session (docs/specs/temporary-containers.md). */
  /** @type {readonly TemporaryRecord[]} */
  #temporary = [];
  /**
   * Recorded containers the startup cleanup deleted this session, conversations' containers
   * deleted (agent-chat-v2 V26) and deleted workspaces' containers: a tab session restore (or
   * undo-close-tab during a deletion) brings back in one is closed
   * (WindowWorkspaces), since its container is gone (decision 18).
   * @type {Set<number>}
   */
  #purged = new Set();
  /** Deleted containers whose restored tabs closed since: their data is deleted once more. */
  /** @type {Set<number>} */
  #purgedClosed = new Set();
  /**
   * What each container of closing tabs waits for before it is deleted (a temporary one, a
   * deleted one's restored tabs, a workspace's or a conversation's being deleted): each tab's
   * content browser to be gone (its remote tab id, until ipc:browser-destroyed) and SessionStore
   * to have its last session update (its `<browser>`, until sessionstore-browser-shutdown-flush,
   * a crash that leaves none, or SESSION_UPDATE_LIMIT_MS after the browser is gone). The deletion
   * makes SessionStore forget the container's closed tabs and windows; an update after it would
   * list the tab, or the window it closed with, as closed again.
   * @type {Map<number, Set<number | Element>>}
   */
  #closing = new Map();
  /** The `<browser>` of each closing tab's remote tab id (#closing). */
  /** @type {Map<number, Element>} */
  #remotes = new Map();
  /** Deletions waiting for #closing to clear their container (#closeContainerTabs). */
  /** @type {Map<number, (() => void)[]>} */
  #settled = new Map();
  /** The SESSION_UPDATE_LIMIT_MS timer of each gone browser still waited for. */
  /** @type {Map<Element, ReturnType<typeof setTimeout>>} */
  #limits = new Map();
  #sessionUpdateLimitMs;
  #watchingBrowsers = false;

  /**
   * @param {{ path?: string, config?: readonly Workspace[],
   *   enabled?: () => boolean, saveDelayMs?: number, cachePref?: string | null,
   *   watch?: boolean, agent?: string | null, agentPref?: string | null,
   *   agentCachePref?: string | null, sessionUpdateLimitMs?: number }} [options]
   *   `config` is the resolved `[workspaces]` (core `mergeWithDefaults(...).workspaces`);
   *   ConfigHost passes it once it reads `config.toml`. `enabled` reads the containers pref.
   *   `cachePref` (the app's store only) caches, for the next start, the container of the last
   *   workspace used that is not the agent's; `agentCachePref` the agent workspace's.
   *   `watch` (the app's store only) replaces a workspace's container deleted outside Vimma.
   *   `agent` is the agent workspace's name (`[mcp] workspace`), ensured at every reconcile
   *   (docs/specs/vimma-mcp.md, decision 8); null for none. `agentPref` records the id of one
   *   the store made. `sessionUpdateLimitMs` replaces SESSION_UPDATE_LIMIT_MS (a test's store).
   */
  constructor({
    path = PathUtils.join(PathUtils.profileDir, DEFINITIONS_FILE),
    config = [],
    enabled = () => Services.prefs.getBoolPref(CONTAINERS_PREF, true),
    saveDelayMs,
    cachePref = null,
    agentCachePref = null,
    watch = false,
    agent = null,
    agentPref = null,
    sessionUpdateLimitMs = SESSION_UPDATE_LIMIT_MS,
  } = {}) {
    this.#sessionUpdateLimitMs = sessionUpdateLimitMs;
    this.#agent = agent;
    this.#agentPref = agentPref;
    this.#cachePref = cachePref;
    this.#agentCachePref = agentCachePref;
    this.#watch = watch;
    this.#path = path;
    this.#config = config;
    this.#enabled = enabled;
    this.saveDelayMs = saveDelayMs;
  }

  get path() {
    return this.#path;
  }

  /** Loads, reconciles and checks containers, once; later calls return the same promise. */
  init() {
    this.#ready ??= this.#init();
    return this.#ready;
  }

  async #init() {
    if (!this.#enabled()) {
      this.disabled = true;
      return;
    }
    const file = this.#open();
    await file.load();
    this.definitions = await this.#parse(file.data);
    const { definitions, changed, agentCreated } = reconcileDefinitions(
      this.definitions,
      this.#config,
      mintId,
      { agent: this.#agent },
    );
    // Read-only: keep what was read (lenient) plus config, in memory only, with no containers.
    this.definitions = definitions;
    if (this.readOnly) return;
    this.#recordAgent(agentCreated);
    const containersChanged = this.#checkContainers();
    const hadTemporary = this.cleanTemporary(readTemporaryRecords(file.data));
    if (changed || containersChanged || hadTemporary) this.#save();
    if (this.#watch && !this.#watching) {
      Services.obs.addObserver(this.#onDeleted, DELETED_TOPIC);
      this.#watching = true;
    }
  }

  /**
   * A container deleted outside Vimma (Settings → Containers, which closes its tabs first; an
   * extension's `contextualIdentities.remove`, which leaves them open in the deleted container):
   * if it was a workspace's, the workspace stays and gets a new, empty container at once, so its
   * new tabs never fall back to container 0. Vimma's own deleteWorkspace drops the definition
   * before it removes the container, so it never comes here.
   * @param {unknown} subject  a ContextualIdentityNotification
   */
  #onDeleted = (subject) => {
    if (this.disabled || this.readOnly || !this.#enabled()) return;
    const identity = /** @type {ContextualIdentityNotification | null} */ (subject);
    const ucid = identity?.wrappedJSObject?.userContextId;
    const w = ucid ? this.definitions.workspaces.find((d) => d.userContextId === ucid) : null;
    if (!w) return;
    this.#createContainer(w);
    this.#save();
    this.#notify([w.id]);
  };

  #open() {
    this.#file ??= new lazy.JSONFile({
      path: this.#path,
      backupTo: `${this.#path}.bak`,
      saveDelayMs: this.saveDelayMs,
      // A second guard: never replace a file a newer vimma wrote meanwhile.
      beforeSave: async () => {
        const text = await IOUtils.readUTF8(this.#path).catch(() => null);
        if (!canWriteDefinitions(text)) {
          throw storeError("read-only", `${this.#path} was written by a newer vimma`);
        }
      },
    });
    return this.#file;
  }

  /**
   * @param {unknown} raw JSONFile's data: `{}` for a missing file
   * @returns {Promise<Definitions>}
   */
  async #parse(raw) {
    if (raw && typeof raw === "object" && Object.keys(raw).length === 0) {
      return emptyDefinitions();
    }
    if (!canWriteDefinitions(raw)) {
      this.readOnly = true;
      console.warn(`vimma: ${this.#path} is from a newer vimma; workspaces are read-only`);
      try {
        return readDefinitions({ .../** @type {Record<string, unknown>} */ (raw), schema: 1 });
      } catch {
        return emptyDefinitions();
      }
    }
    try {
      return readDefinitions(raw);
    } catch (e) {
      // Valid JSON, invalid definitions: keep it aside rather than silently emptying it (Zen
      // #12460). JSONFile itself moves unparsable files to `.corrupt` and restores the backup.
      const aside = `${this.#path}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
      console.error(`vimma: ${this.#path} is invalid, moved to ${aside}:`, e);
      await IOUtils.copy(this.#path, aside).catch(console.error);
      return emptyDefinitions();
    }
  }

  /** The startup container check. @returns {boolean} whether the definitions changed */
  #checkContainers() {
    const CIS = lazy.ContextualIdentityService;
    const plan = planContainers(this.definitions, CIS.getPublicIdentities());
    const before = this.definitions;
    for (const id of plan.create) {
      const w = this.#def(id);
      if (w.userContextId !== null) this.lostContainers.push(w.name);
      this.#createContainer(w);
    }
    for (const id of plan.update) {
      const w = this.#def(id);
      // An update is planned only for a container it adopted, which has an id.
      if (w.userContextId !== null) CIS.update(w.userContextId, w.name, w.icon, w.color);
    }
    return this.definitions !== before;
  }

  /** @param {WorkspaceDefinition} w */
  #createContainer(w) {
    const identity = lazy.ContextualIdentityService.create(w.name, w.icon, w.color);
    this.definitions = withContainer(this.definitions, w.id, identity.userContextId);
    return identity.userContextId;
  }

  /** @param {string} id */
  #def(id) {
    return /** @type {WorkspaceDefinition} */ (
      this.definitions.workspaces.find((w) => w.id === id)
    );
  }

  #save() {
    if (this.readOnly || this.disabled) return;
    const file = this.#open();
    // Only the id and the name: what the next start needs to delete it (decision 5).
    const temporary = this.#temporary.map(({ userContextId, name }) => ({ userContextId, name }));
    file.data = temporary.length ? { ...this.definitions, temporary } : this.definitions;
    file.saveSoon();
    if (this.#cachePref) {
      Services.prefs.setIntPref(this.#cachePref, this.#userWorkspace()?.userContextId ?? 0);
      if (this.#agentCachePref) {
        Services.prefs.setIntPref(this.#agentCachePref, this.agent?.userContextId ?? 0);
      }
    }
  }

  /** @param {string | null} id  the agent workspace the reconcile made, if it made one */
  #recordAgent(id) {
    if (id && this.#agentPref) Services.prefs.setStringPref(this.#agentPref, id);
  }

  /** `[mcp] workspace`, the agent workspace's name, or null. */
  get agentName() {
    return this.#agent;
  }

  /** The agent workspace's definition, or null (none, or containers off). */
  get agent() {
    if (!this.#agent || this.disabled) return null;
    return this.definitions.workspaces.find((w) => w.name === this.#agent) ?? null;
  }

  /**
   * Whether the agent workspace is one the store made (its id is the one recorded), rather than
   * a workspace of yours of that name it adopted (vimma-mcp decision 8).
   */
  agentIsOurs() {
    const w = this.agent;
    if (!w || !this.#agentPref) return false;
    return Services.prefs.getStringPref(this.#agentPref, "") === w.id;
  }

  /** @param {string[]} ids */
  #notify(ids) {
    Services.obs.notifyObservers(null, CHANGED_TOPIC, JSON.stringify(ids));
  }

  #writable() {
    if (this.disabled) throw storeError("disabled", "workspaces are disabled (containers are off)");
    if (this.readOnly) {
      throw storeError("read-only", "workspaces are read-only (a newer vimma wrote them)");
    }
  }

  /**
   * Creates a runtime workspace with its own new container (decision 1).
   * @param {{ name: string, color: string, icon: string, home?: string }} w
   * @returns {WorkspaceDefinition}
   */
  addWorkspace(w) {
    this.#writable();
    const id = mintId();
    // Validates first, so a bad name never leaves a stray container behind.
    this.definitions = addRuntimeWorkspace(this.definitions, { ...w, id }, { agent: this.#agent });
    this.#createContainer(this.#def(id));
    this.#save();
    this.#notify([id]);
    return this.#def(id);
  }

  /**
   * Deletes a runtime workspace and its container, which deletes the container's cookies and
   * site data (decision 7). Only with `confirmed: true`, which the caller passes after the user
   * answered yes (the prompt is sub-spec 4a). Closes the container's tabs first. A container whose
   * name is no longer the workspace's (reused after a reset) is not ours and is left alone.
   * @param {string} id
   * @param {{ confirmed?: boolean }} [options]
   */
  async deleteWorkspace(id, { confirmed = false } = {}) {
    if (confirmed !== true) {
      throw storeError("not-confirmed", "deleting a workspace needs the user's confirmation");
    }
    this.#writable();
    const { definitions, removed } = removeWorkspaceDefinition(this.definitions, id, {
      agent: this.#agent,
    });
    const CIS = lazy.ContextualIdentityService;
    const ucid = removed.userContextId;
    // Never 0: closeContainerTabs(0) closes every container tab in every window.
    const ours =
      ucid !== null && ucid > 0 && CIS.getPublicIdentityFromId(ucid)?.name === removed.name;
    this.definitions = definitions;
    this.#save();
    if (ours) {
      await this.#closeContainerTabs(ucid);
      // A tab reopened in it during the wait (undo-close-tab, a page's pop-up) is closed by its
      // window once the container is gone, and its data deleted once more, as for a
      // conversation's container below.
      this.#purged.add(ucid);
      CIS.remove(ucid);
    }
    this.#notify([id]);
    // `cleared: false`: the container was not recognisably ours (renamed in Settings, or reused
    // after a reset), so its tabs and site data were kept; the caller says so.
    return { cleared: ours };
  }

  /**
   * `prefix+shift+n` / `:wsnew name` (sub-spec 4a): a runtime workspace in the first colour no
   * workspace uses.
   * @param {string} name
   * @returns {WorkspaceDefinition}
   */
  newWorkspace(name) {
    return this.addWorkspace({ name, ...newWorkspaceLooks(this.definitions) });
  }

  /**
   * Renames a runtime workspace and its container (whose name must stay the workspace's: the
   * startup check adopts a container by id and name). Throws `config-workspace` for a config
   * one, `bad-name`, `duplicate-name`.
   * @param {string} id
   * @param {string} name
   */
  renameWorkspace(id, name) {
    this.#writable();
    const before = this.definitions;
    this.definitions = renameWorkspaceDefinition(before, id, name, { agent: this.#agent });
    if (this.definitions === before) return;
    const w = this.#def(id);
    const CIS = lazy.ContextualIdentityService;
    const old = before.workspaces.find((d) => d.id === id);
    const ucid = w.userContextId;
    if (ucid !== null && CIS.getPublicIdentityFromId(ucid)?.name === old?.name) {
      CIS.update(ucid, w.name, w.icon, w.color);
    }
    this.#save();
    this.#notify([id]);
  }

  /**
   * Links workspace `id` to its folder in the Bookmarks Toolbar (a Places guid; null unlinks),
   * docs/specs/bookmarks.md decision 11. Saved with the definitions; nothing to tell windows.
   * @param {string} id
   * @param {string | null} guid
   */
  setBookmarksFolder(id, guid) {
    this.#writable();
    const next = withBookmarksFolder(this.definitions, id, guid);
    if (next === this.definitions) return;
    this.definitions = next;
    this.#save();
  }

  /**
   * Closes a workspace after the user answered yes (decision 7): a runtime one is deleted with its
   * container and site data (deleteWorkspace); a config one only loses its tabs, in every
   * window, and stays with its container. The last workspace stays (`last-workspace`).
   * `asked` is the workspace as the question described it: the answer stands only for that,
   * so a config reload in between (which can make a config workspace runtime, and its close a
   * data deletion) or a rename refuses with `changed` and closes nothing.
   * @param {string} id
   * @param {{ confirmed?: boolean,
   *   asked?: Pick<WorkspaceDefinition, "source" | "name" | "userContextId"> }} [options]
   * @returns {Promise<{ cleared: boolean }>} whether its site data was deleted
   */
  async closeWorkspace(id, { confirmed = false, asked } = {}) {
    if (confirmed !== true) {
      throw storeError("not-confirmed", "closing a workspace needs the user's confirmation");
    }
    const w = this.definitions.workspaces.find((d) => d.id === id);
    if (
      asked &&
      (!w ||
        w.source !== asked.source ||
        w.name !== asked.name ||
        w.userContextId !== asked.userContextId)
    ) {
      throw storeError(
        "changed",
        `"${asked.name}" changed since you were asked (config.toml reloaded?); nothing was closed`,
      );
    }
    // The agent workspace is only emptied, as a config one (docs/specs/vimma-mcp.md, decision 8).
    const agent = !!w && w.name === this.#agent;
    if (w?.source !== "config" && !agent) return this.deleteWorkspace(id, { confirmed });
    const others = this.definitions.workspaces.filter((d) => d.name !== this.#agent);
    if (!agent && others.length === 1) {
      throw storeError("last-workspace", "cannot close the last workspace");
    }
    // Never 0: that would close every container tab in every window. Emptying the agent
    // workspace closes its conversations' tabs too, whose containers and logins stay with the
    // conversations (docs/specs/agent-chat-v2.md V22).
    const ucid = /** @type {WorkspaceDefinition} */ (w).userContextId;
    const ucids = [ucid, ...(agent ? this.conversationContainers() : [])];
    for (const c of ucids) {
      if (c !== null && c > 0) await lazy.ContextualIdentityService.closeContainerTabs(c);
    }
    return { cleared: false };
  }

  /**
   * `:mcp forget` after the user answered yes (docs/specs/vimma-mcp.md, decision 8): deletes the
   * agent workspace's cookies and site data, as deleting a runtime workspace's container does
   * (ContextualIdentityService.remove), and keeps the workspace and its container. The yes
   * stands for the workspace and container asked about (`asked`), else `changed`.
   * @param {{ confirmed?: boolean, asked?: { id: string, userContextId: number | null } }} [options]
   */
  forgetAgent({ confirmed = false, asked } = {}) {
    if (confirmed !== true) {
      throw storeError("not-confirmed", "forgetting needs the user's confirmation");
    }
    this.#writable();
    const w = this.agent;
    if (!w) throw storeError("no-agent", "there is no agent workspace");
    if (asked && (asked.id !== w.id || asked.userContextId !== w.userContextId)) {
      throw storeError("changed", `"${w.name}" changed since you were asked; nothing was deleted`);
    }
    // And every conversation's container (docs/specs/agent-chat-v2.md Behaviour 40), whose
    // containers stay, as the agent workspace's does.
    const ucids = [w.userContextId, ...this.conversationContainers()];
    for (const ucid of ucids) {
      // Never 0: that pattern would be the default container's data, not the agent's.
      if (ucid === null || ucid <= 0) continue;
      Services.clearData.deleteDataFromOriginAttributesPattern({
        userContextId: ucid,
      });
    }
  }

  /**
   * The config's `[workspaces]` changed (ConfigHost, m5-config-load): reconciles the definitions
   * with it as init does (a workspace gone from the file becomes runtime; nothing is removed),
   * gives new ones a container, saves and tells the windows. `agent` is `[mcp] workspace`: a new
   * name makes that workspace the agent's, and the old one an ordinary one (vimma-mcp 8).
   * @param {readonly Workspace[]} config  core `mergeWithDefaults(...).workspaces`
   * @param {{ agent?: string | null }} [options]  left out: the agent name stays
   */
  async setConfig(config, { agent } = {}) {
    this.#config = config;
    if (agent !== undefined) this.#agent = agent;
    if (!this.#ready) return; // init() reads it
    await this.#ready;
    if (this.disabled || this.readOnly) return;
    const before = this.definitions;
    const { definitions, changed, agentCreated } = reconcileDefinitions(
      before,
      this.#config,
      mintId,
      { agent: this.#agent },
    );
    this.definitions = definitions;
    this.#recordAgent(agentCreated);
    this.#retireRecordedAgent();
    const containersChanged = this.#checkContainers();
    if (!changed && !containersChanged) return;
    this.#save();
    this.#notify(this.definitions.workspaces.map((w) => w.id));
  }

  /**
   * config.toml has named the agent workspace: one Vimma made earlier under another name is an
   * ordinary workspace again (vimma-mcp decision 8), so its recorded id stops counting.
   */
  #retireRecordedAgent() {
    if (!this.#agentPref) return;
    const made = Services.prefs.getStringPref(this.#agentPref, "");
    const named = this.agent;
    if (made && named && made !== named.id) Services.prefs.clearUserPref(this.#agentPref);
  }

  /**
   * Records the workspace a window switched to; it becomes `lastActive` for the next start.
   * @param {Window | null} win
   * @param {string} id
   */
  setActive(win, id) {
    if (win) this.#active.set(win, id);
    if (!this.#agentIds().has(id)) this.#lastUser = id;
    const next = setLastActive(this.definitions, id);
    if (next !== this.definitions) {
      this.definitions = next;
      this.#save();
    }
  }

  /**
   * The container a tab or window opened without one takes (decision 3): the window's active
   * workspace's, else the most recent browser window's, else `lastActive`'s. Null for private
   * windows and popups, and when workspaces are disabled, so upstream behaviour stays there.
   * Before init has loaded the file it reads it synchronously (as ContextualIdentityService does).
   * `fromExternal` (addTab's flag: the command line's URLs) gives nonAgentUserContextId's. A tab
   * an extension opens (`triggeringPrincipal` is its own) gets null: no container, as in Firefox.
   * Except the new tab page (`tabs.create` with no URL): Firefox gives about:newtab its own
   * principal, but Vimma's is a chrome: page, which keeps the extension's, so it is told apart
   * by its `url` and takes the workspace's container, as ctrl+t's does.
   * @param {Window | null} win
   * @param {{ fromExternal?: boolean, triggeringPrincipal?: nsIPrincipal | null, url?: string }}
   *   [options]
   * @returns {number | null}
   */
  defaultUserContextId(win, { fromExternal = false, triggeringPrincipal = null, url } = {}) {
    const newTabPage =
      url !== undefined && url === /** @type {BrowserWindow | null} */ (win)?.BROWSER_NEW_TAB_URL;
    if (openedByExtension(triggeringPrincipal) && !newTabPage) return null;
    if (fromExternal) return this.nonAgentUserContextId(win);
    if (this.disabled || !this.#enabled()) return null;
    if (win && (lazy.PrivateBrowsingUtils.isWindowPrivate(win) || win.toolbar?.visible === false)) {
      return null;
    }
    const top = lazy.BrowserWindowTracker.getTopWindow({ private: false });
    const active = (win && this.#active.get(win)) ?? (top && this.#active.get(top));
    // Also while init() is still loading: a window's first tab at startup is set up before it
    // ends. The container cached at the last save spares the synchronous read.
    if (!this.#file?.dataReady) {
      const cached = this.#cachePref ? Services.prefs.getIntPref(this.#cachePref, 0) : 0;
      if (!active && cached > 0) return cached;
      this.#readSync();
    }
    const id = active ?? this.definitions.lastActive;
    return this.definitions.workspaces.find((w) => w.id === id)?.userContextId ?? null;
  }

  /**
   * The container a tab you did not open inside the agent workspace takes (docs/specs/vimma-mcp.md,
   * decision 42): a link from another app, a URL from the control socket, a new window's first
   * tab. defaultUserContextId's, unless that is the agent workspace's: then the last workspace
   * used that is not the agent's, else the first one. Never the agent's, whose pages agents read:
   * a login link landing there would hand them the session. Null where defaultUserContextId is;
   * 0 (no container) when no workspace but the agent's has one.
   * @param {Window | null} win
   * @returns {number | null}
   */
  nonAgentUserContextId(win) {
    const id = this.defaultUserContextId(win);
    if (id === null) return null;
    if (!this.#file?.dataReady) {
      // A start: the cache is trusted only once a save has recorded the agent's container too.
      const agentCached = this.#agentCachePref
        ? Services.prefs.getIntPref(this.#agentCachePref, -1)
        : -1;
      if (agentCached >= 0 && id !== agentCached) return id;
      this.#readSync();
    }
    if (!this.isAgentContainer(id)) return id;
    // No other workspace has a container: no container (0), never the agent's.
    return this.#userWorkspace()?.userContextId ?? 0;
  }

  /**
   * Whether `userContextId` is the agent workspace's container (any of #agentIds'), or one of
   * its conversations' containers (docs/specs/agent-chat-v2.md V22): the places that keep
   * agent pages apart (pop-ups, permissions, downloads, outside opens) treat them all alike.
   * @param {number | null | undefined} userContextId
   */
  isAgentContainer(userContextId) {
    if (!userContextId) return false;
    this.ensureLoaded();
    const owner = this.definitions.workspaces.find((w) => w.userContextId === userContextId);
    if (owner) return this.#agentIds().has(owner.id);
    return this.isConversationContainer(userContextId);
  }

  /**
   * The stored id of the conversation whose container `userContextId` is (agent-chat-v2 V22),
   * or null: a container that still has the name Vimma gave it and that no workspace owns. Read
   * from the live identity each time, so a container renamed or deleted outside Vimma is no
   * conversation's from then on.
   * @param {number | string | null | undefined} userContextId
   * @returns {string | null}
   */
  conversationOf(userContextId) {
    const id = Number(userContextId);
    if (!Number.isInteger(id) || id <= 0 || this.disabled) return null;
    if (this.definitions.workspaces.some((w) => w.userContextId === id)) return null;
    let identity;
    try {
      identity = lazy.ContextualIdentityService.getPublicIdentityFromId(id);
    } catch {
      return null;
    }
    return conversationOfContainer(identity?.name);
  }

  /**
   * Whether `userContextId` is a conversation's container (agent-chat-v2 V22).
   * @param {number | string | null | undefined} userContextId
   */
  isConversationContainer(userContextId) {
    return this.conversationOf(userContextId) !== null;
  }

  /**
   * The workspace a conversation's container belongs to: the agent workspace's id, or undefined
   * for any other container (WindowWorkspaces puts its tabs there, not among the foreign ones).
   * @param {number} userContextId
   * @returns {string | undefined}
   */
  conversationWorkspace(userContextId) {
    if (!this.isConversationContainer(userContextId)) return undefined;
    return this.agent?.id;
  }

  /**
   * The definition of the workspace whose tabs container `userContextId` holds: the workspace
   * that owns it, or the agent workspace for a conversation's container (agent-chat-v2 V22);
   * undefined for any other container, 0 included.
   * @param {number | null | undefined} userContextId
   * @returns {WorkspaceDefinition | undefined}
   */
  workspaceOfContainer(userContextId) {
    if (!userContextId) return undefined;
    const owner = this.definitions.workspaces.find((w) => w.userContextId === userContextId);
    if (owner) return owner;
    return this.isConversationContainer(userContextId) ? (this.agent ?? undefined) : undefined;
  }

  /**
   * The container of the conversation with stored id `uid`, or null before its first tab.
   * @param {string} uid
   * @returns {number | null}
   */
  conversationContainer(uid) {
    if (!uid || this.disabled) return null;
    const name = conversationContainerName(uid);
    const workspaces = this.#workspaceContainers();
    const identity = lazy.ContextualIdentityService.getPublicIdentities().find(
      (i) => i.name === name && !workspaces.includes(i.userContextId),
    );
    return identity?.userContextId ?? null;
  }

  /**
   * The container of conversation `uid`, made with its first tab (agent-chat-v2 V26) in the
   * agent workspace's colour and icon. Never a workspace's, and never shared with another
   * conversation: its name holds the conversation's stored id.
   * @param {string} uid
   * @returns {number}
   */
  createConversationContainer(uid) {
    this.#writable();
    const known = this.conversationContainer(uid);
    if (known !== null) return known;
    const agent = this.agent;
    if (!agent || agent.userContextId === null) {
      throw storeError("no-agent", "there is no agent workspace");
    }
    const name = conversationContainerName(uid);
    return lazy.ContextualIdentityService.create(name, agent.icon, agent.color).userContextId;
  }

  /**
   * Deletes conversation `uid`'s container (agent-chat-v2 Behaviour 40): closes its tabs in
   * every window, then removes it through ContextualIdentityService.remove, which deletes its
   * cookies, storage and cache. Returns whether there was one.
   * @param {string} uid
   * @returns {Promise<boolean>}
   */
  async deleteConversationContainer(uid) {
    const ucid = this.conversationContainer(uid);
    // Never 0: closeContainerTabs(0) closes every container tab in every window.
    if (ucid === null || ucid <= 0) return false;
    const CIS = lazy.ContextualIdentityService;
    // A window whose every tab is in it would close with them: it keeps a new tab of its own.
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      const tabs = /** @type {MozTabbrowserTab[]} */ (win.closed ? [] : (win.gBrowser?.tabs ?? []));
      const live = tabs.filter((t) => !t.closing);
      if (live.length && live.every((t) => t.userContextId === ucid)) {
        const b = /** @type {BrowserWindow} */ (win);
        b.gBrowser.addTrustedTab(b.BROWSER_NEW_TAB_URL, {
          userContextId: this.nonAgentUserContextId(b) ?? 0,
        });
      }
    }
    await this.#closeContainerTabs(ucid);
    // Checked again after the wait: it is removed only while it still has its name.
    if (this.conversationOf(ucid) !== uid) return true;
    // A tab session restore brings back in it later (a start's cleanup can run before the
    // restore ends) is closed by its window, and its data deleted once more when it closes, as
    // for a temporary container the startup cleanup deleted (temporary-containers decision 18).
    this.#purged.add(ucid);
    CIS.remove(ucid);
    return true;
  }

  /**
   * Every conversation's container, for `:mcp forget` (agent-chat-v2 Behaviour 40).
   * @returns {number[]}
   */
  conversationContainers() {
    if (this.disabled) return [];
    return lazy.ContextualIdentityService.getPublicIdentities()
      .map((i) => i.userContextId)
      .filter((ucid) => this.isConversationContainer(ucid));
  }

  /**
   * The startup cleanup of the conversations' containers (agent-chat-v2 V26): each whose
   * conversation is neither stored (`stored`, the store's file names) nor in memory (`keep`) is
   * deleted with its site data, its tabs closed first. Returns the containers deleted.
   * @param {{ stored: Iterable<string>, keep: () => Iterable<string> }} ids  `keep` is read
   *   when the plan is made, so a conversation that made its container meanwhile keeps it
   * @returns {Promise<number[]>}
   */
  async cleanConversationContainers({ stored, keep }) {
    if (this.disabled || this.readOnly) return [];
    const CIS = lazy.ContextualIdentityService;
    const doomed = planConversationCleanup(CIS.getPublicIdentities(), {
      stored,
      keep: keep(),
      workspaceContainers: this.#workspaceContainers(),
    });
    for (const ucid of doomed) {
      const uid = this.conversationOf(ucid);
      if (uid !== null) await this.deleteConversationContainer(uid);
    }
    // The windows close what session restore brought back in them (#dropPurged).
    if (doomed.length) this.#notify([]);
    return doomed;
  }

  /**
   * The ids of the workspaces that count as the agent's: the one `[mcp] workspace` names; the
   * one the store made (its recorded id), and the one whose container the last save recorded,
   * both of which hold before config.toml is read and gives another name than the default.
   * @returns {Set<string>}
   */
  #agentIds() {
    const ids = new Set();
    const named = this.agent;
    if (named) ids.add(named.id);
    const made = this.#agentPref ? Services.prefs.getStringPref(this.#agentPref, "") : "";
    if (made) ids.add(made);
    const cached = this.#agentCachePref ? Services.prefs.getIntPref(this.#agentCachePref, 0) : 0;
    for (const w of this.definitions.workspaces) {
      if (cached > 0 && w.userContextId === cached) ids.add(w.id);
    }
    return ids;
  }

  /** The workspace an outside open falls back to: the last one used that is not the agent's. */
  #userWorkspace() {
    const cached = this.#cachePref ? Services.prefs.getIntPref(this.#cachePref, 0) : 0;
    const fromCache = this.definitions.workspaces.find((w) => w.userContextId === cached)?.id;
    return userWorkspace(
      this.definitions,
      [this.#lastUser, this.definitions.lastActive, fromCache],
      { agent: this.#agent, exclude: [...this.#agentIds()] },
    );
  }

  /** Tests: as if no workspace but the agent's had been used this session. */
  _forgetLastUserWorkspaceForTesting() {
    this.#lastUser = null;
  }

  /**
   * A new window's first tab (Tabbrowser-sys-mjs.patch, hunk 2): the container a `[[routes]]`
   * rule gives the window's URL when it came from another program (spec workspace-routing,
   * decision 9), else nonAgentUserContextId's: a new window never starts in the agent
   * workspace. Null where that is null (private windows, popups, containers off), and for a
   * window an extension opens (`windows.create`, whose triggering principal is `arguments[8]`):
   * no container, as in Firefox.
   * @param {BrowserWindow | null} win  the window being set up
   * @returns {number | null}
   */
  firstTabUserContextId(win) {
    if (openedByExtension(win?.arguments?.[8])) return null;
    const fallback = this.nonAgentUserContextId(win);
    if (fallback === null || this !== WorkspaceStore) return fallback;
    return lazy.WorkspaceRouter.firstTab(win) ?? fallback;
  }

  /** The definitions, read synchronously when init() has not loaded them yet (routing). */
  ensureLoaded() {
    if (!this.disabled && !this.#file?.dataReady) this.#readSync();
  }

  #readSync() {
    const file = this.#open();
    file.ensureDataReady();
    try {
      this.definitions = readDefinitions(file.data);
    } catch {
      // Missing, newer or invalid: init() sorts it out; until then, no default.
    }
  }

  /** Every workspace's container, which is never deleted as a temporary one. */
  #workspaceContainers() {
    return this.definitions.workspaces.map((w) => w.userContextId);
  }

  /**
   * The startup cleanup (docs/specs/temporary-containers.md, decisions 5 and 18): deletes, with
   * their site data, the recorded temporary containers that still have the name Vimma gave them
   * and are no workspace's; a renamed or reused one keeps its data. The records are dropped
   * either way (the caller saves). Windows then close the tabs session restore brings back in a
   * deleted one. Returns whether anything was recorded.
   * @param {readonly RecordedTemporary[]} records
   * @returns {boolean}
   */
  cleanTemporary(records) {
    if (!records.length) return false;
    const CIS = lazy.ContextualIdentityService;
    const plan = planTemporaryCleanup(
      records,
      CIS.getPublicIdentities(),
      this.#workspaceContainers(),
    );
    for (const ucid of plan.remove) {
      this.#purged.add(ucid);
      CIS.remove(ucid);
    }
    if (plan.remove.length) this.#notify([]);
    return true;
  }

  /**
   * `:tmp` (docs/specs/temporary-containers.md, behaviour 1): a new temporary container for
   * workspace `workspace`, recorded so that it is deleted with its last tab, or at the next
   * start after a crash. Returns its id.
   * @param {string} workspace  a workspace id
   * @returns {number}
   */
  createTemporary(workspace) {
    this.#writable();
    if (!this.definitions.workspaces.some((w) => w.id === workspace)) {
      throw storeError("unknown-workspace", `no workspace "${workspace}"`);
    }
    const token = Services.uuid.generateUUID().toString().replace(/[{}-]/g, "");
    const name = temporaryName(token);
    const { color, icon } = TEMPORARY_LOOKS;
    const { userContextId } = lazy.ContextualIdentityService.create(name, icon, color);
    this.#temporary = withTemporary(this.#temporary, { userContextId, name, workspace });
    this.#watchBrowsers();
    this.#save();
    return userContextId;
  }

  /**
   * Whether `userContextId` is a temporary container open this session.
   * @param {number | null | undefined} userContextId
   */
  isTemporaryContainer(userContextId) {
    return !!userContextId && temporaryWorkspaceOf(this.#temporary, userContextId) !== undefined;
  }

  /**
   * Whether a `<browser>` in container `userContextId` keeps its visits out of history
   * (decision 12): a temporary container, or one the startup cleanup deleted, whose tabs session
   * restore may bring back before their window closes them.
   * @param {number | string | null | undefined} userContextId
   */
  keepsNoHistory(userContextId) {
    // A `usercontextid` attribute is a string, and temporaryWorkspaceOf compares with ===.
    const id = Number(userContextId);
    return this.isTemporaryContainer(id) || this.#purged.has(id);
  }

  /**
   * The workspace temporary container `userContextId` was opened in (decision 3), or undefined.
   * @param {number} userContextId
   */
  temporaryWorkspace(userContextId) {
    return temporaryWorkspaceOf(this.#temporary, userContextId);
  }

  /**
   * Whether the startup cleanup deleted container `userContextId` this session.
   * @param {number} userContextId
   */
  wasPurged(userContextId) {
    return this.#purged.has(userContextId);
  }

  /**
   * A tab of a temporary or deleted container is closing (WindowWorkspaces' TabClose): once no
   * tab of that container is left in any window, and its content browsers are gone and
   * SessionStore has their last updates, the container is deleted (#sweep).
   * @param {MozTabbrowserTab} tab
   */
  temporaryTabClosing(tab) {
    const ucid = tab.userContextId;
    const purged = this.#purged.has(ucid);
    if (!purged && !this.isTemporaryContainer(ucid)) return;
    if (purged) this.#purgedClosed.add(ucid);
    this.#waitForClose(ucid, tab);
    this.#watchBrowsers();
    Services.tm.dispatchToMainThread(this.#sweep);
  }

  /**
   * Container `ucid` is deleted only once closing tab `tab` is gone and SessionStore has its last
   * session update (#closing).
   * @param {number} ucid
   * @param {MozTabbrowserTab} tab
   */
  #waitForClose(ucid, tab) {
    const browser = tab.linkedBrowser;
    const remote = browser?.frameLoader?.remoteTab?.tabId;
    if (typeof remote !== "number") return;
    const waits = this.#closing.get(ucid) ?? new Set();
    waits.add(remote);
    waits.add(browser);
    this.#closing.set(ucid, waits);
    this.#remotes.set(remote, browser);
  }

  /**
   * Closes every tab of container `ucid` in every window, as
   * ContextualIdentityService.closeContainerTabs does, and resolves once they are gone and
   * SessionStore has their last session updates (#closing), so that deleting the container next
   * leaves none of them, nor a window they closed with, to reopen. closeContainerTabs waits for
   * the content browsers only, and the last update can come after them.
   * @param {number} ucid  never 0
   * @returns {Promise<void>}
   */
  #closeContainerTabs(ucid) {
    this.#watchBrowsers();
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      const gBrowser = /** @type {BrowserWindow} */ (win).gBrowser;
      const tabs = gBrowser?.tabs ?? [];
      if (win.closed) {
        // A closing window takes its tabs with it, and SessionStore keeps it once every tab of
        // it has its last update (#windowClosed).
        if (tabs.some((t) => t.userContextId === ucid)) {
          for (const tab of tabs) this.#waitForClose(ucid, tab);
        }
        continue;
      }
      for (const tab of tabs.filter((t) => t.userContextId === ucid).reverse()) {
        this.#waitForClose(ucid, tab);
        // The user answered yes to the deletion: a page's "leave this page?" question would
        // hold it, with the container kept.
        gBrowser.removeTab(tab, { skipPermitUnload: true });
      }
    }
    return new Promise((resolve) => {
      this.#settled.set(ucid, [...(this.#settled.get(ucid) ?? []), resolve]);
      Services.tm.dispatchToMainThread(this.#sweep);
    });
  }

  #watchBrowsers() {
    if (this.#watchingBrowsers) return;
    Services.obs.addObserver(this.#browserDestroyed, BROWSER_DESTROYED_TOPIC);
    Services.obs.addObserver(this.#sessionFlushed, SESSION_FLUSHED_TOPIC);
    Services.obs.addObserver(this.#frameLoaderCrashed, FRAMELOADER_CRASHED_TOPIC);
    Services.obs.addObserver(this.#windowClosed, WINDOW_CLOSED_TOPIC);
    this.#watchingBrowsers = true;
  }

  #unwatchBrowsers() {
    if (!this.#watchingBrowsers) return;
    Services.obs.removeObserver(this.#browserDestroyed, BROWSER_DESTROYED_TOPIC);
    Services.obs.removeObserver(this.#sessionFlushed, SESSION_FLUSHED_TOPIC);
    Services.obs.removeObserver(this.#frameLoaderCrashed, FRAMELOADER_CRASHED_TOPIC);
    Services.obs.removeObserver(this.#windowClosed, WINDOW_CLOSED_TOPIC);
    this.#remotes.clear();
    for (const limit of this.#limits.values()) clearTimeout(limit);
    this.#limits.clear();
    this.#watchingBrowsers = false;
  }

  /** @param {unknown} subject  the `<browser>` whose last session update SessionStore has */
  #sessionFlushed = (subject) => {
    const browser = /** @type {Element} */ (subject);
    clearTimeout(this.#limits.get(browser));
    this.#limits.delete(browser);
    for (const waits of this.#closing.values()) waits.delete(browser);
    Services.tm.dispatchToMainThread(this.#sweep);
  };

  /** @param {unknown} subject  the nsFrameLoader whose content process crashed */
  #frameLoaderCrashed = (subject) => {
    const browser = /** @type {{ ownerElement?: Element | null }} */ (subject).ownerElement;
    if (browser) for (const waits of this.#closing.values()) waits.delete(browser);
    Services.tm.dispatchToMainThread(this.#sweep);
  };

  /** @param {unknown} subject  the nsIRemoteTab whose browser is gone */
  #browserDestroyed = (subject) => {
    /** @type {number | undefined} */
    let id;
    try {
      id = /** @type {nsISupports} */ (subject).QueryInterface(Ci.nsIRemoteTab).tabId;
    } catch {
      // not a remote tab
    }
    if (id === undefined) return;
    for (const waits of this.#closing.values()) waits.delete(id);
    const browser = this.#remotes.get(id);
    this.#remotes.delete(id);
    if (browser && [...this.#closing.values()].some((waits) => waits.has(browser))) {
      const limit = setTimeout(() => this.#sessionFlushed(browser), this.#sessionUpdateLimitMs);
      this.#limits.set(browser, limit);
    }
    Services.tm.dispatchToMainThread(this.#sweep);
  };

  /**
   * A window closed with its tabs, which fire no TabClose: its temporary tabs, and while the
   * store watches browsers its tabs of a deleted container, are waited for as closing tabs are.
   * SessionStore decides to keep the closed window once every tab of it has its last update, so
   * their containers wait for all of the window's tabs, those of other containers included.
   * @param {unknown} subject  the window
   */
  #windowClosed = (subject) => {
    const win = /** @type {{ gBrowser?: { tabs: MozTabbrowserTab[] } }} */ (subject);
    const tabs = win.gBrowser?.tabs ?? [];
    const ucids = new Set(
      tabs
        .map((t) => t.userContextId)
        .filter((u) => this.#purged.has(u) || this.isTemporaryContainer(u)),
    );
    if (!ucids.size) return;
    for (const tab of tabs) {
      for (const ucid of ucids) this.#waitForClose(ucid, tab);
      if (!tab.closing) this.temporaryTabClosing(tab);
    }
  };

  /**
   * Deletes each temporary container no open tab in any window uses and no closing tab is still
   * waited for (#closing; decision 18). A window that is closing counts until it is gone, and its
   * tabs are then waited for (#windowClosed), since SessionStore records the closed window first;
   * the window a pop-up closes with is one such window. The deletion goes through
   * ContextualIdentityService.remove, which deletes its cookies, storage and cache and makes
   * SessionStore forget its closed tabs and windows; only a container canRemoveTemporary allows
   * is removed. A deleted container's restored tabs, once closed, get their data deleted once
   * more, since a selected one loaded its page meanwhile. A deletion waiting in
   * #closeContainerTabs goes on once its container's closing tabs are clear.
   */
  #sweep = () => {
    /** @type {Set<number>} */
    const busy = new Set();
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      for (const t of /** @type {MozTabbrowserTab[]} */ (win.gBrowser?.tabs ?? [])) {
        if (!t.closing) busy.add(t.userContextId);
      }
    }
    for (const [ucid, waits] of this.#closing) {
      if (waits.size) busy.add(ucid);
      else this.#closing.delete(ucid);
    }
    for (const [ucid, resolves] of this.#settled) {
      if (this.#closing.has(ucid)) continue;
      this.#settled.delete(ucid);
      for (const resolve of resolves) resolve();
    }
    let changed = false;
    for (const record of this.#temporary) {
      if (busy.has(record.userContextId)) continue;
      this.#release(record);
      changed = true;
    }
    for (const ucid of this.#purgedClosed) {
      if (busy.has(ucid)) continue;
      this.#purgedClosed.delete(ucid);
      // Its identity is gone already (cleanTemporary checked it was ours): only its data.
      Services.clearData.deleteDataFromOriginAttributesPattern({ userContextId: ucid });
    }
    if (changed) this.#save();
    if (
      !this.#temporary.length &&
      !this.#purgedClosed.size &&
      !this.#closing.size &&
      !this.#settled.size
    ) {
      this.#unwatchBrowsers();
    }
  };

  /**
   * Forgets temporary container `record` and deletes it when it is still Vimma's
   * (canRemoveTemporary: its name, never a workspace's, never 0).
   * @param {TemporaryRecord} record
   */
  #release(record) {
    const ucid = record.userContextId;
    this.#temporary = withoutTemporary(this.#temporary, ucid);
    this.#closing.delete(ucid);
    const CIS = lazy.ContextualIdentityService;
    const identity = CIS.getPublicIdentityFromId(ucid);
    if (canRemoveTemporary(record, identity, this.#workspaceContainers())) CIS.remove(ucid);
  }

  /** Flushes a pending save and stops saving (shutdown does this on its own). */
  async finalize() {
    if (this.#watching) Services.obs.removeObserver(this.#onDeleted, DELETED_TOPIC);
    this.#watching = false;
    // A deletion still waiting goes on: nothing tells the store about its tabs from here.
    for (const resolves of this.#settled.values()) for (const resolve of resolves) resolve();
    this.#settled.clear();
    this.#closing.clear();
    this.#unwatchBrowsers();
    if (this.#file) await this.#file.finalize();
  }
}

/** The app's store. */
export const WorkspaceStore = new WorkspaceStoreImpl({
  cachePref: STARTUP_PREF,
  agentCachePref: STARTUP_AGENT_PREF,
  watch: true,
  agent: DEFAULT_AGENT_WORKSPACE,
  agentPref: AGENT_ID_PREF,
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The commands of higher folders that the host runs (ADR-026, decision 4): the built-in agent's
// conversations (agent/), the agent-download test (ctl/) and `:route add`'s write to config.toml
// (config/), `:siteunbind --save`'s and `:sitebind --delete`'s edit of it (config/), `:bug`'s
// report (about/), and what the agent chat window the host builds uses of them: the agent CLIs and the
// API keys (agent/), config.toml's refusal and setup's write to it (config/). The host may not
// import those folders, so vimma.js, the window script, which imports every folder, hands them
// over here before the first window's host starts, and the host calls them through here or
// hands them to the window (host/agent-chat-ops.mts). Only host/ imports this registry. Each
// service is provided once and never replaced, and the registry is frozen: that is the
// guarantee. The built-in agent's services come as loaders (agent/host-loaders.mts), which the
// registry calls on the services' first use, so that handing them over loads none of their
// modules before the window's first paint (docs/specs/startup-lazy-modules.md, decision 5); one
// that fails to load does the least, as an unprovided one does. The check that the caller is vimma.js only catches mistakes, since code that
// already runs with the system principal can run under that file name. The object services
// (AgentChat, AgentCli, AgentKeys) are served narrowed to the members the host and the chat
// window use: the registry never hands out AgentKeys.get, which returns a key, AgentCli.start,
// which runs a CLI, or AgentChat.issueTicket, which lets a process act as a conversation; and it
// holds no key.

import type { BudgetStatus } from "../core/agent-chat.mjs";
import type {
  ChatConversations,
  ChatClis,
  ChatKeys,
  AgentChatServices,
} from "../ui/agent-chat.mjs";

/**
 * The built-in agent's conversations, as far as the host uses them: the agent line follows them
 * and stops their tasks, `:agent give` hands a tab to one, the status bar counts the running
 * ones; and as far as the chat window drives them (ChatConversations).
 */
interface HostChatService {
  addListener: (listener: () => void) => void;
  removeListener: (listener: () => void) => void;
  stopAll: () => void;
  list: () => { id: number; running: boolean; budget: BudgetStatus | null }[];
  /** the conversation that owns a tab, or null */
  ownerOf: (tab: MozTabbrowserTab) => number | null;
  give: (id: number, tab: MozTabbrowserTab, title: string, line?: string) => void;
  /** `:agent release`: why not, or null */
  release: (id: number, tab: MozTabbrowserTab, title: string) => string | null;
  /** why `:agent release` would be refused, or null; nothing changes */
  releaseRefusal: (id: number, tab: MozTabbrowserTab, title: string) => string | null;
  /**
   * the conversation's own container, made if it has none yet, where a tab given to it is
   * reopened (docs/specs/agent-chat-v2.md V22, V25)
   */
  container: (id: number) => number;
  /** the tab `gt` goes to, or null */
  lastTab: (id: number) => MozTabbrowserTab | null;
}
type AgentChatService = HostChatService & ChatConversations;

interface Services {
  /**
   * agent/AgentChat.sys.mts's `AgentChat`, served as the members the host and the chat window
   * use only
   */
  agentChat: AgentChatService;
  /**
   * ctl/AgentDownloads.sys.mts's test (docs/security/12-agents-mcp.md M11): the downloads picker
   * opens, retries, unblocks and follows none
   */
  isAgentDownload: (download: {
    source: { url?: string; userContextId?: number; browsingContextId?: number };
    target: { path?: string; partFilePath?: string | null };
  }) => boolean;
  /**
   * config/ConfigHost.sys.mts's: appends a `[[routes]]` rule to the routes file (routes.toml,
   * else config.toml) and reads the files again; why not, or where it went
   * (docs/specs/routes-file.md)
   */
  addRoute: (rule: {
    domain: string;
    workspace: string;
  }) => Promise<{ error: string } | { added: string }>;
  /**
   * agent/AgentCli.sys.mts's `AgentCli`, served as its `enabled`, `find`, `noneFound` and `use`
   * only, for the chat window
   */
  agentCli: ChatClis;
  /**
   * agent/AgentKeys.sys.mts's `AgentKeys`, served as its `hint`, `set` and `delete` only, for the
   * chat window (docs/security/12-agents-mcp-built-in-agent.md M40, M46)
   */
  agentKeys: ChatKeys;
  /**
   * config/ConfigHost.sys.mts's `refused`: why config.toml did not apply, for the chat window
   * (Behaviour 6)
   */
  configRefused: AgentChatServices["configRefused"];
  /**
   * config/ConfigHost.sys.mts's: setup's write of a provider to config.toml, for the chat window
   * (B12)
   */
  addAgentProvider: AgentChatServices["addAgentProvider"];
  /**
   * config/ConfigHost.sys.mts's: `:siteunbind --save` and `:sitebind --delete` edit
   * `[sites."<host>"] unbind` (docs/specs/site-unbind-command.md decision 10)
   */
  editSiteUnbind: (
    table: string,
    change: { add?: string[]; remove?: string[] },
  ) => Promise<{ added: string[]; already: string[]; removed: string[] } | { error: string }>;
  /**
   * config/ConfigHost.sys.mts's: `:bookmarks forget` drops the bookmarks.toml mirror's base
   * (docs/specs/bookmarks-file.md Behaviour 19); what to say
   */
  bookmarksFileForget: () => Promise<string>;
  /**
   * config/ConfigHost.sys.mts's: `:bookmarks export` and `export!` write Places' workspace
   * folders to bookmarks.toml (docs/specs/bookmarks-file.md Behaviour 17); what to say
   */
  bookmarksFileExport: (win: BrowserWindow | null, replace: boolean) => Promise<string>;
  /**
   * config/ConfigHost.sys.mts's: the words `:bookmarks` takes, `export`, `export!` and `forget`
   * while the bookmarks.toml mirror runs
   */
  bookmarksFileWords: () => string[];
  /** about/AboutVimma.sys.mts's: the redacted report (docs/security/22-bug-report.md) */
  bugReport: (win: BrowserWindow) => Promise<string>;
}

type ServiceName = keyof Services;

/** The services vimma.js hands over as loaders (decision 5): the built-in agent's. */
type LoadedName = "agentChat" | "agentCli" | "agentKeys" | "isAgentDownload";
const LOADED: readonly LoadedName[] = Object.freeze([
  "agentChat",
  "agentCli",
  "agentKeys",
  "isAgentDownload",
]);
/** A loader for each: called once, on the service's first use, it returns the service. */
type Loaders = { [K in LoadedName]: () => Services[K] };

/**
 * The one caller expected to provide the services: the window script, at startup. A guard
 * against a mistaken caller, not a boundary (see the header).
 */
const PROVIDER = "chrome://browser/content/vimma/vimma.js";

const NAMES: readonly ServiceName[] = Object.freeze([
  "agentChat",
  "isAgentDownload",
  "addRoute",
  "agentCli",
  "agentKeys",
  "configRefused",
  "addAgentProvider",
  "editSiteUnbind",
  "bookmarksFileForget",
  "bookmarksFileExport",
  "bookmarksFileWords",
  "bugReport",
]);

const NOT_STARTED = "the built-in agent is not started";
const notStarted = () => {
  throw new Error(NOT_STARTED);
};

/** config.toml before vimma.js provides ConfigHost's refusal: refused, since nothing applies. */
const NOT_READ = Object.freeze({
  errors: Object.freeze([
    Object.freeze({ path: "", message: "not read yet: Vimma has not started" }),
  ]),
  file: "config.toml",
});

/**
 * What a service does before it is provided, which vimma.js's order makes unreachable: never
 * more than the provided one would. Every download counts as an agent's, so the picker refuses
 * it; there are no conversations, so nothing stops, nothing is owned, given, created, sent,
 * switched or confirmed, and a send would first say where its data goes; no agent CLI is
 * offered or kept; no key is known, stored or deleted; config.toml counts as refused, so the
 * chat window offers no setup, and nothing is written to it.
 */
const UNPROVIDED: Readonly<Services> = Object.freeze({
  agentChat: Object.freeze({
    addListener() {},
    removeListener() {},
    stopAll() {},
    list: () => [],
    ownerOf: () => null,
    give: notStarted,
    release: () => NOT_STARTED,
    releaseRefusal: () => NOT_STARTED,
    container: notStarted,
    lastTab: () => null,
    // true: nothing to restore, so the window never waits for a restore that brings nothing.
    restored: true,
    chosen: null,
    // Nothing can be sent, so there is no first task to wait for.
    firstUse: false,
    restore: async () => {},
    get: notStarted,
    create: notStarted,
    send: async () => notStarted(),
    stop() {},
    clear: () => NOT_STARTED,
    exportFile: async () => ({ text: "nothing to export" }),
    lastTask: () => null,
    delete: async () => {},
    forgetAll: async () => {},
    transcript: notStarted,
    setProvider: () => NOT_STARTED,
    choose() {},
    needsNotice: () => true,
    confirm() {},
    tabsToOffer: () => 0,
    takeTabs() {},
    probe: async () => [],
    modelStates: async () => new Map(),
    prepareLocal: async () => notStarted(),
    placeLocal: async () => null,
  }),
  isAgentDownload: () => true,
  addRoute: async () => ({ error: "the routes file cannot be written before Vimma has started" }),
  agentCli: Object.freeze({
    enabled: false,
    find: async () => [],
    noneFound: () => "agent CLIs are not available before Vimma has started",
    use: notStarted,
  }),
  agentKeys: Object.freeze({
    hint: async () => null,
    set: async () => {
      throw new Error("no key can be stored before Vimma has started");
    },
    delete: async () => false,
  }),
  configRefused: () => NOT_READ,
  addAgentProvider: async () => ({
    error: "config.toml cannot be written before Vimma has started",
  }),
  editSiteUnbind: async () => ({
    error: "config.toml cannot be written before Vimma has started",
  }),
  bookmarksFileForget: async () => "bookmarks.toml is not read before Vimma has started",
  bookmarksFileExport: async () => "bookmarks.toml is not written before Vimma has started",
  bookmarksFileWords: () => [],
  bugReport: async () => {
    throw new Error("there is no report before Vimma has started");
  },
});

type ObjectServiceName = "agentChat" | "agentCli" | "agentKeys";

/**
 * The services that are objects, by the members their users call: each member of the unprovided
 * one that is a function is a method a provided one must have, the rest are properties it must
 * have. The types fix UNPROVIDED's members, so the type, the default, this check and what the
 * registry serves (`narrow`) are one list.
 */
const SHAPES: Readonly<
  Record<ObjectServiceName, { methods: readonly string[]; properties: readonly string[] }>
> = Object.freeze(
  Object.fromEntries(
    (["agentChat", "agentCli", "agentKeys"] as ObjectServiceName[]).map((name) => {
      const members = Object.entries(UNPROVIDED[name]);
      return [
        name,
        Object.freeze({
          methods: Object.freeze(
            members.filter(([, v]) => typeof v === "function").map(([m]) => m),
          ),
          properties: Object.freeze(
            members.filter(([, v]) => typeof v !== "function").map(([m]) => m),
          ),
        }),
      ];
    }),
  ) as Record<ObjectServiceName, { methods: readonly string[]; properties: readonly string[] }>,
);

/** Why `value` cannot be service `name`, or null. */
function refusal(name: string, value: unknown) {
  if (!NAMES.includes(name as ServiceName)) return `there is no service ${name}`;
  const shape = Object.hasOwn(SHAPES, name) ? SHAPES[name as ObjectServiceName] : null;
  if (!shape) return typeof value === "function" ? null : `${name} must be a function`;
  const service = value as Record<string, unknown> | null;
  const missing = [
    ...shape.methods.filter((m) => typeof service?.[m] !== "function"),
    ...shape.properties.filter((p) => !service || typeof service !== "object" || !(p in service)),
  ];
  return missing.length ? `${name} must have ${missing.join(", ")}` : null;
}

/**
 * An object service as the registry serves it: a frozen object with only the members its shape
 * names, each passed straight through to the provided object when called or read, so that what
 * the host and the chat window do not use is not reachable through the registry (AgentChat's
 * tickets, AgentCli's start, AgentKeys.get, which returns a key) and nothing is kept here.
 * Properties are read when asked (`AgentCli.enabled` follows its pref).
 */
function narrow(name: ObjectServiceName, service: Record<string, unknown>) {
  const { methods, properties } = SHAPES[name];
  const members: PropertyDescriptorMap = {};
  for (const m of methods) {
    members[m] = {
      value: (...args: unknown[]) => (service[m] as (...a: unknown[]) => unknown)(...args),
      enumerable: true,
    };
  }
  for (const p of properties) members[p] = { get: () => service[p], enumerable: true };
  return Object.freeze(Object.defineProperties({}, members));
}

/**
 * A registry of the host's services. The app has one, `HostServices`; a test makes its own,
 * naming its own file as the provider.
 * @param provider  the script URL whose top-level code may call `provide`
 */
export function createHostServices(provider: string = PROVIDER) {
  /** what vimma.js handed over, a service or its loader, to tell a second value from the same */
  const provided: Partial<Record<ServiceName, unknown>> = {};
  /** what the host gets: the same, the objects narrowed (`narrow`), a loader's stand-in */
  const served: Partial<Services> = {};
  const reported: Set<ServiceName> = new Set();
  /** each loader's service once loaded, narrowed, or the unprovided one if it failed */
  const loaded: Partial<Services> = {};
  /**
   * The conversations' listeners the host added before they loaded: nothing changes until then,
   * and each is passed on when they load.
   */
  const listening: Set<() => void> = new Set();
  /** the services being loaded now */
  const loading: Set<LoadedName> = new Set();
  /** the services vimma.js handed over as loaders */
  const byLoader: Set<LoadedName> = new Set();

  function check(caller: string | undefined) {
    if (caller !== provider) {
      throw new Error(`HostServices: only ${provider} provides the host's services, not ${caller}`);
    }
  }

  /** Service `name` from its loader, loaded on the first call. */
  function load<K extends LoadedName>(name: K): Services[K] {
    if (Object.hasOwn(loaded, name)) return loaded[name] as Services[K];
    // A module whose top-level code asked for its own service while it loads gets the unprovided
    // one, uncached, so the outer load still keeps the real service and gets the listeners.
    if (loading.has(name)) return UNPROVIDED[name];
    loading.add(name);
    let service: Services[K];
    try {
      const value = (provided[name] as Loaders[K])();
      const why = refusal(name, value);
      if (why) throw new Error(`HostServices: ${why}`);
      service = (
        Object.hasOwn(SHAPES, name)
          ? narrow(name as ObjectServiceName, value as unknown as Record<string, unknown>)
          : value
      ) as Services[K];
    } catch (e) {
      console.error(`vimma: the host's ${name} did not load`, e);
      service = UNPROVIDED[name];
    } finally {
      loading.delete(name);
    }
    // Kept for the session, a failure too: the unprovided service does the least, and the
    // conversations' start-up work is never run twice.
    loaded[name] = service;
    if (name === "agentChat") {
      const chat = service as Services["agentChat"];
      for (const listener of listening) chat.addListener(listener);
      listening.clear();
    }
    return service;
  }

  /**
   * What the host gets for a service vimma.js handed over as a loader: the service's members,
   * each loading it when first called or read. Adding or removing a listener of the
   * conversations does not load them.
   */
  function deferred(name: LoadedName) {
    if (!Object.hasOwn(SHAPES, name)) {
      const fn = name as "isAgentDownload";
      return (...args: Parameters<Services[typeof fn]>) => load(fn)(...args);
    }
    const { methods, properties } = SHAPES[name as ObjectServiceName];
    const members: PropertyDescriptorMap = {};
    for (const m of methods) {
      let value = (...args: unknown[]) =>
        (load(name) as unknown as Record<string, (...a: unknown[]) => unknown>)[m]!(...args);
      if (name === "agentChat" && (m === "addListener" || m === "removeListener")) {
        const through = value;
        value = (...args: unknown[]) => {
          if (Object.hasOwn(loaded, name)) return through(...args);
          const listener = args[0] as () => void;
          if (m === "addListener") listening.add(listener);
          else listening.delete(listener);
          return undefined;
        };
      }
      members[m] = { value, enumerable: true };
    }
    for (const p of properties) {
      members[p] = {
        get: () => (load(name) as unknown as Record<string, unknown>)[p],
        enumerable: true,
      };
    }
    return Object.freeze(Object.defineProperties({}, members));
  }

  function get<K extends ServiceName>(name: K): Services[K] {
    const service = served[name];
    if (service) return service as Services[K];
    if (!reported.has(name)) {
      reported.add(name);
      console.error(`vimma: the host asked for ${name} before vimma.js provided it`);
    }
    return UNPROVIDED[name];
  }

  return Object.freeze({
    /**
     * Hands the host its services, from vimma.js only. Each window runs vimma.js, so a service
     * provided again as the same value changes nothing; another value, a name the host does not
     * use or a value of the wrong shape throws, and then nothing of the call is provided.
     */
    provide(services: Partial<Services>) {
      check(Components.stack.caller?.filename);
      for (const [name, value] of Object.entries(services)) {
        const why = refusal(name, value);
        if (why) throw new Error(`HostServices: ${why}`);
        const known = provided[name as ServiceName];
        if (known && known !== value) throw new Error(`HostServices: ${name} is already provided`);
      }
      for (const [name, value] of Object.entries(services)) {
        const key = name as ServiceName;
        if (provided[key]) continue;
        (provided as Record<string, unknown>)[key] = value;
        (served as Record<string, unknown>)[key] = Object.hasOwn(SHAPES, key)
          ? narrow(key as ObjectServiceName, value as Record<string, unknown>)
          : value;
      }
    },

    /**
     * Hands the host loaders for the built-in agent's services, from vimma.js only, under the
     * same rules as `provide`: each is called on its service's first use, never here.
     */
    provideLoaders(loaders: Partial<Loaders>) {
      check(Components.stack.caller?.filename);
      for (const [name, value] of Object.entries(loaders)) {
        if (!NAMES.includes(name as ServiceName))
          throw new Error(`HostServices: there is no service ${name}`);
        if (!LOADED.includes(name as LoadedName)) {
          throw new Error(`HostServices: ${name} is not loaded lazily`);
        }
        if (typeof value !== "function") {
          throw new Error(`HostServices: ${name}'s loader must be a function`);
        }
        const known = provided[name as ServiceName];
        if (known && known !== value) throw new Error(`HostServices: ${name} is already provided`);
      }
      for (const [name, value] of Object.entries(loaders)) {
        const key = name as LoadedName;
        if (provided[key]) continue;
        provided[key] = value;
        byLoader.add(key);
        (served as Record<string, unknown>)[key] = deferred(key);
      }
    },

    /**
     * Loads service `name` now if vimma.js handed it over as a loader: the after-startup step's
     * for the conversations, whose module clears what a crash left (agent-chat-v2 V26) and runs
     * `keep_days` at every start.
     */
    load(name: LoadedName) {
      // No caller check: loading early only runs the same start-up work sooner.
      if (byLoader.has(name)) load(name);
    },

    /** The services not provided yet, in a fixed order. */
    missing() {
      return NAMES.filter((name) => !provided[name]);
    },

    get agentChat() {
      return get("agentChat");
    },
    get isAgentDownload() {
      return get("isAgentDownload");
    },
    get addRoute() {
      return get("addRoute");
    },
    get agentCli() {
      return get("agentCli");
    },
    get agentKeys() {
      return get("agentKeys");
    },
    get configRefused() {
      return get("configRefused");
    },
    get addAgentProvider() {
      return get("addAgentProvider");
    },
    get editSiteUnbind() {
      return get("editSiteUnbind");
    },
    get bookmarksFileForget() {
      return get("bookmarksFileForget");
    },
    get bookmarksFileExport() {
      return get("bookmarksFileExport");
    },
    get bookmarksFileWords() {
      return get("bookmarksFileWords");
    },
    get bugReport() {
      return get("bugReport");
    },
  });
}

/** The host's services, which vimma.js provides before the first window's host starts. */
export const HostServices = createHostServices();

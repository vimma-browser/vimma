/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// ADR-026 decision 4, issue #936: the host runs a few commands of higher folders (the built-in
// agent's conversations, the agent-download test, `:route add`'s write to config.toml) through
// host/host-services.mts, which vimma.js fills before the first window's host starts, and hands
// the agent chat window it builds the rest of what that window uses (the agent CLIs, the API
// keys, config.toml's refusal and setup's write to it). Only vimma.js may fill it, once per
// service, and nothing swaps a service afterwards; a service asked for before it is provided
// gives the answer that does the least (docs/security/ M11, M46), and the keys' service hands
// out no key.

"use strict";

/* global Components -- the test's own frame, which its registries take as their provider */

const { HostServices, createHostServices } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/host-services.mjs",
);
const { AboutPages } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/about/about-pages.sys.mjs",
);
const { AgentChat } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
);
const { AgentDownloads } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/AgentDownloads.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { AgentCli } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentCli.sys.mjs",
);
const { AgentKeys } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentKeys.sys.mjs",
);
const { AgentLoaders } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/host-loaders.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);

/** This file, which the tests' own registries take as the one caller that may fill them. */
const HERE = Components.stack.filename;
const ALL: HostServiceName[] = [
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
];

/** Keys of the services' fakes, shaped as the registry asks. */
const FAKES = {
  agentCli: { enabled: true, find: async () => [], noneFound: () => "", use() {} },
  agentKeys: {
    hint: async () => "key stored · ends …fake",
    set: async () => {},
    delete: async () => true,
  },
  configRefused: () => ({ errors: [], file: "config.toml" }),
  addAgentProvider: async () => ({ name: "fake" }),
  editSiteUnbind: async () => ({ added: [], already: [], removed: [] }),
  bookmarksFileForget: async () => "",
  bookmarksFileExport: async () => "",
  bookmarksFileWords: () => [],
  bugReport: async () => "",
};

/** A download of the user's own, which AgentDownloads does not call an agent's. */
const USERS_DOWNLOAD = {
  source: { url: "https://example.com/a.bin", userContextId: 0 },
  target: { path: PathUtils.join(PathUtils.tempDir, "a.bin") },
};

/**
 * Whether `served` is `original` narrowed: a frozen object whose every member is one of the
 * original's, read through (a property) or called through (a method).
 */
function servesThrough(served: object, original: object) {
  return (
    served !== original &&
    Object.isFrozen(served) &&
    Object.keys(served).every((name) => name in original)
  );
}

add_task(async function test_vimma_js_provided_every_service_before_the_window_started() {
  Assert.deepEqual(HostServices.missing(), [], "every service is provided");
  Assert.ok(servesThrough(HostServices.agentChat, AgentChat), "the conversations are AgentChat's");
  Assert.equal(
    HostServices.isAgentDownload(USERS_DOWNLOAD),
    false,
    "the agent-download test is AgentDownloads', which calls the user's download theirs",
  );
  Assert.equal(HostServices.addRoute, ConfigHost.addRoute, ":route add writes through ConfigHost");
  Assert.ok(servesThrough(HostServices.agentCli, AgentCli), "the window's agent CLIs are AgentCli");
  Assert.equal(
    HostServices.configRefused,
    ConfigHost.refused,
    "config.toml's refusal is ConfigHost's",
  );
  Assert.equal(
    HostServices.addAgentProvider,
    ConfigHost.addAgentProvider,
    "setup writes [[agent.providers]] through ConfigHost",
  );
  Assert.equal(
    HostServices.editSiteUnbind,
    ConfigHost.editSiteUnbind,
    ":siteunbind --save and :sitebind --delete write through ConfigHost",
  );
  Assert.equal(
    HostServices.bookmarksFileForget,
    ConfigHost.bookmarksForget,
    ":bookmarks forget goes through ConfigHost",
  );
  Assert.equal(
    HostServices.bookmarksFileExport,
    ConfigHost.bookmarksExport,
    ":bookmarks export goes through ConfigHost",
  );
  Assert.equal(
    HostServices.bookmarksFileWords,
    ConfigHost.bookmarksWords,
    ":bookmarks completes from ConfigHost",
  );
  Assert.equal(
    HostServices.bugReport,
    AboutPages.reportNow,
    ":bug copies about:vimma's report, through the registrar's loader",
  );
  // Each window runs vimma.js, which hands over the same services again.
  const second = await BrowserTestUtils.openNewBrowserWindow();
  Assert.deepEqual(HostServices.missing(), [], "a second window changes nothing");
  Assert.ok(servesThrough(HostServices.agentChat, AgentChat), "the same conversations");
  await BrowserTestUtils.closeWindow(second);
});

add_task(function test_the_host_hears_the_conversations_it_followed_before_they_loaded() {
  // The window's host listens from its start, before the after-startup step loads the
  // conversations (docs/specs/startup-lazy-modules.md decision 5): its listener was passed on.
  const { VimmaHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
  );
  // What the after-startup step calls (browser_vimma_startup_modules.ts sees it run): this file's
  // own import of AgentChat loaded the module, not the registry's service.
  HostServices.load("agentChat");
  let told = 0;
  const off = VimmaHost.onStateChange(window, () => told++);
  try {
    // Any change of the conversations tells their listeners; with none in memory, a reset
    // changes nothing else.
    AgentChat.reset();
    Assert.greater(told, 0, "the host's listener heard the change");
  } finally {
    off();
  }
});

add_task(function test_only_vimma_js_provides_and_nothing_swaps_a_service() {
  const mine = () => false;
  Assert.throws(
    () => HostServices.provide({ isAgentDownload: mine }),
    /only chrome:\/\/browser\/content\/vimma\/vimma\.js provides/,
    "another module cannot provide a service",
  );
  Assert.throws(
    () => {
      (HostServices as Record<string, unknown>).isAgentDownload = mine;
    },
    TypeError,
    "nor assign one",
  );
  Assert.equal(
    HostServices.isAgentDownload(USERS_DOWNLOAD),
    false,
    "the agent-download test is still AgentDownloads'",
  );
});

add_task(function test_code_named_vimma_js_still_cannot_replace_a_service() {
  // The caller check reads a file name, which code already running with the system principal can
  // choose: it catches mistakes. What holds against such code is that a service, once provided,
  // is never replaced.
  const sandbox = Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal());
  sandbox.HostServices = HostServices;
  sandbox.same = AgentLoaders.isAgentDownload;
  const run = (code: string) =>
    Cu.evalInSandbox(code, sandbox, "latest", "chrome://browser/content/vimma/vimma.js", 1);
  run("HostServices.provideLoaders({ isAgentDownload: same });");
  Assert.ok(true, "code named vimma.js passes the caller check");
  Assert.throws(
    () => run("HostServices.provide({ isAgentDownload: () => false });"),
    /isAgentDownload is already provided/,
    "but cannot hand over another agent-download test",
  );
  Assert.throws(
    () => run("HostServices.provideLoaders({ isAgentDownload: () => () => false });"),
    /isAgentDownload is already provided/,
    "nor another loader for it",
  );
  Assert.equal(
    HostServices.isAgentDownload(USERS_DOWNLOAD),
    false,
    "the picker's test is still AgentDownloads'",
  );
});

add_task(async function test_the_keys_service_is_agentkeys_without_a_way_to_read_a_key() {
  OSKeyStoreTestUtils.setup();
  const keys = HostServices.agentKeys;
  const endpoint = "https://example.com/v1";
  try {
    Assert.deepEqual(
      Object.keys(keys),
      ["hint", "set", "delete"],
      "the chat window's three: a stored key's last four characters, store, delete (M46)",
    );
    Assert.ok(!("get" in keys), "never AgentKeys.get, which returns the key itself (M40)");
    Assert.ok(Object.isFrozen(keys), "and nothing can add it");
    await keys.set("host-services-test", "sk-test-0000wxyz", endpoint);
    Assert.equal(
      await AgentKeys.hint("host-services-test", endpoint),
      "key stored · ends …wxyz",
      "set stores the key through AgentKeys",
    );
    Assert.equal(
      await keys.hint("host-services-test", endpoint),
      "key stored · ends …wxyz",
      "hint reads its end through AgentKeys",
    );
    Assert.equal(await keys.delete("host-services-test"), true, "delete removes it");
    Assert.equal(await AgentKeys.has("host-services-test"), false, "from login storage");
  } finally {
    await AgentKeys.delete("host-services-test");
    OSKeyStoreTestUtils.cleanup();
  }
});

add_task(async function test_the_cli_service_is_agentcli_without_a_way_to_start_one() {
  const cli = HostServices.agentCli;
  Assert.deepEqual(
    Object.keys(cli).sort(),
    ["enabled", "find", "noneFound", "use"],
    "setup's four: whether CLIs are on, the PATH search, why none, the picked path",
  );
  for (const name of ["start", "init", "sweepGemini", "version", "check", "availability"]) {
    Assert.ok(!(name in cli), `never AgentCli.${name}`);
  }
  Assert.ok(Object.isFrozen(cli), "and nothing can add one");
  await SpecialPowers.pushPrefEnv({ set: [["vimma.agent.cli.enabled", false]] });
  try {
    Assert.equal(cli.enabled, false, "enabled follows the pref");
    Assert.deepEqual(await cli.find(), [], "find runs AgentCli's, which looks for none when off");
    Assert.throws(
      () => cli.use("claude", "/usr/bin/claude"),
      /agent CLIs are turned off/,
      "use runs AgentCli's",
    );
    await SpecialPowers.pushPrefEnv({ set: [["vimma.agent.cli.enabled", true]] });
    Assert.equal(cli.enabled, true, "read when asked, not when provided");
    await SpecialPowers.popPrefEnv();
  } finally {
    await SpecialPowers.popPrefEnv();
  }
  Assert.equal(cli.noneFound(), AgentCli.noneFound(), "noneFound is AgentCli's");
});

add_task(function test_the_conversations_service_is_agentchat_without_tickets_or_reset() {
  const chat = HostServices.agentChat;
  Assert.ok(Object.isFrozen(chat), "frozen");
  for (const name of ["issueTicket", "reset", "prune", "flush", "done", "running", "choices"]) {
    Assert.ok(
      !(name in chat),
      `never AgentChat.${name}, which neither the host nor the window uses`,
    );
  }
  // No model: chosen is only read back, never sent to.
  const provider = {
    name: "host-services-chosen",
    kind: "openai",
    endpoint: "",
    vision: false,
  } as AgentProviderConfig;
  try {
    AgentChat.choose(provider);
    Assert.equal(chat.chosen, provider, "chosen is read when asked");
    Assert.equal(chat.restored, AgentChat.restored, "and so is restored");
  } finally {
    AgentChat.choose(null);
  }
  Assert.equal(chat.chosen, null, "it follows AgentChat");
});

add_task(function test_code_named_vimma_js_cannot_replace_the_chat_windows_services() {
  const sandbox = Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal());
  sandbox.HostServices = HostServices;
  sandbox.fakes = FAKES;
  for (const name of ["agentCli", "agentKeys", "configRefused", "addAgentProvider"]) {
    Assert.throws(
      () =>
        Cu.evalInSandbox(
          `HostServices.provide({ ${name}: fakes.${name} });`,
          sandbox,
          "latest",
          "chrome://browser/content/vimma/vimma.js",
          1,
        ),
      new RegExp(`${name} is already provided`),
      `code named vimma.js cannot hand over another ${name}`,
    );
  }
  Assert.ok(servesThrough(HostServices.agentCli, AgentCli), "the agent CLIs are still AgentCli");
  Assert.equal(HostServices.configRefused, ConfigHost.refused, "the refusal still ConfigHost's");
  Assert.equal(
    HostServices.addAgentProvider,
    ConfigHost.addAgentProvider,
    "setup still writes through ConfigHost",
  );
  Assert.deepEqual(Object.keys(HostServices.agentKeys), ["hint", "set", "delete"], "same keys");
});

add_task(async function test_before_it_is_provided_each_service_does_the_least() {
  const services = createHostServices(HERE);
  Assert.deepEqual(services.missing(), ALL, "a new registry holds nothing");

  Assert.equal(
    AgentDownloads.isAgentDownload(USERS_DOWNLOAD),
    false,
    "AgentDownloads calls it the user's",
  );
  Assert.equal(
    services.isAgentDownload(USERS_DOWNLOAD),
    true,
    "unprovided, every download counts as an agent's: the picker opens, retries, unblocks " +
      "and follows none (M11)",
  );

  const chat = services.agentChat;
  Assert.deepEqual(chat.list(), [], "no conversations, so the status bar shows none running");
  Assert.equal(chat.ownerOf(gBrowser.selectedTab), null, "no tab is a conversation's");
  // Nothing runs, so ctrl+b shift+a goes on to end the grants.
  chat.stopAll();
  chat.addListener(() => {});
  chat.removeListener(() => {});
  Assert.throws(
    () => chat.give(1, gBrowser.selectedTab, "a tab"),
    /the built-in agent is not started/,
    "no tab is given",
  );

  Assert.deepEqual(
    await services.addRoute({ domain: "example.org", workspace: "main" }),
    { error: "the routes file cannot be written before Vimma has started" },
    ":route add writes nothing and says why",
  );
  await Assert.rejects(services.bugReport(window), /no report/, ":bug says it copied nothing");

  // The chat window's part of the conversations: none to open, so it creates, sends, switches
  // and confirms nothing, and every send would first show where data goes.
  Assert.equal(chat.restored, true, "nothing to restore, so the window never waits for it");
  Assert.equal(chat.chosen, null, "no model picked this session");
  await chat.restore();
  for (const call of [
    () => chat.get(1),
    // No model: the call refuses before it reads the provider.
    () =>
      chat.create({
        provider: {
          name: "p",
          kind: "openai",
          endpoint: "",
          vision: false,
        } as AgentProviderConfig,
      }),
    () => chat.transcript(1),
  ]) {
    Assert.throws(call, /the built-in agent is not started/, "no conversation to read or make");
  }
  await Assert.rejects(
    chat.send(1, "a task", { ask: false }),
    /the built-in agent is not started/,
    "none sent",
  );
  await Assert.rejects(
    chat.prepareLocal("http://127.0.0.1:11434/v1", "m"),
    /the built-in agent is not started/,
    "no local model prepared",
  );
  Assert.equal(chat.clear(1), "the built-in agent is not started", "nothing cleared");
  Assert.equal(
    // No model: the call refuses before it reads the provider.
    chat.setProvider(1, {
      name: "p",
      kind: "openai",
      endpoint: "",
      vision: false,
    } as AgentProviderConfig),
    "the built-in agent is not started",
    "no model switched",
  );
  Assert.equal(chat.needsNotice(1), true, "a send would first say where data goes (M45)");
  Assert.deepEqual(await chat.probe({}), [], "no local server is asked");
  Assert.equal((await chat.modelStates([])).size, 0, "no model checked");
  Assert.equal(await chat.placeLocal("http://127.0.0.1:11434/v1", "m"), null, "nothing loaded");
  chat.stop(1);
  chat.confirm(1, "example.com");
  chat.choose(null);
  await chat.delete(1);
  await chat.forgetAll();

  const cli = services.agentCli;
  Assert.equal(cli.enabled, false, "no agent CLI is offered");
  Assert.deepEqual(await cli.find(), [], "none is looked for");
  Assert.equal(
    cli.noneFound(),
    "agent CLIs are not available before Vimma has started",
    "and the window says why",
  );
  Assert.throws(
    () => cli.use("claude", "/usr/bin/claude"),
    /the built-in agent is not started/,
    "no CLI's path is kept",
  );

  const keys = services.agentKeys;
  Assert.equal(await keys.hint("p", "https://example.com/v1"), null, "no key is known (M46)");
  await Assert.rejects(
    keys.set("p", "sk-test-0000abcd", "https://example.com/v1"),
    /no key can be stored before Vimma has started/,
    "and none is stored",
  );
  Assert.equal(await keys.delete("p"), false, "nor deleted");

  const refused = services.configRefused();
  Assert.equal(refused.file, "config.toml", "the refusal is about config.toml");
  Assert.deepEqual(
    refused.errors.map((e: { message: string }) => e.message),
    ["not read yet: Vimma has not started"],
    "which counts as refused, so the window offers no setup and names no [agent] provider",
  );
  Assert.deepEqual(
    await services.addAgentProvider(
      { name: "p", kind: "openai", endpoint: "https://example.com/v1", model: "m", vision: false },
      { makeDefault: true },
    ),
    { error: "config.toml cannot be written before Vimma has started" },
    "setup writes nothing to config.toml",
  );
  Assert.deepEqual(
    await services.editSiteUnbind("example.org", { add: ["t"] }),
    { error: "config.toml cannot be written before Vimma has started" },
    ":siteunbind --save writes nothing to config.toml",
  );
});

add_task(function test_each_service_is_provided_once() {
  const services = createHostServices(HERE);
  /**
   * Lets a test pass `provide` a shape its type refuses, as an unchecked caller could, so the
   * run-time check is what refuses it.
   */
  const wrongShape = (value: unknown) => value as Parameters<typeof services.provide>[0];
  const first = () => true;
  const second = () => false;
  services.provide({ isAgentDownload: first });
  services.provide({ isAgentDownload: first });
  Assert.equal(services.isAgentDownload, first, "the same service again changes nothing");
  Assert.throws(
    () => services.provide({ isAgentDownload: second }),
    /isAgentDownload is already provided/,
    "another one for it is refused",
  );
  Assert.equal(services.isAgentDownload, first, "and the first stays");
  Assert.throws(
    () =>
      services.provide({
        addRoute: async () => ({ added: "routes.toml" }),
        isAgentDownload: second,
      }),
    /already provided/,
    "a call with one refused service",
  );
  Assert.deepEqual(
    services.missing(),
    ALL.filter((name) => name !== "isAgentDownload"),
    "provides none of them",
  );
  Assert.throws(
    () => services.provide(wrongShape({ openTab: first })),
    /no service openTab/,
    "a service the host does not run is refused",
  );
  Assert.throws(
    () => services.provide(wrongShape({ addRoute: "config.toml" })),
    /addRoute must be a function/,
    "so is a value of the wrong shape",
  );
  Assert.throws(
    () => services.provide(wrongShape({ agentChat: { list: () => [] } })),
    /agentChat must have addListener/,
    "a part of the conversations is not enough",
  );
  Assert.throws(
    () => services.provide(wrongShape({ agentKeys: { hint: FAKES.agentKeys.hint } })),
    /agentKeys must have set, delete/,
    "nor a part of the keys",
  );
  Assert.throws(
    () => services.provide(wrongShape({ agentCli: { find() {}, noneFound() {}, use() {} } })),
    /agentCli must have enabled/,
    "and the agent CLIs need their switch",
  );
  Assert.deepEqual(
    services.missing(),
    ALL.filter((name) => name !== "isAgentDownload"),
    "and none of them is provided",
  );
  // Each member the unprovided services have is one a provided service must have: the two are
  // one list, so a member added to the type and its default is asked for at provide.
  for (const name of ["agentChat", "agentCli", "agentKeys"] as const) {
    const whole = { ...services[name] } as Record<string, unknown>;
    for (const member of Object.keys(whole)) {
      const rest = { ...whole };
      delete rest[member];
      Assert.throws(
        () => services.provide(wrongShape({ [name]: rest })),
        new RegExp(`${name} must have ${member}$`),
        `${name} without ${member} is refused`,
      );
    }
  }
  services.provide({ agentKeys: FAKES.agentKeys });
  services.provide({ agentKeys: FAKES.agentKeys });
  Assert.notEqual(services.agentKeys, FAKES.agentKeys, "the keys come out narrowed");
  Assert.equal(services.agentKeys, services.agentKeys, "the same narrowed keys each time");
  Assert.throws(
    () => services.provide({ agentKeys: { ...FAKES.agentKeys } }),
    /agentKeys is already provided/,
    "other keys are refused",
  );
});

// docs/specs/startup-lazy-modules.md decision 5: vimma.js hands the host loaders for the agent's
// services, so that handing one over no longer loads its module before the first paint.

add_task(function test_a_loaded_service_is_imported_on_first_use_not_when_provided() {
  const services = createHostServices(HERE);
  let loads = 0;
  const keys = {
    ...FAKES.agentKeys,
    get: () => "sk-never-served",
  };
  const loader = () => {
    loads++;
    return keys;
  };
  services.provideLoaders({ agentKeys: loader });
  Assert.deepEqual(
    services.missing(),
    ALL.filter((name) => name !== "agentKeys"),
    "a loader counts as provided",
  );
  const served = services.agentKeys;
  Assert.equal(loads, 0, "nothing is loaded when it is handed over, nor when it is read");
  Assert.deepEqual(Object.keys(served), ["hint", "set", "delete"], "served narrowed");
  Assert.ok(!("get" in served), "never AgentKeys.get, loaded or not (M40)");
  Assert.ok(Object.isFrozen(served), "and frozen");
  served.delete("p");
  Assert.equal(loads, 1, "the first call loads it");
  served.delete("p");
  services.load("agentKeys");
  Assert.equal(loads, 1, "once");
});

add_task(async function test_a_loaded_function_service_is_called_through() {
  const services = createHostServices(HERE);
  let loads = 0;
  const seen: unknown[] = [];
  services.provideLoaders({
    isAgentDownload: () => {
      loads++;
      return (d: unknown) => {
        seen.push(d);
        return false;
      };
    },
  });
  Assert.equal(loads, 0, "not loaded when handed over");
  const d = { source: { url: "https://example.com/a" }, target: {} };
  Assert.equal(services.isAgentDownload(d), false, "the loaded test answers");
  Assert.deepEqual(seen, [d], "with the download it was asked about");
  Assert.equal(loads, 1, "loaded on the first call");
});

add_task(function test_listeners_added_before_the_load_follow_the_conversations_once_loaded() {
  const services = createHostServices(HERE);
  // Every member the registry asks the conversations for, from a registry's own default.
  const chat: Record<string, unknown> = { ...createHostServices(HERE).agentChat };
  const listening: Set<() => void> = new Set();
  chat.addListener = (l: () => void) => listening.add(l);
  chat.removeListener = (l: () => void) => listening.delete(l);
  let loads = 0;
  services.provideLoaders({
    agentChat: () => {
      loads++;
      return chat as unknown as ReturnType<HostServicesLoaders["agentChat"]>;
    },
  });
  const kept = () => {};
  const dropped = () => {};
  services.agentChat.addListener(kept);
  services.agentChat.addListener(dropped);
  services.agentChat.removeListener(dropped);
  Assert.equal(loads, 0, "the host's listener does not load the conversations at its start");
  services.load("agentChat");
  Assert.equal(loads, 1, "the after-startup step loads them");
  Assert.deepEqual([...listening], [kept], "and the listener the host still has follows them");
  const late = () => {};
  services.agentChat.addListener(late);
  services.agentChat.removeListener(kept);
  Assert.deepEqual([...listening], [late], "once loaded, listeners go straight through");
});

add_task(async function test_a_service_that_fails_to_load_does_the_least() {
  const services = createHostServices(HERE);
  services.provideLoaders({
    agentKeys: () => {
      throw new Error("a module that did not load");
    },
    isAgentDownload: () => {
      throw new Error("a module that did not load");
    },
    // A module whose export is not the service: refused at load, as it would be when provided.
    agentCli: () =>
      ({ find: async () => [] }) as unknown as ReturnType<HostServicesLoaders["agentCli"]>,
  });
  Assert.equal(
    await services.agentKeys.hint("p", "https://example.com/v1"),
    null,
    "no key is known (M46)",
  );
  await Assert.rejects(
    services.agentKeys.set("p", "sk-test-0000abcd", "https://example.com/v1"),
    /no key can be stored/,
    "and the command that needed it fails with its reason",
  );
  Assert.equal(
    services.isAgentDownload({ source: { url: "https://example.com/a" }, target: {} }),
    true,
    "every download counts as an agent's: the picker opens, retries, unblocks and follows none " +
      "(M11)",
  );
  Assert.equal(services.agentCli.enabled, false, "no agent CLI is offered");
  Assert.equal(
    services.agentCli.noneFound(),
    "agent CLIs are not available before Vimma has started",
    "and the window says why",
  );
});

add_task(function test_each_loader_is_provided_once() {
  const services = createHostServices(HERE);
  const loader = () => FAKES.agentKeys;
  services.provideLoaders({ agentKeys: loader });
  services.provideLoaders({ agentKeys: loader });
  Assert.throws(
    () => services.provideLoaders({ agentKeys: () => FAKES.agentKeys }),
    /agentKeys is already provided/,
    "another loader is refused",
  );
  Assert.throws(
    () => services.provide({ agentKeys: FAKES.agentKeys }),
    /agentKeys is already provided/,
    "and so is the service itself",
  );
  Assert.throws(
    () =>
      services.provideLoaders({
        configRefused: () => FAKES.configRefused,
      } as unknown as Partial<HostServicesLoaders>),
    /configRefused is not loaded lazily/,
    "only the agent's services take a loader",
  );
  Assert.throws(
    () =>
      services.provideLoaders({
        agentChat: "AgentChat",
      } as unknown as Partial<HostServicesLoaders>),
    /agentChat's loader must be a function/,
    "a loader is a function",
  );
  const other = createHostServices("chrome://browser/content/vimma/vimma.js");
  Assert.throws(
    () => other.provideLoaders({ agentKeys: loader }),
    /only chrome:\/\/browser\/content\/vimma\/vimma\.js provides/,
    "only the window script hands over loaders",
  );
});

add_task(function test_a_module_that_asks_for_its_own_service_while_loading_keeps_the_listeners() {
  const services = createHostServices(HERE);
  const chat: Record<string, unknown> = { ...createHostServices(HERE).agentChat };
  const listening: Set<() => void> = new Set();
  chat.addListener = (l: () => void) => listening.add(l);
  chat.list = () => [{ id: 1, running: false, budget: null }];
  let inner: unknown = null;
  services.provideLoaders({
    agentChat: () => {
      // As a module's top-level code would, before its export exists.
      inner = services.agentChat.list();
      return chat as unknown as ReturnType<HostServicesLoaders["agentChat"]>;
    },
  });
  const kept = () => {};
  services.agentChat.addListener(kept);
  services.load("agentChat");
  Assert.deepEqual(inner, [], "the call made while it loads gets the unprovided answer");
  Assert.deepEqual([...listening], [kept], "the loaded service still gets the host's listener");
  Assert.equal(services.agentChat.list().length, 1, "and is the one served afterwards");
});

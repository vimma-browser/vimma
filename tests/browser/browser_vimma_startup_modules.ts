/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Vimma modules loaded before the first window's first paint stay under the number
// startup-modules.json records (docs/specs/startup-lazy-modules.md, behaviour 2, decision 7).
// The manifest sets browser.startup.record, so vimma.js loads StartupSnapshot, which copies the
// loaded modules at that paint: what this start loaded, whatever earlier tests loaded since.

"use strict";

const { StartupSnapshot } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/StartupSnapshot.sys.mjs",
);

const VIMMA_URL = "chrome://browser/content/vimma/";
const RECORD = "startup-modules.json";
/** The one module of about/ the window loads: it registers the four about pages. */
const REGISTRAR = "about/about-pages.sys.mjs";

interface Ratchet {
  limit: number;
  modules: string[];
}

async function firstPaintRecord(): Promise<Ratchet> {
  const response = await fetch(getRootDirectory(gTestPath) + RECORD);
  return ((await response.json()) as { firstPaint: Ratchet }).firstPaint;
}

/** The Vimma modules of the snapshot, relative to vimma/, without the snapshot's own. */
function vimmaModules(snapshot: readonly string[]): string[] {
  return snapshot
    .filter((url) => url.startsWith(VIMMA_URL))
    .map((url) => url.slice(VIMMA_URL.length))
    .filter((m) => m !== StartupSnapshot.MODULE)
    .sort();
}

add_task(async function the_modules_before_first_paint_stay_under_the_ratchet() {
  const snapshot = StartupSnapshot.modules;
  Assert.ok(
    snapshot !== null,
    "the first window's first paint was recorded (browser.startup.record)",
  );
  const loaded = vimmaModules(snapshot ?? []);
  const record = await firstPaintRecord();
  const known = new Set(record.modules);
  const added = loaded.filter((m) => !known.has(m));
  Assert.ok(loaded.length > 0, "the snapshot lists Vimma's modules");
  Assert.lessOrEqual(
    loaded.length,
    record.limit,
    `Vimma modules before the first paint, at most ${record.limit} (${RECORD}); new since ` +
      `the record: ${added.join(", ") || "none"}`,
  );
});

// Behaviour 3, for the about pages (decision 3): only their registrar loads before the first
// paint; about:vimma's and the tutorial's own modules wait for the page or `:bug`.
add_task(async function no_about_page_or_tutor_module_loads_before_first_paint() {
  const loaded = vimmaModules(StartupSnapshot.modules ?? []);
  Assert.ok(loaded.includes(REGISTRAR), "the registrar loads");
  Assert.deepEqual(
    loaded.filter((m) => (m.startsWith("about/") && m !== REGISTRAR) || m.startsWith("tutor/")),
    [],
    "no other module of about/ or tutor/ loads before the first paint",
  );
});

// docs/specs/agent-help.md behaviour 1: the guide's documents, its search and its commands load on
// the first `:help <words>`, `:guide` or about:vimma-guide, never before the first paint.
add_task(async function nothing_of_the_guide_loads_before_first_paint() {
  const loaded = vimmaModules(StartupSnapshot.modules ?? []);
  Assert.deepEqual(
    loaded.filter((m) =>
      [
        "services/GuideDocs.sys.mjs",
        "host/guide-ops.mjs",
        "core/guide-index.mjs",
        "core/guide-search.mjs",
        "core/guide-page.mjs",
      ].includes(m),
    ),
    [],
    "no module of the guide loads before the first paint",
  );
});

// Behaviour 3, for the built-in agent (decision 5): the window hands the host loaders, so the
// conversations, the CLI and the API keys wait for their first use or the after-startup step.
add_task(async function no_agent_chat_or_keys_module_loads_before_first_paint() {
  const loaded = vimmaModules(StartupSnapshot.modules ?? []);
  Assert.deepEqual(
    loaded.filter((m) => m.startsWith("agent/") && m !== "agent/host-loaders.mjs"),
    [],
    "no module of agent/ but its loaders loads before the first paint",
  );
});

// Behaviour 3 and decision 4 (delivery 4): the agent's chat window is built on `:agent`, and the
// update message and question are registered once the window has started up.
add_task(async function no_agent_chat_window_or_update_line_loads_before_first_paint() {
  const loaded = vimmaModules(StartupSnapshot.modules ?? []);
  Assert.deepEqual(
    loaded.filter((m) => m === "ui/agent-chat.mjs" || m === "host/update-ui.mjs"),
    [],
    "neither the chat window nor the update line loads before the first paint",
  );
});

// Behaviour 3 and decision 6 (delivery 5): the control server, the agent console and CLI, the
// update client, the setup's offer and recorded APIs start in the after-startup step; the agent
// workspace's page guards stay before the first paint (decision 11).
add_task(async function no_control_server_update_setup_or_api_module_loads_before_first_paint() {
  const loaded = vimmaModules(StartupSnapshot.modules ?? []);
  const guards = ["ctl/AgentPages.sys.mjs", "ctl/AgentDownloads.sys.mjs", "ctl/agent-errors.mjs"];
  Assert.deepEqual(
    loaded.filter(
      (m) =>
        (m.startsWith("ctl/") && !guards.includes(m)) ||
        (m.startsWith("agent/") && m !== "agent/host-loaders.mjs") ||
        m.startsWith("updates/") ||
        m.startsWith("setup/") ||
        m === "services/ApiHost.sys.mjs" ||
        m === "services/ApiRecorder.sys.mjs",
    ),
    [],
    "no module of the control server, the agent, updates, the setup or recorded APIs",
  );
  Assert.ok(loaded.includes("ctl/AgentPages.sys.mjs"), "the agent workspace's pages are guarded");
});

// Decision 1 and behaviour 5: the step runs once the first window has started up, and starts the
// control server's module, the agent console and the update client whatever the prefs say.
add_task(async function the_after_startup_step_starts_the_control_server_and_updates() {
  await TestUtils.waitForCondition(
    () =>
      [
        "ctl/VimmaControl.sys.mjs",
        "ctl/AgentConsole.sys.mjs",
        "updates/VimmaUpdates.sys.mjs",
      ].every((m) => Cu.isESModuleLoaded(VIMMA_URL + m)),
    "the after-startup step loaded the control server, the console and the update client",
  );
  Assert.ok(window.gBrowserInit.delayedStartupFinished, "after the window's delayed startup");
});

// Decision 1: the conversations' module clears what a crash left (agent-chat-v2 V26) and runs
// `keep_days` at every start, so the after-startup step loads it once the window is up.
add_task(async function the_conversations_load_after_startup() {
  await TestUtils.waitForCondition(
    () => Cu.isESModuleLoaded("chrome://browser/content/vimma/agent/AgentChat.sys.mjs"),
    "the conversations load once the first window has started up",
    // The idle task waits at most 5 s past the window's delayed startup (vimma.js); a loaded
    // runner may reach this test sooner.
    100,
    200,
  );
  Assert.ok(true, "loaded after the first paint, with no use of the agent");
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/tutor.md, Delivery 2: `:tutor [N]`, `:tutorial` and about:vimma-tutor behind
// vimma.feature.tutor, the contents list and lesson 1 with its scroll ticks, the progress prefs,
// the private-window and agent-workspace rules, `state.tutor`, and a page no web page or agent can
// open, that listens for no key and only observes.

"use strict";

/* global waitUntil, runCommandLine, focusContent, waitForNotice -- from head.js */
/* global Components -- the component registrar, which says whether the page is registered */

const { AboutVimma } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/about/AboutVimma.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { validateMessage } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/control.mjs",
);

const FEATURE = "vimma.feature.tutor";
const DONE = "vimma.tutor.done";
const OPENED = "vimma.tutor.opened";
const PAGE = "about:vimma-tutor";
const CONTRACT = "@mozilla.org/network/protocol/about;1?what=vimma-tutor";

/** @param {MozTabbrowserTab} t */
const isPage = (t) => t.linkedBrowser.currentURI.specIgnoringRef === PAGE;
/** @param {Window} [win] */
const pageTabs = (win = window) =>
  [.../** @type {BrowserWindow} */ (win).gBrowser.tabs].filter(isPage);

/**
 * The page's document once it has drawn. It loads in the parent process, so the browser has
 * its document.
 * @param {MozTabbrowserTab} tab
 */
async function pageOf(tab) {
  const browser = tab.linkedBrowser;
  await waitUntil(
    () => isPage(tab) && browser.contentDocument?.documentElement?.dataset.ready === "true",
    "the tutorial drew its lessons",
  );
  return /** @type {Document} */ (browser.contentDocument);
}

/** The focused window's state, checked against the protocol as the server sends it. */
function state() {
  const result = VimmaControl._commands.state();
  const v = validateMessage(
    { type: "response", id: 1, ok: true, result },
    { kind: "response", command: "state" },
  );
  Assert.ok(v.valid, `the state follows the protocol: ${v.errors.join("; ")}`);
  return result;
}

/** @param {Document} doc */
const ticked = (doc) => (doc.documentElement.dataset.ticked ?? "").split(" ").filter(Boolean);

/**
 * The lesson whose heading is nearest the top of the page's view.
 * @param {Document} doc
 */
function lessonInView(doc) {
  const win = /** @type {Window} */ (doc.defaultView);
  const top = (/** @type {Element} */ el) => Math.abs(el.getBoundingClientRect().top);
  const sections = [...doc.querySelectorAll("section[data-lesson]")];
  const contents = /** @type {Element} */ (doc.getElementById("tutor-contents"));
  if (win.scrollY === 0) return "contents";
  const near = sections.sort((a, b) => top(a) - top(b))[0];
  return near && top(near) < top(contents) ? near.getAttribute("data-lesson") : "contents";
}

/** Whether ctrl+b ? lists the tutor row: opens the help overlay, reads, closes it. */
async function helpShowsTutor() {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("?", { shiftKey: true });
  const help = () =>
    /** @type {HTMLDialogElement | null} */ (document.getElementById("vimma-help"));
  await waitUntil(() => help()?.open, "the help overlay opens");
  const row = /** @type {HTMLElement | null} */ (help()?.querySelector('[data-action="tutor"]'));
  const shown = !!row && BrowserTestUtils.isVisible(row);
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !help()?.open, "the help overlay closes");
  return shown;
}

/** The command line's completions for what is typed, then the line closed. */
async function completionsOf(/** @type {string} */ typed) {
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString(typed);
  const names = () =>
    [...document.querySelectorAll("#vimma-cmdline [role=option] .vimma-cmdline-name")].map(
      (n) => n.textContent,
    );
  await TestUtils.waitForTick();
  await TestUtils.waitForTick();
  const seen = names();
  EventUtils.synthesizeKey("KEY_Escape");
  return seen;
}

/** Back to one tab, the progress forgotten. */
function tidy() {
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  }
  Services.prefs.clearUserPref(DONE);
  Services.prefs.clearUserPref(OPENED);
}

/**
 * Opens the page with `:tutor` from a fresh tab and returns it, drawn and with focus.
 * @param {string} [line]
 */
async function openTutor(line = "tutor") {
  await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.com/");
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, (url) => url.startsWith(PAGE), true);
  await runCommandLine(line);
  const tab = await opened;
  const doc = await pageOf(tab);
  await focusContent(tab.linkedBrowser);
  return { tab, doc };
}

add_task(async function with_the_feature_off_there_is_no_command_page_or_row() {
  Assert.strictEqual(
    Services.prefs.getDefaultBranch("").getBoolPref(FEATURE, true),
    false,
    "decision 20: the feature pref defaults to false",
  );
  Assert.ok(!Cc[CONTRACT], "behaviour 7: about:vimma-tutor is not registered");
  Assert.ok(!(await completionsOf("tut")).includes("tutor"), "`:tut` completes to nothing");
  Assert.ok(!(await helpShowsTutor()), "ctrl+b ? lists no tutor row");
  const data = await AboutVimma.collect(window);
  Assert.ok(!data.bindings.some((b) => b.name === "tutor"), "about:vimma lists no tutor action");
  const count = gBrowser.tabs.length;
  await runCommandLine("tutor");
  const error = () =>
    document.querySelector("#vimma-cmdline .vimma-cmdline-error")?.textContent ?? "";
  await waitUntil(() => error().includes('not a command: "tutor"'), ":tutor is unknown");
  EventUtils.synthesizeKey("KEY_Escape");
  Assert.equal(gBrowser.tabs.length, count, "nothing opened");
  Assert.ok(!Services.prefs.prefHasUserValue(OPENED), "nothing recorded");
});

add_task(async function tutor_opens_lesson_one_and_selects_the_open_page() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    Assert.ok(Cc[CONTRACT], "the page exists while the pref is on, with no restart");
    Assert.ok((await completionsOf("tut")).includes("tutor"), "`:tut` completes to tutor");
    Assert.ok(await helpShowsTutor(), "ctrl+b ? lists the tutor row");
    const data = await AboutVimma.collect(window);
    Assert.ok(
      data.bindings.some((b) => b.name === "tutor"),
      "about:vimma lists the action",
    );

    const { tab, doc } = await openTutor();
    Assert.equal(doc.title, "Vimma tutorial", "the page's title");
    Assert.deepEqual(
      [...doc.querySelectorAll("#tutor-contents h2")].map((h) => h.textContent),
      ["On the page: Vim-style keys", "In the window: tmux-style keys"],
      "behaviour 8: the contents list in two halves",
    );
    Assert.equal(
      doc.querySelectorAll("#tutor-contents li[data-lesson]").length,
      8,
      "it names the eight lessons",
    );
    const lesson = /** @type {HTMLElement} */ (doc.getElementById("lesson-1"));
    Assert.equal(lesson.getAttribute("aria-labelledby"), "lesson-1-title", "a region, named");
    Assert.stringContains(lesson.textContent ?? "", "Move through a page from the keyboard.");
    Assert.equal(
      lesson.querySelectorAll("[data-step]").length,
      2,
      "lesson 1's two steps, from the lesson table",
    );
    Assert.ok(
      [...lesson.querySelectorAll("kbd")].some((k) => k.textContent === "G"),
      "behaviour 10: the keys in force, as <kbd>",
    );
    await waitUntil(() => lessonInView(doc) === "1", "behaviour 1: it opens at lesson 1");
    Assert.equal(Services.prefs.getBoolPref(OPENED, false), true, "decision 13: it was opened");
    Assert.deepEqual(state().tutor, { done: [], ticked: [] }, "state.tutor: nothing done yet");

    // From another tab of the workspace, :tutor selects the page rather than opening another.
    await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.com/?other");
    Assert.strictEqual(state().tutor, null, "another page: state.tutor is null");
    await runCommandLine("tutorial");
    await waitUntil(() => gBrowser.selectedTab === tab, ":tutorial selects the open page");
    Assert.equal(pageTabs().length, 1, "one tutorial tab");

    // A lesson out of range is an error that names the range, and opens nothing.
    await runCommandLine("tutor 9");
    await waitForNotice(':tutor: no lesson "9": the lessons are 1 to 8');
    Assert.equal(pageTabs().length, 1, "still one tutorial tab");
  } finally {
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function the_page_listens_for_no_key_and_runs_no_host_command() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    const { doc } = await openTutor();
    const win = /** @type {Window} */ (doc.defaultView);
    const targets = [win, doc, doc.documentElement, doc.body];
    for (const target of targets) {
      const keys = Services.els
        .getListenerInfoFor(/** @type {EventTarget} */ (target))
        .filter((l) => /^key/.test(l.type));
      Assert.deepEqual(
        keys.map((l) => l.type),
        [],
        `behaviour 9: no key listener on ${target}`,
      );
    }
    const csp = doc.querySelector('meta[http-equiv="Content-Security-Policy"]');
    Assert.stringContains(
      csp?.getAttribute("content") ?? "",
      "default-src 'none'; script-src chrome:",
      "decision 17: the start page's policy",
    );
  } finally {
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function scrolling_to_the_bottom_and_back_ticks_lesson_one() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    const { doc } = await openTutor();
    const announce = /** @type {HTMLElement} */ (doc.getElementById("tutor-announce"));
    Assert.equal(announce.getAttribute("role"), "status", "ticks are announced politely");
    let said = 0;
    const watch = new /** @type {Window} */ (doc.defaultView).MutationObserver(() => said++);
    watch.observe(announce, { childList: true, characterData: true, subtree: true });
    const step = (/** @type {string} */ id) =>
      /** @type {HTMLElement} */ (doc.querySelector(`#lesson-1 [data-step="${id}"] .tutor-done`));
    Assert.ok(!BrowserTestUtils.isVisible(step("bottom")), "no tick before the practice");

    EventUtils.synthesizeKey("G", { shiftKey: true });
    await waitUntil(() => ticked(doc).includes("1.bottom"), "G reached the bottom: ticked");
    Assert.ok(BrowserTestUtils.isVisible(step("bottom")), "behaviour 11: the word done shows");
    Assert.equal(step("bottom").textContent, "done");
    Assert.stringContains(announce.textContent ?? "", "Lesson 1", "the tick is announced");
    Assert.deepEqual(state().tutor, { done: [], ticked: ["1.bottom"] }, "state.tutor follows");
    const once = said;

    // Scrolling about at the bottom announces nothing more.
    EventUtils.synthesizeKey("k");
    EventUtils.synthesizeKey("G", { shiftKey: true });
    await TestUtils.waitForTick();
    Assert.equal(said, once, "a tick is announced once");

    EventUtils.synthesizeKey("g");
    EventUtils.synthesizeKey("g");
    await waitUntil(() => ticked(doc).includes("1.top"), "gg came back to the top: ticked");
    await waitUntil(() => Services.prefs.getStringPref(DONE, "") === "1", "lesson 1 is finished");
    Assert.ok(
      BrowserTestUtils.isVisible(
        /** @type {HTMLElement} */ (
          doc.querySelector('#tutor-contents li[data-lesson="1"] .tutor-done')
        ),
      ),
      "the contents list marks lesson 1 done",
    );
    Assert.stringContains(announce.textContent ?? "", "Lesson 1 done");
    Assert.deepEqual(state().tutor, { done: [1], ticked: ["1.bottom", "1.top"] });
  } finally {
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function progress_is_kept_across_a_reopen() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    Services.prefs.setStringPref(DONE, "1");
    const { doc } = await openTutor();
    Assert.ok(
      BrowserTestUtils.isVisible(
        /** @type {HTMLElement} */ (
          doc.querySelector('#tutor-contents li[data-lesson="1"] .tutor-done')
        ),
      ),
      "lesson 1 shows done from the pref",
    );
    Assert.deepEqual(ticked(doc), ["1.bottom", "1.top"], "its steps show done");
    // The lesson after the highest finished one is not on the page yet: the contents list.
    await waitUntil(() => lessonInView(doc) === "contents", "it opens at the contents list");
    await runCommandLine("tutor 1");
    await waitUntil(() => lessonInView(doc) === "1", ":tutor 1 scrolls to lesson 1");
    // An unreadable value reads as nothing finished.
    tidy();
    Services.prefs.setStringPref(DONE, "x,1");
    const again = await openTutor();
    Assert.deepEqual(ticked(again.doc), [], "nothing done");
    await waitUntil(() => lessonInView(again.doc) === "1", "and it opens at lesson 1");
  } finally {
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function a_remapped_key_shows_after_config_toml_is_read_again() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  const file = PathUtils.join(PathUtils.tempDir, `vimma-tutor-${Date.now()}.toml`);
  await IOUtils.writeUTF8(file, "");
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", file],
      ["vimma.config.pollMs", 600000],
    ],
  });
  try {
    await ConfigHost.reload();
    const { doc } = await openTutor();
    const bottomStep = () => doc.querySelector('#lesson-1 [data-step="bottom"]')?.textContent ?? "";
    Assert.stringContains(bottomStep(), "press G to go to the bottom", "the default");
    await IOUtils.writeUTF8(file, '[keys]\nscroll_bottom = "Z"\n\n[unbind]\nnormal = ["G"]\n');
    await ConfigHost.reload();
    await waitUntil(
      () => bottomStep().includes("press Z to go to the bottom"),
      "behaviour 10: redrawn with the key in force",
    );
  } finally {
    tidy();
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await SpecialPowers.popPrefEnv();
    await IOUtils.remove(file);
  }
});

add_task(async function a_private_window_reads_and_writes_no_progress() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  Services.prefs.setStringPref(DONE, "1");
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    const opened = BrowserTestUtils.waitForNewTab(
      priv.gBrowser,
      (url) => url.startsWith(PAGE),
      true,
    );
    // A new window focuses its address bar, which would take the keys as a search.
    await SimpleTest.promiseFocus(priv);
    priv.gBrowser.selectedBrowser.focus();
    await runCommandLine("tutor", priv);
    const tab = await opened;
    const doc = await pageOf(tab);
    Assert.deepEqual(ticked(doc), [], "behaviour 14: no progress read");
    await waitUntil(() => lessonInView(doc) === "1", "it opens at lesson 1");
    Assert.ok(!Services.prefs.prefHasUserValue(OPENED), "the page's opening is not recorded");
    await SimpleTest.promiseFocus(tab.linkedBrowser);
    EventUtils.synthesizeKey("G", { shiftKey: true }, priv);
    await waitUntil(() => ticked(doc).includes("1.bottom"), "the steps tick in a private window");
    EventUtils.synthesizeKey("g", {}, priv);
    EventUtils.synthesizeKey("g", {}, priv);
    await waitUntil(() => ticked(doc).includes("1.top"), "and the lesson finishes");
    Assert.equal(Services.prefs.getStringPref(DONE), "1", "behaviour 14: no progress written");
  } finally {
    await BrowserTestUtils.closeWindow(priv);
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function from_the_agent_workspace_the_page_opens_where_the_user_came_from() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  const ww = /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));
  const agent = /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
  const home = /** @type {ContainedWorkspace} */ (
    WorkspaceStore.addWorkspace({ name: "tutor-home", color: "green", icon: "tree" })
  );
  try {
    ww.switchTo({ id: home.id });
    await waitUntil(() => ww.model.active === home.id, "tutor-home is shown");
    ww.switchTo({ id: agent.id });
    await waitUntil(() => ww.model.active === agent.id, "the agent workspace is shown");
    await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.org/?agent");
    const opened = BrowserTestUtils.waitForNewTab(gBrowser, (url) => url.startsWith(PAGE), true);
    await runCommandLine("tutor");
    const tab = await opened;
    Assert.equal(ww.model.active, home.id, "behaviour 15: it switched to the workspace before");
    Assert.equal(tab.userContextId, home.userContextId, "the page is in that workspace");
    Assert.equal(gBrowser.selectedTab, tab, "and selected");
    Assert.ok(
      !pageTabs().some((t) => t.userContextId === agent.userContextId),
      "no tutorial tab in the agent workspace",
    );
  } finally {
    ww.switchTo({
      id: /** @type {ContainedWorkspace} */ (WorkspaceStore.definitions.workspaces[0]).id,
    });
    tidy();
    await WorkspaceStore.deleteWorkspace(home.id, { confirmed: true });
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function web_content_and_agents_cannot_open_the_page() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    Assert.ok(Cc[CONTRACT], "the page exists while the pref is on");
    const web = Services.scriptSecurityManager.createContentPrincipal(
      Services.io.newURI("https://example.com/"),
      {},
    );
    Assert.throws(
      () =>
        Services.scriptSecurityManager.checkLoadURIWithPrincipal(
          web,
          Services.io.newURI(PAGE),
          Ci.nsIScriptSecurityManager.DISALLOW_INHERIT_PRINCIPAL,
        ),
      /NS_ERROR_DOM_BAD_URI/,
      "decision 17: a web page cannot link to it",
    );
    const module = Cc[CONTRACT].getService(Ci.nsIAboutModule);
    const flags = module.getURIFlags(Services.io.newURI(PAGE));
    Assert.equal(flags & Ci.nsIAboutModule.URI_SAFE_FOR_UNTRUSTED_CONTENT, 0, "not web-safe");
    Assert.equal(flags & Ci.nsIAboutModule.MAKE_LINKABLE, 0, "not linkable");
    Assert.equal(
      flags &
        (Ci.nsIAboutModule.URI_MUST_LOAD_IN_CHILD |
          Ci.nsIAboutModule.URI_CAN_LOAD_IN_PRIVILEGEDABOUT_PROCESS |
          Ci.nsIAboutModule.URI_MUST_LOAD_IN_EXTENSION_PROCESS),
      0,
      "in the parent process only",
    );

    // A web page that frames it gets no tutorial in the frame.
    const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.com/");
    const framed = await SpecialPowers.spawn(tab.linkedBrowser, [PAGE], async (page) => {
      const frame = content.document.createElement("iframe");
      frame.src = page;
      content.document.body.append(frame);
      // A blocked load leaves the frame on its initial about:blank, which never fires `load`
      // for the tutorial; give it time to have loaded, then look.
      await new Promise((resolve) => content.setTimeout(resolve, 1000));
      let href;
      try {
        href = frame.contentWindow?.location.href ?? "";
      } catch {
        href = "cross-origin";
      }
      return { href, title: frame.contentDocument?.title ?? null };
    });
    Assert.notEqual(framed.title, "Vimma tutorial", "the frame shows no tutorial");
    Assert.ok(!framed.href.startsWith(PAGE), `the frame did not load the page (${framed.href})`);

    const open = validateMessage({
      type: "request",
      id: 1,
      command: "agent-open",
      args: { url: PAGE },
    });
    Assert.deepEqual(
      open.errors,
      ["url scheme must be http or https"],
      "decision 18: an agent cannot open it",
    );
  } finally {
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function turning_the_pref_off_unregisters_the_page() {
  // Cc caches what it looked up, so the registrar is asked.
  const registered = () =>
    Components.manager.QueryInterface(Ci.nsIComponentRegistrar).isContractIDRegistered(CONTRACT);
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  Assert.ok(registered(), "on: registered");
  await SpecialPowers.popPrefEnv();
  Assert.ok(!registered(), "off again: gone, with no restart");
});

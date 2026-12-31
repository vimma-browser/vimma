/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/tutor.md, Delivery 2: `:tutor [N]`, `:tutorial` and about:vimma-tutor (on with
// no pref since Delivery 6), the contents list and lesson 1 with its scroll ticks, the progress prefs,
// the private-window and agent-workspace rules, `state.tutor`, and a page no web page or agent can
// open, that listens for no key and only observes. Lessons 2 to 4: browser_vimma_tutor_lessons.ts.

"use strict";

/* global waitUntil, runCommandLine, waitForNotice -- from head.js */
/* global Components -- the component registrar, which says whether the page is registered */
/* global DONE, OPENED, TUTOR_PAGE, pageTabs, pageOf, state, ticked, lessonInView, tidy,
   openTutor -- from head_vimma_tutor.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_tutor.js", this);

const { AboutVimma } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/about/AboutVimma.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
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

const CONTRACT = "@mozilla.org/network/protocol/about;1?what=vimma-tutor";
/** The pref the tutorial stayed behind until Delivery 6 (decision 20). */
const FORMER_FEATURE = "vimma.feature.tutor";

/** Whether ctrl+b ? lists the tutor row: opens the help overlay, reads, closes it. */
async function helpShowsTutor() {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("?", { shiftKey: true });
  const help = () => document.getElementById("vimma-help") as HTMLDialogElement | null;
  await waitUntil(() => help()?.open, "the help overlay opens");
  const row = help()?.querySelector('[data-action="tutor"]') as HTMLElement | null | undefined;
  const shown = !!row && BrowserTestUtils.isVisible(row);
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !help()?.open, "the help overlay closes");
  return shown;
}

/** The command line's completions for what is typed, then the line closed. */
async function completionsOf(typed: string) {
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

add_task(async function the_tutorial_is_there_with_no_pref() {
  // Delivery 6 removed vimma.feature.tutor (decision 20): no default is left, and a value an
  // earlier build's profile kept, even false, hides nothing.
  Assert.equal(
    Services.prefs.getDefaultBranch("").getPrefType(FORMER_FEATURE),
    Ci.nsIPrefBranch.PREF_INVALID,
    "the feature pref has no default",
  );
  await SpecialPowers.pushPrefEnv({ set: [[FORMER_FEATURE, false]] });
  try {
    const registered = () =>
      Components.manager.QueryInterface(Ci.nsIComponentRegistrar).isContractIDRegistered(CONTRACT);
    Assert.ok(registered(), "about:vimma-tutor is registered");
    Assert.ok((await completionsOf("tut")).includes("tutor"), "`:tut` completes to tutor");
    Assert.ok(await helpShowsTutor(), "ctrl+b ? lists the tutor row");
    const data = await AboutVimma.collect(window);
    Assert.ok(
      data.bindings.some((b) => b.name === "tutor"),
      "about:vimma lists the action",
    );
    const { doc } = await openTutor();
    Assert.equal(doc.title, "Vimma tutorial", ":tutor opens the page");
  } finally {
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function tutor_opens_lesson_one_and_selects_the_open_page() {
  try {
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
      [
        "On the page: move, follow links, type and go somewhere",
        "In the window: the prefix, tabs, panes and workspaces",
        "Every day: find, copy, the side panel and bookmarks",
        "To read: your keys, colours and where next",
      ],
      "behaviour 8: the contents list in two halves, and the later lessons' parts (26 and 29)",
    );
    Assert.equal(
      doc.querySelectorAll("#tutor-contents li[data-lesson]").length,
      14,
      "it names the fourteen lessons",
    );
    // Behaviour 8: a line between the halves, and one after lesson 8, the end of the second,
    // that names the lessons below and links to the guide, the page's one address out of the
    // browser (behaviour 17), which lesson 14 links to as well.
    const after = (n: number) => doc.getElementById(`lesson-${n}`)?.nextElementSibling;
    Assert.stringContains(after(4)?.textContent ?? "", "read and follow pages", "after lesson 4");
    Assert.stringContains(after(4)?.textContent ?? "", "second half is the window");
    Assert.stringContains(after(8)?.textContent ?? "", "the lessons below", "after lesson 8");
    Assert.ok(after(8)?.querySelector("a[href^='https:']"), "a link in the line after lesson 8");
    Assert.equal(after(14), null, "and no line after the last lesson");
    const out = new Set(
      [...doc.querySelectorAll("a[href]")]
        .map((a) => a.getAttribute("href") ?? "")
        .filter((href) => !href.startsWith("#")),
    );
    Assert.deepEqual(
      [...out],
      ["https://github.com/vimma-browser/vimma/blob/main/docs/guide.md"],
      "one address out, the guide",
    );
    const lesson = doc.getElementById("lesson-1") as HTMLElement;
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
    await runCommandLine("tutor 15");
    await waitForNotice(':tutor: no lesson "15": the lessons are 1 to 14');
    Assert.equal(pageTabs().length, 1, "still one tutorial tab");
  } finally {
    tidy();
  }
});

add_task(async function the_page_listens_for_no_key_and_runs_no_host_command() {
  try {
    const { doc } = await openTutor();
    const win = doc.defaultView as Window;
    const targets = [win, doc, doc.documentElement, doc.body];
    for (const target of targets) {
      const keys = Services.els
        .getListenerInfoFor(target as EventTarget)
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
  }
});

add_task(async function scrolling_to_the_bottom_and_back_ticks_lesson_one() {
  try {
    const { doc } = await openTutor();
    const announce = doc.getElementById("tutor-announce") as HTMLElement;
    Assert.equal(announce.getAttribute("role"), "status", "ticks are announced politely");
    let said = 0;
    const watch = new (doc.defaultView as Window).MutationObserver(() => said++);
    watch.observe(announce, { childList: true, characterData: true, subtree: true });
    const step = (id: string) =>
      doc.querySelector(`#lesson-1 [data-step="${id}"] .tutor-done`) as HTMLElement;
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
        doc.querySelector('#tutor-contents li[data-lesson="1"] .tutor-done') as HTMLElement,
      ),
      "the contents list marks lesson 1 done",
    );
    Assert.stringContains(announce.textContent ?? "", "Lesson 1 done");
    Assert.deepEqual(state().tutor, { done: [1], ticked: ["1.bottom", "1.top"] });
  } finally {
    tidy();
  }
});

add_task(async function progress_is_kept_across_a_reopen() {
  try {
    Services.prefs.setStringPref(DONE, "1");
    const { doc } = await openTutor();
    Assert.ok(
      BrowserTestUtils.isVisible(
        doc.querySelector('#tutor-contents li[data-lesson="1"] .tutor-done') as HTMLElement,
      ),
      "lesson 1 shows done from the pref",
    );
    Assert.deepEqual(ticked(doc), ["1.bottom", "1.top"], "its steps show done");
    await waitUntil(() => lessonInView(doc) === "2", "it opens at the lesson after it");
    await runCommandLine("tutor 1");
    await waitUntil(() => lessonInView(doc) === "1", ":tutor 1 scrolls to lesson 1");
    // Past the first version's lessons, the first day's (behaviour 27).
    tidy();
    Services.prefs.setStringPref(DONE, "1,8");
    const ninth = await openTutor();
    await waitUntil(() => lessonInView(ninth.doc) === "9", "past lesson 8, it opens at lesson 9");
    // Past the last lesson: the contents list (behaviour 1).
    tidy();
    Services.prefs.setStringPref(DONE, "1,10");
    const eleventh = await openTutor();
    await waitUntil(
      () => lessonInView(eleventh.doc) === "11",
      "past lesson 10, it opens lesson 11",
    );
    tidy();
    Services.prefs.setStringPref(DONE, "1,11");
    const later = await openTutor();
    await waitUntil(() => lessonInView(later.doc) === "contents", "it opens at the contents list");
    // An unreadable value reads as nothing finished.
    tidy();
    Services.prefs.setStringPref(DONE, "x,1");
    const again = await openTutor();
    Assert.deepEqual(ticked(again.doc), [], "nothing done");
    await waitUntil(() => lessonInView(again.doc) === "1", "and it opens at lesson 1");
  } finally {
    tidy();
  }
});

add_task(async function a_remapped_key_shows_after_config_toml_is_read_again() {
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
    await IOUtils.remove(file);
  }
});

add_task(async function a_private_window_reads_and_writes_no_progress() {
  Services.prefs.setStringPref(DONE, "1");
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    const opened = BrowserTestUtils.waitForNewTab(
      priv.gBrowser,
      (url) => url.startsWith(TUTOR_PAGE),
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
  }
});

add_task(async function from_the_agent_workspace_the_page_opens_where_the_user_came_from() {
  const ww = WindowWorkspaces.get(window) as LiveWorkspaces;
  const agent = WorkspaceStore.agent as ContainedWorkspace;
  const home = WorkspaceStore.addWorkspace({
    name: "tutor-home",
    color: "green",
    icon: "tree",
  }) as ContainedWorkspace;
  try {
    ww.switchTo({ id: home.id });
    await waitUntil(() => ww.model.active === home.id, "tutor-home is shown");
    ww.switchTo({ id: agent.id });
    await waitUntil(() => ww.model.active === agent.id, "the agent workspace is shown");
    await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.org/?agent");
    const opened = BrowserTestUtils.waitForNewTab(
      gBrowser,
      (url) => url.startsWith(TUTOR_PAGE),
      true,
    );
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
      id: (WorkspaceStore.definitions.workspaces[0] as ContainedWorkspace).id,
    });
    tidy();
    await WorkspaceStore.deleteWorkspace(home.id, { confirmed: true });
  }
});

add_task(async function web_content_and_agents_cannot_open_the_page() {
  try {
    Assert.ok(Cc[CONTRACT], "the page is registered");
    const web = Services.scriptSecurityManager.createContentPrincipal(
      Services.io.newURI("https://example.com/"),
      {},
    );
    Assert.throws(
      () =>
        Services.scriptSecurityManager.checkLoadURIWithPrincipal(
          web,
          Services.io.newURI(TUTOR_PAGE),
          Ci.nsIScriptSecurityManager.DISALLOW_INHERIT_PRINCIPAL,
        ),
      /NS_ERROR_DOM_BAD_URI/,
      "decision 17: a web page cannot link to it",
    );
    // An extension's page has a content principal too.
    const extension = Services.scriptSecurityManager.createContentPrincipal(
      Services.io.newURI("moz-extension://0d1e3a52-7d3f-4b3a-9d6e-2f6c1b2a9e10/page.html"),
      {},
    );
    Assert.throws(
      () =>
        Services.scriptSecurityManager.checkLoadURIWithPrincipal(
          extension,
          Services.io.newURI(TUTOR_PAGE),
          Ci.nsIScriptSecurityManager.DISALLOW_INHERIT_PRINCIPAL,
        ),
      /NS_ERROR_DOM_BAD_URI/,
      "nor can an extension's page",
    );
    const module = Cc[CONTRACT].getService(Ci.nsIAboutModule);
    const flags = module.getURIFlags(Services.io.newURI(TUTOR_PAGE));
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
    await SpecialPowers.spawn(tab.linkedBrowser, [TUTOR_PAGE], async (page) => {
      const frame = content.document.createElement("iframe");
      frame.src = page;
      content.document.body.append(frame);
      // A refused load leaves the frame on its initial about:blank and fires no load for the
      // tutorial; give a load time to have happened.
      await new Promise((resolve) => content.setTimeout(resolve, 1000));
    });
    // Read from the parent, which sees the frame's document whatever its origin.
    const frames = tab.linkedBrowser.browsingContext?.children ?? [];
    Assert.equal(frames.length, 1, "the page made its frame");
    const shown = frames[0]?.currentURI?.spec ?? "";
    Assert.ok(!shown.startsWith(TUTOR_PAGE), `the frame did not load the tutorial (${shown})`);
    Assert.ok(
      !frames.some((f) => f.currentWindowGlobal?.documentPrincipal?.isSystemPrincipal),
      "no frame of the web page has the system principal",
    );

    const open = validateMessage({
      type: "request",
      id: 1,
      command: "agent-open",
      args: { url: TUTOR_PAGE },
    });
    Assert.deepEqual(
      open.errors,
      ["url scheme must be http or https"],
      "decision 18: an agent cannot open it",
    );
  } finally {
    tidy();
  }
});

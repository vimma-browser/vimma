/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/keyboard-logins.md behaviours 16 and 17, decisions 22 and 23 (security M93,
// K19). From the user's login key until a manager's list there closes, every agent
// command on that tab is refused as `in-use`: a password manager may draw its list of logins in
// the page's own document, where it is page content to every agent tool. While the guard is on, Esc reaches the page before Vimma leaves insert, so
// the manager closes its list; Esc in an extension's frame reaches the frame the same way.
//
// The fixture add-on stands in for KeePassXC-Browser (1.10.4.1, content/autocomplete.js): its
// content script draws a list of two logins in a closed shadow root of the page when the
// username field takes focus, fills a login when one is clicked, and closes the list on a
// trusted Escape keydown in the field. The login key here is Firefox's saved-login path, which
// focuses the username field.

"use strict";

/* global focusContent -- from head.js */
/* global waitUntil -- from head.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */
/* global Client -- from head_vimma_control.js */
/* global FRAME_PAGE, frameAddonFrame, clickInFrame -- from head_vimma_extension_frames.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_extension_frames.js",
  this,
);

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);
const { LoginManagerParent } = ChromeUtils.importESModule(
  "resource://gre/modules/LoginManagerParent.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);

const MAC = { mac: Services.appinfo.OS === "Darwin" };
const LIST_ADDON_ID = "login-list@vimma.test";
const ESC_FRAME_ADDON_ID = "esc-frame@vimma.test";
const FILLING = "the user is filling a login in this tab in Vimma; try again shortly";
const ROOT = getRootDirectory(gTestPath).replace("chrome://mochitests/content", "");
/**
 * @param {string} [mode] the fixture's layout (file_vimma_login_form.html)
 * @param {string} [hash] `#refocus`: the fixture add-on's Esc handler focuses the search field
 */
const page = (mode = "", hash = "") =>
  `https://example.com${ROOT}file_vimma_login_form.html${mode ? `?${mode}` : ""}${hash}`;
const SLOW = `https://example.com${ROOT}file_vimma_agent_slow.sjs?wait=3000`;

const mode = () => VimmaHost.status(window).mode;
const agent = () => /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
const ww = () => /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));
const mainId = () =>
  /** @type {string} */ (
    ww().model.workspaces.find((/** @type {WorkspaceState} */ w) => w.name === "main")?.id
  );
const idOf = (/** @type {MozTabbrowserTab} */ tab) => String(tab.linkedBrowser.browserId);
const popup = () =>
  /** @type {AutoCompletePopupElement} */ (
    /** @type {unknown} */ (document.getElementById("PopupAutoComplete"))
  );

/** The guard's module, read when a task needs its test hook. */
const guard = () =>
  ChromeUtils.importESModule("chrome://browser/content/vimma/host/login-guard.mjs").LoginGuard;

/** @type {ReturnType<typeof ExtensionTestUtils.loadExtension> | null} */
let listAddon = null;

/**
 * The fixture manager: its list is two buttons in a closed shadow root after the username
 * field, as KeePassXC-Browser draws its own; the page's root says whether it is drawn
 * (`data-fixture-list`) and how many trusted Escape keydowns the field had (`data-escapes`).
 */
async function installListAddon() {
  const ext = ExtensionTestUtils.loadExtension({
    manifest: {
      browser_specific_settings: { gecko: { id: LIST_ADDON_ID } },
      content_scripts: [
        { matches: ["https://example.com/*file_vimma_login_form.html*"], js: ["content.js"] },
      ],
    },
    files: {
      "content.js": `
        const user = document.getElementById("user");
        const pass = document.getElementById("pass");
        const root = document.documentElement;
        let host = null;
        const close = () => {
          host?.remove();
          host = null;
          root.setAttribute("data-fixture-list", "closed");
        };
        if (user) {
          root.setAttribute("data-fixture-list", "closed");
          root.setAttribute("data-escapes", "0");
          user.addEventListener("focus", () => {
            if (host) return;
            host = document.createElement("div");
            const shadow = host.attachShadow({ mode: "closed" });
            for (const [name, secret] of [["ada@example.com", "s1"], ["grace@example.com", "s2"]]) {
              const b = document.createElement("button");
              b.textContent = name;
              b.addEventListener("click", () => {
                user.value = name;
                pass.value = secret;
                close();
              });
              shadow.append(b);
            }
            user.after(host);
            root.setAttribute("data-fixture-list", "open");
          });
          user.addEventListener("keydown", (e) => {
            if (!e.isTrusted || e.key !== "Escape") return;
            root.setAttribute("data-escapes", String(Number(root.getAttribute("data-escapes")) + 1));
            close();
            // A page whose Esc handler moves focus to another field, then keeps its process busy
            // for a moment, so that its reply to the key comes late.
            if (location.hash === "#refocus") {
              document.getElementById("search").focus();
              const until = Date.now() + 1000;
              while (Date.now() < until);
            }
          });
          // A page whose script moves focus to its button while the user types in the field.
          if (location.hash === "#steal") {
            user.addEventListener("input", () => document.getElementById("submit").focus());
          }
          // As KeePassXC-Browser: a click outside the field closes the list.
          document.addEventListener("click", (e) => {
            if (e.isTrusted && e.target !== user) close();
          });
        }
      `,
    },
  });
  await ext.startup();
  return ext;
}

/** @param {string} origin @param {string} user @param {string} pass */
async function saveLogin(origin, user, pass) {
  const login = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
  login.init(origin, origin, null, user, pass, "user", "pass");
  await Services.logins.addLoginAsync(login);
}

/** Resolves once Firefox's password manager has processed a form of example.com. */
function formProcessed() {
  return new Promise((resolve) => {
    LoginManagerParent.setListenerForTests(
      (/** @type {string} */ msg, /** @type {unknown} */ data) => {
        const bc = /** @type {{ browsingContext?: CanonicalBrowsingContext } | undefined} */ (data)
          ?.browsingContext;
        if (msg !== "FormProcessed") return;
        if (bc?.currentWindowGlobal?.documentPrincipal?.host !== "example.com") return;
        LoginManagerParent.setListenerForTests(null);
        resolve(undefined);
      },
    );
  });
}

/**
 * A tab of the agent workspace with `url`, brought forward by the user, its page focused and
 * in normal mode.
 * @param {string} url
 * @param {boolean} [form]  wait for Firefox's password manager to see the page's login form
 */
async function openAgentTab(url, form = true) {
  const processed = form ? formProcessed() : null;
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  ww().switchTo({ id: agent().id });
  gBrowser.selectedTab = tab;
  await waitUntil(() => gBrowser.selectedTab === tab, "the agent tab is in front");
  // Firefox's password manager looks at a background tab's forms once it is shown.
  await processed;
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => mode() === "normal", "normal mode");
  return tab;
}

/** An agent connection with a grant for its session. */
async function grantedAgent() {
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name: "login-guard-agent" } });
  // The grant is made on a read of the agent's page, so its site is the task's and a later open
  // of it runs under the grant (docs/specs/agent-task-sites.md T3).
  const first = gBrowser.tabs.find((t) => t.userContextId === agent().userContextId);
  const id = first
    ? c.request("agent-read", { tab: String(first.linkedBrowser.browserId) })
    : c.request("agent-tabs", {});
  await waitUntil(() => AgentGate.waiting.length > 0, "the first call asks");
  AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
    kind: "grant",
    minutes: null,
  });
  Assert.ok((await c.response(id)).ok, "the agent is granted the session");
  return c;
}

/** The fixture list's state in `tab`'s page. @param {MozTabbrowserTab} tab */
function listState(tab) {
  return SpecialPowers.spawn(tab.linkedBrowser, [], () => ({
    list: content.document.documentElement.getAttribute("data-fixture-list"),
    escapes: Number(content.document.documentElement.getAttribute("data-escapes")),
    user: /** @type {HTMLInputElement} */ (content.document.getElementById("user")).value,
  }));
}

/** The login key, ctrl+b s, its default. */
function pressTheKey() {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("s");
}

/** The key, then the fixture's list drawn and the tab in insert mode. @param {MozTabbrowserTab} tab */
async function pressTheKeyForTheList(tab) {
  pressTheKey();
  await waitUntil(async () => (await listState(tab)).list === "open", "the manager draws its list");
  await waitUntil(() => mode() === "insert", "the key puts the tab in insert mode");
}

/**
 * Asserts that `r` is the login guard's refusal: denied as in-use, with its own text.
 * @param {ControlMessage} r @param {string} what
 */
function assertWaits(r, what) {
  Assert.ok(!r.ok, `${what} is refused`);
  Assert.equal(r.error?.code, "denied", `${what}: denied`);
  Assert.equal(r.error?.reason, "in-use", `${what}: as in-use, which every agent client words`);
  Assert.equal(r.error?.message, FILLING, `${what}: says the user is filling a login`);
}

/** Every agent command that names a tab, on `tab`. @param {MozTabbrowserTab} tab @param {string} label */
function everyTabCommand(tab, label) {
  const tabArg = idOf(tab);
  return /** @type {[string, object][]} */ ([
    ["agent-read", { tab: tabArg }],
    ["agent-elements", { tab: tabArg }],
    ["agent-screenshot", { tab: tabArg }],
    ["agent-activate", { tab: tabArg, label }],
    ["agent-fill", { tab: tabArg, fields: [{ label, value: "x" }] }],
    ["agent-hover", { tab: tabArg, label }],
    ["agent-keys", { tab: tabArg, keys: "j" }],
    ["agent-console", { tab: tabArg }],
    ["agent-bookmarklet", { tab: tabArg, name: "fixture" }],
    ["agent-show", { tab: tabArg }],
    ["agent-open", { tab: tabArg, url: page("none") }],
    ["agent-close", { tab: tabArg }],
  ]);
}

/** Labels of the agent's element list by their text. @param {Client} c @param {MozTabbrowserTab} tab */
async function labels(c, tab) {
  const r = await c.call("agent-elements", { tab: idOf(tab) });
  Assert.ok(r.ok, "vimma_elements runs");
  /** @type {Record<string, string>} */
  const by = {};
  for (const line of r.result.elements.split("\n").slice(1, -1)) {
    const e = JSON.parse(line);
    if ("label" in e) by[e.text || e.name || e.caption] = e.label;
  }
  return by;
}

/** Closes Firefox's own list of logins if it is open, as its row's mouse would. */
async function closeFirefoxList() {
  if (popup().state !== "open") return;
  const hidden = BrowserTestUtils.waitForPopupEvent(popup(), "hidden");
  popup().hidePopup();
  await hidden;
}

/** Leaves insert mode and closes Firefox's list, as a task's end. @param {MozTabbrowserTab} tab */
async function done(tab) {
  await closeFirefoxList();
  if (mode() === "insert") {
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => mode() === "normal", "back in normal mode");
  }
  ww().switchTo({ id: mainId() });
  BrowserTestUtils.removeTab(tab);
}

add_setup(async function () {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["signon.rememberSignons", true],
      ["signon.autofillForms", false],
      // Firefox's password manager handles a form only after a paint that follows the event, and
      // waits for the next paint again for an event that comes after the first paint
      // (LoginManagerChild #handleEventOnceReady): on a static page none may come, and the
      // FormProcessed wait never ended (the macOS job, signon.debug's log). This test pref, which
      // Firefox keeps for its own tests, waits for the document's readiness and visibility only.
      ["signon.testOnlyNotWaitForPaint", true],
    ],
  });
  await saveLogin("https://example.com", "ada@example.com", "s1");
  // Vimma's default keys: the login key is ctrl+b s (keyboard-logins decision 14).
  VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  // Before the add-on loads: the harness checks that its extensions were unloaded in the order
  // the cleanups were registered.
  registerCleanupFunction(async () => {
    try {
      guard()._setWaitForTests(null);
    } catch {
      // Not built: nothing to restore.
    }
    LoginManagerParent.setListenerForTests(null);
    VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
    await listAddon?.unload();
    await Services.logins.removeAllUserFacingLoginsAsync();
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    await VimmaControl.settled();
    ww().switchTo({ id: mainId() });
    while (gBrowser.tabs.length > 1) {
      gBrowser.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
    }
  });
  listAddon = await installListAddon();
});

add_task(async function every_agent_command_on_the_tab_waits_while_the_user_fills_a_login() {
  const tab = await openAgentTab(page());
  const c = await grantedAgent();
  const before = await labels(c, tab);
  Assert.ok(before["log in"], "before the key the agent lists the page");
  Assert.ok(!before["ada@example.com"], "and no list of logins is drawn yet");

  await pressTheKeyForTheList(tab);
  for (const [command, args] of everyTabCommand(tab, before["log in"])) {
    const r = await c.call(command, args);
    assertWaits(r, command);
    Assert.equal(AgentGate.waiting.length, 0, `${command}: nothing is asked`);
  }
  const after = await listState(tab);
  Assert.equal(after.user, "", "no login was filled for the agent");
  Assert.ok(tab.isConnected, "the tab is still open");
  Assert.equal(gBrowser.selectedTab, tab, "and still the one in front");
  const tabs = await c.call("agent-tabs", {});
  Assert.ok(tabs.ok, "a command that names no tab runs");

  c.close();
  await done(tab);
});

/** The id of the focused element of `tab`'s page, or "". @param {MozTabbrowserTab} tab */
function focusedId(tab) {
  return SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    content.document.hasFocus() ? (content.document.activeElement?.id ?? "") : "",
  );
}

add_task(async function esc_closes_the_managers_list_and_ends_the_wait() {
  const tab = await openAgentTab(page());
  const c = await grantedAgent();
  await pressTheKeyForTheList(tab);
  await waitUntil(() => popup().state === "open", "Firefox's own list is open too");
  assertWaits(await c.call("agent-elements", { tab: idOf(tab) }), "agent-elements");

  // Firefox's list takes the first Esc and withholds it from the page
  // (nsFormFillController::KeyDown); a second one, pressed for the user, reaches the field.
  const start = Date.now();
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => mode() === "normal", "one Esc returns to normal mode");
  await waitUntil(
    async () => (await listState(tab)).list === "closed",
    "the manager closed its list",
  );
  Assert.less(Date.now() - start, 3000, "on the page's reply, not the 5 s fallback");
  Assert.equal((await listState(tab)).escapes, 1, "the field had one Esc");
  Assert.notEqual(popup().state, "open", "Firefox's list is closed");
  await waitUntil(async () => (await focusedId(tab)) !== "user", "the field lost focus");

  const by = await labels(c, tab);
  Assert.ok(by["log in"], "the agent's tools work again");
  Assert.ok(!by["ada@example.com"], "and the list of logins is gone");
  Assert.equal(mode(), "normal", "still normal mode");

  c.close();
  await done(tab);
});

add_task(async function a_page_that_focuses_a_field_on_esc_stays_in_normal_mode() {
  // K4 and K19: the page has the Esc first, and its handler focuses another field while it runs
  // the user's key; the tab still leaves insert, and the field loses focus.
  const tab = await openAgentTab(page("", "#refocus"));
  await pressTheKeyForTheList(tab);
  await closeFirefoxList();
  EventUtils.synthesizeKey("KEY_Escape");
  // The page's handler focused the search field and still runs: its focus is not the user's.
  await new Promise((resolve) => setTimeout(resolve, 500));
  Assert.equal(mode(), "normal", "normal mode while the page's reply is on its way");
  await waitUntil(async () => (await listState(tab)).list === "closed", "the page had the Esc");
  await waitUntil(async () => (await focusedId(tab)) === "", "no field keeps focus");
  Assert.equal(mode(), "normal", "normal mode");
  await done(tab);
});

add_task(async function a_click_out_of_the_field_ends_the_wait() {
  const tab = await openAgentTab(page());
  const c = await grantedAgent();
  await pressTheKeyForTheList(tab);
  await closeFirefoxList();
  assertWaits(await c.call("agent-read", { tab: idOf(tab) }), "agent-read");
  // The user's click on the page outside the field: the manager closes its list on it.
  EventUtils.synthesizeMouse(tab.linkedBrowser, 400, 400, {}, window);
  await waitUntil(
    async () => (await listState(tab)).list === "closed",
    "the click closed the list",
  );
  await waitUntil(async () => (await c.call("agent-read", { tab: idOf(tab) })).ok, "the wait ends");
  c.close();
  await done(tab);
});

add_task(async function a_page_moving_focus_while_the_user_types_does_not_end_the_wait() {
  // The page's focus moves while it handles the user's key count as the user's in its own
  // report; only a press or Tab the parent saw ends the wait (M93).
  const tab = await openAgentTab(page("", "#steal"));
  const c = await grantedAgent();
  await pressTheKeyForTheList(tab);
  await closeFirefoxList();
  EventUtils.sendString("a");
  await waitUntil(async () => (await focusedId(tab)) === "submit", "the page moved focus");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  Assert.equal((await listState(tab)).list, "open", "the manager's list is still drawn");
  assertWaits(await c.call("agent-elements", { tab: idOf(tab) }), "agent-elements");
  c.close();
  await done(tab);
});

add_task(async function a_question_asked_before_the_key_is_refused_after_the_yes() {
  const tab = await openAgentTab(page());
  const url = tab.linkedBrowser.currentURI.spec;
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name: "asking-agent" } });
  const list = c.request("agent-elements", { tab: idOf(tab) });
  await waitUntil(() => AgentGate.waiting.length > 0, "the list asks");
  AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, { kind: "once" });
  /** @type {Record<string, string>} */
  const by = {};
  for (const line of (await c.response(list)).result.elements.split("\n").slice(1, -1)) {
    const e = JSON.parse(line);
    if ("label" in e) by[e.text || e.name || e.caption] = e.label;
  }
  const id = c.request("agent-activate", { tab: idOf(tab), label: by["log in"] });
  await waitUntil(() => AgentGate.waiting.length > 0, "the click asks");
  const q = /** @type {AskedQuestion} */ (AgentGate.waiting[0]);

  await pressTheKeyForTheList(tab);
  Assert.equal(AgentGate.waiting[0]?.id, q.id, "the question still waits for the user");
  AgentGate.answer(q.id, { kind: "once" });
  assertWaits(await c.response(id), "agent-activate answered yes after the key");
  Assert.equal(tab.linkedBrowser.currentURI.spec, url, "the form was not sent");
  Assert.equal((await listState(tab)).list, "open", "nothing was clicked");
  const logged = AgentGate.log.find(
    (/** @type {{ tool: string }} */ r) => r.tool === "vimma_activate",
  );
  Assert.equal(logged?.outcome, "in-use", ":mcp log says the click was refused as in-use");

  c.close();
  await done(tab);
});

add_task(async function a_command_running_when_the_key_comes_gets_the_refusal() {
  const tab = await openAgentTab(page());
  const c = await grantedAgent();
  // A load into the tab with its element list; the page answers after 3 s, and the login page
  // stays shown meanwhile.
  const id = c.request("agent-open", { tab: idOf(tab), url: SLOW, elements: true });
  await new Promise((resolve) => setTimeout(resolve, 300));
  await pressTheKeyForTheList(tab);
  assertWaits(await c.response(id), "agent-open that ran across the key");
  c.close();
  await done(tab);
});

add_task(async function another_page_suspends_the_wait_which_holds_only_its_own_tab() {
  const tab = await openAgentTab(page());
  const other = await openAgentTab(page("none"), false);
  gBrowser.selectedTab = tab;
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => mode() === "normal", "normal mode");
  const c = await grantedAgent();

  await pressTheKeyForTheList(tab);
  assertWaits(await c.call("agent-read", { tab: idOf(tab) }), "agent-read");
  const elsewhere = await c.call("agent-read", { tab: idOf(other) });
  Assert.ok(elsewhere.ok, "another agent tab is not held");
  // A tab outside the agent workspace gets the command's own refusal, whatever the user does
  // there: the wait tells an agent nothing of the user's other tabs.
  ww().switchTo({ id: mainId() });
  const processed = formProcessed();
  const mine = await BrowserTestUtils.openNewForegroundTab(gBrowser, page());
  await processed;
  await focusContent(mine.linkedBrowser);
  await waitUntil(() => mode() === "normal", "normal mode in the user's own tab");
  await pressTheKeyForTheList(mine);
  const theirs = await c.call("agent-read", { tab: idOf(mine) });
  Assert.equal(theirs.error?.code, "invalid-args", "not a tab of the agent workspace");
  await closeFirefoxList();
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => mode() === "normal", "the user leaves the field");
  BrowserTestUtils.removeTab(mine);
  ww().switchTo({ id: agent().id });
  gBrowser.selectedTab = tab;

  const url = page("none");
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  const read = await c.call("agent-read", { tab: idOf(tab) });
  Assert.ok(read.ok, "another page in the tab holds the wait in abeyance");

  c.close();
  ww().switchTo({ id: mainId() });
  BrowserTestUtils.removeTab(other);
  await done(tab);
});

add_task(async function a_key_that_focuses_no_field_waits_only_a_moment() {
  guard()._setWaitForTests(300);
  const tab = await openAgentTab(page("none"), false);
  const c = await grantedAgent();
  pressTheKey();
  await waitUntil(
    () => document.getElementById("vimma-notice")?.textContent === "no login field on this page",
    "the key says there is no login field",
  );
  Assert.equal(mode(), "normal", "the mode is as it was");
  assertWaits(await c.call("agent-read", { tab: idOf(tab) }), "agent-read right after the key");
  await new Promise((resolve) => setTimeout(resolve, 400));
  const r = await c.call("agent-read", { tab: idOf(tab) });
  Assert.ok(r.ok, "the wait ends when no field took focus");
  guard()._setWaitForTests(null);

  c.close();
  await done(tab);
});

add_task(async function esc_in_an_extensions_frame_reaches_the_frame_first() {
  // Keyboard-logins behaviour 17: a manager's menu in a frame of its own (Bitwarden's
  // overlay/menu-list.js) closes on its own Escape keydown; Vimma still leaves insert and gives
  // focus back to the page, as K17 states.
  const ext = ExtensionTestUtils.loadExtension({
    manifest: {
      browser_specific_settings: { gecko: { id: ESC_FRAME_ADDON_ID } },
      content_scripts: [
        { matches: ["https://example.com/*file_vimma_extension_frame.html*"], js: ["content.js"] },
      ],
      web_accessible_resources: ["menu.html"],
    },
    files: {
      "content.js": `
        const host = document.createElement("div");
        const root = host.attachShadow({ mode: "closed" });
        const frame = document.createElement("iframe");
        frame.src = browser.runtime.getURL("menu.html");
        frame.style = "width: 300px; height: 120px; border: 0";
        root.append(frame);
        document.body.prepend(host);
      `,
      "menu.html": `<!doctype html><meta charset=utf-8><title>menu</title>
        <button id="pick">user@example.com</button><script src="menu.js"></script>`,
      "menu.js": `
        document.addEventListener("keydown", (e) => {
          if (e.isTrusted && e.key === "Escape") browser.test.sendMessage("escape");
        });
      `,
    },
  });
  await ext.startup();
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, FRAME_PAGE);
  const frame = await frameAddonFrame(tab.linkedBrowser);
  await clickInFrame("#pick", frame);
  await waitUntil(() => mode() === "insert", "focus in the extension's frame is insert mode");
  const escaped = ext.awaitMessage("escape");
  const start = Date.now();
  EventUtils.synthesizeKey("KEY_Escape");
  Assert.equal(mode(), "normal", "the Esc returns to normal mode at once");
  await escaped;
  await waitUntil(
    () => Services.focus.focusedContentBrowsingContext === tab.linkedBrowser.browsingContext,
    "and gives focus back to the page",
  );
  Assert.less(Date.now() - start, 3000, "on the frame's reply, not the 5 s fallback");
  BrowserTestUtils.removeTab(tab);
  await ext.unload();
});

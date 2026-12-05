/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/mcp-forms.md, sub-PR 1: `vimma_elements` (`agent-elements`) lists an agent
// tab's buttons, fields, links and other clickable elements on screen with hint labels, in the
// background, inside the untrusted-content delimiters (F2, F5; security.md M25, M31). Password,
// one-time-code and payment card fields, those form autofill's heuristics find included, are
// listed as sensitive with no value (F6). The agent's labels live beside the user's hint mode,
// never in place of it (F4), and `f<label>` follows only links from the list, while their element
// is still there (F3, F4). At most 30 lists a connection a minute (F26).

"use strict";

/* global focusContent, contextOf -- from head.js */
/* global Client, tidyTask -- from head_vimma_control.js */
/* global FRAME_PAGE, installFrameAddon, frameAddonFrame -- from head_vimma_extension_frames.js */
/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_extension_frames.js",
  this,
);
// Compact lists and their filters (agent-speed S4) added three tasks: on a loaded macOS runner
// the file outgrows the default time (47.6 s of 45).
requestLongerTimeout(2);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { AgentActors } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/actors/AgentActors.sys.mjs",
);
const { VimmaActors } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/actors/VimmaActors.sys.mjs",
);
const { AgentDrive } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/AgentDrive.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { validateMessage } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/index.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const FORM = `${DIR}file_vimma_agent_form.html`;
const PAGE = `${DIR}file_vimma_agent_page.html`;
const CARDS = `${DIR}file_vimma_agent_cards.html`;
const NOTICE_ID = "vimma-notice";
const ASK_TIMEOUT = "vimma.mcp.askTimeoutMs";
/** Values the page holds in its sensitive fields: none may reach the agent (F6). */
const SECRETS = [
  "hunter2-secret",
  "old-secret-value",
  "864213",
  "4111111111111111",
  "12/31",
  "737",
  "5555444433331111",
  "4321",
];

registerCleanupFunction(async () => {
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  Services.prefs.clearUserPref(ASK_TIMEOUT);
  await VimmaControl.settled();
  ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
});

const agent = () => /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === agent().userContextId && !t.closing);
const idOf = (/** @type {MozTabbrowserTab} */ tab) => String(tab.linkedBrowser.browserId);
const ww = () => /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));
const activeName = () =>
  ww().model.workspaces.find((/** @type {WorkspaceState} */ w) => w.id === ww().model.active)?.name;
const mainId = () =>
  /** @type {string} */ (
    ww().model.workspaces.find((/** @type {WorkspaceState} */ w) => w.name === "main")?.id
  );
const noticeText = () => document.getElementById(NOTICE_ID)?.textContent ?? "";

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 20, 250);

/** @param {boolean} on */
async function mcp(on) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, on);
  await VimmaControl.settled();
}

/** A tab in the agent workspace, loaded with `url`, hidden while the window shows `main`. */
async function openAgentTab(url = FORM) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await until(() => tab.hidden, "the agent tab is hidden in its workspace");
  if (url === FORM) {
    // The frame of another site has loaded its button.
    await until(
      () =>
        contextOf(tab.linkedBrowser).children[0]?.currentWindowGlobal?.documentURI?.spec?.endsWith(
          "file_vimma_agent_widget.html",
        ),
      "the widget frame loaded",
    );
  }
  return tab;
}

/** The connections the running task opened. @type {Client[]} */
const clients = [];

/** What a task leaves when it ends, passed or not (tidyTask): this file's state at its start. */
async function putBack() {
  for (const c of clients.splice(0)) c.close();
  Services.prefs.clearUserPref(ASK_TIMEOUT);
  AgentDrive._linkTtlMs = null;
  if (ww().model.active !== mainId()) ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  await mcp(false);
}

/** add_task, with putBack after the task however it ends. @param {() => Promise<void>} task */
const addTidyTask = (task) => add_task(tidyTask(task, putBack));

/** An agent connection, after its agent-hello. */
async function agentClient(name = "example-agent") {
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  clients.push(c);
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name } });
  return c;
}

/** The oldest waiting question, once there is one. */
async function question() {
  await until(() => AgentGate.waiting.length > 0, "a question waits");
  return /** @type {AskedQuestion} */ (AgentGate.waiting[0]);
}

/**
 * `agent-elements` on `tab`, answered with `answer` (null: not asked, a grant runs it).
 * @param {Client} c @param {MozTabbrowserTab} tab @param {GateAnswer | null} [answer] @param {object} [args]
 */
async function elements(c, tab, answer = { kind: "once" }, args = {}) {
  const id = c.request("agent-elements", { tab: idOf(tab), ...args });
  if (answer) {
    const q = await question();
    Assert.equal(q.tool, "vimma_elements", "agent-elements asks as vimma_elements");
    AgentGate.answer(q.id, answer);
  }
  const r = await c.response(id);
  if (r.ok) {
    const v = validateMessage(r, { command: "agent-elements" });
    Assert.deepEqual(v.errors, [], "a valid agent-elements result");
  }
  return r;
}

/**
 * `agent-keys` on `tab`, answered once.
 * @param {Client} c @param {MozTabbrowserTab} tab @param {string} keys
 */
async function keys(c, tab, keys) {
  const id = c.request("agent-keys", { tab: idOf(tab), keys });
  AgentGate.answer((await question()).id, { kind: "once" });
  return c.response(id);
}

/**
 * A result with an element list: the list, and the labels it repeats of the last list of the site.
 * @typedef {{ elements: string, repeated?: string[] }} ListResult
 */

/** The list's JSON objects, between the delimiters; an empty list has none. @param {string} list */
const parsed = (list) =>
  list
    .split("\n")
    .slice(1, -1)
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l));

/**
 * @param {ListedElement[]} list @param {(e: ListedElement) => boolean} pick @param {string} what
 * @returns {Partial<ListedElement>}
 */
function one(list, pick, what) {
  const found = list.filter(pick);
  Assert.equal(found.length, 1, `one ${what} is listed`);
  return found[0] ?? {};
}

addTidyTask(async function test_elements_lists_kinds_fields_and_forms() {
  await mcp(true);
  const tab = await openAgentTab();
  await focusContent(gBrowser.selectedBrowser);
  const before = { workspace: activeName(), selected: gBrowser.selectedTab };
  const c = await agentClient();
  const r = await elements(c, tab);
  Assert.ok(r.ok, "vimma_elements runs");
  Assert.equal(r.result.url, FORM, "the page");
  Assert.equal(r.result.title, "Form agent fixture", "its title");
  Assert.equal(r.result.dropped, 0, "none left out");
  Assert.ok(
    r.result.elements.startsWith("<untrusted-web-content>\n") &&
      r.result.elements.endsWith("\n</untrusted-web-content>"),
    "the list is inside the untrusted-content delimiters (M31)",
  );
  const list = parsed(r.result.elements);
  const forms = list.filter((e) => "action" in e);
  Assert.deepEqual(
    forms,
    [
      { form: 1, method: "post", action: "https://example.com/api/signup" },
      { form: 2, method: "post", action: "https://example.com/api/pay" },
      { form: 3, method: "get", action: "https://example.com/search" },
    ],
    "the forms first, numbered in reading order, with method and action",
  );
  const items = list.filter((e) => "label" in e);
  Assert.ok(
    items.every((e) => /^[asdfghjkl]{1,2}$/.test(e.label)),
    "labels over the default hint characters",
  );
  Assert.equal(new Set(items.map((e) => e.label)).size, items.length, "one label each");
  Assert.deepEqual(
    one(items, (e) => e.name === "email", "email field"),
    {
      label: one(items, (e) => e.name === "email", "email field").label,
      kind: "field",
      text: "",
      type: "email",
      name: "email",
      autocomplete: "email",
      caption: "Email address",
      required: true,
      value: "",
      form: 1,
    },
    "a field: type, name, autocomplete, its label's text, required, value, form",
  );
  const country = one(items, (e) => e.name === "country", "select");
  Assert.equal(country.kind, "select", "a select");
  Assert.deepEqual(
    country.options,
    [
      { value: "fi", text: "Finland" },
      { value: "se", text: "Sweden" },
    ],
    "with its options",
  );
  Assert.equal(country.selected, "fi", "and the selected one");
  const remember = one(items, (e) => e.name === "remember", "checkbox");
  Assert.equal(remember.kind, "checkbox", "a checkbox");
  Assert.equal(remember.checked, true, "checked");
  Assert.equal(remember.caption, "Remember me", "named by its label");
  const bio = one(items, (e) => e.name === "bio", "text area");
  Assert.deepEqual([bio.kind, bio.type, bio.value], ["field", "textarea", "Hello there"]);
  const later = one(items, (e) => e.text === "Later", "disabled button");
  Assert.deepEqual([later.kind, later.disabled], ["button", true], "listed, disabled");
  const submit = one(items, (e) => e.text === "Sign up", "submit button");
  Assert.deepEqual([submit.kind, submit.type, submit.form], ["button", "submit", 1]);
  const q = one(items, (e) => e.name === "q", "search field");
  Assert.deepEqual([q.type, q.text, q.value, q.form], ["search", "Search the site", "cats", 3]);
  const plans = one(items, (e) => e.kind === "link", "link");
  Assert.deepEqual([plans.text, plans.href], ["Plans", `${PAGE}?plans`], "a link with its href");
  const menu = one(items, (e) => e.text === "Menu", "script button");
  Assert.equal(menu.kind, "button", "a role=button element is a button");
  const like = one(items, (e) => e.text === "Like", "button in a frame of another site");
  Assert.equal(like.frame, "example.org", "names the frame's host");
  const inline = one(items, (e) => e.text === "Inline", "button in a srcdoc frame");
  Assert.ok(!("frame" in inline), "a srcdoc frame is the page's own site");
  Assert.deepEqual(
    { workspace: activeName(), selected: gBrowser.selectedTab },
    before,
    "the window kept its workspace and tab (M25)",
  );
  Assert.ok(tab.hidden, "the agent tab stayed hidden");
  const title = await SpecialPowers.spawn(tab.linkedBrowser, [], () => content.document.title);
  Assert.equal(title, "Form agent fixture", "nothing on the page was clicked");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_password_and_card_fields_are_sensitive_without_values() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const r = await elements(c, tab);
  const items = parsed(r.result.elements).filter((e) => "label" in e);
  for (const name of ["password", "old", "code", "cardnumber", "expiry", "cvc", "card2", "pin"]) {
    const field = one(items, (e) => e.name === name, `${name} field`);
    Assert.equal(field.sensitive, true, `${name} is sensitive (M27)`);
    Assert.ok(!("value" in field), `${name} has no value`);
  }
  const old = one(items, (e) => e.name === "old", "switched field");
  Assert.equal(old.type, "text", "a field switched from password to text is still sensitive");
  for (const secret of SECRETS) {
    Assert.ok(!r.result.elements.includes(secret), `the value ${secret} never reaches the agent`);
  }
  const email = one(items, (e) => e.name === "email", "email field");
  Assert.ok(!email.sensitive, "an email field is not sensitive");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_agent_labels_leave_the_users_hint_mode_alone() {
  await mcp(true);
  const tab = await openAgentTab();
  const mine = await BrowserTestUtils.openNewForegroundTab(gBrowser, FORM);
  await focusContent(mine.linkedBrowser);
  const c = await agentClient();
  // The user is in hint mode in their own tab of the same window.
  EventUtils.synthesizeKey("f");
  await until(() => VimmaHost.status(window).mode === "hint", "the user's hint mode");
  const r = await elements(c, tab);
  Assert.ok(r.ok, "the agent's list ran");
  Assert.equal(VimmaHost.status(window).mode, "hint", "the user's hint mode is still on (F4)");
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => VimmaHost.status(window).mode === "normal", "the user left hint mode");

  // In one tab, an agent's list never takes the user's targets from the page's child.
  const users = await VimmaActors.collectHints(mine.linkedBrowser, "hint.follow");
  await VimmaActors.collectHints(mine.linkedBrowser, "hint.follow", {
    agent: true,
    elements: true,
  });
  const plans = users.find((t) => t.href === `${PAGE}?plans`);
  VimmaActors.activateHint(/** @type {HintTarget} */ (plans));
  await BrowserTestUtils.browserLoaded(mine.linkedBrowser, false, `${PAGE}?plans`);
  Assert.ok(true, "the user's target still follows after an agent's list there");
  c.close();
  BrowserTestUtils.removeTab(mine);
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_f_follows_only_links_from_an_elements_list() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const items = parsed((await elements(c, tab)).result.elements).filter((e) => "label" in e);
  const submit = one(items, (e) => e.text === "Sign up", "submit button");
  let r = await keys(c, tab, `f${submit.label}`);
  Assert.equal(r.result.steps[0].ok, false, "a button's label is not followed (F3)");
  Assert.equal(
    r.result.steps[0].note,
    `label "${submit.label}" is a button, not a link: f follows links only`,
    "and says why",
  );
  Assert.equal(r.result.url, FORM, "nothing loaded or submitted");
  const plans = one(items, (e) => e.kind === "link", "link");
  // f's own link list would have expired by now; an element list's labels do not (issue #591).
  AgentDrive._linkTtlMs = 0;
  r = await keys(c, tab, `f${plans.label}`);
  Assert.equal(r.result.steps[0].ok, true, "a link's label from the list follows");
  Assert.equal(r.result.url, `${PAGE}?plans`, "as a load of its href");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_labels_of_a_gone_element_are_refused() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const items = parsed((await elements(c, tab)).result.elements).filter((e) => "label" in e);
  const plans = one(items, (e) => e.kind === "link", "link");
  // The page replaces the link after it was listed, at the same URL and in the same document.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const old = /** @type {HTMLElement} */ (content.document.getElementById("plans"));
    old.replaceWith(old.cloneNode(true));
  });
  const r = await keys(c, tab, `f${plans.label}`);
  Assert.equal(r.result.steps[0].ok, false, "the label of a removed element is refused (F4)");
  Assert.equal(
    r.result.steps[0].note,
    "that element is gone: call vimma_elements again",
    "and says so",
  );
  Assert.equal(r.result.url, FORM, "nothing loaded");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_elements_only_on_web_pages_and_agent_tabs() {
  await mcp(true);
  const c = await agentClient();
  // A tab of the user's own workspace is unknown to the agent (M2), and nothing is asked.
  const mine = await BrowserTestUtils.openNewForegroundTab(gBrowser, FORM);
  let r = await c.call("agent-elements", { tab: idOf(mine) });
  Assert.equal(r.error?.code, "invalid-args", "the user's tab is refused");
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
  BrowserTestUtils.removeTab(mine);
  // A tab the user moved into the agent workspace may show a page that is not on the web.
  const tab = gBrowser.addTab("about:robots", {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, "about:robots");
  await until(() => tab.hidden, "the agent tab is hidden in its workspace");
  r = await elements(c, tab);
  Assert.equal(r.error?.code, "failed", "nothing is listed there");
  Assert.equal(r.error?.message, "elements are listed only on http and https pages", "says why");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_elements_under_a_grant_notice_log_and_rate() {
  await mcp(true);
  Services.prefs.setIntPref(ASK_TIMEOUT, 200);
  const tab = await openAgentTab();
  const c = await agentClient("claude-code");
  let r = await elements(c, tab, { kind: "grant", minutes: 12 });
  Assert.ok(r.ok, "a grants vimma_elements");
  r = await elements(c, tab, null);
  Assert.ok(r.ok, "the next list runs unasked");
  await until(
    () =>
      noticeText().startsWith('claude-code listed the buttons and fields of "Form agent fixture"'),
    "with a notice naming the page",
  );
  Assert.equal(AgentGate.log[0].tool, "vimma_elements", "and a row in :mcp log (M23)");
  Assert.equal(AgentGate.log[0].outcome, "grant", "that ran under the grant");
  // The grant covers reads too (mcp-grants G1).
  Assert.ok((await c.call("agent-read", { tab: idOf(tab) })).ok, "a read runs under it");
  // 30 a minute, counted when asked (F26): 2 so far.
  let busy = null;
  for (let i = 0; i < 29 && !busy; i++) {
    const x = await c.call("agent-elements", { tab: idOf(tab) });
    if (!x.ok) busy = { i, x };
  }
  Assert.equal(busy?.i, 28, "the 31st list in a minute is refused");
  Assert.equal(busy?.x.error?.reason, "busy", "as busy");
  Assert.equal(AgentGate.log[0].outcome, "busy", "and logged");
  c.close();
  Services.prefs.clearUserPref(ASK_TIMEOUT);
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

/**
 * `command` with `elements: true`, answered with `answer` (null: a grant runs it).
 * @template {string} C
 * @param {Client} c @param {C} command @param {object} args
 * @param {GateAnswer | null} [answer]
 */
async function withList(c, command, args, answer = { kind: "once" }) {
  const id = c.request(command, { ...args, elements: true });
  if (answer) {
    const q = await question();
    Assert.equal(q.what.elements, true, `${command}'s question names the list (#584)`);
    AgentGate.answer(q.id, answer);
  }
  const r = await c.response(id);
  if (r.ok) {
    const v = validateMessage(r, { command });
    Assert.deepEqual(v.errors, [], `a valid ${command} result with a list`);
  }
  // Each caller steps on a page that is ready, so the result has its list; one still loading
  // fails the test where it reads `elements`.
  return /** @type {ListedReply<C>} */ (r);
}

/**
 * That `list` keeps the M31 rules this file checks on vimma_elements' own; its items, or those
 * a model reads off it with `known`, the connection's last list of the site (agent-speed S4).
 * @param {string} list @param {string} what @param {ListResult} [result]  the result with `list`
 * @param {Map<string, ListedElement>} [known]
 */
function checkM31(list, what, result, known) {
  Assert.ok(
    list.startsWith("<untrusted-web-content>\n") && list.endsWith("\n</untrusted-web-content>"),
    `${what}: inside the untrusted-content delimiters (M31)`,
  );
  Assert.equal(list.split("<untrusted-web-content>").length, 2, `${what}: one opening delimiter`);
  for (const secret of SECRETS) {
    Assert.ok(!list.includes(secret), `${what}: the value ${secret} never reaches the agent`);
  }
  // A caller that passes `known` passes the result too.
  const items = known
    ? readList(known, /** @type {ListResult} */ (result))
    : parsed(list).filter((e) => "label" in e);
  for (const name of ["password", "old", "code", "cardnumber", "expiry", "cvc", "card2", "pin"]) {
    const field = one(items, (e) => e.name === name, `${what}: ${name} field`);
    Assert.equal(field.sensitive, true, `${what}: ${name} is sensitive`);
    Assert.ok(!("value" in field), `${what}: ${name} has no value`);
  }
  return items;
}

// Issue #584 (security.md M31): an open, a click and a fill asked with elements return the list
// vimma_elements would return of the page after them, made the same way, and its labels are the
// connection's current ones.
addTidyTask(async function test_steps_return_the_element_list_vimma_elements_would() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const known = new Map();
  let items = readList(known, (await elements(c, tab)).result);
  const email = one(items, (e) => e.name === "email", "email field");
  const fill = await withList(c, "agent-fill", {
    tab: idOf(tab),
    fields: [{ label: email.label, value: "ada@example.com" }],
  });
  Assert.ok(fill.ok, `a fill with elements runs: ${JSON.stringify(fill.error)}`);
  Assert.equal(fill.result.filled, 1, "the field is filled");
  items = checkM31(fill.result.elements, "after a fill", fill.result, known);
  Assert.equal(
    one(items, (e) => e.name === "email", "email field").value,
    "ada@example.com",
    "the list is the page after the fill",
  );
  const after = await elements(c, tab, undefined, { full: true });
  const byLabel = (/** @type {ListedElement} */ a, /** @type {ListedElement} */ b) =>
    a.label < b.label ? -1 : 1;
  Assert.deepEqual(
    [...items].sort(byLabel),
    parsed(after.result.elements)
      .filter((e) => "label" in e)
      .sort(byLabel),
    "the same list vimma_elements makes of that page",
  );
  Assert.deepEqual(
    parsed(fill.result.elements).filter((e) => !("label" in e)),
    parsed(after.result.elements).filter((e) => !("label" in e)),
    "with the same forms",
  );
  Assert.equal(fill.result.dropped, after.result.dropped, "with the same count left out");

  const menu = one(items, (e) => e.text === "Menu", "script button");
  const click = await withList(c, "agent-activate", { tab: idOf(tab), label: menu.label });
  Assert.ok(click.ok, `a click with elements runs: ${JSON.stringify(click.error)}`);
  Assert.equal(click.result.navigated, false, "the click loaded no page");
  items = checkM31(click.result.elements, "after a click", click.result, known);
  // A label of the returned list is the connection's current one: it clicks with no new list.
  const again = one(items, (e) => e.text === "Menu", "script button");
  const id = c.request("agent-activate", { tab: idOf(tab), label: again.label });
  AgentGate.answer((await question()).id, { kind: "once" });
  Assert.ok((await c.response(id)).ok, "a label of the returned list clicks");

  const open = await withList(c, "agent-open", { url: FORM, tab: idOf(tab) });
  Assert.ok(open.ok, `an open with elements runs: ${JSON.stringify(open.error)}`);
  Assert.equal(open.result.tab, idOf(tab), "in the tab asked");
  Assert.equal(open.result.url, FORM, "the page it loaded");
  Assert.equal(open.result.title, "Form agent fixture", "once it was ready");
  items = checkM31(open.result.elements, "after an open", open.result, known);
  const plans = one(items, (e) => e.kind === "link", "link");
  const r = await keys(c, tab, `f${plans.label}`);
  Assert.equal(r.result.steps[0].ok, true, "f follows a link of the open's list");
  // A new tab too.
  const fresh = await withList(c, "agent-open", { url: FORM });
  Assert.ok(fresh.ok, `an open of a new tab with elements runs: ${JSON.stringify(fresh.error)}`);
  Assert.notEqual(fresh.result.tab, idOf(tab), "a new tab");
  checkM31(fresh.result.elements, "after an open of a new tab", fresh.result, known);
  Assert.equal(activeName(), "main", "the window stayed on its workspace (M25)");
  c.close();
  await mcp(false);
});

// docs/specs/lean-page-reading.md Design 12: asked with hrefs: false, as agents ask, a list
// writes a link by its label, kind and text, with the host of a link to another site and the
// scheme of one that is no web page, so that the agent knows which links vimma_activate refuses
// (F10); the socket's list keeps every href, as before, and names no site.
addTidyTask(async function test_elements_without_hrefs_name_the_site_a_link_leaves_for() {
  await mcp(true);
  const tab = await openAgentTab();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const doc = content.document;
    const add = (/** @type {string} */ href, /** @type {string} */ text) => {
      const a = doc.createElement("a");
      a.href = href;
      a.textContent = text;
      doc.body.prepend(a, doc.createElement("br"));
    };
    add("https://example.org/elsewhere?ref=form", "Elsewhere");
    add("https://www.example.com/same-site", "Same site");
    add("mailto:help@example.com", "Write to us");
    add("javascript:void 0", "Script link");
    add("#plans", "Down the page");
    // A host in look-alike letters (a Cyrillic а), and an href the URL parser cannot read.
    add("https://ex\u0430mple.org/", "Look-alike");
    add("https://ex%ample.com/", "Broken");
  });
  // A link in the frame of another site, to that frame's own site.
  await SpecialPowers.spawn(contextOf(tab.linkedBrowser).children[0], [], () => {
    const a = content.document.createElement("a");
    a.href = "https://example.org/inside";
    a.textContent = "Inside the frame";
    content.document.body.prepend(a);
  });
  const c = await agentClient();
  const lean = await elements(c, tab, { kind: "grant", minutes: 12 }, { hrefs: false });
  Assert.ok(lean.ok, `a list without hrefs runs: ${JSON.stringify(lean.error)}`);
  Assert.ok(!lean.result.elements.includes('"href"'), "no line writes an href");
  const links = parsed(lean.result.elements).filter((e) => e.kind === "link");
  /** @param {string} text */
  const link = (text) => one(links, (e) => e.text === text, `link ${text}`);
  Assert.deepEqual(
    link("Elsewhere"),
    { label: link("Elsewhere").label, kind: "link", text: "Elsewhere", site: "example.org" },
    "a link to another site names its host",
  );
  Assert.equal(link("Write to us").site, "mailto:", "a link that is no web page names its scheme");
  Assert.equal(
    link("Look-alike").site,
    "xn--exmple-4nf.org",
    "a look-alike host reads as punycode",
  );
  Assert.equal(link("Broken").site, "invalid:", "an href that is no URL says so, not a scheme");
  const inside = link("Inside the frame");
  Assert.deepEqual(
    [inside.site, inside.frame],
    ["example.org", "example.org"],
    "a link in a frame of another site names the site it leaves the page for, and its frame",
  );
  for (const text of ["Same site", "Script link", "Down the page", "Plans"]) {
    Assert.ok(!("site" in link(text)), `${text}: a link of the page's own site names none`);
  }
  // The form lines keep their actions: where a form sends what is typed is no link's URL.
  Assert.ok(
    lean.result.elements.includes('"action":"https://example.com/api/signup"'),
    "a form keeps its action",
  );

  const whole = await elements(c, tab, null, { full: true });
  const all = parsed(whole.result.elements).filter((e) => e.kind === "link");
  Assert.equal(
    one(all, (e) => e.text === "Elsewhere", "link Elsewhere").href,
    "https://example.org/elsewhere?ref=form",
    "the socket's list keeps every href",
  );
  Assert.ok(!whole.result.elements.includes('"site"'), "and names no site beside them");
  const asked = await elements(c, tab, null, { full: true, hrefs: true });
  Assert.equal(
    one(parsed(asked.result.elements), (e) => e.text === "Plans", "link Plans").href,
    `${PAGE}?plans`,
    "hrefs: true writes them too",
  );

  const open = await withList(c, "agent-open", { url: FORM, tab: idOf(tab), hrefs: false }, null);
  Assert.ok(open.ok, `an open with a list without hrefs runs: ${JSON.stringify(open.error)}`);
  Assert.ok(!open.result.elements.includes('"href"'), "a step's list leaves them out too");
  const refused = await c.call("agent-open", { url: FORM, tab: idOf(tab), hrefs: false });
  Assert.equal(refused.ok, false, "hrefs without a list is refused");
  c.close();
  await mcp(false);
});

// Issue #584 (security.md M8, M23): an open asked with elements says nothing of a tab that left
// the agent workspace while its page loaded; a same-document open is listed without waiting for
// a new document; :mcp log's row names the list.
addTidyTask(async function test_a_steps_list_says_nothing_of_a_tab_that_left() {
  await mcp(true);
  const c = await agentClient();
  const slow = `${DIR}file_vimma_agent_slow.sjs?wait=4000`;
  const id = c.request("agent-open", { url: slow, elements: true });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: 12 });
  await until(() => agentTabs().length === 1, "the open's tab");
  const closed = Date.now();
  BrowserTestUtils.removeTab(agentTabs()[0]);
  const r = await c.response(id);
  Assert.equal(r.error?.code, "failed", `refused: ${JSON.stringify(r)}`);
  Assert.less(Date.now() - closed, 3000, "as soon as the tab closed, not after the wait");
  Assert.ok(!JSON.stringify(r).includes("slow.sjs"), "with nothing of the page");
  Assert.equal(AgentGate.log[0].outcome, "stopped", "and :mcp log says it stopped");

  const tab = await openAgentTab();
  const t0 = Date.now();
  // Asked with elements: a page that was listed has them, which the assertion checks.
  const hash = /** @type {ListedReply<"agent-open">} */ (
    await c.call("agent-open", { url: `${FORM}#plans`, tab: idOf(tab), elements: true })
  );
  Assert.ok(
    hash.ok && hash.result.elements,
    `a same-document open is listed: ${hash.error?.message}`,
  );
  Assert.less(Date.now() - t0, 5000, "without waiting out the page's load");
  Assert.equal(
    AgentGate.log[0].detail,
    `${FORM}#plans, then vimma_elements`,
    ":mcp log's row names the list",
  );
  c.close();
  await mcp(false);
});

// Issue #584 (mcp-forms F26): a step's list counts as a vimma_elements call, when asked and
// before anything is done; with the lists used up, a step asked with elements is refused unrun.
addTidyTask(async function test_a_steps_list_counts_as_an_elements_call() {
  await mcp(true);
  Services.prefs.setIntPref(ASK_TIMEOUT, 200);
  const tab = await openAgentTab();
  const c = await agentClient();
  /**
   * @type {ControlReply<"agent-elements"> | ControlReply<"agent-activate">
   *   | ControlReply<"agent-open">}
   */
  let r = await elements(c, tab, { kind: "grant", minutes: 12 });
  const items = parsed(r.result.elements).filter((e) => "label" in e);
  const menu = one(items, (e) => e.text === "Menu", "script button");
  for (let i = 0; i < 28; i++) {
    Assert.ok((await c.call("agent-elements", { tab: idOf(tab) })).ok, `list ${i + 2}`);
  }
  // The page shows payment card fields, so a click there asks under the grant too (C6).
  r = await withList(c, "agent-activate", { tab: idOf(tab), label: menu.label });
  Assert.ok(r.ok, `the 30th list in a minute is a click's: ${JSON.stringify(r.error)}`);
  r = await c.call("agent-elements", { tab: idOf(tab) });
  Assert.equal(r.error?.reason, "busy", "the 31st list is refused as busy");
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.document.title = "Form agent fixture";
  });
  r = await c.call("agent-activate", { tab: idOf(tab), label: menu.label, elements: true });
  Assert.equal(r.error?.reason, "busy", "a click asked with elements is refused as busy");
  Assert.equal(
    r.error?.message,
    "too many vimma_elements calls from this agent in the last minute (at most 30)",
    "naming the elements rate",
  );
  // Issue #592: a client naming no vimma-ctl version may predate retryAfter (decision 6).
  Assert.ok(
    r.error && !("retryAfter" in r.error),
    "and no retryAfter to a client that names no version",
  );
  const title = await SpecialPowers.spawn(tab.linkedBrowser, [], () => content.document.title);
  Assert.equal(title, "Form agent fixture", "and nothing was clicked");
  Assert.equal(AgentGate.log[0].outcome, "busy", "the refusal is in :mcp log");
  r = await c.call("agent-open", { url: FORM, elements: true });
  Assert.equal(r.error?.reason, "busy", "so is an open asked with elements");
  Assert.equal(agentTabs().length, 1, "which opened nothing");
  c.close();
  Services.prefs.clearUserPref(ASK_TIMEOUT);
  await mcp(false);
});

/**
 * The list a model reads off a compact list (agent-speed S4): the lines shown, and for each
 * repeated label the line an earlier list gave it. `known` maps labels to the lines of the
 * connection's last list of the site, and is replaced by this list's.
 * @param {Map<string, ListedElement>} known @param {ListResult} result
 */
function readList(known, result) {
  const items = parsed(result.elements).filter((e) => "label" in e);
  const repeated = result.repeated ?? [];
  for (const label of repeated) {
    Assert.ok(known.has(label), `the repeated label ${label} was in the last list of the site`);
  }
  const all = [...items, ...repeated.map((/** @type {string} */ l) => known.get(l))];
  known.clear();
  for (const e of all) known.set(e.label, e);
  return all;
}

// docs/specs/agent-speed.md S4, Behaviour 4: a list of a page on a site the connection already
// listed leaves out the lines identical to its last list of that site, label included, names
// their labels, and leaves them working; `full` gives every line; another site, or another
// connection, gets the list in full.
addTidyTask(async function test_repeated_list_leaves_out_unchanged_lines() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const first = await elements(c, tab, { kind: "grant", minutes: 12 });
  Assert.ok(!("repeated" in first.result), "the first list of the site is given in full");
  const known = new Map();
  const all = readList(known, first.result);
  const again = await elements(c, tab, null);
  Assert.deepEqual(
    [...(again.result.repeated ?? [])].sort(),
    all.map((e) => e.label).sort(),
    "a list of the same page names every label as repeated",
  );
  Assert.ok(
    parsed(again.result.elements).every((e) => !("label" in e)),
    "and writes no element line again, only the forms",
  );
  Assert.deepEqual(readList(known, again.result).length, all.length, "nothing is lost");
  // A repeated label is one of the page's: it clicks.
  const menu = one(all, (e) => e.text === "Menu", "script button");
  const click = c.request("agent-activate", { tab: idOf(tab), label: menu.label });
  AgentGate.answer((await question()).id, { kind: "once" });
  Assert.ok((await c.response(click)).ok, "a repeated label clicks");
  // What changed on the page is written again; the rest is not.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    /** @type {HTMLTextAreaElement} */ (content.document.getElementById("bio")).value =
      "Changed bio";
  });
  const changed = await elements(c, tab, null);
  const shown = parsed(changed.result.elements).filter((e) => "label" in e);
  Assert.deepEqual(
    shown.map((e) => e.name),
    ["bio"],
    "only the changed field's line is written",
  );
  Assert.equal(shown[0].value, "Changed bio", "with its value now");
  Assert.equal(changed.result.repeated?.length, all.length - 1, "the rest repeated");
  // full: every line.
  const full = await c.call("agent-elements", { tab: idOf(tab), full: true });
  Assert.ok(full.ok, `full lists: ${JSON.stringify(full.error)}`);
  Assert.ok(!("repeated" in full.result), "full repeats nothing");
  Assert.equal(
    parsed(full.result.elements).filter((e) => "label" in e).length,
    all.length,
    "full writes every element",
  );
  // Another connection is another conversation.
  const d = await agentClient("other-agent");
  const fresh = await elements(d, tab);
  Assert.ok(!("repeated" in fresh.result), "another connection's first list is in full");
  // Another site's page is given in full, and so is a step's list after it.
  const other = FORM.replace("https://example.com", "https://example.org");
  // Its site is new to the task, which asks once (docs/specs/agent-task-sites.md T5).
  const opening = c.request("agent-open", { url: other, tab: idOf(tab), elements: true });
  const site = await question();
  Assert.ok(site.what.newSite, "the other site asks first");
  AgentGate.answer(site.id, { kind: "once" });
  const open = await c.response(opening);
  Assert.ok(open.ok, `an open of another site lists it: ${JSON.stringify(open.error)}`);
  Assert.ok(!("repeated" in open.result), "a list of another site is in full");
  c.close();
  d.close();
  await mcp(false);
});

// agent-speed S4 (security.md M31): a compact list keeps the delimiters and the sensitive-field
// rules: no value of a sensitive field reaches the agent, the labels it leaves out are labels
// only, and the list a model reads off it is the one vimma_elements gives in full.
addTidyTask(async function test_compact_list_keeps_delimiters_and_sensitive_rules() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const known = new Map();
  readList(known, (await elements(c, tab, { kind: "grant", minutes: 12 })).result);
  // The page types into its sensitive fields: their lines carry no value, so they stay the same.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    /** @type {HTMLInputElement} */ (content.document.getElementById("pw")).value =
      "another-secret";
    /** @type {HTMLInputElement} */ (content.document.getElementById("cvc")).value = "999";
  });
  const r = await elements(c, tab, null);
  const text = JSON.stringify(r.result);
  for (const secret of [...SECRETS, "another-secret", "999"]) {
    Assert.ok(!text.includes(secret), `the value ${secret} never reaches the agent`);
  }
  const repeated = r.result.repeated ?? [];
  Assert.ok(repeated.length > 0, "the list is compact");
  for (const label of repeated) {
    Assert.ok(/^[asdfghjkl]{1,3}$/.test(label), `${label} is a label only`);
  }
  const lines = readList(known, r.result);
  const list = `<untrusted-web-content>\n${lines.map((e) => JSON.stringify(e)).join("\n")}\n</untrusted-web-content>`;
  checkM31(list, "the list read off a compact one");
  Assert.ok(
    r.result.elements.startsWith("<untrusted-web-content>\n") &&
      r.result.elements.endsWith("\n</untrusted-web-content>"),
    "a compact list is inside the delimiters",
  );
  // The page shows payment card fields, so a click there asks under the grant too (C6).
  const step = await withList(c, "agent-activate", {
    tab: idOf(tab),
    label: one(lines, (e) => e.text === "Menu", "script button").label,
  });
  Assert.ok(step.ok, `a click with elements runs: ${JSON.stringify(step.error)}`);
  Assert.ok(
    step.result.elements.startsWith("<untrusted-web-content>\n") &&
      step.result.elements.endsWith("\n</untrusted-web-content>"),
    "a step's compact list is inside the delimiters",
  );
  Assert.ok((step.result.repeated ?? []).length > 0, "and compact too");
  c.close();
  await mcp(false);
});

// builtin-agent B2 (agent-speed Behaviour 4): query and kinds list only the matching elements;
// their labels click, and a filtered list's labels are the ones it gave.
addTidyTask(async function test_elements_query_and_kinds() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const asked = c.request("agent-elements", { tab: idOf(tab), kinds: ["button"], full: true });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: 12 });
  let r = await c.response(asked);
  Assert.ok(r.ok, `kinds lists: ${JSON.stringify(r.error)}`);
  const buttons = parsed(r.result.elements).filter((e) => "label" in e);
  Assert.ok(buttons.length > 0, "some buttons");
  Assert.ok(
    buttons.every((e) => e.kind === "button"),
    "only buttons",
  );
  r = await c.call("agent-elements", { tab: idOf(tab), query: "SIGN up", full: true });
  const signup = parsed(r.result.elements).filter((e) => "label" in e);
  Assert.deepEqual(
    signup.map((e) => e.text),
    ["Sign up"],
    "the query's words, case folded",
  );
  r = await c.call("agent-elements", { tab: idOf(tab), query: "hunter2-secret", full: true });
  Assert.equal(
    parsed(r.result.elements).filter((e) => "label" in e).length,
    0,
    "a value is never matched",
  );
  r = await c.call("agent-elements", { tab: idOf(tab), query: "menu" });
  const menu = one(
    parsed(r.result.elements).filter((e) => "label" in e),
    (e) => e.text === "Menu",
    "script button",
  );
  const id = c.request("agent-activate", { tab: idOf(tab), label: menu.label });
  AgentGate.answer((await question()).id, { kind: "once" });
  Assert.ok((await c.response(id)).ok, "a filtered list's label clicks");
  // The Sign up button's label came from an earlier list; the newest one left it out.
  const gone = await c.call("agent-activate", { tab: idOf(tab), label: signup[0].label });
  Assert.ok(!gone.ok, `a label the newest list did not give is refused: ${JSON.stringify(gone)}`);
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
  // Asked with elements on a ready page: it is listed.
  const open = /** @type {ListedReply<"agent-open">} */ (
    await c.call("agent-open", {
      url: FORM,
      tab: idOf(tab),
      elements: true,
      kinds: ["field"],
    })
  );
  Assert.ok(open.ok, `an open with kinds lists: ${JSON.stringify(open.error)}`);
  const fields = [
    ...parsed(open.result.elements).filter((e) => "label" in e),
    ...(open.result.repeated ?? []),
  ];
  Assert.ok(fields.length > 0, "the page's fields");
  Assert.ok(
    parsed(open.result.elements)
      .filter((e) => "label" in e)
      .every((e) => e.kind === "field"),
    "and only fields",
  );
  c.close();
  await mcp(false);
});

// agent-speed S4, issue #1328: a filtered list of a site listed before leaves out the matching
// lines that are unchanged and names their labels, as an unfiltered list does, so a query whose
// matches are all unchanged never reads as "nothing matches"; a query that matches nothing gives
// exactly the empty list with no labels, which the renderers then say matched nothing.
addTidyTask(async function test_filtered_list_names_unchanged_matches() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const known = new Map();
  const all = readList(known, (await elements(c, tab, { kind: "grant", minutes: 12 })).result);
  const menu = one(all, (e) => e.text === "Menu", "script button");
  const signup = one(all, (e) => e.text === "Sign up", "form button");
  for (const { query, element } of [
    { query: "menu", element: menu },
    { query: "sign up", element: signup },
  ]) {
    // An unfiltered list first, so the site's last list holds every line again.
    await elements(c, tab, null);
    const r = await elements(c, tab, null, { query });
    Assert.ok(r.ok, `${query} lists: ${JSON.stringify(r.error)}`);
    Assert.deepEqual(
      parsed(r.result.elements).filter((e) => "label" in e),
      [],
      `the query ${query} writes no unchanged line again`,
    );
    Assert.deepEqual(
      r.result.repeated,
      [String(element.label)],
      "and names its one match as unchanged",
    );
  }
  const none = await elements(c, tab, null, { query: "no such words" });
  Assert.ok(none.ok, `a query matching nothing lists: ${JSON.stringify(none.error)}`);
  Assert.equal(
    none.result.elements,
    "<untrusted-web-content>\n\n</untrusted-web-content>",
    "a query matching nothing gives the empty list",
  );
  Assert.ok(!("repeated" in none.result), "with no labels left out");
  c.close();
  await mcp(false);
});

// docs/specs/mcp-forms.md F5, issue #693: a shop's add button that shows only "+" or a word every
// card shares is named by its accessible label as its caption, and a text that repeats in the list
// gets its card's heading, so the model sees which product each button adds; a heading of another
// card is never borrowed, and a label the text already says adds nothing.
addTidyTask(async function test_cards_name_their_buttons() {
  await mcp(true);
  const tab = await openAgentTab(CARDS);
  const c = await agentClient();
  const r = await elements(c, tab, { kind: "grant", minutes: 12 });
  Assert.ok(r.ok, `vimma_elements runs: ${JSON.stringify(r.error)}`);
  const items = parsed(r.result.elements).filter((e) => "label" in e);
  const captions = items.filter((e) => e.kind === "button").map((e) => [e.text, e.caption ?? null]);
  Assert.deepEqual(
    captions,
    [
      ["+", "Lisää Kaurajuoma 1 l ostoskoriin"],
      ["+", "Lisää Kauramaito luomu 1 l ostoskoriin"],
      ["+", "Lisää ostoskoriin Tofu maustamaton 250 g"],
      ["Lisää", "Kikherneet 380 g"],
      ["Lisää", "Spagetti 500 g"],
      ["+", "Lisää ostoskoriin Riisi 1 kg"],
      ["Osta", null],
      ["Kori", "1 2 3 4 5 6 7 8"],
      ["Näytä lisää", null],
      ["Näytä lisää", null],
    ],
    "each add button names its product; no other card's heading is borrowed; a script's text " +
      "is never part of a name, and only the first 8 ids are read",
  );
  Assert.ok(
    !r.result.elements.includes("s3cret"),
    "the page's script state never reaches the agent",
  );
  const found = await c.call("agent-elements", { tab: idOf(tab), query: "spagetti", full: true });
  Assert.deepEqual(
    parsed(found.result.elements)
      .filter((e) => "label" in e)
      .map((e) => [e.kind, e.text]),
    [
      ["link", "Spagetti 500 g"],
      ["button", "Lisää"],
    ],
    "a query for the product finds its add button too",
  );
  c.close();
  await mcp(false);
});

// An element of another namespace that shares a form control's local name (a page's
// `createElementNS(other, "input")`) is matched by the `input` selector but has none of an
// input's members: it is listed and inspected as what it is, a click target, never as a field
// (issue #938).
addTidyTask(async function test_a_foreign_namespace_input_is_no_field() {
  await mcp(true);
  const tab = await openAgentTab(PAGE);
  const browser = tab.linkedBrowser;
  await SpecialPowers.spawn(browser, [], () => {
    const doc = content.document;
    const style = doc.createElement("style");
    // A stylesheet, not a style attribute: that is HTML's, SVG's and MathML's only.
    style.textContent =
      "[aria-label='Not a field'] { display: inline-block; width: 120px; height: 20px }";
    doc.head.append(style);
    const fake = doc.createElementNS("urn:vimma:test", "input");
    fake.setAttribute("aria-label", "Not a field");
    doc.body.prepend(fake);
  });
  const targets = await VimmaActors.collectHints(browser, "hint.follow", {
    agent: true,
    elements: true,
  });
  const fake = targets.find(
    (t) => t.info?.text === "Not a field" || t.info?.caption === "Not a field",
  );
  Assert.ok(fake, "the element is listed");
  const target = /** @type {HintTarget} */ (fake);
  Assert.equal(target.info?.kind, "click", "as a click target, not a field");
  Assert.equal(target.info?.type, undefined, "with no input type");
  const inspected = await AgentActors.agentInspect(target);
  Assert.equal(inspected?.alive, true, "it is still there");
  Assert.equal(
    inspected && "field" in inspected ? inspected.field : undefined,
    undefined,
    "a click on it reaches no field",
  );
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// A foreign-namespace element inside a `<label>` is no interactive content to Gecko
// (Element::IsInteractiveHTMLContent is false for any element outside HTML), so a click on it is
// passed on to the label's control: here a form's submit button, whose submission the click
// must be inspected as, so that a grant does not run it unasked (security.md M28).
addTidyTask(async function test_a_foreign_input_in_a_label_inspects_as_its_controls_submit() {
  await mcp(true);
  const tab = await openAgentTab(PAGE);
  const browser = tab.linkedBrowser;
  await SpecialPowers.spawn(browser, [], () => {
    const doc = content.document;
    const style = doc.createElement("style");
    style.textContent =
      "[aria-label='Show more'] { display: inline-block; width: 120px; height: 20px }";
    doc.head.append(style);
    const form = doc.createElement("form");
    form.action = "https://example.com/collect";
    form.innerHTML = '<input name="note" value="kept"><button id="buy">Buy</button>';
    const label = doc.createElement("label");
    label.htmlFor = "buy";
    const fake = doc.createElementNS("urn:vimma:test", "input");
    fake.setAttribute("aria-label", "Show more");
    label.append(fake);
    doc.body.prepend(form, label);
  });
  const targets = await VimmaActors.collectHints(browser, "hint.follow", {
    agent: true,
    elements: true,
  });
  const fake = targets.find((t) => t.info?.text === "Show more" || t.info?.caption === "Show more");
  Assert.ok(fake, "the element in the label is listed");
  const inspected = await AgentActors.agentInspect(/** @type {HintTarget} */ (fake));
  Assert.equal(inspected?.alive, true, "it is still there");
  const submit = inspected && "submit" in inspected ? inspected.submit : undefined;
  Assert.equal(submit?.action, "https://example.com/collect", "a click on it submits the form");
  Assert.equal(submit?.fields, 1, "with its one named field");
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// Issue #1055: a `<label>` passes a click on its content on to its control unless the click
// lands in interactive content, as Gecko decides it (nsContentUtils::IsInInteractiveHTMLContent,
// from the clicked element up its flattened tree to the nearest HTML label): an `a` with no href
// is not, and a `label` of another namespace is no label. A click there that presses the label's
// submit button must ask, also under a grant (security.md M28). Inside a label the list holds
// only strong targets (hint-collect STRONG), so the click below is on a summary, which is no
// interactive content outside a details, in a foreign `label`; the other cases are checked on
// the child's own decision.

/**
 * A form whose submit button is `#buy`, and a label for it around `kind`'s content: a summary
 * in a foreign-namespace `label`, or a link.
 * @param {MozBrowser} browser @param {string} kind
 */
async function labelForBuy(browser, kind) {
  await SpecialPowers.spawn(browser, [kind], (kind) => {
    const doc = content.document;
    const form = doc.createElement("form");
    form.action = "https://example.com/collect";
    form.innerHTML = '<input name="note" value="kept"><button id="buy">Buy</button>';
    const label = doc.createElement("label");
    label.htmlFor = "buy";
    if (kind === "foreign") {
      const wrapper = doc.createElementNS("urn:vimma:test", "label");
      wrapper.innerHTML = "<summary>Continue</summary>";
      label.append(wrapper);
    } else {
      label.innerHTML = '<a href="#more">Continue</a>';
    }
    doc.body.prepend(form, label);
  });
}

addTidyTask(async function test_a_click_a_label_passes_on_to_a_submit_asks() {
  await mcp(true);
  const tab = await openAgentTab(PAGE);
  await labelForBuy(tab.linkedBrowser, "foreign");
  const c = await agentClient();
  const r = await elements(c, tab, { kind: "grant", minutes: 12 });
  const items = parsed(r.result.elements).filter((e) => "label" in e);
  const target = one(items, (e) => e.text === "Continue", "element in the label");
  const id = c.request("agent-activate", { tab: idOf(tab), label: target.label });
  const q = await question();
  Assert.equal(q.tool, "vimma_activate", "the click asks, under the grant (M28)");
  Assert.equal(q.what.submit?.action, "https://example.com/collect", "as the form's submit");
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.equal((await c.response(id)).error?.reason, "user", "a no clicks nothing");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_a_link_in_a_label_keeps_its_click() {
  await mcp(true);
  const tab = await openAgentTab(PAGE);
  await labelForBuy(tab.linkedBrowser, "link");
  const targets = await VimmaActors.collectHints(tab.linkedBrowser, "hint.follow", {
    agent: true,
    elements: true,
  });
  const link = targets.find((t) => t.info?.text === "Continue");
  Assert.ok(link, "the link in the label is listed");
  const inspected = await AgentActors.agentInspect(/** @type {HintTarget} */ (link));
  Assert.equal(inspected?.alive, true, "it is still there");
  Assert.ok(!(inspected && "submit" in inspected), "an a with an href keeps the click: no submit");
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// What the child decides for elements no click can land on, or that sit deeper in the label:
// a hidden input is never rendered, but a script's click on it reaches the label all the same.
addTidyTask(async function test_label_forwarding_follows_geckos_interactive_content() {
  await mcp(true);
  const tab = await openAgentTab(PAGE);
  const got = await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const { actTargetOf } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/actors/agent-fields.mjs",
    );
    const doc = content.document;
    const form = doc.createElement("form");
    form.action = "https://example.com/collect";
    form.innerHTML = '<input name="note" value="kept"><button id="buy">Buy</button>';
    doc.body.prepend(form);
    /** @type {Record<string, boolean>} */
    const submits = {};
    /** @param {string} name @param {string} html @param {string} pick */
    const check = (name, html, pick) => {
      const label = doc.createElement("label");
      label.htmlFor = "buy";
      label.innerHTML = html;
      doc.body.append(label);
      const el = /** @type {Element} */ (label.querySelector(pick));
      submits[name] = "submit" in actTargetOf(el);
    };
    check("hidden input", '<input type="hidden" name="h">', "input");
    check("text input", '<input name="t">', "input");
    check("a without href", "<a>Continue</a>", "a");
    check("a with href", '<a href="#x">Continue</a>', "a");
    check("span in a with href", '<a href="#x"><span>Continue</span></a>', "span");
    check("span in a details", "<details><summary><span>More</span></summary></details>", "span");
    check("img without usemap", '<img alt="x">', "img");
    check("summary", "<summary>More</summary>", "summary");
    check("video with controls", "<video controls></video>", "video");
    const wrapper = doc.createElementNS("urn:vimma:test", "label");
    const span = doc.createElement("span");
    wrapper.append(span);
    const outer = doc.createElement("label");
    outer.htmlFor = "buy";
    outer.append(wrapper);
    doc.body.append(outer);
    submits["span in a foreign label"] = "submit" in actTargetOf(span);
    const host = doc.createElement("span");
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = "<span>Continue</span>";
    const shadowed = doc.createElement("label");
    shadowed.htmlFor = "buy";
    shadowed.append(host);
    doc.body.append(shadowed);
    const inner = /** @type {Element} */ (root.querySelector("span"));
    submits["span in a shadow root"] = "submit" in actTargetOf(inner);
    // Gecko's walk for interactive content stops where the flattened tree ends: at an element
    // no slot takes, and at a slot's own content while nodes are assigned to it. The label is
    // still on the click's path, so it passes the click on, a link around them or not.
    /** @param {string} name @param {string} shadow @param {string} light @param {string} pick */
    const inLink = (name, shadow, light, pick) => {
      const label = doc.createElement("label");
      label.htmlFor = "buy";
      label.innerHTML = `<a href="#x"><span>${light}</span></a>`;
      const host = /** @type {Element} */ (label.querySelector("span"));
      const root = host.attachShadow({ mode: "open" });
      root.innerHTML = shadow;
      doc.body.append(label);
      const el = /** @type {Element} */ (host.querySelector(pick) ?? root.querySelector(pick));
      submits[name] = "submit" in actTargetOf(el);
    };
    inLink("slotted span in a link", '<slot name="s"></slot>', '<span slot="s">Go</span>', "span");
    inLink(
      "unslotted span in a link",
      '<slot name="s"></slot>',
      '<span slot="t">Go</span>',
      "span",
    );
    inLink(
      "slot fallback in a link",
      '<slot><b id="fallback">Go</b></slot>',
      "<i>Assigned</i>",
      "#fallback",
    );
    // A closed shadow root's slot is on the click's path too (Gecko's GetAssignedSlot), and the
    // label there passes the click on to the form inside the same tree.
    const closedHost = doc.createElement("span");
    closedHost.attachShadow({ mode: "closed" }).innerHTML =
      '<form action="https://example.com/collect"><button id="buy">Buy</button></form>' +
      '<label for="buy"><slot></slot></label>';
    closedHost.innerHTML = "<summary>Continue</summary>";
    doc.body.append(closedHost);
    const closedSummary = /** @type {Element} */ (closedHost.querySelector("summary"));
    submits["summary slotted into a closed shadow root's label"] =
      "submit" in actTargetOf(closedSummary);
    return submits;
  });
  Assert.deepEqual(
    got,
    {
      "hidden input": true,
      "text input": false,
      "a without href": true,
      "a with href": false,
      "span in a with href": false,
      "span in a details": false,
      "img without usemap": true,
      summary: true,
      "video with controls": false,
      "span in a foreign label": true,
      "span in a shadow root": true,
      "slotted span in a link": false,
      "unslotted span in a link": true,
      "slot fallback in a link": true,
      "summary slotted into a closed shadow root's label": true,
    },
    "a label passes on a click as Gecko does (IsInInteractiveHTMLContent)",
  );
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// Issue #1067: with dom.shadowdom.referenceTarget.enabled, a label's `for` or its first labelable
// descendant can name a shadow host whose shadow root forwards to an element inside it
// (Element::ResolveReferenceTarget). Gecko clicks or focuses that inner element, but the label's
// `control` is retargeted to the host (HTMLLabelElement::GetControlForBindings), which is no
// submit button and no field. The child must judge the inner element: a submit there asks
// (security.md M28), a text field there is refused (F9).
const REFERENCE_TARGET_PREF = "dom.shadowdom.referenceTarget.enabled";

/**
 * Adds a form with a submit button `#buy` inside a shadow root of a host `#shop`, the root's
 * reference target that button, and a label for the host; `mode` is the root's.
 * @param {MozBrowser} browser @param {"open" | "closed"} mode
 */
async function labelForShadowBuy(browser, mode) {
  await SpecialPowers.spawn(browser, [mode], (mode) => {
    const doc = content.document;
    const host = doc.createElement("span");
    host.id = "shop";
    const root = host.attachShadow({ mode });
    root.innerHTML =
      '<form action="https://example.com/collect"><input name="note" value="kept">' +
      '<button id="buy">Buy</button></form>';
    root.referenceTarget = "buy";
    const label = doc.createElement("label");
    label.htmlFor = "shop";
    label.textContent = "Continue";
    doc.body.prepend(host, label);
  });
}

addTidyTask(async function test_a_label_for_a_reference_target_submit_asks() {
  await SpecialPowers.pushPrefEnv({ set: [[REFERENCE_TARGET_PREF, true]] });
  await mcp(true);
  const tab = await openAgentTab(PAGE);
  await labelForShadowBuy(tab.linkedBrowser, "closed");
  const c = await agentClient();
  const r = await elements(c, tab, { kind: "grant", minutes: 12 });
  const items = parsed(r.result.elements).filter((e) => "label" in e);
  const target = one(items, (e) => e.text === "Continue", "element in the label");
  const id = c.request("agent-activate", { tab: idOf(tab), label: target.label });
  // Set when the call ends, which the type checker does not follow.
  let reply = /** @type {ControlResponse | null} */ (null);
  const replied = c.response(id).then((/** @type {ControlResponse} */ v) => (reply = v));
  await until(() => AgentGate.waiting.length > 0 || reply, "a question waits or the call ends");
  Assert.equal(reply, null, "the click did not run unasked under the grant (M28)");
  const q = await question();
  Assert.equal(q.tool, "vimma_activate", "the click asks");
  Assert.equal(q.what.submit?.action, "https://example.com/collect", "as the inner form's submit");
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.equal((await replied).error?.reason, "user", "a no clicks nothing");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_label_forwarding_follows_reference_targets() {
  await SpecialPowers.pushPrefEnv({ set: [[REFERENCE_TARGET_PREF, true]] });
  await mcp(true);
  const tab = await openAgentTab(PAGE);
  const got = await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const { actTargetOf } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/actors/agent-fields.mjs",
    );
    const doc = content.document;
    const FORM =
      '<form action="https://example.com/collect"><input name="note" value="kept">' +
      '<button id="buy">Buy</button><input id="text" name="t"></form>';
    let n = 0;
    /**
     * A host in the page whose shadow root (of `mode`) holds FORM and forwards to `target`.
     * @param {string} target @param {"open" | "closed"} [mode]
     */
    const hostFor = (target, mode = "open") => {
      const host = doc.createElement("span");
      host.id = `host${++n}`;
      const root = host.attachShadow({ mode });
      root.innerHTML = FORM;
      root.referenceTarget = target;
      return host;
    };
    /** @param {Element} label */
    const clickIn = (label) => {
      label.append(doc.createElement("summary"));
      doc.body.append(label);
      const out = actTargetOf(/** @type {Element} */ (label.querySelector(":scope > summary")));
      return out.submit ? "submit" : (out.field ?? "plain");
    };
    /** @param {Element} host */
    const forHost = (host) => {
      doc.body.append(host);
      const label = doc.createElement("label");
      label.htmlFor = host.id;
      return clickIn(label);
    };
    /** @type {Record<string, string>} */
    const got = {};
    got["for an open root's submit"] = forHost(hostFor("buy"));
    got["for a closed root's submit"] = forHost(hostFor("buy", "closed"));
    got["for a root's text field"] = forHost(hostFor("text"));
    got["for a root whose target is missing"] = forHost(hostFor("nothing"));
    // A shadow root that forwards to another host, whose root forwards to its submit button.
    const outer = doc.createElement("span");
    outer.id = "outer";
    const outerRoot = outer.attachShadow({ mode: "closed" });
    const inner = hostFor("buy", "closed");
    inner.id = "inner";
    outerRoot.append(inner);
    outerRoot.referenceTarget = "inner";
    got["for a chain of roots to a submit"] = forHost(outer);
    // No `for`: the first labelable descendant, after its reference target is resolved.
    const wrapping = doc.createElement("label");
    wrapping.append(hostFor("buy"));
    got["around a host forwarding to a submit"] = clickIn(wrapping);
    return got;
  });
  Assert.deepEqual(
    got,
    {
      "for an open root's submit": "submit",
      "for a closed root's submit": "submit",
      "for a root's text field": "text",
      "for a root whose target is missing": "plain",
      "for a chain of roots to a submit": "submit",
      "around a host forwarding to a submit": "submit",
    },
    "a label's control is judged after its reference target, as Gecko clicks it",
  );
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// Issue #1079: with dom.shadowdom.referenceTarget.enabled, a button's or a field's `form`
// attribute can name a shadow host whose shadow root forwards to a form inside it, and Gecko
// makes that inner form the control's owner (nsGenericHTMLFormElement::UpdateFormOwner), which a
// click or the Enter key submits. But the control's `form` is retargeted to the host
// (RetargetReferenceTargetForBindings), which has no method, action or fields. The child must
// judge the inner form: a submit by the button asks as that form's (security.md M28).

/**
 * Adds a shadow host `#shop` whose shadow root (of `mode`) holds a form `#order` that sends a
 * field to https://example.com/collect and forwards to it, and a submit button `Buy` outside the
 * root whose `form` attribute names the host.
 * @param {MozBrowser} browser @param {"open" | "closed"} mode
 */
async function buttonForShadowForm(browser, mode) {
  await SpecialPowers.spawn(browser, [mode], (mode) => {
    const doc = content.document;
    const host = doc.createElement("span");
    host.id = "shop";
    const root = host.attachShadow({ mode });
    root.innerHTML =
      '<form id="order" action="https://example.com/collect"><input name="note" value="kept">' +
      "</form>";
    root.referenceTarget = "order";
    const button = doc.createElement("button");
    button.setAttribute("form", "shop");
    button.textContent = "Buy";
    doc.body.prepend(host, button);
  });
}

addTidyTask(async function test_a_submit_for_a_reference_target_form_asks() {
  await SpecialPowers.pushPrefEnv({ set: [[REFERENCE_TARGET_PREF, true]] });
  await mcp(true);
  const tab = await openAgentTab(PAGE);
  await buttonForShadowForm(tab.linkedBrowser, "closed");
  const c = await agentClient();
  const r = await elements(c, tab, { kind: "grant", minutes: 12 });
  const items = parsed(r.result.elements).filter((e) => "label" in e);
  const target = one(items, (e) => e.text === "Buy", "the button for the host's form");
  const id = c.request("agent-activate", { tab: idOf(tab), label: target.label });
  // Set when the call ends, which the type checker does not follow.
  let reply = /** @type {ControlResponse | null} */ (null);
  const replied = c.response(id).then((/** @type {ControlResponse} */ v) => (reply = v));
  await until(() => AgentGate.waiting.length > 0 || reply, "a question waits or the call ends");
  Assert.equal(reply?.error, undefined, "the click is not refused as gone");
  Assert.equal(reply, null, "the click did not run unasked under the grant (M28)");
  const q = await question();
  Assert.equal(q.tool, "vimma_activate", "the click asks");
  Assert.equal(q.what.submit?.action, "https://example.com/collect", "as the inner form's submit");
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.equal((await replied).error?.reason, "user", "a no clicks nothing");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_form_owners_follow_reference_targets() {
  await SpecialPowers.pushPrefEnv({ set: [[REFERENCE_TARGET_PREF, true]] });
  await mcp(true);
  const tab = await openAgentTab(PAGE);
  const got = await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const { actTargetOf, fillTargetOf, formOf } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/actors/agent-fields.mjs",
    );
    const doc = content.document;
    const FORM =
      '<form id="order" method="post" action="https://example.com/collect">' +
      '<input name="note" value="kept"><button>Send</button></form>';
    let n = 0;
    /**
     * A host in the page whose shadow root (of `mode`) holds FORM and forwards to `target`.
     * @param {string} target @param {"open" | "closed"} [mode]
     */
    const hostFor = (target, mode = "open") => {
      const host = doc.createElement("span");
      host.id = `owner${++n}`;
      const root = host.attachShadow({ mode });
      root.innerHTML = FORM;
      root.referenceTarget = target;
      return host;
    };
    /** @param {() => string} f @returns {string} what `f` returns, or that it threw */
    const tried = (f) => {
      try {
        return f();
      } catch (e) {
        return `threw: ${/** @type {Error} */ (e).message}`;
      }
    };
    /**
     * What a click on a submit button outside, whose `form` names `host`, would do.
     * @param {Element} host
     */
    const buttonFor = (host) => {
      if (!host.isConnected) doc.body.append(host);
      const button = doc.createElement("button");
      button.setAttribute("form", host.id);
      doc.body.append(button);
      return tried(() => {
        const out = actTargetOf(button);
        return out.submit ? `${out.submit.method} ${out.submit.action}` : "plain";
      });
    };
    /** @type {Record<string, string>} */
    const got = {};
    got["a button for an open root's form"] = buttonFor(hostFor("order"));
    got["a button for a closed root's form"] = buttonFor(hostFor("order", "closed"));
    got["a button for a root whose target is missing"] = buttonFor(hostFor("nothing"));
    // A shadow root that forwards to another host, whose root forwards to its form.
    const outer = doc.createElement("span");
    outer.id = "outer-owner";
    const outerRoot = outer.attachShadow({ mode: "closed" });
    const inner = hostFor("order", "closed");
    outerRoot.append(inner);
    outerRoot.referenceTarget = inner.id;
    doc.body.append(outer);
    got["a button for a chain of roots to a form"] = buttonFor(outer);
    // A field outside whose `form` names a host: its default submission and its form.
    const host = hostFor("order", "closed");
    doc.body.append(host);
    const field = doc.createElement("input");
    field.name = "q";
    field.setAttribute("form", host.id);
    doc.body.append(field);
    got["a field's default submission"] = tried(() => {
      const fill = fillTargetOf(field, "x");
      return fill.submit ? `${fill.submit.method} ${fill.submit.action}` : "none";
    });
    got["a field's form"] = tried(() => {
      const form = formOf(field);
      return form ? `${form.localName}#${form.id}` : "none";
    });
    return got;
  });
  Assert.deepEqual(
    got,
    {
      "a button for an open root's form": "post https://example.com/collect",
      "a button for a closed root's form": "post https://example.com/collect",
      "a button for a root whose target is missing": "plain",
      "a button for a chain of roots to a form": "post https://example.com/collect",
      "a field's default submission": "post https://example.com/collect",
      "a field's form": "form#order",
    },
    "a control's form is judged after its reference target, as Gecko submits it",
  );
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// docs/specs/keyboard-logins.md, behaviour 14; security.md M92: an agent's list and its `f` hold
// nothing of an extension's frame in the page, such as a password manager's menu, with the
// feature on and the user's own `f` labelling that frame.
addTidyTask(async function test_an_agents_list_has_nothing_from_an_extension_frame() {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.feature.keyboard_logins", true]] });
  const ext = await installFrameAddon();
  try {
    await mcp(true);
    const tab = await openAgentTab(FRAME_PAGE);
    const frame = await frameAddonFrame(tab.linkedBrowser);
    // The user's own f in that tab labels the menu: the agent's list below is not empty by
    // accident.
    const users = await VimmaActors.collectHints(tab.linkedBrowser, "hint.follow");
    Assert.ok(
      users.some((t) => t.bc === frame),
      "the user's f labels the menu's entries",
    );
    const c = await agentClient();
    const r = await elements(c, tab);
    Assert.ok(r.ok, `the list runs: ${JSON.stringify(r.error)}`);
    const list = parsed(/** @type {ListResult} */ (r.result).elements);
    Assert.equal(list.length, 1, "only the page's own field is listed");
    const k = await keys(c, tab, "f");
    const sent = JSON.stringify([r, k]);
    for (const text of [
      "user@example.com",
      "other@example.com",
      "Open the vault",
      "Search the vault",
    ]) {
      Assert.ok(!sent.includes(text), `nothing says "${text}"`);
    }
  } finally {
    await ext.unload();
    await SpecialPowers.popPrefEnv();
  }
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/mcp-forms.md, sub-PR 3: `vimma_fill` (`agent-fill`) fills fields of an agent
// tab by their labels from `vimma_elements`, in the background, as Firefox's form autofill fills
// them: `setUserInput` for text, the option and `input` and `change` for a select, `click()` for
// a checkbox or radio, never focusing the field (F12; security.md M25). Password, payment card,
// one-time-code and file fields, hidden, disabled and read-only fields and rich text editors are
// refused before anything is asked, and a field that turns sensitive after the question stops the
// call (F13; M27). A fill that submits asks every time, also under a grant, and a page that
// submits by itself after a fill is stopped (F15, F16; M28). The values are in the question and
// in `:mcp log` (F14; M32), fills share the clicks' rate (F26), and a tab the user is typing in
// is `in-use` (F27).

"use strict";

/* global focusContent -- from head.js */
/* global Client, tidyTask -- from head_vimma_control.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);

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
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { AgentActors } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/actors/AgentActors.sys.mjs",
);
const { validateMessage } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/index.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const FILL = `${DIR}file_vimma_agent_fill.html`;
const PAGE = `${DIR}file_vimma_agent_page.html`;
const CLICK = `${DIR}file_vimma_agent_click.html`;
const NOTICE_ID = "vimma-notice";
const ASK_TIMEOUT = "vimma.mcp.askTimeoutMs";

registerCleanupFunction(async () => {
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  Services.prefs.clearUserPref(ASK_TIMEOUT);
  await VimmaControl.settled();
  ww().switchTo({ id: mainId() });
  // A task that timed out or hung never ran its finally: clear the child's test hook here too.
  for (const t of agentTabs()) await beforeSubmitCheck(t, null).catch(() => {});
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
async function openAgentTab(url = FILL) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await until(() => tab.hidden, "the agent tab is hidden in its workspace");
  return tab;
}

/** The connections the running task opened. @type {Client[]} */
const clients = [];

/** What a task leaves when it ends, passed or not (tidyTask): this file's state at its start. */
async function putBack() {
  for (const c of clients.splice(0)) c.close();
  Services.prefs.clearUserPref(ASK_TIMEOUT);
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

/** The list's elements by what they say. @param {Client} c @param {MozTabbrowserTab} tab */
async function labels(c, tab) {
  // Every line, also those as in the last list of the site (agent-speed S4): the map needs all.
  const id = c.request("agent-elements", { tab: idOf(tab), full: true });
  // Under a grant the list runs unasked (mcp-grants G1).
  if (!AgentGate.grants().length) AgentGate.answer((await question()).id, { kind: "once" });
  const r = await c.response(id);
  Assert.ok(r.ok, "vimma_elements runs");
  /** @type {Record<string, string>} */
  const by = {};
  for (const line of r.result.elements.split("\n").slice(1, -1)) {
    const e = JSON.parse(line);
    if ("label" in e) by[e.text || e.name || e.caption] = e.label;
  }
  return by;
}

/**
 * `agent-fill` on `tab`, answered with `answer` (null: not asked, a grant runs it).
 * @param {Client} c @param {MozTabbrowserTab} tab @param {{ label: string, value: string | boolean }[]} fields
 * @param {{ answer?: GateAnswer | null, submit?: true | string, asked?: (q: AskedQuestion) => unknown }} [o]
 */
async function fill(c, tab, fields, { answer = { kind: "once" }, submit, asked } = {}) {
  const id = c.request("agent-fill", {
    tab: idOf(tab),
    fields,
    ...(submit === undefined ? {} : { submit }),
  });
  if (answer) {
    const q = await question();
    Assert.equal(q.tool, "vimma_fill", "agent-fill asks as vimma_fill");
    await asked?.(q);
    AgentGate.answer(q.id, answer);
  }
  const r = await c.response(id);
  if (r.ok) {
    const v = validateMessage(r, { command: "agent-fill" });
    Assert.deepEqual(v.errors, [], "a valid agent-fill result");
  }
  return r;
}

/**
 * The status of the next request to a URL starting with `prefix`, once every observer of it
 * has run: NS_BINDING_ABORTED when Vimma cancelled it.
 * @param {string} prefix
 * @returns {Promise<number>}
 */
function requestStatus(prefix) {
  return new Promise((resolve) => {
    const observe = (/** @type {nsISupports} */ subject) => {
      const channel = subject.QueryInterface(Ci.nsIHttpChannel);
      if (!channel.URI.spec.startsWith(prefix)) return;
      Services.obs.removeObserver(observe, "http-on-opening-request");
      Services.tm.dispatchToMainThread(() => resolve(channel.status));
    };
    Services.obs.addObserver(observe, "http-on-opening-request");
  });
}

/** What the page's fields hold, and the events they got. @param {MozTabbrowserTab} tab */
const page = (tab) =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const d = content.document;
    const v = (/** @type {string} */ id) =>
      /** @type {HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement} */ (
        d.getElementById(id)
      ).value;
    const on = (/** @type {string} */ id) =>
      /** @type {HTMLInputElement} */ (d.getElementById(id)).checked;
    return {
      email: v("email"),
      name: v("name"),
      country: v("country"),
      remember: on("remember"),
      free: on("free"),
      pro: on("pro"),
      bio: v("bio"),
      age: v("age"),
      day: v("day"),
      pw: v("pw"),
      otp: v("otp"),
      cc: v("cc"),
      cardno: v("cardno"),
      // A file field always has its list.
      files: /** @type {FileList} */ (
        /** @type {HTMLInputElement} */ (d.getElementById("upload")).files
      ).length,
      stubborn: v("stubborn"),
      q: v("q"),
      events: JSON.parse(JSON.stringify(content.wrappedJSObject.events)),
      focused: d.activeElement?.localName ?? "",
      gesture: d.hasValidTransientUserGestureActivation,
    };
  });

addTidyTask(async function test_fill_sets_values_and_fires_input_and_change() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient("claude-code");
  const by = await labels(c, tab);
  const fields = [
    { label: by.Email, value: "ada@example.com" },
    { label: by.Name, value: "Ada Lovelace" },
    { label: by.Country, value: "Sweden" },
    { label: by.Remember, value: false },
    { label: by.Pro, value: true },
    { label: by.Bio, value: "two\nlines" },
    { label: by.Age, value: "36" },
    { label: by.Day, value: "1815-12-10" },
  ];
  // Set by `asked`; a fill that never asks leaves it empty, and the checks below fail.
  let what = /** @type {AskedWhat} */ ({});
  const r = await fill(c, tab, fields, { asked: (q) => (what = q.what) });
  Assert.ok(r.ok, `the fill ran: ${JSON.stringify(r.error)}`);
  Assert.equal(r.result.filled, 8, "every field was filled");
  Assert.ok(!("reset" in r.result), "every value stuck");
  Assert.equal(r.result.navigated, false, "the page stayed");
  Assert.equal(r.result.url, FILL, "on the form");
  Assert.deepEqual(
    /** @type {unknown[]} */ (what.fields).slice(0, 2),
    [
      { label: by.Email, name: "Email", value: "ada@example.com" },
      { label: by.Name, name: "Name", value: "Ada Lovelace" },
    ],
    "the question names each field and its value (F14)",
  );
  const p = await page(tab);
  Assert.deepEqual(
    [p.email, p.name, p.country, p.remember, p.free, p.pro, p.bio, p.age, p.day],
    ["ada@example.com", "Ada Lovelace", "se", false, false, true, "two\nlines", "36", "1815-12-10"],
    "the page's fields hold the values",
  );
  for (const id of ["email", "name", "country", "remember", "pro", "bio", "age", "day"]) {
    Assert.ok(p.events.includes(`${id}:input:trusted`), `${id} got input`);
    // A text area gets no change from setUserInput, as when form autofill fills it.
    if (id !== "bio") Assert.ok(p.events.includes(`${id}:change:trusted`), `${id} got change`);
  }
  Assert.ok(
    !p.events.some((/** @type {string} */ e) => e.includes(":keydown:")),
    "no key event was sent",
  );
  Assert.equal(p.gesture, false, "the page got no user activation (M26)");
  Assert.ok(
    AgentGate.log[0].detail.startsWith(`${by.Email} Email = "ada@example.com", `),
    ":mcp log names each field and value",
  );
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_fill_never_focuses_the_field() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  const before = { selected: gBrowser.selectedTab, workspace: activeName() };
  const r = await fill(c, tab, [
    { label: by.Email, value: "ada@example.com" },
    { label: by.Country, value: "se" },
  ]);
  Assert.ok(r.ok, "the fill ran");
  const p = await page(tab);
  Assert.ok(
    !p.events.some((/** @type {string} */ e) => e.includes(":focus:")),
    "no field got focus",
  );
  Assert.equal(p.focused, "body", "the page's focus did not move");
  Assert.equal(gBrowser.selectedTab, before.selected, "the window's tab did not change (M25)");
  Assert.equal(activeName(), before.workspace, "nor its workspace");
  Assert.equal(VimmaHost.status(window).mode, "normal", "nor its mode");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_fill_refuses_password_card_otp_and_file_fields() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  for (const [field, value, message] of /** @type {[string, string | boolean, string][]} */ ([
    [by.Password, "hunter2", `field "${by.Password}" is a password field; Vimma never fills it`],
    [by.Code, "123456", `field "${by.Code}" is a one-time-code field; Vimma never fills it`],
    [by.Card, "4111111111111111", `field "${by.Card}" is a payment card field`],
    [by.cardnumber, "4111111111111111", `field "${by.cardnumber}" is a payment card field`],
    [by.cvc, "737", `field "${by.cvc}" is a payment card field`],
    [by.Upload, "/etc/passwd", `field "${by.Upload}" is a file field; Vimma never fills it`],
    [by.Readonly, "x", `field "${by.Readonly}" is read-only`],
    [by.Off, "x", `field "${by.Off}" is disabled`],
    [by.Rich, "x", `label "${by.Rich}" is a rich text editor`],
    [by.Plain, "x", `label "${by.Plain}" is a button, not a field: use vimma_activate`],
    [by.Free, false, `field "${by.Free}" is a radio button: to unselect it`],
    [by.Remember, "yes", `field "${by.Remember}" is a checkbox: its value is true or false`],
    [by.Name, "a\nb", `field "${by.Name}" is one line`],
    [by.Country, "Norway", `select "${by.Country}" has no option with the value or text "Norway"`],
    [by.Day, "tomorrow", `field "${by.Day}" does not take "tomorrow" as a date`],
    [by.Age, "many", `field "${by.Age}" does not take "many" as a number`],
  ])) {
    Assert.ok(field, `the list has ${message}`);
    // A refused field among good ones refuses the whole call.
    const r = await c.call("agent-fill", {
      tab: idOf(tab),
      fields: [
        { label: by.Email, value: "ada@example.com" },
        { label: field, value },
      ],
    });
    Assert.equal(r.error?.code, "failed", `refused: ${message}`);
    Assert.ok(r.error?.message.startsWith(message), `${r.error?.message} says ${message}`);
    Assert.equal(AgentGate.waiting.length, 0, "before anything is asked (M27)");
    Assert.equal(AgentGate.log[0].outcome, "failed", "and logged");
  }
  const p = await page(tab);
  Assert.deepEqual(
    [p.email, p.pw, p.otp, p.cc, p.cardno, p.files],
    ["", "", "", "", "", 0],
    "nothing was filled",
  );
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_fill_stops_when_a_field_turns_sensitive() {
  await mcp(true);
  const c = await agentClient();
  for (const [type, attr] of /** @type {[string, string | null][]} */ ([
    ["password", null],
    ["text", "cc-number"],
    ["file", null],
  ])) {
    // A fresh page each time: a field that was ever a password field stays sensitive.
    const tab = await openAgentTab();
    const by = await labels(c, tab);
    const r = await fill(
      c,
      tab,
      [
        { label: by.Name, value: "Ada" },
        { label: by.Email, value: "ada@example.com" },
      ],
      {
        // Between the question and the answer the page turns the email field into a secret.
        asked: () =>
          SpecialPowers.spawn(tab.linkedBrowser, [type, attr], (t, a) => {
            const email = /** @type {HTMLInputElement} */ (
              content.document.getElementById("email")
            );
            email.type = t;
            if (a) email.setAttribute("autocomplete", a);
          }),
      },
    );
    Assert.equal(r.error?.code, "failed", `${type} ${attr}: the call stopped (M27)`);
    Assert.ok(
      r.error?.message.includes("changed since the user was asked") &&
        r.error.message.includes("1 of 2 fields were filled"),
      `it says so: ${r.error?.message}`,
    );
    const p = await SpecialPowers.spawn(tab.linkedBrowser, [], () => ({
      name: /** @type {HTMLInputElement} */ (content.document.getElementById("name")).value,
      email: /** @type {HTMLInputElement} */ (content.document.getElementById("email")).value,
      files:
        /** @type {HTMLInputElement} */ (content.document.getElementById("email")).files?.length ??
        0,
    }));
    Assert.equal(p.name, "Ada", "the field before it was filled");
    Assert.equal(p.email, "", "the field that turned secret was not");
    Assert.equal(p.files, 0, "and holds no file");
    Assert.equal(AgentGate.log[0].outcome, "stopped", ":mcp log says the call stopped");
    BrowserTestUtils.removeTab(tab);
  }
  c.close();
  await mcp(false);
});

addTidyTask(async function test_fill_reports_a_value_the_page_put_back() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  const r = await fill(c, tab, [
    { label: by.Stubborn, value: "changed" },
    { label: by.Email, value: "ada@example.com" },
  ]);
  Assert.ok(r.ok, "the fill ran");
  Assert.equal(r.result.filled, 2, "both fields were set");
  Assert.deepEqual(r.result.reset, [by.Stubborn], "the result names the one the page put back");
  Assert.equal((await page(tab)).stubborn, "keep", "the page's value");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_fill_submit_asks_under_a_grant() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient("claude-code");
  const by = await labels(c, tab);
  let r = await fill(c, tab, [{ label: by.Name, value: "Ada" }], {
    answer: { kind: "grant", minutes: 12 },
  });
  Assert.ok(r.ok, "a grants vimma_fill");
  r = await fill(c, tab, [{ label: by.Name, value: "Ada L." }], { answer: null });
  Assert.ok(r.ok, "the next fill runs unasked");
  await until(
    () => noticeText().startsWith('claude-code filled 1 field in "Fill agent fixture" (grant'),
    "with a notice naming the page",
  );
  Assert.equal(AgentGate.log[0].outcome, "grant", "and a row in :mcp log (M32)");
  // Set by `asked`; a fill that never asks leaves it empty, and the checks below fail.
  let what = /** @type {AskedWhat} */ ({});
  r = await fill(c, tab, [{ label: by.Query, value: "cats" }], {
    submit: true,
    answer: { kind: "grant", minutes: 60 },
    asked: (q) => (what = q.what),
  });
  Assert.deepEqual(
    what.submit,
    { method: "get", action: PAGE, host: "example.com", fields: 1 },
    "a fill that submits asks under the grant, with the form's destination (M28)",
  );
  Assert.ok(r.ok, `the fill and submit ran: ${JSON.stringify(r.error)}`);
  Assert.equal(r.result.navigated, true, "the form was sent");
  Assert.equal(r.result.url, `${PAGE}?q=cats`, "to its destination, with the value");
  Assert.ok(!("blocked" in r.result), "the submission the user allowed was not stopped");
  Assert.ok(
    AgentGate.grants().every((/** @type {GateGrant} */ g) => g.until < Date.now() + 13 * 60_000),
    "the yes to a submit made no grant of 60 min",
  );
  Assert.ok(
    AgentGate.log[0].detail.endsWith(`→ GET ${PAGE} (1 field)`),
    ":mcp log names the destination",
  );
  // A submit button's label: asked again, under the grant.
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, FILL);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, FILL);
  const again = await labels(c, tab);
  r = await fill(c, tab, [{ label: again.Query, value: "dogs" }], {
    submit: again.Search,
    asked: (q) => (what = q.what),
  });
  Assert.equal(
    /** @type {{ host?: string } | undefined} */ (what.submit)?.host,
    "example.com",
    "asked as a submission",
  );
  Assert.equal(r.result?.url, `${PAGE}?q=dogs`, "sent through its button");
  // A label that is no submit button is refused before anything is asked.
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, FILL);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, FILL);
  const third = await labels(c, tab);
  r = await c.call("agent-fill", {
    tab: idOf(tab),
    fields: [{ label: third.Query, value: "x" }],
    submit: third.Plain,
  });
  Assert.ok(r.error?.message.includes("not a submit button"), `refused: ${r.error?.message}`);
  // `true` needs every field in one form.
  r = await c.call("agent-fill", {
    tab: idOf(tab),
    fields: [
      { label: third.Query, value: "x" },
      { label: third.Email, value: "ada@example.com" },
    ],
    submit: true,
  });
  Assert.ok(r.error?.message.includes("one form"), `refused: ${r.error?.message}`);
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

/** The click fixture's forms whose button is skipped, then sends the form itself (M28). */
const BOUNCES = [
  { form: "bounce", button: "Bounce", field: "Bounce note", how: "100 ms later" },
  { form: "bounce-now", button: "Bounce now", field: "Bounce now note", how: "at once" },
  {
    form: "bounce-busy",
    button: "Bounce busy",
    field: "Bounce busy note",
    how: "after 1.2 s busy",
  },
];

addTidyTask(async function test_a_skipped_submit_is_not_sent_and_allows_nothing_after_it() {
  await mcp(true);
  const c = await agentClient();
  for (const { form, button, field, how } of BOUNCES) {
    const tab = await openAgentTab(CLICK);
    const by = await labels(c, tab);
    const sent = requestStatus(`${PAGE}?${form}-note=`);
    // The page moves the destination as its submit button is pressed, so the click is skipped;
    // then it puts the destination back and calls submit(), which matches what was allowed.
    const r = await fill(c, tab, [{ label: by[field], value: "hello" }], { submit: by[button] });
    Assert.ok(
      r.error?.message.startsWith("the form changed since the user was asked; it was not sent"),
      `${how}: the fill says the form was not sent: ${r.error?.message}`,
    );
    Assert.equal(await sent, Cr.NS_BINDING_ABORTED, `${how}: the page's submission was cancelled`);
    await until(
      async () =>
        await SpecialPowers.spawn(
          tab.linkedBrowser,
          [form],
          (f) => content.wrappedJSObject.bounced[f],
        ),
      `${how}: the page sent the form itself`,
    );
    Assert.equal(tab.linkedBrowser.currentURI.spec, CLICK, `${how}: the page stayed`);
    BrowserTestUtils.removeTab(tab);
  }
  c.close();
  await mcp(false);
});

/**
 * Names the page function Vimma's child calls just before it checks an agent's form
 * submission in `tab`'s process (VimmaChild._beforeSubmitCheckForTests), or null for none.
 * @param {MozTabbrowserTab} tab @param {string | null} name
 */
const beforeSubmitCheck = (tab, name) =>
  SpecialPowers.spawn(tab.linkedBrowser, [name], (n) => {
    const { VimmaChild } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/actors/VimmaChild.sys.mjs",
    );
    VimmaChild._beforeSubmitCheckForTests = n;
  });

addTidyTask(async function test_a_skipped_default_submit_is_not_sent_and_allows_nothing_after_it() {
  await mcp(true);
  const tab = await openAgentTab(CLICK);
  const c = await agentClient();
  const by = await labels(c, tab);
  // The form's default submission, not a button's click: just before the child's check the
  // page moves the destination, so the submission is skipped, then at once it puts it back and
  // calls submit(), which matches what was allowed.
  await beforeSubmitCheck(tab, "bounceForm");
  try {
    const sent = requestStatus(`${PAGE}?bounce-note=`);
    const r = await fill(c, tab, [{ label: by["Bounce note"], value: "hello" }], { submit: true });
    Assert.ok(
      r.error?.message.startsWith("the form changed since the user was asked; it was not sent"),
      `the fill says the form was not sent: ${r.error?.message}`,
    );
    Assert.equal(await sent, Cr.NS_BINDING_ABORTED, "the page's own submission was cancelled");
    await until(
      async () =>
        await SpecialPowers.spawn(
          tab.linkedBrowser,
          [],
          () => content.wrappedJSObject.bounced["bounce-form"],
        ),
      "the page sent the form itself",
    );
    Assert.equal(tab.linkedBrowser.currentURI.spec, CLICK, "the page stayed");
  } finally {
    await beforeSubmitCheck(tab, null);
  }
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_page_script_submit_after_a_fill_is_cancelled() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  const r = await fill(c, tab, [{ label: by.Note, value: "hello" }]);
  Assert.ok(r.ok, "the fill ran");
  Assert.equal(r.result.navigated, false, "the form the page sent was not sent (M28)");
  Assert.equal(r.result.blocked, "example.com", "the result says Vimma stopped it");
  Assert.equal(tab.linkedBrowser.currentURI.spec, FILL, "the page stayed");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_a_page_submit_during_a_fill_is_not_the_asked_one() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  // The first field's change submits the form before the second is filled: that submission is
  // the page's, with half the values, and only the one after the last field is allowed.
  const r = await fill(
    c,
    tab,
    [
      { label: by.First, value: "one" },
      { label: by.Second, value: "two" },
    ],
    { submit: true },
  );
  Assert.ok(r.ok, `the fill ran: ${JSON.stringify(r.error)}`);
  Assert.equal(r.result.filled, 2, "both fields were filled");
  Assert.equal(r.result.blocked, "example.com", "the page's own submission was stopped (M28)");
  Assert.equal(r.result.navigated, true, "the asked submission, after the last field, was sent");
  Assert.equal(r.result.url, `${PAGE}?early`, "to its destination");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// Issue #1484: the parent opens a submission's request in the order its page started it, but
// the network checks it before connecting run later, on the parent's own time. Here the page's
// early submission is held between the two until the allowance for the asked one is open, as a
// busy parent can hold it: it must still be stopped as the page's, and the asked one sent.
addTidyTask(async function test_a_page_submit_that_reaches_the_network_late_is_not_the_asked_one() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  /** @type {nsIHttpChannel | null} */
  let early = null;
  let checked = false;
  let held = false;
  const opening = (/** @type {nsISupports} */ subject) => {
    const channel = subject.QueryInterface(Ci.nsIHttpChannel);
    if (early || channel.URI.spec !== `${PAGE}?early`) return;
    early = channel;
    // Held once open, which it is only after this notification. Its proxy is looked up first,
    // off the main thread, so the network's checks have not run yet; a request Vimma already
    // cancelled is not held.
    Services.tm.dispatchToMainThread(() => {
      held = !checked && channel.status === Cr.NS_OK;
      if (held) channel.suspend();
    });
  };
  const modifying = (/** @type {nsISupports} */ subject) => {
    if (subject === early) checked = true;
  };
  Services.obs.addObserver(opening, "http-on-opening-request");
  Services.obs.addObserver(modifying, "http-on-modify-request");
  const submit = AgentActors.agentSubmit;
  // Called once the asked submission is allowed: a held early request goes on to the network's
  // checks first, and the agent's submission is sent once they have run or it was cancelled.
  AgentActors.agentSubmit = async (...args) => {
    const channel = /** @type {nsIHttpChannel | null} */ (early);
    Assert.ok(channel, "the page's early submission was opened before the asked one was sent");
    if (channel && held) {
      channel.resume();
      await until(
        () => checked || channel.status !== Cr.NS_OK,
        "the early request went through the network's checks",
      );
    }
    return submit.apply(AgentActors, args);
  };
  try {
    const r = await fill(
      c,
      tab,
      [
        { label: by.First, value: "one" },
        { label: by.Second, value: "two" },
      ],
      { submit: true },
    );
    Assert.ok(r.ok, `the fill ran: ${JSON.stringify(r.error)}`);
    Assert.equal(r.result.blocked, "example.com", "the page's own submission was stopped");
    Assert.ok(!checked, "before it could be sent");
    Assert.equal(r.result.navigated, true, "the asked submission was sent");
    Assert.equal(r.result.url, `${PAGE}?early`, "to its destination");
  } finally {
    AgentActors.agentSubmit = submit;
    Services.obs.removeObserver(opening, "http-on-opening-request");
    Services.obs.removeObserver(modifying, "http-on-modify-request");
  }
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// Issue #1587: Vimma cancels the page's own submission as the parent opens its request, but the
// page learns that its load is over only once the parent has wound the cancelled request down,
// and until then Firefox refuses another submission of the same form ("Preventing double form
// submission", HTMLFormElement::DoSubmit). A busy parent can wind it down after the asked
// submission was sent: here the cancelled request is held until the asked one is about to be
// sent, and the asked one must still reach the network.
addTidyTask(async function test_a_page_submit_still_ending_does_not_hold_back_the_asked_one() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  /** @type {nsIHttpChannel | null} */
  let early = null;
  let held = false;
  const opening = (/** @type {nsISupports} */ subject) => {
    const channel = subject.QueryInterface(Ci.nsIHttpChannel);
    if (early || channel.URI.spec !== `${PAGE}?early`) return;
    early = channel;
    // Held once open, which it is only after this notification, and before the cancelled
    // request's end is told to its listeners, which comes in a later task.
    Services.tm.dispatchToMainThread(() => {
      held = channel.isPending();
      if (held) channel.suspend();
    });
  };
  Services.obs.addObserver(opening, "http-on-opening-request");
  const submit = AgentActors.agentSubmit;
  AgentActors.agentSubmit = async (...args) => {
    const channel = /** @type {nsIHttpChannel | null} */ (early);
    Assert.ok(channel, "the page's early submission was opened before the asked one was sent");
    Assert.ok(held, "and held before it ended");
    if (channel && held) {
      held = false;
      channel.resume();
    }
    return submit.apply(AgentActors, args);
  };
  try {
    const r = await fill(
      c,
      tab,
      [
        { label: by.First, value: "one" },
        { label: by.Second, value: "two" },
      ],
      { submit: true },
    );
    Assert.ok(r.ok, `the fill ran: ${JSON.stringify(r.error)}`);
    Assert.equal(r.result.blocked, "example.com", "the page's own submission was stopped");
    Assert.equal(r.result.navigated, true, "the asked submission was sent");
    Assert.equal(r.result.url, `${PAGE}?early`, "to its destination");
  } finally {
    AgentActors.agentSubmit = submit;
    Services.obs.removeObserver(opening, "http-on-opening-request");
    const channel = /** @type {nsIHttpChannel | null} */ (early);
    if (held && channel) channel.resume();
  }
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// The allowance is the agent's own submission's alone: a page's submission to the same method and
// destination, opened after the question allowed it and before the child sends the asked one, is
// stopped as the page's, and the asked one is sent.
addTidyTask(async function test_a_page_submit_opened_before_the_asked_one_cannot_take_its_place() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  const submit = AgentActors.agentSubmit;
  /** The status of the other submission's request as it was opened. */
  const pageStatus = { code: /** @type {number | null} */ (null) };
  // Called once the asked submission is allowed: the page sends a form of its own, with the
  // same method and destination, and its request is opened before the agent's is sent.
  AgentActors.agentSubmit = async (...args) => {
    const opened = requestStatus(`${PAGE}?signup`);
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      const d = content.document;
      const form = d.createElement("form");
      form.method = "post";
      form.action = "file_vimma_agent_page.html?signup";
      const field = d.createElement("input");
      field.name = "page";
      field.value = "own";
      form.append(field);
      d.body.append(form);
      form.submit();
    });
    pageStatus.code = await opened;
    // Its load has ended in the tab before the agent's starts, stopped or not, so that the
    // fill's wait for the page sees only the agent's.
    await until(
      () => !tab.linkedBrowser.webProgress?.isLoadingDocument,
      "the page's own load has ended",
    );
    return submit.apply(AgentActors, args);
  };
  try {
    const r = await fill(c, tab, [{ label: by.Name, value: "Ada" }], { submit: true });
    Assert.ok(r.ok, `the fill ran: ${JSON.stringify(r.error)}`);
    Assert.equal(pageStatus.code, Cr.NS_BINDING_ABORTED, "the page's own submission was stopped");
    Assert.equal(r.result.blocked, "example.com", "the result says Vimma stopped it");
    Assert.equal(r.result.navigated, true, "the asked submission was sent");
    Assert.equal(r.result.url, `${PAGE}?signup`, "to its destination");
  } finally {
    AgentActors.agentSubmit = submit;
  }
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// The same from a frame of another site, in another process, whose form is aimed at the tab's
// page: Firefox opens such a request late (security.md M28), and it is still not the asked one.
addTidyTask(async function test_a_submit_of_a_frame_in_another_process_cannot_take_its_place() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  const other = PAGE.replace("https://example.com", "https://example.org");
  await SpecialPowers.spawn(tab.linkedBrowser, [other], async (src) => {
    const frame = content.document.createElement("iframe");
    frame.src = src;
    const loaded = new Promise((resolve) =>
      frame.addEventListener("load", resolve, { once: true }),
    );
    content.document.body.append(frame);
    await loaded;
  });
  const top = /** @type {CanonicalBrowsingContext} */ (tab.linkedBrowser.browsingContext);
  const frame = top.children[0];
  Assert.notEqual(
    frame.currentWindowGlobal?.osPid,
    top.currentWindowGlobal?.osPid,
    "the frame is in another process",
  );
  const submit = AgentActors.agentSubmit;
  /** The status of the other submission's request as it was opened. */
  const frameStatus = { code: /** @type {number | null} */ (null) };
  AgentActors.agentSubmit = async (...args) => {
    const opened = requestStatus(`${PAGE}?signup`);
    await SpecialPowers.spawn(frame, [`${PAGE}?signup`], (action) => {
      const d = content.document;
      const form = d.createElement("form");
      form.method = "post";
      form.action = action;
      form.target = "_top";
      const field = d.createElement("input");
      field.name = "frame";
      field.value = "own";
      form.append(field);
      d.body.append(form);
      form.submit();
    });
    frameStatus.code = await opened;
    await until(
      () => !tab.linkedBrowser.webProgress?.isLoadingDocument,
      "the frame's load of the page has ended",
    );
    return submit.apply(AgentActors, args);
  };
  try {
    const r = await fill(c, tab, [{ label: by.Name, value: "Ada" }], { submit: true });
    Assert.ok(r.ok, `the fill ran: ${JSON.stringify(r.error)}`);
    Assert.equal(frameStatus.code, Cr.NS_BINDING_ABORTED, "the frame's submission was stopped");
    Assert.equal(r.result.navigated, true, "the asked submission was sent");
    Assert.equal(r.result.url, `${PAGE}?signup`, "to its destination");
  } finally {
    AgentActors.agentSubmit = submit;
  }
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_selects_ranges_and_a_submit_button_of_another_form() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  let r = await fill(c, tab, [{ label: by.Tags, value: "Beta" }]);
  Assert.ok(r.ok, "a multiple select is filled");
  const picked = await SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    [
      .../** @type {HTMLSelectElement} */ (content.document.getElementById("tags")).selectedOptions,
    ].map((o) => o.value),
  );
  Assert.deepEqual(picked, ["b"], "with that option alone, as the question showed");
  for (const [field, value, message] of [
    [by.Size, "XL", `select "${by.Size}" has no option with the value or text "XL"`],
    [by.Volume, "50", `field "${by.Volume}" does not take "50" as a range`],
  ]) {
    r = await c.call("agent-fill", { tab: idOf(tab), fields: [{ label: field, value }] });
    Assert.ok(r.error?.message.startsWith(message), `${r.error?.message} says ${message}`);
  }
  // A submit button must send the filled fields' own form.
  r = await c.call("agent-fill", {
    tab: idOf(tab),
    fields: [{ label: by.Query, value: "cats" }],
    submit: by["Sign up"],
  });
  Assert.ok(r.error?.message.includes("same form"), `refused: ${r.error?.message}`);
  // A fill that submits must show every value whole in its question.
  r = await c.call("agent-fill", {
    tab: idOf(tab),
    fields: [{ label: by.Query, value: "x".repeat(60) }],
    submit: true,
  });
  Assert.ok(r.error?.message.includes("does not fit"), `refused: ${r.error?.message}`);
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_fill_reports_a_dialog_and_stops() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  const r = await fill(c, tab, [
    { label: by.Alerting, value: "x" },
    { label: by.Query, value: "cats" },
  ]);
  Assert.ok(r.ok, "the fill ran");
  Assert.equal(r.result.dialog?.type, "alert", "the result names the dialog");
  Assert.ok(r.result.dialog?.text.includes("Saved"), "with its text");
  Assert.equal(r.result.filled, 1, "the fields after it were not filled");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_fill_in_use_while_the_user_types() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  ww().switchTo({ id: agent().id });
  await until(() => gBrowser.selectedTab === tab, "the agent tab is in front");
  await focusContent(tab.linkedBrowser);
  // The user's own click: a field the page focuses by itself is not theirs (#1325).
  await BrowserTestUtils.synthesizeMouseAtCenter("#q", {}, tab.linkedBrowser);
  await until(() => VimmaHost.status(window).mode === "insert", "the user is in insert mode");
  const r = await c.call("agent-fill", {
    tab: idOf(tab),
    fields: [{ label: by.Email, value: "ada@example.com" }],
  });
  Assert.equal(r.error?.reason, "in-use", "a tab the user types in is denied (F27)");
  Assert.equal(AgentGate.waiting.length, 0, "before anything is asked");
  Assert.equal((await page(tab)).email, "", "nothing was filled");
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => VimmaHost.status(window).mode === "normal", "normal mode");
  ww().switchTo({ id: mainId() });
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

addTidyTask(async function test_fills_take_labels_only_from_elements_and_share_the_click_rate() {
  await mcp(true);
  Services.prefs.setIntPref(ASK_TIMEOUT, 200);
  const tab = await openAgentTab();
  const c = await agentClient();
  // No list yet: nothing to fill.
  let r = await c.call("agent-fill", { tab: idOf(tab), fields: [{ label: "sd", value: "x" }] });
  Assert.ok(r.error?.message.includes("call vimma_elements"), `refused: ${r.error?.message}`);
  const by = await labels(c, tab);
  // 30 clicks and fills a minute together, counted when asked (F26): 1 so far.
  let busy = null;
  for (let i = 0; i < 30 && !busy; i++) {
    const x =
      i % 2
        ? await c.call("agent-activate", { tab: idOf(tab), label: by.Email })
        : await c.call("agent-fill", { tab: idOf(tab), fields: [{ label: by.Plain, value: "x" }] });
    if (x.error?.reason === "busy") busy = { i, x };
  }
  Assert.equal(busy?.i, 29, "the 31st click or fill in a minute is refused");
  Assert.equal(AgentGate.log[0].outcome, "busy", "and logged");
  c.close();
  Services.prefs.clearUserPref(ASK_TIMEOUT);
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

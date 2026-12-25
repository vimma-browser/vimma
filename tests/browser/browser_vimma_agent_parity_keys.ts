/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity.md, delivery 14 (P16; security.md M107, M28, M33, M97).
// `vimma_press` sends one key of a fixed set (Enter, Escape, Tab, Space, the arrows) to one
// labelled element, as the page's own untrusted keydown, keypress and keyup: widgets that react
// only to keys work, nothing is typed or focused, and Firefox does nothing of its own with the
// key. Enter in a field submits its form as the browser would, asked as that form's submission;
// Enter after the agent typed asks as a send of that text; a key on a page that may pay asks
// every time; a form the page submits by itself on another key is stopped. A password,
// one-time-code, payment card or file field never gets a key.

"use strict";

/* global question -- from head.js */
/* global connectAgent, tidyTask -- from head_vimma_control.js */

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
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_parity_keys.html`;
const SECRET_PAGE = `${DIR}file_vimma_agent_parity_keys_secret.html`;

const agent = () => WorkspaceStore.agent as ContainedWorkspace;
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === agent().userContextId && !t.closing);
const idOf = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const mainId = () =>
  ww().model.workspaces.find((w: WorkspaceState) => w.name === "main")?.id as string;

/** The connections the running task opened. */
const clients: Client[] = [];

/** What a task leaves when it ends, passed or not (tidyTask): this file's state at its start. */
async function putBack() {
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  for (const c of clients.splice(0)) c.close();
  AgentGate.revoke();
  if (ww().model.active !== mainId()) ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
}

registerCleanupFunction(putBack);

/** add_task, with putBack after the task however it ends. */
const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, putBack));

/** A tab in the agent workspace with `url`, and a connection granted for the session. */
async function keysTab(url = PAGE) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  const c = await connectAgent("keys-agent", { track: clients });
  const { by } = await list(c, tab, true);
  return { tab, c, by };
}

/** The tab's element list, by each element's text, caption or name; `grant` answers its question. */
async function list(c: Client, tab: MozTabbrowserTab, grant = false) {
  const id = c.request("agent-elements", { tab: idOf(tab) });
  if (grant) AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const r = await c.response(id);
  Assert.ok(r.ok, `vimma_elements runs: ${JSON.stringify(r.error)}`);
  const by: Record<string, string> = {};
  for (const line of r.result.elements.split("\n").slice(1, -1)) {
    const e = JSON.parse(line);
    if ("label" in e) by[e.text || e.caption || e.name] = e.label;
  }
  return { by };
}

/** One key to the element of `label`. */
const press = (c: Client, tab: MozTabbrowserTab, label: string | undefined, key: string) => {
  Assert.ok(label, "the list has the element");
  return c.call("agent-press", { tab: idOf(tab), label, key });
};

/** What the page saw, as `type id isTrusted key`, and forgets it. */
const seen = (tab: MozTabbrowserTab): Promise<string[]> =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const page = content.wrappedJSObject;
    const out = JSON.parse(JSON.stringify(page.seen));
    page.seen = new page.Array();
    return out;
  });

/** Reads the page: an attribute or the text of the element with `id`. */
const pageOf = (tab: MozTabbrowserTab) =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const doc = content.document;
    return {
      active: doc.getElementById("fruit")?.getAttribute("aria-activedescendant"),
      chosen: doc.getElementById("chosen")?.textContent,
      volume: doc.getElementById("volume")?.getAttribute("aria-valuenow"),
      menuHidden: (doc.getElementById("menu") as HTMLElement | null)?.hidden,
      plain: (doc.getElementById("plain") as HTMLInputElement | null)?.value,
      agree: (doc.getElementById("agree") as HTMLInputElement | null)?.checked,
      focused: doc.activeElement?.localName,
      search: content.location.search,
      sent: JSON.parse(JSON.stringify(content.wrappedJSObject.sent ?? [])),
    };
  });

addTidyTask(async function page_keys_reach_key_only_widgets() {
  const { tab, c, by } = await keysTab();
  await seen(tab);

  // A list box with an active option: its options are listed, and a key to one reaches the box.
  let r = await press(c, tab, by.Apple, "ArrowDown");
  Assert.ok(r.ok, `ArrowDown on the list box runs: ${JSON.stringify(r.error)}`);
  Assert.equal((await pageOf(tab)).active, "pear", "the list box moved to its next option");
  Assert.ok(!r.result.navigated, "no page loaded");
  r = await press(c, tab, by.Plum, "Enter");
  Assert.ok(r.ok, `Enter on the list box runs: ${JSON.stringify(r.error)}`);
  Assert.equal((await pageOf(tab)).chosen, "Pear", "Enter chose the active option");

  // A focusable slider is listed by the value it shows.
  r = await press(c, tab, by["5"], "ArrowRight");
  Assert.ok(r.ok, `ArrowRight on the slider runs: ${JSON.stringify(r.error)}`);
  Assert.equal((await pageOf(tab)).volume, "6", "the slider stepped up");

  r = await press(c, tab, by.Copy, "Escape");
  Assert.ok(r.ok, `Escape in the menu runs: ${JSON.stringify(r.error)}`);
  Assert.ok((await pageOf(tab)).menuHidden, "Escape closed the menu");

  const events = await seen(tab);
  Assert.deepEqual(
    events,
    [
      "keydown apple false ArrowDown",
      "keyup apple false ArrowDown",
      // The list box took Enter's keydown, so no keypress follows, as for a real key.
      "keydown plum false Enter",
      "keyup plum false Enter",
      "keydown volume false ArrowRight",
      "keyup volume false ArrowRight",
      "keydown copy false Escape",
      "keyup copy false Escape",
    ],
    "each key reached its element as untrusted events, and no focus event came",
  );
  Assert.equal((await pageOf(tab)).focused, "body", "nothing was focused");
});

addTidyTask(async function page_keys_type_nothing() {
  const { tab, c, by } = await keysTab();
  await seen(tab);
  for (const key of ["Space", "Enter", "Tab", "ArrowLeft"]) {
    const r = await press(c, tab, by.Plain, key);
    Assert.ok(r.ok, `${key} on a field outside a form runs: ${JSON.stringify(r.error)}`);
  }
  const page = await pageOf(tab);
  Assert.equal(page.plain, "", "the field holds no text");
  Assert.equal(page.search, "", "nothing was submitted");
  const events = await seen(tab);
  Assert.ok(
    events.includes("keypress plain false  "),
    `Space's keypress is the page's, untrusted: ${events}`,
  );
  Assert.deepEqual(
    events.filter((e) => /^(input|focus)/.test(e)),
    [],
    "no input or focus event reached the page",
  );
});

addTidyTask(async function enter_in_a_form_field_asks_as_its_submission() {
  const { tab, c, by } = await keysTab();
  Assert.ok(
    (
      await c.call("agent-fill", {
        tab: idOf(tab),
        fields: [{ label: by.Search, value: "oat drink" }],
      })
    ).ok,
    "the search field is filled",
  );
  // A form that sends free text asks under the grant (M28).
  let id = c.request("agent-press", { tab: idOf(tab), label: by.Search, key: "Enter" });
  let q = await question();
  Assert.equal(q.tool, "vimma_press", "Enter asks");
  const what = q.what as {
    key?: string;
    submit?: { method: string; action: string };
    sent?: { fields?: { name: string; value?: string }[] };
  };
  Assert.equal(what.key, "Enter", "the question names the key");
  Assert.equal(what.submit?.method, "get", "and the form's method");
  Assert.ok(what.submit?.action.endsWith("file_vimma_agent_parity_keys.html"), "and its address");
  Assert.ok(
    what.sent?.fields?.some((f) => f.name === "q" && f.value === "oat drink"),
    `and what it sends: ${JSON.stringify(q.what)}`,
  );
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.equal((await c.response(id)).error?.code, "denied", "a no sends nothing");
  Assert.equal((await pageOf(tab)).search, "", "the form was not sent");

  id = c.request("agent-press", { tab: idOf(tab), label: by.Search, key: "Enter" });
  q = await question();
  AgentGate.answer(q.id, { kind: "once" });
  const r = await c.response(id);
  Assert.ok(r.ok, `a yes sends it: ${JSON.stringify(r.error)}`);
  Assert.ok(r.result.navigated, "the form's page loaded");
  Assert.equal(
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => content.location.search),
    "?q=oat+drink",
    "the form was sent as Enter sends it",
  );
});

addTidyTask(async function enter_after_typing_asks_the_send_question() {
  const { tab, c, by } = await keysTab();
  Assert.ok(
    (await c.call("agent-fill", { tab: idOf(tab), fields: [{ label: by.Chat, value: "hello" }] }))
      .ok,
    "the chat box is filled",
  );
  let id = c.request("agent-press", { tab: idOf(tab), label: by.Chat, key: "Enter" });
  let q = await question();
  Assert.equal(q.tool, "vimma_press", "Enter after typing asks, under the grant");
  const typed = (q.what as { typed?: { fields?: { value?: string }[] } }).typed;
  Assert.ok(
    typed?.fields?.some((f) => f.value === "hello"),
    `the question shows what was typed: ${JSON.stringify(q.what)}`,
  );
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.equal((await c.response(id)).error?.code, "denied", "a no presses nothing");
  Assert.deepEqual((await pageOf(tab)).sent, [], "the page's script sent nothing");

  id = c.request("agent-press", { tab: idOf(tab), label: by.Chat, key: "Enter" });
  q = await question();
  AgentGate.answer(q.id, { kind: "once" });
  Assert.ok((await c.response(id)).ok, "a yes presses Enter");
  Assert.deepEqual((await pageOf(tab)).sent, ["hello"], "the page's script sent the text");

  // An arrow is no send: it runs under the grant without a question.
  const r = await press(c, tab, by.Apple, "ArrowDown");
  Assert.ok(r.ok, `an arrow runs unasked: ${JSON.stringify(r.error)}`);
});

addTidyTask(async function a_form_the_page_submits_on_a_key_is_stopped() {
  const { tab, c, by } = await keysTab();
  const r = await press(c, tab, by.Sneaky, "ArrowDown");
  Assert.ok(r.ok, `the key runs: ${JSON.stringify(r.error)}`);
  Assert.equal(r.result.blocked, "example.com", "the page's own submission was stopped");
  Assert.ok(!r.result.navigated, "no page loaded");
  Assert.equal(
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => content.location.search),
    "",
    "the form was not sent",
  );
  // A key is no click: an untrusted Space toggles no checkbox (vimma_activate clicks it).
  const id = c.request("agent-press", { tab: idOf(tab), label: by.Agree, key: "Space" });
  const k = await c.response(id);
  Assert.ok(k.ok, `Space on a checkbox runs: ${JSON.stringify(k.error)}`);
  Assert.equal((await pageOf(tab)).agree, false, "an untrusted Space toggles nothing");
});

addTidyTask(async function page_keys_never_reach_secret_fields() {
  const { tab, c, by } = await keysTab(SECRET_PAGE);
  await seen(tab);
  for (const [name, why] of [
    ["Password", "password"],
    ["Code", "one-time-code"],
    ["Card number", "payment card"],
    ["Account password", "password"],
  ]) {
    const r = await press(c, tab, by[name as string], "Enter");
    Assert.equal(
      r.error?.message,
      `field "${by[name as string]}" is a ${why} field; Vimma never sends it keys: ask the user to type it`,
      `${name} is refused`,
    );
  }
  const f = await press(c, tab, by.Upload, "Space");
  Assert.equal(
    f.error?.message,
    `field "${by.Upload}" is a file field; Vimma never sends it keys: ask the user to choose the file`,
    "a file field is refused",
  );
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  Assert.deepEqual(await seen(tab), [], "the page saw no key");

  // A page that may pay: a key there asks every time, under the grant too (M33).
  const id = c.request("agent-press", { tab: idOf(tab), label: by.Close, key: "Escape" });
  const q = await question();
  Assert.ok(
    (q.what as { pay?: unknown }).pay,
    `the key asks as a payment: ${JSON.stringify(q.what)}`,
  );
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.equal((await c.response(id)).error?.code, "denied", "a no presses nothing");
  Assert.deepEqual(await seen(tab), [], "the page saw no key");
});

addTidyTask(async function page_keys_refuse_a_hidden_element() {
  const { tab, c, by } = await keysTab();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    (content.document.getElementById("volume") as HTMLElement).style.display = "none";
  });
  await seen(tab);
  const r = await press(c, tab, by["5"], "ArrowRight");
  Assert.equal(
    r.error?.message,
    `label "${by["5"]}" is hidden (the page hid it after the list): call vimma_elements again`,
    "a hidden element is refused",
  );
  Assert.deepEqual(await seen(tab), [], "and gets no key");
});

addTidyTask(async function enter_on_a_link_is_refused() {
  const { tab, c, by } = await keysTab();
  for (const text of ["Away", "Mail", "Next"]) {
    const r = await press(c, tab, by[text], "Enter");
    Assert.equal(
      r.error?.message,
      `label "${by[text]}" is in a link, which Enter would follow: click it with vimma_activate`,
      `Enter on the link "${text}" is refused`,
    );
  }
  const page = await pageOf(tab);
  Assert.equal(page.search, "", "no link was followed");
  Assert.equal(gBrowser.tabs.length, 2, "and no tab opened");
  // Another key to a link follows nothing: Firefox follows a link only on Enter.
  const r = await press(c, tab, by.Next, "Space");
  Assert.ok(r.ok, `Space on a link runs: ${JSON.stringify(r.error)}`);
  Assert.ok(!r.result.navigated, "and loads nothing");
});

addTidyTask(async function enter_rechecks_its_form_after_the_pages_key_handlers() {
  const { tab, c, by } = await keysTab();
  // An empty one-field form sends nothing of note, so the grant covers Enter in it (K1); the
  // page's keydown then adds free text to the form, which Vimma's submission must not send.
  const r = await press(c, tab, by.Lookup, "Enter");
  Assert.ok(!r.result?.navigated, `the form was not sent: ${JSON.stringify(r)}`);
  Assert.equal((await pageOf(tab)).search, "", "nothing left the page");
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity.md, delivery 12 (P22). vimma_inspect reads fixed facts
// about one element of the agent's current list: its tag, a fixed list of attributes, its box,
// whether it is visible and a fixed list of computed styles. Nothing else of the element comes
// back (its text, its other attributes, a field's value), a sensitive field is only named as
// such, and the page's words come inside the untrusted-content delimiters. A label of an earlier
// page or list, or of a removed element, is refused in the one refusal form; a page that never
// answers ends the call.

"use strict";

/* global waitUntil, question -- from head.js */
/* global connectAgent, tidyTask -- from head_vimma_control.js */
/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
// The last task waits out the bound on the page's answer, several seconds.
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
const PAGE = `${DIR}file_vimma_agent_inspect.html`;
const OTHER = `${DIR}file_vimma_agent_parity.html`;
const FRAME = `${DIR}file_vimma_agent_inspect_frame.html`.replace(
  "https://example.com",
  "https://example.org",
);
const OPEN = "<untrusted-web-content>\n";
const CLOSE = "\n</untrusted-web-content>";
/** What the page holds that is not one of the fixed facts: none of it may come back. */
const NOT_FACTS = [
  "not-a-fact",
  "hunter2",
  "4111",
  "onclick",
  "data-token",
  "width: 120px",
  "Buy now text",
];

const agent = () => WorkspaceStore.agent as ContainedWorkspace;
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === agent().userContextId && !t.closing);
const idOf = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const mainId = () =>
  ww().model.workspaces.find((w: WorkspaceState) => w.name === "main")?.id as string;

async function mcp(on: boolean) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, on);
  await VimmaControl.settled();
}

/** The connections the running task opened. */
const clients: Client[] = [];

/** What a task leaves when it ends, passed or not (tidyTask): this file's state at its start. */
async function putBack() {
  for (const c of clients.splice(0)) c.close();
  AgentGate.revoke();
  if (ww().model.active !== mainId()) ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
}

registerCleanupFunction(putBack);

/** add_task, with putBack after the task however it ends. */
const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, putBack));

/** A tab in the agent workspace, loaded with `url`, hidden while the window shows `main`. */
async function openAgentTab(url = PAGE) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await waitUntil(() => tab.hidden, "the agent tab is hidden in its workspace");
  return tab;
}

/** A connection that has a grant for the session, and its first list of `tab`. */
async function granted(tab: MozTabbrowserTab) {
  const c = await connectAgent("example-agent", { track: clients });
  const id = c.request("agent-elements", { tab: idOf(tab) });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const r = await c.response(id);
  Assert.ok(r.ok, `vimma_elements runs: ${r.error?.message}`);
  return { c, r };
}

/** The label of the listed element whose text or caption is `text`. */
function labelOf(elements: string, text: string) {
  const listed = elements
    .split("\n")
    .slice(1, -1)
    .map((l) => JSON.parse(l));
  const label = listed.find((e) => e.text === text || e.caption === text)?.label;
  Assert.ok(label, `the list has "${text}": ${elements}`);
  return label as string;
}

/** The page's facts of an inspect's result, as one JSON object between the delimiters. */
function factsOf(result: { element: string }) {
  Assert.ok(result.element.startsWith(OPEN), "the facts open with the delimiter");
  Assert.ok(result.element.endsWith(CLOSE), "and close with it");
  return JSON.parse(result.element.slice(OPEN.length, -CLOSE.length));
}

addTidyTask(async function inspect_returns_only_the_fixed_facts() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r: listed } = await granted(tab);
  const buy = labelOf(listed.result.elements, "Buy now");
  const r = await c.call("agent-inspect", { tab: idOf(tab), label: buy });
  Assert.ok(r.ok, `the inspect answers: ${r.error?.message}`);
  Assert.deepEqual(
    Object.keys(r.result).sort(),
    ["box", "element", "title", "url", "visible"],
    "the page, the facts, the box and whether it is visible: nothing else",
  );
  Assert.equal(r.result.url, PAGE, "the page inspected");
  Assert.equal(r.result.title, "Inspect agent fixture", "and its title");
  Assert.equal(r.result.visible, true, "the button is visible");
  const { box } = r.result;
  Assert.equal(box.width, 120, "its width, as the page lays it out");
  Assert.greater(box.height, 0, "a height");
  Assert.ok(Number.isInteger(box.x) && Number.isInteger(box.y), "at whole pixels");
  Assert.deepEqual(factsOf(r.result), {
    tag: "button",
    attributes: {
      id: "buy",
      class: "btn primary",
      type: "submit",
      name: "buy-now",
      "aria-expanded": "false",
      "aria-label": "Buy now",
    },
    styles: {
      display: "inline-block",
      visibility: "visible",
      color: "rgb(255, 255, 255)",
      "background-color": "rgb(0, 96, 223)",
      "font-size": "16px",
    },
  });
  const all = JSON.stringify(r.result);
  for (const word of NOT_FACTS) Assert.ok(!all.includes(word), `no "${word}" in the result`);

  // A link's role and its address, resolved.
  const cart = await c.call("agent-inspect", {
    tab: idOf(tab),
    label: labelOf(listed.result.elements, "Cart"),
  });
  Assert.deepEqual(factsOf(cart.result).attributes, {
    id: "cart",
    role: "button",
    href: `${DIR}cart.html`,
  });

  // No expression, selector or list of facts reaches Vimma.
  for (const extra of [
    { expression: "document.cookie" },
    { selector: "#buy" },
    { attributes: ["value"] },
  ]) {
    const bad = await c.call("agent-inspect", { tab: idOf(tab), label: buy, ...extra });
    Assert.equal(bad.error?.code, "invalid-args", `${JSON.stringify(extra)} is refused`);
  }
  Assert.equal(tab.label, "Inspect agent fixture", "nothing on the page ran");
});

addTidyTask(async function inspect_never_returns_a_sensitive_value() {
  await mcp(true);
  const tab = await openAgentTab();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    (content.document.getElementById("pw") as HTMLInputElement).value = "hunter2-secret";
    (content.document.getElementById("card") as HTMLInputElement).value = "4111111111111111";
  });
  const { c, r: listed } = await granted(tab);
  for (const [caption, secret] of [
    ["Password", "password"],
    ["Card number", "card"],
  ] as const) {
    const r = await c.call("agent-inspect", {
      tab: idOf(tab),
      label: labelOf(listed.result.elements, caption),
    });
    Assert.ok(r.ok, `${caption}: the inspect answers: ${r.error?.message}`);
    Assert.equal(r.result.secret, secret, `${caption}: named as a ${secret} field`);
    const facts = factsOf(r.result);
    Assert.equal(facts.tag, "input", `${caption}: its tag`);
    Assert.ok(
      Object.keys(facts.attributes).every((n) => !n.startsWith("aria-value")),
      `${caption}: no aria-value* of a secret`,
    );
    Assert.deepEqual(
      Object.keys(facts.attributes).filter((n) => n.startsWith("aria-")),
      secret === "card" ? ["aria-required"] : [],
      `${caption}: only the aria- attributes that state its state`,
    );
    const all = JSON.stringify(r.result);
    for (const word of NOT_FACTS) Assert.ok(!all.includes(word), `${caption}: no "${word}"`);
  }
});

addTidyTask(async function inspect_drops_a_long_links_user_name() {
  await mcp(true);
  const tab = await openAgentTab();
  // The @ that ends the user name is past the 2,048 characters of an address shown.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.document
      .getElementById("long")
      ?.setAttribute("href", `https://${"u".repeat(2100)}:longpw-not-a-fact@example.com/x`);
  });
  const { c, r: listed } = await granted(tab);
  const r = await c.call("agent-inspect", {
    tab: idOf(tab),
    label: labelOf(listed.result.elements, "Long link"),
  });
  Assert.ok(r.ok, `the inspect answers: ${r.error?.message}`);
  const href = factsOf(r.result).attributes.href ?? "";
  Assert.ok(!href.includes("uuuu"), `no user name: ${href.slice(0, 40)}`);
  Assert.ok(!href.includes("longpw"), "no password");
});

addTidyTask(async function inspect_refuses_a_label_that_no_longer_names_its_element() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r: listed } = await granted(tab);
  const later = labelOf(listed.result.elements, "Later");
  const gone = labelOf(listed.result.elements, "Gone");
  // Hidden after the list: read, and said to be not visible.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    (content.document.getElementById("later") as HTMLElement).style.display = "none";
    content.document.getElementById("gone")?.remove();
  });
  const hidden = await c.call("agent-inspect", { tab: idOf(tab), label: later });
  Assert.ok(hidden.ok, `a hidden element is read: ${hidden.error?.message}`);
  Assert.equal(hidden.result.visible, false, "and said not to be visible");
  Assert.equal(factsOf(hidden.result).styles.display, "none", "its display says why");
  // Removed: refused in the one refusal form, with the next step.
  const removed = await c.call("agent-inspect", { tab: idOf(tab), label: gone });
  Assert.equal(removed.error?.code, "failed", "a removed element is refused");
  Assert.equal(
    removed.error?.message,
    `label "${gone}" is gone (the page removed it): call vimma_elements again`,
  );
  // A label no list gave: refused, and nothing asked.
  const unlisted = await c.call("agent-inspect", { tab: idOf(tab), label: "kkk" });
  Assert.equal(unlisted.error?.code, "failed", "an unlisted label is refused");
  Assert.ok(unlisted.error?.message.endsWith(": call vimma_elements again"), "with the next step");
  // A new page: the old page's labels name nothing on it.
  const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, OTHER);
  await SpecialPowers.spawn(tab.linkedBrowser, [OTHER], (url: string) => {
    content.location.href = url;
  });
  await loaded;
  const old = await c.call("agent-inspect", { tab: idOf(tab), label: later });
  Assert.equal(old.error?.code, "failed", "a label of the earlier page is refused");
  Assert.equal(
    old.error?.message,
    `label "${later}" is of an earlier page (a new page loaded): call vimma_elements again`,
  );
  Assert.equal(AgentGate.log[0].tool, "vimma_inspect", "each refusal is in :mcp log (M23)");
  Assert.equal(AgentGate.log[0].outcome, "failed", "as failed");
});

addTidyTask(async function inspect_reads_a_frame_as_the_list_shows_it() {
  await mcp(true);
  const tab = await openAgentTab();
  await SpecialPowers.spawn(tab.linkedBrowser, [FRAME], async (src: string) => {
    const f = content.document.createElement("iframe");
    f.src = src;
    const loaded = new Promise((resolve) => f.addEventListener("load", resolve, { once: true }));
    (content.document.getElementById("frames") as HTMLElement).append(f);
    await loaded;
  });
  const { c, r: listed } = await granted(tab);
  const r = await c.call("agent-inspect", {
    tab: idOf(tab),
    label: labelOf(listed.result.elements, "Framed button"),
  });
  Assert.ok(r.ok, `a listed element of another site's frame is read: ${r.error?.message}`);
  Assert.equal(r.result.frame, true, "its box is in the frame's viewport");
  Assert.deepEqual(factsOf(r.result).attributes, {
    id: "framed",
    type: "button",
    class: "in-frame",
  });
  Assert.ok(!JSON.stringify(r.result).includes("Framed button"), "never its text");
});

addTidyTask(async function inspect_gives_at_most_30_aria_attributes() {
  await mcp(true);
  const tab = await openAgentTab();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const menu = content.document.getElementById("menu") as HTMLElement;
    for (let i = 0; i < 35; i++) {
      menu.setAttribute(
        `aria-${String.fromCharCode(97 + (i % 26)).repeat(1 + Math.floor(i / 26))}x`,
        "1",
      );
    }
  });
  const { c, r: listed } = await granted(tab);
  const r = await c.call("agent-inspect", {
    tab: idOf(tab),
    label: labelOf(listed.result.elements, "Menu"),
  });
  Assert.ok(r.ok, `the inspect answers: ${r.error?.message}`);
  const aria = Object.keys(factsOf(r.result).attributes).filter((n) => n.startsWith("aria-"));
  Assert.equal(aria.length, 30, "30 aria- attributes");
  Assert.equal(r.result.left, 5, "and how many were left out");
});

addTidyTask(async function inspect_has_its_own_rate_and_log() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r: listed } = await granted(tab);
  const buy = labelOf(listed.result.elements, "Buy now");
  const first = await c.call("agent-inspect", { tab: idOf(tab), label: buy });
  Assert.ok(first.ok, `an inspect runs under the grant: ${first.error?.message}`);
  Assert.equal(AgentGate.waiting.length, 0, "with no question");
  Assert.equal(AgentGate.log[0].tool, "vimma_inspect", "a row in :mcp log (M23)");
  Assert.equal(AgentGate.log[0].outcome, "grant", "that ran under the grant");
  // 30 a minute, counted when asked: 1 so far.
  let busy = null;
  for (let i = 0; i < 30 && !busy; i++) {
    const x = await c.call("agent-inspect", { tab: idOf(tab), label: buy });
    if (!x.ok) busy = { i, x };
  }
  Assert.equal(busy?.i, 29, "the 31st inspect in a minute is refused");
  Assert.equal(busy?.x.error?.reason, "busy", "as busy");
  Assert.equal(AgentGate.log[0].outcome, "busy", "and logged");
  // Its own rate: a list is still allowed.
  const list = await c.call("agent-elements", { tab: idOf(tab) });
  Assert.ok(list.ok, `inspects take no list's place: ${list.error?.message}`);
});

addTidyTask(async function inspect_ends_when_the_page_never_answers() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r: listed } = await granted(tab);
  const buy = labelOf(listed.result.elements, "Buy now");
  // From here the page's Vimma actor never answers an inspect's question.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const actor = content.windowGlobalChild?.getActor("Vimma") as unknown as {
      receiveMessage: (msg: { name: string; data?: { op?: string } }) => unknown;
    };
    const own = actor.receiveMessage.bind(actor);
    actor.receiveMessage = (msg) =>
      msg.name === "Vimma:AgentElement" && msg.data?.op === "facts"
        ? new Promise(() => {})
        : own(msg);
  });
  const started = Date.now();
  const r = await c.call("agent-inspect", { tab: idOf(tab), label: buy });
  Assert.equal(r.error?.code, "failed", "the inspect is refused");
  Assert.equal(r.error?.message, "the page did not answer in time: try again");
  Assert.less(Date.now() - started, 15_000, "within the bound on the page's answer");
});

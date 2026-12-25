/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity.md, delivery 11 (P15; security.md M27, M28, M97).
// `vimma_fill` sets the text of a labelled rich text editor through Firefox's own editor, as an
// insertion: the page sees a trusted `beforeinput` and `input` of type insertText, never a key or
// a focus event, the text goes in as text and can be undone, and the page's selection is put
// back. An editor that keeps its own model takes it from `beforeinput`; one in a same-site frame
// is filled as one in the page. What was inserted counts as typed text: a script's send asks
// (M97) and so does the form the editor sits in (M28), under a grant too. A region that presents
// itself as a password, one-time-code or card field is refused, as is an editor the page hid.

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
const PAGE = `${DIR}file_vimma_agent_parity_editor.html`;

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

/** The fixture's frame of another site. */
function otherFrame(tab: MozTabbrowserTab): BrowsingContext {
  const other = tab.linkedBrowser.browsingContext?.children.find((bc) =>
    bc.currentURI?.spec.includes("?other"),
  );
  if (!other) throw new Error("the frame of another site is not there");
  return other;
}

/** A tab in the agent workspace with the fixture, and a connection granted for the session. */
async function editorTab() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const tab = gBrowser.addTab(PAGE, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, PAGE);
  // The frame's editor is listed once its document is in.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    ContentTaskUtils.waitForCondition(
      () =>
        (content.document.getElementById("frame") as HTMLIFrameElement).contentDocument
          ?.readyState === "complete",
      "the frame loaded",
    ),
  );
  await SpecialPowers.spawn(otherFrame(tab), [], () =>
    ContentTaskUtils.waitForCondition(
      () => !!content.document.querySelector("[aria-label='Other site password']"),
      "the other site's frame is ready",
    ),
  );
  const c = await connectAgent("editor-agent", { track: clients });
  const id = c.request("agent-elements", { tab: idOf(tab), kinds: ["field", "button", "link"] });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const r = await c.response(id);
  Assert.ok(r.ok, `vimma_elements runs: ${JSON.stringify(r.error)}`);
  const by: Record<string, string> = {};
  const sensitive: string[] = [];
  for (const line of r.result.elements.split("\n").slice(1, -1)) {
    const e = JSON.parse(line);
    if ("label" in e) by[e.text || e.caption || e.name] = e.label;
    if (e.sensitive) sensitive.push(e.text);
  }
  return { tab, c, by, sensitive };
}

/** One field's fill, under the grant. */
const fill = (c: Client, tab: MozTabbrowserTab, label: string | undefined, value: string) => {
  Assert.ok(label, "the list has the field");
  return c.call("agent-fill", { tab: idOf(tab), fields: [{ label, value }] });
};

/** What the page saw, as `type id isTrusted inputType`, and forgets it. */
const seen = (tab: MozTabbrowserTab): Promise<string[]> =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const page = content.wrappedJSObject;
    const out = JSON.parse(JSON.stringify(page.seen));
    page.seen = new page.Array();
    return out;
  });

/** An element's rendered text, by its id. */
const textOf = (tab: MozTabbrowserTab, id: string) =>
  SpecialPowers.spawn(
    tab.linkedBrowser,
    [id],
    (which: string) => (content.document.getElementById(which) as HTMLElement).innerText,
  );

addTidyTask(async function fill_inserts_into_rich_text_without_key_events() {
  const { tab, c, by } = await editorTab();
  // The page's own selection, which the fill must leave as it found it.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const doc = content.document;
    doc.getSelection()?.selectAllChildren(doc.getElementById("before") as Node);
  });
  await seen(tab);

  const value = 'Hello <b>world</b> <img src="x" onerror="alert(1)">\nsecond line';
  const r = await fill(c, tab, by["Plain editor"], value);
  Assert.ok(r.ok, `the plain editor is filled: ${JSON.stringify(r.error)}`);
  Assert.equal(r.result.filled, 1, "one field filled");
  Assert.ok(!r.result.reset, "and its text stuck");
  Assert.equal(
    (await textOf(tab, "plain")).replace(/\n$/, ""),
    value,
    "the editor holds the text, the old text replaced",
  );
  const page = await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const doc = content.document;
    const plain = doc.getElementById("plain") as HTMLElement;
    return {
      markup: plain.querySelectorAll("b, img, script").length,
      active: doc.activeElement?.localName,
      selection: doc.getSelection()?.toString(),
      canUndo: content.docShell?.editor?.canUndo,
    };
  });
  Assert.equal(page.markup, 0, "the text went in as text: no element was made from it");
  Assert.equal(page.active, "body", "nothing was focused");
  Assert.equal(page.selection, "before", "the page's selection was put back");
  Assert.ok(page.canUndo, "the insertion is on the editor's undo stack");
  const events = await seen(tab);
  Assert.ok(
    events.includes("beforeinput plain true insertText"),
    `a trusted beforeinput of an insertion: ${events}`,
  );
  Assert.ok(events.includes("input plain true insertText"), `and a trusted input: ${events}`);
  Assert.deepEqual(
    events.filter((e) => /^(key|focus)/.test(e)),
    [],
    "no key and no focus event reached the page",
  );

  // Undone as the user's own typing is.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.docShell?.editor?.undo();
  });
  Assert.equal(
    (await textOf(tab, "plain")).trim(),
    "draft bold",
    "an undo gives the editor's text back",
  );

  // An editor that keeps its own model takes the text from beforeinput.
  const m = await fill(c, tab, by["Model editor"], "from the agent");
  Assert.ok(m.ok && !m.result.reset, `the model editor is filled: ${JSON.stringify(m)}`);
  Assert.equal(
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => content.wrappedJSObject.model),
    "from the agent",
    "its model has the text",
  );

  // A text area an editor renders from: its input event runs as for any fill.
  const md = await fill(c, tab, by.Markdown, "# Title\n\ntext");
  Assert.ok(md.ok, `the text area is filled: ${JSON.stringify(md.error)}`);
  Assert.equal(
    await SpecialPowers.spawn(
      tab.linkedBrowser,
      [],
      () => content.document.getElementById("preview")?.textContent,
    ),
    "# Title\n\ntext",
    "its preview follows",
  );

  // An editor in a same-site frame.
  const f = await fill(c, tab, by["Frame editor"], "framed");
  Assert.ok(f.ok && !f.result.reset, `the frame's editor is filled: ${JSON.stringify(f)}`);
  Assert.equal(
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      const frame = content.document.getElementById("frame") as HTMLIFrameElement;
      return frame.contentDocument?.getElementById("inner")?.textContent;
    }),
    "framed",
    "the frame's editor holds the text",
  );

  // And one in a frame of another site, in that frame's own process: text typed into a site
  // the task has not used asks once for that site, under the grant too (agent-task-sites T5).
  const oid = c.request("agent-fill", {
    tab: idOf(tab),
    fields: [{ label: by["Other site editor"], value: "elsewhere" }],
  });
  const asked = await question();
  Assert.equal(asked.tool, "vimma_fill", "the other site's fill asks");
  AgentGate.answer(asked.id, { kind: "once" });
  const o = await c.response(oid);
  Assert.ok(o.ok && !o.result.reset, `the other site's editor is filled: ${JSON.stringify(o)}`);
  Assert.equal(
    await SpecialPowers.spawn(
      otherFrame(tab),
      [],
      () => content.document.getElementById("inner")?.textContent,
    ),
    "elsewhere",
    "the other site's editor holds the text",
  );
});

addTidyTask(async function inserted_text_asks_the_send_question() {
  const { tab, c, by } = await editorTab();
  Assert.ok((await fill(c, tab, by["Plain editor"], "meet at noon")).ok, "filled");
  // A script's send after the insertion asks, under the grant (M97).
  let id = c.request("agent-activate", { tab: idOf(tab), label: by.Send });
  let q = await question();
  Assert.equal(q.tool, "vimma_activate", "the click asks");
  const typed = (q.what as { typed?: { fields?: { name: string; value: string }[] } }).typed;
  Assert.ok(
    typed?.fields?.some((f) => f.value === "meet at noon"),
    `the question shows the inserted text: ${JSON.stringify(q.what)}`,
  );
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.equal((await c.response(id)).error?.code, "denied", "a no clicks nothing");

  // The form an editor sits in sends what it holds: asked as a form with free text (M28).
  Assert.ok((await fill(c, tab, by.Comment, "a comment")).ok, "the comment is filled");
  id = c.request("agent-activate", { tab: idOf(tab), label: by.Publish });
  q = await question();
  // Asked under the grant: the form sends free text.
  Assert.equal(q.tool, "vimma_activate", "the form's click asks");
  const sent = (q.what as { sent?: { fields?: { value?: string }[] } }).sent;
  Assert.ok(
    sent?.fields?.some((f) => f.value === "a comment"),
    `the form's question shows the comment: ${JSON.stringify(q.what)}`,
  );
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.equal((await c.response(id)).error?.code, "denied", "a no sends nothing");
  Assert.equal(
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => content.location.search),
    "",
    "the form was not sent",
  );
});

addTidyTask(async function editor_secrets_are_never_filled() {
  const { tab, c, by, sensitive } = await editorTab();
  for (const [name, what] of [
    ["Other site password", "password"],
    ["Password", "password"],
    ["Verification code", "one-time-code"],
    ["Pay with", "payment card"],
    ["CVC", "payment card"],
    ["Entry", "one-time-code"],
    ["Secret", "password"],
  ]) {
    const r = await fill(c, tab, by[name as string], "1234");
    Assert.equal(
      r.error?.message,
      `field "${by[name as string]}" is a ${what} field; Vimma never fills it: ask the user to type it`,
      `${name} is refused`,
    );
  }
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  Assert.deepEqual(
    sensitive.sort(),
    [
      "CVC",
      "Entry",
      "Other site password",
      "Password",
      "Password notes",
      "Pay with",
      "Secret",
      "Verification code",
    ],
    "the list marks each of them sensitive, and no other editor",
  );
  Assert.deepEqual(
    (await seen(tab)).filter((e) => /input/.test(e)),
    [],
    "the page saw no insertion",
  );
});

addTidyTask(async function fill_refuses_an_editor_the_page_hid() {
  const { tab, c, by } = await editorTab();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    (content.document.getElementById("plain") as HTMLElement).style.display = "none";
  });
  const r = await fill(c, tab, by["Plain editor"], "x");
  Assert.equal(
    r.error?.message,
    `label "${by["Plain editor"]}" is hidden (the page hid it after the list): call vimma_elements again`,
    "a hidden editor is refused",
  );
  Assert.equal(await textOf(tab, "plain"), "draft bold", "and keeps its text");
});

addTidyTask(async function editor_text_counts_wherever_the_editor_is() {
  // Under a grant, a form that sends only a hidden field runs unasked; once the agent inserted
  // text in an editor of the same document, outside the form or in a shadow root inside it, or
  // in another frame of the tab, the page's script may send it with that form: it asks.
  for (const editor of ["Outside editor", "Shadow editor", "Frame editor"]) {
    const { tab, c, by } = await editorTab();
    Assert.ok((await fill(c, tab, by[editor], `text of ${editor}`)).ok, `${editor} filled`);
    const id = c.request("agent-activate", { tab: idOf(tab), label: by.Post });
    const q = await question();
    Assert.equal(q.tool, "vimma_activate", `${editor}: the form asks under the grant`);
    const sent = (q.what as { sent?: { fields?: { value?: string }[] } }).sent;
    Assert.ok(
      sent?.fields?.some((f) => f.value === `text of ${editor}`),
      `${editor}: the question shows the text: ${JSON.stringify(q.what)}`,
    );
    AgentGate.answer(q.id, { kind: "deny" });
    Assert.equal((await c.response(id)).error?.code, "denied", `${editor}: a no sends nothing`);
    if (editor === "Frame editor") {
      // A script's send in the top document after text in a frame asks too (M97).
      const sid = c.request("agent-activate", { tab: idOf(tab), label: by.Send });
      const sq = await question();
      const typed = (sq.what as { typed?: { fields?: { value?: string }[] } }).typed;
      Assert.ok(
        typed?.fields?.some((f) => f.value === "text of Frame editor"),
        `the script send shows the frame's text: ${JSON.stringify(sq.what)}`,
      );
      AgentGate.answer(sq.id, { kind: "deny" });
      await c.response(sid);
    }
    await putBack();
  }
});

addTidyTask(async function fill_refuses_an_element_inside_an_editor() {
  const { tab, c, by } = await editorTab();
  Assert.ok(by["Notes link"], "the link inside the editor is listed");
  const r = await fill(c, tab, by["Notes link"], "1234");
  Assert.equal(
    r.error?.message,
    `label "${by["Notes link"]}" is a link, not a field: use vimma_activate`,
    "only the editor itself is filled, never an element inside it",
  );
  Assert.equal(
    await SpecialPowers.spawn(tab.linkedBrowser, [], () =>
      content.document.getElementById("notes")?.textContent?.trim(),
    ),
    "Notes link",
    "the editor named as a password is untouched",
  );
});

addTidyTask(async function fill_in_a_shown_tab_leaves_the_focus_where_it_was() {
  const { tab, c, by } = await editorTab();
  // The agent tab shown in the window, which has focus: the page sees focus events.
  ww().switchTo({ id: agent().id });
  await BrowserTestUtils.switchTab(gBrowser, tab);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const doc = content.document;
    (doc.getElementById("md") as HTMLElement).focus();
  });
  await seen(tab);
  const r = await fill(c, tab, by["Plain editor"], "shown");
  Assert.ok(r.ok, `filled in a shown tab: ${JSON.stringify(r.error)}`);
  const page = await SpecialPowers.spawn(tab.linkedBrowser, [], () => ({
    active: content.document.activeElement?.id,
    text: (content.document.getElementById("plain") as HTMLElement).innerText.trim(),
  }));
  Assert.equal(page.text, "shown", "the editor holds the text");
  Assert.equal(page.active, "md", "the field the page had focused has the focus again");
  Assert.deepEqual(
    (await seen(tab)).filter((e) => /^key/.test(e)),
    [],
    "no key event reached the page",
  );
});

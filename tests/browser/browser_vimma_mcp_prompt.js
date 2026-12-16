/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/vimma-mcp.md, sub-PR 2b: the agent question line. It opens by itself only in
// a focused window, out of fields, after 1,500 ms without a key (decision 14); otherwise it
// waits as `◇ agent 1?` for ctrl+b shift+a. Armed after security.dialog_enable_delay, held keys
// never count, other keys neither allow nor deny (13); a count and `a` grant every tool
// (20, mcp-grants G1) with a notice naming the scope and `◇ agent 14m` (23, 24, G3), and
// ctrl+b shift+a ends it at once (G4); timeouts deny with a notice (16); questions one at a time (17); `x`
// mutes (18). It never takes focus. browser_vimma_mcp_control.js has the window not in front
// (15), full control (29 C) and `:control` (29 D).

"use strict";

/* global focusContent, waitUntil, shownNoticeText, vimmaStateOf -- from head.js */
/* global Client -- from head_vimma_control.js */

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
const { CONTROL_UNTIL_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/control-ops.mjs",
);

const CONTROL = "vimma.control.enabled";
const ASK_TIMEOUT = "vimma.mcp.askTimeoutMs";
const ARMING = "security.dialog_enable_delay";
const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_page.html`;
const FORM = `data:text/html,<input id="f" value="">`;

registerCleanupFunction(async () => {
  for (const pref of [CONTROL, MCP_ENABLED_PREF, ASK_TIMEOUT, ARMING, CONTROL_UNTIL_PREF]) {
    Services.prefs.clearUserPref(pref);
  }
  AgentGate.revoke();
  await VimmaControl.settled();
});

/** The line, or null while there is none. */
const line = () =>
  /** @type {HTMLElement | null} */ (document.getElementById("vimma-agent-prompt"));
const lineOpen = () => !!line() && !(/** @type {HTMLElement} */ (line()).hidden);
const lineText = () => line()?.querySelector(".vimma-agent-prompt-text")?.textContent ?? "";
const hintShown = () => {
  const hint = /** @type {HTMLElement | null | undefined} */ (
    line()?.querySelector(".vimma-agent-prompt-hint")
  );
  return !!hint && !hint.hidden && hint.textContent !== "";
};
const segment = () =>
  document.querySelector('#vimma-statusbar [data-segment="agent"]')?.textContent ?? null;
/** The rename prompt, or null while there is none. */
/** @typedef {NonNullable<Document["commandDispatcher"]>} CommandDispatcher */
const renamePrompt = () =>
  /** @type {HTMLElement | null} */ (document.getElementById("vimma-rename"));

async function setSwitches({ control = false, mcp = false }) {
  Services.prefs.setBoolPref(CONTROL, control);
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, mcp);
  await VimmaControl.settled();
}

/** An agent connection, after its agent-hello. */
async function agentClient(name = "example-agent") {
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  const welcome = await c.handshake({ protocol: 2, role: "agent" });
  Assert.equal(welcome?.role, "agent", "an agent connection");
  await c.call("agent-hello", { client: { name }, via: "example" });
  return c;
}

/** Quiet keys and a focused page: the question may open by itself after 1,500 ms. */
async function calmPage() {
  await focusContent(gBrowser.selectedBrowser);
  await new Promise((r) => setTimeout(r, 1600));
}

/** Wait until the line is open and armed. */
async function armed() {
  await waitUntil(lineOpen, "the question line opens");
  await waitUntil(hintShown, "and arms");
}

add_task(async function setup() {
  BrowserTestUtils.startLoadingURIString(gBrowser.selectedBrowser, PAGE);
  await BrowserTestUtils.browserLoaded(gBrowser.selectedBrowser, false, PAGE);
});

add_task(async function test_the_line_opens_arms_and_ignores_stray_keys() {
  await setSwitches({ mcp: true });
  Services.prefs.setIntPref(ARMING, 1000);
  await calmPage();
  // A browser window's document is a chrome document, which has a command dispatcher.
  const focused =
    /** @type {CommandDispatcher} */ (document.commandDispatcher).focusedElement ??
    document.activeElement;
  const c = await agentClient();
  const id = c.request("agent-tabs");
  await waitUntil(lineOpen, "the question opens by itself");
  Assert.equal(
    lineText(),
    "◇ example-agent wants vimma_tabs: the list of agent tabs (0)",
    "it says who wants what",
  );
  Assert.equal(
    /** @type {HTMLElement} */ (line()).getAttribute("role"),
    "alertdialog",
    "an alertdialog",
  );
  // Drawn at the window's foot over the page, like the command line: seen, and no reflow.
  const panel = /** @type {Element} */ (
    /** @type {HTMLElement} */ (line()).querySelector(".vimma-cmdline-panel")
  ).getBoundingClientRect();
  const bar = /** @type {HTMLElement} */ (
    document.getElementById("vimma-statusbar")
  ).getBoundingClientRect();
  Assert.greater(panel.height, 0, "the line is drawn");
  Assert.ok(Math.abs(panel.bottom - bar.top) < 1, "just above the status bar");
  Assert.equal(
    /** @type {HTMLElement} */ (line()).getBoundingClientRect().height,
    0,
    "a zero-height row",
  );
  Assert.equal(
    /** @type {HTMLElement} */ (line()).getAttribute("aria-label"),
    lineText(),
    "named by its question",
  );
  Assert.ok(!hintShown(), "the hint waits for the arming delay");
  Assert.equal(
    /** @type {CommandDispatcher} */ (document.commandDispatcher).focusedElement ??
      document.activeElement,
    focused,
    "the line takes no focus",
  );

  EventUtils.synthesizeKey("y");
  await new Promise((r) => setTimeout(r, 100));
  Assert.equal(AgentGate.waiting.length, 1, "y before the line is armed does nothing");

  await waitUntil(hintShown, "armed after the delay");
  Assert.equal(
    /** @type {Element} */ (
      /** @type {HTMLElement} */ (line()).querySelector(".vimma-agent-prompt-hint")
    ).textContent,
    "y once · a until it quits · n deny · x mute",
    "the hint names the keys; the grant's notice says what still asks",
  );
  EventUtils.synthesizeKey("y", { repeat: true });
  for (const key of ["j", "q", " "]) EventUtils.synthesizeKey(key);
  await new Promise((r) => setTimeout(r, 100));
  Assert.equal(AgentGate.waiting.length, 1, "a held y and other keys neither allow nor deny");
  Assert.ok(lineOpen(), "the line stays");

  EventUtils.synthesizeKey("y");
  const r = await c.response(id);
  Assert.ok(r.ok, "y allows");
  await waitUntil(() => !lineOpen(), "and the line closes");
  c.close();
  await setSwitches({});
});

add_task(async function test_n_esc_enter_deny_and_x_mutes() {
  await setSwitches({ mcp: true });
  Services.prefs.setIntPref(ARMING, 100);
  const c = await agentClient();
  for (const key of ["n", "KEY_Escape", "KEY_Enter"]) {
    await calmPage();
    const id = c.request("agent-tabs");
    await armed();
    // Each round's notice says the same: hidden, so that the round before's does not count.
    vimmaStateOf(window).notice.hide();
    EventUtils.synthesizeKey(key);
    const r = await c.response(id);
    Assert.equal(r.error?.code, "denied", `${key} denies`);
    Assert.equal(r.error?.reason, "user", "as the user's no");
    await waitUntil(
      () => shownNoticeText() === "denied vimma_tabs to example-agent",
      `${key}: the notice says so`,
    );
    // Three noes in a row would mute: a yes in between keeps the connection asking.
    if (key !== "KEY_Enter") {
      await calmPage();
      const ok = c.request("agent-tabs");
      await armed();
      EventUtils.synthesizeKey("y");
      Assert.ok((await c.response(ok)).ok, "y in between");
    }
  }
  await calmPage();
  const one = c.request("agent-tabs");
  const two = c.request("agent-tabs");
  await armed();
  EventUtils.synthesizeKey("x");
  Assert.equal((await c.response(one)).error?.reason, "user", "x denies the one asked");
  Assert.equal((await c.response(two)).error?.reason, "muted", "and the queued ones");
  await waitUntil(
    () => shownNoticeText().endsWith("muted until it reconnects"),
    "the notice says muted",
  );
  Assert.equal((await c.call("agent-tabs")).error?.reason, "muted", "it stays muted");
  c.close();
  await setSwitches({});
});

add_task(async function test_a_count_and_a_grant_minutes_shown_in_the_status_bar() {
  await setSwitches({ mcp: true });
  Services.prefs.setIntPref(ARMING, 100);
  const c = await agentClient();
  await waitUntil(() => segment() === "◇ agent", "the segment shows while an agent is connected");
  await calmPage();
  const id = c.request("agent-tabs");
  await armed();
  Assert.equal(segment(), "◇ agent 1?", "a question waits");
  for (const key of ["1", "5", "a"]) EventUtils.synthesizeKey(key);
  Assert.ok((await c.response(id)).ok, "15a allows");
  await waitUntil(
    () =>
      shownNoticeText() ===
      "example-agent may use the agent workspace for 15 min; paying and sending text or personal " +
        "details still ask (ctrl+b shift+a ends it)",
    "the grant notice names its scope and the key that ends it",
  );
  await waitUntil(() => segment() === "◇ agent 15m", "the status bar counts the grant down");

  const r = await c.call("agent-tabs");
  Assert.ok(r.ok, "the next call runs unasked");
  await waitUntil(
    () => shownNoticeText() === "example-agent listed the agent tabs (grant, 15m left)",
    "and shows what it did",
  );
  Assert.ok(!lineOpen(), "without a question");

  // With nothing waiting, ctrl+b shift+a ends the grant at once (mcp-grants G4).
  await focusContent(gBrowser.selectedBrowser);
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("A", { shiftKey: true });
  await waitUntil(() => AgentGate.grants().length === 0, "ctrl+b shift+a ends the grant");
  Assert.ok(
    !renamePrompt() || /** @type {HTMLElement} */ (renamePrompt()).hidden,
    "without a second question",
  );
  await waitUntil(() => shownNoticeText() === "mcp: ended 1 agent grant", "and says so");
  await waitUntil(() => segment() === "◇ agent", "and the segment drops the minutes");
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("A", { shiftKey: true });
  await waitUntil(
    () => shownNoticeText() === "no agent requests waiting and no grants",
    "with none left, it says so",
  );
  c.close();
  await waitUntil(() => segment() === null, "the segment goes with the last agent");
  await setSwitches({});
});

// docs/specs/mcp-session-grants.md S1, S6: a bare `a` allows the agent until it quits, with no
// minutes in the notice, the status bar or the notices of the calls under it.
add_task(async function test_a_bare_a_grants_until_the_agent_quits() {
  await setSwitches({ mcp: true });
  Services.prefs.setIntPref(ARMING, 100);
  const c = await agentClient();
  await calmPage();
  const id = c.request("agent-tabs");
  await armed();
  EventUtils.synthesizeKey("a");
  Assert.ok((await c.response(id)).ok, "a allows");
  await waitUntil(
    () =>
      shownNoticeText() ===
      "example-agent may use the agent workspace until it quits; paying and sending text or " +
        "personal details still ask (ctrl+b shift+a ends it)",
    "the grant notice says it lasts until the agent quits",
  );
  await waitUntil(() => segment() === "◇ agent granted", "the status bar says a grant runs");
  Assert.ok((await c.call("agent-tabs")).ok, "the next call runs unasked");
  await waitUntil(
    () => shownNoticeText() === "example-agent listed the agent tabs (grant)",
    "and its notice names no minutes",
  );
  c.close();
  await waitUntil(() => segment() === null, "the grant goes with the agent");
  await setSwitches({});
});

add_task(async function test_typing_in_a_field_waits_for_ctrl_b_shift_a() {
  await setSwitches({ mcp: true });
  Services.prefs.setIntPref(ARMING, 100);
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, FORM);
  await focusContent(tab.linkedBrowser);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    /** @type {HTMLInputElement} */ (content.document.getElementById("f")).focus(),
  );
  const c = await agentClient();
  const id = c.request("agent-tabs");
  for (const ch of "hello") {
    EventUtils.synthesizeKey(ch);
    await new Promise((r) => setTimeout(r, 300));
  }
  await new Promise((r) => setTimeout(r, 1800));
  Assert.ok(!lineOpen(), "the question does not open while focus is in a field");
  Assert.equal(segment(), "◇ agent 1?", "it waits in the status bar");
  const { value, focused } = await SpecialPowers.spawn(tab.linkedBrowser, [], () => ({
    value: /** @type {HTMLInputElement} */ (content.document.getElementById("f")).value,
    focused: content.document.activeElement?.id,
  }));
  Assert.equal(value, "hello", "every character reached the field");
  Assert.equal(focused, "f", "and the field kept focus");

  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("A", { shiftKey: true });
  await armed();
  EventUtils.synthesizeKey("y");
  Assert.ok((await c.response(id)).ok, "answered after ctrl+b shift+a");
  const after = await SpecialPowers.spawn(tab.linkedBrowser, [], () => ({
    value: /** @type {HTMLInputElement} */ (content.document.getElementById("f")).value,
    focused: content.document.activeElement?.id,
  }));
  Assert.deepEqual(after, { value: "hello", focused: "f" }, "the y never reached the field");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await setSwitches({});
});

add_task(async function test_timeouts_deny_and_questions_come_one_at_a_time() {
  await setSwitches({ mcp: true });
  Services.prefs.setIntPref(ARMING, 100);
  Services.prefs.setIntPref(ASK_TIMEOUT, 3000);
  const c = await agentClient();
  await calmPage();
  const first = c.request("agent-tabs");
  const second = c.request("agent-close", { tab: "999999" });
  await armed();
  Assert.ok(lineText().includes("vimma_tabs"), "the oldest first");
  await waitUntil(() => segment() === "◇ agent 1?", "one more waits behind it");
  EventUtils.synthesizeKey("y");
  Assert.ok((await c.response(first)).ok, "the first is answered");
  const r2 = await c.response(second);
  Assert.equal(r2.error?.code, "invalid-args", "a tab that is not the agent's never asks");

  await calmPage();
  const third = c.request("agent-tabs");
  await waitUntil(lineOpen, "asked");
  const r3 = await c.response(third);
  Assert.equal(r3.error?.reason, "timeout", "no answer in time denies");
  await waitUntil(() => !lineOpen(), "the line closes");
  await waitUntil(() => shownNoticeText() === "agent request timed out (denied)", "with a notice");
  c.close();
  Services.prefs.clearUserPref(ASK_TIMEOUT);
  await setSwitches({});
});

// Issue #1790: a notice (such as the one for a call that ran under a grant) sits above the
// question line, as above the command line, never over its key hint: on a dangerous download
// the hint names `!`, the only key that allows the file.
add_task(async function test_a_notice_never_covers_the_question_or_its_hint() {
  await setSwitches({ mcp: true });
  Services.prefs.setIntPref(ARMING, 100);
  const { VimmaHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
  );
  const notice = /** @type {NonNullable<ReturnType<typeof VimmaHost._state>>} */ (
    VimmaHost._state(window)
  ).notice;
  const toast = () => /** @type {HTMLElement} */ (document.getElementById("vimma-notice"));
  const bar = () =>
    /** @type {HTMLElement} */ (document.getElementById("vimma-statusbar")).getBoundingClientRect();
  const c = await agentClient();
  await calmPage();
  // The notice first, then the question, as a granted call then a call that asks.
  notice.show('example-agent filled 3 fields in "Contact us" (grant)', { ms: 60000 });
  const id = c.request("agent-tabs");
  await armed();
  let lineHeight = 0;
  /** @param {string} when */
  const clear = async (when) => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const open = /** @type {HTMLElement} */ (line());
    const panel = /** @type {Element} */ (
      open.querySelector(".vimma-cmdline-panel")
    ).getBoundingClientRect();
    const hint = /** @type {Element} */ (
      open.querySelector(".vimma-agent-prompt-hint")
    ).getBoundingClientRect();
    const box = toast().getBoundingClientRect();
    lineHeight = panel.height;
    Assert.ok(toast().matches(":popover-open"), `${when}: the notice shows`);
    Assert.lessOrEqual(box.bottom, panel.top, `${when}: above the question line`);
    Assert.ok(
      box.bottom <= hint.top || box.right <= hint.left || box.left >= hint.right,
      `${when}: clear of the hint`,
    );
  };
  await clear("notice before the question");
  // And a notice that comes while the question shows.
  notice.show("example-agent opened 127.0.0.1 (grant)", { ms: 60000 });
  await clear("notice during the question");
  EventUtils.synthesizeKey("y");
  Assert.ok((await c.response(id)).ok, "y allows");
  await waitUntil(() => !lineOpen(), "the line closes");
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  Assert.ok(toast().matches(":popover-open"), "a notice still shows");
  Assert.less(
    bar().top - toast().getBoundingClientRect().bottom,
    lineHeight,
    "with the line closed, the notice is back just above the status bar",
  );
  // The update question is the same line with its own id (docs/specs/update-notices.md).
  const update = /** @type {NonNullable<ReturnType<typeof VimmaHost._state>>} */ (
    VimmaHost._state(window)
  ).updatePrompt;
  update.show(
    { parts: [{ text: "Vimma 9.9 fixes security issues" }], hint: "y · n", label: "u" },
    0,
  );
  notice.show("a notice over the update question", { ms: 60000 });
  try {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const panel = /** @type {Element} */ (
      document.querySelector("#vimma-update-prompt .vimma-cmdline-panel")
    ).getBoundingClientRect();
    Assert.greater(panel.height, 0, "the update question shows");
    Assert.lessOrEqual(toast().getBoundingClientRect().bottom, panel.top, "the notice is above it");
  } finally {
    // Removed, not only hidden: this window had no update line before, and later tests expect
    // none between the page and the status bar (browser_vimma_statusbar.js).
    update.destroy();
    notice.hide();
  }
  c.close();
  await setSwitches({});
});

// Issue #1813: in a narrow window the question line's hint goes under the question and wraps
// between its words, inside the window, as in the chat window's slot (#1788): kept whole on the
// question's row, it ran past the window's edge and hid keys such as `a` and `x`.
add_task(async function test_in_a_narrow_window_the_hint_stays_inside_it() {
  await setSwitches({ mcp: true });
  Services.prefs.setIntPref(ARMING, 100);
  const c = await agentClient();
  await calmPage();
  const id = c.request("agent-tabs");
  await armed();
  const open = /** @type {HTMLElement} */ (line());
  const panel = /** @type {HTMLElement} */ (open.querySelector(".vimma-cmdline-panel"));
  const hint = /** @type {HTMLElement} */ (open.querySelector(".vimma-agent-prompt-hint"));
  const words = /** @type {HTMLElement} */ (open.querySelector(".vimma-agent-prompt-text"));
  try {
    // The line spans the window, so its width stands for the window's.
    for (const width of ["", "360px", "240px"]) {
      open.style.width = width;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const box = panel.getBoundingClientRect();
      const left = box.left + panel.clientLeft;
      const inner = { left, right: left + panel.clientWidth };
      for (const part of [words, hint]) {
        for (const r of part.getClientRects()) {
          Assert.lessOrEqual(
            r.right,
            inner.right + 0.5,
            `${width || "default"}: "${part.textContent?.slice(0, 24)}" ends inside the window`,
          );
          Assert.greaterOrEqual(r.left, inner.left - 0.5, "and starts inside it");
        }
      }
      if (!width) {
        // In a wide window the hint stays right after a short question, as before.
        const q = words.getBoundingClientRect();
        const h = hint.getBoundingClientRect();
        Assert.equal(h.top, q.top, "default: the hint on the question's row");
        Assert.less(h.left - q.right, 40, "default: right after the question");
      }
    }
    Assert.equal(hint.textContent, "y once · a until it quits · n deny · x mute", "the whole hint");
  } finally {
    open.style.width = "";
  }
  EventUtils.synthesizeKey("y");
  Assert.ok((await c.response(id)).ok, "y allows");
  await waitUntil(() => !lineOpen(), "the line closes");
  c.close();
  await setSwitches({});
});

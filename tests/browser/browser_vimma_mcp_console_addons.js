/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/mcp-forms.md F22 (since changed): `vimma_console` (`agent-console`) answers
// with the page's own script errors, console errors and warnings and failed requests. What an
// add-on does in the agent's tab (its content script's console calls, errors and requests, a
// script it injects, a frame of its own in the page and that frame's requests) is the add-on's,
// not the page's, and is left out (security.md M30).

"use strict";

/* global Client -- from head_vimma_control.js */
/* global installFixtureAddon -- from head_vimma_extensions.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_extensions.js", this);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { AgentConsole } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/AgentConsole.sys.mjs",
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
const { UNTRUSTED_CLOSE, UNTRUSTED_OPEN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_console.html`;
const SJS = `${DIR}file_vimma_agent_console.sjs`;

registerCleanupFunction(async () => {
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
  ww().switchTo({ id: mainId() });
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
});

const agent = () => /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
const idOf = (/** @type {MozTabbrowserTab} */ tab) => String(tab.linkedBrowser.browserId);
const ww = () => /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));
const mainId = () =>
  /** @type {string} */ (
    ww().model.workspaces.find((/** @type {WorkspaceState} */ w) => w.name === "main")?.id
  );

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 20, 250);

const OTHER_FRAME = `${DIR.replace("example.com", "example.org")}file_vimma_agent_console_frame.html`;

/**
 * The add-on's content script, in every page of the test directory: it logs, throws, rejects a
 * promise from no script frame (so its error names no file), requests a missing image, and puts
 * two frames of its own in the page, one of them sandboxed.
 */
const CONTENT = `"use strict";
console.warn("warning from the add-on's content script");
console.error("error from the add-on's content script", 7);
const img = document.createElement("img");
img.src = ${JSON.stringify(`${SJS}?status=404&addon=image`)};
document.body.append(img);
for (const sandboxed of [false, true]) {
  const frame = document.createElement("iframe");
  if (sandboxed) frame.setAttribute("sandbox", "allow-scripts");
  frame.src = browser.runtime.getURL("frame.html") + (sandboxed ? "?sandboxed" : "");
  document.body.append(frame);
}
setTimeout(() => {
  throw new Error("thrown by the add-on's content script");
}, 0);
setTimeout(Promise.reject.bind(Promise), 0, "rejected by the add-on's content script");
`;

/** The add-on's frame in the page: it logs, throws, fails a request and holds a web page. */
const FRAME_HTML = `<!doctype html><meta charset=utf-8><script src=frame.js></script>
<iframe src="${OTHER_FRAME}?in-the-addons-frame"></iframe>`;
const FRAME_SCRIPT = `"use strict";
console.warn("warning from the add-on's frame");
console.error("error from the add-on's frame");
fetch(${JSON.stringify(`${SJS}?status=404&addon=frame`)} + location.search).catch(() => {});
setTimeout(() => {
  throw new Error("thrown by the add-on's frame");
}, 0);
`;

/** Injects code as a string into the tab, as tabs.executeScript does. */
const BACKGROUND = `"use strict";
browser.test.onMessage.addListener(async (msg, url) => {
  if (msg !== "inject") return;
  const [tab] = await browser.tabs.query({ url });
  await browser.tabs.executeScript(tab.id, {
    code: 'console.warn("warning from the add-on\\'s injected code"); ' +
      'setTimeout(() => { throw new Error("thrown by the add-on\\'s injected code"); }, 0);',
  });
  browser.test.sendMessage("injected");
});
browser.test.sendMessage("background-ready");
`;

/** A Manifest V3 add-on's content script, which runs in a sandbox of its own too. */
const CONTENT_MV3 = `"use strict";
console.warn("warning from the MV3 add-on's content script");
setTimeout(() => {
  throw new Error("thrown by the MV3 add-on's content script");
}, 0);
`;

/** The same add-on's script in the page's own world (Firefox names it "<anonymous code>"). */
const MAIN_WORLD = `console.warn("warning from the MV3 add-on's script in the page's world");`;

/** The page's own rejection from no script frame, which names no file either. */
const PAGE_REJECTION = `setTimeout(Promise.reject.bind(Promise), 0, "rejected by the page");`;

/** The JSON lines inside one list's delimiters. @param {string} wrapped */
function lines(wrapped) {
  Assert.ok(wrapped.startsWith(`${UNTRUSTED_OPEN}\n`), "the list opens the delimiters");
  Assert.ok(wrapped.endsWith(`\n${UNTRUSTED_CLOSE}`), "and closes them");
  const inner = wrapped.slice(UNTRUSTED_OPEN.length + 1, -UNTRUSTED_CLOSE.length - 1);
  return inner ? inner.split("\n").map((l) => JSON.parse(l)) : [];
}

add_task(async function test_console_keeps_the_pages_own_messages_not_an_addons() {
  const addon = await installFixtureAddon({
    id: "console-addon@vimma.test",
    button: false,
    manifest: {
      permissions: ["tabs", "https://example.com/*"],
      content_scripts: [{ matches: [`${DIR}*`], js: ["content.js"], run_at: "document_end" }],
      web_accessible_resources: ["frame.html", "frame.js"],
    },
    files: {
      "background.js": BACKGROUND,
      "content.js": CONTENT,
      "frame.html": FRAME_HTML,
      "frame.js": FRAME_SCRIPT,
    },
  });
  await installFixtureAddon({
    id: "console-addon-mv3@vimma.test",
    button: false,
    manifest: {
      manifest_version: 3,
      permissions: [],
      host_permissions: ["https://example.com/*"],
      content_scripts: [
        { matches: [`${DIR}*`], js: ["content.js"], run_at: "document_end" },
        { matches: [`${DIR}*`], js: ["main.js"], run_at: "document_end", world: "MAIN" },
      ],
    },
    files: { "content.js": CONTENT_MV3, "main.js": MAIN_WORLD },
  });
  // Positive control: every request of the add-on's reached the network, so that its absence
  // from the reply is the filter's doing.
  /** @type {string[]} */
  const addonRequests = [];
  /** @param {unknown} subject */
  const watch = (subject) => {
    const channel = /** @type {{ QueryInterface(iid: unknown): nsIHttpChannel }} */ (subject);
    const url = channel.QueryInterface(Ci.nsIHttpChannel).URI.spec;
    if (url.includes("addon=")) addonRequests.push(url.replace(/^.*addon=/, ""));
  };
  Services.obs.addObserver(watch, "http-on-stop-request");
  registerCleanupFunction(() => Services.obs.removeObserver(watch, "http-on-stop-request"));
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const tab = gBrowser.addTab(PAGE, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, PAGE);
  await until(() => tab.hidden, "the agent tab is hidden in its workspace");
  const injected = addon.ext.awaitMessage("injected");
  addon.ext.sendMessage("inject", PAGE);
  await injected;
  // The add-on's frame, and the web page inside it, have loaded and run their scripts.
  await until(
    () =>
      (tab.linkedBrowser.browsingContext?.getAllBrowsingContextsInSubtree() ?? []).some((bc) =>
        bc.currentWindowGlobal?.documentURI?.spec.endsWith("?in-the-addons-frame"),
      ),
    "the add-on's frame and the page in it are in the tab",
  );
  // The page's own failed requests, and the timers' throws.
  await until(
    () => AgentConsole._requestsForTests(tab.linkedBrowser.browserId).length >= 2,
    "the page's failed requests are logged",
  );
  await until(
    () => ["image", "frame", "frame?sandboxed"].every((a) => addonRequests.includes(a)),
    `the add-on's requests were made: ${addonRequests}`,
  );
  // The page rejects a promise from no script frame, as the add-on did.
  await SpecialPowers.spawn(tab.linkedBrowser, [PAGE_REJECTION], (code) => {
    const script = content.document.createElement("script");
    script.textContent = code;
    content.document.body.append(script);
  });
  // Positive control: the add-on's messages are in Firefox's caches under the page's window id.
  const cached = await SpecialPowers.spawn(tab.linkedBrowser, [], async () => {
    const id = content.windowGlobalChild?.innerWindowId;
    const read = () => {
      const storage = Cc["@mozilla.org/consoleAPI-storage;1"].getService(Ci.nsIConsoleAPIStorage);
      const calls = storage
        .getEvents(String(id))
        .map((e) => String(/** @type {unknown[]} */ (e.arguments)[0]));
      const errors = (Services.console.getMessageArray() ?? [])
        .filter((m) => m instanceof Ci.nsIScriptError && m.innerWindowID === id)
        .map((m) => /** @type {nsIScriptError} */ (m).errorMessage);
      return [...calls, ...errors].filter((t) => t.includes("add-on") || t.includes("page"));
    };
    // Firefox reports an unhandled rejection after the microtasks that could still handle it.
    await ContentTaskUtils.waitForCondition(
      () => read().filter((t) => t.includes("rejected by")).length >= 2,
      "both rejections are reported",
    );
    return read();
  });
  for (const text of [
    "warning from the add-on's content script",
    "warning from the add-on's injected code",
    "warning from the MV3 add-on's content script",
    "warning from the MV3 add-on's script in the page's world",
    "thrown by the add-on's content script",
    "rejected by the add-on's content script",
    "rejected by the page",
  ]) {
    Assert.ok(
      cached.some((t) => t.includes(text)),
      `"${text}" is in the page's window's console`,
    );
  }
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name: "example-agent" } });
  const id = c.request("agent-console", { tab: idOf(tab) });
  await until(() => AgentGate.waiting.length > 0, "a question waits");
  AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, { kind: "once" });
  const r = await c.response(id);
  Assert.ok(r.ok, `vimma_console runs: ${JSON.stringify(r.error)}`);
  const errors = lines(r.result.errors);
  const requests = lines(r.result.requests);

  // The page's own, as before.
  Assert.ok(
    errors.some((e) => e.message.includes("boom from the fixture")),
    "the page's uncaught error",
  );
  Assert.ok(
    errors.some((e) => e.source === "console" && e.message.startsWith("Failed to save")),
    "the page's console.error",
  );
  Assert.ok(
    errors.some((e) => e.source === "console" && e.message === "deprecated call"),
    "the page's console.warn",
  );
  Assert.ok(
    errors.some((e) => e.message.includes("rejected by the page")),
    "the page's own rejection that names no file",
  );
  Assert.deepEqual(
    errors.filter((e) => e.message === "error in the frame of another site").map((e) => e.file),
    [OTHER_FRAME],
    "a frame of another site's, but not the page in the add-on's frame",
  );
  Assert.ok(
    requests.some((q) => q.url.includes("status=500")),
    "the page's failed request",
  );
  // None of the add-on's.
  Assert.deepEqual(
    errors.filter((e) => /add-on|moz-extension|sandbox|anonymous/.test(`${e.message} ${e.file}`)),
    [],
    "no console call or error of an add-on's content scripts, injected code or frames",
  );
  Assert.deepEqual(
    requests.filter((q) => q.url.includes("addon=") || q.url.startsWith("moz-extension:")),
    [],
    "no failed request of the add-on's content script or frame",
  );
  c.close();
  BrowserTestUtils.removeTab(tab);
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
});

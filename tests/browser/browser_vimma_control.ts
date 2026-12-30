/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/m0-control-server.md (protocol: docs/specs/m0-control-protocol-and-vimma-ctl.md)

/* global focusContent, recordPageKeys, pageKeys, waitForPageKey, contentPrincipalOf, repoPath -- from head.js */

"use strict";

const { validateMessage, MAX_LINE_LENGTH, VIMMA_DARK, BUILTIN_THEMES } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/index.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { PaneViews } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/split/PaneView.mjs",
);
const { SessionStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
);
const { TabStateFlusher } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs",
);
const { ControlHost, CONTROL_UNTIL_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/control-ops.mjs",
);
const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");
const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");

const ENABLED = "vimma.control.enabled";
const HELLO_TIMEOUT = "vimma.control.helloTimeoutMs";
const IDLE_TIMEOUT = "vimma.control.idleTimeoutMs";
const DISCOVERY = PathUtils.join(PathUtils.profileDir, "vimma-control.json");
const OVERLAY_ID = "vimma-help";
/** A tab of the state command. */
type StateTab = { id: string; url: string; selected: boolean };

registerCleanupFunction(async () => {
  (document.getElementById(OVERLAY_ID) as HTMLDialogElement | null)?.close();
  Services.prefs.clearUserPref(ENABLED);
  await VimmaControl.settled();
});

/**
 * A raw protocol client over nsISocketTransport: JSON lines in, JSON lines out.
 */
class Client {
  declare transport: nsISocketTransport;
  declare output: nsIAsyncOutputStream;
  declare input: nsIAsyncInputStream;
  declare binary: nsIBinaryInputStream;
  declare buffer: string;
  /** Complete lines not yet taken. */
  declare lines: string[];
  declare waiters: Array<() => void>;
  declare closedWith: number | null;
  declare closed: Promise<number>;
  declare resolveClosed: (code: number) => void;

  constructor(port: number, host = "127.0.0.1") {
    const sts = Cc["@mozilla.org/network/socket-transport-service;1"].getService(
      Ci.nsISocketTransportService,
    );
    this.transport = sts.createTransport([], host, port, null, null);
    this.output = this.transport.openOutputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncOutputStream);
    this.input = this.transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream);
    this.binary = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
    this.binary.setInputStream(this.input);
    this.buffer = "";
    this.lines = [];
    this.waiters = [];
    /** Result code once the connection ended (0 for a clean close), else null. */
    this.closedWith = null;
    this.closed = new Promise((resolve) => (this.resolveClosed = resolve));
    this.wait();
  }

  wait() {
    this.input.asyncWait(this, 0, 0, Services.tm.mainThread);
  }

  onInputStreamReady() {
    try {
      // available() is 0 at EOF but also before the socket is connected: read to tell.
      const n = Math.max(this.input.available(), 1);
      const chunk = new Uint8Array(n);
      const read = this.binary.readArrayBuffer(n, chunk.buffer);
      if (read === 0) {
        this.end(0);
        return;
      }
      this.buffer += String.fromCharCode(...chunk.subarray(0, read));
      let nl;
      while ((nl = this.buffer.indexOf("\n")) !== -1) {
        const bytes = Uint8Array.from(this.buffer.slice(0, nl), (c) => c.charCodeAt(0));
        this.lines.push(new TextDecoder().decode(bytes));
        this.buffer = this.buffer.slice(nl + 1);
      }
      this.wake();
      this.wait();
    } catch (e) {
      // An XPCOM exception, whose nsresult is `result`.
      if ((e as { result: number }).result === Cr.NS_BASE_STREAM_WOULD_BLOCK) this.wait();
      else
        this.end(
          (e as { result: number }).result === Cr.NS_BASE_STREAM_CLOSED
            ? 0
            : (e as { result: number }).result,
        );
    }
  }

  end(code: number) {
    if (this.closedWith !== null) return;
    this.closedWith = code;
    this.resolveClosed(code);
    this.wake();
  }

  wake() {
    for (const w of this.waiters.splice(0)) w();
  }

  /** Resolves once a line has come or the connection ended; takes no line. */
  async heard() {
    while (!this.lines.length && this.closedWith === null) {
      await (new Promise((resolve) => this.waiters.push(resolve)) as Promise<void>);
    }
  }

  /** The next line as an object, or null once the server closed without one. */
  async read() {
    while (!this.lines.length && this.closedWith === null) {
      await (new Promise((resolve) => this.waiters.push(resolve)) as Promise<void>);
    }
    const line = this.lines.shift();
    return line === undefined ? null : JSON.parse(line);
  }

  /** @param text written as UTF-8, all of it (waits while the socket is full) */
  async writeRaw(text: string) {
    let data = "";
    // Encode in chunks: String.fromCharCode(...bigArray) overflows the stack.
    const bytes = new TextEncoder().encode(text);
    for (let i = 0; i < bytes.length; i += 8192) {
      data += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    while (data.length) {
      try {
        const n = this.output.write(data, data.length);
        data = data.slice(n);
      } catch (e) {
        if ((e as { result: number }).result !== Cr.NS_BASE_STREAM_WOULD_BLOCK) throw e;
      }
      if (data.length) {
        await new Promise((resolve) =>
          this.output.asyncWait({ onOutputStreamReady: resolve }, 0, 0, Services.tm.mainThread),
        );
      }
    }
  }

  send(message: object) {
    return this.writeRaw(JSON.stringify(message) + "\n");
  }

  /**
   * The handshake: hello {nonce} (no token) → challenge, whose proof is checked here with
   * WebCrypto, independently of the server's code → auth {token} → the server's last reply.
   * Returns early with any reply that is not a challenge.
   * @param options false for a client holding a wrong token
   */
  async hello(token: string, { checkProof = true }: { checkProof?: boolean } = {}) {
    const nonce = randomHex();
    await this.send({ type: "hello", protocol: 1, nonce });
    const challenge = await this.read();
    if (challenge?.type !== "challenge") return challenge;
    if (checkProof) {
      Assert.equal(
        challenge.proof,
        await hmacHex(token, `vimma-server\0${nonce}`),
        "the challenge proves the token",
      );
    }
    await this.send({ type: "auth", token });
    return this.read();
  }

  async request(id: number, command: string, args: object = {}) {
    await this.send({ type: "request", id, command, args });
    const response = await this.read();
    Assert.ok(response, `a response to ${command} #${id}`);
    const v = validateMessage(response, { kind: "response", command });
    Assert.ok(v.valid, `response to ${command} follows the protocol: ${v.errors.join("; ")}`);
    Assert.equal(response.id, id, "the response carries the request's id");
    return response;
  }

  close() {
    this.transport.close(Cr.NS_OK);
  }
}

function randomHex() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * HMAC-SHA256(key, message) over their UTF-8 bytes, as lowercase hex.
 */
async function hmacHex(key: string, message: string) {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey(
    "raw",
    enc.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(message)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Runs vimma-ctl with `args` against this profile: { exitCode, out }.
 */
async function runVimmaCtl(bin: string, args: string[]) {
  const proc = await Subprocess.call({
    command: bin,
    arguments: ["--profile", PathUtils.profileDir, ...args],
    stderr: "stdout",
  });
  let out = "";
  let chunk;
  while ((chunk = await proc.stdout.readString())) out += chunk;
  const { exitCode } = await proc.wait();
  return { exitCode, out };
}

async function readDiscovery() {
  return IOUtils.readJSON(DISCOVERY);
}

async function enable() {
  Services.prefs.setBoolPref(ENABLED, true);
  await VimmaControl.settled();
  Assert.ok(await IOUtils.exists(DISCOVERY), "the discovery file exists");
  return readDiscovery();
}

async function disable() {
  Services.prefs.setBoolPref(ENABLED, false);
  await VimmaControl.settled();
}

/** Connects and completes the handshake. */
async function session() {
  const { port, token } = await readDiscovery();
  const client = new Client(port);
  const welcome = await client.hello(token);
  Assert.equal(welcome?.type, "welcome", "handshake succeeds");
  return client;
}

function helpShown() {
  const o = document.getElementById(OVERLAY_ID) as HTMLDialogElement | null;
  return !!o && o.open && BrowserTestUtils.isVisible(o);
}

add_task(async function test_pref_starts_and_stops_the_server() {
  Assert.ok(!Services.prefs.getBoolPref(ENABLED), "off by default (branding prefs)");
  Assert.equal(VimmaControl.port, null, "no listener while the pref is off");
  Assert.ok(!(await IOUtils.exists(DISCOVERY)), "no discovery file while the pref is off");

  const discovery = await enable();
  const v = validateMessage(discovery, { kind: "discovery" });
  Assert.ok(v.valid, `discovery file is valid v1: ${v.errors.join("; ")}`);
  Assert.equal(discovery.port, VimmaControl.port, "the file names the listening port");
  Assert.equal(discovery.pid, Services.appinfo.processID, "pid is the parent process");
  Assert.equal((await IOUtils.stat(DISCOVERY)).permissions, 0o600, "mode 0600");
  Assert.ok(!(await IOUtils.exists(DISCOVERY + ".tmp")), "no temporary file left behind");

  const client = await session();
  client.close();

  if (AppConstants.platform === "linux") {
    // Bound to 127.0.0.1 itself, not to every address: another loopback address is refused.
    const other = new Client(discovery.port, "127.0.0.2");
    Assert.equal(await other.closed, Cr.NS_ERROR_CONNECTION_REFUSED, "127.0.0.2 is refused");
  }

  // A second start makes a new token (and port): an old token is worthless.
  await disable();
  Assert.equal(VimmaControl.port, null, "listener closed");
  Assert.ok(!(await IOUtils.exists(DISCOVERY)), "pref off removes the discovery file");
  const stale = new Client(discovery.port);
  Assert.equal(await stale.closed, Cr.NS_ERROR_CONNECTION_REFUSED, "the old port is closed");

  const again = await enable();
  Assert.notEqual(again.token, discovery.token, "a new token at every start");
  await disable();
});

add_task(async function test_handshake() {
  const { port, token } = await enable();

  const wrong = new Client(port);
  const bad = await wrong.hello(
    token.replace(/^./, (c: string) => (c === "0" ? "1" : "0")),
    { checkProof: false },
  );
  Assert.deepEqual(
    bad,
    {
      type: "response",
      id: null,
      ok: false,
      error: { code: "unauthorized", message: "bad token" },
    },
    "a wrong token is unauthorized",
  );
  Assert.equal(await wrong.closed, 0, "and the server closes the connection");

  const http = new Client(port);
  await http.writeRaw("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
  Assert.equal((await http.read())?.error?.code, "bad-request", "an HTTP request is rejected");
  Assert.equal(await http.closed, 0, "and closed");

  const noNonce = new Client(port);
  await noNonce.send({ type: "hello", protocol: 1 });
  Assert.equal((await noNonce.read())?.error?.code, "bad-request", "a hello needs a nonce");
  Assert.equal(await noNonce.closed, 0, "and closed");

  const tokenInHello = new Client(port);
  await tokenInHello.send({ type: "hello", protocol: 1, nonce: randomHex(), token });
  Assert.equal((await tokenInHello.read())?.error?.code, "bad-request", "no token in a hello");
  Assert.equal(await tokenInHello.closed, 0, "and closed");

  const authFirst = new Client(port);
  await authFirst.send({ type: "auth", token });
  Assert.equal((await authFirst.read())?.error?.code, "bad-request", "auth before hello");
  Assert.equal(await authFirst.closed, 0, "and closed");

  const skipAuth = new Client(port);
  await skipAuth.send({ type: "hello", protocol: 1, nonce: randomHex() });
  Assert.equal((await skipAuth.read())?.type, "challenge", "a hello is challenged");
  await skipAuth.send({ type: "request", id: 1, command: "state", args: {} });
  Assert.equal((await skipAuth.read())?.error?.code, "bad-request", "no request before auth");
  Assert.equal(await skipAuth.closed, 0, "and closed");

  const v2 = new Client(port);
  await v2.send({ type: "hello", protocol: 3, role: "full", nonce: randomHex() });
  Assert.equal((await v2.read())?.error?.code, "unsupported-protocol", "protocol 3 is refused");
  Assert.equal(await v2.closed, 0, "and closed");

  const right = new Client(port);
  const welcome = await right.hello(token);
  const v = validateMessage(welcome, { kind: "welcome" });
  Assert.ok(v.valid, `welcome is valid: ${v.errors.join("; ")}`);
  Assert.equal(welcome.app, "Vimma", "app name");
  Assert.equal(welcome.version, AppConstants.MOZ_APP_VERSION_DISPLAY, "Vimma's version");

  // After the handshake, bad lines get errors and the connection stays.
  await right.writeRaw("not json\n");
  Assert.equal((await right.read()).error.code, "bad-request", "not JSON");
  await right.send({ type: "request", id: 3, command: "frobnicate", args: {} });
  Assert.equal((await right.read()).error.code, "unknown-command", "an unknown command");
  // Regression (fuzzing): naming a command that is not a string threw (String() of an object
  // whose toString is 0), and every later request waited behind the rejected one.
  await right.writeRaw('{"type":"request","id":7,"command":{"toString":0},"args":{}}\n');
  Assert.equal((await right.read()).error.code, "unknown-command", "a command not a string");
  const reserved = await right.request(4, "screenshot");
  Assert.equal(reserved.error.code, "not-implemented", "a reserved command");
  const typo = await right.request(5, "state", { verbose: true });
  Assert.equal(typo.error.code, "invalid-args", "unknown args are invalid-args");
  const state = await right.request(6, "state");
  Assert.ok(state.ok, "the connection is still usable");
  right.close();
  await disable();
});

add_task(async function test_send_keys_and_state() {
  await enable();
  const client = await session();

  let { result } = await client.request(1, "state");
  Assert.equal(result.mode, "normal", "the page's mode, normal (m1-actor-insert-scroll)");
  Assert.equal(result.pending, null, "nothing pending");
  Assert.equal(
    result.workspace,
    (WindowWorkspaces.get(window) as LiveWorkspaces).status().name,
    "the active workspace's name (m3-workspaces 7)",
  );
  Assert.equal(typeof result.workspace, "string", "a name, not null, now that workspaces exist");
  Assert.equal(result.panes, null, "one pane: no tree");
  Assert.equal(result.tabs.length, gBrowser.visibleTabs.length, "every visible tab");
  const selected = result.tabs.filter((t: StateTab) => t.selected);
  Assert.equal(selected.length, 1, "one selected tab");
  Assert.equal(selected[0].id, String(gBrowser.selectedBrowser.browserId), "id is the browserId");
  Assert.equal(selected[0].url, gBrowser.currentURI.spec, "url");
  Assert.equal(
    selected[0].index,
    gBrowser.visibleTabs.indexOf(gBrowser.selectedTab),
    "index in strip order",
  );
  Assert.equal(selected[0].pinned, false, "pinned");

  const prefixOnly = await client.request(2, "send-keys", { keys: "ctrl+b" });
  Assert.deepEqual(prefixOnly.result, { sent: 1 }, "one chord sent");
  ({ result } = await client.request(3, "state"));
  Assert.equal(result.pending, "prefix", "the pending prefix, as the status bar shows it");

  const keys = await client.request(4, "send-keys", { keys: "?" });
  Assert.deepEqual(keys.result, { sent: 1 }, "sent");
  await TestUtils.waitForCondition(helpShown, "send-keys ctrl+b ? opens the help overlay");
  Assert.deepEqual(VimmaHost._lastChords.slice(-2), ["ctrl+b", "?"], "seen as real keydowns");
  ({ result } = await client.request(5, "state"));
  Assert.equal(result.mode, "help", "state reports help mode");
  Assert.equal(result.pending, null, "the sequence completed");

  await client.request(6, "send-keys", { keys: "esc" });
  await TestUtils.waitForCondition(() => !helpShown(), "send-keys esc closes it");
  ({ result } = await client.request(7, "state"));
  Assert.equal(result.mode, "normal", "back to normal");

  const invalid = await client.request(8, "send-keys", { keys: "ctrl+b nosuchkey" });
  Assert.equal(invalid.error.code, "invalid-args", "an unparseable chord");
  Assert.equal(VimmaHost._lastChords.at(-1), "esc", "and none of its chords were sent");

  client.close();
  await disable();
});

// m3-workspaces 7: the e2e restart scenario asserts the split layout through `state.panes`.
add_task(async function test_state_panes() {
  await enable();
  const client = await session();
  const view = PaneViews.get(window) as PaneView;
  const left = gBrowser.selectedTab;
  Assert.ok(view.split("vertical").ok, "split right");
  await TestUtils.waitForCondition(() => view.panes, "the split is laid out");
  const right = gBrowser.selectedTab;
  Assert.notEqual(right, left, "the new pane shows a new tab");

  const { result } = await client.request(1, "state");
  const v = validateMessage(
    { type: "response", id: 1, ok: true, result },
    { kind: "response", command: "state" },
  );
  Assert.ok(v.valid, `the state is valid: ${v.errors.join("; ")}`);
  const id = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
  const index = (tab: MozTabbrowserTab) => result.tabs.findIndex((t: StateTab) => t.id === id(tab));
  Assert.ok(index(left) >= 0 && index(right) >= 0, "both panes' tabs are in tabs");
  Assert.deepEqual(
    result.panes,
    {
      focus: id(right),
      zoomed: false,
      hidden: false,
      root: {
        axis: "x",
        ratios: [0.5, 0.5],
        children: [
          { tab: id(left), index: index(left) },
          { tab: id(right), index: index(right) },
        ],
      },
    },
    "the pane tree in state's tab ids, with each leaf's place in tabs",
  );

  client.close();
  await disable();
  Assert.ok(view.close().ok, "close the right pane");
  gBrowser.removeTab(right);
  await TestUtils.waitForCondition(() => !view.panes, "one pane again");
  Services.prefs.clearUserPref("browser.tabs.splitview.hasUsed");
});

// The validator lets unknown top-level fields through (protocol v1 lets the server add fields),
// so `state` names each field it returns one by one, and this list is the check that nothing
// else reaches the socket (security.md S9).
add_task(async function test_state_names_each_top_level_field() {
  await enable();
  const client = await session();
  const { result } = await client.request(1, "state");
  Assert.deepEqual(
    Object.keys(result).sort(),
    [
      ...["agent", "chat", "downloads", "grep", "mode", "notice", "panes", "pdf", "pending"],
      ...["prompt", "setup", "splits", "tabs", "tutor", "update", "urlbar", "workspace"],
    ],
    "a new state field: add it here, to the protocol spec's state section " +
      "(docs/specs/m0-control-protocol-and-vimma-ctl.md) and to security.md S9, " +
      "with a type check in vimma-core's validator",
  );
  client.close();
  await disable();
});

// docs/specs/multiple-splits.md, "Control protocol": every split of the workspace in `splits`,
// read-only; `panes` keeps its meaning (the shown split, else the one shown last, hidden).
add_task(async function test_state_splits() {
  await enable();
  const client = await session();
  const view = PaneViews.get(window) as PaneView;
  const state = async (id: number) => {
    const { result } = await client.request(id, "state");
    const v = validateMessage(
      { type: "response", id, ok: true, result },
      { kind: "response", command: "state" },
    );
    Assert.ok(v.valid, `the state is valid: ${v.errors.join("; ")}`);
    return result;
  };
  const tabs: MozTabbrowserTab[] = [];
  for (const q of ["s1", "s2", "s3", "s4", "s5"]) {
    const t = BrowserTestUtils.addTab(gBrowser, `https://example.com/?${q}`);
    await BrowserTestUtils.browserLoaded(t.linkedBrowser);
    tabs.push(t);
  }
  const [a, b, c, d, lone] = tabs;
  Assert.deepEqual((await state(1)).splits, [], "splits is there, none yet");

  // Loaded tabs, each with its panel: PaneView's own tab type.
  Assert.ok(view.showTabs([a, b] as PaneTab[], a as PaneTab).ok, "S1: a | b");
  gBrowser.selectedTab = lone;
  Assert.ok(view.showTabs([c, d] as PaneTab[], d as PaneTab).ok, "S2: c | d, made on a lone tab");
  await TestUtils.waitForCondition(() => view.splits.shown === 2, "S2 shows");
  const before = view.splits;
  const firefox = () => ({
    selected: gBrowser.selectedTab,
    wrappers: gBrowser.splitViews.map((w) => w.tabs.map((t) => t.linkedPanel)),
    active: tabs.map((t) => t.linkedBrowser.docShellIsActive),
  });
  // The switch from `lone` to d is asynchronous: the tab switcher turns lone's page off only once
  // d's has painted, maybe while `state` is on its way (#1139). Snapshot once it is done.
  await TestUtils.waitForCondition(() => !gBrowser._switcher, "the switch to S2 is done");
  Assert.deepEqual(
    firefox().active,
    [false, false, true, true, false],
    "only S2's pages are live: S1 hidden, lone not selected",
  );
  const was = firefox();
  const result = await state(4);
  Assert.deepEqual(firefox(), was, "state changed no selection, wrapper or page (S9)");
  const id = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
  const index = (tab: MozTabbrowserTab) => result.tabs.findIndex((t: StateTab) => t.id === id(tab));
  const row = (x: MozTabbrowserTab, y: MozTabbrowserTab) => ({
    axis: "x",
    ratios: [0.5, 0.5],
    children: [
      { tab: id(x), index: index(x) },
      { tab: id(y), index: index(y) },
    ],
  });
  Assert.deepEqual(
    result.splits,
    [
      { number: 1, shown: false, focus: id(a), zoomed: false, root: row(a, b) },
      { number: 2, shown: true, focus: id(d), zoomed: false, root: row(c, d) },
    ],
    "both splits in number order, tab ids and places only",
  );
  Assert.deepEqual(
    result.panes,
    { focus: id(d), zoomed: false, hidden: false, root: row(c, d) },
    "panes is the shown split",
  );
  Assert.equal(view.splits.shown, before.shown, "state changed nothing (read-only)");
  Assert.deepEqual(view.splits.splits, before.splits, "the splits are the same");

  gBrowser.selectedTab = lone;
  const hidden = await state(5);
  Assert.deepEqual(
    hidden.splits.map((x: { number: number; shown: boolean }) => [x.number, x.shown]),
    [
      [1, false],
      [2, false],
    ],
    "a lone tab: none shown",
  );
  Assert.equal(hidden.panes.hidden, true, "panes: the split shown last, hidden");
  Assert.equal(hidden.panes.focus, id(d), "S2's focus");

  client.close();
  await disable();
  for (const t of tabs) gBrowser.removeTab(t);
  await TestUtils.waitForCondition(() => !view.panes, "no split left");
  await SpecialPowers.popPrefEnv();
  Services.prefs.clearUserPref("browser.tabs.splitview.hasUsed");
});

// docs/specs/multiple-splits.md behaviour 10 (#1318): after a restore, a split that is not on
// screen names its lazy tabs by their workspace uuids; `state` still gives each of their panes
// the tab's id and its place, as for any tab, and wakes none of them.
add_task(async function test_state_splits_with_lazy_tabs() {
  await enable();
  const client = await session();
  const w1 = await BrowserTestUtils.openNewBrowserWindow();
  await (WindowWorkspaces.get(w1) as WindowWorkspacesImpl).ready;
  const tabs: MozTabbrowserTab[] = [];
  for (const q of ["l1", "l2", "l3", "l4", "l5"]) {
    const t = BrowserTestUtils.addTab(w1.gBrowser, `https://example.com/?${q}`);
    await BrowserTestUtils.browserLoaded(t.linkedBrowser);
    tabs.push(t);
  }
  const [a, b, c, d, lone] = tabs;
  const view1 = PaneViews.get(w1) as PaneView;
  Assert.ok(view1.showTabs([a, b] as PaneTab[], a as PaneTab).ok);
  w1.gBrowser.selectedTab = lone;
  await TestUtils.waitForCondition(() => view1.hidden, "lone shows alone");
  Assert.ok(view1.showTabs([c, d] as PaneTab[], c as PaneTab).ok);
  await TestUtils.waitForCondition(() => view1.splits.shown === 2, "S2 shows, S1 does not");
  const uuid = (t: MozTabbrowserTab) => SessionStore.getCustomTabValue(t, "vimma-tab");
  const [ua, ub] = [a, b].map(uuid);
  await TabStateFlusher.flushWindow(w1);
  const saved: { windows: { tabs: { entries: { url: string }[] }[] }[] } = JSON.parse(
    SessionStore.getBrowserState(),
  );
  const winState = saved.windows.find((w) =>
    w.tabs.some((t) => t.entries.some((e) => e.url === "https://example.com/?l1")),
  );
  Assert.ok(winState, "the window is saved");
  await BrowserTestUtils.closeWindow(w1);

  const w2 = await BrowserTestUtils.openNewBrowserWindow();
  await (WindowWorkspaces.get(w2) as WindowWorkspacesImpl).ready;
  const restored = BrowserTestUtils.waitForEvent(w2, "SSWindowRestored");
  SessionStore.setWindowState(w2, JSON.stringify({ windows: [winState] }), true);
  await restored;
  const view2 = PaneViews.get(w2) as PaneView;
  await TestUtils.waitForCondition(() => view2.splits.shown === 2, "S2 shows after the restore");
  await SimpleTest.promiseFocus(w2);
  const byUuid = (u: string) => w2.gBrowser.tabs.find((t) => uuid(t) === u) as MozTabbrowserTab;
  const [ra, rb] = [ua, ub].map(byUuid);
  Assert.ok(!ra.linkedPanel && !rb.linkedPanel, "S1's tabs are lazy");

  const { result } = await client.request(1, "state");
  const v = validateMessage(
    { type: "response", id: 1, ok: true, result },
    { kind: "response", command: "state" },
  );
  Assert.ok(v.valid, `the state is valid: ${v.errors.join("; ")}`);
  const s1 = result.splits.find((x: { number: number }) => x.number === 1);
  const panes: { tab: string | null; index: number }[] = s1?.root?.children ?? [];
  const visible = w2.gBrowser.visibleTabs;
  Assert.deepEqual(
    panes.map((p) => p.index),
    [visible.indexOf(ra), visible.indexOf(rb)],
    "S1's panes are its two tabs, in their places",
  );
  Assert.ok(
    panes.every((p) => p.index >= 0 && p.tab === result.tabs[p.index].id),
    "each with the id tabs[] gives it",
  );
  // A lazy tab has no browser id yet (0): its workspace uuid tells such tabs apart (#1332).
  Assert.deepEqual(
    panes.map((p) => p.tab),
    [ua, ub],
    "a lazy tab's id is its workspace uuid",
  );
  Assert.ok(!ra.linkedPanel && !rb.linkedPanel, "state woke neither");

  client.close();
  await disable();
  await BrowserTestUtils.closeWindow(w2);
  Services.prefs.clearUserPref("browser.tabs.splitview.hasUsed");
});

// docs/specs/m6a-updater.md, decision 41: `state.update` is the update check's outcome and how far
// the offered build got, read live, and nothing of the check's diagnostics. Firefox's updater is
// faked as in browser_vimma_update_verify.ts: its real download would write into this build.
add_task(async function test_state_update() {
  const { VimmaUpdates } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/updates/VimmaUpdates.sys.mjs",
  );
  const { UpdateUi } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/update-ui.mjs",
  );
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.update.installType", "tarball"],
      ["vimma.update.enabled", true],
    ],
  });
  const fake = {
    usable: true,
    canApply: true,
    busy: true,
    staged: "staged" as UpdateStage,
    stage(buildId: string) {
      return buildId === "20991231000000" ? this.staged : "none";
    },
    checks: 0,
    check() {
      this.checks++;
      return Promise.reject(new Error("no check in this test"));
    },
  };
  const offer = {
    appVersion: "999.0",
    buildId: "20991231000000",
    displayVersion: "9.9.9",
    detailsUrl: "https://github.com/vimma-browser/vimma/releases/tag/v9.9.9",
    // Not urgent: an urgent staged update asks its restart question, which would take the keys
    // of the tasks that follow.
    urgent: false,
    advisories: [],
    assets: {},
  };
  const checkedAt = Date.now() - 60_000;
  VimmaUpdates._reset();
  Services.prefs.setStringPref(
    "vimma.update.last",
    JSON.stringify({
      checkedAt,
      okAt: checkedAt,
      outcome: "offer",
      reason: null,
      offer,
      serial: "20991231000000",
      key: { id: "k", slot: "primary" },
      refusals: 0,
    }),
  );
  VimmaUpdates._setFirefox(fake);
  VimmaUpdates._load();
  await VimmaUpdates.ownAppImage();
  registerCleanupFunction(() => {
    VimmaUpdates._setFirefox(null);
    VimmaUpdates._reset();
    Services.prefs.clearUserPref("vimma.update.last");
    // The one-time message for the version offered here.
    Services.prefs.clearUserPref("vimma.update.announced");
    UpdateUi._reset();
    document.getElementById("vimma-notice")?.hidePopover?.();
  });

  await enable();
  const client = await session();
  const state = async (id: number) => {
    const { result } = await client.request(id, "state");
    const v = validateMessage(
      { type: "response", id, ok: true, result },
      { kind: "response", command: "state" },
    );
    Assert.ok(v.valid, `the state is valid: ${v.errors.join("; ")}`);
    return result.update;
  };
  Assert.deepEqual(
    await state(1),
    {
      enabled: true,
      installType: "tarball",
      outcome: "offer",
      checkedAt,
      offer: { version: "9.9.9", buildId: "20991231000000", urgent: false },
      stage: "staged",
    },
    "a staged update, without the release URL, advisories, serial or key",
  );
  fake.staged = "pending";
  Assert.equal((await state(2)).stage, "pending", "read when asked, not cached");
  Assert.equal(fake.checks, 0, "reading it starts no check (S9)");

  // Firefox's update service failing (late in shutdown, a broken install) counts as nothing
  // staged: `state` (and the status bar it reads) still answers.
  const stage = fake.stage;
  fake.stage = () => {
    throw new Error("the update manager is gone");
  };
  const failed = await client.request(9, "state");
  Assert.ok(failed.ok, "state still answers");
  Assert.equal(failed.result?.update?.stage, "none", "nothing staged as far as Vimma knows");
  fake.stage = stage;

  VimmaUpdates._reset();
  await VimmaUpdates.ownAppImage();
  Assert.deepEqual(
    await state(3),
    {
      enabled: true,
      installType: "tarball",
      outcome: "never",
      checkedAt: null,
      offer: null,
      stage: "none",
    },
    "before any check",
  );
  client.close();
  await disable();
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_send_keys_reach_the_page() {
  await enable();
  const client = await session();
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    await recordPageKeys(browser);
    await focusContent(browser);
    const r = await client.request(1, "send-keys", { keys: "j shift+k" });
    Assert.deepEqual(r.result, { sent: 2 }, "two chords sent");
    Assert.ok(await waitForPageKey(browser, ["K"]), "the page received the unbound key");
    // Like a real j in normal mode: Vimma takes it (scroll), so the page never sees it.
    Assert.deepEqual(VimmaHost._lastChords.slice(-2), ["j", "shift+k"], "Vimma saw both");
    Assert.deepEqual(await pageKeys(browser), ["Shift", "K"], "as real key presses");
  });
  client.close();
  await disable();
});

// #1306: a key that opens a dialog over the page ("Leave page?") does not return until the
// dialog is answered, because Firefox asks in a nested event loop (browser-custom-element.mjs,
// permitUnload). send-keys answers once the dialog is up, and a later send-keys answers it.
/**
 * Sends `keys`, whose first chord closes a page with unsaved changes, then answers its "Leave
 * page?" dialog with `n` from another connection, and checks how the answer arrived.
 */
async function answerOwnDialog(keys: string) {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["dom.require_user_interaction_for_beforeunload", false],
      ["security.notification_enable_delay", 0],
    ],
  });
  const leave =
    getRootDirectory(gTestPath).replace("chrome://mochitests/content", "https://example.com") +
    "file_vimma_leave_page.html";
  await enable();
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, leave);
  const shown = TestUtils.topicObserved("common-dialog-loaded").then(([w]) => w);
  /** the answer's keydowns, as the dialog sees them */
  const answers: KeyboardEvent[] = [];
  const record = (e: KeyboardEvent) => {
    if (e.code === "KeyN") answers.push(e);
  };
  window.addEventListener("keydown", record, true);
  const late = (ms: number) => new Promise((r) => setTimeout(() => r({ late: ms }), ms));
  const client = await session();
  const first = await Promise.race([client.request(1, "send-keys", { keys }), late(5000)]);
  const dialog = (await shown) as Window;
  const second = await session();
  try {
    Assert.deepEqual(
      first.result,
      { sent: 1, dialog: true },
      `${keys}: answered once its dialog is up`,
    );
    await TestUtils.waitForCondition(
      () => dialog.document.querySelector(".vimma-prompt-keys")?.hasAttribute("armed"),
      "the dialog's keys count",
    );
    const answer = await Promise.race([second.request(1, "send-keys", { keys: "n" }), late(5000)]);
    Assert.deepEqual(answer.result, { sent: 1 }, "a later send-keys answers the dialog");
    Assert.deepEqual(
      answers.map((e) => [e.key, e.ctrlKey, e.shiftKey, e.altKey, e.metaKey]),
      [["n", false, false, false, false]],
      "the answer is a plain n: no modifier of the first send-keys is still held",
    );
    await TestUtils.waitForCondition(() => dialog.closed, "n answered the dialog");
    Assert.ok(tab.isConnected && !tab.closing, "n stays on the page");
    const after = await second.request(2, "send-keys", { keys: "j" });
    Assert.deepEqual(after.result, { sent: 1 }, "send-keys goes on working");
  } finally {
    window.removeEventListener("keydown", record, true);
    // Unwedge a failed run: without an answer, the first key never returns.
    const box = (dialog.closed ? null : dialog.document.querySelector("dialog")) as
      (Element & { cancelDialog(): void }) | null;
    box?.cancelDialog();
    client.close();
    second.close();
    // A failed run's ctrl+n opens a window.
    for (const w of Services.wm.getEnumerator("navigator:browser")) {
      if (w !== window) await BrowserTestUtils.closeWindow(w);
    }
    gBrowser.removeTab(tab, { skipPermitUnload: true });
    await disable();
    await SpecialPowers.popPrefEnv();
  }
}

// #1306: a key that opens a dialog over the page ("Leave page?") does not return until the
// dialog is answered, because Firefox asks in a nested event loop (browser-custom-element.mjs,
// permitUnload). send-keys answers once the dialog is up, and a later send-keys answers it.
// `j` comes after the key that opens the dialog, so it is not pressed.
add_task(async function test_send_keys_answer_the_dialog_they_open() {
  await answerOwnDialog("x j");
});

// The key that opened the dialog is still held down, with its ctrl, until the dialog closes:
// the answer must not arrive as ctrl+n (a new window) instead of n.
add_task(async function test_send_keys_answer_with_no_modifier_held() {
  await answerOwnDialog("ctrl+f4");
});

add_task(async function test_open() {
  await enable();
  const client = await session();
  const before = gBrowser.tabs.length;

  const url = "https://example.com/";
  const loaded = BrowserTestUtils.waitForNewTab(gBrowser, url, true);
  const r = await client.request(1, "open", { url });
  const tab = await loaded;
  Assert.equal(gBrowser.tabs.length, before + 1, "a new tab");
  Assert.equal(gBrowser.selectedTab, tab, "in the foreground");
  Assert.equal(r.result.tab, String(tab.linkedBrowser.browserId), "result names the tab");
  Assert.ok(
    contentPrincipalOf(tab.linkedBrowser).isContentPrincipal,
    "the page loads with its own content principal",
  );

  const current = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, "about:blank");
  const r2 = await client.request(2, "open", { url: "about:blank", where: "current" });
  await current;
  Assert.equal(gBrowser.tabs.length, before + 1, "where: current reuses the selected tab");
  Assert.equal(r2.result.tab, r.result.tab, "the same tab");
  BrowserTestUtils.removeTab(tab);

  // The e2e harness's happy path: about:blank in a new, selected tab, not the new-tab page.
  const blank = BrowserTestUtils.waitForNewTab(gBrowser, "about:blank", true);
  const r3 = await client.request(6, "open", { url: "about:blank" });
  const blankTab = await blank;
  Assert.equal(gBrowser.selectedTab, blankTab, "selected");
  Assert.equal(r3.result.tab, String(blankTab.linkedBrowser.browserId), "result names it");
  const { result } = await client.request(7, "state");
  Assert.deepEqual(
    result.tabs.filter((t: StateTab) => t.selected).map((t: StateTab) => t.url),
    ["about:blank"],
    "state shows it selected at about:blank",
  );
  BrowserTestUtils.removeTab(blankTab);

  for (const [id, bad] of [
    [3, "javascript:alert(1)"],
    [4, "data:text/html,<script>alert(1)</script>"],
    [5, "chrome://browser/content/browser.xhtml"],
  ] as [number, string][]) {
    const refused = await client.request(id, "open", { url: bad });
    Assert.equal(refused.error?.code, "invalid-args", `${bad.split(":")[0]}: is refused`);
  }
  Assert.equal(gBrowser.tabs.length, before, "nothing opened");
  client.close();
  await disable();
});

add_task(async function test_limits() {
  const { port, token } = await enable();

  // Eight authenticated connections are allowed; the ninth's hello gets busy and a close.
  const open: Client[] = [];
  for (let i = 0; i < 8; i++) open.push(await session());
  Assert.equal(VimmaControl.connections, 8, "8 authenticated");
  const ninth = new Client(port);
  const busy = await ninth.hello(token);
  Assert.equal(busy?.error?.code, "busy", "the ninth connection is told busy");
  Assert.equal(busy.id, null, "with id null");
  Assert.ok(!busy.error.message.startsWith("busy"), `no doubled code: ${busy.error.message}`);
  Assert.equal(await ninth.closed, 0, "and closed");
  (open.pop() as Client).close();
  await TestUtils.waitForCondition(() => VimmaControl.connections === 7, "one closed");
  const tenth = new Client(port);
  Assert.equal((await tenth.hello(token)).type, "welcome", "a freed slot is usable");
  tenth.close();
  open.forEach((c) => c.close());
  await TestUtils.waitForCondition(() => VimmaControl.connections === 0, "all closed");

  // Connections that never say hello cannot crowd out a client with the token: at most two wait
  // for a hello, and a new one evicts the oldest (security.md S5; a reconnect loop would otherwise
  // make every vimma-ctl call busy).
  const flood: Client[] = [];
  // Each connects once the server has taken the one before (taking one evicts the one two
  // before it). A burst beyond the listen backlog left connects the kernel held back: they came
  // in after the flood had closed, and waited for a hello past the test's wait (#1139).
  for (let i = 0; i < 40; i++) {
    flood.push(new Client(port));
    await flood[i - 2]?.heard();
  }
  // All but the 2 newest are evicted: up to 16 linger 1 s to deliver their "busy", the rest
  // close at once.
  let maxClosing = 0;
  await TestUtils.waitForCondition(() => {
    maxClosing = Math.max(maxClosing, VimmaControl.closing);
    return flood.filter((c) => c.closedWith !== null).length >= 22;
  }, "evictions beyond the lingering cap close at once");
  Assert.lessOrEqual(maxClosing, 16, `at most 16 refused connections linger (${maxClosing})`);
  Assert.lessOrEqual(VimmaControl.waiting, 2, "at most two wait for a hello");
  const evicted = flood[0].lines[0] && JSON.parse(flood[0].lines[0]);
  Assert.equal(evicted?.error?.code, "busy", "an evicted connection is told busy");
  const authed = await session();
  Assert.equal((await authed.request(1, "state")).ok, true, "a client with the token gets in");
  authed.close();
  flood.forEach((c) => c.close());
  await TestUtils.waitForCondition(() => VimmaControl.waiting === 0, "flood closed");

  // A new connection evicts the oldest waiting one that has sent nothing: a connection that has
  // sent part of a line outlasts two silent ones that came after it (#1344).
  const silent0 = new Client(port);
  await TestUtils.waitForCondition(() => VimmaControl.waiting === 1, "the silent one waits");
  const spoken = new Client(port);
  await spoken.writeRaw("{");
  await TestUtils.waitForCondition(() => VimmaControl.waiting === 2, "the speaking one waits");
  const silent1 = new Client(port);
  await silent0.heard();
  const silent2 = new Client(port);
  await silent1.heard();
  for (const [name, c] of Object.entries({ silent0, silent1 })) {
    Assert.equal(JSON.parse(c.lines[0] ?? "null")?.error?.code, "busy", `${name}: busy`);
  }
  Assert.equal(spoken.lines.length, 0, "the one that spoke is not evicted");
  Assert.equal(spoken.closedWith, null, "and still open");
  [silent0, spoken, silent1, silent2].forEach((c) => c.close());
  await TestUtils.waitForCondition(() => VimmaControl.waiting === 0, "all closed");

  // An oversized line: an error, then a close, without waiting for its newline.
  const big = await session();
  const oversized = big.writeRaw("x".repeat(MAX_LINE_LENGTH + 2));
  Assert.equal((await big.read())?.error?.code, "bad-request", "an oversized line is an error");
  Assert.equal(await big.closed, 0, "and closes the connection");
  await oversized.catch(() => {});

  // Idle: no request within the (shortened) timeout closes without a message.
  await SpecialPowers.pushPrefEnv({ set: [[IDLE_TIMEOUT, 500]] });
  const idle = await session();
  Assert.equal(await idle.closed, 0, "an idle connection is closed");
  Assert.equal(idle.lines.length, 0, "without a message");
  await SpecialPowers.popPrefEnv();

  // No hello within the deadline: an error, then a close.
  await SpecialPowers.pushPrefEnv({ set: [[HELLO_TIMEOUT, 300]] });
  const silent = new Client(port);
  Assert.equal((await silent.read())?.error?.code, "bad-request", "no hello in time");
  Assert.equal(await silent.closed, 0, "closed");
  // The deadline covers the whole handshake: a hello without an auth is closed too.
  const halfway = new Client(port);
  await halfway.send({ type: "hello", protocol: 1, nonce: randomHex() });
  Assert.equal((await halfway.read())?.type, "challenge", "challenged");
  Assert.equal((await halfway.read())?.error?.code, "bad-request", "no auth in time");
  Assert.equal(await halfway.closed, 0, "closed");
  await SpecialPowers.popPrefEnv();
  await disable();
});

/** tools/vimma-ctl's binary in this checkout. */
async function vimmaCtlPath() {
  const fromEnv = Services.env.get("VIMMA_CTL");
  if (fromEnv) return fromEnv;
  for (const profile of ["release", "debug"]) {
    const bin = repoPath("tools", "vimma-ctl", "target", profile, "vimma-ctl");
    if (await IOUtils.exists(bin)) return bin;
  }
  return null;
}

add_task(async function test_vimma_ctl_end_to_end() {
  const bin = await vimmaCtlPath();
  if (!bin) {
    Assert.ok(
      Services.env.get("VIMMA_REQUIRE_CTL") !== "1",
      "VIMMA_REQUIRE_CTL=1 (CI) needs tools/vimma-ctl built: cargo build --release",
    );
    info("skipped: no tools/vimma-ctl/target/{release,debug}/vimma-ctl; cargo build --release");
    return;
  }
  await enable();
  const { exitCode, out } = await runVimmaCtl(bin, ["state", "--json"]);
  Assert.equal(exitCode, 0, `vimma-ctl state exits 0: ${out}`);
  const state = JSON.parse(out);
  Assert.equal(state.mode, "normal", "vimma-ctl reads the live state");
  Assert.equal(state.tabs.length, gBrowser.visibleTabs.length, "with every tab");
  // The Omarchy hook's fallback (omarchy/vimma-theme-reload.sh); browser.toml pins the built-in
  // theme here.
  const reload = await runVimmaCtl(bin, ["reload-theme"]);
  Assert.deepEqual(reload, { exitCode: 0, out: "unchanged\n" }, "vimma-ctl reload-theme");

  // A flood of connections that never say hello does not lock vimma-ctl out. Each connects once
  // the server has taken the one two before it, as in test_limits: a burst beyond the listen
  // backlog leaves connects that the kernel retries later, which may land in vimma-ctl's
  // handshake, and the spec promises nothing against such a connect flood (#1139, #1344).
  const { port, token } = await readDiscovery();
  const flood: Client[] = [];
  for (let i = 0; i < 30; i++) {
    flood.push(new Client(port));
    await flood[i - 2]?.heard();
  }
  await TestUtils.waitForCondition(
    () => flood.filter((c) => c.lines.length || c.closedWith !== null).length >= 28,
    "the server took the flood",
  );
  Assert.lessOrEqual(VimmaControl.waiting, 2, "at most two of the flood wait");
  Assert.equal(JSON.parse(flood[0].lines[0] ?? "null")?.error?.code, "busy", "the oldest: busy");
  for (let i = 0; i < 5; i++) {
    const run = await runVimmaCtl(bin, ["state"]);
    Assert.equal(run.exitCode, 0, `vimma-ctl state during a flood, run ${i}: ${run.out}`);
  }

  // The server takes new connections before it reads the ones it has: on a slow machine
  // vimma-ctl's hello waits in its socket while two silent connections arrive. They do not evict
  // it (#1344). Holding the main thread lines the three up in that order every time.
  const holdMainThread = (ms: number) => {
    const end = Date.now() + ms;
    while (Date.now() < end); // nothing else runs on this thread meanwhile, by design
  };
  const proc = await Subprocess.call({
    command: bin,
    arguments: ["--profile", PathUtils.profileDir, "state"],
    stderr: "stdout",
  });
  holdMainThread(1000); // vimma-ctl connects and says hello, unread
  const late = [new Client(port), new Client(port)];
  holdMainThread(300); // two silent connections queue behind it
  let held = "";
  let chunk;
  while ((chunk = await proc.stdout.readString())) held += chunk;
  Assert.equal(
    (await proc.wait()).exitCode,
    0,
    `newer silent connections do not evict it: ${held}`,
  );
  [...flood, ...late].forEach((c) => c.close());
  await TestUtils.waitForCondition(() => VimmaControl.waiting === 0, "the flood closed");

  // At the connection limit vimma-ctl says busy and "try again" (exit 3), and once a slot is
  // free it gets in again.
  const open: Client[] = [];
  for (let i = 0; i < 8; i++) {
    const client = new Client(port);
    Assert.equal((await client.hello(token))?.type, "welcome", `connection ${i} is in`);
    open.push(client);
  }
  const busy = await runVimmaCtl(bin, ["state"]);
  Assert.equal(busy.exitCode, 3, `at the limit, vimma-ctl exits 3: ${busy.out}`);
  Assert.stringContains(busy.out, "busy", "says busy");
  Assert.stringContains(busy.out, "try again", "and to try again");
  (open.pop() as Client).close();
  await TestUtils.waitForCondition(() => VimmaControl.connections === 7, "a slot freed");
  const again = await runVimmaCtl(bin, ["state"]);
  Assert.equal(again.exitCode, 0, `a freed slot lets vimma-ctl in: ${again.out}`);
  open.forEach((c) => c.close());
  await disable();

  // A squatter on a stale discovery file's port, without the token: vimma-ctl refuses it and
  // sends no command.
  const squatter = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
  squatter.init(-1, true, 4);
  const received: string[] = [];
  squatter.asyncListen({
    onSocketAccepted(_s: unknown, transport: nsISocketTransport) {
      const input = transport.openInputStream(0, 0, 0);
      const output = transport.openOutputStream(0, 0, 0);
      const sis = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(
        Ci.nsIScriptableInputStream,
      );
      sis.init(input);
      input.QueryInterface(Ci.nsIAsyncInputStream).asyncWait(
        {
          onInputStreamReady() {
            try {
              received.push(sis.read(sis.available()));
            } catch {
              return;
            }
            const line = '{"type":"challenge","protocol":1,"proof":"' + "0".repeat(64) + '"}\n';
            output.write(line, line.length);
            input.QueryInterface(Ci.nsIAsyncInputStream).asyncWait(
              {
                onInputStreamReady() {
                  try {
                    received.push(sis.read(sis.available()));
                  } catch {
                    // closed: vimma-ctl hung up without sending anything more
                  }
                },
              },
              0,
              0,
              Services.tm.mainThread,
            );
          },
        },
        0,
        0,
        Services.tm.mainThread,
      );
    },
    onStopListening() {},
  });
  const stale = {
    protocol: 1,
    port: squatter.port,
    token: randomHex(),
    pid: Services.appinfo.processID,
  };
  const tmp = await IOUtils.createUniqueFile(PathUtils.profileDir, "stale.tmp", 0o600);
  await IOUtils.writeUTF8(tmp, JSON.stringify(stale));
  await IOUtils.move(tmp, DISCOVERY);
  const refused = await runVimmaCtl(bin, ["send-keys", "s e c r e t"]);
  squatter.close();
  await IOUtils.remove(DISCOVERY);
  Assert.equal(refused.exitCode, 4, `vimma-ctl refuses the squatter: ${refused.out}`);
  Assert.ok(
    !received.join("").includes("send-keys") && !received.join("").includes(stale.token),
    `neither the token nor a command reached the squatter: ${received.join("")}`,
  );
});

/** An Omarchy colors.toml: vimma dark's colours with the status bar's (dark_background) set. */
function colorsToml(darkBackground: string) {
  const palette = { ...VIMMA_DARK, dark_background: darkBackground };
  return Object.entries(palette)
    .map(([key, value]) => `${key} = "${value}"`)
    .join("\n");
}

/** "#rrggbb" → "rgb(r, g, b)", as getComputedStyle reports it. */
function rgb(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
}

const barBackground = () =>
  getComputedStyle(document.getElementById("vimma-statusbar") as HTMLElement).backgroundColor;

add_task(async function test_reload_theme() {
  // Spec m5-omarchy-theme, "Instant reload": Omarchy's theme-set hook runs
  // `vimma-ctl reload-theme`; the browser reads the theme at once, not at the next poll.
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-theme-reload");
  const colors = PathUtils.join(dir, "colors.toml");
  await IOUtils.writeUTF8(colors, colorsToml("#101820"));
  await SpecialPowers.pushPrefEnv({
    set: [
      // An hour: within this test only reload-theme reads the file again.
      ["vimma.theme.pollMs", 3600000],
      ["vimma.theme.omarchyPath", dir],
      ["vimma.theme.source", "omarchy"],
    ],
  });
  await TestUtils.waitForCondition(
    () => barBackground() === rgb("#101820"),
    "the first theme applies (a pref change re-reads at once)",
  );
  // The next theme. Same size, and the mtime may well match: reload-theme reads regardless.
  await IOUtils.writeUTF8(colors, colorsToml("#301030"));

  const { port, token } = await enable();
  const before = barBackground();

  const noHello = new Client(port);
  await noHello.send({ type: "request", id: 1, command: "reload-theme", args: {} });
  Assert.equal((await noHello.read())?.error?.code, "bad-request", "no request before hello");
  Assert.equal(await noHello.closed, 0, "and closed");

  const noAuth = new Client(port);
  await noAuth.send({ type: "hello", protocol: 1, nonce: randomHex() });
  Assert.equal((await noAuth.read())?.type, "challenge", "a hello is challenged");
  await noAuth.send({ type: "request", id: 1, command: "reload-theme", args: {} });
  Assert.equal((await noAuth.read())?.error?.code, "bad-request", "no request before auth");
  Assert.equal(await noAuth.closed, 0, "and closed");

  const wrong = new Client(port);
  const refused = await wrong.hello(
    token.replace(/^./, (c: string) => (c === "0" ? "1" : "0")),
    { checkProof: false },
  );
  Assert.equal(refused?.error?.code, "unauthorized", "a wrong token is refused");
  Assert.equal(await wrong.closed, 0, "and closed before any request");
  Assert.equal(barBackground(), before, "no unauthenticated client reloaded the theme");

  const client = await session();
  const reloaded = await client.request(1, "reload-theme");
  Assert.deepEqual(reloaded.result, { changed: true }, "the new theme was read");
  // No waiting: the reply comes after the new sheet is in every window.
  Assert.equal(barBackground(), rgb("#301030"), "the bar shows it when the reply arrives");

  const again = await client.request(2, "reload-theme");
  Assert.deepEqual(again.result, { changed: false }, "an unchanged file changes nothing");
  const typo = await client.request(3, "reload-theme", { path: colors });
  Assert.equal(typo.error.code, "invalid-args", "reload-theme takes no path");
  client.close();
  await disable();
  await SpecialPowers.popPrefEnv();
  await TestUtils.waitForCondition(() => {
    // the built-in vimma palette, in the variant the window's colour scheme picks
    const light = window.matchMedia("(prefers-color-scheme: light)").matches;
    const { dark, light: lightPalette } = BUILTIN_THEMES.vimma;
    // The vimma theme has a light variant.
    return barBackground() === rgb((light ? (lightPalette as typeof dark) : dark).dark_background);
  }, "back to the built-in theme");
  await IOUtils.remove(dir, { recursive: true });
});

add_task(async function test_server_checks_the_scheme_itself() {
  // Not only the shared validator: the command re-parses the URL (security.md S10).
  for (const url of ["javascript:alert(1)", "data:text/html,x", "chrome://browser/content/"]) {
    let code = null;
    try {
      VimmaControl._commands.open({ url });
    } catch (e) {
      code = (e as { code: string }).code;
    }
    Assert.equal(code, "invalid-args", `${url.split(":")[0]}: refused by the server itself`);
  }
});

add_task(async function test_stale_discovery_file_removed_at_start() {
  // A file left by a crash goes at the next start, even with the socket off.
  Services.prefs.setBoolPref(ENABLED, false);
  await VimmaControl._restartForTests(window, async () => {
    await IOUtils.writeUTF8(DISCOVERY, '{"protocol":1,"port":1,"token":"x","pid":1}');
  });
  Assert.ok(!(await IOUtils.exists(DISCOVERY)), "the stale file is removed with the pref off");
  Assert.equal(VimmaControl.port, null, "and nothing listens");

  // A directory there is left alone and the server does not start (no file moved into it).
  await VimmaControl._restartForTests(window, () => IOUtils.makeDirectory(DISCOVERY));
  Services.prefs.setBoolPref(ENABLED, true);
  await VimmaControl.settled();
  Assert.equal(VimmaControl.port, null, "no server over a directory");
  Assert.equal((await IOUtils.stat(DISCOVERY)).type, "directory", "the directory is untouched");
  Assert.deepEqual(await IOUtils.getChildren(DISCOVERY), [], "and nothing was moved into it");
  await disable();
  await IOUtils.remove(DISCOVERY, { recursive: true });

  if (AppConstants.platform === "linux") {
    // A symlink to a directory: the link is removed, not followed; the target is untouched.
    const target = PathUtils.join(PathUtils.profileDir, "vimma-control-target");
    await IOUtils.makeDirectory(target);
    await VimmaControl._restartForTests(window, async () => {
      const ln = await Subprocess.call({
        command: "/usr/bin/ln",
        arguments: ["-s", target, DISCOVERY],
      });
      Assert.equal((await ln.wait()).exitCode, 0, "symlink made");
    });
    const { port } = await enable();
    Assert.ok(port, "the server starts in place of the link");
    Assert.deepEqual(await IOUtils.getChildren(target), [], "the link's target is untouched");
    await disable();
    await IOUtils.remove(target, { recursive: true });
  }
});

// docs/specs/startup-lazy-modules.md, decision 6: the server is set up in the after-startup step,
// so the built-in agent's CLI can ask for a ticket before it. The ticket waits for the set-up,
// whose removal of a stale file then never takes the file of the server the ticket started.
add_task(async function a_ticket_asked_for_before_the_server_is_set_up_waits_for_it() {
  Services.prefs.setBoolPref(ENABLED, true);
  await VimmaControl._resetForTests();
  await IOUtils.writeUTF8(DISCOVERY, '{"protocol":1,"port":1,"token":"x","pid":1}');
  let issued = false;
  const asked = VimmaControl.issueTicket({
    conn: "early-ticket",
    state: { agent: { client: "claude-code" } },
    label: "claude-code",
  }).then((t: { ticket: string; port: number }) => {
    issued = true;
    return t;
  });
  await TestUtils.waitForCondition(() => VimmaControl._tickets === 1, "the ticket is made");
  await VimmaControl.settled();
  Assert.ok(!issued, "no ticket before the server is set up");
  Assert.equal(VimmaControl.port, null, "and nothing listens");

  VimmaControl.init(window);
  const { ticket, port } = await asked;
  await VimmaControl.settled();
  Assert.equal(VimmaControl.port, port, "the ticket's server listens once it is set up");
  const discovery = await readDiscovery();
  Assert.equal(discovery.port, port, "and the discovery file names it, not the stale port");
  VimmaControl.revokeTicket(ticket);
  await disable();
  Assert.ok(!(await IOUtils.exists(DISCOVERY)), "no discovery file once it is off");
});

// docs/specs/startup-lazy-modules.md, decision 6.5 and behaviour 7: `:control on <minutes>` that
// ended while Vimma was closed is off before the server reads the switch, so a start never
// listens with full control past its end.
add_task(
  async function control_on_minutes_that_ended_while_closed_is_off_before_the_server_reads_it() {
    await VimmaControl._resetForTests();
    // As a start finds the prefs: written before this run, with nothing watching them yet.
    ControlHost._resetForTests();
    Services.prefs.setBoolPref(ENABLED, true);
    Services.prefs.setStringPref(CONTROL_UNTIL_PREF, String(Date.now() - 60_000));
    try {
      VimmaControl.init(window);
      await VimmaControl.settled();
      Assert.equal(VimmaControl.port, null, "nothing listens");
      Assert.ok(!Services.prefs.getBoolPref(ENABLED, true), "full control is off");
      Assert.ok(!(await IOUtils.exists(DISCOVERY)), "and no discovery file was written");
    } finally {
      ControlHost.init();
      Services.prefs.clearUserPref(CONTROL_UNTIL_PREF);
      await disable();
    }
  },
);

// Decision 6: a ticket revoked before the set-up (a run stopped at once) starts no server either.
add_task(async function a_ticket_revoked_before_the_set_up_starts_no_server() {
  Services.prefs.setBoolPref(ENABLED, true);
  await VimmaControl._resetForTests();
  const asked = VimmaControl.issueTicket({
    conn: "early-revoked",
    state: { agent: { client: "claude-code" } },
    label: "claude-code",
  }).catch(() => null);
  await TestUtils.waitForCondition(() => VimmaControl._tickets === 1, "the ticket is made");
  VimmaControl.revokeTickets("early-revoked");
  await VimmaControl.settled();
  Assert.equal(VimmaControl.port, null, "nothing listens before the set-up");
  VimmaControl.init(window);
  await asked;
  await VimmaControl.settled();
  Assert.ok(VimmaControl.port, "the switch starts it once set up");
  await disable();
});

add_task(async function test_shutdown_does_not_wait_for_a_window_that_never_started() {
  // The first window closed before its delayed startup: quitting must not hang on it.
  const neverReady = { gBrowserInit: { delayedStartupFinished: false } };
  Services.prefs.setBoolPref(ENABLED, true);
  await VimmaControl._restartForTests(neverReady);
  const done = await Promise.race([
    VimmaControl.shutdown().then(() => "done"),
    new Promise((resolve) => setTimeout(() => resolve("hung"), 3000)),
  ]);
  Assert.equal(done, "done", "shutdown finishes");
  Assert.ok(!(await IOUtils.exists(DISCOVERY)), "no discovery file");
  Assert.equal(VimmaControl.port, null, "no server");
  Services.prefs.setBoolPref(ENABLED, false);
  await VimmaControl._restartForTests(window);
});

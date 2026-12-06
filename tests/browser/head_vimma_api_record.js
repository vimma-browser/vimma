/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Shared helpers of the recorded-apis mochitests (docs/specs/recorded-apis.md, Tests): the
// fixture shop (file_vimma_api_record_shop.html and .sjs) at https://example.com, opened in the
// agent workspace or another container, signed in there by the shop's own page, its request log
// and its drift switch; and a seen list seeded into ApiRecorder without a recording, as a
// recording of the shop would leave it. Loaded with Services.scriptloader.loadSubScript into the
// test's scope.

"use strict";

/* global focusContent -- from head.js */

/* exported SHOP_ORIGIN, SHOP_PAGE, SHOP_HASHES, shopUrl, shopApi, installShop, shopLog,
   setShopDrift, holdShopReplies, shopAgentContainer, shopOtherContainer, signInShop, signOutShop,
   shopSessionCookie, openShop, shopCall, shopDescription, seedShopSeen, shopTask, tidyShop,
   withShopRecording, showShopTab, startShopRecording, shopStatusText, shopNoticeText,
   shopPromptText, typeShopCommand, untilShopStopped, addShopTask */

const { ApiRecorder: ShopRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);
const { WorkspaceStore: ShopWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces: ShopWindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { ConfigHost: ShopConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { VimmaControl: ShopControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);

/**
 * @typedef {import("../../src/browser/base/content/vimma/services/ApiRecorder.sys.mjs")
 *   .SeenRecording} ShopSeenRecording
 * @typedef {import("../../src/browser/base/content/vimma/services/ApiRecorder.sys.mjs")
 *   .StopReason} ShopStopReason
 * @typedef {import("../../src/browser/base/content/vimma/core/recorded-description.mjs")
 *   .RecordedDescription} ShopRecordedDescription
 * @typedef {import("../../src/browser/base/content/vimma/core/recorded-description.mjs")
 *   .RecordedOperation} ShopRecordedOperation
 */

/**
 * What the helpers leave behind until tidyShop: tabs, signed-in containers and seeded lists.
 * @type {{ tabs: Set<MozTabbrowserTab>, signedIn: Set<number>, seen: Set<string> }}
 */
const shopLeftovers = { tabs: new Set(), signedIn: new Set(), seen: new Set() };
// A task that fails before its tidyShop leaves nothing to the next file.
registerCleanupFunction(() => tidyShop());

/** The shop's site: served over https by the mochitest server, as are its other hosts. */
const SHOP_ORIGIN = "https://example.com";
const SHOP_DIR = getRootDirectory(gTestPath).replace("chrome://mochitests/content", SHOP_ORIGIN);
/** The shop's page, whose scripts call its JSON API with fetch and XMLHttpRequest. */
const SHOP_PAGE = `${SHOP_DIR}file_vimma_api_record_shop.html`;
/** The shop's sign-in, log and switches; its API lives at /api and /graphql of each host. */
const SHOP_SJS = `${SHOP_DIR}file_vimma_api_record_shop.sjs`;

/** The persisted GraphQL documents' SHA-256 hashes, as the page and the .sjs hold them. */
const SHOP_HASHES = Object.freeze({
  SearchProducts: "f5b03e8bc12d2909c61b02efb27e3f8506698609e438efbbd91b26240575adc9",
  Basket: "5e0f91bb182e92361e9800e248c2542f49608df1367c10d6302b33b447eab467",
  PlaceOrder: "d2bc0792bb4b75f188c3237b44d17e6d35c47979b4e7808356d4741939aa7f85",
  AddToList: "822c420b97713777242704bb40ae3db08f3bec60537e8a7e790c63c35c1c95b0",
  Category: "3eb93f200e563e5498b289535954cd97a1295da9439c2d8e8c0f5164efe5fd7d",
  SortList: "d73c404b1078b0ec288b60c0ccf751e5aaa62a6ecf26d44250285342207f5327",
});

/**
 * The shop's .sjs for one case, with `params` in its query.
 * @param {string} kind @param {Record<string, string>} [params]
 */
function shopUrl(kind, params = {}) {
  return `${SHOP_SJS}?${new URLSearchParams({ case: kind, ...params })}`;
}

/**
 * An address of the shop's API, `/api/...` or `/graphql`, on one of its hosts.
 * @param {string} path @param {string} [host]
 */
function shopApi(path, host = "example.com") {
  return `https://${host}${path}`;
}

/**
 * Fetches a case of the .sjs from chrome, outside every container, so that no recording sees it.
 * @param {string} kind @param {Record<string, string>} [params]
 */
async function shopCase(kind, params = {}) {
  const r = await fetch(shopUrl(kind, params), { cache: "no-store" });
  Assert.equal(r.status, 200, `the shop answers ${kind}`);
  return r.json();
}

/**
 * Registers the shop's API paths on the test server and empties its state (log, baskets,
 * tokens, drift); every test that uses the shop calls it first.
 */
async function installShop() {
  await shopCase("install");
}

/**
 * The requests the shop's API received since installShop, oldest first: what came with each
 * (the session's user, the anti-forgery headers, Origin, Referer, Sec-Fetch-Site and the body).
 * @returns {Promise<ShopLogEntry[]>}
 */
async function shopLog() {
  return (await shopCase("log")).requests;
}

/**
 * @typedef {object} ShopLogEntry
 * @property {number} at  the server's clock when the request came in
 * @property {string} method
 * @property {string} host
 * @property {string} path
 * @property {string} query
 * @property {string | null} user  the session cookie's user, null without one
 * @property {string} csrf  the X-CSRF-Token header
 * @property {string} token  the X-Session-Token header
 * @property {string} origin
 * @property {string} referer
 * @property {string} fetchSite  Sec-Fetch-Site
 * @property {string} ifNoneMatch  the If-None-Match header, which the browser's cache sends
 * @property {string} accept  the Accept header
 * @property {string} build  the X-Shop-Build header
 * @property {string} contentType
 * @property {string} body  the request body's text, cut at 2,000 characters
 * @property {number} status  what the shop answered
 */

/**
 * Makes the shop's API answer as a changed site does (spec behaviour 29), from now on:
 * `status`: a JSON error with `code` (default 404) and, with `retry`, a Retry-After header;
 * `field`: every JSON reply wrapped in `{ "result": … }`, so that each recorded top-level field
 * is missing; `fewer`: every JSON object reply without its last top-level field; `html`: a 200
 * HTML challenge page; `html-error`: that page with `code` (default 404), as a site's or a
 * proxy's error page; `pq`: an unknown persisted query for every hash sent without its document;
 * `off`: as recorded. `path` limits it to paths that start with it; `said` makes `status`'s reply
 * `{ "error": { "message": said } }`, or `{}` for "".
 * @param {"status" | "field" | "fewer" | "html" | "html-error" | "pq" | "off"} mode
 * @param {{ code?: number, retry?: number, path?: string, said?: string }} [options]
 */
async function setShopDrift(mode, { code, retry, path, said } = {}) {
  /** @type {Record<string, string>} */
  const params = { drift: mode };
  if (code !== undefined) params.code = String(code);
  if (retry !== undefined) params.retry = String(retry);
  if (path !== undefined) params.path = path;
  if (said !== undefined) params.said = said;
  await shopCase("drift", params);
}

/**
 * Holds the shop's replies to `path` from now on, as a slow server's: each request is logged as
 * it comes in, and its reply waits until holdShopReplies("") lets every held one go.
 * @param {string} path
 */
async function holdShopReplies(path) {
  await shopCase("hold", { path });
}

/**
 * The agent workspace's container, which every test of this folder has.
 * @returns {number}
 */
function shopAgentContainer() {
  const id = ShopWorkspaces.agent?.userContextId ?? 0;
  Assert.greater(id, 0, "the agent workspace has its container");
  return id;
}

/**
 * The container of a workspace of the user's own, made for the test and deleted after it: a
 * second sign-in, as a conversation's own container is.
 * @param {string} name
 * @returns {number}
 */
function shopOtherContainer(name) {
  const w = /** @type {ContainedWorkspace} */ (
    ShopWorkspaces.addWorkspace({ name, color: "green", icon: "tree" })
  );
  registerCleanupFunction(() => ShopWorkspaces.deleteWorkspace(w.id, { confirmed: true }));
  return w.userContextId;
}

/**
 * Opens `url` in a background tab of the container `userContextId` and waits for its load.
 * @param {number} userContextId @param {string} url
 */
async function loadShopTab(userContextId, url) {
  const tab = gBrowser.addTab(url, {
    userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, { wantLoad: url });
  return tab;
}

/** @param {number} userContextId */
function signOutShop(userContextId) {
  Services.cookies.removeCookiesWithOriginAttributes(
    JSON.stringify({ userContextId }),
    "example.com",
  );
}

/**
 * The shop's session cookie in the container `userContextId`: its user, or null.
 * @param {number} userContextId
 */
function shopSessionCookie(userContextId) {
  const c = Services.cookies
    .getCookiesFromHost("example.com", { userContextId })
    .find((x) => x.name === "shop_session");
  return c ? c.value : null;
}

/**
 * Signs `user` in to the shop in the container `userContextId`, as a person does: the shop's
 * sign-in page sets its session cookie (HttpOnly) and its anti-forgery cookie for every host of
 * example.com. A document load, so that no recording observes it. Signed out by tidyShop.
 * @param {number} userContextId @param {string} user  letters, digits and `-`
 */
async function signInShop(userContextId, user) {
  signOutShop(userContextId);
  const tab = await loadShopTab(userContextId, shopUrl("signin", { user }));
  BrowserTestUtils.removeTab(tab);
  Assert.equal(shopSessionCookie(userContextId), user, `${user} is signed in to the shop`);
  shopLeftovers.signedIn.add(userContextId);
}

/**
 * Opens the shop's page in a tab of the agent workspace (or of the container `userContextId`)
 * and waits until the agent workspace hides it behind the window's current workspace. `query`:
 * `api=<host>` sends the page's API calls to another host of the shop, `pay=1` shows its card
 * field from the start. tidyShop closes the tab.
 * @param {{ userContextId?: number, query?: string }} [options]
 */
async function openShop({ userContextId = shopAgentContainer(), query = "" } = {}) {
  const tab = await loadShopTab(userContextId, query ? `${SHOP_PAGE}?${query}` : SHOP_PAGE);
  if (userContextId === shopAgentContainer()) {
    await TestUtils.waitForCondition(() => tab.hidden, "the shop's tab is in the agent workspace");
  }
  shopLeftovers.tabs.add(tab);
  return tab;
}

/**
 * Calls the shop page's function `name` in `tab` with `args`, as the page's own script would,
 * and returns what it received: the status and the reply's text.
 * @param {MozTabbrowserTab} tab @param {string} name @param {unknown[]} [args]
 * @returns {Promise<{ status: number, text: string, type: string }>}
 */
function shopCall(tab, name, args = []) {
  return SpecialPowers.spawn(tab.linkedBrowser, [name, args], async (fn, list) => {
    // The arguments go into the page's own compartment, where its script can read them.
    const r = await content.wrappedJSObject[fn](...Cu.cloneInto(list, content));
    return { status: r.status, text: r.text, type: r.type };
  });
}

/**
 * The seen list a recording of the shop leaves (spec behaviour 14), as RecordedDescription,
 * made fresh on each call. `marker`, when given, names one of the product reply's fields, so
 * that a test can look for it. `list` adds the shopping list's writes, which need no value the
 * site derives: `post-api-list-items`, `patch-api-list-items-p1` and the GraphQL mutation
 * `mutation-AddToList` (of unknown type, sent as its hash alone, with `unknown`).
 * @param {{ marker?: string, list?: boolean, unknown?: boolean }} [options]
 * @returns {ShopRecordedDescription}
 */
function shopDescription({ marker, list = false, unknown = false } = {}) {
  /**
   * @param {Partial<ShopRecordedOperation> & { id: string, method: string, path: string }} op
   * @returns {ShopRecordedOperation}
   */
  const rest = (op) => ({
    kind: "rest",
    read: op.method === "GET",
    callable: true,
    host: "example.com",
    from: "example.com",
    query: [],
    headers: [],
    body: null,
    status: 200,
    replyTop: "object",
    reply: {},
    replyAlways: [],
    seen: 1,
    derived: [],
    ...op,
  });
  /** @type {ShopRecordedOperation["reply"]} */
  const product = {
    id: "number",
    name: "string",
    price: { amount: "number", currency: "string" },
    tags: ["string"],
    ...(marker ? { [marker]: "string" } : {}),
  };
  return {
    format: 1,
    site: "example.com",
    recorded: "2026-12-04",
    excluded: 2,
    dropped: 0,
    operations: [
      rest({
        id: "delete-api-basket-items-p1",
        method: "DELETE",
        path: "/api/basket/items/{p1}",
        headers: ["X-CSRF-Token"],
        reply: { count: "number", removed: "number" },
        replyAlways: ["count", "removed"],
        derived: [{ header: "X-CSRF-Token", from: { cookie: "shop_csrf" } }],
      }),
      rest({
        id: "get-api-basket",
        method: "GET",
        path: "/api/basket",
        reply: {
          count: "number",
          lines: [{ name: "string", product: "number", quantity: "number" }],
        },
        replyAlways: ["count", "lines"],
        seen: 3,
      }),
      rest({
        id: "get-api-products-p1",
        method: "GET",
        path: "/api/products/{p1}",
        query: ["lang"],
        reply: product,
        replyAlways: Object.keys(product).sort(),
        seen: 4,
      }),
      rest({
        id: "get-api-search",
        method: "GET",
        path: "/api/search",
        query: ["first", "q"],
        reply: {
          items: [{ id: "number", name: "string", price: "object" }],
          query: "string",
          total: "number",
        },
        replyAlways: ["items", "query", "total"],
        seen: 2,
      }),
      rest({
        id: "get-api-session",
        method: "GET",
        path: "/api/session",
        reply: { csrfToken: "string", user: { name: "string" } },
        replyAlways: ["csrfToken", "user"],
      }),
      rest({
        id: "patch-api-basket-items-p1",
        method: "PATCH",
        path: "/api/basket/items/{p1}",
        headers: ["X-CSRF-Token"],
        body: { type: "json", fields: { quantity: "number" } },
        reply: { count: "number", line: { name: "string", product: "number", quantity: "number" } },
        replyAlways: ["count", "line"],
        derived: [{ header: "X-CSRF-Token", from: { cookie: "shop_csrf" } }],
      }),
      rest({
        id: "post-api-basket-items",
        method: "POST",
        path: "/api/basket/items",
        headers: ["X-CSRF-Token"],
        body: { type: "json", fields: { product: "number", quantity: "number" } },
        reply: { count: "number", line: { name: "string", product: "number", quantity: "number" } },
        replyAlways: ["count", "line"],
        seen: 2,
        derived: [{ header: "X-CSRF-Token", from: { cookie: "shop_csrf" } }],
      }),
      rest({
        id: "post-api-favourites",
        method: "POST",
        path: "/api/favourites",
        headers: ["X-Session-Token"],
        body: { type: "json", fields: { product: "number" } },
        reply: { favourites: ["number"] },
        replyAlways: ["favourites"],
        derived: [
          { header: "X-Session-Token", from: { operation: "get-api-session", field: "csrfToken" } },
        ],
      }),
      {
        ...rest({ id: "query-SearchProducts", method: "POST", path: "/graphql" }),
        kind: "graphql",
        read: true,
        graphql: {
          name: "SearchProducts",
          type: "query",
          variables: { first: "number", term: "string" },
          hash: SHOP_HASHES.SearchProducts,
          document: null,
          transport: "post",
        },
        reply: { data: { search: { items: "array", total: "number" } } },
        replyAlways: ["data"],
      },
      ...(list ? shopListOperations({ unknown }) : []),
    ],
  };
}

/**
 * The shopping list's writes of shopDescription's `list`, each made as its `rest` makes one.
 * @param {{ unknown: boolean }} options
 * @returns {ShopRecordedOperation[]}
 */
function shopListOperations({ unknown }) {
  /** @param {Partial<ShopRecordedOperation> & { id: string, method: string, path: string }} op */
  const rest = (op) => ({
    kind: /** @type {const} */ ("rest"),
    read: false,
    callable: true,
    host: "example.com",
    from: "example.com",
    query: [],
    headers: [],
    body: null,
    status: 200,
    replyTop: /** @type {const} */ ("object"),
    reply: {},
    replyAlways: [],
    seen: 1,
    derived: [],
    ...op,
  });
  const line = { name: "string", product: "number", quantity: "number" };
  return [
    rest({
      id: "patch-api-list-items-p1",
      method: "PATCH",
      path: "/api/list/items/{p1}",
      body: { type: "json", fields: { quantity: "number" } },
      reply: { count: "number", line },
      replyAlways: ["count", "line"],
    }),
    rest({
      id: "post-api-list-items",
      method: "POST",
      path: "/api/list/items",
      body: { type: "json", fields: { product: "number", quantity: "number" } },
      reply: { count: "number", line },
      replyAlways: ["count", "line"],
      seen: 3,
    }),
    {
      ...rest({ id: "mutation-AddToList", method: "POST", path: "/graphql" }),
      kind: "graphql",
      graphql: {
        name: "AddToList",
        type: unknown ? "unknown" : "mutation",
        variables: { product: "number", quantity: "number" },
        hash: SHOP_HASHES.AddToList,
        document: null,
        transport: "post",
      },
      reply: { data: { addToList: { count: "number" } } },
      replyAlways: ["data"],
    },
  ];
}

/**
 * Seeds the seen list `name` into ApiRecorder (default: the shop's), as a stop of a recording
 * of the shop leaves it; tidyShop forgets it.
 * @param {string} [name] @param {ShopRecordedDescription} [description]
 * @param {{ headers: [string, string][], defaults: [string, string | number | boolean][],
 *   more: number }} [constants]  the values the recording kept; none by default
 * @param {{ stoppedAt?: number }} [options]  when it stopped; now by default
 */
function seedShopSeen(
  name = "shop",
  description = shopDescription(),
  constants = undefined,
  options = {},
) {
  ShopRecorder.setSeenForTests(name, description, constants, options);
  shopLeftovers.seen.add(name);
}

/**
 * Closes the shop tabs openShop opened, signs out the containers signInShop signed in and
 * forgets the lists seedShopSeen seeded, so that the next task starts without them: a later
 * recording observes every agent-workspace tab on the site (spec behaviour 7).
 */
function tidyShop() {
  for (const tab of shopLeftovers.tabs) if (tab.isConnected) BrowserTestUtils.removeTab(tab);
  for (const id of shopLeftovers.signedIn) signOutShop(id);
  for (const name of shopLeftovers.seen) ShopRecorder.forget(name);
  shopLeftovers.tabs.clear();
  shopLeftovers.signedIn.clear();
  shopLeftovers.seen.clear();
}

/**
 * `task` for add_task, with tidyShop after it however it ends; the task keeps its name.
 * @param {() => Promise<void>} task
 */
function shopTask(task) {
  const tidy = async () => {
    try {
      await task();
    } finally {
      tidyShop();
    }
  };
  Object.defineProperty(tidy, "name", { value: task.name });
  return tidy;
}

/**
 * Turns recorded APIs and MCP on with a throwaway config.toml (`config`: more of it, such as
 * `[mcp]` caps), the question's arming delay off and the config poll held off, for `task`.
 * Afterwards a recording left running is stopped, every seen list is forgotten, and each window
 * shows the workspace it showed before.
 * `back` shows that workspace again, behind which openShop's agent tabs are hidden.
 * @param {string} config
 * @param {(paths: { dir: string, file: string, back: () => void }) => Promise<void>} task
 */
async function withShopRecording(config, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-api-record");
  const file = PathUtils.join(dir, "config.toml");
  await IOUtils.writeUTF8(file, `schema = 2\n${config}`);
  const ww = /** @type {LiveWorkspaces} */ (ShopWindowWorkspaces.get(window));
  const shown = ww.model.active;
  const tabsBefore = new Set(gBrowser.tabs);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.feature.api_record", true],
      ["vimma.mcp.enabled", true],
      ["vimma.config.path", file],
      ["vimma.config.pollMs", 600000],
      ["security.dialog_enable_delay", 0],
    ],
  });
  await ShopControl.settled();
  try {
    await ShopConfigHost.reload();
    await task({ dir, file, back: () => ww.switchTo({ id: shown }) });
  } finally {
    ww.switchTo({ id: shown });
    // A workspace a task emptied while it was shown gets a new tab, which the task did not open.
    for (const tab of [...gBrowser.tabs]) if (!tabsBefore.has(tab)) BrowserTestUtils.removeTab(tab);
    ShopRecorder.stop();
    ShopRecorder.limits.minuteMs = null;
    ShopRecorder.limits.settleMs = null;
    for (const name of ShopRecorder.seenNames) ShopRecorder.forget(name);
    await SpecialPowers.popPrefEnv();
    await ShopControl.settled();
    await ShopConfigHost.reload();
    await IOUtils.remove(dir, { recursive: true });
  }
}

/**
 * Shows `tab`'s workspace in its window with `tab` selected, as the user does to record it.
 * @param {MozTabbrowserTab} tab
 */
async function showShopTab(tab) {
  const win = /** @type {BrowserWindow} */ (tab.ownerDocument.defaultView);
  const why = ShopWindowWorkspaces.get(win)?.showTab(tab);
  Assert.equal(why, null, "the tab's workspace is shown");
  await TestUtils.waitForCondition(() => win.gBrowser.selectedTab === tab, "the tab is selected");
}

/**
 * Shows `tab` and starts a recording `name` of its site, as the user's `y` does.
 * @param {MozTabbrowserTab} tab @param {string} [name]
 */
async function startShopRecording(tab, name = "shop") {
  await showShopTab(tab);
  const win = /** @type {BrowserWindow} */ (tab.ownerDocument.defaultView);
  const started = ShopRecorder.start(win, name);
  Assert.deepEqual(started, { ok: true, site: "example.com" }, `recording ${name} started`);
}

/** The status bar's text in `win`. @param {Window} [win] */
function shopStatusText(win = window) {
  return win.document.getElementById("vimma-statusbar")?.textContent ?? "";
}

/** The notice's text in `win`. @param {Window} [win] */
function shopNoticeText(win = window) {
  return win.document.getElementById("vimma-notice")?.textContent ?? "";
}

/** The question line's text while it is shown, else "". */
function shopPromptText() {
  const el = document.getElementById("vimma-rename");
  return el && !el.hidden ? (el.textContent ?? "") : "";
}

/**
 * `:line` Enter in the selected page, in normal mode; the notice is emptied first.
 * @param {string} line
 */
async function typeShopCommand(line) {
  const browser = gBrowser.selectedBrowser;
  await TestUtils.waitForCondition(
    () => !browser.webProgress?.isLoadingDocument,
    "the selected page has loaded",
  );
  await focusContent(browser);
  const el = document.getElementById("vimma-notice");
  if (el) el.textContent = "";
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString(line);
  EventUtils.synthesizeKey("KEY_Enter", {});
}

/**
 * Waits for the recording to stop, then returns its seen list.
 * @param {string} [name]
 * @returns {Promise<ShopSeenRecording>}
 */
async function untilShopStopped(name = "shop") {
  await TestUtils.waitForCondition(() => !ShopRecorder.running, `recording ${name} stopped`);
  const seen = ShopRecorder.seen(name);
  Assert.ok(seen, `${name} left a seen list`);
  return /** @type {ShopSeenRecording} */ (seen);
}

/**
 * add_task(shopTask(task)), under a name docs/security/'s link check reads as a task's.
 * @param {() => Promise<void>} task
 */
function addShopTask(task) {
  add_task(shopTask(task));
}

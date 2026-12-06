/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/keyboard-logins.md behaviour 18 and decision 24. With the password manager's
// list drawn in the page under the focused login field, as a frame of the manager's own, the
// login key labels that list's entries and only those, with keyboard focus left in the field;
// a label presses its entry, and Esc takes the labels away and leaves the list. The fixture
// manager stands in for Proton Pass under its add-on id: its content script draws the list as a
// frame of the extension inside a closed shadow root when the username field takes focus, and
// closes it when the field loses focus and on an Escape keydown, as Proton Pass's client.js does
// (Research, "A manager's list in a frame"); an entry, clicked, fills the field. With no such list
// the key does what it did: the popup, or the manager's fill command.

"use strict";

/* global focusContent -- from head.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */
/* global installFixtureAddon, fixturePopupFocused -- from head_vimma_extensions.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_extensions.js", this);

const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { VimmaActors } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/actors/VimmaActors.sys.mjs",
);
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);
const { Passwords } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/Passwords.sys.mjs",
);

const MAC = { mac: Services.appinfo.OS === "Darwin" };
const ROOT = getRootDirectory(gTestPath).replace("chrome://mochitests/content", "");
const PAGE = `https://example.com${ROOT}file_vimma_login_form.html`;
const NOTICE_ID = "vimma-notice";

// The table's ids (core page/logins.mjs, LOGIN_MANAGERS).
const PROTON = { id: "78272b6fa58f4a1abaac99321d503a20@proton.me", name: "Proton Pass" };
const BITWARDEN = { id: "{446900e4-71c2-419f-a6a7-df9c091e268b}", name: "Bitwarden" };
// An add-on the table does not know, which draws the same list.
const OTHER = { id: "other-manager@vimma.test", name: "Other manager" };

const USERS = ["alice@example.com", "bob@example.com"];

/** @param {BrowserWindow} [win] */
const mode = (win = window) => VimmaHost.status(win).mode;
const hints = () => VimmaHost._hints(window);
const hostState = () => /** @type {HostState} */ (VimmaHost._state(window));
const noticeText = () => {
  const el = document.getElementById(NOTICE_ID);
  return el?.matches(":popover-open") ? (el.textContent ?? "") : "";
};

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 100);

/**
 * `[passwords] manager` as a read of config.toml applies it.
 * @param {string} manager
 */
function setManager(manager) {
  Passwords.configure({ save: true, fillOnLoad: true, manager, fillCommand: "" });
}

/**
 * The fixture manager's content script, in every frame of the fixture pages: every option is
 * JSON, so nothing a test writes runs as code. `list`: the list under the field, with entries
 * (`list.html`), with one entry that fills the frame (`one`, as Proton Pass's list with one
 * entry), with rows that listen themselves and hold a small button each (`rows.html`), or with a
 * line of text only (`empty.html`); `icon`: a small frame of its own
 * inside the field, as Bitwarden's menu-button; `where`: the list in the field's own document,
 * or, for a field in a frame, in the top document over that frame, as Proton Pass draws it for a
 * field in a frame; `stay`: the list stays drawn when the field loses focus or has an Escape.
 * The field's document says whether the list is drawn (`data-list`) and why it
 * last closed (`data-closed`).
 * @param {{ list: "entries" | "one" | "rows" | "text" | "none", icon: boolean, where: "field" | "top",
 *   stay: boolean }} o
 */
function contentScript(o) {
  return `"use strict";
const o = ${JSON.stringify(o)};
const ext = browser.runtime.getURL("/");
const field = document.getElementById("user");
const root = document.documentElement;
const inTop = o.where === "top" && window !== top;
let host = null;
let asker = null;
const frame = (shadow, page, x, y, w, h) => {
  const f = document.createElement("iframe");
  f.src = browser.runtime.getURL(page);
  f.style = "position: absolute; border: 0; z-index: 10; left: " + x + "px; top: " + y +
    "px; width: " + w + "px; height: " + h + "px";
  shadow.append(f);
};
const draw = (x, y, w, h) => {
  host = document.createElement("div");
  const shadow = host.attachShadow({ mode: "closed" });
  if (o.icon) frame(shadow, "icon.html", x + w - 26, y + (h - 20) / 2, 20, 20);
  if (o.list !== "none") {
    frame(shadow, o.list === "text" ? "empty.html" : o.list === "rows" ? "rows.html" : "list.html", x, y + h + 4, 250,
      o.list === "one" ? 50 : 100);
  }
  document.body.append(host);
};
const undraw = () => {
  host?.remove();
  host = null;
};
let open = false;
const close = (why) => {
  if (!open || o.stay) return;
  open = false;
  if (inTop) top.postMessage("fixture-close", "*");
  else undraw();
  root.setAttribute("data-list", "closed");
  root.setAttribute("data-closed", why);
};
if (field) {
  root.setAttribute("data-list", "closed");
  field.addEventListener("focus", () => {
    if (open) return;
    open = true;
    const r = field.getBoundingClientRect();
    if (inTop) top.postMessage("fixture-open:" + JSON.stringify([r.left, r.top, r.width, r.height]), "*");
    else draw(r.left + scrollX, r.top + scrollY, r.width, r.height);
    root.setAttribute("data-list", "open");
  });
  field.addEventListener("blur", () => close("blur"));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close("escape");
  }, true);
}
window.addEventListener("message", (e) => {
  if (typeof e.data !== "string") return;
  const pick = e.origin + "/" === ext && e.data.startsWith("pick:") ? e.data.slice(5) : null;
  if (field && (pick !== null || (inTop && e.source === top && e.data.startsWith("fixture-pick:")))) {
    field.value = pick ?? e.data.slice(13);
    close("picked");
    return;
  }
  if (window !== top || o.where !== "top") return;
  if (pick !== null && asker) {
    asker.postMessage("fixture-pick:" + pick, "*");
    undraw();
  } else if (e.data.startsWith("fixture-open:")) {
    const el = [...document.querySelectorAll("iframe")].find((f) => f.contentWindow === e.source);
    if (!el || host) return;
    asker = e.source;
    const [x, y, w, h] = JSON.parse(e.data.slice(13));
    const b = el.getBoundingClientRect();
    draw(b.left + el.clientLeft + scrollX + x, b.top + el.clientTop + scrollY + y, w, h);
  } else if (e.data === "fixture-close" && e.source === asker) {
    undraw();
  }
});
`;
}

/**
 * The list's entries: each, clicked, asks the page's script to fill the field with it. As in
 * Proton Pass's dropdown.html, built with React, the entries are buttons in a root element that
 * holds the one click listener, which reads the button from the event's target.
 * @param {string[]} users
 */
const listHtml = (users) => `<!doctype html><meta charset=utf-8><title>list</title>
<style>body { margin: 0 } button { display: block; width: 100%; height: 50px }</style>
<div id="root">${users.map((u) => `<button>${u}</button>`).join("")}</div>
<script src="list.js"></script>`;
const LIST_JS = `document.getElementById("root").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b) parent.postMessage("pick:" + b.textContent, "*");
});`;

/**
 * A list whose entries are rows that listen for clicks themselves, each holding a small button
 * of its own (copy the user name), as some managers draw them.
 */
const ROWS_HTML = `<!doctype html><meta charset=utf-8><title>list</title>
<style>body { margin: 0 } .row { height: 50px; position: relative }
.copy { position: absolute; right: 4px; top: 13px; width: 24px; height: 24px }</style>
${USERS.map((u) => `<div class="row" data-user="${u}">${u}<button class="copy">c</button></div>`).join("")}
<script src="rows.js"></script>`;
const ROWS_JS = `for (const row of document.querySelectorAll(".row")) {
  row.addEventListener("click", (e) => {
    if (e.target.closest(".copy")) return;
    parent.postMessage("pick:" + row.dataset.user, "*");
  });
}`;

/**
 * Installs the fixture manager under `who`'s id.
 * @param {{ id: string, name: string }} who
 * @param {{ list?: "entries" | "one" | "rows" | "text" | "none", icon?: boolean, where?: "field" | "top",
 *   stay?: boolean, commands?: string[], popup?: boolean }} [o]
 */
async function installManager(
  who,
  { list = "entries", icon = false, where = "field", stay = false, commands, popup = true } = {},
) {
  await (await AddonManager.getAddonByID(who.id))?.uninstall();
  return installFixtureAddon({
    ...who,
    popup,
    ...(commands ? { commands } : {}),
    manifest: {
      content_scripts: [
        {
          matches: [
            "https://example.com/*file_vimma_login_form.html*",
            "https://example.org/*file_vimma_login_form.html*",
          ],
          js: ["content.js"],
          all_frames: true,
        },
      ],
      web_accessible_resources: ["list.html", "rows.html", "empty.html", "icon.html"],
    },
    files: {
      "content.js": contentScript({ list, icon, where, stay }),
      "list.html": listHtml(list === "one" ? USERS.slice(0, 1) : USERS),
      "list.js": LIST_JS,
      "rows.html": ROWS_HTML,
      "rows.js": ROWS_JS,
      "empty.html": `<!doctype html><meta charset=utf-8><p>Sign in to see your logins</p>`,
      "icon.html": `<!doctype html><meta charset=utf-8><button>P</button>`,
    },
  });
}

/** @param {FixtureAddon} addon */
async function removeAddon(addon) {
  await addon.ext.unload().catch(() => {});
  await (await AddonManager.getAddonByID(addon.id))?.uninstall();
}

/**
 * The state of the document with the login field: whether the list is drawn, why it last closed,
 * the username field's value, and whether that field has keyboard focus.
 * @param {XULBrowserElement | BrowsingContext} where  the tab, or the frame with the field
 */
function pageState(where) {
  return SpecialPowers.spawn(where, [], () => {
    const doc = content.document;
    const user = /** @type {HTMLInputElement} */ (doc.getElementById("user"));
    return {
      list: doc.documentElement.getAttribute("data-list"),
      closed: doc.documentElement.getAttribute("data-closed"),
      value: user.value,
      focused: doc.hasFocus() && doc.activeElement === user,
    };
  });
}

/**
 * The manager's frame in `where`'s document whose page is `page`, once loaded.
 * @param {XULBrowserElement | BrowsingContext} where  the tab, or a frame of its page
 * @param {string} page
 */
async function managerFrame(where, page) {
  const bc = () => ("browsingContext" in where ? where.browsingContext : where);
  const browser = /** @type {XULBrowserElement} */ (bc()?.top.embedderElement);
  /** @type {BrowsingContext | undefined} */
  let frame;
  await until(() => {
    frame = bc()?.children.find((c) =>
      /** @type {CanonicalBrowsingContext} */ (c).currentURI?.spec.endsWith(`/${page}`),
    );
    return !!frame;
  }, `the manager's ${page} is in the page`);
  // In the parent, every browsing context is a canonical one.
  const found = /** @type {CanonicalBrowsingContext} */ (frame);
  await SpecialPowers.spawn(found, [], () =>
    ContentTaskUtils.waitForCondition(
      () => content.document.readyState === "complete",
      "the frame has loaded",
    ),
  );
  await SpecialPowers.spawn(browser, [], () => content.document.body.getBoundingClientRect());
  return found;
}

/**
 * A new tab of the login form, its username field clicked by the user: the field has focus, the
 * tab is in insert mode, and the manager has drawn what it draws there.
 * @param {string} [query]  the form's layout (file_vimma_login_form.html)
 */
async function openFormInField(query = "") {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}${query}`);
  const browser = tab.linkedBrowser;
  await focusContent(browser);
  await until(() => mode() === "normal", "the page is in normal mode");
  const r = await SpecialPowers.spawn(browser, [], () => {
    const b = /** @type {Element} */ (
      content.document.getElementById("user")
    ).getBoundingClientRect();
    return { x: b.x + 20, y: b.y + b.height / 2 };
  });
  EventUtils.synthesizeMouse(browser, r.x, r.y, {}, window);
  await until(async () => (await pageState(browser)).focused, "the username field has focus");
  await until(() => mode() === "insert", "the field puts the tab in insert mode");
  hostState().notice.hide();
  return tab;
}

/** The login key, ctrl+b s, its default. */
function pressTheKey() {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("s");
}

/** The labels drawn in chrome, as their text. */
function drawnLabels() {
  const overlay = document.getElementById("vimma-hints");
  if (!overlay) return [];
  return /** @type {HTMLElement[]} */ ([
    ...overlay.querySelectorAll(".vimma-hint:not([hidden])"),
  ]).map((el) => el.dataset.label);
}

/**
 * The login key, then hint mode with its labels drawn, or a popup or a notice that says why not.
 * @returns {Promise<NonNullable<ReturnType<typeof hints>>>}
 */
async function pressForLabels() {
  pressTheKey();
  await until(
    () => (hints()?.hints.length && drawnLabels().length) || fixturePopupFocused() || noticeText(),
    "the key labels the list, or opens a popup, or says why not",
  );
  Assert.ok(
    hints()?.hints.length,
    `the key labelled the list (popup: ${fixturePopupFocused()}, notice: "${noticeText()}")`,
  );
  return /** @type {NonNullable<ReturnType<typeof hints>>} */ (hints());
}

add_setup(async function () {
  // Vimma's default keys: the login key is ctrl+b s (keyboard-logins decision 14).
  VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
  registerCleanupFunction(() => {
    setManager("auto");
    VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
    while (gBrowser.tabs.length > 1) {
      BrowserTestUtils.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
    }
  });
});

add_task(async function the_key_labels_the_managers_list_and_a_label_picks_a_login() {
  setManager("auto");
  const proton = await installManager(PROTON);
  const tab = await openFormInField();
  const browser = tab.linkedBrowser;
  const list = await managerFrame(browser, "list.html");
  Assert.equal((await pageState(browser)).list, "open", "sanity: the manager drew its list");

  const session = await pressForLabels();
  Assert.equal(session.hints.length, USERS.length, "a label on each entry, and nothing else");
  for (const h of session.hints) {
    Assert.equal(h.target.bc, list, "each label is on the list's frame");
    Assert.ok(h.target.frameHints, "through the frame's own actor");
  }
  Assert.equal(mode(), "hint", "the tab is in hint mode");
  let state = await pageState(browser);
  Assert.ok(state.focused, "keyboard focus stays in the field");
  Assert.equal(state.list, "open", "so the manager keeps its list open");
  Assert.ok(!fixturePopupFocused(), "no popup opened");

  // The lower label is the second login's.
  const second = session.hints.reduce((a, b) => (b.target.rect.y > a.target.rect.y ? b : a));
  for (const c of second.label) EventUtils.synthesizeKey(c);
  await until(async () => (await pageState(browser)).value === USERS[1], "the entry was pressed");
  state = await pageState(browser);
  Assert.equal(state.closed, "picked", "the manager filled the field from its entry");
  Assert.ok(!hints(), "hint mode ended");
  Assert.ok(state.focused, "focus is still in the field");
  await until(() => mode() === "insert", "the tab is back in insert mode in the field");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(proton);
});

// docs/specs/hint-text-filter.md decision 17: in the login key's list every target is the
// extension frame's and has no text, so a letter matches nothing and is ignored; a number picks.
add_task(async function with_text_filtering_a_letter_is_ignored_and_a_number_picks() {
  setManager("auto");
  VimmaHost.configure({ hintFilter: "text" });
  const proton = await installManager(PROTON);
  try {
    const tab = await openFormInField();
    const browser = tab.linkedBrowser;
    await managerFrame(browser, "list.html");
    const session = await pressForLabels();
    Assert.equal(session.hints.length, USERS.length, "a number on each entry");
    Assert.ok(
      session.hints.every((h) => /^[0-9]+$/.test(h.label)),
      "numbers, not letters",
    );
    EventUtils.synthesizeKey("a");
    Assert.equal(hints()?.filter, "", "a letter matches no entry and is ignored");
    Assert.equal(hints()?.hints.length, USERS.length, "every entry keeps its number");
    const second = session.hints.reduce((a, b) => (b.target.rect.y > a.target.rect.y ? b : a));
    for (const c of second.label) EventUtils.synthesizeKey(c);
    await until(async () => (await pageState(browser)).value === USERS[1], "the entry was pressed");
    BrowserTestUtils.removeTab(tab);
  } finally {
    VimmaHost.configure({ hintFilter: "label" });
    await removeAddon(proton);
  }
});

add_task(async function esc_takes_the_labels_away_and_leaves_the_list() {
  setManager("proton-pass");
  const proton = await installManager(PROTON);
  const tab = await openFormInField();
  const browser = tab.linkedBrowser;
  await managerFrame(browser, "list.html");
  await pressForLabels();
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => !hints(), "Esc ends hint mode");
  const state = await pageState(browser);
  Assert.equal(state.list, "open", "the page had no Escape: the list stays");
  Assert.ok(state.focused, "and focus stays in the field");
  Assert.equal(mode(), "insert", "the tab is in insert mode again, in the field");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(proton);
});

add_task(async function a_list_of_one_entry_in_its_root_gets_one_label_on_the_entry() {
  // The root that listens has the entry's box: its label would press the root, which no
  // entry's handler answers. The entry has the one label, and a press reaches the root's
  // listener as the click bubbles.
  setManager("proton-pass");
  const proton = await installManager(PROTON, { list: "one" });
  const tab = await openFormInField();
  const browser = tab.linkedBrowser;
  await managerFrame(browser, "list.html");
  const session = await pressForLabels();
  Assert.equal(session.hints.length, 1, "one label, on the entry");
  for (const c of session.hints[0].label) EventUtils.synthesizeKey(c);
  await until(async () => (await pageState(browser)).value === USERS[0], "the entry was pressed");
  Assert.equal((await pageState(browser)).closed, "picked", "the manager filled the field");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(proton);
});

add_task(async function rows_that_listen_keep_their_labels_beside_their_buttons() {
  // A row found by its listeners that holds a small button of its own is an entry, not a
  // framework's root: the row and the button each have a label, and the row's picks the login.
  setManager("proton-pass");
  const proton = await installManager(PROTON, { list: "rows" });
  const tab = await openFormInField();
  const browser = tab.linkedBrowser;
  await managerFrame(browser, "rows.html");
  const session = await pressForLabels();
  Assert.equal(session.hints.length, 2 * USERS.length, "a label on each row and each button");
  // The widest target lowest down is the second row.
  const rows = session.hints.filter((h) => h.target.rect.width > 100);
  Assert.equal(rows.length, USERS.length, "each row has its own label");
  const second = rows.reduce((a, b) => (b.target.rect.y > a.target.rect.y ? b : a));
  for (const c of second.label) EventUtils.synthesizeKey(c);
  await until(async () => (await pageState(browser)).value === USERS[1], "the row was pressed");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(proton);
});

add_task(async function a_list_frame_showing_another_document_is_not_labelled() {
  // The key checks whose document the frame shows; a page could point the same frame at another
  // add-on's page before the labels are collected. Only the document checked is labelled.
  setManager("proton-pass");
  const proton = await installManager(PROTON);
  const tab = await openFormInField();
  const browser = tab.linkedBrowser;
  const list = await managerFrame(browser, "list.html");
  const checked = /** @type {WindowGlobalParent} */ (list.currentWindowGlobal);
  const frames = new Map([[list.id, checked]]);
  const before = await VimmaActors.collectHints(browser, "hint.follow", {
    extensionFrames: frames,
  });
  Assert.equal(before.length, USERS.length, "sanity: the checked document is labelled");
  await SpecialPowers.spawn(list, [], () => content.location.reload());
  await until(
    () => list.currentWindowGlobal && list.currentWindowGlobal !== checked,
    "the frame shows another document",
  );
  await managerFrame(browser, "list.html");
  const after = await VimmaActors.collectHints(browser, "hint.follow", {
    extensionFrames: frames,
  });
  Assert.equal(after.length, 0, "a frame that shows another document gets no label");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(proton);
});

add_task(async function a_manager_with_a_fill_command_gets_its_list_labelled_too() {
  // The user is looking at the list and may want another login than the command would fill.
  setManager("auto");
  const bitwarden = await installManager(BITWARDEN, {
    icon: true,
    commands: ["autofill_login"],
    popup: false,
  });
  const tab = await openFormInField();
  const browser = tab.linkedBrowser;
  const list = await managerFrame(browser, "list.html");
  await managerFrame(browser, "icon.html");
  const session = await pressForLabels();
  Assert.equal(session.hints.length, USERS.length, "the list's entries, not the icon in the field");
  Assert.ok(
    session.hints.every((h) => h.target.bc === list),
    "every label is on the list",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => !hints(), "Esc ends hint mode");
  // A second Esc leaves the field, whose list closes on it: the key then runs the command, its
  // first run, so the labelling key ran none.
  EventUtils.synthesizeKey("KEY_Escape");
  await until(async () => (await pageState(browser)).list === "closed", "the list closed on Esc");
  await until(() => mode() === "normal", "normal mode");
  const run = bitwarden.command("autofill_login");
  pressTheKey();
  Assert.equal((await run).n, 1, "the labelling key ran no fill command");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(bitwarden);
});

add_task(async function the_managers_icon_alone_is_no_list() {
  // Bitwarden's menu-button: a frame of the manager inside the field. The key runs the fill
  // command, as without a list.
  setManager("bitwarden");
  const bitwarden = await installManager(BITWARDEN, {
    list: "none",
    icon: true,
    commands: ["autofill_login"],
    popup: false,
  });
  const tab = await openFormInField();
  await managerFrame(tab.linkedBrowser, "icon.html");
  const run = bitwarden.command("autofill_login");
  pressTheKey();
  Assert.equal((await run).n, 1, "the key ran the fill command");
  Assert.ok(!hints(), "and labelled nothing");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(bitwarden);
});

add_task(async function a_list_with_nothing_to_press_runs_the_manager_as_without_one() {
  setManager("proton-pass");
  const proton = await installManager(PROTON, { list: "text" });
  const tab = await openFormInField();
  await managerFrame(tab.linkedBrowser, "empty.html");
  let ready = false;
  proton.ext.awaitMessage("popup-ready").then(() => (ready = true));
  pressTheKey();
  await until(() => ready && fixturePopupFocused(), "the key opens the manager's popup");
  Assert.ok(!hints(), "with no labels");
  const hidden = BrowserTestUtils.waitForEvent(document, "popuphidden", true);
  EventUtils.synthesizeKey("KEY_Escape");
  await hidden;
  BrowserTestUtils.removeTab(tab);
  await removeAddon(proton);
});

add_task(async function another_add_ons_list_is_not_the_managers() {
  // The list belongs to an add-on other than the manager config.toml names: the key runs the
  // manager, and no label goes on another add-on's frame.
  const other = await installManager(OTHER);
  const bitwarden = await installFixtureAddon({ ...BITWARDEN, commands: ["autofill_login"] });
  setManager("bitwarden");
  const tab = await openFormInField();
  await managerFrame(tab.linkedBrowser, "list.html");
  const run = bitwarden.command("autofill_login");
  pressTheKey();
  Assert.equal((await run).n, 1, "the key ran Bitwarden's fill command");
  Assert.ok(!hints(), "and labelled nothing");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(other);
  await removeAddon(bitwarden);
});

add_task(async function with_no_field_focused_the_list_is_not_labelled() {
  // A list left drawn after the field lost focus is no list of a focused field: the key opens
  // the popup, as without a list.
  setManager("proton-pass");
  const proton = await installManager(PROTON, { stay: true });
  const tab = await openFormInField();
  const browser = tab.linkedBrowser;
  await managerFrame(browser, "list.html");
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => mode() === "normal", "Esc leaves the field");
  await until(async () => !(await pageState(browser)).focused, "the field lost focus");
  Assert.equal((await pageState(browser)).list, "open", "sanity: this list stays drawn");
  let ready = false;
  proton.ext.awaitMessage("popup-ready").then(() => (ready = true));
  pressTheKey();
  await until(() => ready && fixturePopupFocused(), "the key opens the manager's popup");
  Assert.ok(!hints(), "with no labels");
  const hidden = BrowserTestUtils.waitForEvent(document, "popuphidden", true);
  EventUtils.synthesizeKey("KEY_Escape");
  await hidden;
  BrowserTestUtils.removeTab(tab);
  await removeAddon(proton);
});

/**
 * A new tab of the form's `?frame` layout, the username field in its frame of example.org
 * clicked by the user.
 * @returns {Promise<{ tab: MozTabbrowserTab, inner: BrowsingContext }>}
 */
async function openFramedFormInField() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?frame`);
  const browser = tab.linkedBrowser;
  await focusContent(browser);
  await until(() => mode() === "normal", "normal mode");
  /** @type {BrowsingContext | undefined} */
  let found;
  await until(() => {
    found = browser.browsingContext?.children.find(
      (c) => /** @type {CanonicalBrowsingContext} */ (c).currentURI?.host === "example.org",
    );
    return !!found;
  }, "the login frame is in");
  const inner = /** @type {BrowsingContext} */ (found);
  await SpecialPowers.spawn(inner, [], () =>
    ContentTaskUtils.waitForCondition(() => content.document.readyState === "complete", "loaded"),
  );
  await SpecialPowers.spawn(inner, [], () =>
    /** @type {HTMLElement} */ (content.document.getElementById("user")).focus(),
  );
  await until(async () => (await pageState(inner)).focused, "the username field has focus");
  await until(() => mode() === "insert", "the field puts the tab in insert mode");
  hostState().notice.hide();
  return { tab, inner };
}

add_task(async function a_list_in_the_frame_of_the_field_is_labelled() {
  setManager("proton-pass");
  const proton = await installManager(PROTON);
  const { tab, inner } = await openFramedFormInField();
  const list = await managerFrame(inner, "list.html");
  const session = await pressForLabels();
  Assert.equal(session.hints.length, USERS.length, "a label on each entry");
  Assert.ok(
    session.hints.every((h) => h.target.bc === list),
    "all on the list in the frame",
  );
  Assert.ok((await pageState(inner)).focused, "focus stays in the field");
  const first = session.hints.reduce((a, b) => (b.target.rect.y < a.target.rect.y ? b : a));
  for (const c of first.label) EventUtils.synthesizeKey(c);
  await until(async () => (await pageState(inner)).value === USERS[0], "the entry was pressed");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(proton);
});

add_task(async function a_list_the_manager_draws_in_the_top_document_for_a_framed_field() {
  // As Proton Pass does for a field in a frame: the list is in the top document, over the frame.
  setManager("proton-pass");
  const proton = await installManager(PROTON, { where: "top" });
  const { tab, inner } = await openFramedFormInField();
  const list = await managerFrame(tab.linkedBrowser, "list.html");
  const session = await pressForLabels();
  Assert.equal(session.hints.length, USERS.length, "a label on each entry");
  Assert.ok(
    session.hints.every((h) => h.target.bc === list),
    "all on the list in the top page",
  );
  let state = await pageState(inner);
  Assert.ok(state.focused, "focus stays in the field in its frame");
  Assert.equal(state.list, "open", "and the list stays open");
  const second = session.hints.reduce((a, b) => (b.target.rect.y > a.target.rect.y ? b : a));
  for (const c of second.label) EventUtils.synthesizeKey(c);
  await until(async () => (await pageState(inner)).value === USERS[1], "the entry was pressed");
  state = await pageState(inner);
  Assert.equal(state.closed, "picked", "the manager filled the field");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(proton);
});

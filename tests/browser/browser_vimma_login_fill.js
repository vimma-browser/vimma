/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/keyboard-logins.md behaviours 1 and 3, decisions 3, 4, 16 and 19 (Delivery
// part 2). With Firefox's saved logins the login key puts the caret in the page's login field,
// as Firefox's login manager finds it, and opens Firefox's own list with its first login
// selected; `Enter` fills it. Vimma's parent counts the logins of the field's origin and never
// reads one (decision 3). The key is bound here as a user's [keys] would bind it: it has no
// default key until the feature is on (Delivery part 9).

"use strict";

/* global focusContent -- from head.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);
const { LoginManagerParent } = ChromeUtils.importESModule(
  "resource://gre/modules/LoginManagerParent.sys.mjs",
);
const { LoginTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/LoginTestUtils.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { LOGIN_FRAME_WAIT_MS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/login-ops.mjs",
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

const SAVE = "signon.rememberSignons";
const FILL = "signon.autofillForms";
const MAC = { mac: Services.appinfo.OS === "Darwin" };
const NOTICE_ID = "vimma-notice";
const NO_FIELD = "no login field on this page";
const SAVED_OFF = "saved logins are off ([passwords] save)";
/** Well past hint collection's time for a frame (vimma.hints.frameTimeoutMs, 150 ms). */
const LATE_MS = 600;

/** @param {string} origin @param {string} [mode] the fixture's layout (file_vimma_login_form.html) */
const page = (origin, mode = "") =>
  `${getRootDirectory(gTestPath).replace("chrome://mochitests/content", origin)}file_vimma_login_form.html${mode ? `?${mode}` : ""}`;

const hostState = () => /** @type {HostState} */ (VimmaHost._state(window));
/** The notice shown, or "" (a hidden notice keeps its last text). */
const noticeText = () => {
  const el = document.getElementById(NOTICE_ID);
  return el?.matches(":popover-open") ? (el.textContent ?? "") : "";
};
const mode = () => VimmaHost.status(window).mode;
const popup = () =>
  /** @type {AutoCompletePopupElement} */ (
    /** @type {unknown} */ (document.getElementById("PopupAutoComplete"))
  );
const listOpen = () => popup().state === "open";

/** @param {string} origin @param {string} user @param {string} pass */
async function saveLogin(origin, user, pass) {
  const login = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
  login.init(origin, origin, null, user, pass, "user", "pass");
  await Services.logins.addLoginAsync(login);
}

/**
 * Resolves once Firefox's password manager has processed a form of a document of `host`.
 * @param {string} host
 */
function formProcessed(host) {
  return new Promise((resolve) => {
    LoginManagerParent.setListenerForTests(
      (/** @type {string} */ msg, /** @type {unknown} */ data) => {
        const bc = /** @type {{ browsingContext?: CanonicalBrowsingContext } | undefined} */ (data)
          ?.browsingContext;
        if (msg !== "FormProcessed" || bc?.currentWindowGlobal?.documentPrincipal?.host !== host) {
          return;
        }
        LoginManagerParent.setListenerForTests(null);
        resolve(undefined);
      },
    );
  });
}

/**
 * Opens `url` in a new tab, in normal mode with the page focused; `processed` waits for the form
 * of that host.
 * @param {string} url
 * @param {string | null} [processed]
 */
async function openPage(url, processed = new URL(url).host) {
  const done = processed ? formProcessed(processed) : null;
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
  await done;
  await focusContent(tab.linkedBrowser);
  await TestUtils.waitForCondition(() => mode() === "normal", "the page is in normal mode");
  hostState().notice.hide();
  return tab;
}

/** The login key, ctrl+b s, its default. */
function pressTheKey() {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("s");
}

/** The key, then the list open with Firefox's rows. */
async function pressTheKeyForTheList() {
  pressTheKey();
  await TestUtils.waitForCondition(
    () => listOpen() || noticeText() !== "",
    "the list opens, or the key says why not",
  );
  Assert.ok(listOpen(), `the list is open (notice: "${noticeText()}")`);
}

/**
 * The id of the focused element of the top document, or of the frame's document when it has
 * focus, and the two fields' values.
 * @param {MozBrowser} browser
 * @param {boolean} [inFrame]
 */
function pageState(browser, inFrame = false) {
  const top = /** @type {BrowsingContext} */ (browser.browsingContext);
  const bc = inFrame ? top.children[0] : top;
  return SpecialPowers.spawn(bc, [], () => {
    const doc = content.document;
    const value = (/** @type {string} */ id) =>
      /** @type {HTMLInputElement | null} */ (doc.getElementById(id))?.value ?? null;
    return {
      focused: doc.hasFocus() ? (doc.activeElement?.id ?? "") : "",
      user: value("user"),
      pass: value("pass"),
    };
  });
}

/** @param {MozBrowser} browser @param {string} id */
function focusField(browser, id) {
  return SpecialPowers.spawn(browser, [id], (fieldId) =>
    /** @type {HTMLElement} */ (content.document.getElementById(fieldId)).focus(),
  );
}

/** Closes the list if it is open. */
async function closeList() {
  if (!listOpen()) return;
  const hidden = BrowserTestUtils.waitForPopupEvent(popup(), "hidden");
  popup().hidePopup();
  await hidden;
}

/**
 * Keeps the process of `bc` busy for `ms`, from before the next message Vimma sends there, as a
 * heavy page or a busy machine would. SpecialPowers passes each spawn on to its frame's process
 * from the parent's event queue, in order: once a spawn sent after it has come back from `other`,
 * the busy one is on its way to `bc`'s process, ahead of any message sent later.
 * @param {BrowsingContext} bc
 * @param {number} ms
 * @param {BrowsingContext} other  a frame in another process
 * @returns {Promise<{ idle: Promise<number> }>} `idle` resolves once the process is free again
 */
async function busyFrame(bc, ms, other) {
  const idle = SpecialPowers.spawn(bc, [ms], (/** @type {number} */ t) => {
    const end = Date.now() + t;
    let turns = 0;
    while (Date.now() < end) turns++;
    return turns;
  });
  await SpecialPowers.spawn(other, [], () => {});
  return { idle };
}

/** What a task leaves behind. @param {MozTabbrowserTab} tab */
async function done(tab) {
  await closeList();
  if (mode() === "insert") EventUtils.synthesizeKey("KEY_Escape");
  BrowserTestUtils.removeTab(tab);
}

add_setup(async function () {
  await SpecialPowers.pushPrefEnv({
    set: [
      // The test profile turns saving off (testing/profiles/unittest-required/user.js); off,
      // filling on load would fill the form before the key and hide what the key does.
      [SAVE, true],
      [FILL, false],
      // Firefox's password manager handles a form only after a paint that follows the event, and
      // waits for the next paint again for an event that comes after the first paint
      // (LoginManagerChild #handleEventOnceReady): on a static page none may come, and the
      // FormProcessed wait never ended (the macOS job, signon.debug's log). This test pref, which
      // Firefox keeps for its own tests, waits for the document's readiness and visibility only.
      ["signon.testOnlyNotWaitForPaint", true],
    ],
  });
  await saveLogin("https://example.com", "ada", "secret1");
  await saveLogin("https://example.com", "grace", "secret2");
  await saveLogin("https://example.org", "linus", "secret3");
  await saveLogin("http://example.com", "ada", "plain1");
  // A login without a user name, which Firefox's list does not offer in a username field.
  await saveLogin("https://test2.example.com", "", "secret4");
  // Vimma's default keys: the login key is ctrl+b s (keyboard-logins decision 14).
  VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
  registerCleanupFunction(async () => {
    LoginManagerParent.setListenerForTests(null);
    VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
    await Services.logins.removeAllUserFacingLoginsAsync();
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    while (gBrowser.tabs.length > 1) {
      gBrowser.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
    }
  });
});

add_task(async function the_key_focuses_the_username_field_and_opens_the_list() {
  const tab = await openPage(page("https://example.com"));
  const browser = tab.linkedBrowser;
  Assert.equal((await pageState(browser)).focused, "", "no field has focus before the key");
  await pressTheKeyForTheList();
  Assert.equal((await pageState(browser)).focused, "user", "the caret is in the username field");
  await TestUtils.waitForCondition(
    () => popup().selectedIndex === 0,
    "the first login is selected",
  );
  Assert.equal(mode(), "insert", "the tab is in insert mode, as after gi");
  Assert.equal(noticeText(), "", "nothing is said");
  await done(tab);
});

add_task(async function enter_fills_the_selected_login() {
  const tab = await openPage(page("https://example.com"));
  await pressTheKeyForTheList();
  await TestUtils.waitForCondition(
    () => popup().selectedIndex === 0,
    "the first login is selected",
  );
  EventUtils.synthesizeKey("KEY_Enter");
  await TestUtils.waitForCondition(
    async () => (await pageState(tab.linkedBrowser)).pass !== "",
    "Enter alone, without Down, fills the selected login",
  );
  const state = await pageState(tab.linkedBrowser);
  Assert.ok(
    ["ada:secret1", "grace:secret2"].includes(`${state.user}:${state.pass}`),
    "one of the two saved logins is filled",
  );
  await done(tab);
});

add_task(async function nothing_is_filled_before_enter() {
  const tab = await openPage(page("https://example.com"));
  await pressTheKeyForTheList();
  await TestUtils.waitForCondition(
    () => popup().selectedIndex === 0,
    "the first login is selected",
  );
  const state = await pageState(tab.linkedBrowser);
  Assert.deepEqual([state.user, state.pass], ["", ""], "the form is empty while the list is open");
  await done(tab);
});

add_task(async function the_suggestion_keys_move_in_the_login_list() {
  const tab = await openPage(page("https://example.com"));
  await pressTheKeyForTheList();
  await TestUtils.waitForCondition(
    () => popup().selectedIndex === 0,
    "the first login is selected",
  );
  EventUtils.synthesizeKey("n", { ctrlKey: true });
  await TestUtils.waitForCondition(() => popup().selectedIndex === 1, "ctrl+n moves down");
  EventUtils.synthesizeKey("p", { ctrlKey: true });
  await TestUtils.waitForCondition(() => popup().selectedIndex === 0, "ctrl+p moves up");
  await done(tab);
});

add_task(async function from_a_search_field_it_moves_to_the_login_field() {
  const tab = await openPage(page("https://example.com"));
  const browser = tab.linkedBrowser;
  // gi takes the first text field, the search field.
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("i");
  await TestUtils.waitForCondition(() => mode() === "insert", "insert mode in the search field");
  Assert.equal(
    (await pageState(browser)).focused,
    "search",
    "gi put the caret in the search field",
  );
  await pressTheKeyForTheList();
  Assert.equal((await pageState(browser)).focused, "user", "the caret moved to the username field");
  await done(tab);
});

add_task(async function a_password_only_form_gets_the_list() {
  const tab = await openPage(page("https://example.com", "password"));
  await pressTheKeyForTheList();
  Assert.equal((await pageState(tab.linkedBrowser)).focused, "pass", "the password field");
  await TestUtils.waitForCondition(
    () => popup().selectedIndex === 0,
    "the first login is selected",
  );
  Assert.equal(mode(), "insert", "insert mode");
  await done(tab);
});

add_task(async function the_field_in_a_cross_origin_frame_is_found() {
  const tab = await openPage(page("https://example.com", "frame"), "example.org");
  const browser = tab.linkedBrowser;
  await pressTheKeyForTheList();
  Assert.equal((await pageState(browser, true)).focused, "user", "the frame's username field");
  await TestUtils.waitForCondition(
    () => popup().selectedIndex === 0,
    "the first login is selected",
  );
  EventUtils.synthesizeKey("KEY_Enter");
  await TestUtils.waitForCondition(
    async () => (await pageState(browser, true)).pass === "secret3",
    "the frame's own saved login fills",
  );
  await done(tab);
});

add_task(async function a_frame_that_answers_late_is_waited_for() {
  // The frame's process is busy when the key asks it, as on a slow machine: its answer comes
  // later than hint collection's time for a frame, and its field is still the one the key finds.
  const tab = await openPage(page("https://example.com", "frame"), "example.org");
  const browser = tab.linkedBrowser;
  const top = /** @type {BrowsingContext} */ (browser.browsingContext);
  const { idle } = await busyFrame(top.children[0], LATE_MS, top);
  await pressTheKeyForTheList();
  Assert.equal((await pageState(browser, true)).focused, "user", "the frame's username field");
  await idle;
  await done(tab);
});

add_task(async function the_first_frame_in_order_wins_over_one_that_answers_sooner() {
  // Behaviour 3's order, not the order of the answers: the first frame with a field wins, also
  // when it answers late and a frame after it, in the page's own process, answers first.
  const tab = await openPage(page("https://example.com", "two"), "example.org");
  const browser = tab.linkedBrowser;
  const top = /** @type {BrowsingContext} */ (browser.browsingContext);
  const { idle } = await busyFrame(top.children[0], LATE_MS, top);
  await pressTheKeyForTheList();
  Assert.equal((await pageState(browser, true)).focused, "user", "the first frame's field");
  await idle;
  await done(tab);
});

add_task(async function a_late_frame_after_the_field_does_not_hold_the_key() {
  // The page's own field comes first in the key's order, so the key does not wait for a frame
  // after it, here one that does not answer within the key's whole wait.
  const tab = await openPage(page("https://example.com", "both"));
  const browser = tab.linkedBrowser;
  const top = /** @type {BrowsingContext} */ (browser.browsingContext);
  const { idle } = await busyFrame(top.children[0], LOGIN_FRAME_WAIT_MS + LATE_MS, top);
  const start = ChromeUtils.now();
  await pressTheKeyForTheList();
  Assert.less(ChromeUtils.now() - start, LOGIN_FRAME_WAIT_MS, "the list opened without the frame");
  Assert.equal((await pageState(browser)).focused, "user", "the page's username field");
  await idle;
  await done(tab);
});

add_task(async function an_insecure_page_selects_no_row() {
  // A form that posts over http:, the case Firefox's own test of the row uses: the test server's
  // http: pages are loaded over https: (HTTPS-First), which leaves the row out.
  const tab = await openPage(page("https://example.com", "insecure"));
  await pressTheKeyForTheList();
  Assert.equal((await pageState(tab.linkedBrowser)).focused, "user", "the username field");
  Assert.equal(
    popup().view?.getStyleAt(0),
    "insecureWarning",
    "Firefox's list starts with the not-secure row",
  );
  // A round trip to the content process: a selection the key made would be in by then.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {});
  Assert.equal(popup().selectedIndex, -1, "no row is selected");
  await done(tab);
});

add_task(async function a_list_without_a_login_selects_no_row() {
  // The count finds a login, but Firefox's list for a username field leaves out one without a
  // user name and shows its footer only: Enter must not open the password manager. Without the
  // other hosts of the site, test2.example.com's list has only that login.
  await SpecialPowers.pushPrefEnv({ set: [["signon.includeOtherSubdomainsInLookup", false]] });
  const tab = await openPage(page("https://test2.example.com"));
  await pressTheKeyForTheList();
  Assert.equal((await pageState(tab.linkedBrowser)).focused, "user", "the username field");
  Assert.equal(popup().view?.getStyleAt(0), "loginsFooter", "the list shows its footer only");
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {});
  Assert.equal(popup().selectedIndex, -1, "no row is selected");
  await done(tab);
  await SpecialPowers.popPrefEnv();
});

add_task(async function no_login_field_says_so_and_keeps_the_mode() {
  const tab = await openPage(page("https://example.com", "none"), null);
  const browser = tab.linkedBrowser;
  // gi takes the first text field, the search field.
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("i");
  await TestUtils.waitForCondition(() => mode() === "insert", "insert mode in the search field");
  Assert.equal(
    (await pageState(browser)).focused,
    "search",
    "gi put the caret in the search field",
  );
  pressTheKey();
  await TestUtils.waitForCondition(() => noticeText() === NO_FIELD, "says there is no login field");
  Assert.equal((await pageState(browser)).focused, "search", "focus stays in the search field");
  Assert.equal(mode(), "insert", "and the mode as it was");
  EventUtils.synthesizeKey("KEY_Escape");
  await TestUtils.waitForCondition(() => mode() === "normal", "Esc leaves insert mode");
  hostState().notice.hide();
  pressTheKey();
  await TestUtils.waitForCondition(() => noticeText() === NO_FIELD, "and from normal mode");
  Assert.equal(mode(), "normal", "which stays normal");
  await done(tab);
});

add_task(async function no_saved_login_says_so() {
  const tab = await openPage(page("https://example.net"));
  pressTheKey();
  await TestUtils.waitForCondition(
    () => noticeText() === "no saved login for example.net",
    "says there is no saved login for the host",
  );
  Assert.equal((await pageState(tab.linkedBrowser)).focused, "", "no field took focus");
  Assert.equal(mode(), "normal", "the mode is as it was");
  Assert.ok(!listOpen(), "no list opened");
  await done(tab);
});

add_task(async function a_login_saved_for_the_parent_domain_counts() {
  // Firefox's list offers example.com's logins on test1.example.com
  // (signon.includeOtherSubdomainsInLookup), so the key opens it there (#1964).
  const tab = await openPage(page("https://test1.example.com"));
  await pressTheKeyForTheList();
  Assert.equal((await pageState(tab.linkedBrowser)).focused, "user", "the username field");
  await TestUtils.waitForCondition(
    () => popup().selectedIndex === 0,
    "the first login is selected",
  );
  await done(tab);
});

add_task(async function after_esc_the_key_puts_typing_in_the_field() {
  // Esc holds the tab in normal mode against the page's own focus (security K4); the key is the
  // user's own action, so it ends the hold, as i does.
  const tab = await openPage(page("https://example.com"));
  const browser = tab.linkedBrowser;
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("i");
  await TestUtils.waitForCondition(() => mode() === "insert", "gi enters insert");
  EventUtils.synthesizeKey("KEY_Escape");
  await TestUtils.waitForCondition(() => mode() === "normal", "Esc returns to normal");
  // The hold is on: the page's own focus on a field leaves the tab in normal mode.
  await focusField(browser, "search");
  await SpecialPowers.spawn(browser, [], () => {});
  Assert.equal(mode(), "normal", "the page's focus does not end the hold");
  await pressTheKeyForTheList();
  await closeList();
  Assert.equal(mode(), "insert", "the key put the tab in insert mode");
  EventUtils.sendString("x");
  await TestUtils.waitForCondition(
    async () => (await pageState(browser)).user === "x",
    "typing reaches the username field",
  );
  await done(tab);
});

add_task(async function after_the_key_the_page_moving_focus_off_the_field_keeps_insert() {
  // The key's focus on the login field is the user's insert, as gi's is (security K2): the page
  // moving focus away does not turn the user's next keys into Vimma commands.
  const tab = await openPage(page("https://example.com"));
  const browser = tab.linkedBrowser;
  await pressTheKeyForTheList();
  await closeList();
  Assert.equal(mode(), "insert", "the key put the tab in insert mode");
  await SpecialPowers.spawn(browser, [], () => {
    /** @type {HTMLElement} */ (content.document.activeElement).blur();
  });
  await TestUtils.waitForCondition(
    async () => (await pageState(browser)).focused === "",
    "the page took focus off the field",
  );
  Assert.equal(mode(), "insert", "the tab is still in insert");
  EventUtils.synthesizeKey("KEY_Escape");
  await TestUtils.waitForCondition(() => mode() === "normal", "Esc ends it");
  await done(tab);
});

/**
 * Watches the Vimma actor's queries to the top frame of `browser` until `stop()`: `sent` holds,
 * by message name, the last such query's answer (null when it failed).
 * @param {MozBrowser} browser
 */
function watchQueries(browser) {
  const bc = /** @type {CanonicalBrowsingContext} */ (browser.browsingContext);
  const wg = /** @type {WindowGlobalParent} */ (bc.currentWindowGlobal);
  const actor = wg.getActor("Vimma");
  /** @type {Map<string, Promise<unknown>>} */
  const sent = new Map();
  const send = actor.sendQuery;
  actor.sendQuery = function (/** @type {string} */ name, /** @type {unknown} */ data) {
    const answer = send.call(this, name, data);
    sent.set(
      name,
      answer.catch(() => null),
    );
    return answer;
  };
  return {
    sent,
    stop: () => {
      // The actor's own sendQuery again, from its prototype.
      delete (/** @type {{ sendQuery?: unknown }} */ (actor).sendQuery);
    },
  };
}

/**
 * Presses `keys` in one go, the login key among them, and resolves once that key has done all
 * it does in `browser`: asked the page for its login field, counted the logins, and focused the
 * field or stopped; and once what the host sent after its answer has reached the page.
 * @param {MozBrowser} browser
 * @param {() => void} keys
 */
async function sendTogether(browser, keys) {
  const queries = watchQueries(browser);
  try {
    keys();
    await TestUtils.waitForCondition(
      () => queries.sent.has("Vimma:LoginField"),
      "the key asks the page for its login field",
    );
    await queries.sent.get("Vimma:LoginField");
    // The key counts the site's logins next, then asks the field to open its list. The storage
    // answers in order, so a count asked now answers after the key's, and a tick later the key
    // has sent its next query, or stopped.
    await Services.logins.countLoginsAsync("https://example.com", "", "");
    await TestUtils.waitForTick();
    const open = queries.sent.get("Vimma:LoginOpen");
    if (open) {
      await open;
      await TestUtils.waitForTick();
    }
  } finally {
    queries.stop();
  }
  await SpecialPowers.spawn(browser, [], () => {});
  await SpecialPowers.spawn(browser, [], () => {});
}

// insert-focus behaviour 11 (#2060): keys sent together keep their order. The login key enters
// insert only once its field has focus, after the page answered, so an Esc pressed right after
// it came before that answer: the Esc, the last key, wins.
add_task(async function the_key_and_esc_sent_together_end_in_normal() {
  const tab = await openPage(page("https://example.com"));
  const browser = tab.linkedBrowser;
  await sendTogether(browser, () => {
    EventUtils.synthesizeKey("g");
    EventUtils.synthesizeKey("l");
    EventUtils.synthesizeKey("KEY_Escape");
  });
  Assert.equal(mode(), "normal", "Esc, the last key, leaves the tab in normal mode");
  Assert.equal((await pageState(browser)).focused, "", "no field has focus");
  Assert.ok(!listOpen(), "Firefox's list is not open");
  await done(tab);
});

add_task(async function the_key_and_esc_sent_together_from_insert_end_in_normal() {
  const tab = await openPage(page("https://example.com"));
  const browser = tab.linkedBrowser;
  await focusField(browser, "pass");
  await TestUtils.waitForCondition(() => mode() === "insert", "insert mode in the password field");
  await sendTogether(browser, () => {
    pressTheKey();
    EventUtils.synthesizeKey("KEY_Escape");
  });
  await TestUtils.waitForCondition(
    async () => (await pageState(browser)).focused === "",
    "Esc's blur reached the page",
  );
  Assert.equal(mode(), "normal", "Esc, the last key, leaves the tab in normal mode");
  Assert.ok(!listOpen(), "Firefox's list is not open");
  await done(tab);
});

add_task(async function esc_and_the_key_sent_together_end_in_insert() {
  // The other order: the key, pressed last, wins over the Esc's blur.
  const tab = await openPage(page("https://example.com"));
  const browser = tab.linkedBrowser;
  await sendTogether(browser, () => {
    EventUtils.synthesizeKey("KEY_Escape");
    EventUtils.synthesizeKey("g");
    EventUtils.synthesizeKey("l");
  });
  await TestUtils.waitForCondition(() => listOpen(), "Firefox's list opens");
  Assert.equal(mode(), "insert", "the key, the last one, puts the tab in insert mode");
  Assert.equal((await pageState(browser)).focused, "user", "the username field has focus");
  await closeList();
  EventUtils.sendString("x");
  await TestUtils.waitForCondition(
    async () => (await pageState(browser)).user === "x",
    "typing reaches the username field",
  );
  await done(tab);
});

add_task(async function save_false_says_saved_logins_are_off() {
  const tab = await openPage(page("https://example.com"));
  await SpecialPowers.pushPrefEnv({ set: [[SAVE, false]] });
  pressTheKey();
  await TestUtils.waitForCondition(() => noticeText() === SAVED_OFF, "says saved logins are off");
  Assert.equal((await pageState(tab.linkedBrowser)).focused, "", "no field took focus");
  Assert.equal(mode(), "normal", "the mode is as it was");
  await SpecialPowers.popPrefEnv();
  await done(tab);
});

add_task(async function the_key_works_from_insert_mode() {
  const tab = await openPage(page("https://example.com"));
  const browser = tab.linkedBrowser;
  await focusField(browser, "pass");
  await TestUtils.waitForCondition(() => mode() === "insert", "insert mode in the password field");
  await pressTheKeyForTheList();
  Assert.equal(
    (await pageState(browser)).focused,
    "pass",
    "the focused password field is Firefox's login field, so it keeps the caret",
  );
  await TestUtils.waitForCondition(
    () => popup().selectedIndex === 0,
    "the first login is selected",
  );
  Assert.equal(mode(), "insert", "insert mode");
  await done(tab);
});

add_task(async function the_key_works_in_the_agent_workspace() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const agent = /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
  const ww = /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));
  const main = /** @type {string} */ (
    ww.model.workspaces.find((/** @type {WorkspaceState} */ w) => w.name === "main")?.id
  );
  const url = page("https://example.com");
  const processed = formProcessed("example.com");
  const tab = gBrowser.addTab(url, {
    userContextId: agent.userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  ww.switchTo({ id: agent.id });
  await TestUtils.waitForCondition(() => gBrowser.selectedTab === tab, "the agent tab is in front");
  // Firefox's password manager looks at a background tab's forms once it is shown.
  await processed;
  await focusContent(tab.linkedBrowser);
  await TestUtils.waitForCondition(() => mode() === "normal", "normal mode");
  await pressTheKeyForTheList();
  Assert.equal((await pageState(tab.linkedBrowser)).focused, "user", "the username field");
  await TestUtils.waitForCondition(
    () => popup().selectedIndex === 0,
    "the first login is selected",
  );
  await closeList();
  EventUtils.synthesizeKey("KEY_Escape");
  ww.switchTo({ id: main });
  BrowserTestUtils.removeTab(tab);
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, false);
  await VimmaControl.settled();
});

add_task(async function counting_the_logins_asks_for_no_primary_password() {
  // Decision 3: the key counts in the parent before Firefox's list opens, and the count must not
  // ask for a primary password that has not been entered (the list itself asks, as Firefox's
  // own does). On a site with no saved login the key answers from the count alone.
  const tab = await openPage(page("https://example.net"));
  await LoginTestUtils.primaryPassword.enable();
  /** @type {string[]} */
  const asked = [];
  const observe = (/** @type {nsISupports} */ _s, /** @type {string} */ topic) => asked.push(topic);
  Services.obs.addObserver(observe, "common-dialog-loaded");
  Services.obs.addObserver(observe, "tabmodal-dialog-loaded");
  try {
    Assert.ok(!Services.logins.isLoggedIn, "the primary password has not been entered");
    pressTheKey();
    await TestUtils.waitForCondition(
      () => noticeText() === "no saved login for example.net",
      "the key counts and says there is none",
    );
    Assert.ok(!Services.logins.isLoggedIn, "still not entered");
    Assert.deepEqual(asked, [], "no prompt was shown");
  } finally {
    Services.obs.removeObserver(observe, "common-dialog-loaded");
    Services.obs.removeObserver(observe, "tabmodal-dialog-loaded");
    await LoginTestUtils.primaryPassword.disable();
  }
  await done(tab);
});

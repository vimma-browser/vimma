/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviour 20, decisions 8 and 20. Without an agent, the user
// opens a seen list's view in `:api`, `p` there opens a picker of its operations, `space` marks
// one, `r` labels a seen write a read (and `r` again takes the label off), and Enter keeps the
// marked ones with a purpose the user types, writing `read_ops` for the labels; no question
// follows. A kept relabelled operation then runs as a read. No key renames an id. Decision 61:
// `p` in a kept recorded service's view opens the same picker with its operations marked, and
// Enter there keeps the marks at once. Decision 64: `j` and `k` move, `r` says what the label
// does and asks for a second `r` on a write that does not read as a search, and an empty purpose
// keeps with the site and the day it was recorded.

"use strict";

/* global focusContent -- from head.js */
/* global Client -- from head_vimma_control.js */
/* global apisFolder -- from head_vimma_apis.js */
/* global SHOP_ORIGIN, installShop, shopLog, shopAgentContainer, signInShop, shopDescription,
   seedShopSeen, withShopRecording, addShopTask, openShop, shopCall, startShopRecording,
   untilShopStopped -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);
const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);

const PURPOSE = "weekly groceries";
const LABELLED = "no question (your choice) · POST";
/** A search the shop's page sends as a POST: a write until the user labels it a read. */
const SEARCH = "post-api-search";
const BASKET = "post-api-basket-items";
const DELETE = "delete-api-basket-items-p1";
const READ = "get-api-basket";
/** Each as the picker's rows and notices name it (decision 70). @type {Record<string, string>} */
const ROUTE = {
  [SEARCH]: "POST /api/search",
  [BASKET]: "POST /api/basket/items",
  [DELETE]: "DELETE /api/basket/items/{p1}",
  [READ]: "GET /api/basket",
};
const LIST_ID = "vimma-api-list";

/** The session-only denies a recorded call leaves on the shop's origin (spec behaviour 23). */
function clearDenies() {
  for (const p of Services.perms.all) {
    if (
      ["loopback-network", "local-network"].includes(p.type) &&
      p.principal.originNoSuffix === SHOP_ORIGIN
    ) {
      Services.perms.removePermission(p);
    }
  }
}
registerCleanupFunction(clearDenies);

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);
const noticeText = () => document.getElementById("vimma-notice")?.textContent ?? "";
const setNotice = (/** @type {string} */ text) => {
  const el = document.getElementById("vimma-notice");
  if (el) el.textContent = text;
};
/** The prompt line's text while it is shown, else "". */
const promptText = () => {
  const el = document.getElementById("vimma-rename");
  return el && !el.hidden ? (el.textContent ?? "") : "";
};
const promptInput = () =>
  /** @type {HTMLInputElement | null} */ (document.getElementById("vimma-rename-input"));
const list = () => /** @type {HTMLDialogElement | null} */ (document.getElementById(LIST_ID));
const shown = (/** @type {Element | null | undefined} */ el) =>
  !!el && !(/** @type {HTMLElement} */ (el).hidden);
const view = () => list()?.querySelector(".vimma-api-view");
const pickList = () => list()?.querySelector(".vimma-api-pick");
const heading = () => list()?.querySelector("h1")?.textContent ?? "";
const hint = () => list()?.querySelector(".vimma-picker-hint")?.textContent ?? "";

/**
 * The picker's rows as drawn: the id, the text (its method and path), what it is, whether it is
 * marked and selected, and the selected row's detail.
 */
function pickRows() {
  return [...(pickList()?.querySelectorAll('[role="option"]') ?? [])].map((li) => ({
    id: /** @type {HTMLElement} */ (li).dataset.id ?? "",
    text: li.querySelector(".vimma-picker-title")?.textContent ?? "",
    kind: li.querySelector(".vimma-picker-host")?.textContent ?? "",
    marked: li.getAttribute("aria-checked") === "true",
    selected: li.getAttribute("aria-selected") === "true",
    detail: li.querySelector(".vimma-api-pick-detail")?.textContent ?? null,
  }));
}
/** @param {string} id */
const pickRow = (id) => pickRows().find((r) => r.id === id);

/** The shop's seen list, with a search its page sends as a POST, sorted by id as a recording. */
function seenShop() {
  const d = shopDescription();
  const get = /** @type {ShopRecordedOperation} */ (
    d.operations.find((o) => o.id === "get-api-search")
  );
  d.operations.push({
    ...get,
    id: SEARCH,
    method: "POST",
    read: false,
    query: [],
    body: { type: "json", fields: { first: "number", q: "string" } },
  });
  d.operations.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return d;
}

/**
 * `:line` Enter in the selected page, in normal mode.
 * @param {string} line
 */
async function runCommand(line) {
  const browser = gBrowser.selectedBrowser;
  await until(() => !browser.webProgress?.isLoadingDocument, "the selected page has loaded");
  await focusContent(browser);
  const el = document.getElementById("vimma-notice");
  if (el) el.textContent = "";
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString(line);
  EventUtils.synthesizeKey("KEY_Enter");
}

/**
 * `:api`, the shop's row, Enter for its view, then `p` for the picker; or `p` on the row itself.
 * @param {{ kept?: boolean, fromRow?: boolean }} [options]  `kept`: the shop is a kept service
 *   (decision 63); `fromRow`: `p` on the list's row (decision 70)
 */
async function openPicker({ kept = false, fromRow = false } = {}) {
  await runCommand("api");
  await until(() => list()?.open && list()?.textContent?.includes("shop"), ":api lists shop");
  const rows = () => [...(list()?.querySelectorAll('[role="option"]') ?? [])];
  for (let i = 0; i < rows().length; i++) {
    const selected = rows().find((r) => r.getAttribute("aria-selected") === "true");
    if (selected?.querySelector(".vimma-picker-title")?.textContent === "shop") break;
    EventUtils.synthesizeKey("j");
  }
  if (fromRow) {
    Assert.stringContains(hint(), "p pick", "the row's hint names p");
    EventUtils.synthesizeKey("p");
    await until(() => shown(pickList()), "p on the row opens the picker");
    return;
  }
  EventUtils.synthesizeKey("KEY_Enter");
  await until(() => shown(view()), "Enter shows the seen list's view");
  const lines = [...(view()?.querySelectorAll("li") ?? [])].map((li) => li.textContent ?? "");
  if (!kept) {
    Assert.stringContains(
      String(lines.at(-1)),
      "p picks the operations to keep here",
      "the view says how",
    );
  }
  Assert.stringContains(hint(), "p pick");
  EventUtils.synthesizeKey("p");
  await until(() => shown(pickList()), "p opens the picker");
}

/** Moves the picker's selection to the row of `id`. @param {string} id */
async function selectPick(id) {
  const rows = pickRows();
  const at = rows.findIndex((r) => r.id === id);
  Assert.greater(at, -1, `the picker lists ${id}`);
  const from = rows.findIndex((r) => r.selected);
  const key = at > from ? "KEY_ArrowDown" : "KEY_ArrowUp";
  for (let i = 0; i < Math.abs(at - from); i++) EventUtils.synthesizeKey(key);
  await until(() => pickRow(id)?.selected, `${id} is selected`);
}

/** An agent connection after its hello, with a grant made on a find answered `a`. */
async function grantedAgent() {
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name: "shop-agent" } });
  const id = c.request("agent-api-find", {});
  await until(() => AgentGate.waiting.length > 0, "the find asks");
  AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
    kind: "grant",
    minutes: null,
  });
  await c.response(id);
  return c;
}

/**
 * The shop's seen list seeded with the search sent as a POST, the shop installed, recorded APIs
 * and MCP on, for `task`.
 * @param {(paths: { toml: string, json: string }) => Promise<void>} task
 */
async function withSeenShop(task) {
  await withShopRecording("", async ({ dir }) => {
    await installShop();
    seedShopSeen("shop", seenShop());
    const folder = apisFolder(dir);
    try {
      await task({
        toml: PathUtils.join(folder, "shop.toml"),
        json: PathUtils.join(folder, "shop.recorded.json"),
      });
    } finally {
      // Esc leaves the picker for the view, the view for the list, then closes the list.
      for (let i = 0; i < 3 && list()?.open; i++) {
        EventUtils.synthesizeKey("KEY_Escape");
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      await until(() => !list()?.open, "the list is closed");
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
      clearDenies();
    }
  });
}

// Behaviour 20, decision 20: `r` labels a seen write a read and marks it, `r` again takes the
// label off; a DELETE, a read and an operation Vimma cannot send say why they take no label. The
// selected row shows its method, path template and field names.
addShopTask(async function r_labels_a_seen_write_a_read_and_r_again_takes_it_off() {
  await withSeenShop(async () => {
    await openPicker();
    Assert.equal(heading(), "Pick from shop on example.com · 0 of 10 marked");
    Assert.equal(
      hint(),
      "j/k move · space mark · r no question for a search · Enter keep · Esc back",
    );
    Assert.deepEqual(
      pickRows().map((r) => r.id),
      seenShop().operations.map((o) => o.id),
      "every seen operation, by id",
    );
    await selectPick(SEARCH);
    Assert.equal(pickRow(SEARCH)?.kind, "write");
    // Decision 70: the row names it by method and path; its id ends the detail.
    Assert.equal(pickRow(SEARCH)?.text, "POST /api/search");
    Assert.equal(
      pickRow(SEARCH)?.detail,
      `POST example.com/api/search · body first, q · id ${SEARCH}`,
    );
    EventUtils.synthesizeKey("r");
    await until(() => pickRow(SEARCH)?.kind === LABELLED, "r labels it a read");
    Assert.equal(
      noticeText(),
      `${ROUTE[SEARCH]} will run without a question: only for a request that reads, such as a ` +
        "search. r again undoes it",
    );
    Assert.ok(pickRow(SEARCH)?.marked, "and marks it");
    Assert.equal(heading(), "Pick from shop on example.com · 1 of 10 marked");
    EventUtils.synthesizeKey("r");
    await until(() => pickRow(SEARCH)?.kind === "write", "r again takes the label off");
    Assert.equal(noticeText(), `${ROUTE[SEARCH]} asks before each call again`);
    Assert.ok(pickRow(SEARCH)?.marked, "the mark stays");

    // A write that does not read as a search takes a second r: the first says what it risks.
    // A held r is one press, so it never stands in for the second.
    await selectPick(BASKET);
    EventUtils.synthesizeKey("r", { repeat: 5 });
    await until(() => noticeText().includes("does not look like a search"), "r on the basket");
    for (let i = 0; i < 5; i++) await new Promise((r) => requestAnimationFrame(r));
    Assert.equal(
      noticeText(),
      `${ROUTE[BASKET]} does not look like a search: if it changes something, such as a basket, ` +
        "it would change it without a question. r again to label it anyway",
    );
    Assert.equal(pickRow(BASKET)?.kind, "write", "a held r labels nothing");
    Assert.ok(!pickRow(BASKET)?.marked, "nor marks");
    // Enter, then Esc on the purpose prompt, drops the pending r: the next r warns again.
    await selectPick(READ);
    EventUtils.synthesizeKey(" ");
    await selectPick(BASKET);
    EventUtils.synthesizeKey("r");
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => promptText().includes("keep shop"), "Enter asks for the purpose");
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => shown(pickList()), "Esc goes back to the picker");
    setNotice("");
    EventUtils.synthesizeKey("r");
    await until(() => noticeText().includes("does not look like a search"), "r warns again");
    Assert.equal(pickRow(BASKET)?.kind, "write", "the r before the prompt does not count");
    EventUtils.synthesizeKey("r");
    await until(() => pickRow(BASKET)?.kind === LABELLED, "r again labels it");
    EventUtils.synthesizeKey("r");
    await until(() => pickRow(BASKET)?.kind === "write", "and r once more takes it off");

    // j and k move, as in the list and the view.
    const at = pickRows().findIndex((r) => r.selected);
    EventUtils.synthesizeKey("j");
    await until(() => pickRows()[at + 1]?.selected, "j moves down");
    EventUtils.synthesizeKey("k");
    await until(() => pickRows()[at]?.selected, "k moves up");
    Assert.equal(promptText(), "", "k does not keep");

    await selectPick(DELETE);
    EventUtils.synthesizeKey("r");
    await until(() => noticeText().includes(ROUTE[DELETE]), "r on a DELETE says why");
    Assert.equal(
      noticeText(),
      `${ROUTE[DELETE]}: a DELETE stays a write: its method says it changes something`,
    );
    Assert.equal(pickRow(DELETE)?.kind, "write");
    Assert.ok(!pickRow(DELETE)?.marked);

    await selectPick(READ);
    EventUtils.synthesizeKey("r");
    await until(() => noticeText().includes(ROUTE[READ]), "r on a read says so");
    Assert.equal(noticeText(), `${ROUTE[READ]}: it is a read already`);

    // Esc goes back to the view, and Esc again to the list.
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => shown(view()) && !shown(pickList()), "Esc goes back to the view");
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !shown(view()), "Esc again goes back to the list");
  });
});

// Decision 70: a seen list's row leads with its step and its hint names only the keys that act
// on it; `p` on the row opens the picker at once, and Esc there shows the seen list's view.
addShopTask(async function p_on_a_seen_list_row_opens_the_picker_from_the_list() {
  await withSeenShop(async () => {
    await runCommand("api");
    await until(() => list()?.open && list()?.textContent?.includes("shop"), ":api lists shop");
    const selected = () => list()?.querySelector('[role="listbox"] [aria-selected="true"]');
    for (
      let i = 0;
      i < 5 && selected()?.querySelector(".vimma-picker-title")?.textContent !== "shop";
      i++
    ) {
      EventUtils.synthesizeKey("j");
    }
    const detail = selected()?.querySelector(".vimma-picker-host")?.textContent ?? "";
    Assert.ok(
      detail.startsWith("p picks the operations to keep, or an agent proposes them · "),
      `the row leads with the step: ${detail}`,
    );
    Assert.equal(
      hint(),
      "Enter view · p pick operations · l log · y name · d forget · j/k move · / search · Esc close",
      "the hint names only the keys that act on a seen list",
    );
    // The step is on screen at the window's width: the row's text is not cut before it ends.
    const cell = /** @type {HTMLElement} */ (selected()?.querySelector(".vimma-picker-host"));
    const range = document.createRange();
    range.setStart(/** @type {Node} */ (cell.firstChild), 0);
    range.setEnd(/** @type {Node} */ (cell.firstChild), "p picks the operations to keep".length);
    Assert.lessOrEqual(
      range.getBoundingClientRect().right,
      cell.getBoundingClientRect().right + 0.5,
      "the step is inside the row's cell",
    );
    // While a search is typed, p is a letter of the query.
    EventUtils.synthesizeKey("/");
    EventUtils.synthesizeKey("p");
    await until(
      () => list()?.querySelector(".vimma-picker-query")?.textContent === "/p",
      "p goes into the search",
    );
    Assert.ok(!shown(pickList()), "and opens no picker");
    EventUtils.synthesizeKey("KEY_Backspace");
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !shown(list()?.querySelector(".vimma-picker-query")), "the search ends");
    EventUtils.synthesizeKey("p");
    await until(() => shown(pickList()), "p on the row opens the picker");
    Assert.equal(heading(), "Pick from shop on example.com · 0 of 10 marked");
    Assert.equal(pickRow(SEARCH)?.text, "POST /api/search", "a row names its method and path");
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => shown(view()), "Esc shows the seen list's view");
    Assert.equal(
      hint(),
      "p pick operations · l log · y name · j/k scroll · Esc or q back to the list",
      "the view's hint names only the keys that act there",
    );
  });
});

// Behaviour 20, decision 8: Enter keeps the marked ones with the purpose the user types, and asks
// nothing more; the files say `read_ops` for the label and `write = false` when every kept write
// is labelled a read, with no `proposed` line. The relabelled search then runs as a read: under a
// grant no question, although `write` is off.
addShopTask(async function enter_keeps_the_marked_and_a_relabelled_operation_runs_as_a_read() {
  await withSeenShop(async ({ toml, json }) => {
    await openPicker();
    await selectPick(READ);
    EventUtils.synthesizeKey(" ");
    await selectPick(SEARCH);
    EventUtils.synthesizeKey("r");
    await until(() => pickRow(SEARCH)?.marked, "the search is marked");
    const asked = AgentGate.waiting.length;
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => promptText().includes("keep shop"), "Enter asks for the purpose");
    Assert.ok(!list()?.open, "the picker made way for the prompt");
    Assert.stringContains(promptText(), "keep shop (2 reads) for:");
    // Esc on the prompt goes back to the picker, with its marks.
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => shown(pickList()), "Esc goes back to the picker");
    Assert.ok(pickRow(READ)?.marked && pickRow(SEARCH)?.marked, "with its marks");
    Assert.equal(pickRow(SEARCH)?.kind, LABELLED);
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => promptText().includes("keep shop"), "Enter asks for the purpose again");
    EventUtils.sendString(PURPOSE);
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => noticeText().startsWith("kept shop"), "Enter keeps");
    Assert.equal(noticeText(), "kept shop: 2 reads");
    Assert.equal(AgentGate.waiting.length, asked, "no question follows");

    Assert.equal(
      await IOUtils.readUTF8(toml),
      `source = "recorded"\nsite = "example.com"\npurpose = "${PURPOSE}"\n` +
        `only = ["${READ}", "${SEARCH}"]\nread_ops = ["${SEARCH}"]\nwrite = false\n`,
    );
    for (const path of [toml, json]) {
      Assert.equal(((await IOUtils.stat(path)).permissions & 0o777).toString(8), "600", path);
    }
    const kept = JSON.parse(await IOUtils.readUTF8(json));
    Assert.deepEqual(
      kept.operations.map((/** @type {{ id: string }} */ o) => o.id),
      seenShop().operations.map((o) => o.id),
      "the description is the seen list, every id as it was recorded",
    );
    Assert.equal(ApiHost.service("shop")?.write, false);
    Assert.deepEqual(ApiHost.service("shop")?.readOps, [SEARCH]);

    await signInShop(shopAgentContainer(), "ann");
    const c = await grantedAgent();
    const before = AgentGate.waiting.length;
    const r = await c.call("agent-api-call", {
      service: "shop",
      operation: SEARCH,
      body: { q: "oat", first: 2 },
    });
    Assert.equal(AgentGate.waiting.length, before, "a read asks nothing under a grant");
    Assert.ok(!String(r.error?.message ?? "").includes("write"), "not refused as a write");
    const sent = (await shopLog()).filter((e) => e.path === "/api/search");
    Assert.equal(sent.length, 1, "the search was sent");
    Assert.equal(sent[0]?.method, "POST");
    Assert.equal(sent[0]?.user, "ann", "with the agent workspace's sign-in");
    Assert.deepEqual(JSON.parse(sent[0]?.body ?? "{}"), { q: "oat", first: 2 });
    c.close();
  });
});

// Decision 61: `p` in a kept recorded service's view opens the picker with its operations marked;
// `k` keeps the marks at once, with no purpose prompt and no question, and with the first keep's
// rule for `write`: a write marked anew turns writes on, and dropping every write turns them off.
// The purpose and every other line stay.
addShopTask(async function p_on_a_kept_service_adds_and_drops_operations() {
  await withSeenShop(async ({ toml }) => {
    await openPicker();
    await selectPick(READ);
    EventUtils.synthesizeKey(" ");
    await until(() => pickRow(READ)?.marked, "marked");
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => promptText().includes("keep shop"), "Enter asks for the purpose");
    EventUtils.sendString(PURPOSE);
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => noticeText() === "kept shop: 1 read", "the first keep");
    const head = `source = "recorded"\nsite = "example.com"\npurpose = "${PURPOSE}"\n`;

    await openPicker({ kept: true, fromRow: true });
    Assert.equal(heading(), "Pick from shop on example.com · 1 of 10 kept");
    Assert.ok(pickRow(READ)?.marked, "the kept operation is marked");
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => noticeText().startsWith("nothing changed"), "Enter with nothing changed");
    Assert.ok(shown(pickList()), "the picker stays");

    const asked = AgentGate.waiting.length;
    await selectPick(BASKET);
    EventUtils.synthesizeKey(" ");
    await until(() => pickRow(BASKET)?.marked, "the basket write is marked");
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => noticeText().startsWith("kept shop: 1 read, 1 write"), "Enter keeps at once");
    Assert.equal(promptText(), "", "no purpose prompt");
    Assert.equal(AgentGate.waiting.length, asked, "no question follows");
    Assert.equal(
      await IOUtils.readUTF8(toml),
      `${head}only = ["${READ}", "${BASKET}"]\nwrite = true\n`,
      "only gains the write, which turns writes on; the purpose stays",
    );
    await until(() => shown(view()), "the view shows again");
    const lines = [...(view()?.querySelectorAll("li") ?? [])].map((li) => li.textContent ?? "");
    Assert.ok(
      lines.some((l) => l.includes(BASKET) && !l.includes("not kept")),
      "the view lists the write as kept",
    );

    EventUtils.synthesizeKey("p");
    await until(() => shown(pickList()), "p opens the picker again");
    await selectPick(BASKET);
    EventUtils.synthesizeKey(" ");
    await until(() => !pickRow(BASKET)?.marked, "the write is unmarked");
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => noticeText() === "kept shop: 1 read", "Enter keeps the read alone");
    Assert.equal(
      await IOUtils.readUTF8(toml),
      `${head}only = ["${READ}"]\nwrite = false\n`,
      "no write is kept, so writes are off",
    );
    Assert.deepEqual(ApiHost.service("shop")?.only, [READ]);
  });
});

// Decision 61, security review: taking a read label off in a kept service's picker marks no
// write anew, so `write` stays off; the label leaves read_ops and the operation asks as a write.
addShopTask(async function taking_a_label_off_leaves_writes_off() {
  await withSeenShop(async ({ toml }) => {
    await openPicker();
    await selectPick(READ);
    EventUtils.synthesizeKey(" ");
    await selectPick(SEARCH);
    EventUtils.synthesizeKey("r");
    await until(() => pickRow(SEARCH)?.marked, "the search is labelled");
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => promptText().includes("keep shop"), "Enter asks for the purpose");
    EventUtils.sendString(PURPOSE);
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => noticeText() === "kept shop: 2 reads", "the first keep");

    await openPicker({ kept: true });
    Assert.equal(pickRow(SEARCH)?.kind, LABELLED);
    await selectPick(SEARCH);
    EventUtils.synthesizeKey("r");
    await until(() => pickRow(SEARCH)?.kind === "write", "r takes the label off");
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => noticeText().startsWith("kept shop: 1 read, 1 write"), "Enter keeps at once");
    const now = await IOUtils.readUTF8(toml);
    Assert.stringContains(now, "write = false", "writes stay off");
    Assert.stringContains(now, "read_ops = []", "the label is gone");
    Assert.equal(ApiHost.service("shop")?.write, false);
  });
});

// Security review: only Esc on the purpose prompt brings the picker back. A close for any other
// reason, such as the user going to another tab, leaves the modal list closed, so that it never
// stands over that tab or over a question that took the line. And Enter held in the picker
// neither keeps with the default purpose nor types into the prompt it opened.
addShopTask(async function only_esc_on_the_purpose_brings_the_picker_back() {
  await withSeenShop(async ({ toml }) => {
    await openPicker();
    await selectPick(READ);
    EventUtils.synthesizeKey(" ");
    await until(() => pickRow(READ)?.marked, "marked");
    EventUtils.synthesizeKey("KEY_Enter", { repeat: 5 });
    await until(() => promptText().includes("keep shop"), "Enter asks for the purpose");
    for (let i = 0; i < 5; i++) await new Promise((r) => requestAnimationFrame(r));
    Assert.ok(promptText().includes("keep shop"), "the held Enter kept nothing");
    Assert.equal(promptInput()?.value, "", "and typed nothing");
    EventUtils.sendString("x");
    Assert.equal(promptInput()?.value, "x", "a key pressed afresh types");

    const tab = BrowserTestUtils.addTab(gBrowser, "about:blank");
    gBrowser.selectedTab = tab;
    await until(() => !promptText(), "going to another tab closes the prompt");
    for (let i = 0; i < 10; i++) await new Promise((r) => requestAnimationFrame(r));
    Assert.ok(!list()?.open, ":api does not open over the other tab");
    BrowserTestUtils.removeTab(tab);
    Assert.equal(await IOUtils.readUTF8(toml).catch(() => null), null, "nothing was kept");
  });
});

// Decision 64: Enter on an empty purpose keeps with the site and the day it was recorded, which
// the prompt's placeholder names; a purpose of nothing but spaces counts as empty.
addShopTask(async function an_empty_purpose_keeps_with_the_site_and_the_day() {
  await withSeenShop(async ({ toml }) => {
    await openPicker();
    await selectPick(READ);
    EventUtils.synthesizeKey(" ");
    await until(() => pickRow(READ)?.marked, "marked");
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => promptText().includes("keep shop"), "Enter asks for the purpose");
    const day = seenShop().recorded;
    const purpose = `example.com, recorded ${day}`;
    Assert.equal(
      promptInput()?.placeholder,
      `what agents may use it for (Enter alone: ${purpose})`,
    );
    EventUtils.sendString("  ");
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => noticeText().startsWith("kept shop"), "Enter keeps");
    Assert.equal(noticeText(), "kept shop: 1 read");
    Assert.stringContains(await IOUtils.readUTF8(toml), `purpose = "${purpose}"\n`);
  });
});

// Behaviour 20: a keep with a write left unlabelled turns writes on, as `k` on a proposal does.
addShopTask(async function a_kept_unlabelled_write_turns_writes_on() {
  await withSeenShop(async ({ toml }) => {
    await openPicker();
    await selectPick(BASKET);
    EventUtils.synthesizeKey(" ");
    await until(() => pickRow(BASKET)?.marked, "the basket's write is marked");
    EventUtils.synthesizeKey("KEY_Enter");
    await until(
      () => promptText().includes("keep shop (1 change, asked each time) for:"),
      "Enter asks for the purpose",
    );
    EventUtils.sendString(PURPOSE);
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => noticeText().startsWith("kept shop"), "Enter keeps");
    Assert.stringContains(noticeText(), "kept shop: 1 write · each write asks");
    const text = await IOUtils.readUTF8(toml);
    Assert.stringContains(text, "write = true\n");
    Assert.ok(!text.includes("read_ops") && !text.includes("proposed"), text);
  });
});

// Behaviour 20: an operation's id cannot be renamed. No key in the picker changes a row's id or
// opens anything that takes text other than Enter's purpose; the keep writes the ids as recorded.
addShopTask(async function no_key_renames_an_id() {
  await withSeenShop(async () => {
    await openPicker();
    await selectPick(SEARCH);
    const ids = pickRows().map((r) => r.id);
    for (const key of "abcdefghijklmnostuvwxyz".split("")) {
      if (key === "q") continue;
      EventUtils.synthesizeKey(key);
    }
    for (const key of ["KEY_Tab", "KEY_F2", "KEY_Backspace"]) {
      EventUtils.synthesizeKey(key);
    }
    EventUtils.synthesizeKey("R", { shiftKey: true });
    EventUtils.synthesizeKey("r", { ctrlKey: true });
    Assert.ok(shown(pickList()), "the picker is still open");
    Assert.equal(promptText(), "", "nothing asks for text");
    Assert.deepEqual(
      pickRows().map((r) => r.id),
      ids,
      "every id as it was recorded",
    );
  });
});

// Behaviours 59 and 60: no question follows the picker's `k`, so the values the site sent every
// time are listed above its purpose prompt, whose own line keeps its room for the purpose; the
// keep writes them as the file's [defaults], and its notice counts them. A real recording, so
// that the value is the filter's own.
addShopTask(async function the_purpose_prompt_lists_the_values_the_keep_writes() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async ({ dir }) => {
    const shop = await openShop();
    await startShopRecording(shop);
    for (const q of ["oat", "rye", "tea"]) {
      Assert.equal((await shopCall(shop, "refSearch", [q])).status, 200, `the page's ${q}`);
    }
    await until(() => ApiRecorder.status()?.count === 2, "two operations seen");
    ApiRecorder.stop();
    const seen = await untilShopStopped();
    Assert.deepEqual(seen.constants.defaults, [["source", "webshop"]], "one value kept");
    const toml = PathUtils.join(apisFolder(dir), "shop.toml");
    try {
      await openPicker();
      await selectPick("get-api-search");
      EventUtils.synthesizeKey(" ");
      await until(() => pickRow("get-api-search")?.marked, "the search is marked");
      EventUtils.synthesizeKey("KEY_Enter");
      await until(() => promptText().includes("keep shop"), "Enter asks for the purpose");
      const above = document.querySelector("#vimma-rename .vimma-cmdline-above");
      Assert.equal(
        above?.textContent,
        "always sends source webshop, as the site did",
        "the value is listed above the prompt",
      );
      Assert.ok(shown(above), "and shown");
      const input = /** @type {HTMLInputElement} */ (promptInput());
      Assert.equal(
        input.getAttribute("aria-describedby"),
        above?.id ?? null,
        "a screen reader says it with the prompt",
      );
      Assert.ok(
        /** @type {Element} */ (above).getBoundingClientRect().bottom <=
          input.getBoundingClientRect().top + 1,
        "above the purpose's field",
      );
      Assert.equal(
        document.querySelector("#vimma-rename .vimma-cmdline-prompt")?.textContent,
        "keep shop (1 read · sends 1 fixed value) for: ",
        "the prompt's own line counts it and keeps its room for the purpose",
      );
      EventUtils.sendString(PURPOSE);
      EventUtils.synthesizeKey("KEY_Enter");
      await until(() => noticeText().startsWith("kept shop"), "Enter keeps");
      Assert.equal(noticeText(), "kept shop: 1 read · 1 value (:api shows them)");
      const text = await IOUtils.readUTF8(toml);
      Assert.stringContains(text, '\n[defaults]\n"source" = "webshop"\n', "the value is written");
      Assert.ok(!text.includes("proposed"), "with no proposed line");
      // The line above is the keep's alone: the next prompt on the line has none.
      await focusContent(gBrowser.selectedBrowser);
      EventUtils.synthesizeKey("b", { ctrlKey: true });
      EventUtils.synthesizeKey("T", { shiftKey: true });
      await until(() => promptText().startsWith("rename tab"), "the tab's rename prompt opens");
      Assert.ok(
        !shown(document.querySelector("#vimma-rename .vimma-cmdline-above")),
        "with no line above it",
      );
      Assert.equal(promptInput()?.getAttribute("aria-describedby"), null);
      EventUtils.synthesizeKey("KEY_Escape");
      await until(() => !promptText(), "Esc closes it");
      const json = await IOUtils.readUTF8(PathUtils.join(apisFolder(dir), "shop.recorded.json"));
      Assert.ok(!json.includes("webshop"), "and not in the description");
      Assert.deepEqual(ApiHost.service("shop")?.defaults, [["source", "webshop"]]);
    } finally {
      for (let i = 0; i < 3 && list()?.open; i++) {
        EventUtils.synthesizeKey("KEY_Escape");
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      await ApiHost.forgetRecordedForTests();
    }
  });
});

// Security review: the most a recording keeps, 8 headers and 16 defaults with names cut at 48
// characters, stays on screen above the purpose prompt: the line scrolls within half the window,
// its first line and the field below it in view, and the label counts the values, which the seen
// list's view lists too. A close takes the site's text off the line.
addShopTask(async function the_most_values_a_keep_writes_stay_on_screen_above_the_prompt() {
  const name = (/** @type {string} */ kind, /** @type {number} */ i) =>
    `${kind}${String(i).padStart(2, "0")}${"n".repeat(60)}`;
  const value = (/** @type {number} */ i) => `${i}~${"v".repeat(29)}`;
  await withSeenShop(async ({ toml }) => {
    seedShopSeen("shop", seenShop(), {
      headers: Array.from({ length: 8 }, (_, i) => [name("X-H", i), value(i)]),
      defaults: Array.from({ length: 16 }, (_, i) => [name("d", i), value(i)]),
      more: 0,
    });
    await openPicker();
    await selectPick(READ);
    EventUtils.synthesizeKey(" ");
    await until(() => pickRow(READ)?.marked, "marked");
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => promptText().includes("keep shop"), "Enter asks for the purpose");
    Assert.equal(
      document.querySelector("#vimma-rename .vimma-cmdline-prompt")?.textContent,
      "keep shop (1 read · sends 24 fixed values) for: ",
    );
    const above = /** @type {HTMLElement} */ (
      document.querySelector("#vimma-rename .vimma-cmdline-above")
    );
    Assert.stringContains(String(above.textContent), "always sends ");
    Assert.stringContains(String(above.textContent), value(15), "every one is listed");
    const box = above.getBoundingClientRect();
    const input = /** @type {HTMLInputElement} */ (promptInput()).getBoundingClientRect();
    Assert.greaterOrEqual(box.top, 0, "the line's start is in the window");
    Assert.lessOrEqual(box.height, window.innerHeight / 2 + 1, "within half the window");
    // In a smaller window than the harness's, the line stops at half its height and scrolls.
    const style = getComputedStyle(above);
    Assert.lessOrEqual(parseFloat(style.maxHeight), window.innerHeight / 2 + 1, "at most half");
    Assert.equal(style.overflowY, "auto", "and the rest scrolls");
    Assert.lessOrEqual(input.bottom, window.innerHeight, "the field is in the window");
    Assert.greater(input.width, 100, "with room to type");
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => shown(pickList()), "Esc goes back to the picker");
    Assert.equal(above.textContent, "", "the closed line holds none of the site's text");
    Assert.equal(promptInput()?.getAttribute("aria-describedby"), null);
    Assert.equal(await IOUtils.readUTF8(toml).catch(() => null), null, "nothing was kept");
  });
});

// A new recording that replaces the seen list while the user picks: the keep writes nothing.
addShopTask(async function a_seen_list_replaced_while_picking_is_not_kept() {
  await withSeenShop(async ({ toml }) => {
    const old = /** @type {ShopRecordedDescription} */ (ApiRecorder.seen("shop")?.description);
    seedShopSeen("shop", seenShop());
    const r = await ApiHost.keepPicked(
      { name: "shop", purpose: PURPOSE, only: [READ], readOps: [] },
      old,
    );
    Assert.equal(
      "error" in r && r.error,
      "shop: a new recording replaced the seen list while you picked; nothing was written",
    );
    Assert.equal(await IOUtils.readUTF8(toml).catch(() => null), null, "no file");
    await ConfigHost.reload();
    Assert.equal(ApiHost.service("shop"), null);
  });
});

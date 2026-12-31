/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 5 (tokens), behaviours 5 to 9 and 16, decisions 6, 7,
// 20 and 22. Only the user's `:api token <name>` opens a masked field, which names where the
// token goes; the token is stored as a login of chrome://vimma-api encrypted with OSKeyStore and
// bound to the origin of the service's base. ApiHost attaches it to requests under base only, as
// `Authorization: Bearer` or in `token_header`; it never appears in a result, a question, a
// notice, `:mcp log` or the console, and a reply that echoes it has it replaced by `[token]`. A
// token service's read asks even under a grant, once per connection when `a` answers it.
// Behaviour 76: after the token the field asks for an expiry date, shown as typed; the row and one
// notice a stage say when it nears and passes, and the token is still sent after it.

"use strict";

/* global add_setup -- the browser-chrome harness (browser-test.js) */
/* global vimmaStateOf, waitUntil, runCommandLine, shownNoticeText, question -- from head.js */
/* global connectAgent -- from head_vimma_control.js */
/* global apisFolder, writeApis -- from head_vimma_apis.js */

const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { MCP_ENABLED_PREF, McpHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { REQUEST_ORIGIN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/api-net.mjs",
);
const { AGENT_COMMANDS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/index.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const NOTICE_ID = "vimma-notice";
const SERVICE = `${DIR}file_vimma_agent_apis_service.sjs`;
const SERVICE_BASE = DIR.replace(/\/$/, "");
/** The description on another origin than base: its download must not carry the token. */
const SPEC = SERVICE.replace("https://example.com", "https://example.org");
const TOKEN = "ghp_Vimma0Test1Token2/+=~xyz";
const tokenEntry = (name: string, more: string = "") =>
  `[api.${name}]\nspec = "${SPEC}?description"\nbase = "${SERVICE_BASE}"\nauth = "token"\n${more}`;

add_setup(async () => {
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(async () => {
    for (const p of Services.perms.all) {
      if (p.principal.origin.startsWith(REQUEST_ORIGIN)) Services.perms.removePermission(p);
    }
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    await VimmaControl.settled();
    for (const l of await Services.logins.searchLoginsAsync({ origin: "chrome://vimma-api" })) {
      await Services.logins.removeLoginAsync(l);
    }
    await OSKeyStoreTestUtils.cleanup();
  });
});

/**
 * A throwaway config folder with config.toml and the services of `apis` as files of apis/
 * (head_vimma_apis.js), in force for `task` with the feature
 * on; the cache, the stored tokens and the fixture's counters are emptied before and after.
 */
async function withApis(
  { apis }: { apis: string },
  task: (paths: { dir: string; apis: string }) => Promise<void>,
) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-token");
  const paths = { dir, apis: apisFolder(dir) };
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  await writeApis(dir, apis);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      // The tasks read the folder with ConfigHost.reload() (pollNow): a timer's poll between a
      // test's change of the day and its own read would say a notice the test then clears (#1827).
      ["vimma.config.pollMs", 600000],
    ],
  });
  await ApiHost.clearCacheForTests();
  await fetch(`${SERVICE}?reset`, { cache: "no-store" });
  try {
    await ConfigHost.reload();
    await task(paths);
  } finally {
    for (const s of ApiHost.services) await ApiHost.forgetToken(s.name);
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
}

type Served = {
  count: number;
  description: string;
  elsewhere: number;
  key: string;
  authorization: string;
};

/**
 * The fixture's counters: operation requests, what the description and elsewhere got, and the
 * `key` parameter and Authorization header of the last operation request.
 */
async function served() {
  const count = await (await fetch(`${SERVICE}?count`, { cache: "no-store" })).json();
  const seen = await (await fetch(`${SERVICE}?seen`, { cache: "no-store" })).json();
  return { ...count, ...seen } as Served;
}

/** An agent connection after its hello, with MCP on. */
const agentClient = () => connectAgent("api-agent", { mcpOn: true });

/** `agent-api-call` with `args`, its question answered `answer`. */
async function callAsked(
  c: Client,
  args: Record<string, unknown>,
  answer: GateAnswer = { kind: "once" },
) {
  const id = c.request("agent-api-call", args);
  const q = await question();
  AgentGate.answer(q.id, answer);
  return { q, r: await c.response(id) };
}

/** Stores TOKEN for `name` as `:api token` would, bound to its base's origin. */
async function storeToken(name = "gh") {
  const s = ApiHost.service(name) as { origin: string };
  const said = await ApiHost.storeToken(name, TOKEN, s.origin);
  Assert.ok(!said.error, said.text);
  return said;
}

/** Every console message so far, as text. */
const consoleText = () =>
  (Services.console.getMessageArray() ?? []).map((m) => m.message).join("\n");

/** Whether `text` holds the token in any spelling a check here could miss. */
const holdsToken = (text: string) =>
  text.includes(TOKEN) ||
  text.includes(encodeURIComponent(TOKEN)) ||
  text.includes(TOKEN.replace("/", "\\/"));

const field = () => document.getElementById("vimma-api-token-input") as HTMLInputElement | null;
const fieldBox = () => document.getElementById("vimma-api-token") as HTMLElement | null;
/** The expiry date's line and its input (behaviour 76). */
const dateLine = () => document.getElementById("vimma-api-token-date-row") as HTMLElement | null;
const dateField = () => document.getElementById("vimma-api-token-date") as HTMLInputElement | null;

add_task(async function api_token_opens_a_masked_field_that_names_where_the_token_goes() {
  await withApis({ apis: tokenEntry("gh") }, async ({ apis }) => {
    await runCommandLine("api token gh");
    await waitUntil(() => fieldBox() && !fieldBox()?.hidden, "the token field opens");
    let input = field() as HTMLInputElement;
    Assert.equal(input.type, "password", "a masked field");
    Assert.equal(document.activeElement, input, "it has the keys");
    const info = fieldBox()?.textContent ?? "";
    Assert.stringContains(info, "token for gh");
    Assert.stringContains(info, "sent only to https://example.com", "the origin the token goes to");
    Assert.stringContains(info, "apis/gh.toml:1", "the service's file");
    Assert.ok(!info.includes("proposal"), "no warning on an entry the user wrote");
    // Masked: its value is never drawn and cannot be copied or revealed.
    EventUtils.sendString(TOKEN);
    Assert.equal(input.value, TOKEN);
    const reveal = new Event("MozWillToggleReveal", { cancelable: true });
    input.dispatchEvent(reveal);
    Assert.ok(reveal.defaultPrevented, "a reveal is cancelled");
    const copy = new Event("copy", { cancelable: true });
    input.dispatchEvent(copy);
    Assert.ok(copy.defaultPrevented, "a copy is cancelled");
    // Esc empties it and stores nothing.
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => fieldBox()?.hidden, "Esc closes it");
    Assert.equal(input.value, "", "emptied");
    Assert.ok(!(await ApiHost.hasToken("gh")), "nothing stored");
    // Enter stores it, and the notice never shows it.
    await runCommandLine("api token gh");
    await waitUntil(() => !fieldBox()?.hidden, "open again");
    Assert.notEqual(field(), input, "a fresh input each time: no undo brings an old token back");
    const old = input;
    input = field() as HTMLInputElement;
    Assert.ok(!old.isConnected, "the old input is gone");
    EventUtils.sendString(`  ${TOKEN}  `);
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => dateLine() && !dateLine()?.hidden, "the date line opens");
    Assert.equal(input.value, "", "the token left its input on Enter");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(
      () => shownNoticeText().includes("token stored"),
      "the notice says it is stored",
    );
    Assert.equal(input.value, "", "emptied after Enter");
    Assert.stringContains(shownNoticeText(), "sent only to https://example.com");
    Assert.ok(!holdsToken(shownNoticeText()), "the notice never shows the token");
    Assert.ok(await ApiHost.hasToken("gh"), "stored for the base's origin");
    const logins = await Services.logins.searchLoginsAsync({ origin: "chrome://vimma-api" });
    Assert.equal(logins.length, 1, "one login of chrome://vimma-api");
    Assert.ok(!holdsToken(logins[0].password), "the login holds only the ciphertext");
    Assert.ok(
      !(await IOUtils.readUTF8(PathUtils.join(apis, "gh.toml"))).includes(TOKEN),
      "the service file never holds it",
    );
    const about = await ApiHost.list();
    Assert.equal(about[0].token, true, ":api lists the token as set");
    Assert.ok(!holdsToken(JSON.stringify(about)), ":api never shows it");
    // `--forget` removes it.
    await runCommandLine("api token gh --forget");
    await waitUntil(() => shownNoticeText().includes("token removed"), "removed");
    Assert.ok(!(await ApiHost.hasToken("gh")));
    Assert.ok(!holdsToken(consoleText()), "no console line holds the token");
  });
});

// Issue #1815: while the field is open, a notice sits above it, as above the command line, never
// over the end of the line that names where the token goes.
add_task(async function a_notice_sits_above_the_token_field() {
  const { VimmaHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
  );
  const state = VimmaHost._state(window) as NonNullable<ReturnType<typeof VimmaHost._state>>;
  const toast = () => document.getElementById(NOTICE_ID) as HTMLElement;
  const bar = () =>
    (document.getElementById("vimma-statusbar") as HTMLElement).getBoundingClientRect();
  const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  let fieldHeight = 0;
  const above = async (when: string) => {
    await frames();
    const panel = (
      (fieldBox() as HTMLElement).querySelector(".vimma-cmdline-panel") as Element
    ).getBoundingClientRect();
    fieldHeight = panel.height;
    Assert.greater(panel.height, 0, `${when}: the field shows`);
    Assert.ok(toast().matches(":popover-open"), `${when}: the notice shows`);
    Assert.lessOrEqual(toast().getBoundingClientRect().bottom, panel.top, `${when}: above it`);
  };
  await withApis({ apis: tokenEntry("gh") }, async () => {
    try {
      await runCommandLine("api token gh");
      await waitUntil(() => fieldBox() && !fieldBox()?.hidden, "the token field opens");
      state.notice.show("a notice shown while the field is open", { ms: 60000 });
      await above("notice during the field");
      EventUtils.synthesizeKey("KEY_Escape");
      await waitUntil(() => fieldBox()?.hidden, "Esc closes it");
      await frames();
      Assert.ok(toast().matches(":popover-open"), "a notice still shows");
      Assert.less(
        bar().top - toast().getBoundingClientRect().bottom,
        fieldHeight,
        "with the field closed, the notice is back just above the status bar",
      );
    } finally {
      if (fieldBox() && !fieldBox()?.hidden) EventUtils.synthesizeKey("KEY_Escape");
      state.notice.hide();
    }
  });
});

/** Whether the notice is still up `ms` after now: what a user needs to read a sentence. */
async function noticeStaysUp(ms = 2500) {
  await new Promise((resolve) => setTimeout(resolve, ms));
  return !!document.getElementById(NOTICE_ID)?.matches(":popover-open");
}

add_task(async function a_token_on_the_command_line_is_not_kept_and_the_field_opens() {
  await withApis(
    { apis: tokenEntry("gh") + tokenEntry("open").replace('auth = "token"\n', "") },
    async () => {
      // The user typed the token after the name: it is not used (the command line shows what is
      // typed), and the masked field opens so that the token can still be stored.
      await runCommandLine(`api token gh ${TOKEN}`);
      await waitUntil(() => fieldBox() && !fieldBox()?.hidden, "the token field opens anyway");
      const said = fieldBox()?.textContent ?? "";
      Assert.stringContains(said, "what followed the name was not used", "the field says so");
      Assert.stringContains(said, "type the token here");
      Assert.ok(!holdsToken(said), "the field never repeats it");
      Assert.ok(!holdsToken(shownNoticeText()), "nor does a notice");
      Assert.ok(!(await ApiHost.hasToken("gh")), "nothing stored from the command line");
      Assert.equal(document.activeElement, field(), "the field has the keys");
      EventUtils.sendString(TOKEN);
      EventUtils.synthesizeKey("KEY_Enter");
      await waitUntil(() => dateLine() && !dateLine()?.hidden, "the date line opens");
      EventUtils.synthesizeKey("KEY_Enter");
      await waitUntil(() => shownNoticeText().includes("token stored"), "stored from the field");
      Assert.ok(await ApiHost.hasToken("gh"), "the field's token is stored");
      await runCommandLine("api token gh");
      await waitUntil(() => !fieldBox()?.hidden, "open again, on its own");
      Assert.ok(!fieldBox()?.textContent?.includes("was not used"), "no note without words");
      EventUtils.synthesizeKey("KEY_Escape");
      await waitUntil(() => fieldBox()?.hidden, "closed");
      // A service without auth = "token" opens the field too, saying that storing a token sets
      // it (behaviour 45; browser_vimma_agent_apis_commands.ts stores one).
      await runCommandLine("api token open");
      await waitUntil(() => !fieldBox()?.hidden, "a service without auth = token");
      Assert.stringContains(fieldBox()?.textContent ?? "", 'also sets auth = "token"');
      EventUtils.synthesizeKey("KEY_Escape");
      await waitUntil(() => fieldBox()?.hidden, "closed");
      // A token typed in place of the name is never repeated (a 32-digit hex key fits a name).
      const nameLike = "abcdef0123456789abcdef0123456789";
      await runCommandLine(`api token ${nameLike}`);
      await waitUntil(() => shownNoticeText().includes("no such service"), "refused");
      Assert.ok(await noticeStaysUp(), "a refusal stays long enough to read");
      Assert.ok(fieldBox()?.hidden ?? true, "no field for it");
      Assert.ok(!shownNoticeText().includes(nameLike), "the name is not repeated");
      await runCommandLine(`api token ${nameLike} --forget`);
      await waitUntil(() => shownNoticeText().includes("no token was stored"), "nothing to forget");
      Assert.ok(!shownNoticeText().includes(nameLike), "nor here");
    },
  );
});

add_task(async function the_field_closing_on_a_focus_move_says_nothing_was_stored() {
  await withApis({ apis: tokenEntry("gh") }, async () => {
    await runCommandLine("api token gh");
    await waitUntil(() => fieldBox() && !fieldBox()?.hidden, "the token field opens");
    EventUtils.sendString(TOKEN);
    // Focus moves elsewhere in the window (a click on the page): the field closes and empties,
    // and the user is told, so that the rest of what they type is not taken for the token.
    gBrowser.selectedBrowser.focus();
    await waitUntil(() => fieldBox()?.hidden, "the field closes");
    await waitUntil(() => shownNoticeText().includes("nothing was stored"), "the notice says so");
    Assert.stringContains(shownNoticeText(), "api gh: the token field closed");
    Assert.ok(!holdsToken(shownNoticeText()));
    Assert.ok(!(await ApiHost.hasToken("gh")), "nothing stored");
    Assert.ok(await noticeStaysUp(), "it stays long enough to read");
    // An empty field closing that way says nothing: nothing was typed to lose.
    await runCommandLine("api token gh");
    await waitUntil(() => !fieldBox()?.hidden, "open again");
    gBrowser.selectedBrowser.focus();
    await waitUntil(() => fieldBox()?.hidden, "closed again");
    await new Promise((resolve) => setTimeout(resolve, 200));
    Assert.ok(!shownNoticeText().includes("token field closed"), "no notice for an empty field");
  });
});

add_task(async function a_token_of_a_removed_entry_can_be_forgotten() {
  await withApis({ apis: tokenEntry("gh") }, async ({ dir }) => {
    await storeToken();
    await writeApis(dir, tokenEntry("other"));
    await ConfigHost.reload();
    await runCommandLine("api token gh --forget");
    await waitUntil(() => shownNoticeText().includes("token removed"), "removed though gh is gone");
    const logins = await Services.logins.searchLoginsAsync({ origin: "chrome://vimma-api" });
    Assert.equal(logins.length, 0, "no orphaned token left");
  });
});

add_task(async function the_token_field_warns_on_a_proposed_entry() {
  await withApis({ apis: tokenEntry("gh", "proposed = true\n") }, async () => {
    await runCommandLine("api token gh");
    await waitUntil(() => !fieldBox()?.hidden, "the token field opens");
    Assert.stringContains(
      fieldBox()?.textContent ?? "",
      "gh came from an agent's proposal: check that https://example.com is the service's own address",
    );
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => fieldBox()?.hidden, "closed");
  });
});

add_task(async function no_agent_command_opens_the_token_field() {
  await withApis({ apis: tokenEntry("gh") }, async () => {
    // No agent command takes a token or opens the field (decision 22).
    Assert.ok(
      AGENT_COMMANDS.every((c: string) => !/token|key/i.test(c) || c === "agent-keys"),
      "no agent command is about tokens",
    );
    const c = await agentClient();
    const r = await c.call("agent-api-call", { service: "gh", operation: "listPets" });
    Assert.equal(r.error?.code, "failed", "refused without a token");
    Assert.stringContains(r.error?.message ?? "", "tell the user to run :api token gh");
    Assert.equal(AgentGate.waiting.length, 0, "refused before asking");
    Assert.ok(fieldBox()?.hidden ?? true, "the field did not open");
    for (const args of [
      { service: "gh", operation: "listPets", token: TOKEN },
      { service: "gh", operation: "listPets", args: { token: TOKEN } },
    ]) {
      const bad = await c.call("agent-api-call", args);
      Assert.ok(bad.error, `refused: ${JSON.stringify(Object.keys(args))}`);
    }
    Assert.ok(!(await ApiHost.hasToken("gh")), "no agent call stored a token");
    Assert.equal((await served()).count, 0, "nothing was sent");
    c.close();
  });
});

/** The record of the tokens' dates in the profile (behaviour 76), by service name. */
async function tokenRecords() {
  const path = PathUtils.join(PathUtils.profileDir, "vimma", "api-tokens.json");
  if (!(await IOUtils.exists(path))) return { text: "", tokens: {} };
  const text = await IOUtils.readUTF8(path);
  return { text, tokens: JSON.parse(text).tokens, mode: (await IOUtils.stat(path)).permissions };
}

/** Polls apis/ as the timer does, and gives a notice that follows it time to show. */
async function pollNow() {
  vimmaStateOf(window).notice.hide();
  await ConfigHost.reload();
  await new Promise((resolve) => setTimeout(resolve, 100));
}

add_task(async function the_field_asks_for_an_expiry_date_after_the_token_shown_as_typed() {
  ApiHost.setTodayForTests("2026-12-01");
  try {
    await withApis({ apis: tokenEntry("gh") }, async () => {
      await runCommandLine("api token gh");
      await waitUntil(() => fieldBox() && !fieldBox()?.hidden, "the token field opens");
      Assert.ok(dateLine()?.hidden, "no date line before the token");
      const input = field() as HTMLInputElement;
      EventUtils.sendString(TOKEN);
      EventUtils.synthesizeKey("KEY_Enter");
      await waitUntil(() => dateLine() && !dateLine()?.hidden, "Enter asks for the date");
      const date = dateField() as HTMLInputElement;
      Assert.equal(date.type, "text", "a date is no secret: shown as typed");
      Assert.equal(document.activeElement, date, "the date line has the keys");
      Assert.stringContains(dateLine()?.textContent ?? "", "expires (YYYY-MM-DD, Enter skips)");
      Assert.equal(input.value, "", "the token is no longer in its input");
      Assert.ok(!holdsToken(fieldBox()?.textContent ?? ""), "the field never shows it");
      Assert.ok(!(await ApiHost.hasToken("gh")), "nothing stored before the date's Enter");
      // A text that is not a calendar date, then a past one: refused in the field, which stays
      // open with the token kept.
      EventUtils.sendString("2027-02-30");
      EventUtils.synthesizeKey("KEY_Enter");
      await waitUntil(
        () => (fieldBox()?.textContent ?? "").includes("not a calendar date"),
        "a bad date is refused in the field",
      );
      Assert.ok(!fieldBox()?.hidden, "the field stays open");
      Assert.equal(document.activeElement, date, "the date line keeps the keys");
      Assert.ok(!(await ApiHost.hasToken("gh")), "nothing stored");
      date.select();
      EventUtils.sendString("2026-11-30");
      EventUtils.synthesizeKey("KEY_Enter");
      await waitUntil(
        () => (fieldBox()?.textContent ?? "").includes("has passed (today is 2026-12-01)"),
        "a past date is refused",
      );
      date.select();
      EventUtils.sendString("2026-12-04");
      EventUtils.synthesizeKey("KEY_Enter");
      await waitUntil(() => shownNoticeText().includes("token stored"), "stored with its date");
      Assert.ok(fieldBox()?.hidden, "the field closed");
      Assert.equal(date.value, "", "the date line emptied");
      Assert.stringContains(shownNoticeText(), "it expires in 3 days (2026-12-04)");
      Assert.ok(await ApiHost.hasToken("gh"), "the token is stored");
      // Kept beside the token, never with it, and readable without decrypting.
      const { text, tokens, mode } = await tokenRecords();
      Assert.ok(!holdsToken(text), "the record holds no token");
      Assert.deepEqual(tokens.gh, {
        origin: "https://example.com",
        entered: "2026-12-01",
        expires: "2026-12-04",
        said: "soon",
      });
      Assert.equal(mode, 0o600, "only the user reads it");
      const [row] = await ApiHost.list();
      Assert.equal(row?.expires, "2026-12-04", "the list's row has the date");
      // The store's notice said this stage: the next poll says nothing more.
      await pollNow();
      Assert.ok(
        !shownNoticeText().includes("token expires"),
        "no second notice for the same stage",
      );
      // The list's row says it.
      await runCommandLine("api list");
      // Only the open list: a closed one keeps its last rows until `:api list` has read new ones.
      const list = () => {
        const dialog = document.getElementById("vimma-api-list") as HTMLDialogElement | null;
        return dialog?.open
          ? [...dialog.querySelectorAll(".vimma-picker-row")]
              .map((r) => r.textContent ?? "")
              .join("\n")
          : "";
      };
      await waitUntil(() => list().includes("token expires in 3 days"), "the row says it");
      EventUtils.synthesizeKey("KEY_Escape");
      // Forgetting the token forgets its date.
      await runCommandLine("api token gh --forget");
      await waitUntil(() => shownNoticeText().includes("token removed"), "removed");
      Assert.equal((await tokenRecords()).tokens.gh, undefined, "the record went with it");
    });
  } finally {
    ApiHost.setTodayForTests(null);
  }
});

add_task(async function esc_on_the_date_line_stores_nothing_and_enter_skips_the_date() {
  await withApis({ apis: tokenEntry("gh") }, async () => {
    await runCommandLine("api token gh");
    await waitUntil(() => fieldBox() && !fieldBox()?.hidden, "the token field opens");
    EventUtils.sendString(TOKEN);
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => dateLine() && !dateLine()?.hidden, "the date line opens");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => fieldBox()?.hidden, "Esc closes it");
    Assert.ok(!(await ApiHost.hasToken("gh")), "Esc on the date line stores nothing");
    // Focus moving away from the date line stores nothing either, and says so.
    await runCommandLine("api token gh");
    await waitUntil(() => !fieldBox()?.hidden, "open again");
    Assert.ok(dateLine()?.hidden, "the date line starts hidden again");
    EventUtils.sendString(TOKEN);
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => !dateLine()?.hidden, "the date line opens");
    gBrowser.selectedBrowser.focus();
    await waitUntil(() => fieldBox()?.hidden, "a focus move closes it");
    await waitUntil(() => shownNoticeText().includes("nothing was stored"), "and says so");
    Assert.ok(!(await ApiHost.hasToken("gh")), "nothing stored");
    // Enter on the empty line stores the token without a date.
    await runCommandLine("api token gh");
    await waitUntil(() => !fieldBox()?.hidden, "open again");
    EventUtils.sendString(TOKEN);
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => !dateLine()?.hidden, "the date line opens");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => shownNoticeText().includes("token stored"), "stored");
    Assert.ok(!shownNoticeText().includes("expires"), "no date, none said");
    Assert.ok(await ApiHost.hasToken("gh"));
    Assert.equal((await tokenRecords()).tokens.gh?.expires, null, "no date kept");
    Assert.equal((await ApiHost.list())[0]?.expires ?? null, null);
  });
});

add_task(async function each_stage_is_said_once_and_an_expired_token_is_still_sent() {
  ApiHost.setTodayForTests("2026-12-01");
  try {
    await withApis({ apis: tokenEntry("gh") }, async ({ apis }) => {
      const s = ApiHost.service("gh") as { origin: string };
      const said = await ApiHost.storeToken("gh", TOKEN, s.origin, "2026-12-20");
      Assert.equal(
        said.text,
        "api gh: token stored; it is sent only to https://example.com; it expires 2026-12-20",
      );
      await pollNow();
      Assert.ok(!shownNoticeText().includes("token expire"), "nothing to say 19 days before");
      ApiHost.setTodayForTests("2026-12-13");
      await pollNow();
      await waitUntil(
        () => shownNoticeText().includes("gh: token expires in 7 days, run :api token gh"),
        "seven days before",
      );
      await pollNow();
      Assert.ok(!shownNoticeText().includes("token expire"), "said once");
      // Said is kept with the date, so a restart, which reads the record again, says nothing.
      Assert.equal((await tokenRecords()).tokens.gh.said, "soon");
      ApiHost.setTodayForTests("2026-12-20");
      await pollNow();
      await waitUntil(
        () => shownNoticeText().includes("gh: token expires today, run :api token gh"),
        "on the day",
      );
      ApiHost.setTodayForTests("2026-12-21");
      await pollNow();
      await waitUntil(
        () => shownNoticeText().includes("gh: token expired 2026-12-20, run :api token gh"),
        "after the day",
      );
      await pollNow();
      Assert.ok(!shownNoticeText().includes("token expire"), "said once");
      // The date is the user's note: the token is still sent.
      const c = await agentClient();
      const got = await callAsked(c, {
        service: "gh",
        operation: "listPets",
        args: { case: "headers" },
      });
      const echoed = JSON.parse(String(got.r.result?.body).split("\n")[1]);
      Assert.equal(echoed.authorization, "Bearer [token]", "an expired token is still sent");
      c.close();
      // A stage that passed while Vimma did not look is not said late: only the one in force.
      await ApiHost.storeToken("gh", TOKEN, s.origin, "2026-12-30");
      ApiHost.setTodayForTests("2027-01-05");
      await pollNow();
      await waitUntil(
        () => shownNoticeText().includes("gh: token expired 2026-12-30"),
        "the stage in force",
      );
      Assert.ok(!shownNoticeText().includes("expires in"), "not the stages it skipped");
      // A token bound to another origin than base now names has no notice.
      await ApiHost.storeToken("gh", TOKEN, s.origin, "2027-01-20");
      await IOUtils.writeUTF8(
        PathUtils.join(apis, "gh.toml"),
        tokenEntry("gh")
          .replace(/^\[api\.gh\]\n/, "")
          .replace("example.com", "example.org"),
      );
      await pollNow();
      ApiHost.setTodayForTests("2027-01-15");
      await pollNow();
      Assert.ok(
        !shownNoticeText().includes("token expire"),
        "no notice for a token base no longer takes",
      );
    });
  } finally {
    ApiHost.setTodayForTests(null);
  }
});

add_task(async function a_refused_token_or_a_pasted_non_date_keeps_the_field_open() {
  await withApis({ apis: tokenEntry("gh") }, async () => {
    await runCommandLine("api token gh");
    await waitUntil(() => fieldBox() && !fieldBox()?.hidden, "the token field opens");
    // A token that would be refused is refused on its own line, before the date is asked.
    EventUtils.sendString("tök");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(
      () => (fieldBox()?.textContent ?? "").includes("a token is printable ASCII"),
      "the token's refusal is said in the field",
    );
    Assert.ok(dateLine()?.hidden, "no date line for a refused token");
    Assert.equal(document.activeElement, field(), "the token's line keeps the keys");
    Assert.equal(field()?.value, "", "the refused text left the input");
    Assert.ok(!(fieldBox()?.textContent ?? "").includes("tök"), "it is not repeated");
    EventUtils.sendString(TOKEN);
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => !dateLine()?.hidden, "a good token goes on to the date");
    Assert.ok(!(fieldBox()?.textContent ?? "").includes("printable ASCII"), "the refusal went");
    // A token pasted into the date line by mistake is never shown there.
    const date = dateField() as HTMLInputElement;
    Assert.equal(date.maxLength, 10, "a date is ten characters at most");
    const paste = new ClipboardEvent("paste", {
      clipboardData: new DataTransfer(),
      cancelable: true,
      bubbles: true,
    });
    paste.clipboardData?.setData("text/plain", TOKEN);
    date.dispatchEvent(paste);
    Assert.ok(paste.defaultPrevented, "a paste that is not a date is refused");
    Assert.equal(date.value, "", "nothing of it is in the line");
    Assert.stringContains(fieldBox()?.textContent ?? "", "digits and - only");
    EventUtils.sendString("2x");
    Assert.equal(date.value, "2", "a typed character that is not a digit or - is refused");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => fieldBox()?.hidden, "closed");
    Assert.ok(!(await ApiHost.hasToken("gh")), "nothing stored");
  });
});

add_task(async function a_stage_is_said_once_even_when_the_record_cannot_be_written() {
  ApiHost.setTodayForTests("2026-12-01");
  const path = PathUtils.join(PathUtils.profileDir, "vimma", "api-tokens.json");
  const kept = (await IOUtils.exists(path)) ? await IOUtils.read(path) : null;
  try {
    await withApis({ apis: tokenEntry("gh") }, async () => {
      const s = ApiHost.service("gh") as { origin: string };
      await ApiHost.storeToken("gh", TOKEN, s.origin, "2026-12-20");
      // The record's path becomes a folder: every write of it fails from here on.
      await IOUtils.remove(path, { ignoreAbsent: true });
      await IOUtils.makeDirectory(path);
      ApiHost.setTodayForTests("2026-12-15");
      await pollNow();
      await waitUntil(() => shownNoticeText().includes("gh: token expires in 5 days"), "said");
      await pollNow();
      await pollNow();
      Assert.ok(!shownNoticeText().includes("token expire"), "said once, not on every poll");
      await IOUtils.remove(path, { recursive: true });
    });
  } finally {
    ApiHost.setTodayForTests(null);
    await IOUtils.remove(path, { recursive: true, ignoreAbsent: true });
    if (kept) await IOUtils.write(path, kept);
  }
});

add_task(async function a_record_whose_login_is_gone_says_nothing_and_goes() {
  ApiHost.setTodayForTests("2026-12-01");
  try {
    await withApis({ apis: tokenEntry("gh") }, async () => {
      const s = ApiHost.service("gh") as { origin: string };
      await ApiHost.storeToken("gh", TOKEN, s.origin, "2026-12-20");
      // The login is removed outside Vimma (about:logins): its record names no token.
      for (const l of await Services.logins.searchLoginsAsync({ origin: "chrome://vimma-api" })) {
        await Services.logins.removeLoginAsync(l);
      }
      ApiHost.setTodayForTests("2026-12-21");
      await pollNow();
      Assert.ok(!shownNoticeText().includes("token expire"), "no notice for a token that is gone");
      await waitUntil(
        async () => (await tokenRecords()).tokens.gh === undefined,
        "its record went",
      );
    });
  } finally {
    ApiHost.setTodayForTests(null);
  }
});

add_task(async function the_token_is_sent_only_under_base() {
  await withApis({ apis: tokenEntry("gh") }, async () => {
    await storeToken();
    const c = await agentClient();
    const got = await callAsked(c, {
      service: "gh",
      operation: "listPets",
      args: { case: "headers" },
    });
    const echoed = JSON.parse(String(got.r.result?.body).split("\n")[1]);
    Assert.equal(echoed.authorization, "Bearer [token]", "sent as Authorization: Bearer, scrubbed");
    Assert.equal(echoed.cookie, "", "still no cookie");
    // The description, on another origin, got no token.
    Assert.equal((await served()).description, "", "the description's request carried no token");
    // A redirect is never followed, so the token never reaches its target.
    const away = await callAsked(c, {
      service: "gh",
      operation: "listPets",
      args: { case: "away" },
    });
    Assert.equal(away.r.result?.status, 302);
    Assert.stringContains(String(away.r.result?.body), "t=");
    Assert.ok(!holdsToken(JSON.stringify(away.r)), "the target's echo of the token is scrubbed");
    Assert.equal((await served()).elsewhere, 0, "nothing reached the redirect's target");
    c.close();
  });
});

add_task(async function token_header_sends_the_token_in_that_header() {
  await withApis({ apis: tokenEntry("gh", 'token_header = "X-Api-Key"\n') }, async () => {
    await storeToken();
    const c = await agentClient();
    const got = await callAsked(c, {
      service: "gh",
      operation: "listPets",
      args: { case: "echo" },
    });
    const echoed = JSON.parse(String(got.r.result?.body).split("\n")[1]);
    Assert.equal(echoed.apiKey, "[token]", "in X-Api-Key, as given");
    Assert.equal(echoed.authorization, "", "no Authorization header");
    c.close();
  });
});

add_task(async function a_changed_base_has_no_token() {
  await withApis({ apis: tokenEntry("gh") }, async ({ dir }) => {
    await storeToken();
    Assert.ok(await ApiHost.hasToken("gh"));
    // The same service name, its base now on another origin.
    await writeApis(
      dir,
      tokenEntry("gh").replace(SERVICE_BASE, SERVICE_BASE.replace("example.com", "example.org")),
    );
    await ConfigHost.reload();
    Assert.ok(!(await ApiHost.hasToken("gh")), "no token for the new origin");
    const c = await agentClient();
    const r = await c.call("agent-api-call", { service: "gh", operation: "listPets" });
    Assert.stringContains(r.error?.message ?? "", "tell the user to run :api token gh");
    Assert.equal(AgentGate.waiting.length, 0, "refused before asking");
    Assert.equal((await served()).count, 0, "nothing was sent");
    // A base changed while the question waited sends nothing either.
    await writeApis(dir, tokenEntry("gh"));
    await ConfigHost.reload();
    const id = c.request("agent-api-call", { service: "gh", operation: "listPets" });
    const q = await question();
    await writeApis(
      dir,
      tokenEntry("gh").replace(SERVICE_BASE, SERVICE_BASE.replace("example.com", "example.org")),
    );
    await ConfigHost.reload();
    AgentGate.answer(q.id, { kind: "once" });
    const changed = await c.response(id);
    Assert.equal(changed.error?.reason, "changed");
    Assert.equal((await served()).count, 0, "nothing was sent");
    c.close();
  });
});

add_task(async function a_reply_echoing_the_token_is_scrubbed() {
  await withApis({ apis: tokenEntry("gh") }, async () => {
    await storeToken();
    const c = await agentClient();
    for (const as of ["json", "text"]) {
      const got = await callAsked(c, {
        service: "gh",
        operation: "listPets",
        args: { case: "echo", as },
      });
      const all = JSON.stringify(got.r);
      Assert.ok(!holdsToken(all), `${as}: no spelling of the token in the result`);
      Assert.stringContains(String(got.r.result?.body), "[token]", `${as}: marked where it was`);
      Assert.stringContains(
        String(got.r.result?.next ?? ""),
        "[token]",
        `${as}: the next page too`,
      );
    }
    c.close();
  });
});

add_task(async function the_token_is_in_no_result_log_or_console_line() {
  await withApis({ apis: tokenEntry("gh") }, async () => {
    await storeToken();
    const c = await agentClient();
    const got = await callAsked(c, {
      service: "gh",
      operation: "listPets",
      args: { case: "echo" },
    });
    Assert.equal(got.q.tool, "vimma_api_call");
    Assert.equal(got.q.what.token, true, "the question says the token goes with it");
    const line = document.getElementById("vimma-agent-prompt")?.textContent ?? "";
    Assert.ok(!holdsToken(JSON.stringify(got.q)), "not in the question");
    Assert.ok(!holdsToken(line), "not in the question line");
    Assert.ok(!holdsToken(JSON.stringify(got.r)), "not in the result");
    Assert.ok(!holdsToken(JSON.stringify(AgentGate.log)), "not in :mcp log");
    Assert.ok(!holdsToken(shownNoticeText()), "not in a notice");
    // A refused token and a failed request say so without it.
    const refused = await callAsked(c, {
      service: "gh",
      operation: "listPets",
      args: { case: "status", code: 401 },
    });
    Assert.equal(
      refused.r.result?.problem,
      "the token was refused (401): tell the user to run :api token gh to set it again",
    );
    Assert.ok(!holdsToken(JSON.stringify(refused.r)));
    Assert.ok(!holdsToken(consoleText()), "no console line holds the token");
    c.close();
  });
});

add_task(async function a_token_service_asks_once_under_a_grant() {
  await withApis({ apis: tokenEntry("gh") + tokenEntry("gh2") }, async () => {
    await storeToken("gh");
    await storeToken("gh2");
    const c = await agentClient();
    // A grant made on a find covers finds, not the token service's reads.
    const findId = c.request("agent-api-find", {});
    AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
    await c.response(findId);
    const listed = await c.call("agent-api-find", {});
    Assert.deepEqual(
      (listed.result as unknown as { services: { name: string; token: boolean }[] }).services.map(
        (s) => [s.name, s.token],
      ),
      [
        ["gh", true],
        ["gh2", true],
      ],
      "the list says a token is set, under the grant",
    );
    // y: that read only.
    const once = await callAsked(c, { service: "gh", operation: "listPets" });
    Assert.equal(once.r.result?.status, 200);
    Assert.equal(once.q.tool, "vimma_api_call", "asked under the grant");
    // a: the service for the rest of the grant.
    const id = c.request("agent-api-call", { service: "gh", operation: "listPets" });
    const q = await question();
    AgentGate.answer(q.id, { kind: "grant", minutes: null });
    Assert.equal((await c.response(id)).result?.status, 200);
    await waitUntil(
      () => shownNoticeText().includes("may read gh with your token until its grant ends"),
      "a notice says what a covers",
    );
    const covered = await c.call("agent-api-call", { service: "gh", operation: "listPets" });
    Assert.equal(covered.result?.status, 200, "the next read of gh runs unasked");
    // Another token service still asks.
    const otherId = c.request("agent-api-call", { service: "gh2", operation: "listPets" });
    const other = await question();
    Assert.equal(other.what.service, "gh2", "gh2's first read asks");
    AgentGate.answer(other.id, { kind: "deny" });
    Assert.equal((await c.response(otherId)).error?.code, "denied");
    // A new connection asks again.
    c.close();
    const d = await agentClient();
    const findAgain = d.request("agent-api-find", {});
    AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
    await d.response(findAgain);
    const again = d.request("agent-api-call", { service: "gh", operation: "listPets" });
    const asked = await question();
    Assert.equal(asked.what.service, "gh", "asked again on a new connection");
    AgentGate.answer(asked.id, { kind: "deny" });
    await d.response(again);
    d.close();
  });
});

// docs/specs/agent-one-question.md behaviour 2 (security.md M117): in the mode `start` the first
// question names the token services its `a` covers, and their reads then ask nothing; a service
// with no token stored is not named, and `y` covers nothing.
add_task(async function the_start_question_names_the_token_services_its_a_covers() {
  McpHost._askForTests = "start";
  try {
    await withApis({ apis: tokenEntry("gh") + tokenEntry("gh2") }, async () => {
      await storeToken("gh");
      const c = await agentClient();
      const findId = c.request("agent-api-find", {});
      const start = await question();
      Assert.deepEqual(start.start?.tokens, ["gh"], "the service with a stored token, alone");
      AgentGate.answer(start.id, { kind: "grant", minutes: null });
      await c.response(findId);
      const read = await c.call("agent-api-call", { service: "gh", operation: "listPets" });
      Assert.equal(read.result?.status, 200, "its read runs under the grant");
      Assert.equal(AgentGate.waiting.length, 0, "unasked");
      // A token stored during the grant was not named: its first read asks.
      await storeToken("gh2");
      const otherId = c.request("agent-api-call", { service: "gh2", operation: "listPets" });
      const other = await question();
      Assert.equal(other.what.service, "gh2", "gh2's first read asks");
      AgentGate.answer(other.id, { kind: "deny" });
      await c.response(otherId);
      c.close();
      // y on the start question covers nothing.
      const d = await agentClient();
      const again = d.request("agent-api-find", {});
      const asked = await question();
      Assert.deepEqual(asked.start?.tokens, ["gh", "gh2"], "both named now");
      AgentGate.answer(asked.id, { kind: "once" });
      await d.response(again);
      const readId = d.request("agent-api-call", { service: "gh", operation: "listPets" });
      const q = await question();
      Assert.equal(q.what.service, "gh", "after y the read asks");
      AgentGate.answer(q.id, { kind: "deny" });
      await d.response(readId);
      d.close();
    });
  } finally {
    McpHost._askForTests = "sends";
  }
});

// Delivery 6: a write of a token service asks every time, even once `a` covers the service's
// reads, and its question says the token goes with it. A token removed while the question waits
// sends nothing after the yes (behaviour 18).
add_task(async function a_write_asks_under_the_cover_and_a_token_gone_meanwhile_sends_nothing() {
  await withApis({ apis: tokenEntry("gh") }, async () => {
    await storeToken("gh");
    const c = await agentClient();
    const id = c.request("agent-api-call", { service: "gh", operation: "listPets" });
    AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
    Assert.equal((await c.response(id)).result?.status, 200);
    const write = { service: "gh", operation: "addPet", body: { name: "Rex" } };
    const sent = await callAsked(c, write);
    Assert.equal(sent.q.what.token, true, "the write's question says the token goes with it");
    Assert.ok(sent.q.what.write, "asked as a write under the cover");
    Assert.equal(sent.r.result?.status, 200);
    const echoed = String(sent.r.result?.body ?? "");
    Assert.ok(!holdsToken(echoed), "the echo of the write's Authorization is scrubbed");
    Assert.stringContains(echoed, "Bearer [token]");
    const before = (await served()).count;
    const waitId = c.request("agent-api-call", write);
    const q = await question();
    await ApiHost.forgetToken("gh");
    AgentGate.answer(q.id, { kind: "once" });
    const r = await c.response(waitId);
    Assert.equal(r.error?.code, "failed");
    Assert.stringContains(r.error?.message ?? "", "nothing was sent");
    Assert.equal((await served()).count, before, "nothing was sent");
    c.close();
  });
});

const { requestView } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);

/** Every place a call's address is shown or kept, as text: the checks below look in each. */
async function shownEverywhere(q: AskedQuestion, r: unknown) {
  return {
    question: JSON.stringify(q),
    "question line": document.getElementById("vimma-agent-prompt")?.textContent ?? "",
    ":mcp request": JSON.stringify(requestView(q)),
    result: JSON.stringify(r),
    ":mcp log": JSON.stringify(AgentGate.log),
    notice: shownNoticeText(),
    console: consoleText(),
  };
}

// Behaviour 53, decision 46: `token_query` sends the token as that query parameter, which only
// the service sees: every address Vimma shows or keeps reads `[token]` in its place, an agent's
// argument of that name is refused, and a reply, a redirect's target or a next page that echoes
// it has it scrubbed. The request carries no referrer and leaves no history.
add_task(
  async function a_query_token_is_redacted_in_every_question_notice_log_row_result_and_error() {
    await withApis({ apis: tokenEntry("gq", 'token_query = "key"\n') }, async () => {
      await storeToken("gq");
      const c = await agentClient();
      const sentUrl = `${SERVICE}?case=echo&key=${encodeURIComponent(TOKEN)}`;
      const shownUrl = `${SERVICE}?case=echo&key=[token]`;

      const read = await callAsked(c, {
        service: "gq",
        operation: "listPets",
        args: { case: "echo" },
      });
      Assert.equal((await served()).key, TOKEN, "the service got the token in its parameter");
      Assert.equal((await served()).authorization, "", "and no Authorization header");
      Assert.equal(read.q.what.url, shownUrl, "the question shows [token] in its place");
      Assert.equal(read.q.what.token, true, "and says the token goes with it");
      Assert.stringContains(String(read.r.result?.header), `GET ${shownUrl} → 200`);
      const echoed = JSON.parse(String(read.r.result?.body).split("\n")[1]);
      Assert.equal(echoed.query, "[token]", "the echo is scrubbed");
      Assert.stringContains(String(read.r.result?.next), "[token]", "the next page too");
      await waitUntil(() => AgentGate.log.length > 0, "the call is logged");
      for (const [where, text] of Object.entries(await shownEverywhere(read.q, read.r))) {
        Assert.ok(!holdsToken(text), `not in the ${where}`);
      }
      Assert.stringContains(JSON.stringify(AgentGate.log), shownUrl, "the log row has [token]");

      // A write's question, its notice and its row.
      const write = await callAsked(c, {
        service: "gq",
        operation: "addPet",
        body: { name: "Rex" },
      });
      Assert.equal(write.q.what.url, `${SERVICE}?key=[token]`);
      Assert.equal((await served()).key, TOKEN);
      for (const [where, text] of Object.entries(await shownEverywhere(write.q, write.r))) {
        Assert.ok(!holdsToken(text), `the write: not in the ${where}`);
      }

      // A redirect whose target echoes the token, a refused token, a failure and a slow reply.
      const away = await callAsked(c, {
        service: "gq",
        operation: "listPets",
        args: { case: "away" },
      });
      Assert.equal(away.r.result?.status, 302);
      Assert.stringContains(String(away.r.result?.body), "t=[token]", "the target is scrubbed");
      Assert.equal((await served()).elsewhere, 0, "nothing reached the redirect's target");
      const refused = await callAsked(c, {
        service: "gq",
        operation: "listPets",
        args: { case: "status", code: 401 },
      });
      Assert.equal(
        refused.r.result?.problem,
        "the token was refused (401): tell the user to run :api token gq to set it again",
      );
      const failed = await callAsked(c, {
        service: "gq",
        operation: "listPets",
        args: { case: "status", code: 500 },
      });
      const before = ApiHost.limits.callTimeoutMs;
      ApiHost.limits.callTimeoutMs = 1000;
      let slow;
      try {
        slow = await callAsked(c, { service: "gq", operation: "listPets", args: { case: "slow" } });
      } finally {
        ApiHost.limits.callTimeoutMs = before;
      }
      Assert.stringContains(slow.r.error?.message ?? "", "did not answer within 1 s");
      for (const got of [away, refused, failed, slow]) {
        for (const [where, text] of Object.entries(await shownEverywhere(got.q, got.r))) {
          Assert.ok(!holdsToken(text), `${got.q.what.url}: not in the ${where}`);
        }
      }

      // The agent cannot set the parameter, so it can neither read nor replace the token.
      const own = await c.call("agent-api-call", {
        service: "gq",
        operation: "listPets",
        args: { key: "mine" },
      });
      Assert.equal(
        own.error?.message,
        "key is the service's token parameter, which Vimma sets; leave it out",
      );

      // No referrer, and the address with the token is in no history.
      const headers = await callAsked(c, {
        service: "gq",
        operation: "listPets",
        args: { case: "headers" },
      });
      Assert.equal(JSON.parse(String(headers.r.result?.body).split("\n")[1]).referer, "");
      Assert.ok(!(await PlacesUtils.history.hasVisits(sentUrl)), "no visit with the token");
      Assert.ok(!(await PlacesUtils.history.hasVisits(shownUrl)), "no visit at all");
      Assert.ok(!holdsToken(consoleText()), "no console line holds the token");
      c.close();
    });
  },
);

const PAIR = "ann:s3cret/+=~Pw";
const PASSWORD = "s3cret/+=~Pw";

/** Whether `text` holds the pair, the password or the encoded form in a spelling a check could miss. */
const holdsBasic = (text: string) =>
  [PAIR, PASSWORD, btoa(PAIR)].some(
    (s) =>
      text.includes(s) ||
      text.includes(encodeURIComponent(s)) ||
      text.includes(s.replaceAll("/", "\\/")),
  );

// Behaviour 53, decision 46: `auth = "basic"` sends `Authorization: Basic` made from the user
// name and password `:api token` took as `user:password`; the pair, the password and the encoded
// form are each scrubbed from a reply, a next page and a redirect's target.
add_task(async function basic_authentication_is_sent_and_scrubbed_in_each_form() {
  await withApis(
    { apis: tokenEntry("gb").replace('auth = "token"', 'auth = "basic"') },
    async ({ dir }) => {
      const s = ApiHost.service("gb") as { origin: string };
      // The field says what it takes.
      await runCommandLine("api token gb");
      await waitUntil(() => fieldBox() && !fieldBox()?.hidden, "the field opens");
      Assert.stringContains(fieldBox()?.textContent ?? "", "user name:password for gb");
      EventUtils.synthesizeKey("KEY_Escape");
      await waitUntil(() => fieldBox()?.hidden, "the field closes");
      // The field takes a user name and a password, with a colon between.
      const bad = await ApiHost.storeToken("gb", "ann", s.origin);
      Assert.ok(bad.error, "a value without a colon is refused");
      Assert.stringContains(bad.text, "user name:password");
      Assert.ok(!(await ApiHost.hasToken("gb")), "nothing was stored");
      const said = await ApiHost.storeToken("gb", PAIR, s.origin);
      Assert.ok(!said.error, said.text);
      Assert.ok(!holdsBasic(said.text), "the notice holds none of it");

      const c = await agentClient();
      for (const as of ["json", "text"]) {
        const got = await callAsked(c, {
          service: "gb",
          operation: "listPets",
          args: { case: "echo", as },
        });
        Assert.equal(got.q.what.token, true, "the question says the user's sign-in goes with it");
        Assert.equal((await served()).authorization, `Basic ${btoa(PAIR)}`, "sent as basic");
        for (const [where, text] of Object.entries(await shownEverywhere(got.q, got.r))) {
          Assert.ok(!holdsBasic(text), `${as}: not in the ${where}`);
        }
        Assert.stringContains(String(got.r.result?.next), "[token]", `${as}: the next page`);
        if (as === "json") {
          const echoed = JSON.parse(String(got.r.result?.body).split("\n")[1]);
          Assert.equal(echoed.authorization, "Basic [token]", "the encoded form");
          Assert.equal(echoed.pair, "[token]", "the pair");
          Assert.equal(echoed.password, "[token]", "the password");
          Assert.equal(echoed.user, "ann", "the user name alone is no secret");
        }
      }
      const away = await callAsked(c, {
        service: "gb",
        operation: "listPets",
        args: { case: "away" },
      });
      Assert.ok(!holdsBasic(JSON.stringify(away.r)), "the redirect's target is scrubbed");
      Assert.equal((await served()).elsewhere, 0, "nothing reached the redirect's target");
      // The agent's list says the service signs in, as a token service does.
      const findId = c.request("agent-api-find", {});
      AgentGate.answer((await question()).id, { kind: "once" });
      const listed = await c.response(findId);
      Assert.deepEqual(
        (listed.result as unknown as { services: { auth: string; token: boolean }[] }).services.map(
          (x) => [x.auth, x.token],
        ),
        [["token", true]],
      );
      // The pair is bound to basic authentication (the security review): a file changed to send
      // a token in a header or the address finds none, so the password never goes as a token.
      const before = (await served()).count;
      for (const more of ["", 'token_query = "key"\n']) {
        await writeApis(dir, tokenEntry("gb", more));
        await ConfigHost.reload();
        const asToken = await callAsked(c, { service: "gb", operation: "listPets" });
        Assert.stringContains(
          asToken.r.error?.message ?? "",
          'needs a token (auth = "token") and has none',
          more || "Bearer",
        );
      }
      // And a token stored for a token service is never sent as basic authentication.
      await storeToken("gb");
      await writeApis(dir, tokenEntry("gb").replace('auth = "token"', 'auth = "basic"'));
      await ConfigHost.reload();
      const asBasic = await callAsked(c, { service: "gb", operation: "listPets" });
      Assert.stringContains(
        asBasic.r.error?.message ?? "",
        'needs a user name and password (auth = "basic") and has none',
      );
      Assert.equal((await served()).count, before, "nothing was sent");
      c.close();
    },
  );
});

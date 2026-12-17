import { describe, test, expect } from "vitest";
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CONTROL_PROTOCOL,
  CONTROL_COMMANDS,
  RESERVED_COMMANDS,
  ERROR_CODES,
  MAX_LINE_LENGTH,
  validateMessage,
  tokensEqual,
  LineFramer,
  UPDATE_OUTCOMES,
  UPDATE_STAGES,
  CHAT_VIEWS,
  DOWNLOAD_SEGMENTS,
  SETUP_SCREENS,
  controlUpdateState,
} from "../src/control/control.ts";
import type { ValidateOptions } from "../src/control/control.ts";

const FIXTURES = fileURLToPath(new URL("../../../tests/contract/control/v1/", import.meta.url));
const files = readdirSync(FIXTURES).filter((f) => f.endsWith(".json"));
const fixture = (name: string) => JSON.parse(readFileSync(FIXTURES + name, "utf8"));

const TOKEN = "0123456789abcdef".repeat(4);
const NONCE = "fedcba9876543210".repeat(4);
const hello = (extra = {}) => ({ type: "hello", protocol: 1, nonce: NONCE, ...extra });
const req = (command: string, args: Record<string, unknown> = {}, id = 1) => ({
  type: "request",
  id,
  command,
  args,
});
const ok = (result: unknown, id = 1) => ({ type: "response", id, ok: true, result });
const errorsOf = (message: unknown, options?: ValidateOptions) =>
  validateMessage(message, options).errors;

describe("contract fixtures (tests/contract/control/v1)", () => {
  test("every message type has one valid and one invalid fixture", () => {
    const types = new Set(files.map((f) => f.replace(/\.(valid|invalid)\.json$/, "")));
    expect(types.size).toBeGreaterThanOrEqual(11);
    for (const type of types) {
      expect(files).toContain(`${type}.valid.json`);
      expect(files).toContain(`${type}.invalid.json`);
    }
    expect(files.length).toBe(types.size * 2);
  });

  test("challenge.valid's proof is HMAC-SHA256(token, vimma-server NUL nonce)", () => {
    const { nonce } = fixture("hello.valid.json").message;
    const { token } = fixture("auth.valid.json").message;
    const { proof } = fixture("challenge.valid.json").message;
    const mac = (text: string) => createHmac("sha256", token).update(text).digest("hex");
    expect(mac(`vimma-server\0${nonce}`)).toBe(proof);
    expect(mac(nonce)).not.toBe(proof); // domain-separated
  });

  test.each(files)("%s validates as its name says", (name) => {
    const { kind, command, message } = fixture(name);
    const result = validateMessage(message, { kind, command });
    if (name.endsWith(".valid.json")) {
      expect(result.errors).toEqual([]);
      expect(result.valid).toBe(true);
    } else {
      expect(result.valid).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    }
  });
});

describe("constants", () => {
  test("protocol version 1 with the commands of ADR-007", () => {
    expect(CONTROL_PROTOCOL).toBe(1);
    expect([...CONTROL_COMMANDS]).toEqual(["send-keys", "state", "open", "reload-theme"]);
    expect([...RESERVED_COMMANDS]).toEqual(["list-tabs", "screenshot", "reload-config"]);
    expect(ERROR_CODES).toContain("not-implemented");
    expect(ERROR_CODES).toContain("busy");
    expect(MAX_LINE_LENGTH).toBe(1024 * 1024);
  });
});

describe("validateMessage: envelopes", () => {
  test.each([
    ["a string", "hello"],
    ["null", null],
    ["an array", []],
  ])("rejects %s", (_, value) => {
    expect(errorsOf(value)).toEqual(["message must be a JSON object"]);
  });

  test("infers the kind from type and rejects an unknown type", () => {
    expect(validateMessage(hello()).valid).toBe(true);
    expect(errorsOf({ type: "goodbye" })).toEqual(['unknown message type "goodbye"']);
  });

  // Regression (found by the fuzzer, seed 31429): the error message stringified `type`, which
  // throws for an object whose toString is not a function, as JSON.parse can make.
  test("a type that is not a string is an error, never a throw", () => {
    for (const text of ['{"type":{"toString":0}}', '{"type":{"valueOf":{}}}', '{"type":[]}']) {
      expect(validateMessage(JSON.parse(text)).valid, text).toBe(false);
    }
    expect(errorsOf({ type: 7 })).toEqual(["unknown message type 7"]);
  });

  test("a kind that disagrees with type is an error", () => {
    expect(errorsOf(req("state"), { kind: "response" })).toContain('type must be "response"');
  });

  test("hello: protocol a positive integer and a 64-hex nonce; never the token", () => {
    expect(errorsOf(hello({ protocol: 0 }))).toEqual(["protocol must be an integer >= 1"]);
    expect(errorsOf(hello({ extra: 1 }))).toEqual(['unknown field "extra"']);
    expect(errorsOf(hello({ token: TOKEN }))).toEqual(['unknown field "token"']);
    expect(errorsOf(hello({ nonce: undefined }))).toEqual([
      "nonce must be 64 lowercase hex characters",
    ]);
    expect(errorsOf(hello({ nonce: NONCE.toUpperCase() }))).toEqual([
      "nonce must be 64 lowercase hex characters",
    ]);
  });

  test("challenge: a 64-hex proof; extra fields allowed", () => {
    const proof = "ab".repeat(32);
    expect(errorsOf({ type: "challenge", protocol: 1, proof, more: 1 })).toEqual([]);
    expect(errorsOf({ type: "challenge", protocol: 1 })).toEqual([
      "proof must be 64 lowercase hex characters",
    ]);
    expect(errorsOf({ type: "challenge", protocol: 1.5, proof })).toEqual([
      "protocol must be an integer >= 1",
    ]);
  });

  test("auth: exactly a 64-hex token", () => {
    expect(errorsOf({ type: "auth", token: TOKEN })).toEqual([]);
    expect(errorsOf({ type: "auth", token: TOKEN.toUpperCase() })).toEqual([
      "token must be 64 lowercase hex characters",
    ]);
    expect(errorsOf({ type: "auth", token: TOKEN, nonce: NONCE })).toEqual([
      'unknown field "nonce"',
    ]);
  });

  test("request ids are integers in 1..2^53-1", () => {
    for (const id of [0, -1, 1.5, "1", null, 2 ** 53]) {
      expect(errorsOf(req("state", {}, id as any))).toEqual([
        "id must be an integer from 1 to 2^53-1",
      ]);
    }
    expect(errorsOf(req("state", {}, 2 ** 53 - 1))).toEqual([]);
  });

  test("request args must be an object", () => {
    expect(errorsOf({ type: "request", id: 1, command: "state" })).toEqual([
      "args must be an object",
    ]);
  });

  test("reserved commands are valid requests with any args", () => {
    for (const command of RESERVED_COMMANDS) {
      expect(errorsOf(req(command, { anything: 1 }))).toEqual([]);
    }
  });

  test("responses need ok and exactly one of result and error", () => {
    expect(errorsOf({ type: "response", id: 1, ok: true })).toEqual([
      "ok: true needs result and no error",
    ]);
    expect(errorsOf({ type: "response", id: 1, ok: false, result: {} })).toEqual([
      "ok: false needs error and no result",
    ]);
    expect(errorsOf({ type: "response", id: 1, ok: "yes", result: {} })).toContain(
      "ok must be a boolean",
    );
  });

  test("response id may be null (handshake errors) but not missing", () => {
    const error = { code: "unauthorized", message: "bad token" };
    expect(errorsOf({ type: "response", id: null, ok: false, error })).toEqual([]);
    expect(errorsOf({ type: "response", ok: false, error })).toEqual([
      "id must be an integer from 1 to 2^53-1 or null",
    ]);
  });

  test.each(ERROR_CODES)("error code %s is accepted", (code) => {
    // A protocol 2 denial also says why (control-v2.test.ts).
    const error = { code, message: "m", ...(code === "denied" ? { reason: "user" } : {}) };
    expect(errorsOf({ type: "response", id: 1, ok: false, error })).toEqual([]);
  });

  test("error must be an object without extra fields", () => {
    expect(errorsOf({ type: "response", id: 1, ok: false, error: "boom" })).toEqual([
      "error must be an object",
    ]);
    const error = { code: "failed", message: "m", stack: "x" };
    expect(errorsOf({ type: "response", id: 1, ok: false, error })).toEqual([
      'unknown field "error.stack"',
    ]);
  });

  test("error needs a string message", () => {
    expect(
      errorsOf({ type: "response", id: 1, ok: false, error: { code: "failed", message: 3 } }),
    ).toEqual(["error.message must be a string"]);
  });

  test("welcome needs app and version strings and allows extra fields", () => {
    expect(errorsOf({ type: "welcome", protocol: 1, app: "Vimma" })).toEqual([
      "version must be a string",
    ]);
    expect(errorsOf({ type: "welcome", protocol: 1, app: "Vimma", version: "1" })).toEqual([]);
  });
});

describe("validateMessage: send-keys", () => {
  test.each(["ctrl+b c", "g t", "esc", "shift+t", "  ctrl+b\tc  "])("accepts %j", (keys) => {
    expect(errorsOf(req("send-keys", { keys }))).toEqual([]);
  });

  test.each([
    ["", "keys must contain 1 to 256 chords"],
    ["   ", "keys must contain 1 to 256 chords"],
    [Array(257).fill("j").join(" "), "keys must contain 1 to 256 chords"],
    ["prefix+c", 'keys: "prefix+c" is not a chord'],
    ["<leader>", 'keys: "<leader>" is not a chord'],
  ])("rejects %j", (keys, message) => {
    expect(errorsOf(req("send-keys", { keys }))).toEqual([message]);
  });

  test("keys must be a string and nothing else is allowed", () => {
    expect(errorsOf(req("send-keys", { keys: 1 }))).toEqual(["keys must be a string"]);
    expect(errorsOf(req("send-keys", { keys: "j", count: 2 }))).toEqual([
      'unknown field "args.count"',
    ]);
  });

  test("result is a non-negative integer count", () => {
    expect(errorsOf(ok({ sent: 0 }), { command: "send-keys" })).toEqual([]);
    expect(errorsOf(ok({ sent: -1 }), { command: "send-keys" })).toEqual([
      "result.sent must be an integer >= 0",
    ]);
  });

  test("dialog, when present, is true: a key opened a dialog that waits for its answer", () => {
    expect(errorsOf(ok({ sent: 1, dialog: true }), { command: "send-keys" })).toEqual([]);
    for (const dialog of [false, "yes", 1, null]) {
      expect(errorsOf(ok({ sent: 1, dialog }), { command: "send-keys" })).toEqual([
        "result.dialog must be true when present",
      ]);
    }
  });
});

describe("validateMessage: open", () => {
  test.each([
    "https://example.com/",
    "http://localhost:8080/x?y#z",
    "file:///tmp/a.html",
    "about:blank",
  ])("accepts %s", (url) => {
    expect(errorsOf(req("open", { url }))).toEqual([]);
  });

  test.each([
    ["javascript:alert(1)", "url scheme must be http, https, file or about"],
    ["JavaScript:alert(1)", "url scheme must be http, https, file or about"],
    ["data:text/html,hi", "url scheme must be http, https, file or about"],
    ["example.com", "url must be an absolute URL"],
    ["", "url must be an absolute URL"],
    ["https://a/\n", "url must not contain control characters or spaces"],
    ["https://" + "a".repeat(65536), "url must be at most 65536 characters"],
  ])("rejects %j", (url, message) => {
    expect(errorsOf(req("open", { url }))).toEqual([message]);
  });

  test("where is tab or current", () => {
    expect(errorsOf(req("open", { url: "about:blank", where: "current" }))).toEqual([]);
    expect(errorsOf(req("open", { url: "about:blank", where: "window" }))).toEqual([
      'where must be "tab" or "current"',
    ]);
  });

  test("result is a tab id string", () => {
    expect(errorsOf(ok({ tab: "1" }), { command: "open" })).toEqual([]);
    expect(errorsOf(ok({}), { command: "open" })).toEqual(["result.tab must be a string"]);
  });
});

describe("validateMessage: reload-theme", () => {
  test("takes no args", () => {
    expect(errorsOf(req("reload-theme"))).toEqual([]);
    expect(errorsOf(req("reload-theme", { path: "/tmp/colors.toml" }))).toEqual([
      'unknown field "args.path"',
    ]);
  });

  test("result says whether the colours changed", () => {
    expect(errorsOf(ok({ changed: false }), { command: "reload-theme" })).toEqual([]);
    expect(errorsOf(ok({ changed: true, extra: 1 }), { command: "reload-theme" })).toEqual([]);
    expect(errorsOf(ok({}), { command: "reload-theme" })).toEqual([
      "result.changed must be a boolean",
    ]);
  });
});

describe("validateMessage: state", () => {
  const state = {
    mode: "normal",
    pending: null,
    workspace: null,
    tabs: [{ id: "1", url: "about:blank", title: "", selected: true }],
    panes: null,
  };

  test("accepts M0 state and ignores unknown fields", () => {
    expect(errorsOf(ok(state), { command: "state" })).toEqual([]);
    expect(errorsOf(ok({ ...state, future: [1] }), { command: "state" })).toEqual([]);
    expect(errorsOf(ok({ ...state, workspace: "work", panes: {} }), { command: "state" })).toEqual(
      [],
    );
  });

  test("a sleeping tab is listed asleep: true; the field is true or left out (tab-sleep, 15)", () => {
    const tab = { id: "{uuid}", url: "https://example.com/", title: "Example", selected: false };
    const with_ = (extra: Record<string, unknown>) => ({
      ...state,
      tabs: [...state.tabs, { ...tab, ...extra }],
    });
    expect(errorsOf(ok(with_({})), { command: "state" })).toEqual([]);
    expect(errorsOf(ok(with_({ asleep: true })), { command: "state" })).toEqual([]);
    for (const asleep of [false, "yes", 1, null]) {
      expect(errorsOf(ok(with_({ asleep })), { command: "state" })).toEqual([
        "result.tabs[1].asleep must be true when present",
      ]);
    }
  });

  test("a temporary tab is listed temporary: true; the field is true or left out (#1602)", () => {
    // docs/specs/temporary-containers.md, decision 17.
    const tab = { id: "7", url: "https://example.com/", title: "Example", selected: false };
    const with_ = (extra: Record<string, unknown>) => ({
      ...state,
      tabs: [...state.tabs, { ...tab, ...extra }],
    });
    expect(errorsOf(ok(with_({ temporary: true })), { command: "state" })).toEqual([]);
    for (const temporary of [false, "yes", 1, null]) {
      expect(errorsOf(ok(with_({ temporary })), { command: "state" })).toEqual([
        "result.tabs[1].temporary must be true when present",
      ]);
    }
  });

  test("reports each broken field", () => {
    const broken = {
      mode: 1,
      pending: 2,
      workspace: 3,
      tabs: [{ id: 1, url: null, title: null, selected: "yes" }, "x"],
    };
    expect(errorsOf(ok(broken), { command: "state" })).toEqual([
      "result.mode must be one of normal, insert, visual, command, hint, element, help, panel, resize, index",
      "result.pending must be a string or null",
      "result.workspace must be a string or null",
      "result.tabs[0].id must be a string",
      "result.tabs[0].url must be a string",
      "result.tabs[0].title must be a string",
      "result.tabs[0].selected must be a boolean",
      "result.tabs[1] must be an object",
      "result.panes must be present (null before split view)",
    ]);
  });

  // docs/specs/m6a-updater.md, decision 41: the update check's outcome and how far the update
  // got, so a script (sub-PR 5's e2e scenario) can wait until it is staged.
  test("update, when present, is the update check's outcome and stage (m6a-updater)", () => {
    const update = {
      enabled: true,
      installType: "tarball",
      outcome: "offer",
      checkedAt: 1_793_000_000_000,
      offer: { version: "0.3.1", buildId: "20261101031500", urgent: false },
      stage: "staged",
    };
    expect(errorsOf(ok({ ...state, update }), { command: "state" })).toEqual([]);
    const none = { ...update, installType: null, outcome: "never", checkedAt: null, offer: null };
    expect(
      errorsOf(ok({ ...state, update: { ...none, stage: "none" } }), { command: "state" }),
    ).toEqual([]);
    expect(errorsOf(ok({ ...state, update: null }), { command: "state" })).toEqual([
      "result.update must be an object",
    ]);
    const broken = {
      enabled: "yes",
      installType: 3,
      outcome: "maybe",
      checkedAt: -1,
      offer: { version: 1, buildId: null, urgent: "no" },
      stage: "done",
    };
    expect(errorsOf(ok({ ...state, update: broken }), { command: "state" })).toEqual([
      "result.update.enabled must be a boolean",
      "result.update.installType must be a string or null",
      `result.update.outcome must be one of ${UPDATE_OUTCOMES.join(", ")}`,
      "result.update.checkedAt must be a non-negative integer or null",
      "result.update.offer.version must be a string",
      "result.update.offer.buildId must be a string",
      "result.update.offer.urgent must be a boolean",
      `result.update.stage must be one of ${UPDATE_STAGES.join(", ")}`,
    ]);
    expect(
      errorsOf(ok({ ...state, update: { ...update, offer: [] } }), { command: "state" }),
    ).toEqual(["result.update.offer must be an object or null"]);
    expect(
      errorsOf(ok({ ...state, update: { ...update, checkedAt: 1.5 } }), { command: "state" }),
    ).toEqual(["result.update.checkedAt must be a non-negative integer or null"]);
  });

  // #981: what is on screen for a moment, as flags and counts, so a script waits for it rather
  // than for a time; never text (security.md S9).
  test("notice, prompt, chat and agent, when present, are flags and counts only", () => {
    const chat = { view: "models", rows: 1, entries: 0, question: null };
    expect(errorsOf(ok({ ...state, notice: true, chat }), { command: "state" })).toEqual([]);
    expect(errorsOf(ok({ ...state, notice: false, chat: null }), { command: "state" })).toEqual([]);
    const asked = { ...chat, view: "chat", rows: 0, entries: 8, question: { armed: true } };
    expect(errorsOf(ok({ ...state, chat: asked }), { command: "state" })).toEqual([]);
    expect(
      errorsOf(ok({ ...state, notice: "agent: found claude", chat: [] }), { command: "state" }),
    ).toEqual(["result.notice must be a boolean", "result.chat must be an object or null"]);
    const broken = { view: "page", rows: -1, entries: 1.5, question: { armed: "yes", text: "" } };
    expect(errorsOf(ok({ ...state, chat: broken }), { command: "state" })).toEqual([
      `result.chat.view must be one of ${CHAT_VIEWS.join(", ")}`,
      "result.chat.rows must be a non-negative integer",
      "result.chat.entries must be a non-negative integer",
      'unknown field "result.chat.question.text"',
      "result.chat.question.armed must be a boolean",
    ]);
    // An allow-list: a field added later (a row's label, the question's text) reaches the socket
    // only by a change here.
    expect(
      errorsOf(ok({ ...state, chat: { ...chat, title: "Ostoskori" } }), { command: "state" }),
    ).toEqual(['unknown field "result.chat.title"']);
    // The prompt line (a y/N question, a rename, a line of text): open or not, never its text.
    expect(errorsOf(ok({ ...state, prompt: true }), { command: "state" })).toEqual([]);
    expect(errorsOf(ok({ ...state, prompt: "y send · n cancel" }), { command: "state" })).toEqual([
      "result.prompt must be a boolean",
    ]);
    // The status bar's agent segment: `◇ agent`, `◇ agent 2?`, `◇ agent ·` (vimma-mcp 24).
    expect(errorsOf(ok({ ...state, agent: null }), { command: "state" })).toEqual([]);
    expect(
      errorsOf(ok({ ...state, agent: { waiting: 1, ran: false, armed: false } }), {
        command: "state",
      }),
    ).toEqual([]);
    expect(
      errorsOf(ok({ ...state, agent: { waiting: "1?", ran: 1, armed: true, conn: "claude" } }), {
        command: "state",
      }),
    ).toEqual([
      'unknown field "result.agent.conn"',
      "result.agent.waiting must be a non-negative integer",
      "result.agent.ran must be a boolean",
    ]);
    expect(errorsOf(ok({ ...state, agent: [] }), { command: "state" })).toEqual([
      "result.agent must be an object or null",
    ]);
    const hidden = {
      ...state,
      private: true,
      tabs: [{ id: "1", url: null, title: null, selected: true }],
    };
    expect(errorsOf(ok({ ...hidden, notice: false, chat: null }), { command: "state" })).toEqual(
      [],
    );
    expect(errorsOf(ok({ ...hidden, chat }), { command: "state" })).toEqual([
      "result.chat must be null in a private window",
    ]);
  });

  // #1006: the agent question line's armed hint and the status bar's `↓` segment, as a flag and
  // a word from a closed list, so a script waits for them rather than for a time; never the
  // question, a file's name or its site (security.md S9).
  test("agent.armed is a flag, and downloads a word from a closed list or null", () => {
    const agent = (armed: unknown) => ({ waiting: 1, ran: false, armed });
    expect(errorsOf(ok({ ...state, agent: agent(true) }), { command: "state" })).toEqual([]);
    expect(errorsOf(ok({ ...state, agent: agent("y allow") }), { command: "state" })).toEqual([
      "result.agent.armed must be a boolean",
    ]);
    expect(
      errorsOf(ok({ ...state, agent: { waiting: 1, ran: false } }), { command: "state" }),
    ).toEqual(["result.agent.armed must be a boolean"]);

    expect(DOWNLOAD_SEGMENTS).toEqual(["progress", "paused", "done", "failed", "blocked"]);
    for (const downloads of [null, ...DOWNLOAD_SEGMENTS]) {
      expect(errorsOf(ok({ ...state, downloads }), { command: "state" })).toEqual([]);
    }
    const word = `result.downloads must be null or one of ${DOWNLOAD_SEGMENTS.join(", ")}`;
    for (const downloads of ["↓ done", "report.pdf", 1, true, { state: "done" }, []]) {
      expect(errorsOf(ok({ ...state, downloads }), { command: "state" })).toEqual([word]);
    }
    // A private window's downloads are part of its browsing: withheld, as its URLs and titles.
    const hidden = {
      ...state,
      private: true,
      tabs: [{ id: "1", url: null, title: null, selected: true }],
    };
    expect(errorsOf(ok({ ...hidden, downloads: null }), { command: "state" })).toEqual([]);
    expect(errorsOf(ok({ ...hidden, downloads: "done" }), { command: "state" })).toEqual([
      "result.downloads must be null in a private window",
    ]);
  });

  // #1006: whether live grep and the address bar's suggestion list have drawn all they will for
  // what was typed, as one flag each, so a script waits for them rather than for a time; never
  // the query, a count of matches or results, or a row (security.md S9).
  test("grep and urlbar are one flag each, or null", () => {
    for (const grep of [null, { busy: true }, { busy: false }]) {
      expect(errorsOf(ok({ ...state, grep }), { command: "state" })).toEqual([]);
    }
    for (const urlbar of [null, { settled: true }, { settled: false }]) {
      expect(errorsOf(ok({ ...state, urlbar }), { command: "state" })).toEqual([]);
    }
    for (const grep of ["credit", 7, true, [], { busy: "yes" }, {}]) {
      expect(errorsOf(ok({ ...state, grep }), { command: "state" })).not.toEqual([]);
    }
    expect(
      errorsOf(ok({ ...state, grep: { busy: false, rows: 7 } }), { command: "state" }),
    ).toEqual(['unknown field "result.grep.rows"']);
    expect(errorsOf(ok({ ...state, grep: { busy: 0 } }), { command: "state" })).toEqual([
      "result.grep.busy must be a boolean",
    ]);
    expect(errorsOf(ok({ ...state, grep: "credit" }), { command: "state" })).toEqual([
      "result.grep must be an object or null",
    ]);
    expect(
      errorsOf(ok({ ...state, urlbar: { settled: true, text: "about:blank" } }), {
        command: "state",
      }),
    ).toEqual(['unknown field "result.urlbar.text"']);
    expect(errorsOf(ok({ ...state, urlbar: { settled: 1 } }), { command: "state" })).toEqual([
      "result.urlbar.settled must be a boolean",
    ]);
    expect(errorsOf(ok({ ...state, urlbar: 1 }), { command: "state" })).toEqual([
      "result.urlbar must be an object or null",
    ]);
    // A private window's search and typing are part of its browsing: withheld, as its URLs.
    const hidden = {
      ...state,
      private: true,
      tabs: [{ id: "1", url: null, title: null, selected: true }],
    };
    expect(errorsOf(ok({ ...hidden, grep: null, urlbar: null }), { command: "state" })).toEqual([]);
    expect(
      errorsOf(ok({ ...hidden, grep: { busy: false }, urlbar: { settled: true } }), {
        command: "state",
      }),
    ).toEqual([
      "result.grep must be null in a private window",
      "result.urlbar must be null in a private window",
    ]);
  });

  // #1006: whether the selected tab's PDF viewer has drawn every page in view, as one flag, so a
  // script waits for that rather than for a time; never the page, the page count, the title or
  // the outline (security.md S9).
  test("pdf is one flag, or null", () => {
    for (const pdf of [null, { drawn: true }, { drawn: false }]) {
      expect(errorsOf(ok({ ...state, pdf }), { command: "state" })).toEqual([]);
    }
    for (const pdf of ["report.pdf", 3, true, [], { drawn: "yes" }, {}]) {
      expect(errorsOf(ok({ ...state, pdf }), { command: "state" })).not.toEqual([]);
    }
    expect(errorsOf(ok({ ...state, pdf: { drawn: true, page: 3 } }), { command: "state" })).toEqual(
      ['unknown field "result.pdf.page"'],
    );
    expect(errorsOf(ok({ ...state, pdf: { drawn: 1 } }), { command: "state" })).toEqual([
      "result.pdf.drawn must be a boolean",
    ]);
    expect(errorsOf(ok({ ...state, pdf: "Page three" }), { command: "state" })).toEqual([
      "result.pdf must be an object or null",
    ]);
    // A private window's documents are part of its browsing: withheld, as its URLs.
    const hidden = {
      ...state,
      private: true,
      tabs: [{ id: "1", url: null, title: null, selected: true }],
    };
    expect(errorsOf(ok({ ...hidden, pdf: null }), { command: "state" })).toEqual([]);
    expect(errorsOf(ok({ ...hidden, pdf: { drawn: true } }), { command: "state" })).toEqual([
      "result.pdf must be null in a private window",
    ]);
  });

  // #1298: the setup page's screen as drawn (welcome, a step's id, stop), a word from a closed
  // list, so an e2e scenario waits for the screen it photographs; never a choice, a search or a
  // line the step writes (security.md S9).
  test("setup is the screen drawn, as a fixed word, or null", () => {
    for (const setup of [
      null,
      { screen: "welcome" },
      { screen: "address_bar" },
      { screen: "stop" },
      { screen: "loading" },
    ]) {
      expect(errorsOf(ok({ ...state, setup }), { command: "state" })).toEqual([]);
    }
    for (const setup of ["welcome", 3, true, [], {}, { screen: 1 }, { screen: "ublock origin" }]) {
      expect(errorsOf(ok({ ...state, setup }), { command: "state" })).not.toEqual([]);
    }
    expect(
      errorsOf(ok({ ...state, setup: { screen: "stop", saved: 2 } }), { command: "state" }),
    ).toEqual(['unknown field "result.setup.saved"']);
    const hidden = {
      ...state,
      private: true,
      tabs: [{ id: "1", url: null, title: null, selected: true }],
    };
    expect(errorsOf(ok({ ...hidden, setup: null }), { command: "state" })).toEqual([]);
    expect(errorsOf(ok({ ...hidden, setup: { screen: "welcome" } }), { command: "state" })).toEqual(
      ["result.setup must be null in a private window"],
    );
  });

  // A client reads the error to see what it sent wrong: a setup that is no object says so, rather
  // than an unknown field for each of a string's characters, and a screen not in the list names
  // the screens there are.
  test("a setup that is no object, or names no screen, says what it must be", () => {
    for (const setup of ["welcome", 3, true, []]) {
      expect(errorsOf(ok({ ...state, setup }), { command: "state" })).toEqual([
        "result.setup must be an object or null",
      ]);
    }
    const screens = `result.setup.screen must be one of ${SETUP_SCREENS.join(", ")}`;
    for (const setup of [{}, { screen: 1 }, { screen: "ublock origin" }]) {
      expect(errorsOf(ok({ ...state, setup }), { command: "state" })).toEqual([screens]);
    }
  });

  // docs/specs/tutor.md: the tutorial's finished lessons and the steps ticked on the page shown,
  // as numbers and step ids from the lesson table, so an e2e scenario waits for a tick; never
  // the practice field's text or anything typed (security.md S9).
  test("tutor is the lessons done and the steps ticked, from closed lists, or null", () => {
    for (const tutor of [
      null,
      { done: [], ticked: [] },
      { done: [1, 2, 8], ticked: ["1.bottom", "1.top"] },
      { done: [], ticked: ["7.close", "8.delete"] },
      { done: [9, 10], ticked: ["9.find", "10.word"] },
      { done: [11], ticked: ["11.side", "11.bookmarks-close"] },
    ]) {
      expect(errorsOf(ok({ ...state, tutor }), { command: "state" })).toEqual([]);
    }
    for (const tutor of [
      "1",
      [],
      {},
      { done: [1] },
      { ticked: [] },
      { done: [0], ticked: [] },
      { done: [15], ticked: [] },
      // a reading lesson has no steps and is never finished (tutor.md decision 29)
      { done: [12], ticked: [] },
      { done: [1.5], ticked: [] },
      { done: ["1"], ticked: [] },
      { done: [2, 1], ticked: [] },
      { done: [1, 1], ticked: [] },
      { done: [], ticked: ["1.typed"] },
      { done: [], ticked: ["hello world"] },
      { done: [], ticked: [1] },
      { done: [], ticked: "1.top" },
    ]) {
      expect(
        errorsOf(ok({ ...state, tutor }), { command: "state" }),
        JSON.stringify(tutor),
      ).not.toEqual([]);
    }
    expect(
      errorsOf(ok({ ...state, tutor: { done: [], ticked: [], field: "x" } }), { command: "state" }),
    ).toEqual(['unknown field "result.tutor.field"']);
    const hidden = {
      ...state,
      private: true,
      tabs: [{ id: "1", url: null, title: null, selected: true }],
    };
    expect(errorsOf(ok({ ...hidden, tutor: null }), { command: "state" })).toEqual([]);
    expect(
      errorsOf(ok({ ...hidden, tutor: { done: [], ticked: [] } }), { command: "state" }),
    ).toEqual(["result.tutor must be null in a private window"]);
  });

  test("controlUpdateState keeps only the fields the protocol names (m6a-updater 41)", () => {
    const offer = {
      appVersion: "160.0",
      buildId: "20261101031500",
      displayVersion: "0.3.1",
      detailsUrl: "https://github.com/vimma-browser/vimma/releases/tag/v0.3.1",
      urgent: true,
      advisories: ["MFSA 2026-90"],
      assets: { tarball: { size: 1, sha512: "ab" } },
      marUrl: "https://github.com/vimma-browser/vimma/releases/download/v0.3.1/x.mar",
    };
    const status = {
      checkedAt: 1_793_000_000_000,
      okAt: 1_793_000_000_000,
      outcome: "offer",
      reason: null,
      offer,
      serial: "20261101031500",
      key: { id: "abc", slot: "primary" },
      refusals: 0,
      stage: "staged",
      enabled: true,
      from: "default",
    };
    const field = controlUpdateState(status, "tarball");
    expect(field).toEqual({
      enabled: true,
      installType: "tarball",
      outcome: "offer",
      checkedAt: 1_793_000_000_000,
      offer: { version: "0.3.1", buildId: "20261101031500", urgent: true },
      stage: "staged",
    });
    expect(errorsOf(ok({ ...state, update: field }), { command: "state" })).toEqual([]);
    // A refusal's reason, the manifest's serial and key, the URLs and advisories stay in
    // about:vimma: the field is what a script waits on, not the check's diagnostics.
    const refused = { ...status, outcome: "refused", reason: "bad signature", offer: null };
    expect(controlUpdateState({ ...refused, stage: "none" }, null)).toEqual({
      enabled: true,
      installType: null,
      outcome: "refused",
      checkedAt: 1_793_000_000_000,
      offer: null,
      stage: "none",
    });
    for (const checkedAt of [1.5, -1, Number.MAX_VALUE]) {
      expect(controlUpdateState({ ...status, checkedAt }, null).checkedAt).toBe(null);
    }
  });

  test("splits, when present, is a list of numbered splits (multiple-splits)", () => {
    const one = { number: 2, shown: true, focus: "1", zoomed: false, root: {} };
    expect(errorsOf(ok({ ...state, splits: [] }), { command: "state" })).toEqual([]);
    expect(errorsOf(ok({ ...state, splits: [one] }), { command: "state" })).toEqual([]);
    expect(errorsOf(ok({ ...state, splits: {} }), { command: "state" })).toEqual([
      "result.splits must be an array",
    ]);
    const bad = [1, { ...one, number: 0 }, { ...one, number: 1.5 }, { ...one, shown: "yes" }];
    expect(errorsOf(ok({ ...state, splits: bad }), { command: "state" })).toEqual([
      "result.splits[0] must be an object",
      "result.splits[1].number must be an integer from 1 to 9",
      "result.splits[2].number must be an integer from 1 to 9",
      "result.splits[3].shown must be a boolean",
    ]);
  });

  test("a private window's state withholds every url and title (private-workspace 8d)", () => {
    const hidden = { id: "1", url: null, title: null, selected: true };
    const priv = { ...state, private: true, workspace: "private", tabs: [hidden] };
    expect(errorsOf(ok(priv), { command: "state" })).toEqual([]);
    const leaked = { ...priv, tabs: [{ ...hidden, url: "https://a.example/", title: "A" }] };
    expect(errorsOf(ok(leaked), { command: "state" })).toEqual([
      "result.tabs[0].url must be null in a private window",
      "result.tabs[0].title must be null in a private window",
    ]);
    expect(errorsOf(ok({ ...state, private: "yes" }), { command: "state" })).toEqual([
      "result.private must be a boolean",
    ]);
    expect(errorsOf(ok({ ...state, private: false }), { command: "state" })).toEqual([]);
  });

  test("a tab's loading, when present, is a boolean, in a private window too", () => {
    const loading = { ...state.tabs[0], loading: true };
    expect(errorsOf(ok({ ...state, tabs: [loading] }), { command: "state" })).toEqual([]);
    const hidden = { id: "1", url: null, title: null, selected: true, loading: false };
    const priv = { ...state, private: true, workspace: "private", tabs: [hidden] };
    expect(errorsOf(ok(priv), { command: "state" })).toEqual([]);
    const broken = { ...state, tabs: [{ ...state.tabs[0], loading: "yes" }] };
    expect(errorsOf(ok(broken), { command: "state" })).toEqual([
      "result.tabs[0].loading must be a boolean",
    ]);
  });

  test("tabs must be an array with at most one selected tab", () => {
    expect(errorsOf(ok({ ...state, tabs: {} }), { command: "state" })).toEqual([
      "result.tabs must be an array",
    ]);
    const two = { ...state, tabs: [state.tabs[0], state.tabs[0]] };
    expect(errorsOf(ok(two), { command: "state" })).toEqual([
      "result.tabs must have at most one selected tab",
    ]);
  });

  test("result shapes are checked only when the command is known", () => {
    expect(errorsOf(ok({ anything: true }))).toEqual([]);
    expect(errorsOf(ok("not an object"), { command: "state" })).toEqual([
      "result must be an object",
    ]);
  });
});

describe("validateMessage: discovery file", () => {
  const file = { protocol: 1, port: 43817, token: TOKEN, pid: 1 };

  test("accepts the spec's file", () => {
    expect(errorsOf(file, { kind: "discovery" })).toEqual([]);
  });

  test.each([
    [{ ...file, port: 0 }, "port must be an integer from 1 to 65535"],
    [{ ...file, pid: 0 }, "pid must be an integer >= 1"],
    [{ ...file, token: "" }, "token must be 64 lowercase hex characters"],
    [{ ...file, protocol: undefined }, "protocol must be an integer >= 1"],
  ])("rejects %j", (value, message) => {
    expect(errorsOf(value, { kind: "discovery" })).toEqual([message]);
  });

  test("unknown kind option is an error", () => {
    expect(errorsOf(file, { kind: "nope" as any })).toEqual(['unknown message kind "nope"']);
  });
});

describe("tokensEqual", () => {
  test("equal tokens", () => {
    expect(tokensEqual(TOKEN, TOKEN)).toBe(true);
  });

  test.each([
    [TOKEN, TOKEN.slice(0, 63) + "0"],
    [TOKEN, "1" + TOKEN.slice(1)],
    [TOKEN, TOKEN.slice(0, 63)],
    [TOKEN, ""],
    ["", ""],
  ])("unequal or empty tokens: %#", (a, b) => {
    expect(tokensEqual(a, b)).toBe(false);
  });

  test("non-strings are never equal", () => {
    expect(tokensEqual(undefined as any, undefined as any)).toBe(false);
    expect(tokensEqual(TOKEN, null as any)).toBe(false);
  });
});

describe("LineFramer (the server's framing)", () => {
  const bytes = (s: string) => new TextEncoder().encode(s);
  const text = (lines: Uint8Array[]) => lines.map((l) => new TextDecoder().decode(l));

  test("splits on \\n, drops one \\r before it, and keeps a partial line for the next push", () => {
    const f = new LineFramer(16);
    expect(text(f.push(bytes('{"a":1}\n{"b"')))).toEqual(['{"a":1}']);
    expect(text(f.push(bytes(":2}\r\n\r\n\n")))).toEqual(['{"b":2}', "", ""]);
    expect(text(f.push(bytes("x\r\r\n")))).toEqual(["x\r"]);
    expect(f.overflow).toBe(false);
  });

  test("a line of max bytes passes, with or without \\r; one byte more overflows", () => {
    expect(text(new LineFramer(4).push(bytes("abcd\nabcd\r\n")))).toEqual(["abcd", "abcd"]);
    const f = new LineFramer(4);
    expect(text(f.push(bytes("ab\nabcde\nok\n")))).toEqual(["ab"]);
    expect(f.overflow).toBe(true);
    expect(f.push(bytes("ok\n"))).toEqual([]);
  });

  test("an endless line overflows before its newline, holding at most max + 1 bytes", () => {
    const f = new LineFramer(4);
    expect(f.push(bytes("abcd"))).toEqual([]);
    expect(f.push(bytes("\r"))).toEqual([]);
    expect(f.overflow).toBe(false);
    expect(f.push(bytes("x"))).toEqual([]);
    expect(f.overflow).toBe(true);
  });

  test("the default limit is MAX_LINE_LENGTH", () => {
    expect(new LineFramer().max).toBe(MAX_LINE_LENGTH);
  });
});

describe("validateMessage: agent labels (security.md S11)", () => {
  const hello = (args: Record<string, unknown>) =>
    validateMessage({ type: "request", id: 1, command: "agent-hello", args });
  // Every Bidi_Control character (U+061C ARABIC LETTER MARK among them), the deprecated format
  // characters U+206A to U+206F, and the line and paragraph separators.
  const refused = [
    "\u061c",
    "\u200e",
    "\u200f",
    "\u202a",
    "\u202e",
    "\u2066",
    "\u2069",
    "\u206a",
    "\u206b",
    "\u206c",
    "\u206d",
    "\u206e",
    "\u206f",
    "\u2028",
    "\u2029",
  ];

  test("a label with a bidi control, a deprecated format character or a separator is refused", () => {
    for (const c of refused) {
      const label = `a${c}b`;
      const at = `U+${(c.codePointAt(0) as number).toString(16)}`;
      expect(hello({ client: { name: label } }).valid, at).toBe(false);
      expect(hello({ client: { name: "x", version: label } }).valid, at).toBe(false);
      expect(hello({ client: { name: "x" }, via: label }).valid, at).toBe(false);
    }
  });

  test("letters of right-to-left scripts and their neighbours' marks stay printable", () => {
    for (const name of [
      "\u0645\u062b\u0627\u0644",
      "a\u061bb",
      "a\u061db",
      "a\u2065b",
      "a\u2070b",
    ]) {
      expect(hello({ client: { name } }).valid, name).toBe(true);
    }
  });
});

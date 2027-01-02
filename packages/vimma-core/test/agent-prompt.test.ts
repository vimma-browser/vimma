// docs/specs/vimma-mcp.md, sub-PR 2b: the question line in core. When it may open by itself
// (decision 14), what it says (13), what each key does (13, 20), the notices (15, 16, 23), the
// status bar's agent state (24), full control's question (29 C) and `:control` (29 D).
import { describe, test, expect } from "vitest";
import {
  CONTROL_MAX_MINUTES,
  controlEnd,
  FULL_CONTROL,
  QUIET_MS,
  agentAlertText,
  checkpointNotice,
  checkpointText,
  isCheckpoint,
  agentState,
  clientName,
  controlOnQuestion,
  controlStatus,
  deniedNotice,
  grantNotice,
  mayOpenByItself,
  noGrant,
  offersKeep,
  offersReads,
  PAGE_CLIENT,
  parseControlCommand,
  promptKey,
  questionLine,
  requestView,
  logCells,
  moreAnswerText,
  moreLogWhy,
  moreNotice,
  notSignedInNotice,
  sharedSignInNotice,
  fillFits,
  ranNotice,
  refusedNotice,
  notSignedInWhy,
  staleNotice,
  staleWhy,
  shownNotice,
  stepText,
} from "../src/agent/agent-prompt.ts";
import { textWidth } from "../src/text/textwidth.ts";
import type { LogEntry } from "../src/agent/agent.ts";
import type { SentWhat } from "../src/agent/agent-prompt.ts";

/** A `:mcp log` row's cells (logCells) as one line, the way the view lays them out. */
function logLine(e: Parameters<typeof logCells>[0]) {
  const { time, text, outcome } = logCells(e);
  return `${time} ${text} · ${outcome}`;
}

const MIN = 60_000;
const label = { client: "example-agent", via: "example" };
/** A question detail that is not an object, which the gate never sends: read as one without keys. */
const NOT_AN_OBJECT = true as never;
const read = {
  tool: "vimma_read_page",
  label,
  what: {
    tab: "7",
    index: 2,
    title: "Pull requests · vimma-browser/vimma",
    url: "https://github.com/vimma-browser/vimma/pulls",
  },
};
const open = {
  tool: "vimma_open",
  label,
  what: { url: "https://docs.rs/serde/latest/serde/", host: "docs.rs" },
};
const full = { tool: FULL_CONTROL, label: { client: "vimma-ctl" }, what: {} };
const keys = {
  tool: "vimma_keys",
  label: { client: "claude-code" },
  what: {
    tab: "7",
    index: 2,
    title: "Pricing · Example",
    url: "https://example.com/pricing",
    keys: '3j /"pricing"⏎ gg',
  },
};
const text = (line: { parts: { text: string }[] }) => line.parts.map((p) => p.text).join("");

describe("when the question may open by itself (decision 14)", () => {
  const calm = { focused: true, inField: false, sinceKeyMs: 10_000, otherOpen: false };
  test("a focused window, no field, no key for 1,500 ms, nothing else open: it opens", () => {
    expect(mayOpenByItself({ ...calm, fullscreen: false })).toBe(true);
    expect(mayOpenByItself({ ...calm, fullscreen: false, sinceKeyMs: QUIET_MS })).toBe(true);
  });
  test.each([
    ["the window is not focused", { focused: false }],
    ["focus is in a field", { inField: true }],
    ["a key was pressed in the last 1,500 ms", { sinceKeyMs: QUIET_MS - 1 }],
    ["another prompt, picker or the command line is open", { otherOpen: true }],
    ["the page is in DOM full screen", { fullscreen: true }],
  ])("it waits when %s", (_why, change) => {
    expect(mayOpenByItself({ ...calm, fullscreen: false, ...change })).toBe(false);
  });
});

describe("the question's text (decision 13)", () => {
  test("a read names the client, the tool, the tab's place, title and URL", () => {
    const line = questionLine(read, { grantMinutes: 15 });
    expect(text(line)).toBe(
      '◇ example-agent wants vimma_read_page: 2 "Pull requests · vimma-browser/vimma" ' +
        "github.com/vimma-browser/vimma/pulls",
    );
    expect(line.hint).toBe("y once · 15a 15 min · n deny · x mute");
    expect(line.label).toBe(text(line));
  });

  // docs/specs/mcp-session-grants.md S1: with grant_minutes 0, the default, a bare a lasts the
  // whole connection, and the hint says so.
  test("with grant_minutes 0 the hint says a lasts until the agent quits", () => {
    expect(questionLine(read, { grantMinutes: 0 }).hint).toBe(
      "y once · a until it quits · n deny · x mute",
    );
  });

  test("an open shows the full URL with its host in bold", () => {
    const line = questionLine(open, { grantMinutes: 10 });
    expect(text(line)).toBe(
      "◇ example-agent wants vimma_open: https://docs.rs/serde/latest/serde/",
    );
    expect(line.parts.filter((p) => p.strong).map((p) => p.text)).toEqual(["docs.rs"]);
  });

  test("an open into an agent tab says which tab it replaces", () => {
    const into = {
      ...open,
      what: { ...open.what, tab: "7", title: "Old", current: "https://a.b/" },
    };
    expect(text(questionLine(into, { grantMinutes: 10 }))).toBe(
      '◇ example-agent wants vimma_open: https://docs.rs/serde/latest/serde/ in "Old"',
    );
  });

  // mcp-drive D14: the keys exactly as they will run, after parsing.
  test("vimma_keys shows the tab and the keys as they will run", () => {
    const line = questionLine(keys, { grantMinutes: 15 });
    expect(text(line)).toBe(
      '◇ claude-code wants vimma_keys: 2 "Pricing · Example" example.com/pricing  keys: ' +
        '3j /"pricing"⏎ gg',
    );
    expect(line.hint).toBe("y once · 15a 15 min · n deny · x mute");
    const shown = line.parts.find((p) => p.text === '3j /"pricing"⏎ gg');
    expect(shown?.isolate).toBe("ltr");
  });

  test("the tab list and a close", () => {
    const tabs = { tool: "vimma_tabs", label, what: { count: 4 } };
    expect(text(questionLine(tabs, { grantMinutes: 10 }))).toBe(
      "◇ example-agent wants vimma_tabs: the list of agent tabs (4)",
    );
    const close = { ...read, tool: "vimma_close_tab" };
    expect(text(questionLine(close, { grantMinutes: 10 }))).toBe(
      '◇ example-agent wants vimma_close_tab: 2 "Pull requests · vimma-browser/vimma" ' +
        "github.com/vimma-browser/vimma/pulls",
    );
  });

  test("full control asks y/N, with no grant (decision 29)", () => {
    const line = questionLine(full, { grantMinutes: 10 });
    expect(text(line)).toBe(
      '◇ a client with no code wants full control (every workspace, not only "agent") — y/N',
    );
    expect(line.hint).toBe("y allow · n deny");
  });

  // mcp-drive D23 (security.md M22): the question is asked only while MCP is on, so it always
  // says that full control reaches past the agent workspace, by the workspace's own name.
  test("full control names the agent workspace it reaches beyond", () => {
    const line = questionLine(
      { ...full, what: { code: "7F3K" } },
      { grantMinutes: 10, agentWorkspace: "bots\u202e" },
    );
    expect(text(line)).toBe(
      '◇ vimma-ctl with code 7F3K wants full control (every workspace, not only "bots") — y/N',
    );
    expect(line.parts.find((p) => p.text === "bots")?.isolate).toBe("auto");
    expect(line.label).toBe(text(line));
  });

  // The code vimma-ctl printed tells a racing client's question apart.
  test("full control shows the client's code, in bold", () => {
    const line = questionLine({ ...full, what: { code: "7F3K" } }, { grantMinutes: 10 });
    expect(text(line)).toBe(
      '◇ vimma-ctl with code 7F3K wants full control (every workspace, not only "agent") — y/N',
    );
    expect(line.parts.filter((p) => p.strong).map((p) => p.text)).toEqual(["7F3K"]);
    expect(line.hint).toBe("y if the code is the one vimma-ctl printed · n deny");
  });

  // Text an agent or a page chooses is isolated, so a right-to-left run
  // in a title or a client name cannot reorder the rest of the question.
  test("the client name and titles are isolated, URLs are isolated left to right", () => {
    const iso = (line: any) =>
      line.parts.filter((p: any) => p.isolate).map((p: any) => [p.text, p.isolate]);
    expect(iso(questionLine(read, { grantMinutes: 10 }))).toEqual([
      ["example-agent", "auto"],
      ["Pull requests · vimma-browser/vimma", "auto"],
      ["github.com/vimma-browser/vimma/pulls", "ltr"],
    ]);
    expect(iso(questionLine(open, { grantMinutes: 10 }))).toEqual([
      ["example-agent", "auto"],
      ["https://", "ltr"],
      ["docs.rs", "ltr"],
      ["/serde/latest/serde/", "ltr"],
    ]);
  });

  test("a hostile title of 300 characters is literal text cut at 60 columns", () => {
    const title = `<img src=x onerror=alert(1)>${"x".repeat(272)}`;
    const line = questionLine({ ...read, what: { ...read.what, title } }, { grantMinutes: 10 });
    const shown = /"(.*)"/.exec(text(line))?.[1] as string;
    expect(shown.startsWith("<img src=x onerror=alert(1)>")).toBe(true);
    expect(textWidth(shown)).toBe(60);
    expect(shown.endsWith("…")).toBe(true);
  });

  test("the client is its name, else the parent process, else an agent", () => {
    expect(clientName({ client: "codex", via: "node" })).toBe("codex");
    expect(clientName({ client: "", via: "node" })).toBe("node");
    expect(clientName({ client: "" })).toBe("an agent");
    expect(clientName(null)).toBe("an agent");
  });

  test("control characters in a label or title never reach the line", () => {
    const evil = { client: "a\nb\u202ec" };
    expect(clientName(evil)).toBe("a b c");
  });

  test("every bidi control leaves a label, the Arabic letter mark among them", () => {
    expect(clientName({ client: "a\u061cb\u200ec\u2067d" })).toBe("a b c d");
  });
});

describe("the keys (decisions 13 and 20)", () => {
  const none = { count: "" };
  test("y allows once; n, Esc and Enter deny; x denies and mutes", () => {
    expect(promptKey(none, "y")).toEqual({ kind: "answer", answer: { kind: "once" } });
    expect(promptKey(none, "Y")).toEqual({ kind: "answer", answer: { kind: "once" } });
    for (const key of ["n", "esc", "enter"]) {
      expect(promptKey(none, key)).toEqual({ kind: "answer", answer: { kind: "deny" } });
    }
    expect(promptKey(none, "x")).toEqual({ kind: "answer", answer: { kind: "mute" } });
  });

  test("a count then a grants that many minutes; a bare a the default", () => {
    let s = none;
    for (const d of ["1", "5"]) {
      const r = promptKey(s, d);
      expect(r.kind).toBe("count");
      s = { count: (r as { count: string }).count };
    }
    expect(s.count).toBe("15");
    expect(promptKey(s, "a")).toEqual({ kind: "answer", answer: { kind: "grant", minutes: 15 } });
    expect(promptKey(none, "a")).toEqual({
      kind: "answer",
      answer: { kind: "grant", minutes: null },
    });
  });

  test("backspace takes a digit back; a leading 0 and a fifth digit are ignored", () => {
    expect(promptKey({ count: "15" }, "backspace")).toEqual({ kind: "count", count: "1" });
    expect(promptKey(none, "0")).toEqual({ kind: "ignore" });
    expect(promptKey({ count: "1440" }, "9")).toEqual({ kind: "ignore" });
  });

  test("any other key neither allows nor denies", () => {
    for (const key of ["j", "q", "space", "ctrl+y", "alt+n", "shift+a", "tab", "f5"]) {
      expect(promptKey(none, key)).toEqual({ kind: "ignore" });
    }
  });

  test("full control: only y allows; no count, no grant; x is a plain no", () => {
    const f = { full: true };
    expect(promptKey(none, "y", f)).toEqual({ kind: "answer", answer: { kind: "once" } });
    expect(promptKey(none, "x", f)).toEqual({ kind: "answer", answer: { kind: "deny" } });
    expect(promptKey(none, "a", f)).toEqual({ kind: "ignore" });
    expect(promptKey(none, "5", f)).toEqual({ kind: "ignore" });
  });
});

describe("notices and notifications (decisions 15, 16 and 23)", () => {
  test("a grant names the waiting calls it let run, which the user did not see asked", () => {
    expect(grantNotice(read, { minutes: 15, capped: false }, 2, "ctrl+b shift+a")).toBe(
      "example-agent may use the agent workspace for 15 min; sending text or personal details " +
        "still asks, and an agent never pays (ctrl+b shift+a ends it) · it also ran 2 waiting calls (:mcp log)",
    );
    expect(grantNotice(read, { minutes: 15, capped: false }, 1, "ctrl+b shift+a")).toMatch(
      / · it also ran 1 waiting call \(:mcp log\)$/,
    );
  });

  test("a grant names its scope, its length, the cap, and the key that ends it", () => {
    expect(grantNotice(read, { minutes: 15, capped: false }, 0, "ctrl+b shift+a")).toBe(
      "example-agent may use the agent workspace for 15 min; sending text or personal details " +
        "still asks, and an agent never pays (ctrl+b shift+a ends it)",
    );
    expect(grantNotice(read, { minutes: 480, capped: true }, 0, "ctrl+b shift+a")).toBe(
      "example-agent may use the agent workspace for 480 min, the most [mcp] grant_max_minutes " +
        "allows; sending text or personal details still asks, and an agent never pays (ctrl+b shift+a ends it)",
    );
  });

  test("a grant for the whole connection says it lasts until the agent quits", () => {
    expect(grantNotice(read, { minutes: Infinity, capped: false }, 0, "ctrl+b shift+a")).toBe(
      "example-agent may use the agent workspace until it quits; sending text or " +
        "personal details still asks, and an agent never pays (ctrl+b shift+a ends it)",
    );
  });

  test("a call under a grant for the whole connection names no time left", () => {
    expect(ranNotice(open, Infinity, 0)).toBe("example-agent opened docs.rs (grant)");
  });

  test("a call under a grant shows what it did and the time left", () => {
    expect(ranNotice(read, 14 * MIN + 1, 0)).toBe(
      'example-agent read "Pull requests · vimma-browser/vimma" (grant, 15m left)',
    );
    expect(ranNotice(open, 59_000, 0)).toBe("example-agent opened docs.rs (grant, 1m left)");
    expect(ranNotice({ ...read, tool: "vimma_tabs", what: { count: 2 } }, MIN, 0)).toBe(
      "example-agent listed the agent tabs (grant, 1m left)",
    );
    expect(ranNotice(keys, 12 * MIN, 0)).toBe(
      'claude-code pressed 3j /"pricing"⏎ gg in "Pricing · Example" (grant, 12m left)',
    );
    // mcp-drive D14: a follow under a grant names the host it loaded.
    const followed = { ...keys, what: { ...keys.what, keys: "fsd", followed: "docs.example.com" } };
    expect(ranNotice(followed, 12 * MIN, 0)).toBe(
      'claude-code followed a link to docs.example.com in "Pricing · Example" (grant, 12m left)',
    );
    expect(ranNotice({ ...read, tool: "vimma_close_tab" }, MIN, 0)).toBe(
      'example-agent closed "Pull requests · vimma-browser/vimma" (grant, 1m left)',
    );
  });

  // docs/specs/mcp-forms.md F28: vimma_elements asks with the tab, and its notice names it.
  test("vimma_elements: the tab in the question, the page in the notice", () => {
    const elements = { ...keys, tool: "vimma_elements", what: { ...keys.what, keys: undefined } };
    expect(text(questionLine(elements, { grantMinutes: 10 }))).toBe(
      '◇ claude-code wants vimma_elements: 2 "Pricing · Example" example.com/pricing',
    );
    expect(ranNotice(elements, 12 * MIN, 0)).toBe(
      'claude-code listed the buttons and fields of "Pricing · Example" (grant, 12m left)',
    );
    expect(agentAlertText(elements)).toBe(
      "claude-code asks to use Vimma's agent workspace (list a page's buttons and fields)",
    );
  });

  // docs/specs/mcp-forms.md F22, F28: vimma_console asks with the tab, and its notice names it.
  test("vimma_console: the tab in the question, the page in the notice", () => {
    const read = { ...keys, tool: "vimma_console", what: { ...keys.what, keys: undefined } };
    expect(text(questionLine(read, { grantMinutes: 10 }))).toBe(
      '◇ claude-code wants vimma_console: 2 "Pricing · Example" example.com/pricing',
    );
    expect(ranNotice(read, 12 * MIN, 0)).toBe(
      'claude-code read the errors of "Pricing · Example" (grant, 12m left)',
    );
    expect(agentAlertText(read)).toBe(
      "claude-code asks to use Vimma's agent workspace (read a page's errors and failed requests)",
    );
  });

  // docs/specs/mcp-forms.md F18, F28: vimma_screenshot asks with the tab, and its notice names it.
  test("vimma_screenshot: the tab in the question, the page in the notice", () => {
    const shot = { ...keys, tool: "vimma_screenshot", what: { ...keys.what, keys: undefined } };
    expect(text(questionLine(shot, { grantMinutes: 10 }))).toBe(
      '◇ claude-code wants vimma_screenshot: 2 "Pricing · Example" example.com/pricing',
    );
    expect(ranNotice(shot, 12 * MIN, 0)).toBe(
      'claude-code took a screenshot of "Pricing · Example" (grant, 12m left)',
    );
    expect(agentAlertText(shot)).toBe(
      "claude-code asks to use Vimma's agent workspace (take a screenshot of a page)",
    );
  });

  // docs/specs/mcp-forms.md F28: vimma_activate asks with the tab and the element; a submit
  // asks with the form's method and destination, offers no grant (F15) and names its fields.
  test("vimma_activate: the element in the question, what it clicked in the notice", () => {
    const activate = {
      tool: "vimma_activate",
      label: { client: "claude-code" },
      what: {
        tab: "7",
        index: 2,
        title: "List · Example",
        url: "https://example.com/list",
        label: "sg",
        kind: "button",
        text: "Add to list",
      },
    };
    expect(text(questionLine(activate, { grantMinutes: 10 }))).toBe(
      '◇ claude-code wants vimma_activate: 2 "List · Example" example.com/list  sg button "Add to list"',
    );
    expect(noGrant(activate)).toBe(false);
    expect(ranNotice(activate, 12 * MIN, 0)).toBe(
      'claude-code clicked button "Add to list" in "List · Example" (grant, 12m left)',
    );
    expect(agentAlertText(activate)).toBe(
      "claude-code asks to use Vimma's agent workspace (click on a page)",
    );
    const long = { ...activate, what: { ...activate.what, text: "x".repeat(100) } };
    expect(text(questionLine(long, { grantMinutes: 10 }))).toMatch(/ sg button "x{59}…"$/);
  });

  // docs/specs/hover.md decision 9: a hover asks as a click does, with the element, and its
  // notice says it hovered; a grant covers it.
  test("vimma_hover: the element in the question, what it hovered in the notice", () => {
    const hover = {
      tool: "vimma_hover",
      label: { client: "claude-code" },
      what: {
        tab: "7",
        index: 2,
        title: "Channels · Example",
        url: "https://example.com/channels",
        label: "sg",
        kind: "hover",
        text: "general",
      },
    };
    expect(text(questionLine(hover, { grantMinutes: 10 }))).toBe(
      '◇ claude-code wants vimma_hover: 2 "Channels · Example" example.com/channels  sg hover "general"',
    );
    expect(noGrant(hover)).toBe(false);
    expect(ranNotice(hover, 12 * MIN, 0)).toBe(
      'claude-code hovered hover "general" in "Channels · Example" (grant, 12m left)',
    );
    expect(agentAlertText(hover)).toBe(
      "claude-code asks to use Vimma's agent workspace (hover over an element of a page)",
    );
  });

  // docs/specs/agent-apis.md behaviours 15 and 19: a call's question names the service, the
  // method and the address; a find's the service and the words; a notice the service and host.
  test("vimma_api_call and vimma_api_find: the service and the address in the question", () => {
    const call = {
      tool: "vimma_api_call",
      label: { client: "claude-code" },
      what: {
        service: "github",
        method: "GET",
        url: "https://api.github.com/repos/o/r/issues?state=open",
        host: "api.github.com",
        detail: "github GET https://api.github.com/repos/o/r/issues?state=open",
      },
    };
    expect(text(questionLine(call, { grantMinutes: 0 }))).toBe(
      "◇ claude-code wants vimma_api_call: github GET api.github.com/repos/o/r/issues?state=open",
    );
    const withBody = { ...call, what: { ...call.what, method: "POST", body: "q (12 characters)" } };
    expect(text(questionLine(withBody, { grantMinutes: 0 }))).toBe(
      "◇ claude-code wants vimma_api_call: github POST api.github.com/repos/o/r/issues?state=open" +
        "  body q (12 characters)",
    );
    expect(noGrant(call)).toBe(false);
    expect(ranNotice(call, Infinity, 0)).toBe(
      "claude-code called the github API at api.github.com (grant)",
    );
    expect(agentAlertText(call)).toBe(
      "claude-code asks to use Vimma's agent workspace (call a service's API)",
    );
    // Behaviour 16: a read with the user's token says so, as the spec's example line does.
    const withToken = {
      ...call,
      what: {
        ...call.what,
        url: "https://api.github.com/user/repos",
        token: true,
        detail: "github GET https://api.github.com/user/repos",
      },
    };
    expect(text(questionLine(withToken, { grantMinutes: 0 }))).toBe(
      "◇ claude-code wants to read github with your token: GET api.github.com/user/repos",
    );
    expect(questionLine(withToken, { grantMinutes: 0 }).hint).toBe(
      "y once · a until it quits · n deny · x mute",
    );
    // `a` there under a grant covers the service until that grant ends; without one it makes it.
    expect(grantNotice(withToken, null, 0, "ctrl+b shift+a")).toBe(
      "claude-code may read github with your token until its grant ends (ctrl+b shift+a ends it)",
    );
    expect(grantNotice(withToken, { minutes: Infinity, capped: false }, 0, "ctrl+b shift+a")).toBe(
      "claude-code may use the agent workspace until it quits and read github with your token; " +
        "sending text or personal details still asks, and an agent never pays (ctrl+b shift+a ends it)",
    );
    const find = {
      tool: "vimma_api_find",
      label: { client: "claude-code" },
      what: { service: "github", query: "list issues", detail: 'github "list issues"' },
    };
    expect(text(questionLine(find, { grantMinutes: 0 }))).toBe(
      '◇ claude-code wants to search your APIs: github "list issues"',
    );
    expect(ranNotice(find, Infinity, 0)).toBe("claude-code searched the github API (grant)");
    const list = {
      tool: "vimma_api_find",
      label: { client: "c" },
      what: { detail: "the list of APIs" },
    };
    expect(text(questionLine(list, { grantMinutes: 0 }))).toBe(
      // A question says what the agent does, not the name of its tool.
      "◇ c wants to list your APIs",
    );
    expect(ranNotice(list, Infinity, 0)).toBe("c listed the APIs (grant)");
    expect(agentAlertText(list)).toBe(
      "c asks to use Vimma's agent workspace (look up a service's API)",
    );
  });

  // docs/specs/recorded-apis.md behaviours 24 and 29: a call refused before anything is sent says
  // so, where and why in a few words, and never that it called; the operation is named by its
  // method and path, as the address bar shows them, not by its id.
  test("a refused API call says it was not called, with the host and the reason", () => {
    const why = staleWhy("shop", "get", "/api/search");
    expect(why).toBe(
      "GET /api/search no longer matches the site; record shop again: :api record shop",
    );
    const refused = {
      tool: "vimma_api_call",
      label: { client: "claude-code" },
      what: { service: "shop", detail: "shop", host: "shop.example", refused: why },
    };
    expect(ranNotice(refused, Infinity, 0)).toBe(
      "claude-code did not call the shop API at shop.example: GET /api/search no longer matches " +
        "the site; record shop again: :api record shop",
    );
    expect(ranNotice(refused, 12 * MIN, 0)).not.toContain("(grant");
    expect(stepText(refused)).toBe(
      "did not call the shop API at shop.example: GET /api/search no longer matches the site; " +
        "record shop again: :api record shop",
    );
    expect(refusedNotice(refused.what)).toBe(
      "the shop API at shop.example was not called: GET /api/search no longer matches the site; " +
        "record shop again: :api record shop",
    );
    const signedOut = {
      ...refused,
      what: { ...refused.what, refused: notSignedInWhy("workspace", "shop.example") },
    };
    expect(ranNotice(signedOut, Infinity, 0)).toBe(
      "claude-code did not call the shop API at shop.example: not signed in on shop.example in " +
        "the agent workspace",
    );
    expect(notSignedInWhy("conversation", "shop.example")).toBe(
      "this conversation is not signed in on shop.example",
    );
    // The recording's path is the site's text: one line, cut.
    expect(staleWhy("shop", "GET", `/a\u202e/${"x".repeat(100)}`)).toMatch(
      /^GET \/a \/x+… no longer matches/,
    );
  });

  // Behaviour 29: the call whose reply marks an operation stale says so once, in plain words,
  // with what the user does next.
  test("the stale mark's notice names the operation by method and path", () => {
    expect(staleNotice("shop", "shop.example", "GET", "/api/search")).toBe(
      "shop: GET /api/search no longer matches shop.example, so agents use the site's pages for " +
        "it. Record shop again: :api record shop",
    );
  });

  // Issue #584: a step that also returns the page's element list says so in its question and
  // its notice, since a yes to it is a yes to vimma_elements on the page it leaves.
  test("a step that returns the element list says so in the question and the notice", () => {
    const what = {
      tab: "7",
      index: 2,
      title: "List · Example",
      url: "https://example.com/list",
      label: "sg",
      kind: "button",
      text: "Add to list",
      elements: true,
    };
    const activate = { tool: "vimma_activate", label: { client: "claude-code" }, what };
    expect(text(questionLine(activate, { grantMinutes: 10 }))).toBe(
      '◇ claude-code wants vimma_activate: 2 "List · Example" example.com/list  sg button "Add to list", then vimma_elements',
    );
    expect(ranNotice(activate, 12 * MIN, 0)).toBe(
      'claude-code clicked button "Add to list" in "List · Example" and listed the buttons and fields after it (grant, 12m left)',
    );
    const opened = { ...open, what: { ...open.what, elements: true } };
    expect(text(questionLine(opened, { grantMinutes: 10 }))).toMatch(/, then vimma_elements$/);
    expect(ranNotice(opened, Infinity, 0)).toBe(
      "example-agent opened docs.rs and listed the buttons and fields after it (grant)",
    );
    const plain = { ...activate, what: { ...what, elements: false } };
    expect(text(questionLine(plain, { grantMinutes: 10 }))).not.toMatch(/vimma_elements/);
    // A checkpoint's question names the list too: its yes returns it.
    const submit = {
      ...activate,
      what: {
        ...what,
        submit: { method: "post", action: "https://example.com/a", host: "example.com", fields: 1 },
      },
    };
    const asked = questionLine(submit, { grantMinutes: 10 });
    expect(asked.hint).toBe("y send it · n stop");
    expect(text(asked)).toMatch(/, then vimma_elements$/);
  });

  test("a submit: method and host in bold, the field count, y or n only", () => {
    const submit = {
      tool: "vimma_activate",
      label: { client: "claude-code" },
      what: {
        tab: "7",
        index: 2,
        title: "Sign up · Example",
        url: "https://example.com/signup",
        label: "sg",
        kind: "button",
        text: "Sign up",
        submit: {
          method: "post",
          action: "https://example.com/api/signup",
          host: "example.com",
          fields: 3,
        },
      },
    };
    // Without the fields the child read (it did not answer), the question counts them.
    const line = questionLine(submit, { grantMinutes: 10 });
    expect(text(line)).toBe(
      '▲ claude-code wants to send a form: 2 "Sign up · Example" → POST example.com/api/signup (3 fields)',
    );
    expect(line.parts.filter((p) => p.strong).map((p) => p.text)).toEqual(["POST", "example.com"]);
    expect(line.hint).toBe("y send it · n stop");
    expect(noGrant(submit)).toBe(true);
    expect(promptKey({ count: "" }, "a", { noGrant: noGrant(submit) })).toEqual({ kind: "ignore" });
    expect(agentAlertText(submit)).toBe("claude-code asks to send a form");
    const one = {
      ...submit,
      what: { ...submit.what, submit: { ...submit.what.submit, fields: 1 } },
    };
    expect(text(questionLine(one, { grantMinutes: 10 }))).toMatch(/\(1 field\)$/);
  });

  // docs/specs/mcp-checkpoints.md Behaviour 2-4, 6-7, C2, C3, C7: a checkpoint stands out
  // (▲ and the warning colour on its glyph and verb), shows the content of its step and is
  // answered with y or n only.
  const signup = {
    tool: "vimma_activate",
    label: { client: "claude-code" },
    what: {
      tab: "7",
      index: 2,
      title: "Sign up · Example",
      url: "https://example.com/signup",
      label: "sg",
      kind: "button",
      text: "Sign up",
      submit: {
        method: "post",
        action: "https://example.com/api/signup",
        host: "example.com",
        fields: 6,
      },
      sent: {
        fields: [
          { name: "email", value: "a@example.com" },
          { name: "name", value: "Ada" },
          { name: "password", secret: true },
          { name: "cv", file: true },
        ],
        hidden: 2,
        more: 0,
      },
    },
  };

  test("a form checkpoint lists the fields it sends, sensitive ones as •••", () => {
    const line = questionLine(signup, { grantMinutes: 10 });
    expect(text(line)).toBe(
      '▲ claude-code wants to send a form: 2 "Sign up · Example" → POST example.com/api/signup' +
        '  email "a@example.com", name "Ada", password •••, cv (file), + 2 hidden',
    );
    expect(line.parts.filter((p) => p.warn).map((p) => p.text)).toEqual([
      "▲",
      "wants to send a form",
    ]);
    // The page's names and the values are their own bidi runs (security.md M4).
    expect(line.parts.find((p) => p.text === "a@example.com")?.isolate).toBe("auto");
    expect(line.parts.find((p) => p.text === "email")?.isolate).toBe("auto");
    expect(line.hint).toBe("y send it · n stop");
    expect(line.label).toBe(text(line));
  });

  test("a form checkpoint names an entry it did not read, and says when the page adds", () => {
    const what = {
      ...signup.what,
      sent: {
        fields: [
          { name: "qty", value: "1" },
          { name: "note", opaque: true },
          { name: "doc", file: true, opaque: true },
        ],
        hidden: 1,
        more: 0,
        unread: true,
      },
    };
    expect(text(questionLine({ ...signup, what }, { grantMinutes: 10 }))).toBe(
      '▲ claude-code wants to send a form: 2 "Sign up · Example" → POST example.com/api/signup' +
        '  qty "1", note (not read), doc (file), + 1 hidden, + what the page adds',
    );
    const bare = { ...signup.what, sent: { fields: [], hidden: 0, more: 0, unread: true } };
    expect(text(questionLine({ ...signup, what: bare }, { grantMinutes: 10 }))).toContain(
      "example.com/api/signup  + what the page adds",
    );
  });

  test("a form checkpoint cleans the page's names and values and cuts them to fit", () => {
    const what = {
      ...signup.what,
      sent: {
        fields: [
          { name: "bio‮", value: `${"x".repeat(100)}\n` },
          ...Array.from({ length: 30 }, (_, i) => ({ name: `f${i}`, value: "v" })),
        ],
        hidden: 0,
        more: 3,
      },
    };
    const line = text(questionLine({ ...signup, what }, { grantMinutes: 10 }));
    expect(line).toContain(`  bio "${"x".repeat(39)}…", f0 "v"`);
    expect(line).not.toContain("‮");
    // Cut where the line ends, and the fields past the child's cap are counted too.
    expect(line).toMatch(/, … \(\d+ more\)$/);
    const more = Number(/\((\d+) more\)$/.exec(line)?.[1]);
    expect(more).toBeGreaterThan(3);
    const fields = line.slice(line.indexOf("  bio"));
    expect(textWidth(fields)).toBeLessThanOrEqual(175);
  });

  const pay = {
    tool: "vimma_activate",
    label: { client: "claude-code" },
    what: {
      tab: "7",
      index: 2,
      title: "Checkout · Shop",
      url: "https://shop.example/checkout",
      label: "sg",
      kind: "button",
      text: "Confirm order",
      pay: { text: "Confirm order", site: "shop.example", total: "Total 42,90 €" },
    },
  };

  // recorded-apis decision 50: the pay question says how many writes ran under m on the site,
  // so that a user who listed 25 things sees 43 before paying.
  test("a payment checkpoint names the writes a standing allowance ran on its site", () => {
    const counted = (n: unknown) => ({
      ...pay,
      what: { ...pay.what, pay: { ...pay.what.pay, underM: n } },
    });
    expect(text(questionLine(counted(43), { grantMinutes: 10 }))).toBe(
      '▲ claude-code wants to pay: "Confirm order" on shop.example · the page says ' +
        '"Total 42,90 €" · 43 writes ran under m',
    );
    expect(text(questionLine(counted(1), { grantMinutes: 10 }))).toMatch(/ · 1 write ran under m$/);
    for (const n of [0, -1, 1.5, "43", null]) {
      expect(text(questionLine(counted(n), { grantMinutes: 10 }))).not.toContain("under m");
    }
    // On another site than the payment's, the site they ran on is named.
    const elsewhere = {
      ...pay,
      what: { ...pay.what, pay: { ...pay.what.pay, underM: 43, underMOn: "shop.example" } },
    };
    expect(text(questionLine(elsewhere, { grantMinutes: 10 }))).toMatch(
      / · 43 writes ran under m on shop\.example$/,
    );
  });

  test("a payment checkpoint names the button, site and stated amount", () => {
    const line = questionLine(pay, { grantMinutes: 10 });
    expect(text(line)).toBe(
      '▲ claude-code wants to pay: "Confirm order" on shop.example · the page says "Total 42,90 €"',
    );
    expect(line.parts.filter((p) => p.warn).map((p) => p.text)).toEqual(["▲", "wants to pay"]);
    expect(line.parts.filter((p) => p.strong).map((p) => p.text)).toEqual(["shop.example"]);
    expect(line.parts.find((p) => p.text === "Total 42,90 €")?.isolate).toBe("auto");
    expect(line.parts.find((p) => p.text === "Confirm order")?.isolate).toBe("auto");
    expect(line.hint).toBe("y pay · n stop");
    expect(noGrant(pay)).toBe(true);
    expect(agentAlertText(pay)).toBe("claude-code asks to pay");
    // No total on the page: none is quoted.
    const bare = { ...pay, what: { ...pay.what, pay: { text: "Pay", site: "shop.example" } } };
    expect(text(questionLine(bare, { grantMinutes: 10 }))).toBe(
      '▲ claude-code wants to pay: "Pay" on shop.example',
    );
    // A key step has no button: the keys stand in for it.
    const keyed = {
      ...keys,
      what: { ...keys.what, keys: "H", pay: { text: "", site: "shop.example", keys: "H" } },
    };
    expect(text(questionLine(keyed, { grantMinutes: 10 }))).toBe(
      "▲ claude-code wants to pay: keys H on shop.example",
    );
    // A follow names its link, and the call's keys follow, so none runs unseen.
    const followed = {
      ...keys,
      what: { ...keys.what, keys: "3j fsd", pay: { text: "Maksa nyt", site: "shop.example" } },
    };
    expect(text(questionLine(followed, { grantMinutes: 10 }))).toBe(
      '▲ claude-code wants to pay: "Maksa nyt" on shop.example  keys: 3j fsd',
    );
  });

  // A hosted payment frame takes the money: its site is named, and the tab's after it.
  test("a pay button in a frame of another site names that site, then the tab's", () => {
    const framed = {
      ...pay,
      what: {
        ...pay.what,
        pay: { text: "Pay 42,90 €", site: "pay.provider.example", top: "shop.example" },
      },
    };
    const line = questionLine(framed, { grantMinutes: 10 });
    expect(text(line)).toBe(
      '▲ claude-code wants to pay: "Pay 42,90 €" on pay.provider.example (in shop.example)',
    );
    expect(line.parts.filter((p) => p.strong).map((p) => p.text)).toEqual(["pay.provider.example"]);
    expect(line.parts.find((p) => p.text === "shop.example")?.isolate).toBe("ltr");
    expect(checkpointNotice(framed)).toBe(
      "allowed payment on pay.provider.example (in shop.example)",
    );
    expect(deniedNotice(framed, "user")).toBe(
      "stopped a payment on pay.provider.example (in shop.example) by claude-code",
    );
  });

  test("a payment that also sends a form: the payment wording, then the fields", () => {
    const both = {
      ...pay,
      what: { ...pay.what, submit: signup.what.submit, sent: signup.what.sent },
    };
    expect(text(questionLine(both, { grantMinutes: 10 }))).toBe(
      '▲ claude-code wants to pay: "Confirm order" on shop.example · the page says "Total 42,90 €"' +
        ' → POST example.com/api/signup  email "a@example.com", name "Ada", password •••, cv (file), + 2 hidden',
    );
    expect(questionLine(both, { grantMinutes: 10 }).hint).toBe("y pay · n stop");
    expect(agentAlertText(both)).toBe("claude-code asks to pay");
  });

  test("a checkpoint offers y and n only, and x is a plain no", () => {
    for (const q of [pay, signup]) {
      const plain = { noGrant: noGrant(q) };
      expect(promptKey({ count: "" }, "y", plain)).toEqual({
        kind: "answer",
        answer: { kind: "once" },
      });
      expect(promptKey({ count: "" }, "x", plain)).toEqual({
        kind: "answer",
        answer: { kind: "deny" },
      });
      expect(promptKey({ count: "" }, "a", plain)).toEqual({ kind: "ignore" });
      expect(promptKey({ count: "" }, "5", plain)).toEqual({ kind: "ignore" });
      for (const key of ["n", "esc", "enter"]) {
        expect(promptKey({ count: "" }, key, plain)).toEqual({
          kind: "answer",
          answer: { kind: "deny" },
        });
      }
    }
  });

  test("a checkpoint's yes and no say what happened to the step", () => {
    expect(isCheckpoint(pay)).toBe(true);
    expect(isCheckpoint(signup)).toBe(true);
    expect(isCheckpoint(read)).toBe(false);
    expect(checkpointNotice(pay)).toBe("allowed payment on shop.example");
    expect(checkpointNotice(signup)).toBe("allowed sending the form to example.com");
    expect(deniedNotice(pay, "user")).toBe("stopped a payment on shop.example by claude-code");
    expect(deniedNotice(signup, "user")).toBe("stopped a form to example.com by claude-code");
  });

  // docs/specs/mcp-forms.md F14, F28: vimma_fill asks with the tab and each field's label, name
  // and value, cut with … to fit; a fill that submits asks with the form's destination too and
  // offers no grant (F15).
  test("vimma_fill: each field and value in the question, how many in the notice", () => {
    const fill = {
      tool: "vimma_fill",
      label: { client: "claude-code" },
      what: {
        tab: "7",
        index: 2,
        title: "Sign up · Example",
        url: "https://example.com/signup",
        fields: [{ label: "sd", name: "Email", value: "ada@example.com" }],
      },
    };
    const line = questionLine(fill, { grantMinutes: 10 });
    expect(text(line)).toBe(
      '◇ claude-code wants vimma_fill: 2 "Sign up · Example" example.com/signup  sd Email = "ada@example.com"',
    );
    // The agent's values and the page's names are their own bidi runs (security.md M4).
    expect(line.parts.find((p) => p.text === "ada@example.com")?.isolate).toBe("auto");
    expect(noGrant(fill)).toBe(false);
    expect(ranNotice(fill, 12 * MIN, 0)).toBe(
      'claude-code filled 1 field in "Sign up · Example" (grant, 12m left)',
    );
    expect(agentAlertText(fill)).toBe(
      "claude-code asks to use Vimma's agent workspace (fill in a form)",
    );
    const three = {
      ...fill,
      what: {
        ...fill.what,
        fields: [
          { label: "sd", name: "Email", value: "x".repeat(100) },
          { label: "sf", name: "", value: "two\nlines" },
          { label: "sg", name: "Remember me", value: true },
        ],
      },
    };
    expect(text(questionLine(three, { grantMinutes: 10 }))).toBe(
      '◇ claude-code wants vimma_fill: 2 "Sign up · Example" example.com/signup  3 fields: ' +
        `sd Email = "${"x".repeat(39)}…", sf = "two lines", sg Remember me = checked`,
    );
    expect(ranNotice(three, 12 * MIN, 0)).toBe(
      'claude-code filled 3 fields in "Sign up · Example" (grant, 12m left)',
    );
    // Thirty-two fields still fit one line: the list is cut with …, and :mcp log has it all.
    const many = {
      ...fill,
      what: {
        ...fill.what,
        fields: Array.from({ length: 32 }, (_, i) => ({ label: "sd", name: `F${i}`, value: "v" })),
      },
    };
    const cut = text(questionLine(many, { grantMinutes: 10 }));
    expect(cut).toMatch(/ {2}32 fields: sd F0 = "v", .*, … \(\d+ more\)$/);
    expect(fillFits(many.what)).toBe(false);
    expect(fillFits(three.what)).toBe(false);
    expect(fillFits(fill.what)).toBe(true);
    expect(textWidth(cut.slice(cut.indexOf("32 fields: ")))).toBeLessThanOrEqual(185);
  });

  test("a fill that submits: the destination, then the fields, y or n only", () => {
    const submit = {
      tool: "vimma_fill",
      label: { client: "claude-code" },
      what: {
        tab: "7",
        index: 2,
        title: "Sign up · Example",
        url: "https://example.com/signup",
        fields: [{ label: "sd", name: "Email", value: "ada@example.com" }],
        submit: {
          method: "post",
          action: "https://example.com/api/signup",
          host: "example.com",
          fields: 3,
        },
      },
    };
    const line = questionLine(submit, { grantMinutes: 10 });
    expect(text(line)).toBe(
      '▲ claude-code wants to send a form: 2 "Sign up · Example" → POST example.com/api/signup (3 fields)  after filling 1 field: sd Email = "ada@example.com"',
    );
    expect(line.parts.filter((p) => p.strong).map((p) => p.text)).toEqual(["POST", "example.com"]);
    expect(line.hint).toBe("y send it · n stop");
    expect(noGrant(submit)).toBe(true);
    expect(agentAlertText(submit)).toBe("claude-code asks to send a form");
    // Behaviour 4: what else the form sends follows what the fill puts in.
    const sent = {
      ...submit,
      what: {
        ...submit.what,
        sent: {
          fields: [
            { name: "plan", value: "pro" },
            { name: "pin", secret: true },
          ],
          hidden: 1,
          more: 0,
        },
      },
    };
    expect(text(questionLine(sent, { grantMinutes: 10 }))).toBe(
      '▲ claude-code wants to send a form: 2 "Sign up · Example" → POST example.com/api/signup  after filling 1 field: sd Email = "ada@example.com"  also plan "pro", pin •••, + 1 hidden',
    );
    const only = { ...sent, what: { ...sent.what, sent: { fields: [], hidden: 0, more: 0 } } };
    expect(text(questionLine(only, { grantMinutes: 10 }))).toBe(
      '▲ claude-code wants to send a form: 2 "Sign up · Example" → POST example.com/api/signup  after filling 1 field: sd Email = "ada@example.com"',
    );
  });

  test("denials and timeouts", () => {
    expect(deniedNotice(read, "user")).toBe("denied vimma_read_page to example-agent");
    expect(deniedNotice(read, "timeout")).toBe("agent request timed out (denied)");
    expect(deniedNotice(read, "mute")).toBe(
      "denied vimma_read_page to example-agent; muted until it reconnects",
    );
    expect(deniedNotice(full, "user")).toBe("denied vimma-ctl full control");
  });

  test("the desktop notification names the client and the kind of request, never a URL", () => {
    expect(agentAlertText(read)).toBe(
      "example-agent asks to use Vimma's agent workspace (read a page)",
    );
    expect(agentAlertText(open)).toBe(
      "example-agent asks to use Vimma's agent workspace (open a page)",
    );
    expect(agentAlertText(keys)).toBe(
      "claude-code asks to use Vimma's agent workspace (move around a page)",
    );
    expect(agentAlertText(full)).toBe("vimma-ctl asks for full control of Vimma (every workspace)");
    for (const q of [read, open]) expect(agentAlertText(q)).not.toMatch(/github|docs\.rs|http/);
  });
});

describe("the status bar's agent state (decision 24)", () => {
  test("nothing without an agent connection or a question", () => {
    expect(agentState({ connections: 0, waiting: 0, grants: [], ranAt: null, now: 0 })).toBe(null);
  });
  test("waiting questions, the shortest grant in minutes, a request that just ran", () => {
    const base = { connections: 1, waiting: 0, grants: [], ranAt: null, now: 0 };
    expect(agentState(base)).toEqual({ waiting: 0, minutes: null, ran: false });
    expect(agentState({ ...base, waiting: 2 })).toMatchObject({ waiting: 2 });
    expect(agentState({ ...base, grants: [{ until: 14 * MIN }, { until: 30 * MIN }] })).toEqual({
      waiting: 0,
      minutes: 14,
      ran: false,
    });
    expect(agentState({ ...base, grants: [{ until: Infinity }] })?.minutes).toBe(Infinity);
    expect(agentState({ ...base, ranAt: 0, now: 1999 })?.ran).toBe(true);
    expect(agentState({ ...base, ranAt: 0, now: 2000 })?.ran).toBe(false);
  });
  test("a full-control question with no agent connected still shows", () => {
    expect(agentState({ connections: 0, waiting: 1, grants: [], ranAt: null, now: 0 })).toEqual({
      waiting: 1,
      minutes: null,
      ran: false,
    });
  });
});

describe(":control (decision 29 D)", () => {
  test("parses on <minutes>, off, and the status", () => {
    expect(parseControlCommand("")).toEqual({ kind: "status" });
    expect(parseControlCommand(" on 15 ")).toEqual({ kind: "on", minutes: 15 });
    expect(parseControlCommand("off")).toEqual({ kind: "off" });
    expect(parseControlCommand(`on ${CONTROL_MAX_MINUTES}`)).toEqual({
      kind: "on",
      minutes: CONTROL_MAX_MINUTES,
    });
  });
  test.each(["on", "on 0", "on -5", "on 1.5", `on ${CONTROL_MAX_MINUTES + 1}`, "on x", "maybe"])(
    "refuses %j",
    (t) => {
      expect(parseControlCommand(t).kind).toBe("refuse");
    },
  );
  // mcp-drive D22 (security.md M22): while MCP is on, an agent with a shell can use full
  // control too, so the question says what it gives away.
  test("while MCP is on, the question says full control reaches beyond the agent workspace", () => {
    // The name is set apart as its own bidi run (security.md M4), as in the question line.
    expect(controlOnQuestion(15, "agent")).toBe(
      'Turn on full control for 15 min? It reaches every workspace and tab, not only "\u2068agent\u2069", ' +
        "and any AI agent with a shell on this machine can use it. y/N",
    );
    expect(controlOnQuestion(1, "bots\n\u202e")).toBe(
      'Turn on full control for 1 min? It reaches every workspace and tab, not only "\u2068bots\u2069", ' +
        "and any AI agent with a shell on this machine can use it. y/N",
    );
  });
  test("the question and the status", () => {
    expect(controlOnQuestion(15)).toBe(
      "Turn on full control (vimma-ctl: keys in this window, every workspace) for 15 min? y/N",
    );
    expect(controlOnQuestion(15, null)).toBe(controlOnQuestion(15));
    expect(controlStatus({ enabled: false, until: null, now: 0 })).toBe(
      "full control off (:control on <minutes>)",
    );
    expect(controlStatus({ enabled: true, until: 14 * MIN + 1, now: 0 })).toBe(
      "full control on, 15m left",
    );
    expect(controlStatus({ enabled: true, until: null, now: 0 })).toBe(
      "full control on (vimma.control.enabled, no time limit)",
    );
  });
});

// The end time of :control on fails closed.
describe(":control's end time", () => {
  const now = 1_800_000_000_000;
  test("no pref: no end time (control set in about:config)", () => {
    expect(controlEnd(undefined, now)).toEqual({ kind: "none" });
  });
  test("a time ahead, within 1440 minutes and a minute: control stays on until then", () => {
    expect(controlEnd(String(now + 15 * MIN), now)).toEqual({
      kind: "until",
      until: now + 15 * MIN,
    });
    expect(controlEnd(String(now + (CONTROL_MAX_MINUTES + 1) * MIN), now).kind).toBe("until");
  });
  test.each([
    ["passed", String(now - 1)],
    ["now", String(now)],
    [
      "beyond the cap (a clock moved back, or a hand edit)",
      String(now + (CONTROL_MAX_MINUTES + 2) * MIN),
    ],
    ["empty", ""],
    ["zero", "0"],
    ["negative", "-5"],
    ["not a number", "soon"],
    ["a fraction", "1.5"],
    ["seconds in exponent form", "1e15"],
    ["too long to be exact", "99999999999999999999"],
  ])("%s: off", (_why, raw) => {
    expect(controlEnd(raw, now)).toEqual({ kind: "off" });
  });
});

// docs/specs/vimma-mcp.md, decision 31 (sub-PR 2c): a download asks with its name, size, type
// and host, never the URL; a dangerous one is allowed only with `!`, for that one file.
describe("a download's question (decision 31 a, d)", () => {
  const none = { count: "" };
  const download = {
    tool: "vimma_download",
    label,
    what: {
      name: "report.pdf",
      size: 2_100_000,
      type: "application/pdf",
      ext: "pdf",
      host: "example.com",
    },
  };
  const page = { ...download, label: { client: "a page in the agent workspace" } };

  test("name, size, type and extension, and the host in bold; no URL", () => {
    const line = questionLine(download, { grantMinutes: 10 });
    expect(text(line)).toBe(
      '◇ example-agent wants vimma_download: "report.pdf" 2.1 MB application/pdf (.pdf) ' +
        "from example.com",
    );
    expect(line.parts.filter((p) => p.strong).map((p) => p.text)).toEqual(["example.com"]);
    expect(line.hint).toBe("y once · 10a 10 min · n deny · x mute");
  });

  test("an unknown size and type say so", () => {
    const what = { name: "blob", size: -1, type: "", ext: "", host: "example.com" };
    expect(text(questionLine({ ...download, what }, { grantMinutes: 10 }))).toBe(
      '◇ example-agent wants vimma_download: "blob" unknown size unknown type from example.com',
    );
  });

  test("a dangerous file says why, and only ! allows it", () => {
    const what = { ...download.what, name: "setup.sh", danger: "a script" };
    const line = questionLine({ ...download, what }, { grantMinutes: 10 });
    expect(text(line)).toBe(
      '◇ example-agent wants vimma_download: "setup.sh" 2.1 MB application/pdf (.pdf) ' +
        "from example.com — ⚠ a script",
    );
    expect(line.hint).toBe("! allow this one file · n deny");
  });

  test("a download no agent asked for (a page's own) cannot be granted", () => {
    const line = questionLine(page, { grantMinutes: 10 });
    expect(text(line)).toMatch(/^◇ a page in the agent workspace wants vimma_download: /);
    expect(line.hint).toBe("y once · n deny");
  });

  test("the name is isolated text, cut at 60 columns", () => {
    const what = { ...download.what, name: `\u202e${"x".repeat(100)}.pdf` };
    const line = questionLine({ ...download, what }, { grantMinutes: 10 });
    const name = line.parts.find((p) => p.isolate === "auto");
    expect(name?.text).not.toMatch(/\u202e/);
    expect(textWidth(name?.text ?? "")).toBeLessThanOrEqual(60);
  });

  test("! allows a dangerous one; y, a and counts do nothing there", () => {
    const d = { dangerous: true };
    expect(promptKey(none, "!", d)).toEqual({ kind: "answer", answer: { kind: "once" } });
    for (const key of ["y", "Y", "a", "5"])
      expect(promptKey(none, key, d)).toEqual({ kind: "ignore" });
    expect(promptKey(none, "n", d)).toEqual({ kind: "answer", answer: { kind: "deny" } });
    expect(promptKey(none, "x", d)).toEqual({ kind: "answer", answer: { kind: "mute" } });
    expect(promptKey(none, "!")).toEqual({ kind: "ignore" });
  });

  test("a page's download: y or n, no grant, and x is a plain no", () => {
    const p = { noGrant: true };
    expect(promptKey(none, "y", p)).toEqual({ kind: "answer", answer: { kind: "once" } });
    expect(promptKey(none, "a", p)).toEqual({ kind: "ignore" });
    expect(promptKey(none, "3", p)).toEqual({ kind: "ignore" });
    expect(promptKey(none, "x", p)).toEqual({ kind: "answer", answer: { kind: "deny" } });
  });

  test("under a grant, the notice; the notification names no file or host", () => {
    expect(ranNotice(download, 9 * MIN, 0)).toBe(
      'example-agent downloads "report.pdf" (grant, 9m left)',
    );
    expect(agentAlertText(download)).toBe(
      "example-agent asks to use Vimma's agent workspace (download a file)",
    );
  });
});

// docs/specs/mcp-drive.md D2-D6 (security.md M19): vimma_show asks y or n for one agent tab, no
// grant, and the notice after it says how to get back.
describe("vimma_show's question and notice (mcp-drive D2-D6)", () => {
  const show = { ...keys, tool: "vimma_show", what: { ...keys.what, keys: undefined } };
  const none = { count: "" };

  test("it names the tab it would show, and offers only y and n", () => {
    const line = questionLine(show, { grantMinutes: 15 });
    expect(text(line)).toBe(
      '◇ claude-code wants vimma_show: 2 "Pricing · Example" example.com/pricing ' +
        '(switches you to "agent")',
    );
    expect(line.hint).toBe("y show it · n deny");
    expect(line.label).toBe(text(line));
    const named = questionLine(show, { grantMinutes: 15, agentWorkspace: "bots" });
    expect(text(named)).toMatch(/\(switches you to "bots"\)$/);
    expect(named.parts.find((p) => p.text === "bots")?.isolate).toBe("auto");
  });

  test("no grant: a, counts and x do not grant or mute", () => {
    expect(noGrant(show)).toBe(true);
    expect(noGrant(keys)).toBe(false);
    expect(noGrant(read)).toBe(false);
    const p = { noGrant: noGrant(show) };
    expect(promptKey(none, "y", p)).toEqual({ kind: "answer", answer: { kind: "once" } });
    expect(promptKey(none, "a", p)).toEqual({ kind: "ignore" });
    expect(promptKey(none, "1", p)).toEqual({ kind: "ignore" });
    expect(promptKey(none, "x", p)).toEqual({ kind: "answer", answer: { kind: "deny" } });
  });

  test("the notice after the switch says ctrl+^ goes back, and names another window", () => {
    expect(shownNotice(show, { otherWindow: false })).toBe(
      "showing the tab of claude-code · ctrl+^ goes back",
    );
    expect(shownNotice(show, { otherWindow: true })).toBe(
      "showing the tab of claude-code, shown in the other window · ctrl+^ there goes back",
    );
    expect(shownNotice({ ...show, label: null }, { otherWindow: false })).toBe(
      "showing the tab of an agent · ctrl+^ goes back",
    );
    // Already on the agent workspace: a plain tab selection, so ctrl+^ would not go back.
    expect(shownNotice(show, { otherWindow: false, switched: false })).toBe(
      "showing the tab of claude-code",
    );
  });

  test("the desktop notification names no title or URL", () => {
    expect(agentAlertText(show)).toBe(
      "claude-code asks to use Vimma's agent workspace (show you a page)",
    );
  });
});

describe(":mcp log of a show that failed after the yes (mcp-drive D14)", () => {
  test("it reads as failed, not as allowed", () => {
    const e: LogEntry = {
      at: 0,
      client: "claude-code",
      tool: "vimma_show",
      title: "A",
      detail: "",
      outcome: "failed",
    };
    expect(logLine(e)).toMatch(/ · failed$/);
  });
});

describe(":mcp log of an API call (agent-apis behaviour 19)", () => {
  test("the reply's status, or why the request stopped, is a row of its own", () => {
    const e: LogEntry = {
      at: 0,
      client: "claude-code",
      tool: "vimma_api_call",
      title: "",
      detail: "github GET https://api.github.com/user",
      outcome: "replied",
      why: "200",
    };
    expect(logLine(e)).toMatch(
      /vimma_api_call \u2068github GET https:\/\/api\.github\.com\/user\u2069 · replied 200$/,
    );
    expect(logLine({ ...e, outcome: "stopped", why: "local address" })).toMatch(
      / · stopped \(local address\)$/,
    );
    // An entry that changed after the yes is not a tab that changed (behaviour 18).
    expect(logLine({ ...e, outcome: "changed" })).toMatch(
      / · denied \(its file or the token changed\)$/,
    );
  });
  test("a write's value keeps its runs of spaces, as it is sent", () => {
    const w = {
      tool: "vimma_api_call",
      label: { client: "a" },
      what: {
        service: "s",
        method: "POST",
        url: "https://x.example/p",
        host: "x.example",
        write: { fields: [{ name: "q", value: '"a  b"' }], more: 0 },
      },
    };
    expect(text(questionLine(w, { grantMinutes: 0 }))).toContain('q "a  b"');
  });
});

// docs/specs/mcp-consequence.md Behaviour 1, 4, 5: under a grant, a form checkpoint that may be
// allowed offers `a` for that button on that site; a payment never does.
describe("a form allowed for the grant (mcp-consequence K5)", () => {
  const form = {
    tool: "vimma_activate",
    label: { client: "claude-code" },
    what: {
      tab: "7",
      index: 2,
      title: "Kori · Kauppa",
      url: "https://shop.example/kori",
      label: "ad",
      kind: "button",
      text: "Lisää koriin",
      submit: {
        method: "post",
        action: "https://shop.example/cart",
        host: "shop.example",
        fields: 2,
      },
      sent: { fields: [{ name: "zip", value: "00100" }], hidden: 1, more: 0 },
      here: { site: "shop.example", key: "k" },
    },
  };

  test("a form checkpoint under a grant offers a", () => {
    expect(questionLine(form, { grantMinutes: 0 }).hint).toBe("y send it · a always here · n stop");
    expect(promptKey({ count: "" }, "a", { noGrant: true, here: true })).toEqual({
      kind: "answer",
      answer: { kind: "here" },
    });
    // A count before it means nothing: the allowance lasts as the grant does.
    expect(promptKey({ count: "15" }, "a", { noGrant: true, here: true })).toEqual({
      kind: "answer",
      answer: { kind: "here" },
    });
    expect(promptKey({ count: "" }, "5", { noGrant: true, here: true })).toEqual({
      kind: "ignore",
    });
  });

  test("a payment checkpoint never offers a", () => {
    const pay = { ...form, what: { ...form.what, pay: { text: "Osta", site: "shop.example" } } };
    expect(questionLine(pay, { grantMinutes: 0 }).hint).toBe("y pay · n stop");
    const plain = { ...form, what: { ...form.what, here: undefined } };
    expect(questionLine(plain, { grantMinutes: 0 }).hint).toBe("y send it · n stop");
    expect(promptKey({ count: "" }, "a", { noGrant: true })).toEqual({ kind: "ignore" });
  });

  test("the allowance's notice and log outcome", () => {
    expect(checkpointNotice(form, true)).toBe(
      'allowed "Lisää koriin" on shop.example for 50 sends in this grant',
    );
    expect(checkpointNotice(form)).toBe("allowed sending the form to shop.example");
    // A queue's entry, its connection included: the row leaves it out.
    const entry = {
      at: 0,
      conn: 1,
      client: "claude-code",
      tool: "vimma_activate",
      title: "Kori",
      detail: "ad",
      outcome: "checkpoint-here" as const,
    };
    const row = logLine(entry);
    expect(row).toMatch(/allowed \(checkpoint, for the grant\)$/);
  });

  test("a form run under a grant names where it went", () => {
    const { here, ...rest } = form.what;
    void here;
    expect(ranNotice({ ...form, what: rest }, Infinity, 0)).toBe(
      'claude-code clicked button "Lisää koriin" in "Kori · Kauppa" and sent the form to POST shop.example (grant)',
    );
  });
});

// Issue #1119: edges the weekly mutation run found unpinned.
describe("the question line's edges (mutation-tested)", () => {
  type Line = { parts: unknown[] };
  /** Every part of a line is an object with its text, nothing spread into it by mistake. */
  const wellFormed = (line: Line) =>
    line.parts.every(
      (p) =>
        typeof p === "object" && p !== null && typeof (p as { text: unknown }).text === "string",
    );

  test("spaces left around a control character become one", () => {
    expect(clientName({ client: "a \u0007 b" })).toBe("a b");
    expect(clientName({ client: "\u202E  b  " })).toBe("b");
  });

  test("a tab without a place in the workspace is named by its title alone", () => {
    const { index, ...what } = read.what;
    void index;
    expect(text(questionLine({ ...read, what }, { grantMinutes: 15 }))).toBe(
      '◇ example-agent wants vimma_read_page: "Pull requests · vimma-browser/vimma" ' +
        "github.com/vimma-browser/vimma/pulls",
    );
  });

  test("an open with no host, or a host not in its URL, bolds nothing", () => {
    for (const host of [undefined, "", "example.org"]) {
      const line = questionLine({ ...open, what: { ...open.what, host } }, { grantMinutes: 10 });
      expect(line.parts.slice(-1)).toEqual([
        { text: "https://docs.rs/serde/latest/serde/", isolate: "ltr" },
      ]);
      expect(line.parts.filter((p) => p.strong)).toEqual([]);
    }
    // A URL that ends with its host has no empty part after it.
    const bare = questionLine(
      { ...open, what: { url: "https://docs.rs", host: "docs.rs" } },
      { grantMinutes: 10 },
    );
    expect(bare.parts.slice(-2)).toEqual([
      { text: "https://", isolate: "ltr" },
      { text: "docs.rs", strong: true, isolate: "ltr" },
    ]);
  });

  test("a download without a size, a type or an extension says so; with one, its extension", () => {
    const download = { tool: "vimma_download", label, what: { name: "blob", host: "example.com" } };
    expect(text(questionLine(download, { grantMinutes: 10 }))).toBe(
      '◇ example-agent wants vimma_download: "blob" unknown size unknown type from example.com',
    );
    const typed = {
      ...download,
      what: { ...download.what, size: 0, type: "text/csv", ext: "csv" },
    };
    expect(text(questionLine(typed, { grantMinutes: 10 }))).toBe(
      '◇ example-agent wants vimma_download: "blob" 0 B text/csv (.csv) from example.com',
    );
  });

  test("only a download can be a page's own; a question without a label or details is no checkpoint", () => {
    const pageLabel = { client: PAGE_CLIENT };
    expect(noGrant({ tool: "vimma_read_page", label: pageLabel, what: {} })).toBe(false);
    expect(noGrant({ tool: "vimma_download", label: pageLabel, what: {} })).toBe(true);
    const bare = { tool: "vimma_download", label: null } as unknown as Parameters<
      typeof noGrant
    >[0];
    expect(noGrant(bare)).toBe(false);
    expect(isCheckpoint(bare)).toBe(false);
    expect(questionLine(bare, { grantMinutes: 10 }).hint).toBe(
      "y once · 10a 10 min · n deny · x mute",
    );
  });

  test("an activation names the element's label, kind and text in quotes", () => {
    const click = {
      tool: "vimma_activate",
      label,
      what: { ...read.what, label: "sd", kind: "button", text: "Merge" },
    };
    expect(text(questionLine(click, { grantMinutes: 10 }))).toBe(
      '◇ example-agent wants vimma_activate: 2 "Pull requests · vimma-browser/vimma" ' +
        'github.com/vimma-browser/vimma/pulls  sd button "Merge"',
    );
  });

  test("a form checkpoint: fields past the cap, hidden ones, nothing to say", () => {
    const form = (sent?: SentWhat) => ({
      tool: "vimma_activate",
      label,
      what: {
        title: "Shop",
        submit: { method: "post", action: "https://shop.example/cart", host: "shop.example" },
        sent,
      },
    });
    const ask = (sent?: SentWhat) => questionLine(form(sent), { grantMinutes: 10 });
    const head = '▲ example-agent wants to send a form: "Shop" → POST shop.example/cart';
    expect(text(ask({ fields: [], hidden: 0, more: 3 }))).toBe(`${head}  … (3 more)`);
    expect(text(ask({ hidden: 2 }))).toBe(`${head}  + 2 hidden`);
    expect(text(ask({ fields: [], hidden: 0, more: 0 }))).toBe(head);
    for (const sent of [
      { fields: [], hidden: 0, more: 0 },
      { fields: [{ name: "a", value: "1" }, { name: "b" }], hidden: 0, more: 0 },
    ]) {
      expect(wellFormed(ask(sent)), JSON.stringify(sent)).toBe(true);
    }
    // A field without a name or a value is shown empty, never "undefined".
    expect(text(ask({ fields: [{}, null], hidden: 0, more: 0 }))).toBe(`${head}   "",  ""`);
    // The field count without a list of what is sent.
    const counted = questionLine(
      {
        ...form(undefined),
        what: { ...form(undefined).what, submit: { ...form(undefined).what.submit, fields: 2 } },
      },
      { grantMinutes: 10 },
    );
    expect(text(counted)).toBe(`${head} (2 fields)`);
    expect(wellFormed(counted)).toBe(true);
  });

  test("a form checkpoint's fields fill 160 columns exactly; past them, the rest are counted", () => {
    // Each field is 40 columns wide: `n "…"` and the ", " before all but the first.
    const field = (i: number) => ({ name: "n", value: "v".repeat(i ? 34 : 36) });
    const ask = (n: number, rest: object = {}) =>
      text(
        questionLine(
          {
            tool: "vimma_activate",
            label,
            what: {
              title: "Shop",
              submit: { method: "post", action: "https://shop.example/cart", host: "shop.example" },
              sent: {
                fields: Array.from({ length: n }, (_, i) => field(i)),
                hidden: 0,
                more: 0,
                ...rest,
              },
            },
          },
          { grantMinutes: 10 },
        ),
      );
    expect(ask(4)).toMatch(/v" *$/);
    expect(ask(4)).not.toContain("more");
    expect(ask(5)).toMatch(/v", … \(1 more\)$/);
    expect(ask(6, { more: 2, hidden: 1 })).toMatch(/v", … \(4 more\), \+ 1 hidden$/);
  });

  test("a fill's fields fill 160 columns exactly, and fit whole; past them, or cut, they do not", () => {
    // Each field is 40 columns wide: `a n = "…"` and the ", " before all but the first.
    const field = (i: number) => ({ label: "a", name: "n", value: "v".repeat(i ? 30 : 32) });
    const what = (n: number) => ({
      ...read.what,
      fields: Array.from({ length: n }, (_, i) => field(i)),
    });
    const ask = (n: number) =>
      questionLine({ tool: "vimma_fill", label, what: what(n) }, { grantMinutes: 10 });
    expect(text(ask(4))).toMatch(/v"$/);
    expect(fillFits(what(4))).toBe(true);
    expect(text(ask(5))).toMatch(/v", … \(1 more\)$/);
    expect(fillFits(what(5))).toBe(false);
    expect(fillFits({ fields: [{ label: "a", name: "n", value: "v".repeat(41) }] })).toBe(false);
    expect(fillFits({ fields: [{ label: "a", name: "n".repeat(25), value: "v" }] })).toBe(false);
    expect(
      fillFits({ fields: [{ label: "a", name: "n".repeat(24), value: "v".repeat(40) }] }),
    ).toBe(true);
  });

  test("a fill: no fields, a field that is null, an unchecked box, a long name cut at its end", () => {
    const ask = (fields: unknown) =>
      questionLine(
        { tool: "vimma_fill", label, what: { ...read.what, fields } },
        { grantMinutes: 10 },
      );
    const tab =
      '◇ example-agent wants vimma_fill: 2 "Pull requests · vimma-browser/vimma" github.com/vimma-browser/vimma/pulls';
    expect(text(ask(undefined))).toBe(`${tab}  0 fields: `);
    expect(text(ask([null]))).toBe(`${tab}   = ""`);
    expect(text(ask([{ label: "a", name: "agree", value: false }]))).toBe(
      `${tab}  a agree = unchecked`,
    );
    expect(text(ask([{ label: "a", name: `${"n".repeat(30)}`, value: "v" }]))).toBe(
      `${tab}  a ${"n".repeat(23)}… = "v"`,
    );
    // A first field wider than the line is counted, with nothing before it.
    expect(text(ask([{ label: "x".repeat(200), name: "n", value: "v" }]))).toBe(
      `${tab}  … (1 more)`,
    );
    // No part of a field is empty text.
    const parts = ask([{ label: "", name: "", value: "" }]).parts;
    expect(
      parts
        .slice(parts.findIndex((p) => p.text === "github.com/vimma-browser/vimma/pulls") + 1)
        .every((p) => p.text),
    ).toBe(true);
  });

  test("a step whose payment detail is not an object asks as a form", () => {
    const q = { tool: "vimma_activate", label, what: { title: "Shop", pay: NOT_AN_OBJECT } };
    expect(text(questionLine(q, { grantMinutes: 10 }))).toBe(
      '▲ example-agent wants to send a form: "Shop"',
    );
    expect(questionLine(q, { grantMinutes: 10 }).hint).toBe("y send it · n stop");
  });

  test("the keys: N denies, shift+y allows, only a lone digit counts, backspace needs one", () => {
    const none = { count: "" };
    expect(promptKey(none, "N")).toEqual({ kind: "answer", answer: { kind: "deny" } });
    expect(promptKey(none, "shift+y")).toEqual({ kind: "answer", answer: { kind: "once" } });
    expect(promptKey(none, "5x")).toEqual({ kind: "ignore" });
    expect(promptKey(none, "backspace")).toEqual({ kind: "ignore" });
    expect(promptKey({ count: "12" }, "q")).toEqual({ kind: "ignore" });
    expect(promptKey({ count: "123" }, "backspace")).toEqual({ kind: "count", count: "12" });
  });

  test("the time left counts from now, not from the epoch", () => {
    const now = 1_800_000_000_000;
    expect(ranNotice(read, now + 5 * MIN, now)).toBe(
      'example-agent read "Pull requests · vimma-browser/vimma" (grant, 5m left)',
    );
    expect(controlStatus({ enabled: true, until: now + 5 * MIN, now })).toBe(
      "full control on, 5m left",
    );
    const base = { connections: 1, waiting: 0, ranAt: null, now };
    expect(agentState({ ...base, grants: [{ until: now + 5 * MIN }] })?.minutes).toBe(5);
    expect(agentState({ ...base, grants: [], ranAt: now - 1000 })?.ran).toBe(true);
    expect(agentState({ ...base, grants: [], ranAt: now - 3000 })?.ran).toBe(false);
  });

  test(":control: no text is the status; on takes one minute up; one word more refuses", () => {
    expect(parseControlCommand(undefined)).toEqual({ kind: "status" });
    expect(parseControlCommand("ON 1")).toEqual({ kind: "on", minutes: 1 });
    for (const t of ["off now", "on 15 more", "15 on", "of"]) {
      expect(parseControlCommand(t), t).toEqual({
        kind: "refuse",
        text: `:control takes on <minutes> (1 to ${CONTROL_MAX_MINUTES}) or off`,
      });
    }
  });

  test(":control's end time: digits alone, nothing around them", () => {
    const now = 1_800_000_000_000;
    const at = now + 15 * MIN;
    expect(controlEnd(` ${at}`, now)).toEqual({ kind: "off" });
    expect(controlEnd(`${at}\n`, now)).toEqual({ kind: "off" });
    expect(controlEnd(`0x${at.toString(16)}`, now)).toEqual({ kind: "off" });
  });
});

describe("notices, the transcript and :mcp log, at their edges (mutation-tested)", () => {
  test("full control shows a code only when it is a string of the code's own characters", () => {
    const ask = (code: unknown) =>
      text(questionLine({ ...full, what: { code } }, { grantMinutes: 10 }));
    expect(ask("K7Q2")).toMatch(/^◇ vimma-ctl with code K7Q2 wants full control/);
    for (const code of [2345, "ABIO", "K7Q", "K7Q22", ["K7Q2"]]) {
      expect(ask(code), String(code)).toMatch(/^◇ a client with no code wants full control/);
    }
  });

  test(":control on takes plain digits only", () => {
    for (const t of ["on 1e3", "on 0x10", "on +5"]) {
      expect(parseControlCommand(t).kind, t).toBe("refuse");
    }
  });

  test("a step of a tool with no words of its own is named by the tool", () => {
    expect(stepText({ tool: "vimma_future", what: {} })).toBe("used vimma_future");
    expect(stepText({ tool: "vimma_keys", what: { keys: "3j", title: "T" } })).toBe(
      'pressed 3j in "T"',
    );
    // A click whose submit detail is not an object names no form.
    expect(
      stepText({
        tool: "vimma_activate",
        what: { kind: "button", text: "Go", title: "T", submit: NOT_AN_OBJECT },
      }),
    ).toBe('clicked button "Go" in "T"');
  });

  test("a checkpoint in the transcript: a payment without a total, a form without a host", () => {
    expect(checkpointText({ what: { pay: { site: "shop.example" } } })).toBe(
      "▲ asked to pay on shop.example",
    );
    const long = `Total 42,90 € ${"incl. VAT ".repeat(6)}`;
    expect(checkpointText({ what: { pay: { site: "shop.example", total: long } } })).toBe(
      `▲ asked to pay on shop.example · the page says "${long.slice(0, 39)}…"`,
    );
    expect(checkpointText({ what: { pay: NOT_AN_OBJECT, submit: { host: "shop.example" } } })).toBe(
      "▲ asked to send a form to shop.example",
    );
    expect(checkpointText({ what: { submit: { action: "https://shop.example/cart?x=1" } } })).toBe(
      "▲ asked to send a form to shop.example/cart?x=1",
    );
    expect(
      checkpointText({ what: { submit: { host: "a.example", action: "https://b.example/" } } }),
    ).toBe("▲ asked to send a form to a.example");
  });

  test("a checkpoint's yes without a host names the destination; without either, nothing", () => {
    expect(
      checkpointNotice({
        tool: "vimma_activate",
        label,
        what: { submit: { action: "https://shop.example/cart" } },
      }),
    ).toBe("allowed sending the form to shop.example/cart");
    expect(checkpointNotice({ tool: "vimma_activate", label, what: {} })).toBe(
      "allowed sending the form to ",
    );
  });

  test("a show in another window, of a window already on the agent workspace", () => {
    const show = { tool: "vimma_show", label, what: {} };
    expect(shownNotice(show, { otherWindow: true, switched: false })).toBe(
      "showing the tab of example-agent in the other window",
    );
  });

  test("the notification of a question without details, or of a tool it does not know", () => {
    expect(agentAlertText({ tool: "vimma_tabs", label } as never)).toBe(
      "example-agent asks to use Vimma's agent workspace (list its tabs)",
    );
    expect(agentAlertText({ tool: "vimma_future", label, what: {} })).toBe(
      "example-agent asks to use Vimma's agent workspace (use a tool)",
    );
  });

  test(":mcp log: an empty detail adds nothing, a long one is cut at its end, a stop says why", () => {
    const e: LogEntry = {
      at: new Date(2026, 0, 1, 9, 5, 7).getTime(),
      client: "claude-code",
      tool: "vimma_keys",
      title: "",
      detail: "",
      outcome: "yes",
    };
    expect(logLine(e)).toBe("09:05:07 \u2068claude-code\u2069 vimma_keys · allowed");
    expect(logLine({ ...e, detail: "k".repeat(130) })).toBe(
      `09:05:07 \u2068claude-code\u2069 vimma_keys \u2068${"k".repeat(119)}…\u2069 · allowed`,
    );
    expect(logLine({ ...e, outcome: "stopped" })).toBe(
      "09:05:07 \u2068claude-code\u2069 vimma_keys · stopped (early)",
    );
    expect(logLine({ ...e, outcome: "stopped", why: "budget" } as LogEntry)).toBe(
      "09:05:07 \u2068claude-code\u2069 vimma_keys · stopped (budget)",
    );
  });
});

// security.md M4: what an agent or a page chose is drawn as its own bidi run.
describe("every chosen text is its own bidi run (mutation-tested)", () => {
  const isolation = (line: { parts: { text: string; isolate?: string }[] }, t: string) =>
    line.parts.find((p) => p.text === t)?.isolate;

  test("a download's name, an element's text, a replaced tab's title and the host", () => {
    const download = {
      tool: "vimma_download",
      label,
      what: { name: "report.pdf", size: 1, type: "application/pdf", host: "example.com" },
    };
    const d = questionLine(download, { grantMinutes: 10 });
    expect(isolation(d, "report.pdf")).toBe("auto");
    expect(isolation(d, "example.com")).toBe("ltr");
    const click = {
      tool: "vimma_activate",
      label,
      what: { ...read.what, label: "sd", kind: "button", text: "Merge" },
    };
    expect(isolation(questionLine(click, { grantMinutes: 10 }), "Merge")).toBe("auto");
    const fill = {
      tool: "vimma_fill",
      label,
      what: { ...read.what, fields: [{ label: "sd", name: "Email", value: "a" }] },
    };
    expect(isolation(questionLine(fill, { grantMinutes: 10 }), "Email")).toBe("auto");
    const into = { ...open, what: { ...open.what, tab: "7", title: "Old" } };
    expect(isolation(questionLine(into, { grantMinutes: 10 }), "Old")).toBe("auto");
  });

  test("a checkpoint's client, title, keys and site", () => {
    const form = {
      tool: "vimma_activate",
      label,
      what: {
        title: "Shop",
        submit: { method: "post", action: "https://a.example/", host: "a.example" },
      },
    };
    const f = questionLine(form, { grantMinutes: 10 });
    expect(isolation(f, "example-agent")).toBe("auto");
    expect(isolation(f, "Shop")).toBe("auto");
    const keyed = {
      ...keys,
      what: { ...keys.what, keys: "3j H", pay: { site: "shop.example", keys: "H" } },
    };
    const k = questionLine(keyed, { grantMinutes: 10 });
    expect(isolation(k, "H")).toBe("ltr");
    expect(isolation(k, "shop.example")).toBe("ltr");
    const followed = {
      ...keys,
      what: { ...keys.what, keys: "fsd", pay: { text: "Pay", site: "s.example" } },
    };
    expect(isolation(questionLine(followed, { grantMinutes: 10 }), "fsd")).toBe("ltr");
  });

  test("a click that pays shows no keys; a sent field's name and a total are cut at their end", () => {
    const pay = {
      tool: "vimma_activate",
      label,
      what: {
        keys: "x",
        pay: { text: "Pay", site: "shop.example", total: `Total ${"9".repeat(50)} €` },
        submit: { method: "post", action: "https://shop.example/", host: "shop.example" },
        sent: { fields: [{ name: "n".repeat(30), value: "v" }], hidden: 0, more: 0 },
      },
    };
    const line = text(questionLine(pay, { grantMinutes: 10 }));
    expect(line).not.toContain("keys");
    expect(line).toContain(` · the page says "Total ${"9".repeat(33)}…"`);
    expect(line).toContain(`  ${"n".repeat(23)}… "v"`);
  });

  test("a form's detail of what it sends that is not an object is not listed: the count is", () => {
    const form = {
      tool: "vimma_activate",
      label,
      what: {
        title: "Shop",
        submit: { method: "post", action: "https://a.example/", host: "a.example", fields: 2 },
        sent: NOT_AN_OBJECT,
      },
    };
    expect(text(questionLine(form, { grantMinutes: 10 }))).toBe(
      '▲ example-agent wants to send a form: "Shop" → POST a.example (2 fields)',
    );
  });

  test("a bookmarklet's folder path is its own bidi run in the question (security.md M4)", () => {
    const run = {
      tool: "vimma_bookmarklet",
      label,
      what: { title: "T", url: "https://a.example/", bookmarklet: "Tools/Dark" },
    };
    expect(questionLine(run, { grantMinutes: 10 }).parts).toContainEqual({
      text: "Tools/Dark",
      isolate: "auto",
    });
  });

  test("a step that followed no link is named as itself; :control on needs on first", () => {
    expect(stepText({ tool: "vimma_elements", what: { title: "T", followed: "x.example" } })).toBe(
      'listed the buttons and fields of "T"',
    );
    expect(parseControlCommand("at 15").kind).toBe("refuse");
  });
});

// docs/specs/agent-apis.md behaviour 17 and decision 15: a write asks as a checkpoint does, under
// any grant with y and n only, showing the method, the whole address and the body's fields.
describe("a write through an API (agent-apis behaviour 17)", () => {
  const write = {
    tool: "vimma_api_call",
    label: { client: "claude-code" },
    what: {
      service: "github",
      method: "POST",
      url: "https://api.github.com/repos/o/r/issues",
      host: "api.github.com",
      write: {
        fields: [
          { name: "title", value: '"Crash on start"' },
          { name: "body", value: '"Steps: 1. …" (212 characters)' },
          { name: "labels", value: '["bug"]' },
        ],
        more: 1,
      },
      detail: "github POST https://api.github.com/repos/o/r/issues  title …",
    },
  };

  test("its question is a checkpoint with the method, the whole address and the fields", () => {
    expect(isCheckpoint(write)).toBe(true);
    expect(noGrant(write)).toBe(true);
    const line = questionLine(write, { grantMinutes: 0 });
    expect(text(line)).toBe(
      "▲ claude-code wants to send a request: github → POST https://api.github.com/repos/o/r/issues" +
        '  title "Crash on start", body "Steps: 1. …" (212 characters), labels ["bug"], + 1 more',
    );
    expect(line.hint).toBe("y send it · n stop · :mcp request shows it whole");
    // y and n only: a, a count and x make no grant and no mute.
    expect(promptKey({ count: "" }, "a", { noGrant: noGrant(write) })).toEqual({ kind: "ignore" });
    expect(promptKey({ count: "" }, "5", { noGrant: noGrant(write) })).toEqual({ kind: "ignore" });
    expect(promptKey({ count: "" }, "x", { noGrant: noGrant(write) })).toEqual({
      kind: "answer",
      answer: { kind: "deny" },
    });
  });

  // Delivery 8 (behaviour 17): `:mcp request` shows the waiting write whole, since the question
  // line cuts each value at 40 columns; the hint says how to get there.
  test("its hint names :mcp request, which shows the whole body", () => {
    const whole = { ...write, what: { ...write.what, whole: '{\n  "title": "Crash on start"\n}' } };
    expect(questionLine(whole, { grantMinutes: 0 }).hint).toBe(
      "y send it · n stop · :mcp request shows it whole",
    );
    expect(requestView(whole)).toEqual({
      title:
        "▲ claude-code wants to send a request: github → POST " +
        "https://api.github.com/repos/o/r/issues",
      body: '{\n  "title": "Crash on start"\n}',
    });
    const token = { ...whole, what: { ...whole.what, token: true } };
    expect(requestView(token)?.title).toBe(
      "▲ claude-code wants to send a request with your token: github → POST " +
        "https://api.github.com/repos/o/r/issues",
    );
    // Only a write has a request to show: a read, a proposal and a page step have none.
    expect(requestView({ ...whole, what: { ...whole.what, write: undefined } })).toBeNull();
    expect(requestView({ tool: "vimma_api_propose", label: { client: "x" }, what: {} })).toBeNull();
    expect(requestView(read)).toBeNull();
    // Isolation and control characters go as they do in the question line.
    const odd = {
      ...whole,
      what: { ...whole.what, service: "git\u202ehub", url: "https://a.example/\u0007" },
    };
    const title = requestView(odd)?.title ?? "";
    expect(title.includes("\u202e") || title.includes("\u0007")).toBe(false);
    // The body is shown as a save's text is (agent-export behaviour 7): a format character,
    // such as a bidi override that would make a value read otherwise, as its code point.
    const bidi = { ...whole, what: { ...whole.what, whole: '{\n  "to": "evil\u202eelpmaxe"\n}' } };
    expect(requestView(bidi)?.body).toBe('{\n  "to": "evil⟨U+202E⟩elpmaxe"\n}');
  });

  test("with the token, without a body, and the notices", () => {
    const tokenDelete = {
      ...write,
      what: { ...write.what, method: "DELETE", token: true, write: { fields: [], more: 0 } },
    };
    expect(text(questionLine(tokenDelete, { grantMinutes: 0 }))).toBe(
      "▲ claude-code wants to send a request with your token: github → DELETE " +
        "https://api.github.com/repos/o/r/issues  no body",
    );
    expect(checkpointNotice(write)).toBe("allowed sending the request to POST api.github.com");
    expect(deniedNotice(write, "user")).toBe("stopped a request to api.github.com by claude-code");
    expect(checkpointText(write)).toBe("▲ asked to send a request to api.github.com");
    expect(agentAlertText(write)).toBe("claude-code asks to send a request to a service's API");
  });

  test("a long field list is shown whole: the line wraps rather than hide a field", () => {
    const fields = Array.from({ length: 12 }, (_, i) => ({
      name: `field${i}`,
      value: `"${"v".repeat(30)}"`,
    }));
    const long = { ...write, what: { ...write.what, write: { fields, more: 0 } } };
    const t = text(questionLine(long, { grantMinutes: 0 }));
    expect(t).toContain('field0 "');
    expect(t).toContain(`field11 "${"v".repeat(30)}"`);
    expect(t).not.toContain("more");
  });
});

// docs/specs/agent-apis.md behaviours 22 to 25, decision 21 (Delivery 7): a proposal asks as a
// checkpoint, under any grant with y and n only, showing the name, base whole and spec whole;
// a proposed entry's first call on another connection names it as proposed and shows base whole.
describe("a proposal of a service (agent-apis behaviours 22 to 25)", () => {
  const proposal = {
    tool: "vimma_api_propose",
    label: { client: "claude-code" },
    what: {
      proposal: true,
      name: "petstore",
      spec: "https://petstore3.swagger.io/api/v3/openapi.json",
      base: "https://petstore3.swagger.io/api/v3",
      host: "petstore3.swagger.io",
      detail: "petstore → https://petstore3.swagger.io/api/v3 · description …",
    },
  };

  test("its question is a checkpoint with the name, base whole and spec whole", () => {
    expect(isCheckpoint(proposal)).toBe(true);
    expect(noGrant(proposal)).toBe(true);
    const line = questionLine(proposal, { grantMinutes: 0 });
    // Behaviour 30 (Delivery 10): what the service may do; how long it lasts is the answer's.
    expect(text(line)).toBe(
      '▲ claude-code proposes an API: "petstore" → requests go to ' +
        "https://petstore3.swagger.io/api/v3 · description " +
        "https://petstore3.swagger.io/api/v3/openapi.json · reads only, no token",
    );
    expect(line.parts.find((p) => p.strong)?.text).toBe("petstore3.swagger.io");
    expect(promptKey({ count: "" }, "a", { noGrant: noGrant(proposal) })).toEqual({
      kind: "ignore",
    });
    expect(checkpointNotice(proposal)).toBe('allowed keeping "petstore" in apis/');
    expect(checkpointNotice(proposal, false, "try")).toBe(
      'allowed trying "petstore", read-only, for claude-code (:api keep petstore keeps it)',
    );
    expect(deniedNotice(proposal, "user")).toBe('stopped a proposal of "petstore" by claude-code');
    expect(checkpointText(proposal)).toBe(
      '▲ asked to add the API "petstore" (petstore3.swagger.io)',
    );
    expect(agentAlertText(proposal)).toBe("claude-code asks to try or keep a service's API");
    expect(stepText(proposal)).toBe('proposed the API "petstore"');
  });

  // Behaviour 55: the hint names the try's lifetime, the connection of an MCP client or the
  // conversation in Vimma's chat, in place of "for this task".
  test("the hint names how long a try lasts", () => {
    expect(questionLine(proposal, { grantMinutes: 0 }).hint).toBe(
      "t try until this agent quits · k keep · n no",
    );
    const chat = { ...proposal, what: { ...proposal.what, lifetime: "conversation" } };
    expect(questionLine(chat, { grantMinutes: 0 }).hint).toBe(
      "t try in this conversation · k keep · n no",
    );
  });

  // Behaviours 30 and 36 (Delivery 11): the purpose as an escaped string in quotes, and the
  // operations the description holds, counted once it was read before the question.
  test("the question shows the purpose in quotes and the operations it holds", () => {
    const scoped = {
      ...proposal,
      what: {
        ...proposal.what,
        purpose: 'list the "sold" pets \\ today',
        operations: '87 of 1,281 operations ("pet", "/store")',
      },
    };
    // Vimma's own facts come first and the agent's purpose last, in quotes and isolated, so that
    // it cannot pass for the base or the description (review of Delivery 11).
    const line = questionLine(scoped, { grantMinutes: 0 });
    expect(text(line)).toBe(
      '▲ claude-code proposes an API: "petstore" → requests go to ' +
        'https://petstore3.swagger.io/api/v3 · 87 of 1,281 operations ("pet", "/store") · ' +
        "description https://petstore3.swagger.io/api/v3/openapi.json · reads only, no token · " +
        'the agent says "list the \\"sold\\" pets \\\\ today"',
    );
    expect(line.parts.at(-1)).toEqual({
      text: '"list the \\"sold\\" pets \\\\ today"',
      isolate: "auto",
    });
  });

  // Decision 31 (Delivery 11): the description is read before the proposal's question, so an
  // agent without a grant is first asked as for any command (M1); that question is no proposal's.
  test("before its description is read, an agent without a grant is asked as for any command", () => {
    const before = {
      tool: "vimma_api_propose",
      label: { client: "claude-code" },
      what: {
        name: "petstore",
        spec: "https://petstore3.swagger.io/api/v3/openapi.json",
        specHost: "petstore3.swagger.io",
        detail: "petstore · description https://petstore3.swagger.io/api/v3/openapi.json",
      },
    };
    expect(isCheckpoint(before)).toBe(false);
    expect(noGrant(before)).toBe(false);
    const line = questionLine(before, { grantMinutes: 0 });
    expect(text(line)).toBe(
      '◇ claude-code wants vimma_api_propose: read the description of "petstore" at ' +
        "https://petstore3.swagger.io/api/v3/openapi.json",
    );
    expect(line.parts.find((p) => p.strong)?.text).toBe("petstore3.swagger.io");
    expect(line.hint).toBe("y once · a until it quits · n deny · x mute");
    expect(deniedNotice(before, "user")).toBe("denied vimma_api_propose to claude-code");
    // Review of Delivery 11: this question reads a description; it adds nothing.
    expect(agentAlertText(before)).toBe(
      "claude-code asks to use Vimma's agent workspace (read an API's description)",
    );
    expect(stepText(before)).toBe('read the description of the API "petstore"');
  });

  // Behaviours 37 and 55, decision 48 (Delivery 11): a widening is always a try, so its question
  // offers t and n alone, and says what the service may do as its file has it.
  test("a widening offers only a try, and says what it adds and what the service may do", () => {
    const widen = {
      ...proposal,
      what: {
        ...proposal.what,
        widen: true,
        purpose: "label the stale pulls",
        operations: 'adds 24 operations ("pulls") to the 63 in force',
        access: "writes asked each time, with your token",
        only: ["issues", "labels", "pulls"],
        added: ["pulls"],
      },
    };
    expect(isCheckpoint(widen)).toBe(true);
    const line = questionLine(widen, { grantMinutes: 0 });
    expect(text(line)).toBe(
      '▲ claude-code proposes to widen an API: "petstore" → requests go to ' +
        'https://petstore3.swagger.io/api/v3 · adds 24 operations ("pulls") to the 63 in force · ' +
        "description https://petstore3.swagger.io/api/v3/openapi.json · writes asked each time, " +
        'with your token · the agent says "label the stale pulls"',
    );
    expect(line.hint).toBe("t try until this agent quits · n no");
    const chat = { ...widen, what: { ...widen.what, lifetime: "conversation" } };
    expect(questionLine(chat, { grantMinutes: 0 }).hint).toBe("t try in this conversation · n no");
    // `k` answers nothing there: only `:api keep` writes a widening.
    expect(promptKey({ count: "" }, "k", { propose: true, tryOnly: true })).toEqual({
      kind: "ignore",
    });
    expect(promptKey({ count: "" }, "t", { propose: true, tryOnly: true })).toEqual({
      kind: "answer",
      answer: { kind: "once", choice: "try" },
    });
    expect(checkpointNotice(widen, false, "try")).toBe(
      'allowed widening "petstore" for claude-code (:api keep petstore writes it to its file)',
    );
    expect(checkpointText(widen)).toBe(
      '▲ asked to widen the API "petstore" (petstore3.swagger.io)',
    );
    expect(agentAlertText(widen)).toBe("claude-code asks to try more of a service's API");
    expect(stepText(widen)).toBe('proposed to widen the API "petstore"');
  });

  // Review of Delivery 11's first pull request: the question cuts the entries of only at 80
  // columns, and `:mcp request` shows the whole list.
  test(":mcp request shows the whole only list, and a widening's added entries", () => {
    const only = Array.from({ length: 6 }, (_, i) => `/repos/{owner}/{repo}/part${i}`);
    const scoped = {
      ...proposal,
      what: { ...proposal.what, operations: "6 of 900 operations (…)", only, cut: true },
    };
    expect(requestView(scoped)).toEqual({
      title:
        '▲ claude-code proposes an API: "petstore" → requests go to ' +
        "https://petstore3.swagger.io/api/v3",
      body: `only:\n${only.map((e) => JSON.stringify(e)).join("\n")}`,
      // The view's foot names the question's own answers.
      answer: "t, k or n",
    });
    expect(questionLine(scoped, { grantMinutes: 0 }).hint).toBe(
      "t try until this agent quits · k keep · n no · :mcp request shows the list",
    );
    const widen = {
      ...proposal,
      what: { ...proposal.what, widen: true, only: ["issues", "pu‮lls"], added: ["pu‮lls"] },
    };
    expect(requestView(widen)).toEqual({
      title:
        '▲ claude-code proposes to widen an API: "petstore" → requests go to ' +
        "https://petstore3.swagger.io/api/v3",
      body: 'only, widened:\n"issues"\n"pu⟨U+202E⟩lls" (added)',
      answer: "t or n",
    });
  });

  test("a long address is shown whole, never cut", () => {
    const spec = `https://petstore3.swagger.io/${"a/".repeat(100)}openapi.json`;
    const long = { ...proposal, what: { ...proposal.what, spec } };
    expect(text(questionLine(long, { grantMinutes: 0 }))).toContain(spec);
  });

  test("a proposed entry's first call names it as proposed and shows base whole", () => {
    const call = {
      tool: "vimma_api_call",
      label: { client: "claude-code" },
      what: {
        service: "petstore",
        method: "GET",
        url: "https://petstore3.swagger.io/api/v3/pet/findByStatus",
        host: "petstore3.swagger.io",
        proposed: true,
        base: "https://petstore3.swagger.io/api/v3",
        detail: "petstore GET https://petstore3.swagger.io/api/v3/pet/findByStatus",
      },
    };
    expect(text(questionLine(call, { grantMinutes: 0 }))).toBe(
      "◇ claude-code wants to read petstore, an entry an agent proposed (requests go to " +
        "https://petstore3.swagger.io/api/v3): GET petstore3.swagger.io/api/v3/pet/findByStatus",
    );
    expect(grantNotice(call, null, 0, "ctrl+b shift+a")).toBe(
      "claude-code may read petstore, which an agent proposed, until its grant ends " +
        "(ctrl+b shift+a ends it)",
    );
    const token = { ...call, what: { ...call.what, token: true } };
    expect(text(questionLine(token, { grantMinutes: 0 }))).toBe(
      "◇ claude-code wants to read petstore with your token, an entry an agent proposed " +
        "(requests go to https://petstore3.swagger.io/api/v3): GET " +
        "petstore3.swagger.io/api/v3/pet/findByStatus",
    );
  });
});

// Issue #1693: edges of the API questions the weekly mutation run found unpinned.
describe("the API questions at their edges (mutation-tested)", () => {
  const who = { client: "claude-code" };
  const write = {
    tool: "vimma_api_call",
    label: who,
    what: {
      service: "github",
      method: "POST",
      url: "https://api.github.com/x",
      host: "api.github.com",
      write: { fields: [{ name: "title", value: '"a"' }], more: 0 },
    },
  };
  /** Every part of a line is a text part, whatever the branch that made it. */
  const allText = (line: { parts: unknown[] }) =>
    line.parts.every(
      (p) =>
        typeof p === "object" && p !== null && typeof (p as { text?: unknown }).text === "string",
    );

  test("a write's parts: the service and each field isolated, the method in bold", () => {
    const line = questionLine(write, { grantMinutes: 0 });
    expect(line.parts.slice(0, 9)).toEqual([
      { text: "▲", warn: true },
      { text: " " },
      { text: "claude-code", isolate: "auto" },
      { text: " " },
      { text: "wants to send a request", warn: true },
      { text: ": " },
      { text: "github", isolate: "auto" },
      { text: " → " },
      { text: "POST", strong: true },
    ]);
    expect(line.parts.slice(-3)).toEqual([
      { text: "title", isolate: "auto" },
      { text: " " },
      { text: '"a"', isolate: "auto" },
    ]);
  });

  test("a field's control characters become one space each run; its own spaces stay", () => {
    const odd = {
      ...write,
      what: { ...write.what, write: { fields: [{ name: "a\u0007\u0007b", value: '"x  y‮z"' }] } },
    };
    expect(text(questionLine(odd, { grantMinutes: 0 }))).toBe(
      "▲ claude-code wants to send a request: github → POST https://api.github.com/x" +
        '  a b "x  y z"',
    );
  });

  test("a field that is no object shows empty, and the next one after a comma part", () => {
    const holes = {
      ...write,
      what: { ...write.what, write: { fields: [null, { name: "b", value: "1" }] } },
    };
    const line = questionLine(holes, { grantMinutes: 0 });
    expect(line.parts.slice(-7)).toEqual([
      { text: "", isolate: "auto" },
      { text: " " },
      { text: "", isolate: "auto" },
      { text: ", " },
      { text: "b", isolate: "auto" },
      { text: " " },
      { text: "1", isolate: "auto" },
    ]);
    expect(allText(line)).toBe(true);
  });

  test("a body of more fields than it lists, with no list, says how many", () => {
    const counted = { ...write, what: { ...write.what, write: { more: 2 } } };
    expect(text(questionLine(counted, { grantMinutes: 0 }))).toBe(
      "▲ claude-code wants to send a request: github → POST https://api.github.com/x  + 2 more",
    );
  });

  test("a batch's request without a body object shows no body", () => {
    const batch = {
      tool: "vimma_api_call",
      label: who,
      what: {
        service: "github",
        host: "api.github.com",
        write: {},
        batch: [
          { method: "DELETE", url: "https://api.github.com/a", host: "api.github.com" },
          {
            method: "DELETE",
            url: "https://api.github.com/b",
            host: "api.github.com",
            write: null,
          },
        ],
      },
    };
    expect(text(questionLine(batch, { grantMinutes: 0 }))).toBe(
      "▲ claude-code wants to send 2 requests: github → 1. DELETE https://api.github.com/a  no body" +
        " · 2. DELETE https://api.github.com/b  no body",
    );
  });

  test("a proposal's parts: its name and description isolated left to right", () => {
    const proposal = {
      tool: "vimma_api_propose",
      label: who,
      what: {
        proposal: true,
        name: "pets",
        spec: "https://pets.example/openapi.json",
        base: "https://pets.example/v1",
        host: "pets.example",
      },
    };
    const line = questionLine(proposal, { grantMinutes: 0 });
    expect(line.parts.slice(0, 3)).toEqual([
      { text: "▲", warn: true },
      { text: " " },
      { text: "claude-code", isolate: "auto" },
    ]);
    expect(line.parts).toContainEqual({ text: "pets", isolate: "ltr" });
    expect(line.parts).toContainEqual({
      text: "https://pets.example/openapi.json",
      isolate: "ltr",
    });
    // A proposal without its description shows it empty, never as text of Vimma's own.
    const bare = { ...proposal, what: { ...proposal.what, spec: undefined } };
    expect(questionLine(bare, { grantMinutes: 0 }).parts).toContainEqual({
      text: "",
      isolate: "ltr",
    });
  });

  test("a read's and a find's parts: the agent and the detail isolated, the body a text part", () => {
    const read = {
      tool: "vimma_api_call",
      label: who,
      what: {
        service: "github",
        method: "GET",
        url: "https://api.github.com/x",
        host: "api.github.com",
        token: true,
        body: "q (3 characters)",
      },
    };
    const line = questionLine(read, { grantMinutes: 0 });
    expect(line.parts[1]).toEqual({ text: "claude-code", isolate: "auto" });
    expect(line.parts.at(-1)).toEqual({ text: "  body q (3 characters)" });
    const plain = { ...read, what: { ...read.what, token: undefined, body: undefined } };
    expect(allText(questionLine(plain, { grantMinutes: 0 }))).toBe(true);
    const find = {
      tool: "vimma_api_find",
      label: who,
      what: { service: "github", detail: 'github "issues"' },
    };
    expect(questionLine(find, { grantMinutes: 0 }).parts.at(-1)).toEqual({
      text: 'github "issues"',
      isolate: "auto",
    });
  });

  test("only an API call with a write is a request: a read, or a page step with a write field", () => {
    const read = {
      tool: "vimma_api_call",
      label: who,
      what: { service: "github", host: "h.example" },
    };
    const step = {
      tool: "vimma_fill",
      label: who,
      what: { host: "h.example", write: { fields: [] }, whole: "x" },
    };
    // A question without its `what` (none is required at run time) is no request either.
    expect(isCheckpoint({ tool: "vimma_api_call", label: who, what: undefined as never })).toBe(
      false,
    );
    expect(isCheckpoint(step)).toBe(false);
    expect(requestView(step)).toBeNull();
    expect(deniedNotice(read, "user")).toBe("denied vimma_api_call to claude-code");
    expect(deniedNotice(step, "user")).toBe("denied vimma_fill to claude-code");
    // A form's question stays the form's, whatever else its step carries.
    const form = {
      tool: "vimma_activate",
      label: who,
      what: {
        title: "Sign up",
        url: "https://example.com/signup",
        label: "sg",
        kind: "button",
        text: "Sign up",
        submit: { method: "post", action: "https://example.com/a", host: "example.com", fields: 1 },
        write: { fields: [] },
      },
    };
    expect(text(questionLine(form, { grantMinutes: 0 }))).toContain("wants to send a form");
  });

  test("a's notice names the token or the proposal only for an API call that has them", () => {
    expect(
      grantNotice(
        { tool: "vimma_api_call", label: who, what: { service: "github" } },
        null,
        0,
        "ctrl+b shift+a",
      ),
    ).toBe("claude-code may go on until its grant ends (ctrl+b shift+a ends it)");
    const page = {
      tool: "vimma_read_page",
      label: who,
      what: { service: "github", token: true, proposed: true },
    };
    expect(grantNotice(page, null, 0, "ctrl+b shift+a")).toBe(
      "claude-code may go on until its grant ends (ctrl+b shift+a ends it)",
    );
  });
});

// builtin-agent Behaviour 31: a conversation's label is `<program> · <title>`, and its title is
// often the task's first words, so on the line it read as part of the sentence
// (`claude-code · Using the jsonplaceholder API, create a wants to send a request`). The question
// names the program that asks; the line quotes the title after it, and the chat window's slot,
// which shows only its own conversation's questions, leaves the title out.
describe("a conversation's question names the program, the title apart", () => {
  const title = "Using the jsonplaceholder API, create a";
  const write = {
    conn: "builtin:3",
    tool: "vimma_api_call",
    label: { client: `claude-code · ${title}` },
    what: {
      service: "jsonplaceholder",
      method: "POST",
      url: "https://jsonplaceholder.typicode.com/posts",
      host: "jsonplaceholder.typicode.com",
      write: { fields: [{ name: "title", value: '"Hello"' }] },
      whole: '{\n  "title": "Hello"\n}',
    },
  };
  const tail =
    " wants to send a request: jsonplaceholder → POST https://jsonplaceholder.typicode.com/posts" +
    '  title "Hello"';

  test("in the chat window's slot, the program alone", () => {
    expect(text(questionLine(write, { grantMinutes: 0, slot: true }))).toBe(`▲ claude-code${tail}`);
  });

  test("on the line, the program, then the title in quotes and brackets", () => {
    const line = questionLine(write, { grantMinutes: 0 });
    expect(text(line)).toBe(`▲ claude-code ("${title}")${tail}`);
    expect(line.parts).toContainEqual({ text: "claude-code", isolate: "auto" });
    expect(line.parts).toContainEqual({ text: title, isolate: "auto" });
    expect(requestView(write)?.title).toBe(
      `▲ claude-code ("${title}") wants to send a request: jsonplaceholder → POST ` +
        "https://jsonplaceholder.typicode.com/posts",
    );
  });

  test("a built-in conversation's other questions too", () => {
    const opens = { ...open, conn: "builtin:4", label: { client: "built-in · Weekly groceries" } };
    expect(text(questionLine(opens, { grantMinutes: 0 }))).toBe(
      '◇ built-in ("Weekly groceries") wants vimma_open: https://docs.rs/serde/latest/serde/',
    );
    expect(text(questionLine(opens, { grantMinutes: 0, slot: true }))).toBe(
      "◇ built-in wants vimma_open: https://docs.rs/serde/latest/serde/",
    );
  });

  test("a conversation's label without a title is shown as it is", () => {
    const plain = { ...write, label: { client: "built-in" } };
    expect(text(questionLine(plain, { grantMinutes: 0 }))).toBe(`▲ built-in${tail}`);
  });

  test("an MCP client's name stays whole, even one shaped as a conversation's", () => {
    const mcp = { ...write, conn: 5, label: { client: "claude-code · Foo (mcp)" } };
    expect(text(questionLine(mcp, { grantMinutes: 0 }))).toBe(`▲ claude-code · Foo (mcp)${tail}`);
    expect(text(questionLine({ ...write, conn: undefined }, { grantMinutes: 0 }))).toBe(
      `▲ claude-code · ${title}${tail}`,
    );
  });
});

// builtin-agent Behaviour 31: notices name the asker as the question does. With the label whole
// and a possessive after it, a conversation's notice read `stopped claude-code · Using the
// fixture API, create a's request to example.com`; the program is named, the title quoted apart,
// and no notice puts a possessive after a name.
describe("a conversation's notices name the program, the title apart", () => {
  const title = "Using the fixture API, create a";
  const conv = { conn: "builtin:3", label: { client: `claude-code · ${title}` } };
  const who = `claude-code ("${title}")`;
  const write = {
    ...conv,
    tool: "vimma_api_call",
    what: { service: "fixture", method: "POST", host: "example.com", write: { fields: [] } },
  };

  test("a denial of each kind", () => {
    expect(deniedNotice(write, "user")).toBe(`stopped a request to example.com by ${who}`);
    const batch = { ...write, what: { ...write.what, batch: [{}, {}] } };
    expect(deniedNotice(batch, "user")).toBe(`stopped 2 requests to example.com by ${who}`);
    const pay = { ...conv, tool: "vimma_activate", what: { pay: { site: "shop.example" } } };
    expect(deniedNotice(pay, "user")).toBe(`stopped a payment on shop.example by ${who}`);
    const form = { ...conv, tool: "vimma_activate", what: { submit: { host: "example.com" } } };
    expect(deniedNotice(form, "user")).toBe(`stopped a form to example.com by ${who}`);
    const save = { ...conv, tool: "vimma_save", what: { name: "prices.csv" } };
    expect(deniedNotice(save, "user")).toBe(`stopped a save of "prices.csv" by ${who}`);
    const propose = { ...conv, tool: "vimma_api_propose", what: { proposal: true, name: "pets" } };
    expect(deniedNotice(propose, "user")).toBe(`stopped a proposal of "pets" by ${who}`);
    const open = { ...conv, tool: "vimma_open", what: { url: "https://example.com/" } };
    expect(deniedNotice(open, "user")).toBe(`denied vimma_open to ${who}`);
  });

  test("a grant's notices and the show's", () => {
    const open = { ...conv, tool: "vimma_open", what: { url: "https://example.com/" } };
    expect(
      grantNotice(open, null, 0, "ctrl+b shift+a").startsWith(
        `${who} may go on until its grant ends`,
      ),
    ).toBe(true);
    expect(ranNotice(open, Infinity, 0).startsWith(`${who} `)).toBe(true);
    const show = { ...conv, tool: "vimma_show", what: {} };
    expect(shownNotice(show, { otherWindow: false })).toBe(
      `showing the tab of ${who} · ctrl+^ goes back`,
    );
  });

  test("a proposal's yes names the asker the same way", () => {
    const widen = {
      ...conv,
      tool: "vimma_api_propose",
      what: { proposal: true, name: "pets", widen: true },
    };
    expect(checkpointNotice(widen)).toBe(
      `allowed widening "pets" for ${who} (:api keep pets writes it to its file)`,
    );
  });

  test("an MCP client's name stays whole in a notice", () => {
    const mcp = { ...write, conn: 5, label: { client: "claude-code · Foo (mcp)" } };
    expect(deniedNotice(mcp, "user")).toBe(
      "stopped a request to example.com by claude-code · Foo (mcp)",
    );
  });

  // agent-chat-v2 V5: the desktop notification shows outside Vimma (a lock screen, a shared
  // screen), so it names the program and never the conversation's title.
  test("the desktop notification names the program alone", () => {
    const show = { ...conv, tool: "vimma_show", what: {} };
    expect(agentAlertText(show)).toBe(
      "claude-code asks to use Vimma's agent workspace (show you a page)",
    );
    const opens = { ...conv, tool: "vimma_open", what: { url: "https://example.com/" } };
    expect(agentAlertText(opens)).not.toContain(title);
    const mcp = { ...show, conn: 5, label: { client: "claude-code · Foo (mcp)" } };
    expect(agentAlertText(mcp)).toBe(
      "claude-code · Foo (mcp) asks to use Vimma's agent workspace (show you a page)",
    );
  });
});

// docs/specs/recorded-apis.md behaviours 17, 19, 25 and 31, and docs/security/12-agents-mcp.md
// M90: a recorded service's proposal names every operation by its id, reads first, and the site;
// an id comes from the site, so it is escaped and cut as any untrusted text of a question is.
describe("a recorded service's questions (recorded-apis behaviours 17, 19 and 25)", () => {
  const recorded = {
    tool: "vimma_api_propose",
    label: { client: "claude-code" },
    what: {
      proposal: true,
      recorded: true,
      name: "shop",
      site: "shop.example",
      host: "shop.example",
      purpose: "weekly groceries",
      reads: ["get-api-products-p1", "api:query-SearchProducts"],
      writes: ["post-api-basket-items"],
      total: 9,
      only: ["get-api-products-p1", "api:query-SearchProducts", "post-api-basket-items"],
      routes: [
        ["get-api-products-p1", "GET", "/api/products/{p1}", ""],
        ["api:query-SearchProducts", "POST", "api.shop.example/graphql", "SearchProducts"],
        ["post-api-basket-items", "POST", "/api/basket/items", ""],
      ],
      lifetime: "connection",
      detail: "shop on shop.example for …",
    },
  };
  const withIds = (reads: unknown[], writes: unknown[] = []) => ({
    ...recorded,
    what: { ...recorded.what, reads, writes, only: [...reads, ...writes] },
  });

  test("the proposal names the site, the purpose and every operation, reads first", () => {
    expect(isCheckpoint(recorded)).toBe(true);
    expect(noGrant(recorded)).toBe(true);
    const line = questionLine(recorded, { grantMinutes: 0 });
    expect(text(line)).toBe(
      '▲ claude-code asks to use shop.example as shop for "weekly groceries": ' +
        "2 reads (GET /api/products/{p1}, POST api.shop.example/graphql SearchProducts) · " +
        "1 change, asked each time (POST /api/basket/items) · 3 of the 9 requests recorded",
    );
    expect(line.hint).toBe("k keep · t try, reads only, until this agent quits · n no");
    expect(line.parts.find((p) => p.strong)?.text).toBe("shop.example");
    // The agent's purpose is in quotes, its own bidi run, before Vimma's facts.
    expect(line.parts.find((p) => p.text === '"weekly groceries"')?.isolate).toBe("auto");
    for (const id of recorded.what.only) {
      expect(text(line)).not.toContain(id);
    }
    for (const path of ["/api/products/{p1}", "api.shop.example/graphql", "/api/basket/items"]) {
      expect(line.parts.find((p) => p.text === path)?.isolate).toBe("ltr");
    }
    expect(checkpointNotice(recorded, false, "try")).toBe(
      'allowed trying "shop", read-only, for claude-code (:api keep shop keeps it)',
    );
    expect(checkpointText(recorded)).toBe('▲ asked to add the API "shop" (shop.example)');
  });

  test("a proposal names each media type the recording kept, before the agent's words", () => {
    // Behaviour 60: a kept Accept comes from the site's traffic, so the question shows it.
    const withMedia = {
      ...recorded,
      what: {
        ...recorded.what,
        media: [
          ["get-api-products-p1", "application/x.shop+json;version=2"],
          ["api:query-SearchProducts", "application/x.shop+json;version=2"],
          ["post-api-basket-items", "application/json"],
          ["bad"],
          [1, "x/y"],
        ],
      },
    };
    const line = questionLine(withMedia, { grantMinutes: 0 });
    expect(text(line)).toBe(
      '▲ claude-code asks to use shop.example as shop for "weekly groceries": ' +
        "2 reads (GET /api/products/{p1}, POST api.shop.example/graphql SearchProducts) · " +
        "1 change, asked each time (POST /api/basket/items) · sends Accept " +
        "application/x.shop+json;version=2 with GET /api/products/{p1}, POST " +
        "api.shop.example/graphql SearchProducts · sends Accept application/json with POST " +
        "/api/basket/items · 3 of the 9 requests recorded",
    );
    expect(line.parts.find((p) => p.text === "application/json")?.isolate).toBe("ltr");
    // A widening's question names the types of what it adds; `:mcp request` every id's.
    const widen = {
      ...withMedia,
      what: { ...withMedia.what, widen: true, added: ["post-api-basket-items"] },
    };
    expect(text(questionLine(widen, { grantMinutes: 0 }))).not.toContain("x.shop");
    expect(text(questionLine(widen, { grantMinutes: 0 }))).toContain(
      "· sends Accept application/json with each ·",
    );
    expect(requestView(widen)?.body).toContain('sends Accept "application/x.shop+json;version=2"');
    expect(requestView(withMedia)?.body).toContain(
      'GET /api/products/{p1} (read) · "get-api-products-p1", sends Accept ' +
        '"application/x.shop+json;version=2"',
    );
  });

  test("a proposal names each kept Content-Type, grouped apart from an Accept of the same type", () => {
    const withMedia = {
      ...recorded,
      what: {
        ...recorded.what,
        media: [
          ["get-api-products-p1", "application/json"],
          ["post-api-basket-items", "application/json", "Content-Type"],
          ["api:query-SearchProducts", "application/json", "Content-Type"],
          ["bad", "x/y", "X-Other"],
          ["bad", "x/y", 1],
        ],
      },
    };
    expect(text(questionLine(withMedia, { grantMinutes: 0 }))).toContain(
      "· sends Accept application/json with GET /api/products/{p1} · sends Content-Type " +
        "application/json with POST /api/basket/items, POST api.shop.example/graphql " +
        "SearchProducts · 3 of the 9",
    );
    expect(text(questionLine(withMedia, { grantMinutes: 0 }))).not.toContain("x/y");
    expect(requestView(withMedia)?.body).toContain(
      'POST /api/basket/items (write) · "post-api-basket-items", sends Content-Type ' +
        '"application/json"',
    );
  });

  test("a proposal names the values a keep writes, cut and escaped, before the media types", () => {
    // Behaviour 60: the user sees every value of the traffic before it is written.
    const withValues = {
      ...recorded,
      what: {
        ...recorded.what,
        values: [
          ["storeId", "K204"],
          ["companyId", "1"],
          ["X-Shop-Build", "25104"],
        ],
        media: [["get-api-products-p1", "application/json"]],
      },
    };
    const line = questionLine(withValues, { grantMinutes: 0 });
    expect(text(line)).toBe(
      '▲ claude-code asks to use shop.example as shop for "weekly groceries": ' +
        "2 reads (GET /api/products/{p1}, POST api.shop.example/graphql SearchProducts) · " +
        "1 change, asked each time (POST /api/basket/items) · always sends storeId K204, " +
        "companyId 1, X-Shop-Build 25104, as the site did · sends Accept application/json " +
        "with GET /api/products/{p1} · 3 of the 9 requests recorded",
    );
    expect(line.parts.find((p) => p.text === "K204")?.isolate).toBe("ltr");
    // Many values: as many as fit, the rest counted; `:mcp request` shows each whole.
    const many = Array.from({ length: 12 }, (_, i) => [`name${i}`, `value${i}`]);
    const crowded = { ...recorded, what: { ...recorded.what, values: many } };
    expect(text(questionLine(crowded, { grantMinutes: 0 }))).toContain(
      "name5 value5 and 6 more, as the site did · 3 of the 9",
    );
    expect(questionLine(crowded, { grantMinutes: 0 }).hint).toContain(
      ":mcp request shows the list",
    );
    expect(requestView(crowded)?.body).toContain('kept: "name11" = "value11"');
    // A value from the site is escaped and cut as an id is.
    const odd = {
      ...recorded,
      what: { ...recorded.what, values: [["a\u202eb", "x".repeat(300)]] },
    };
    const oddText = text(questionLine(odd, { grantMinutes: 0 }));
    expect(oddText).not.toContain("\u202e");
    expect(oddText.length).toBeLessThan(500);
  });

  test("a proposal of reads only names one list", () => {
    expect(text(questionLine(withIds(["get-api-products-p1"]), { grantMinutes: 0 }))).toBe(
      '▲ claude-code asks to use shop.example as shop for "weekly groceries": ' +
        "1 read (GET /api/products/{p1}) · 1 of the 9 requests recorded",
    );
    // An id without a route is named by itself.
    expect(text(questionLine(withIds([], ["post-x"]), { grantMinutes: 0 }))).toBe(
      '▲ claude-code asks to use shop.example as shop for "weekly groceries": ' +
        "1 change, asked each time (post-x) · 1 of the 9 requests recorded",
    );
  });

  test("a widening says what it adds, and is a try only", () => {
    const widen = {
      ...recorded,
      what: {
        ...recorded.what,
        widen: true,
        added: ["post-api-basket-items"],
      },
    };
    const line = questionLine(widen, { grantMinutes: 0 });
    expect(text(line)).toBe(
      '▲ claude-code asks to add to shop on shop.example for "weekly groceries": ' +
        "1 change, asked each time (POST /api/basket/items) · adds 1 of the 9 requests recorded",
    );
    expect(line.hint).toBe("t try, reads only, until this agent quits · n no");
  });

  // recorded-apis decision 70: a widening of a kept recorded service offers `k`, as the first
  // proposal does, and names what the added requests send and whether their changes are on.
  test("a kept service's widening offers k keep, with the values its requests send", () => {
    const widen = {
      ...recorded,
      what: {
        ...recorded.what,
        widen: true,
        keeps: true,
        keepWrites: true,
        added: ["get-api-products-p1", "post-api-basket-items"],
        values: [["lang", "fi"]],
      },
    };
    const line = questionLine(widen, { grantMinutes: 0 });
    expect(text(line)).toBe(
      '▲ claude-code asks to add to shop on shop.example for "weekly groceries": ' +
        "1 read (GET /api/products/{p1}) · 1 change, asked each time (POST /api/basket/items) · " +
        "always sends lang fi, as the site did · adds 2 of the 9 requests recorded",
    );
    expect(line.hint).toBe("k keep · t try, reads only, until this agent quits · n no");
    expect(offersKeep(widen)).toBe(true);
    expect(requestView(widen)?.answer).toBe("t, k or n");
    expect(checkpointNotice(widen, false, "keep")).toBe('allowed keeping "shop" in apis/');
    expect(checkpointNotice(widen, false, "try")).toBe(
      'allowed widening "shop" for claude-code (:api keep shop writes it to its file)',
    );
    // The user turned writes off beside writes already kept: a keep leaves them off, and the
    // list says so with the command that turns them on.
    const off = { ...widen, what: { ...widen.what, keepWrites: undefined, writesOff: true } };
    expect(text(questionLine(off, { grantMinutes: 0 }))).toContain(
      "1 change, off until :api set shop write on (POST /api/basket/items)",
    );
    expect(questionLine(off, { grantMinutes: 0 }).hint).toBe(
      "k keep · t try, reads only, until this agent quits · n no",
    );
    // A widening Vimma did not mark keepable (a try's, or one over a tried widening) has no k.
    const tryOnly = { ...widen, what: { ...widen.what, keeps: undefined } };
    expect(offersKeep(tryOnly)).toBe(false);
    expect(questionLine(tryOnly, { grantMinutes: 0 }).hint).toBe(
      "t try, reads only, until this agent quits · n no · :api keep shop then keeps it, " +
        "changes asked each time",
    );
    expect(requestView(tryOnly)?.answer).toBe("t or n");
    expect(offersKeep(recorded)).toBe(true);
    expect(offersKeep({ ...recorded, what: { ...recorded.what, proposal: false } })).toBe(false);
  });

  test("in the mode start the changes are said to ask only when they delete or send", () => {
    // agent-one-question decision 7: `k` turns on writes that then run under the grant, so the
    // question says which still ask (the review of delivery 8).
    const start = { ...recorded, what: { ...recorded.what, mode: "start" } };
    expect(text(questionLine(start, { grantMinutes: 0 }))).toContain(
      "1 change, asked only if it deletes, sends or the like (POST /api/basket/items)",
    );
    const search = {
      ...start,
      what: {
        ...start.what,
        writes: [...(start.what.writes as string[]), "post-api-search"],
        only: [...(start.what.only as string[]), "post-api-search"],
        searches: [["post-api-search", "POST", "/api/search"]],
      },
    };
    expect(text(questionLine(search, { grantMinutes: 0 }))).toContain(
      "1 search sent by POST, asked only if it deletes, sends or the like",
    );
    const tryOnly = {
      ...start,
      what: { ...start.what, widen: true, added: ["post-api-basket-items"], keepWrites: true },
    };
    expect(questionLine(tryOnly, { grantMinutes: 0 }).hint).toBe(
      "t try, reads only, until this agent quits · n no · :api keep shop then keeps it, " +
        "changes asked only if they delete, send or the like",
    );
  });

  test("the hint offers the keep first, and says that a try reads only", () => {
    // Behaviour 17: `k` turns the listed changes on, each asked, which the list says (behaviour
    // 18, decision 27); `t` reads only.
    expect(questionLine(recorded, { grantMinutes: 0 }).hint).toBe(
      "k keep · t try, reads only, until this agent quits · n no",
    );
    const conversation = { ...recorded, what: { ...recorded.what, lifetime: "conversation" } };
    expect(questionLine(conversation, { grantMinutes: 0 }).hint).toBe(
      "k keep · t try, reads only, in this conversation · n no",
    );
    expect(questionLine(withIds(["get-api-products-p1"]), { grantMinutes: 0 }).hint).toBe(
      "k keep · t try, reads only, until this agent quits · n no",
    );
  });

  test("a widening's hint names :api keep with writes on when the keep gives writes", () => {
    const widen = (over: Record<string, unknown>) => ({
      ...recorded,
      what: {
        ...recorded.what,
        lifetime: "conversation",
        widen: true,
        added: ["post-api-basket-items"],
        ...over,
      },
    });
    expect(questionLine(widen({ keepWrites: true }), { grantMinutes: 0 }).hint).toBe(
      "t try, reads only, in this conversation · n no · :api keep shop then keeps it, changes " +
        "asked each time",
    );
    // The user turned writes off: the keep leaves them off, and the hint says nothing of it.
    expect(questionLine(widen({}), { grantMinutes: 0 }).hint).toBe(
      "t try, reads only, in this conversation · n no",
    );
    // Behaviour 19: its calls would use the agent workspace's sign-in, after the operations.
    expect(text(questionLine(widen({ signIn: "workspace" }), { grantMinutes: 0 }))).toBe(
      '▲ claude-code asks to add to shop on shop.example for "weekly groceries": 1 change, ' +
        "asked each time (POST /api/basket/items) · its calls use the agent workspace's " +
        "sign-in · adds 1 of the 9 requests recorded",
    );
    expect(text(questionLine(widen({}), { grantMinutes: 0 }))).not.toContain("its calls use");
  });

  test("an id with markup or invisible characters is escaped, and a long one cut", () => {
    const long = "g".repeat(200);
    const line = questionLine(withIds(['<img src=x onerror="1">', "get‮evil", long]), {
      grantMinutes: 0,
    });
    const shown = text(line);
    expect(shown).toContain('"<img src=x onerror=\\"1\\">", "get\\u202eevil", ');
    expect(shown).not.toContain("‮");
    // Cut in the middle: ids are a method and a path, which differ at either end.
    const planted = `get-${"a".repeat(80)}-delete`;
    expect(text(questionLine(withIds([planted]), { grantMinutes: 0 }))).toMatch(
      /\(get-a+…a+-delete\)/,
    );
    expect(shown).toContain(`${"g".repeat(30)}…${"g".repeat(29)}`);
    expect(shown).not.toContain("g".repeat(31));
    // An id cut short is shown whole by :mcp request, which the hint names.
    expect(line.hint).toBe(
      "k keep · t try, reads only, until this agent quits · n no · :mcp request shows the list",
    );
    const view = requestView(withIds([long], ["post-x"]));
    expect(view?.body).toContain(`(read) · "${long}"`);
    expect(view?.body).toContain('(write) · "post-x"');
  });

  test("a name, site or purpose with line breaks or bidi controls stays one plain line", () => {
    const steered = {
      ...recorded,
      what: {
        ...recorded.what,
        name: "shop\n◇ ok",
        site: "shop.example‮",
        purpose: 'x" · 1 of 9 operations: get-me (reads)',
      },
    };
    const shown = text(questionLine(steered, { grantMinutes: 0 }));
    expect(shown).not.toMatch(/[\n‮]/);
    // The agent's words stay in quotes with their own quote escaped, so that they cannot pass
    // for the list that follows them.
    expect(shown).toContain('for "x\\" · 1 of 9 operations: get-me (reads)": 2 reads (');
  });

  test(":mcp request lists every id whole, marking reads, writes and what a widening adds", () => {
    expect(requestView(recorded)).toEqual({
      title: "▲ claude-code asks to use shop.example as shop",
      body:
        'the agent says: "weekly groceries"\nonly:\n' +
        'GET /api/products/{p1} (read) · "get-api-products-p1"\n' +
        'POST api.shop.example/graphql SearchProducts (read) · "api:query-SearchProducts"\n' +
        'POST /api/basket/items (write) · "post-api-basket-items"',
      answer: "t, k or n",
    });
    const widen = {
      ...recorded,
      what: { ...recorded.what, widen: true, added: ["post-api-basket-items"] },
    };
    expect(requestView(widen)?.title).toBe("▲ claude-code asks to add to shop on shop.example");
    expect(requestView(widen)?.body).toContain(
      'only, widened:\nGET /api/products/{p1} (read) · "get-api-products-p1"\n',
    );
    expect(requestView(widen)?.body).toContain(
      'POST /api/basket/items (write, added) · "post-api-basket-items"',
    );
  });

  const call = (what: Record<string, unknown>) => ({
    tool: "vimma_api_call",
    label: { client: "claude-code" },
    what: {
      service: "shop",
      method: "GET",
      url: "https://shop.example/api/products/42",
      host: "shop.example",
      session: "shop.example",
      detail: "shop GET https://shop.example/api/products/42",
      ...what,
    },
  });

  test("the first call says it uses the agent workspace's sign-in on the site (behaviour 25)", () => {
    const line = questionLine(call({}), { grantMinutes: 0 });
    expect(text(line)).toBe(
      "◇ claude-code wants to read shop with the agent workspace's sign-in on shop.example: " +
        "GET shop.example/api/products/42",
    );
    expect(line.parts.filter((p) => p.strong).map((p) => p.text)).toEqual([
      "shop.example",
      "GET",
      "shop.example",
    ]);
    expect(grantNotice(call({}), null, 0, "ctrl+b shift+a")).toBe(
      "claude-code may read shop with the agent workspace's sign-in on shop.example until its " +
        "grant ends (ctrl+b shift+a ends it)",
    );
  });

  test("an old description's first call says its age and the remedy (behaviour 31)", () => {
    const age = "recorded 34 days ago; record it again with :api record shop";
    expect(text(questionLine(call({ age }), { grantMinutes: 0 }))).toBe(
      "◇ claude-code wants to read shop with the agent workspace's sign-in on shop.example: " +
        `GET shop.example/api/products/42 · ${age}`,
    );
    expect(text(questionLine(call({ age: "a\nb‮" }), { grantMinutes: 0 }))).toMatch(/ · a b$/);
  });

  test("a write says it goes with the agent workspace's sign-in (behaviour 26)", () => {
    const write = call({
      method: "POST",
      url: "https://shop.example/api/basket/items",
      write: { fields: [{ name: "quantity", value: "2" }] },
    });
    const line = questionLine(write, { grantMinutes: 0 });
    expect(text(line)).toBe(
      "▲ claude-code wants to send a request with the agent workspace's sign-in on " +
        "shop.example: shop → POST https://shop.example/api/basket/items  quantity 2",
    );
    expect(line.hint).toBe("y send it · n stop · :mcp request shows it whole");
  });

  test("a write's question says an old description's age after its body (behaviour 31)", () => {
    const age = "recorded 34 days ago; record it again with :api record shop";
    const write = call({
      method: "POST",
      url: "https://shop.example/api/basket/items",
      write: { fields: [{ name: "quantity", value: "2" }] },
      signIn: "conversation",
      age,
    });
    expect(text(questionLine(write, { grantMinutes: 0 }))).toBe(
      "▲ claude-code wants to send a request with this conversation's sign-in on " +
        `shop.example: shop → POST https://shop.example/api/basket/items  quantity 2 · ${age}`,
    );
    expect(text(questionLine(call({ ...write.what, age: "a\nb‮" }), { grantMinutes: 0 }))).toMatch(
      / · a b$/,
    );
    // Without a session, no age is said: it is a recorded description's.
    const published = { ...write, what: { ...write.what, session: undefined } };
    expect(text(questionLine(published, { grantMinutes: 0 }))).not.toContain("recorded 34");
  });

  // Behaviour 27: a write whose value comes from a read names that read, after its body and
  // before an old description's age; in a batch, each request that needs one says it.
  test("a write's question names the read a token comes from", () => {
    const age = "recorded 34 days ago; record it again with :api record shop";
    const write = call({
      method: "POST",
      url: "https://shop.example/api/favourites",
      write: { fields: [{ name: "product", value: "1" }], derived: ["get-api-session"] },
      age,
    });
    expect(text(questionLine(write, { grantMinutes: 0 }))).toBe(
      "▲ claude-code wants to send a request with the agent workspace's sign-in on " +
        "shop.example: shop → POST https://shop.example/api/favourites  product 1 · with a " +
        `token from get-api-session · ${age}`,
    );
    const two = call({
      method: "POST",
      url: "https://shop.example/api/favourites",
      write: { fields: [], derived: ["api:get-boot", "get-api-session"] },
    });
    expect(text(questionLine(two, { grantMinutes: 0 }))).toMatch(
      /no body · with tokens from api:get-boot, get-api-session$/,
    );
    const steered = call({
      method: "POST",
      url: "https://shop.example/api/favourites",
      write: { fields: [], derived: ["get\nx\u202e", 5, "get-api-session"] },
    });
    const shown = text(questionLine(steered, { grantMinutes: 0 }));
    expect(shown).not.toMatch(/[\n\u202e]/);
    expect(shown).toMatch(/with tokens from get x, get-api-session$/);
    const batch = call({
      service: "shop",
      write: {},
      batch: [
        {
          method: "POST",
          url: "https://shop.example/api/favourites",
          host: "shop.example",
          write: { fields: [{ name: "product", value: "1" }], derived: ["get-api-session"] },
        },
        {
          method: "POST",
          url: "https://shop.example/api/basket/items",
          host: "shop.example",
          write: { fields: [{ name: "product", value: "2" }] },
        },
      ],
    });
    expect(text(questionLine(batch, { grantMinutes: 0 }))).toBe(
      "▲ claude-code wants to send 2 requests with the agent workspace's sign-in on " +
        "shop.example: shop → 1. POST https://shop.example/api/favourites  product 1 · with a " +
        "token from get-api-session · 2. POST https://shop.example/api/basket/items  product 2",
    );
  });

  // Behaviours 36 and 40: under a grant a recorded write offers `m` with its count of 50.
  const putLine = call({
    method: "PUT",
    url: "https://shop.example/api/basket/lines/771",
    write: { fields: [{ name: "quantity", value: "3" }] },
    more: { key: "k", count: 50, op: "put-api-basket-lines-p1", fixed: [], free: "p1" },
  });

  test("a recorded write's question offers m with its count of 50 and the free argument by its place", () => {
    expect(questionLine(putLine, { grantMinutes: 0 }).hint).toBe(
      "y send it · m this and 50 more to this address with any last id, any values · n stop · " +
        ":mcp request shows it whole",
    );
    const post = call({
      method: "POST",
      url: "https://shop.example/api/basket/lines",
      write: { fields: [{ name: "quantity", value: "2" }] },
      more: { key: "k", count: 50, op: "post-api-basket-lines", fixed: [], free: null },
    });
    expect(questionLine(post, { grantMinutes: 0 }).hint).toBe(
      "y send it · m this and 50 more to this address, any values · n stop · " +
        ":mcp request shows it whole",
    );
    // A last argument without a digit is fixed, and its value shown.
    const add = call({
      method: "POST",
      url: "https://shop.example/cart/add",
      write: { fields: [] },
      more: {
        key: "k",
        count: 50,
        op: "post-cart-p1",
        fixed: [{ name: "p1", value: "add" }],
        free: null,
      },
    });
    expect(questionLine(add, { grantMinutes: 0 }).hint).toBe(
      // A fixed argument is part of `like it`: the address above shows its value.
      "y send it · m this and 50 more to this address, any values · n stop · " +
        ":mcp request shows it whole",
    );
  });

  test("the notice after m names the sign-in", () => {
    expect(moreNotice(putLine, "ctrl+b shift+a")).toBe(
      "allowed shop PUT https://shop.example/api/basket/lines/771 and 50 more to this address " +
        "with any last id, any values, with the agent workspace's sign-in on shop.example, " +
        "without asking, " +
        "until the grant ends (ctrl+b shift+a ends it)",
    );
    expect(moreAnswerText(putLine)).toBe(
      "→ you allowed this and 50 more to this address with any last id, any values",
    );
    // A published service's notice is as it was.
    const published = {
      what: {
        service: "github",
        method: "POST",
        url: "https://api.github.com/repos/o/r/issues/31/labels",
        more: { count: 10, op: "issues/add-labels", fixed: [], free: "issue_number" },
      },
    };
    expect(moreNotice(published, "ctrl+b shift+a")).toBe(
      "allowed github POST https://api.github.com/repos/o/r/issues/31/labels and 10 more " +
        "issues/add-labels, any issue_number without asking, until the grant ends " +
        "(ctrl+b shift+a ends it)",
    );
  });

  test("the log row of an m answer says 50 for a recorded write and 10 for a published one", () => {
    const row = (why?: string) =>
      logCells({
        at: 0,
        client: "c",
        tool: "vimma_api_call",
        title: "",
        detail: "",
        outcome: "more",
        ...(why === undefined ? {} : { why }),
      }).outcome;
    expect(row(moreLogWhy(putLine))).toBe("allowed, and 50 more of its operation");
    expect(row(moreLogWhy({ what: { more: { count: 10, op: "issues/add-labels" } } }))).toBe(
      "allowed, and 10 more of its operation",
    );
    // A row without the count, as one written before the count was kept, says 10.
    expect(row()).toBe("allowed, and 10 more of its operation");
    expect(row("nonsense")).toBe("allowed, and 10 more of its operation");
    expect(row("500")).toBe("allowed, and 10 more of its operation");
  });

  test("a question names this conversation's or the agent workspace's sign-in by the call's container", () => {
    const own = { signIn: "conversation" };
    expect(text(questionLine(call(own), { grantMinutes: 0 }))).toBe(
      "◇ claude-code wants to read shop with this conversation's sign-in on shop.example: " +
        "GET shop.example/api/products/42",
    );
    expect(grantNotice(call(own), null, 0, "ctrl+b shift+a")).toBe(
      "claude-code may read shop with this conversation's sign-in on shop.example until its " +
        "grant ends (ctrl+b shift+a ends it)",
    );
    const write = call({
      ...own,
      method: "PUT",
      url: "https://shop.example/api/basket/lines/771",
      write: { fields: [{ name: "quantity", value: "3" }] },
      more: { key: "k", count: 50, op: "put-api-basket-lines-p1", fixed: [], free: "p1" },
    });
    expect(text(questionLine(write, { grantMinutes: 0 }))).toBe(
      "▲ claude-code wants to send a request with this conversation's sign-in on " +
        "shop.example: shop → PUT https://shop.example/api/basket/lines/771  quantity 3",
    );
    expect(requestView(write)?.title).toBe(
      "▲ claude-code wants to send a request with this conversation's sign-in on " +
        "shop.example: shop → PUT https://shop.example/api/basket/lines/771",
    );
    expect(moreNotice(write, "ctrl+b shift+a")).toBe(
      "allowed shop PUT https://shop.example/api/basket/lines/771 and 50 more to this address " +
        "with any last id, any values, with this conversation's sign-in on shop.example, " +
        "without asking, " +
        "until the grant ends (ctrl+b shift+a ends it)",
    );
    // The agent workspace's, named as such, whoever the caller is; the default for a site.
    const shared = call({ signIn: "workspace" });
    expect(text(questionLine(shared, { grantMinutes: 0 }))).toContain(
      " wants to read shop with the agent workspace's sign-in on shop.example: ",
    );
    expect(
      moreNotice({ ...write, what: { ...write.what, signIn: "workspace" } }, "ctrl+b shift+a"),
    ).toContain(" with the agent workspace's sign-in on shop.example, ");
    // A hand-written proposed = true on a recorded file names the entry as proposed.
    expect(
      text(
        questionLine(call({ proposed: true, base: "https://shop.example" }), {
          grantMinutes: 0,
        }),
      ),
    ).toBe(
      "◇ claude-code wants to read shop, an entry an agent proposed, with the agent " +
        "workspace's sign-in on shop.example: GET shop.example/api/products/42",
    );
  });

  // Behaviour 41: the one question that lets every conversation's calls of a service use the
  // agent workspace's sign-in.
  const signIn = (over: Record<string, unknown> = {}) => ({
    tool: "vimma_api_call",
    label: { client: "agent" },
    what: {
      service: "shop",
      site: "shop.example",
      method: "GET",
      url: "https://shop.example/api/products?q=oat+drink",
      host: "shop.example",
      shareSignIn: true,
      whole: "GET https://shop.example/api/products?q=oat+drink",
      detail: "shop: …",
      ...over,
    },
  });

  test("the sign-in question names the service and the site and takes y and n only", () => {
    const q = signIn();
    expect(isCheckpoint(q)).toBe(true);
    expect(noGrant(q)).toBe(true);
    const line = questionLine(q, { grantMinutes: 0 });
    expect(text(line)).toBe(
      "▲ agent wants to use your sign-in on shop.example for shop in every chat: it is the " +
        "agent workspace's, and this chat's own tabs are not signed in · first call GET " +
        "shop.example/api/products?q=oat+drink",
    );
    // The setting's name is in the notice after the answer (sharedSignInNotice), not here.
    expect(line.hint).toBe("y yes, in every chat · n no, sign in in this chat's own tab");
    expect(line.parts.filter((p) => p.strong).map((p) => p.text)).toEqual([
      "shop.example",
      "GET",
      "shop.example",
    ]);
    // Vimma's sentence first, the call last, so that an address cannot push it out of sight.
    const long = signIn({ url: `https://shop.example/api/products?q=${"a".repeat(400)}` });
    const shown = text(questionLine(long, { grantMinutes: 0 }));
    expect(shown.startsWith("▲ agent wants to use your sign-in on shop.example for shop")).toBe(
      true,
    );
    // The address is cut at 120 columns.
    const lead = " · first call GET ";
    const address = shown.slice(shown.indexOf(lead) + lead.length);
    expect(address).toMatch(/^shop\.example\/api\/products\?q=a+…$/);
    expect(address).toHaveLength(120);
    // A batch: how many requests, and the first one's method and address.
    expect(text(questionLine(signIn({ batch: 3, method: "POST" }), { grantMinutes: 0 }))).toMatch(
      / · first of 3 requests POST shop\.example\/api\/products\?q=oat\+drink$/,
    );
    // :mcp request shows the call whole.
    expect(requestView(q)).toEqual({
      title: "▲ agent wants to use your sign-in on shop.example for shop in every chat",
      body: "GET https://shop.example/api/products?q=oat+drink",
      answer: "y or n",
    });
    expect(checkpointText(q)).toBe(
      "▲ asked to let shop use the agent workspace's sign-in on shop.example",
    );
    expect(agentAlertText(q)).toBe("agent asks to use the agent workspace's sign-in for a service");
  });

  test("the sign-in question's service and site are escaped, as M90 says", () => {
    const steered = signIn({ service: "shop\n◇ ok", site: "shop.example\u202e" });
    const shown = text(questionLine(steered, { grantMinutes: 0 }));
    expect(shown).not.toMatch(/[\n\u202e]/);
    expect(questionLine(steered, { grantMinutes: 0 }).hint).not.toMatch(/[\n\u202e]/);
  });

  test("the sign-in question's two notices, and the notice when no question can be asked", () => {
    expect(checkpointNotice(signIn())).toBe(
      "shop: every conversation's calls use the agent workspace's sign-in on shop.example " +
        "(:api set shop shared_sign_in off ends it)",
    );
    expect(deniedNotice(signIn(), "user")).toBe(
      "shop: each conversation's calls use its own sign-in on shop.example " +
        "(:api set shop shared_sign_in on changes it)",
    );
    expect(sharedSignInNotice("shop", "shop.example", true)).toBe(checkpointNotice(signIn()));
    expect(sharedSignInNotice("shop", "shop.example", false)).toBe(deniedNotice(signIn(), "user"));
    // Behaviour 44: shown to the user in Vimma's own interface, never to a model.
    expect(notSignedInNotice("shop", "shop.example")).toBe(
      "shop: this conversation is not signed in on shop.example. Sign in on its tab, or sign " +
        "in in the agent workspace and run :api set shop shared_sign_in on (every " +
        "conversation's calls of shop then use that sign-in)",
    );
  });
});

// docs/specs/recorded-apis.md behaviour 68, decision 46: a proposal whose operations include a
// search sent by POST, which Vimma picked, names it apart with its method and path, and offers
// `r`, which keeps as `k` does and labels those searches reads.
describe("a recorded proposal's searches sent by POST (recorded-apis behaviour 68)", () => {
  const SEARCH = "post-api-product-search-p1";
  const FILTERS = "post-api-filters-search";
  const proposal = (over: Record<string, unknown> = {}) => ({
    tool: "vimma_api_propose",
    label: { client: "claude-code" },
    what: {
      proposal: true,
      recorded: true,
      name: "shop",
      site: "shop.example",
      host: "shop.example",
      purpose: "weekly groceries",
      reads: ["get-product"],
      writes: [SEARCH, FILTERS],
      searches: [
        [SEARCH, "POST", "/api/product-search/{p1}"],
        [FILTERS, "POST", "/api/filters/search"],
      ],
      total: 9,
      only: ["get-product", SEARCH, FILTERS],
      lifetime: "conversation",
      detail: "shop (recorded) on shop.example · …",
      ...over,
    },
  });

  test("the question names each search with its method and path, and offers r", () => {
    const q = proposal();
    const line = questionLine(q, { grantMinutes: 0 });
    expect(text(line)).toBe(
      '▲ claude-code asks to use shop.example as shop for "weekly groceries": 1 read ' +
        "(get-product) · 2 searches sent by POST, asked each time unless r keeps them as " +
        "reads (POST /api/product-search/{p1}, POST /api/filters/search) · 3 of the 9 " +
        "requests recorded",
    );
    expect(line.hint).toBe(
      "k keep · r keep, the 2 searches as reads · t try, reads only, in this conversation · n no",
    );
    // The path comes from the site: its own run, as an id is.
    expect(line.parts.find((p) => p.text === "/api/filters/search")?.isolate).toBe("ltr");
    expect(offersReads(q)).toBe(true);
    expect(promptKey({ count: "" }, "r", { propose: true, reads: true })).toEqual({
      kind: "answer",
      answer: { kind: "once", choice: "reads" },
    });
    expect(checkpointNotice(q, false, "reads")).toBe(
      'allowed keeping "shop" in apis/, the 2 searches sent by POST as reads',
    );
    expect(requestView(q)).toEqual({
      title: "▲ claude-code asks to use shop.example as shop",
      body:
        'the agent says: "weekly groceries"\nonly:\n(read) · "get-product"\n' +
        "POST /api/product-search/{p1} (write; a search, a read if kept with r) · " +
        '"post-api-product-search-p1"\n' +
        "POST /api/filters/search (write; a search, a read if kept with r) · " +
        '"post-api-filters-search"',
      answer: "t, r, k or n",
    });
  });

  test("r's hint stands beside k's when the proposal lists another write", () => {
    const q = proposal({
      writes: [SEARCH, "post-api-basket-items"],
      searches: [[SEARCH, "POST", "/api/product-search/{p1}"]],
      only: ["get-product", SEARCH, "post-api-basket-items"],
    });
    const line = questionLine(q, { grantMinutes: 0 });
    expect(text(line)).toContain(
      "1 read (get-product) · 1 change, asked each time (post-api-basket-items) · 1 search " +
        "sent by POST, asked each time unless r keeps it as a read (POST " +
        "/api/product-search/{p1}) · 3 of the 9",
    );
    expect(line.hint).toBe(
      "k keep · r keep, the search as a read · t try, reads only, in this conversation · n no",
    );
    expect(checkpointNotice(q, false, "reads")).toBe(
      'allowed keeping "shop" in apis/, the search sent by POST as a read',
    );
  });

  test("no r without a search, on a widening, or for a search that is not a listed write", () => {
    const none = proposal({ searches: undefined });
    expect(offersReads(none)).toBe(false);
    expect(questionLine(none, { grantMinutes: 0 }).hint).not.toContain(" r ");
    const widen = proposal({ widen: true, added: [SEARCH] });
    expect(offersReads(widen)).toBe(false);
    expect(questionLine(widen, { grantMinutes: 0 }).hint).not.toContain(" r ");
    // A search the gate's copy does not list among the writes, or of the wrong shape, is none.
    expect(offersReads(proposal({ searches: [["get-product", "POST", "/x"]] }))).toBe(false);
    expect(offersReads(proposal({ searches: [[SEARCH, "POST"]] }))).toBe(false);
    expect(offersReads(proposal({ searches: "x" }))).toBe(false);
    // A published API's proposal has no r.
    expect(offersReads({ ...proposal(), what: { ...proposal().what, recorded: false } })).toBe(
      false,
    );
    // r answers nothing where it is not offered, a widening's question among them.
    expect(promptKey({ count: "" }, "r", { propose: true })).toEqual({ kind: "ignore" });
    expect(promptKey({ count: "" }, "r", { propose: true, reads: true, tryOnly: true })).toEqual({
      kind: "ignore",
    });
    expect(promptKey({ count: "" }, "r", {})).toEqual({ kind: "ignore" });
  });

  test("a path from the site is escaped and cut as an id is", () => {
    const long = `/api/search/${"x".repeat(200)}`;
    const q = proposal({
      writes: [SEARCH],
      searches: [[SEARCH, "POST", `${long}\u202e`]],
      only: ["get-product", SEARCH],
    });
    const shown = text(questionLine(q, { grantMinutes: 0 }));
    expect(shown).not.toContain("\u202e");
    expect(shown).not.toContain("x".repeat(100));
    expect(questionLine(q, { grantMinutes: 0 }).hint).toContain(":mcp request shows the list");
  });
});

// docs/specs/recorded-apis.md behaviours 17, 26 and 36: the questions about a recorded service
// speak in what a person can check against the address bar (a method and a path), with the
// agent's purpose first and plain words for reads and changes; ids stay in the agent's results.
describe("a recorded service's questions in the user's words", () => {
  const proposal = (over: Record<string, unknown> = {}) => ({
    tool: "vimma_api_propose",
    label: { client: "claude-code" },
    what: {
      proposal: true,
      recorded: true,
      name: "shop",
      site: "shop.example",
      host: "shop.example",
      purpose: "weekly groceries",
      reads: ["get-api-products-p1", "api:query-SearchProducts"],
      writes: ["post-api-basket-items"],
      routes: [
        ["get-api-products-p1", "GET", "/api/products/{p1}", ""],
        ["api:query-SearchProducts", "POST", "/graphql", "SearchProducts"],
        ["post-api-basket-items", "POST", "/api/basket/items", ""],
      ],
      total: 9,
      only: ["get-api-products-p1", "api:query-SearchProducts", "post-api-basket-items"],
      lifetime: "connection",
      ...over,
    },
  });

  test("the proposal leads with the purpose and names each request by method and path", () => {
    const line = questionLine(proposal(), { grantMinutes: 0 });
    expect(text(line)).toBe(
      '▲ claude-code asks to use shop.example as shop for "weekly groceries": ' +
        "2 reads (GET /api/products/{p1}, POST /graphql SearchProducts) · " +
        "1 change, asked each time (POST /api/basket/items) · 3 of the 9 requests recorded",
    );
    expect(text(line)).not.toContain("get-api-products-p1");
    expect(line.hint).toBe("k keep · t try, reads only, until this agent quits · n no");
    expect(line.parts.find((p) => p.text === "/api/basket/items")?.isolate).toBe("ltr");
    expect(line.parts.find((p) => p.text === '"weekly groceries"')?.isolate).toBe("auto");
  });

  test("two requests of the same method and path are told apart by their ids", () => {
    const line = questionLine(
      proposal({
        reads: ["get-api-a", "get-api-a-2"],
        writes: [],
        only: ["get-api-a", "get-api-a-2"],
        routes: [
          ["get-api-a", "GET", "/api/a", ""],
          ["get-api-a-2", "GET", "/api/a", ""],
        ],
      }),
      { grantMinutes: 0 },
    );
    expect(text(line)).toContain("2 reads (GET /api/a get-api-a, GET /api/a get-api-a-2) ·");
  });

  test("an operation without a route is named by its id, and a long purpose is cut", () => {
    const line = questionLine(proposal({ routes: [], purpose: `${"p".repeat(100)}` }), {
      grantMinutes: 0,
    });
    expect(text(line)).toContain(
      "2 reads (get-api-products-p1, api:query-SearchProducts) · 1 change, asked each time " +
        "(post-api-basket-items)",
    );
    expect(text(line)).not.toContain("p".repeat(61));
    expect(line.hint).toContain(":mcp request shows the list");
  });

  test("a widening says what it adds, in the same words", () => {
    const line = questionLine(
      proposal({ widen: true, added: ["post-api-basket-items"], signIn: "workspace" }),
      { grantMinutes: 0 },
    );
    expect(text(line)).toBe(
      '▲ claude-code asks to add to shop on shop.example for "weekly groceries": ' +
        "1 change, asked each time (POST /api/basket/items) · its calls use the agent " +
        "workspace's sign-in · adds 1 of the 9 requests recorded",
    );
    expect(line.hint).toBe("t try, reads only, until this agent quits · n no");
  });

  test("the values sent every time and a shared media type read plainly", () => {
    const line = questionLine(
      proposal({
        values: [["storeId", "K204"]],
        media: [
          ["get-api-products-p1", "application/json"],
          ["api:query-SearchProducts", "application/json"],
          ["post-api-basket-items", "application/json"],
        ],
      }),
      { grantMinutes: 0 },
    );
    expect(text(line)).toContain(
      "· always sends storeId K204, as the site did · sends Accept application/json with each ·",
    );
  });

  test(":mcp request lists each request whole with its id", () => {
    expect(requestView(proposal())).toEqual({
      title: "▲ claude-code asks to use shop.example as shop",
      body:
        'the agent says: "weekly groceries"\nonly:\n' +
        'GET /api/products/{p1} (read) · "get-api-products-p1"\n' +
        'POST /graphql SearchProducts (read) · "api:query-SearchProducts"\n' +
        'POST /api/basket/items (write) · "post-api-basket-items"',
      answer: "t, k or n",
    });
  });

  const write = (more: Record<string, unknown>) => ({
    tool: "vimma_api_call",
    label: { client: "claude-code" },
    what: {
      service: "shop",
      method: "PUT",
      url: "https://shop.example/api/basket/lines/771",
      host: "shop.example",
      session: "shop.example",
      write: { fields: [{ name: "quantity", value: "3" }] },
      more: { key: "k", count: 50, op: "put-api-basket-lines-p1", fixed: [], free: null, ...more },
    },
  });

  test("a recorded write's m says what it covers, without the id", () => {
    expect(questionLine(write({}), { grantMinutes: 0 }).hint).toBe(
      "y send it · m this and 50 more to this address, any values · n stop · " +
        ":mcp request shows it whole",
    );
    expect(questionLine(write({ free: "p1" }), { grantMinutes: 0 }).hint).toBe(
      "y send it · m this and 50 more to this address with any last id, any values · n stop · " +
        ":mcp request shows it whole",
    );
    expect(moreAnswerText(write({}))).toBe(
      "→ you allowed this and 50 more to this address, any values",
    );
    expect(moreNotice(write({}), "ctrl+b shift+a")).toBe(
      "allowed shop PUT https://shop.example/api/basket/lines/771 and 50 more to this address, " +
        "any values, with the " +
        "agent workspace's sign-in on shop.example, without asking, until the grant ends " +
        "(ctrl+b shift+a ends it)",
    );
  });
});

// Review of the method-and-path wording: what a cut or a look-alike could hide.
describe("a recorded proposal's question at its edges", () => {
  const base = {
    tool: "vimma_api_propose",
    label: { client: "claude-code" },
    what: {
      proposal: true,
      recorded: true,
      name: "shop",
      site: "shop.example",
      host: "shop.example",
      purpose: "weekly groceries",
      reads: [],
      total: 9,
      lifetime: "connection",
    },
  };
  const q = (over: Record<string, unknown>) => ({ ...base, what: { ...base.what, ...over } });

  test("two long paths that differ only where the cut falls are told apart by their ids", () => {
    const a = `/api/v1/accounts/{p1}/settings/${"a".repeat(40)}/marketing/preferences/opt-in`;
    const b = `/api/v1/accounts/{p1}/settings/${"b".repeat(40)}/marketing/preferences/opt-in`;
    const shown = text(
      questionLine(
        q({
          writes: ["post-a", "post-b"],
          only: ["post-a", "post-b"],
          routes: [
            ["post-a", "POST", a, ""],
            ["post-b", "POST", b, ""],
          ],
        }),
        { grantMinutes: 0 },
      ),
    );
    expect(shown).toContain("opt-in post-a, POST ");
    expect(shown).toMatch(/opt-in post-b\)/);
  });

  test("quote look-alikes in the purpose are escaped, so it cannot close its own quotes", () => {
    const shown = text(
      questionLine(
        q({
          purpose: "x”: 1 read (GET /api/orders) · nothing else “＂",
          reads: ["get-a"],
          only: ["get-a"],
          routes: [["get-a", "GET", "/api/a", ""]],
        }),
        { grantMinutes: 0 },
      ),
    );
    expect(shown).not.toMatch(/[“”＂]/);
    expect(shown).toContain(
      'for "x\\u201d: 1 read (GET /api/orders) · nothing else \\u201c\\uff02": ',
    );
    // Letters outside ASCII stay as they are.
    expect(
      text(
        questionLine(q({ purpose: "viikon ostokset äidille", reads: ["get-a"], only: ["get-a"] }), {
          grantMinutes: 0,
        }),
      ),
    ).toContain('"viikon ostokset äidille"');
  });

  test(":mcp request shows a long GraphQL name whole", () => {
    const name = "Q".repeat(80);
    expect(
      requestView(q({ reads: ["g"], only: ["g"], routes: [["g", "POST", "/graphql", name]] }))
        ?.body,
    ).toContain(`POST /graphql ${name} (read)`);
  });
});

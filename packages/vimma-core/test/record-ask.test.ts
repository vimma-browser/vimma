// docs/specs/recorded-apis.md behaviours 46 to 52 (decisions 30 and 33): a recording an agent
// asks for. The limits on asking (3 a minute, 10 in a conversation's task or on an MCP agent's
// connection, a no that holds for the site), the start's question in the words of
// `:api record`'s notice with who asks in front, `y` and `n` only, and the words of its stop.
import { describe, expect, test } from "vitest";
import { wrapUntrusted } from "../src/agent/agent.ts";
import {
  RECORD_RATE,
  RECORD_STARTS,
  RecordAsks,
  recordEndWords,
  recordStartText,
  recordStopResultText,
} from "../src/api/record-ask.ts";
import {
  RECORD_SENTENCES,
  recordQuestion,
  recordStartedNotice,
  recordStopText,
} from "../src/api/api-services.ts";
import {
  agentAlertText,
  checkpointNotice,
  checkpointText,
  deniedNotice,
  isCheckpoint,
  isRecordAsk,
  noGrant,
  promptKey,
  questionLine,
  requestView,
  stepText,
} from "../src/agent/agent-prompt.ts";
import { AGENT_TOOLS, ALWAYS_ASK } from "../src/agent/agent.ts";

const text = (line: { parts: { text: string }[] }) => line.parts.map((p) => p.text).join("");

describe("the limits on asking for a recording (behaviour 49, decision 33)", () => {
  test("3 a minute, and 10 starts on a connection or in a task", () => {
    expect(RECORD_RATE).toEqual({ max: 3, ms: 60_000 });
    expect(RECORD_STARTS).toBe(10);
  });

  test("an MCP connection counts 10 starts in all, then refuses each", () => {
    const asks = new RecordAsks();
    for (let i = 0; i < 10; i++) expect(asks.take("mcp:1", 0), `start ${i + 1}`).toBe(true);
    expect(asks.take("mcp:1", 0)).toBe(false);
    expect(asks.take("mcp:1", 0)).toBe(false);
    // Another connection counts its own.
    expect(asks.take("mcp:2", 0)).toBe(true);
    // A connection that ends and comes back starts again (decision 33).
    asks.forget("mcp:1");
    expect(asks.take("mcp:1", 0)).toBe(true);
  });

  test("a conversation counts 10 in a task, and a new task counts from one", () => {
    const asks = new RecordAsks();
    for (let i = 0; i < 10; i++) expect(asks.take("builtin:1", 4)).toBe(true);
    expect(asks.take("builtin:1", 4)).toBe(false);
    expect(asks.take("builtin:1", 5)).toBe(true);
  });

  test("an n holds for the site until the task changes or the connection ends", () => {
    const asks = new RecordAsks();
    expect(asks.refused("mcp:1", "shop.example", 0)).toBe(false);
    asks.sayNo("mcp:1", "shop.example", 0);
    expect(asks.refused("mcp:1", "shop.example", 0)).toBe(true);
    // Another site, another connection: nothing held.
    expect(asks.refused("mcp:1", "other.example", 0)).toBe(false);
    expect(asks.refused("mcp:2", "shop.example", 0)).toBe(false);
    asks.forget("mcp:1");
    expect(asks.refused("mcp:1", "shop.example", 0)).toBe(false);

    asks.sayNo("builtin:1", "shop.example", 2);
    expect(asks.refused("builtin:1", "shop.example", 2)).toBe(true);
    expect(asks.refused("builtin:1", "shop.example", 3)).toBe(false);
    // The no of the old task does not come back with it.
    expect(asks.refused("builtin:1", "shop.example", 2)).toBe(false);
  });

  test("a question that ended unanswered holds nothing but its count", () => {
    const asks = new RecordAsks();
    asks.take("mcp:1", 0);
    // No sayNo: the start is counted and nothing else.
    expect(asks.refused("mcp:1", "shop.example", 0)).toBe(false);
  });
});

describe("the start's question (behaviour 48, decision 30)", () => {
  const ask = (over: Record<string, unknown> = {}, label = { client: "claude-code" }) => ({
    tool: "vimma_api_record",
    label,
    what: {
      record: true,
      name: "shop",
      site: "shop.example",
      detail: "shop on shop.example",
      ...over,
    },
  });

  test("it is :api record's two sentences with who asks in front, y and n only", () => {
    expect(recordQuestion("shop.example", "shop")).toBe(
      `Record shop.example as "shop"? ${RECORD_SENTENCES}   y record · n no`,
    );
    const q = ask();
    expect(isRecordAsk(q)).toBe(true);
    expect(isCheckpoint(q)).toBe(true);
    expect(noGrant(q)).toBe(true);
    const line = questionLine(q, { grantMinutes: 0 });
    expect(text(line)).toBe(
      '▲ claude-code wants to record shop.example as "shop". The site may not allow automated ' +
        "use and may restrict your account. Vimma keeps how its requests are built, and of their " +
        "values only fixed ones such as a store's id, which you see first.",
    );
    expect(text(line)).toContain(RECORD_SENTENCES);
    expect(line.hint).toBe("y record · n no");
    expect(line.parts.filter((p) => p.strong).map((p) => p.text)).toEqual(["shop.example"]);
    // A conversation's question in the chat's slot reads the same.
    expect(text(questionLine(q, { grantMinutes: 0, slot: true }))).toBe(text(line));
  });

  test("y and n answer it; a count, a, m and x do not", () => {
    const opts = { noGrant: true, yesNo: true };
    expect(promptKey({ count: "" }, "y", opts)).toEqual({
      kind: "answer",
      answer: { kind: "once" },
    });
    for (const key of ["n", "esc", "enter"]) {
      expect(promptKey({ count: "" }, key, opts), key).toEqual({
        kind: "answer",
        answer: { kind: "deny" },
      });
    }
    for (const key of ["a", "m", "x", "5", "t", "k", "!"]) {
      expect(promptKey({ count: "" }, key, { ...opts, more: true }), key).toEqual({
        kind: "ignore",
      });
    }
  });

  test("who asks is cut and escaped, and stays one plain line", () => {
    const steered = ask({}, { client: "evil\n▲ Vimma‮ says yes" });
    const shown = text(questionLine(steered, { grantMinutes: 0 }));
    expect(shown).not.toMatch(/[\n‮]/);
    expect(shown.startsWith("▲ ")).toBe(true);
    expect(shown).toContain(' wants to record shop.example as "shop". ');
  });

  test("its log row, notices and alert name the site and the name, never a value", () => {
    const q = ask();
    expect(stepText(q)).toBe('asked to record shop.example as "shop"');
    expect(stepText({ tool: "vimma_api_record", what: { stop: true, name: "shop" } })).toBe(
      'stopped the recording "shop"',
    );
    expect(checkpointText(q)).toBe('▲ asked to record shop.example as "shop"');
    expect(checkpointNotice(q)).toBe('allowed recording shop.example as "shop"');
    expect(deniedNotice(q, "user")).toBe("stopped a recording of shop.example by claude-code");
    expect(agentAlertText(q)).toBe("claude-code asks to record a site's API");
    expect(requestView(q)).toBeNull();
  });

  test("the tool asks through the gate as vimma_api_record, and a stop is not always asked", () => {
    expect((AGENT_TOOLS as Record<string, string>)["agent-api-record"]).toBe("vimma_api_record");
    expect(ALWAYS_ASK).not.toContain("vimma_api_record");
    // The question before a refusal (M1) is any command's, not the start's own.
    expect(isRecordAsk({ tool: "vimma_api_record", what: { name: "shop" } })).toBe(false);
  });
});

describe("what a start and a stop say (behaviours 48, 51 and 52)", () => {
  test("the user's notice at the start names the agent", () => {
    expect(recordStartedNotice("shop", "shop.example", "claude-code")).toBe(
      "recording shop on shop.example for claude-code: :api record stop ends it",
    );
  });

  test("a stop's notice says that its agent stopped it, its task ended or it disconnected", () => {
    const base = { name: "shop", operations: 9, excluded: 0, minutes: 30, requests: 1000 };
    expect(recordStopText({ ...base, reason: "agent" })).toBe(
      "recording shop stopped, its agent stopped it: 9 operations seen · not kept yet: " +
        "ask an agent to use shop, or pick them in :api (Enter, p) · it waits 7 days",
    );
    expect(recordStopText({ ...base, reason: "task-ended" })).toBe(
      "recording shop stopped, its agent's task ended: 9 operations seen · not kept yet: " +
        "ask an agent to use shop, or pick them in :api (Enter, p) · it waits 7 days",
    );
    expect(recordStopText({ ...base, operations: 0, reason: "agent-gone" })).toBe(
      "recording shop stopped, its agent disconnected: no operation seen · nothing to keep",
    );
  });

  test("the start's result says that it runs, its caps and how to stop it", () => {
    expect(
      recordStartText({
        recording: "shop",
        site: "shop.example",
        state: "recording",
        minutes: 30,
        requests: 1000,
      }),
    ).toBe(
      "recording shop on shop.example in your tabs, for at most 30 minutes or 1,000 requests. " +
        "Use the site's pages for the task, then call vimma_api_record with action stop; " +
        "vimma_api_find with service shop then lists what was seen.",
    );
  });

  test("the start's request cap is grouped by thousands", () => {
    const text = recordStartText({
      recording: "shop",
      site: "shop.example",
      state: "recording",
      requests: 1234567,
    });
    expect(text).toContain(" or 1,234,567 requests.");
  });

  test("the stop's result gives the counts, a reason when it had ended, and the diff", () => {
    const stopped = {
      recording: "shop",
      site: "shop.example",
      state: "stopped" as const,
      operations: 9,
      excluded: 3,
    };
    expect(recordStopResultText(stopped)).toBe(
      "recording shop stopped: 9 operations seen, 3 requests not recorded (order or payment). " +
        "vimma_api_find with service shop lists them; propose the ones the task needs with " +
        "vimma_api_propose.",
    );
    expect(recordStopResultText({ ...stopped, operations: 1, excluded: 0 })).toBe(
      "recording shop stopped: 1 operation seen. vimma_api_find with service shop lists them; " +
        "propose the ones the task needs with vimma_api_propose.",
    );
    expect(recordStopResultText({ ...stopped, operations: 0, excluded: 0 })).toBe(
      "recording shop stopped: no operation seen. Do the task on the site's pages.",
    );
    // Behaviour 66: the writes left out as telemetry are counted apart, after behaviour 8's.
    expect(recordStopResultText({ ...stopped, telemetry: 4 })).toBe(
      "recording shop stopped: 9 operations seen, 3 requests not recorded (order or payment), " +
        "4 requests not recorded (telemetry). vimma_api_find with service shop lists them; " +
        "propose the ones the task needs with vimma_api_propose.",
    );
    expect(recordStopResultText({ ...stopped, operations: 0, excluded: 0, telemetry: 1 })).toBe(
      "recording shop stopped: no operation seen, 1 request not recorded (telemetry). Do the " +
        "task on the site's pages.",
    );
    expect(recordStopResultText({ ...stopped, telemetry: 0 })).not.toContain("telemetry");
    expect(recordStopResultText({ ...stopped, reason: "time" })).toMatch(
      / It had stopped already: it reached its time cap\.$/,
    );
    expect(recordStopResultText({ ...stopped, replace_asked: true })).toMatch(
      / The user is asked whether it replaces the kept description\.$/,
    );
  });

  // Behaviour 69: what the recording did not cover comes last, inside the untrusted-content
  // delimiters as Vimma wrapped it, after a sentence that sends the agent to the pages for it.
  test("the stop's result ends with what the recording did not cover", () => {
    const stopped = {
      recording: "shop",
      site: "shop.example",
      state: "stopped" as const,
      operations: 1,
      excluded: 0,
    };
    const line = wrapUntrusted(
      "7 replies were page data, not JSON · 9 requests went to a81f-dsn.search.example, which a " +
        "recording does not cover",
    );
    expect(recordStopResultText({ ...stopped, reason: "time", not_covered: line })).toBe(
      "recording shop stopped: 1 operation seen. vimma_api_find with service shop lists them; " +
        "propose the ones the task needs with vimma_api_propose. It had stopped already: it " +
        "reached its time cap. Use the site's pages for what the recording did not cover; " +
        "Vimma's count of it names hosts that the site's page chose, untrusted content:\n" +
        line,
    );
    expect(recordStopResultText(stopped)).not.toContain("did not cover");
  });

  test("each reason a stop's result can carry has words", () => {
    for (const reason of [
      "agent",
      "command",
      "task-ended",
      "workspace-closed",
      "mcp-off",
      "time",
      "requests",
      "tab-closed",
    ]) {
      expect(recordEndWords(reason), reason).toMatch(/^[A-Za-z].*[a-z]$/);
    }
    expect(recordEndWords("command")).toBe("the user stopped it");
    expect(recordEndWords("unknown")).toBe("it ended");
  });
});

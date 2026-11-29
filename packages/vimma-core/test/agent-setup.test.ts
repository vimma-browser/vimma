// docs/specs/builtin-agent.md Behaviour 2, B11, B12: setup asks only 127.0.0.1 on the local
// servers' ports, 1 s each, with no cookies and no redirects; and a local Ollama model gets a
// context the tool definitions fit in (docs/agent-bench.md, "Context length").
import { describe, expect, test } from "vitest";
import {
  LOCAL_SERVERS,
  MIN_CONTEXT,
  OLLAMA_DEFAULT_CONTEXT,
  ctxModelName,
  localModelState,
  modelChoices,
  noPricesNote,
  ollamaContext,
  ollamaPlacement,
  parsePrices,
  pickerEntries,
  placementText,
  prepareLocalModel,
  probeLocal,
  providerKey,
  sameProvider,
  unavailableText,
} from "../src/agent/agent-setup.mjs";
import { budget } from "./budget.ts";

/**
 * A fake fetch: `routes` maps a URL to a reply body (an object, sent as JSON) or a status.
 */
function fake(routes: Record<string, any>) {
  const calls: { url: string; init: any }[] = [];
  const fetch: any = async (url: string, init: any) => {
    calls.push({ url, init });
    if (!(url in routes)) throw new TypeError("NetworkError when attempting to fetch resource.");
    const r = routes[url];
    if (typeof r === "number") return { ok: false, status: r, text: async () => "" };
    if (r === "hang") {
      return new Promise((_, reject) =>
        init.signal.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        ),
      );
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(r) };
  };
  return { fetch, calls };
}

describe("the probe", () => {
  test("only 127.0.0.1 on Ollama's, LM Studio's and llama.cpp's ports", () => {
    expect(LOCAL_SERVERS).toEqual([
      { server: "ollama", port: 11434 },
      { server: "lm studio", port: 1234 },
      { server: "llama.cpp", port: 8080 },
    ]);
  });

  test("lists the models of the servers that answer, with no cookies and no redirects", async () => {
    const { fetch, calls } = fake({
      "http://127.0.0.1:11434/v1/models": { data: [{ id: "qwen3:14b" }, { id: "llama3:8b" }] },
      "http://127.0.0.1:1234/v1/models": 404,
    });
    const found = await probeLocal(fetch);
    expect(found).toEqual([
      {
        server: "ollama",
        endpoint: "http://127.0.0.1:11434/v1",
        models: ["qwen3:14b", "llama3:8b"],
      },
    ]);
    expect(calls.map((c) => c.url)).toEqual([
      "http://127.0.0.1:11434/v1/models",
      "http://127.0.0.1:1234/v1/models",
      "http://127.0.0.1:8080/v1/models",
    ]);
    for (const { init } of calls) {
      expect(init).toMatchObject({ method: "GET", credentials: "omit", redirect: "error" });
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  test("a server that does not answer in time is left out", async () => {
    const { fetch } = fake({ "http://127.0.0.1:8080/v1/models": "hang" });
    const started = Date.now();
    expect(await probeLocal(fetch, { timeoutMs: 50 })).toEqual([]);
    expect(Date.now() - started).toBeLessThan(budget(1000));
  });

  test("model names that are not plain text are dropped", async () => {
    const { fetch } = fake({
      "http://127.0.0.1:11434/v1/models": {
        data: [{ id: "ok:1b" }, { id: 5 }, { id: "a\nb" }, { id: "x".repeat(201) }, null],
      },
    });
    expect((await probeLocal(fetch))[0]?.models).toEqual(["ok:1b"]);
  });

  test("the choices read as `ollama · qwen3:14b`, the first one first", () => {
    expect(
      modelChoices([
        { server: "ollama", endpoint: "http://127.0.0.1:11434/v1", models: ["a", "b"] },
        { server: "llama.cpp", endpoint: "http://127.0.0.1:8080/v1", models: ["c"] },
      ]).map((c) => c.label),
    ).toEqual(["ollama · a", "ollama · b", "llama.cpp · c"]);
  });
});

describe("the context length of a local Ollama model", () => {
  const SHOW = "http://127.0.0.1:11434/api/show";

  test("reads num_ctx, or Ollama's default when the model sets none", async () => {
    expect(OLLAMA_DEFAULT_CONTEXT).toBe(4096);
    const set = fake({ [SHOW]: { parameters: "stop <|im_end|>\nnum_ctx 65536\n" } });
    expect(await ollamaContext(set.fetch, "http://127.0.0.1:11434/v1", "m")).toBe(65536);
    expect(JSON.parse(set.calls[0]?.init.body)).toEqual({ model: "m" });
    const unset = fake({ [SHOW]: { parameters: "stop x" } });
    expect(await ollamaContext(unset.fetch, "http://127.0.0.1:11434/v1", "m")).toBe(4096);
  });

  test("a model with enough context is used as it is", async () => {
    const { fetch, calls } = fake({ [SHOW]: { parameters: "num_ctx 32768" } });
    expect(await prepareLocalModel(fetch, "http://127.0.0.1:11434/v1", "qwen3:14b")).toEqual({
      model: "qwen3:14b",
      context: 32768,
      made: false,
    });
    expect(calls).toHaveLength(1);
  });

  test("a model with less gets a copy with num_ctx set, sharing its weights", async () => {
    expect(MIN_CONTEXT).toBe(32768);
    const { fetch, calls } = fake({
      [SHOW]: { parameters: "" },
      "http://127.0.0.1:11434/api/create": { status: "success" },
    });
    expect(await prepareLocalModel(fetch, "http://127.0.0.1:11434/v1", "qwen3:14b")).toEqual({
      model: "qwen3:14b-ctx32768",
      context: 32768,
      made: true,
    });
    expect(JSON.parse(calls[1]?.init.body)).toEqual({
      model: "qwen3:14b-ctx32768",
      from: "qwen3:14b",
      parameters: { num_ctx: 32768 },
      stream: false,
    });
    expect(ctxModelName("llama3", 8192)).toBe("llama3:latest-ctx8192");
  });

  test("only on this machine", async () => {
    const { fetch, calls } = fake({});
    await expect(prepareLocalModel(fetch, "https://llm.example/v1", "m")).rejects.toThrow(
      "local_only refuses llm.example",
    );
    expect(calls).toHaveLength(0);
  });

  test("a server that is not Ollama is left as it is", async () => {
    const { fetch } = fake({});
    expect(await prepareLocalModel(fetch, "http://127.0.0.1:8080/v1", "m")).toEqual({
      model: "m",
      context: null,
      made: false,
    });
  });
});

// docs/specs/agent-speed.md Behaviour 7, S8: setup says where a local model runs, since Ollama
// leaves out an integrated GPU unless told to and a model on the CPU is several times slower.
describe("where a local Ollama model runs", () => {
  const GENERATE = "http://127.0.0.1:11434/api/generate";
  const PS = "http://127.0.0.1:11434/api/ps";
  const ps = (models: any[]) => ({ models });

  test("loads the model with no prompt, then reads its GPU share and context from ps", async () => {
    const { fetch, calls } = fake({
      [GENERATE]: { model: "qwen3:14b-ctx32768", response: "", done: true },
      [PS]: ps([
        { name: "other:7b", size: 100, size_vram: 0 },
        { name: "qwen3:14b-ctx32768", size: 1000, size_vram: 1000, context_length: 32768 },
      ]),
    });
    expect(await ollamaPlacement(fetch, "http://127.0.0.1:11434/v1", "qwen3:14b-ctx32768")).toEqual(
      { gpu: 1, context: 32768 },
    );
    expect(calls.map((c) => c.url)).toEqual([GENERATE, PS]);
    expect(JSON.parse(calls[0]?.init.body)).toEqual({ model: "qwen3:14b-ctx32768", stream: false });
    for (const { init } of calls) {
      expect(init.credentials).toBe("omit");
      expect(init.redirect).toBe("error");
    }
  });

  test("a split model, and a model ps names with Ollama's :latest tag", async () => {
    const { fetch } = fake({
      [GENERATE]: { done: true },
      [PS]: ps([{ name: "llama3:latest", size: 1000, size_vram: 520 }]),
    });
    expect(await ollamaPlacement(fetch, "http://127.0.0.1:11434/v1", "llama3")).toEqual({
      gpu: 0.52,
      context: null,
    });
  });

  test("says nothing when the server cannot tell", async () => {
    const down = fake({});
    expect(await ollamaPlacement(down.fetch, "http://127.0.0.1:11434/v1", "m")).toBeNull();
    const absent = fake({ [GENERATE]: { done: true }, [PS]: ps([{ name: "x", size: 1 }]) });
    expect(await ollamaPlacement(absent.fetch, "http://127.0.0.1:11434/v1", "m")).toBeNull();
    const odd = fake({ [GENERATE]: { done: true }, [PS]: ps([{ name: "m", size: 0 }]) });
    expect(await ollamaPlacement(odd.fetch, "http://127.0.0.1:11434/v1", "m")).toBeNull();
  });

  test("asks only Ollama on this machine", async () => {
    const { fetch, calls } = fake({});
    expect(await ollamaPlacement(fetch, "https://llm.example/v1", "m")).toBeNull();
    expect(await ollamaPlacement(fetch, "http://127.0.0.1:8080/v1", "m")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  test("the line setup shows", () => {
    expect(placementText("q", { gpu: 1, context: 32768 })).toBe(
      "q runs on the GPU, with 32,768 tokens of context",
    );
    expect(placementText("q", { gpu: 0.52, context: null })).toBe(
      "q runs 48% on the CPU and 52% on the GPU",
    );
    expect(placementText("q", { gpu: 0, context: 65536 })).toBe(
      "q runs on the CPU, with 65,536 tokens of context: an integrated GPU needs " +
        "OLLAMA_IGPU_ENABLE=1 in Ollama's environment (guide: The GPU)",
    );
  });
});

// Behaviour 7: the picker shows which models are there now, and a conversation whose model is
// gone asks for another before a task starts rather than failing in its middle.
describe("whether a local model is still there", () => {
  const MODELS = "http://127.0.0.1:11434/v1/models";
  const local = (model: string) => ({
    name: "local",
    kind: "openai" as const,
    endpoint: "http://127.0.0.1:11434/v1",
    model,
    vision: false,
  });

  test("its server lists it, or no longer does", async () => {
    const { fetch, calls } = fake({ [MODELS]: { data: [{ id: "qwen3:14b" }] } });
    expect(await localModelState(fetch, local("qwen3:14b"))).toBe("available");
    expect(await localModelState(fetch, local("llama3:8b"))).toBe("gone");
    expect(calls[0]?.url).toBe(MODELS);
    expect(calls[0]?.init).toMatchObject({ method: "GET", credentials: "omit", redirect: "error" });
  });

  test("nothing answers on its port", async () => {
    const { fetch } = fake({});
    expect(await localModelState(fetch, local("qwen3:14b"))).toBe("down");
  });

  test("a server without a model list, or a slow one, is not judged", async () => {
    expect(await localModelState(fake({ [MODELS]: 404 }).fetch, local("m"))).toBe("unknown");
    const slow = fake({ [MODELS]: "hang" });
    expect(await localModelState(slow.fetch, local("m"), { timeoutMs: 50 })).toBe("unknown");
  });

  test("the window's words for a model that is not there", () => {
    expect(unavailableText(local("qwen3:14b"), "gone")).toBe(
      "qwen3:14b is no longer available: 127.0.0.1:11434 does not list it",
    );
    expect(unavailableText(local("qwen3:14b"), "down")).toBe(
      "qwen3:14b is not available: nothing answers at 127.0.0.1:11434",
    );
    expect(unavailableText(local("qwen3:14b"), "available")).toBeNull();
    expect(unavailableText(local("qwen3:14b"), "unknown")).toBeNull();
  });

  // docs/specs/builtin-agent-cli.md C4: an agent CLI whose program is not set up, gone or refused.
  test("an agent CLI whose program is gone is not available, and says how to find it again", () => {
    const claude = {
      name: "claude",
      kind: "cli" as const,
      cli: "claude-code",
      endpoint: "",
      model: "sonnet",
      vision: false,
    };
    expect(unavailableText(claude, "gone")).toBe(
      "claude-code is not available: its program is not set up, gone or refused; " +
        "add: agent CLI in this list finds it again",
    );
    expect(unavailableText(claude, "available")).toBeNull();
    expect(unavailableText(claude, null)).toBeNull();
    // Each CLI is its own entry, whatever the model.
    expect(providerKey(claude)).not.toBe(providerKey({ ...claude, cli: "codex" }));
  });

  test("the probe also asks the configured local endpoints, once each, never a remote one", async () => {
    const { fetch, calls } = fake({
      "http://127.0.0.1:8000/v1/models": { data: [{ id: "a" }] },
      "http://127.0.0.1:11434/v1/models": { data: [{ id: "b" }] },
    });
    const found = await probeLocal(fetch, {
      extra: [
        { server: "vllm", endpoint: "http://127.0.0.1:8000/v1/" },
        { server: "local", endpoint: "http://127.0.0.1:11434/v1" },
        { server: "far", endpoint: "https://llm.example/v1" },
        { server: "user", endpoint: "http://u:p@127.0.0.1:9000/v1" },
        { server: "lookalike", endpoint: "http://127.0.0.1.evil.example:9000/v1" },
      ],
    });
    expect(found).toEqual([
      { server: "ollama", endpoint: "http://127.0.0.1:11434/v1", models: ["b"] },
      { server: "vllm", endpoint: "http://127.0.0.1:8000/v1", models: ["a"] },
    ]);
    expect(calls.map((c) => c.url).sort()).toEqual([
      "http://127.0.0.1:11434/v1/models",
      "http://127.0.0.1:1234/v1/models",
      "http://127.0.0.1:8000/v1/models",
      "http://127.0.0.1:8080/v1/models",
    ]);
  });

  test("a provider off this machine, or Anthropic's API, gets no request", async () => {
    const { fetch, calls } = fake({});
    const hosted = { ...local("m"), endpoint: "https://llm.example/v1" };
    expect(await localModelState(fetch, hosted)).toBe("unknown");
    const anthropic = { ...local("m"), kind: "anthropic" as const };
    expect(await localModelState(fetch, anthropic)).toBe("unknown");
    expect(calls).toHaveLength(0);
  });
});

describe("the picker's entries", () => {
  const OLLAMA = "http://127.0.0.1:11434/v1";
  const provider = (name: string, endpoint: string, model: string) => ({
    name,
    kind: "openai" as const,
    endpoint,
    model,
    vision: false,
  });
  const local = provider("local", OLLAMA, "qwen3:14b");
  const hosted = provider("hosted", "https://llm.example/v1", "big");
  const found = [{ server: "ollama", endpoint: OLLAMA, models: ["qwen3:14b", "llama3:8b"] }];

  test("configured providers first, then what the servers list that none names", () => {
    const states = new Map([[providerKey(local), "available" as const]]);
    const entries = pickerEntries({ providers: [local, hosted], found, states, current: null });
    expect(entries).toEqual([
      { provider: local, state: "available", current: false },
      { provider: hosted, state: null, current: false },
      {
        local: { server: "ollama", endpoint: OLLAMA, model: "llama3:8b" },
        state: "available",
        current: false,
      },
    ]);
  });

  test("before the probe answers, a local provider's state is not known", () => {
    const entries = pickerEntries({ providers: [local], found: null, states: null, current: null });
    expect(entries).toEqual([{ provider: local, state: null, current: false }]);
  });

  test("a configured model its server no longer lists is shown as gone", () => {
    const states = new Map([[providerKey(local), "gone" as const]]);
    const entries = pickerEntries({ providers: [local], found: [], states, current: null });
    expect(entries).toEqual([{ provider: local, state: "gone", current: false }]);
  });

  test("the conversation's model is marked, and listed even when no longer there", () => {
    const picked = provider("ollama", OLLAMA, "llama3:8b");
    expect(
      pickerEntries({ providers: [], found, states: new Map(), current: picked }).map(
        (e) => e.current,
      ),
    ).toEqual([false, true]);
    const gone = provider("ollama", OLLAMA, "mistral:7b");
    const states = new Map([[providerKey(gone), "gone" as const]]);
    expect(pickerEntries({ providers: [], found, states, current: gone })[0]).toEqual({
      provider: gone,
      state: "gone",
      current: true,
    });
  });

  test("a configured provider in use is marked, not listed twice", () => {
    const entries = pickerEntries({ providers: [local], found, states: null, current: local });
    expect(entries.filter((e) => e.current)).toEqual([
      { provider: local, state: null, current: true },
    ]);
    expect(entries).toHaveLength(2);
  });

  // docs/specs/builtin-agent-cli.md Behaviour 17: a CLI's models are chosen in the picker, from
  // Vimma's own list of the models the CLI takes; nothing is asked of the CLI to list them.
  describe("an agent CLI's models", () => {
    const claude = {
      name: "claude",
      kind: "cli" as const,
      cli: "claude-code",
      endpoint: "",
      model: "sonnet",
      vision: false,
    };
    const as = (model: string) => ({ ...claude, model });

    test("each model the CLI takes is a row after the configured one, then another model", () => {
      const states = new Map([[providerKey(claude), "available" as const]]);
      const entries = pickerEntries({ providers: [claude], found: [], states, current: null });
      expect(entries).toEqual([
        { provider: claude, state: "available", current: false },
        { provider: as("opus"), state: "available", current: false, cliModel: true },
        { provider: as("haiku"), state: "available", current: false, cliModel: true },
        { provider: as(""), state: "available", current: false, cliModel: true },
        { provider: claude, state: "available", current: false, otherModel: true },
      ]);
    });

    test("the conversation's model is marked in use on its row, and listed once", () => {
      const entries = pickerEntries({
        providers: [claude],
        found: null,
        states: null,
        current: as("opus"),
      });
      expect(entries.filter((e) => e.current)).toEqual([
        { provider: as("opus"), state: null, current: true, cliModel: true },
      ]);
      expect(entries).toHaveLength(5);
    });

    test("a model another provider of the CLI names is that provider's row only", () => {
      const opus = { ...as("opus"), name: "claude-2" };
      const entries = pickerEntries({
        providers: [claude, opus],
        found: null,
        states: null,
        current: null,
      });
      expect(entries.map((e) => [e.provider?.name, e.provider?.model, !!e.otherModel])).toEqual([
        ["claude", "sonnet", false],
        ["claude-2", "opus", false],
        ["claude", "haiku", false],
        ["claude", "", false],
        ["claude", "sonnet", true],
      ]);
    });

    test("another CLI's rows come from its CLIS entry alone", () => {
      const clis: any = {
        "made-up": {
          id: "made-up",
          bin: "mu",
          title: "Made Up",
          model: "small",
          models: ["small", "large", ""],
        },
      };
      const mu = { ...claude, name: "mu", cli: "made-up", model: "small" };
      const entries = pickerEntries({
        providers: [mu],
        found: null,
        states: null,
        current: null,
        clis,
      });
      expect(entries.map((e) => [e.provider?.model, !!e.cliModel, !!e.otherModel])).toEqual([
        ["small", false, false],
        ["large", true, false],
        ["", true, false],
        ["small", false, true],
      ]);
    });

    test("a model typed earlier, in use and in no list, is listed as the conversation's", () => {
      const typed = as("claude-opus-4-1");
      const entries = pickerEntries({
        providers: [claude],
        found: null,
        states: null,
        current: typed,
      });
      expect(entries[0]).toEqual({ provider: typed, state: null, current: true });
    });
  });
});

describe("sameProvider", () => {
  test("one model at one endpoint under one name; any of the three differing makes another", () => {
    const p = {
      name: "anthropic",
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      model: "claude-sonnet-4-5",
    } as import("../src/config/config.mjs").AgentProviderConfig;
    expect(sameProvider(p, { ...p })).toBe(true);
    expect(sameProvider(p, { ...p, name: "work" })).toBe(false);
    expect(sameProvider(p, { ...p, endpoint: "https://api.anthropic.com/" })).toBe(false);
    expect(sameProvider(p, { ...p, model: "claude-opus-4-1" })).toBe(false);
  });
});

// Issue #1119: what the weekly mutation run left unpinned.
describe("setup's edges", () => {
  const OLLAMA = "http://127.0.0.1:11434/v1";
  const SHOW = "http://127.0.0.1:11434/api/show";
  const CREATE = "http://127.0.0.1:11434/api/create";
  const MODELS = `${OLLAMA}/models`;
  const openai = (model: string, endpoint = OLLAMA) => ({
    name: "local",
    kind: "openai" as const,
    endpoint,
    model,
    vision: false,
  });
  /** A fetch that answers every request with `status` and `body`, and records the requests. */
  const replying = (status: number, body: string) => {
    const calls: { url: string; init: any }[] = [];
    const fetch: any = async (url: string, init: any) => {
      calls.push({ url, init });
      return { ok: status < 400, status, text: async () => body };
    };
    return { fetch, calls };
  };

  test("a request with a body is a JSON POST; one without is a GET with no headers", async () => {
    const { fetch, calls } = fake({
      [SHOW]: { parameters: "" },
      [`${OLLAMA}/models`]: { data: [] },
    });
    await ollamaContext(fetch, OLLAMA, "m");
    expect(calls[0]?.init).toMatchObject({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "m" }),
    });
    await probeLocal(fetch, { servers: [{ server: "ollama", port: 11434 }] });
    expect(calls[1]?.init.method).toBe("GET");
    expect(calls[1]?.init.headers).toEqual({});
    expect(calls[1]?.init).not.toHaveProperty("body");
  });

  test("a server's error status is an error with the status", async () => {
    await expect(ollamaContext(fake({ [SHOW]: 500 }).fetch, OLLAMA, "m")).rejects.toThrow("500");
  });

  test("the probe lists only model names a picker can show", async () => {
    const long = "m".repeat(200);
    const { fetch } = fake({
      [MODELS]: {
        data: [
          { id: "" },
          { id: long },
          { id: `${long}m` },
          { id: "with space" },
          { id: "tab\u0009" },
          { id: "unit\u001f" },
          { id: "del\u007f" },
          { id: 7 },
        ],
      },
    });
    const found = await probeLocal(fetch, { servers: [{ server: "ollama", port: 11434 }] });
    expect(found).toEqual([{ server: "ollama", endpoint: OLLAMA, models: [long, "with space"] }]);
  });

  test("a configured endpoint's slashes at the end all go before /models", async () => {
    const { fetch, calls } = fake({});
    await probeLocal(fetch, {
      servers: [],
      extra: [{ server: "vllm", endpoint: "http://127.0.0.1:8000/v1//" }],
    });
    expect(calls.map((c) => c.url)).toEqual(["http://127.0.0.1:8000/v1/models"]);
  });

  test("a server answering null is listed, with no models", async () => {
    const { fetch } = fake({ [MODELS]: null });
    expect(await probeLocal(fetch, { servers: [{ server: "ollama", port: 11434 }] })).toEqual([
      { server: "ollama", endpoint: OLLAMA, models: [] },
    ]);
  });

  test("a provider's key is its kind, endpoint without end slashes, and model", () => {
    expect(providerKey(openai("m", "http://127.0.0.1:1234/v1//"))).toBe(
      "openai\nhttp://127.0.0.1:1234/v1\nm",
    );
  });

  test("the model list is asked at the endpoint without its end slashes", async () => {
    const { fetch, calls } = fake({ [MODELS]: { data: [{ id: "m" }] } });
    expect(await localModelState(fetch, openai("m", `${OLLAMA}//`))).toBe("available");
    expect(calls.map((c) => c.url)).toEqual([MODELS]);
  });

  test("a fetch that fails with no error object means nothing answers", async () => {
    const fetch: any = async () => {
      throw undefined;
    };
    expect(await localModelState(fetch, openai("m"))).toBe("down");
  });

  test("an error status is not judged, whatever its body lists", async () => {
    const { fetch } = replying(500, JSON.stringify({ data: [{ id: "m" }] }));
    expect(await localModelState(fetch, openai("m"))).toBe("unknown");
  });

  test("a list that is not an array, or a body that is not JSON, is not judged", async () => {
    expect(await localModelState(fake({ [MODELS]: { data: {} } }).fetch, openai("m"))).toBe(
      "unknown",
    );
    expect(await localModelState(replying(200, "<html>").fetch, openai("m"))).toBe("unknown");
  });

  test("one entry naming the model is enough, and a null entry is skipped", async () => {
    const { fetch } = fake({ [MODELS]: { data: [null, { id: "other" }, { id: "m" }] } });
    expect(await localModelState(fetch, openai("m"))).toBe("available");
  });

  test("an endpoint that does not parse is named by no host", () => {
    expect(unavailableText(openai("m", "not a url"), "gone")).toBe(
      "m is no longer available:  does not list it",
    );
  });

  test("an OpenAI-compatible provider or an unknown CLI gets no CLI rows", () => {
    const clis = { foo: { models: ["m1", "m2"] } };
    const unknown = {
      name: "x",
      kind: "cli" as const,
      endpoint: "",
      model: "m",
      vision: false,
      cli: "nope",
    };
    const withCli = { ...openai("m"), cli: "foo" };
    expect(
      pickerEntries({
        providers: [unknown, withCli],
        found: null,
        states: null,
        current: null,
        clis,
      }),
    ).toEqual([
      { provider: unknown, state: null, current: false },
      { provider: withCli, state: null, current: false },
    ]);
  });

  test("a CLI's rows leave out only the models its own providers name", () => {
    const clis = { foo: { models: ["m1", "m2", "m3"] }, bar: { models: [] } };
    const cli = (name: string, id: string, model: string) => ({
      name,
      kind: "cli" as const,
      endpoint: "",
      model,
      vision: false,
      cli: id,
    });
    const foo = cli("Foo", "foo", "m1");
    const bar = cli("Bar", "bar", "m2");
    const entries = pickerEntries({
      providers: [foo, bar, { ...openai("m3"), cli: "foo" }],
      found: null,
      states: null,
      current: null,
      clis,
    });
    expect(
      entries.filter((e) => e.cliModel).map((e) => `${e.provider?.cli} ${e.provider?.model}`),
    ).toEqual(["foo m2", "foo m3"]);
  });

  test("only a /v1 at the end of an Ollama endpoint is taken off for its own API", async () => {
    const { fetch, calls } = fake({});
    await expect(ollamaContext(fetch, "http://127.0.0.1:11434/v1beta/v1", "m")).rejects.toThrow();
    expect(calls[0]?.url).toBe("http://127.0.0.1:11434/v1beta/api/show");
  });

  test("num_ctx is read after any spaces, and with any spaces before its value", async () => {
    for (const parameters of ["  num_ctx 8192", "stop x\nnum_ctx      8192"]) {
      const { fetch } = fake({ [SHOW]: { parameters } });
      expect(await ollamaContext(fetch, OLLAMA, "m"), parameters).toBe(8192);
    }
    expect(await ollamaContext(fake({ [SHOW]: null }).fetch, OLLAMA, "m")).toBe(
      OLLAMA_DEFAULT_CONTEXT,
    );
  });

  test("preparing a model uses the caller's timeout for every request", async () => {
    const asked: number[] = [];
    const timeout = (ms: number) => {
      asked.push(ms);
      return new AbortController().signal;
    };
    const { fetch } = fake({ [SHOW]: { parameters: "" }, [CREATE]: { status: "success" } });
    await prepareLocalModel(fetch, OLLAMA, "q", { timeout });
    expect(asked).toEqual([10_000, 60_000]);
  });

  test("a copy Ollama did not make is an error naming it", async () => {
    for (const reply of [{ status: "error" }, null]) {
      const { fetch } = fake({ [SHOW]: { parameters: "" }, [CREATE]: reply });
      await expect(prepareLocalModel(fetch, OLLAMA, "q"), JSON.stringify(reply)).rejects.toThrow(
        `Ollama could not make ${ctxModelName("q", MIN_CONTEXT)}`,
      );
    }
  });

  test("Ollama's port on another machine is never asked where a model runs", async () => {
    const { fetch, calls } = fake({});
    expect(await ollamaPlacement(fetch, "https://llm.example:11434/v1", "m")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  test("ps's null entries are skipped, and a context that is not a positive integer is none", async () => {
    const GENERATE = "http://127.0.0.1:11434/api/generate";
    const PS = "http://127.0.0.1:11434/api/ps";
    for (const [context_length, context] of [
      [8192, 8192],
      [0, null],
      [1.5, null],
      [-4, null],
    ] as const) {
      const { fetch } = fake({
        [GENERATE]: { done: true },
        [PS]: { models: [null, { model: "m", size: 10, size_vram: 10, context_length }] },
      });
      expect(await ollamaPlacement(fetch, OLLAMA, "m"), `${context_length}`).toEqual({
        gpu: 1,
        context,
      });
    }
  });
});

// Issue #1119: the edges the weekly mutation run left unpinned.
describe("the model picker's CLI rows at their edges", () => {
  test("a CLI whose entry lists no models gets only the row to name one", () => {
    const foo = {
      name: "Foo",
      kind: "cli" as const,
      endpoint: "",
      model: "m1",
      vision: false,
      cli: "foo",
    };
    for (const entry of [{}, null]) {
      const clis = { foo: entry } as unknown as Record<string, { models: string[] }>;
      expect(
        pickerEntries({ providers: [foo], found: null, states: null, current: null, clis }),
        JSON.stringify(entry),
      ).toEqual([
        { provider: foo, state: null, current: false },
        { provider: foo, state: null, current: false, otherModel: true },
      ]);
    }
  });
});

// docs/specs/agent-chat-v2.md Behaviours 26-27, V17: the add: flow's price question, and the
// header's note when no cost limit applies.
describe("prices asked in the add: flow", () => {
  test("two numbers per million tokens, by spaces or a comma, input first", () => {
    expect(parsePrices("3 15")).toEqual({ prices: { priceIn: 3, priceOut: 15 } });
    expect(parsePrices("3, 15")).toEqual({ prices: { priceIn: 3, priceOut: 15 } });
    expect(parsePrices(" 0.8,4 ")).toEqual({ prices: { priceIn: 0.8, priceOut: 4 } });
    expect(parsePrices("0 0")).toEqual({ prices: { priceIn: 0, priceOut: 0 } });
    expect(parsePrices(".5 2.")).toEqual({ prices: { priceIn: 0.5, priceOut: 2 } });
  });

  test("an empty answer skips them", () => {
    expect(parsePrices("")).toEqual({ prices: null });
    expect(parsePrices("   ")).toEqual({ prices: null });
  });

  test("anything else is asked again, with what is wanted", () => {
    const again = {
      error: "prices are two numbers per million tokens, input then output (3 15); Enter skips",
    };
    for (const text of ["3", "3 15 20", "three fifteen", "-3 15", "3 -15", "1e3 4", "3,,15"]) {
      expect(parsePrices(text), text).toEqual(again);
    }
    expect(parsePrices("3 1000001")).toEqual({
      error: "a price is at most 1000000 per million tokens",
    });
    expect(parsePrices("1000000 1000000")).toEqual({
      prices: { priceIn: 1_000_000, priceOut: 1_000_000 },
    });
  });
});

describe("the header's note on max_cost", () => {
  const hosted = {
    name: "anthropic",
    kind: "anthropic",
    endpoint: "https://api.anthropic.com",
    model: "claude-sonnet-4-5",
  };
  test("a hosted provider without prices has no cost limit, and says so", () => {
    expect(noPricesNote(hosted)).toBe("no prices: max_cost off");
    expect(noPricesNote({ ...hosted, kind: "openai", endpoint: "https://x.example/v1" })).toBe(
      "no prices: max_cost off",
    );
  });

  test("with prices, on this machine, for an agent CLI or with no provider, nothing", () => {
    expect(noPricesNote({ ...hosted, priceIn: 3, priceOut: 15 })).toBeNull();
    expect(noPricesNote({ ...hosted, priceIn: 0, priceOut: 0 })).toBeNull();
    expect(
      noPricesNote({ ...hosted, kind: "openai", endpoint: "http://127.0.0.1:11434/v1" }),
    ).toBeNull();
    expect(noPricesNote({ ...hosted, kind: "cli", endpoint: "" })).toBeNull();
    expect(noPricesNote(null)).toBeNull();
  });
});

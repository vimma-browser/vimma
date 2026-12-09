// docs/specs/agent-chat-v2.md Behaviour 9: a request that fails before any HTTP status is a
// network error, waited out by the loop; one the task's stop aborted is passed on as it came.
import { describe, expect, test } from "vitest";
import { ProviderError, callModel } from "../src/agent/agent-providers.ts";
import type { Provider } from "../src/agent/agent-providers.ts";

const local: Provider = { kind: "openai", endpoint: "http://127.0.0.1:11434/v1", model: "m" };
const input = { key: "", system: "", tools: [], messages: [] };
const reset = new TypeError("NetworkError when attempting to fetch resource.");

describe("callModel's failures before a status", () => {
  test("a failed request without a signal is a network error", async () => {
    const fetch: any = async () => {
      throw reset;
    };
    const err = await callModel(local, { ...input, fetch }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ message: reset.message, network: true, status: undefined });
  });

  test("a body that fails to arrive without a signal is a network error", async () => {
    const fetch: any = async () => ({
      ok: true,
      status: 200,
      text: async () => {
        throw reset;
      },
    });
    const err = await callModel(local, { ...input, fetch }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ message: reset.message, network: true });
  });

  test("a request the signal aborted throws the abort as it came", async () => {
    const abort = new AbortController();
    const aborted = new DOMException("The operation was aborted.", "AbortError");
    const fetch: any = async () => {
      abort.abort();
      throw aborted;
    };
    const err = await callModel(local, { ...input, fetch, signal: abort.signal }).catch((e) => e);
    expect(err).toBe(aborted);
  });

  test("a body the signal aborted throws the abort as it came", async () => {
    const abort = new AbortController();
    const aborted = new DOMException("The operation was aborted.", "AbortError");
    const fetch: any = async () => ({
      ok: true,
      status: 200,
      text: async () => {
        abort.abort();
        throw aborted;
      },
    });
    const err = await callModel(local, { ...input, fetch, signal: abort.signal }).catch((e) => e);
    expect(err).toBe(aborted);
  });
});

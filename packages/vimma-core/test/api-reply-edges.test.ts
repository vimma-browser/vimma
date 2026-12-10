// The edges of what an agent gets back from vimma_api_call and what `save_as` writes
// (docs/specs/agent-apis.md behaviours 8, 11, 12 and 14; docs/specs/agent-export.md behaviours
// 15, 16 and 24): the objects field selection builds, where a Content-Type is read, which text
// is sniffed as JSON, a reply without a token, a cut reply's shape, and the caps
// and errors of a save. api-reply.test.ts holds the behaviours themselves.
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  ApiReplyError,
  SAVE_PAGES_MAX_CELLS,
  SAVE_PAGES_MAX_CHARS,
  TOKEN_MARK,
  joinSave,
  mediaType,
  readsAsJson,
  savePage,
  selectFields,
  shapeReply,
} from "../src/api/api-reply.ts";
import type { SavedPage } from "../src/api/api-reply.ts";

const URL_ = "https://api.example.com/items";
const at = { method: "GET", url: URL_, status: 200 };
const reply = (over: Partial<Parameters<typeof shapeReply>[0]>) =>
  shapeReply({ ...at, contentType: "text/plain", text: "", ...over });
const page = (value: unknown, over: Partial<SavedPage> = {}): SavedPage => ({
  value,
  chars: 1,
  after: 1,
  media: "application/json",
  csv: false,
  paths: null,
  values: 1,
  ...over,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the objects field selection builds", () => {
  test("a kept key can be written and deleted, as any parsed key can", () => {
    const kept = selectFields({ user: { login: "a", id: 1 } }, [["user", "login"]]) as Record<
      string,
      Record<string, unknown>
    >;
    const user = Object.getOwnPropertyDescriptor(kept, "user");
    expect(user).toMatchObject({ enumerable: true, writable: true, configurable: true });
    kept.user!.login = "b";
    delete kept.user;
    expect(kept).toEqual({});
  });

  test("a path that goes on keeps only the keys its segments name", () => {
    expect(selectFields({ a: { b: 1, S: {}, t: {} } }, [["a", "b"]])).toEqual({ a: { b: 1 } });
  });
});

describe("a Content-Type at its edges", () => {
  test("only its first 200 characters are read", () => {
    const type = `application/json${" ".repeat(190)}x`;
    expect(mediaType(type)).toBe("application/json");
    expect(mediaType(`application/json${" ".repeat(180)}x`)).toBe("");
  });
});

describe("JSON sniffed under a text type", () => {
  test("a reply of exactly the limit is read; one more character is not", () => {
    expect(readsAsJson("text/plain", "[1]", 3)).toBe(true);
    expect(readsAsJson("text/plain", "[1] ", 3)).toBe(false);
  });

  test("text that does not open with a bracket is never parsed", () => {
    const parse = vi.spyOn(JSON, "parse");
    expect(readsAsJson("text/plain", "see [1] and {2}")).toBe(false);
    expect(readsAsJson("text/plain", "42")).toBe(false);
    expect(parse).not.toHaveBeenCalled();
  });

  test("text that opens with a bracket but does not parse is not JSON", () => {
    expect(readsAsJson("text/plain", "{oops")).toBe(false);
    expect(readsAsJson("application/javascript", "[1, 2")).toBe(false);
  });
});

describe("a reply without a token", () => {
  test("without a token, nothing of a reply is marked", () => {
    const { body } = reply({ text: "Stryker was here" });
    expect(body).toContain("Stryker was here");
    expect(body).not.toContain(TOKEN_MARK);
  });
});

describe("the shape of a cut reply", () => {
  test("a JSON null over the cap is shaped as null", () => {
    const { header } = reply({ contentType: "application/json", text: "null", maxChars: 2 });
    expect(header).toBe(
      `GET ${URL_} → 200 application/json, 4 characters, cut at 2. Shape: null. ` +
        "Ask again with fields to keep what you need.",
    );
  });
});

describe("a save at its edges", () => {
  const refused = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      expect(e).toBeInstanceOf(ApiReplyError);
      return (e as Error).message;
    }
    throw new Error("expected an ApiReplyError");
  };

  test("a reply the engine cannot write again, as one nested past its limits, does not parse", () => {
    vi.spyOn(JSON, "stringify").mockImplementationOnce(() => {
      throw new RangeError("too much recursion");
    });
    expect(
      refused(() =>
        savePage({ status: 200, contentType: "application/json", text: "[1]", name: "a.json" }),
      ),
    ).toBe("save_as needs a JSON reply, and this one does not parse: call without save_as");
  });

  // The file is built: ten million cells, under a second here, but 7 s under CI's coverage.
  test("pages of exactly the cells saved pages may hold are saved", () => {
    const cols = 1000;
    const rows = SAVE_PAGES_MAX_CELLS / cols - 1;
    expect(rows % 3).toBe(0);
    const paths = Array.from({ length: cols }, (_, i) => [`c${i}`]);
    const one = page(Array(rows / 3).fill({}), { csv: true, paths });
    const saved = joinSave([one, one, one], { ...at, name: "rows.csv" });
    expect(saved.file.rows).toBe(rows);
  }, 120_000);

  test("pages over the characters saved pages may hold name that limit", () => {
    const half = "x".repeat(SAVE_PAGES_MAX_CHARS / 2 + 1);
    expect(refused(() => joinSave([page(half), page(half)], { ...at, name: "a.json" }))).toMatch(
      /more than saved pages may hold \(104,857,600\)$/,
    );
  });

  test("an error that is not the save's own is thrown as it is", () => {
    const boom = new Error("boom");
    const value = {
      toJSON() {
        throw boom;
      },
    };
    expect(() => joinSave([page(value)], { ...at, name: "a.json" })).toThrow(boom);
    try {
      joinSave([page(value)], { ...at, name: "a.json" });
    } catch (e) {
      expect(e).not.toBeInstanceOf(ApiReplyError);
    }
  });
});

// The checks the built-in agent makes of Vimma's results for vimma_wait, vimma_inspect and
// vimma_screenshot (mcp/render.rs, `wait_text`, `inspect_text` and `screenshot_items`): a result
// of any other shape is a broken protocol, never text for the model; and the words of the
// results these checks let through. Each result is built inside its test, so that a test owns
// what it checks.
import { describe, expect, test } from "vitest";
import { toolResult } from "../src/agent/agent-results.ts";
import { wrapUntrusted } from "../src/agent/agent.ts";

const page = { url: "https://shop.example/", title: "Shop" };
const AT = "in tab 9 of Vimma's agent workspace";
const texts = (r: any) => r.content.map((c: any) => c.text);
const broken = (why: string) =>
  `Vimma could not do it: Vimma's answer broke the control protocol (${why}): tell the user, ` +
  "since Vimma and vimma-ctl may be of different releases.";

const wait = (args: object, result: object) =>
  texts(toolResult("vimma_wait", { tab: "9", ...args }, { ...page, ...result }));

describe("vimma_wait's result", () => {
  test("absent comes only as true, and only with a text or a query that went", () => {
    const bad = broken("Vimma's result has a bad absent");
    expect(wait({ text_gone: "Saving" }, { found: "text_gone", absent: false, waited: 0 })).toEqual(
      [bad],
    );
    expect(
      wait({ query_gone: "spinner" }, { found: "query_gone", absent: false, waited: 0 }),
    ).toEqual([bad]);
    expect(wait({ text: "Done" }, { found: "text", absent: true, waited: 0 })).toEqual([bad]);
    expect(wait({ query: "Next" }, { found: "element", absent: true, waited: 0 })).toEqual([bad]);
  });

  test("changed names each changed field once, and only fields a change can name", () => {
    const bad = [broken("Vimma's result has a bad changed")];
    const changes = (changed: unknown) =>
      wait({ changes: "hf" }, { found: "changes", changed, waited: 700 });
    expect(changes([])).toEqual(bad);
    expect(changes(["text", "text"])).toEqual(bad);
    expect(changes(["text", "value of the field"])).toEqual(bad);
    expect(wait({ changes: "hf" }, { found: "changes", waited: 700 })).toEqual(bad);
  });

  test("changed comes only with a change that held", () => {
    const bad = [broken("Vimma's result has a bad changed")];
    expect(
      wait({ text: "Done", changes: "hf" }, { found: "text", changed: ["text"], waited: 700 }),
    ).toEqual(bad);
    expect(wait({ changes: "hf" }, { found: null, changed: ["text"], waited: 700 })).toEqual(bad);
  });

  test("an element the page showed is said so", () => {
    expect(wait({ changes: "hf" }, { found: "changes", changed: ["shown"], waited: 700 })[1]).toBe(
      `Element hf ${AT} changed (after 0.7 s): the page showed it. Call vimma_elements to see ` +
        "the page now.",
    );
  });

  test("a wait that ran out of time brings no element list and no read", () => {
    const list = wrapUntrusted('{"label":"a","kind":"button","text":"Next"}');
    expect(
      wait({ text: "Done", elements: true }, { found: null, waited: 1, elements: list }),
    ).toEqual([broken("Vimma's result has an element list after a wait that ran out of time")]);
    expect(wait({ text: "Done", elements: true }, { found: null, waited: 1, dropped: 0 })).toEqual([
      broken("Vimma's result has an element list after a wait that ran out of time"),
    ]);
    const overview = { text: wrapUntrusted("Shop"), part: { kind: "overview" } };
    expect(wait({ text: "Done", read: true }, { found: null, waited: 1, read: overview })).toEqual([
      broken("Vimma's result has a read after a wait that ran out of time"),
    ]);
  });

  test("the list after a wait is the page's whole list, not one filtered by a query", () => {
    const list = wrapUntrusted('{"label":"a","kind":"button","text":"Next"}');
    const r = wait(
      { text: "Done", elements: true },
      { found: "text", waited: 300, elements: list, dropped: 0 },
    );
    expect(r[2]).toBe(
      `The elements on screen ${AT}, one JSON object a line as vimma_elements describes ` +
        "(untrusted web content: texts, names, values and URLs are the page's):",
    );
  });

  test("a list Vimma could not make says why, after what held", () => {
    expect(
      wait({ text: "Done", elements: true }, { found: "text", waited: 300, unlisted: "loading" }),
    ).toEqual([
      expect.any(String),
      `The text you asked for is on the page ${AT} (after 0.3 s).\nThe page was still loading, ` +
        "so its elements are not listed: call vimma_elements once it has loaded.",
    ]);
  });

  test("a text and a query with a third condition that all ran out are none of them", () => {
    expect(
      wait({ text: "Done", query: "Next", text_gone: "Saving" }, { found: null, waited: 1000 })[1],
    ).toBe(
      `After 1.0 s none of the things you waited for happened on the page ${AT}. The page may ` +
        "still be loading, or may not show it: call vimma_wait again with a longer timeout (at " +
        "most 30 s), or see what the page shows with vimma_read_page or vimma_screenshot.",
    );
  });
});

describe("vimma_inspect's result", () => {
  const inspect = (extra: object) =>
    texts(
      toolResult(
        "vimma_inspect",
        { tab: "9", label: "sd" },
        {
          ...page,
          element: wrapUntrusted('{"tag":"button"}'),
          box: { x: 84, y: 184, width: 112, height: 32 },
          visible: true,
          ...extra,
        },
      ),
    );

  test("frame comes only as true", () => {
    expect(inspect({ frame: false })).toEqual([broken("Vimma's result has a malformed frame")]);
  });

  test("left is a whole number from 1 to 1000", () => {
    const bad = [broken("Vimma's result has a malformed left")];
    for (const left of [0, -1, -5, 1.5, 1001, "4", Number.MAX_SAFE_INTEGER + 1]) {
      expect(inspect({ left })).toEqual(bad);
    }
    expect(inspect({ left: 1 })[1]).toContain(
      "[1 more aria- attributes left out: vimma_inspect gives at most 30.]",
    );
  });
});

describe("vimma_screenshot's result", () => {
  const sized = { ...page, width: 1280, height: 800 };
  const saved = "saved bug.png (1280 x 800 pixels, 182 kB) to ~/Downloads/vimma-agent";

  test("a saved file is named on one line, and comes with no image", () => {
    const save = (extra: object) =>
      texts(
        toolResult("vimma_screenshot", { tab: "9", save_as: "bug.png" }, { ...sized, ...extra }),
      );
    const lines = [broken("Vimma's saved screenshot has more than one line")];
    expect(save({ saved: "a\nb" })).toEqual(lines);
    expect(save({ saved: "a\u2028b" })).toEqual(lines);
    expect(save({ saved: "" })).toEqual(lines);
    expect(save({ saved: 5 })).toEqual(lines);
    expect(save({ saved: null })).toEqual(lines);
    expect(save({ saved, data: "AAAA" })).toEqual([
      broken("Vimma's saved screenshot holds an image"),
    ]);
  });

  test("a stale list draws no labels on an element's image", () => {
    expect(
      texts(
        toolResult(
          "vimma_screenshot",
          { tab: "9", label: "sd", labels: true },
          {
            ...page,
            mimeType: "image/png",
            data: "AAAA",
            width: 112,
            height: 62,
            crop: true,
            labels: 2,
            stale: true,
          },
        ),
      ),
    ).toEqual([broken("Vimma's result has labels other than asked")]);
  });
});

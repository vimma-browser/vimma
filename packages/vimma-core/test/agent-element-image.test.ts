// docs/specs/agent-browser-parity-2.md behaviours 6 and 7, decisions 6 and 7 (security.md M135):
// a link or a button that shows no text of its own is named by its images, and carries `image`,
// the file name of its first image: the last path segment of an http or https address, without
// query and fragment, percent-decoded, at most 64 characters. A query matches it as it matches a
// text. The parent keeps only a string of that length, and the list writes it as page text.
import { describe, expect, test } from "vitest";
import { imageFileName, parseAgentElement } from "../src/agent/agent-element.ts";
import { AGENT_ELEMENTS, agentElementList, agentElementMatches } from "../src/agent/agent-act.ts";
import type { AgentElementInfo } from "../src/agent/agent-element.ts";

describe("the file name rule (behaviour 7, decision 7)", () => {
  test("only the last path segment, no query, no fragment, 64 characters", () => {
    expect(imageFileName("https://shop.example/img/products/oat-drink.jpg")).toBe("oat-drink.jpg");
    expect(imageFileName("https://cdn.example/a/b/logo.png?token=s3cret&w=40#top")).toBe(
      "logo.png",
    );
    expect(imageFileName("http://example.com/caf%C3%A9%20menu.webp")).toBe("café menu.webp");
    const long = `${"a".repeat(80)}.png`;
    expect([...(imageFileName(`https://example.com/${long}`) ?? "")]).toHaveLength(64);
    // Code points, not code units: a cut never splits a surrogate pair.
    const emoji = imageFileName(`https://example.com/${"%F0%9F%93%B7".repeat(70)}`) ?? "";
    expect(emoji).toBe("📷".repeat(64));
  });

  test("no file name for a data: or blob: address", () => {
    expect(imageFileName("data:image/png;base64,iVBORw0KGgo=")).toBeUndefined();
    expect(imageFileName("blob:https://example.com/5f1e-44")).toBeUndefined();
    expect(imageFileName("file:///home/user/photo.jpg")).toBeUndefined();
    expect(imageFileName("moz-extension://abc/icon.png")).toBeUndefined();
  });

  test("no file name for an address without one", () => {
    expect(imageFileName("https://example.com/")).toBeUndefined();
    expect(imageFileName("https://example.com/images/")).toBeUndefined();
    expect(imageFileName("")).toBeUndefined();
    expect(imageFileName("not an address")).toBeUndefined();
  });

  test("an escaped slash is kept as written, so that a name is never a path", () => {
    expect(imageFileName("https://example.com/a%2Fb.png")).toBe("a%2Fb.png");
    expect(imageFileName("https://example.com/a%5Cb.png")).toBe("a%5Cb.png");
  });

  test("a bad percent escape is kept as written", () => {
    expect(imageFileName("https://example.com/100%25-%E0%A4%A.png")).toBe("100%25-%E0%A4%A.png");
  });
});

describe("the parent's check (behaviour 7, M135)", () => {
  const link = { kind: "link", text: "Oat drink" };

  test("image is a string of at most 64 characters", () => {
    expect(parseAgentElement({ ...link, image: "oat.jpg" }, 0)).toEqual({
      ...link,
      image: "oat.jpg",
    });
    expect(parseAgentElement({ ...link, image: "a".repeat(64) }, 0)).not.toBeNull();
    expect(parseAgentElement({ ...link, image: "📷".repeat(64) }, 0)).not.toBeNull();
    expect(parseAgentElement({ ...link, image: "a".repeat(65) }, 0)).toBeNull();
    expect(parseAgentElement({ ...link, image: 1 }, 0)).toBeNull();
    expect(parseAgentElement({ ...link, image: ["a.png"] }, 0)).toBeNull();
  });

  test("an image is a file name, never a path", () => {
    expect(parseAgentElement({ ...link, image: "img/oat.jpg" }, 0)).toBeNull();
    expect(parseAgentElement({ ...link, image: "" }, 0)).toBeNull();
  });
});

describe("the list and its query (behaviour 7)", () => {
  const rect = { x: 0, y: 0, width: 10, height: 10 };
  const el = (label: string, info: AgentElementInfo) => ({
    label,
    target: { rect, kind: "click", info },
  });

  test("a line writes image after the caption, as page text", () => {
    const list = agentElementList(
      [
        el("a", { kind: "link", text: "Oat drink", image: "oat-drink.jpg" }),
        el("s", { kind: "button", text: "", image: "<x>\u2028.png" }),
      ],
      AGENT_ELEMENTS.bytes,
    );
    expect(list.text.split("\n")).toEqual([
      '{"label":"a","kind":"link","text":"Oat drink","image":"oat-drink.jpg"}',
      '{"label":"s","kind":"button","text":"","image":"\\u003cx> .png"}',
    ]);
  });

  // Review of M135: a name the child and the parent accept, which showing it (NFKC, invisible
  // characters dropped, white space collapsed) turns into nothing, a slash or more than 64
  // characters, is left off its line, so that vimma-ctl never refuses the whole list for it.
  test("a file name that showing empties, slashes or lengthens is left off its line", () => {
    for (const address of [
      "https://example.com/%20",
      "https://example.com/%E2%80%8B",
      "https://example.com/a%EF%BC%8Fb.png",
      `https://example.com/${"%EF%B7%BA".repeat(10)}`,
      `https://example.com/${"%C2%BD".repeat(63)}`,
    ]) {
      const image = imageFileName(address);
      expect(image, address).toBeDefined();
      const info = parseAgentElement({ kind: "link", text: "", image }, 0);
      expect(info, address).not.toBeNull();
      const [line] = agentElementList([el("a", info!)], AGENT_ELEMENTS.bytes).text.split("\n");
      const shown = JSON.parse(line!).image;
      if (shown !== undefined) {
        expect(shown, address).not.toBe("");
        expect(shown, address).not.toMatch(/[/\\]/);
        expect([...shown].length, address).toBeLessThanOrEqual(64);
      }
    }
    const [line] = agentElementList(
      [el("a", { kind: "link", text: "", image: "a\uFF0Fb.png" })],
      AGENT_ELEMENTS.bytes,
    ).text.split("\n");
    expect(JSON.parse(line!).image).toBeUndefined();
  });

  test("query_finds_a_link_by_its_image_file", () => {
    const info: AgentElementInfo = { kind: "link", text: "", image: "IMG_0412.jpg" };
    expect(agentElementMatches(info, { query: "img_0412" })).toBe(true);
    expect(agentElementMatches(info, { query: "IMG_0412.jpg" })).toBe(true);
    expect(agentElementMatches(info, { query: "img_0413" })).toBe(false);
  });
});

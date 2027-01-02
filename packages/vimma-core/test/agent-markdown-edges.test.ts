// Edges of the reply's Markdown that the weekly mutation run (#1693) found unpinned: white space
// around lines, cells and items, a table row's escaped closing pipe, fences and headings at
// their edges, the reply's last table cells, list items across blank and indented lines, code
// spans' spaces, and where emphasis opens and closes. docs/specs/builtin-agent.md Behaviour 13,
// security.md M42; the main suite is agent-markdown.test.ts.
import { describe, expect, test } from "vitest";
import {
  MAX_CELLS,
  MAX_ROWS,
  inlineText,
  parseMarkdown,
  type Block,
  type Inline,
} from "../src/agent/agent-markdown.ts";
import { LINEAR_GROWTH, budget, flat, growth } from "./budget.ts";

const text = (t: string): Inline => ({ type: "text", text: t });
const p = (...children: Inline[]): Block => ({ type: "p", children });
const br: Inline = { type: "br" };
const em = (...children: Inline[]): Inline => ({ type: "em", children });
const strong = (...children: Inline[]): Inline => ({ type: "strong", children });
type Table = Extract<Block, { type: "table" }>;
type List = Extract<Block, { type: "list" }>;

/** The only paragraph's parts. */
const inline = (md: string) => {
  const blocks = parseMarkdown(md);
  expect(blocks).toHaveLength(1);
  return (blocks[0] as Extract<Block, { type: "p" }>).children;
};
const table = (md: string) => parseMarkdown(md)[0] as Table;
const items = (md: string) =>
  (parseMarkdown(md)[0] as List).items.map((i) => ({ ...i, text: inlineText(i.children) }));

/** A table of `cols` columns and `rows` body rows. */
const tbl = (cols: number, rows: number) =>
  [
    `|${" h |".repeat(cols)}`,
    `|${"---|".repeat(cols)}`,
    ...Array.from({ length: rows }, () => `|${" c |".repeat(cols)}`),
  ].join("\n");

describe("the reply's Markdown, edges", () => {
  test("no text is an empty reply; white space around a line is not its text", () => {
    expect(parseMarkdown(undefined as never)).toEqual([]);
    expect(parseMarkdown("one\n   \ntwo")).toEqual([p(text("one")), p(text("two"))]);
    expect(parseMarkdown("  a\n  b")).toEqual([p(text("a"), br, text("b"))]);
  });

  test("a table row's closing pipe stays when escaped, goes after an escaped backslash", () => {
    const pipe = table("| a | b |\n|---|---|\n| x | y \\|\n  | 1 | 2 |  ");
    expect(pipe.rows.map((r) => r.map(inlineText))).toEqual([
      ["x", "y |"],
      ["1", "2"],
    ]);
    const slash = table("| a | b\\\\|\n|---|---|\n| x | y |");
    expect(slash.head.map(inlineText)).toEqual(["a", "b\\"]);
    // A backslash that ends a row without a closing pipe is the cell's own.
    expect(table("| a | b |\n|---|---|\n| x | y\\").rows.map((r) => r.map(inlineText))).toEqual([
      ["x", "y\\"],
    ]);
    // Every cell of the delimiter row is a delimiter; a table of no more columns than its head
    // says nothing was cut.
    expect(parseMarkdown("| a | b |\n| --- | x |").map((b) => b.type)).toEqual(["p"]);
    expect(table("| a | b |\n|---|---|\n| 1 | 2 |")).toMatchObject({ more: 0, cut: false });
    // A line of no pipe over a line of dashes is a paragraph and a rule.
    expect(parseMarkdown("abc\n---")).toEqual([p(text("abc")), { type: "hr" }]);
  });

  test("a fence's info and indent, and which fence closes it", () => {
    expect(parseMarkdown("``` js\nx\n```")).toEqual([{ type: "code", lang: "js", text: "x" }]);
    // A backtick fence's info holds no backtick; a tilde fence's may.
    expect(parseMarkdown("```a`b\ntext").map((b) => b.type)).toEqual(["p"]);
    expect(parseMarkdown("~~~js`x\ncode\n~~~")).toEqual([
      { type: "code", lang: "js`x", text: "code" },
    ]);
    // Backticks do not close a tilde fence.
    expect(parseMarkdown("~~~\ncode\n```\nmore\n~~~")).toEqual([
      { type: "code", lang: "", text: "code\n```\nmore" },
    ]);
    // The fence's indent goes from each line; a line indented less loses its indent at the start.
    expect(parseMarkdown("  ```\n    code\n x \n  ```")).toEqual([
      { type: "code", lang: "", text: "  code\nx " },
    ]);
  });

  test("a heading's closing hashes go after a space or a tab, white space after them too", () => {
    expect(parseMarkdown("# Title ##  \n# Tab\t##\n# ###")).toEqual([
      { type: "heading", level: 1, children: [text("Title")] },
      { type: "heading", level: 1, children: [text("Tab")] },
      { type: "heading", level: 1, children: [] },
    ]);
  });

  test("a quote line ends a paragraph, except four quotes deep, where it is text", () => {
    expect(parseMarkdown("para\n> quote")).toEqual([
      p(text("para")),
      { type: "quote", children: [p(text("quote"))] },
    ]);
    let deep: Block | undefined = parseMarkdown("> > > > para\n> > > > > x")[0];
    for (let i = 0; i < 4; i++) deep = (deep as Extract<Block, { type: "quote" }>).children[0];
    expect(deep).toEqual(p(text("para"), br, text("> x")));
  });

  test("the reply's last table cells: a table fits when twice its columns are left", () => {
    const fill = Array.from({ length: 12 }, () => tbl(2, MAX_ROWS));
    expect(12 * 2 * (MAX_ROWS + 1)).toBe(MAX_CELLS - 176);
    // 4 cells left: the head and one row of two columns.
    const four = parseMarkdown([...fill, tbl(2, 85), tbl(2, 1)].join("\n\n"));
    expect(four.at(-1)).toMatchObject({ type: "table", more: 0 });
    expect((four.at(-1) as Table).rows).toHaveLength(1);
    // 3 cells left: the table is its text.
    const three = parseMarkdown([...fill, tbl(3, 2), tbl(2, 81), tbl(2, 1)].join("\n\n"));
    expect(three.at(-2)?.type).toBe("table");
    expect(three.at(-1)).toEqual(
      p(text("| h | h |"), br, text("|---|---|"), br, text("| c | c |")),
    );
  });

  test("list items lose their white space, and blank lines keep an item open only before more", () => {
    expect(items("- a  ")).toEqual([expect.objectContaining({ text: "a" })]);
    // Blank lines at the reply's end or before a paragraph end the list.
    expect(items("- a\n\n")).toEqual([expect.objectContaining({ text: "a" })]);
    expect(parseMarkdown("- a\n\npara  x")).toEqual([
      { type: "list", items: [{ depth: 0, marker: "•", children: [text("a")] }] },
      p(text("para  x")),
    ]);
    // A line indented one space after a blank line is a paragraph; two spaces, the item's.
    expect(parseMarkdown("- a\n\n b").map((b) => b.type)).toEqual(["list", "p"]);
    expect(items("- a\n\n  b")[0]?.text).toBe("a\n\nb");
    expect(items("- a\n\n  ```")[0]?.text).toBe("a");
    // Without a blank line, an unindented line ends the list; an indented one continues it.
    expect(parseMarkdown("- a\nb  c").map((b) => b.type)).toEqual(["list", "p"]);
    expect(items("- a\n  b")[0]?.text).toBe("a\nb");
    // An indented line that starts another block ends the list, indented past three spaces too.
    expect(parseMarkdown("- a\n  # H").map((b) => b.type)).toEqual(["list", "heading"]);
    expect(parseMarkdown("- a\n     # x")).toEqual([
      { type: "list", items: [{ depth: 0, marker: "•", children: [text("a")] }] },
      p(text("# x")),
    ]);
    expect(parseMarkdown("- a\n  | x | y |\n  |---|---|").map((b) => b.type)).toEqual([
      "list",
      "table",
    ]);
  });

  test("an escape at the reply's end is text, and text around an escape is one part", () => {
    expect(inline("a\\")).toEqual([text("a\\")]);
    expect(inline("a\\*b `c`")).toEqual([text("a*b "), { type: "code", text: "c" }]);
  });

  test("code spans: sixteen backticks still open one, and one space is cut from each side", () => {
    const sixteen = "`".repeat(16);
    expect(inline(`${sixteen}x${sixteen}`)).toEqual([{ type: "code", text: "x" }]);
    expect(inline("``a")).toEqual([text("``a")]);
    expect(inline("`a\nb`")).toEqual([{ type: "code", text: "a b" }]);
    const code = (md: string) => (inline(md)[0] as { text: string }).text;
    expect(code("` a `")).toBe("a");
    expect(code("`ab `")).toBe("ab ");
    expect(code("` ab`")).toBe(" ab");
    expect(code("`   `")).toBe("   ");
  });

  test("emphasis opens and closes where GitHub's does, and four levels deep at most", () => {
    expect(inline("x*a*")).toEqual([text("x"), em(text("a"))]);
    expect(inline("x**b**")).toEqual([text("x"), strong(text("b"))]);
    expect(inline("_a_")).toEqual([em(text("a"))]);
    expect(inline("a_b_ c")).toEqual([text("a_b_ c")]);
    expect(inline("_a_b c_")).toEqual([em(text("a_b c"))]);
    expect(inline("*a*b")).toEqual([em(text("a")), text("b")]);
    expect(inline("*a** b")).toEqual([text("*a** b")]);
    expect(inline("****a***")).toEqual([text("****a***")]);
    // At four levels of emphasis, marks are text; in a link's text, the link counts as a level.
    const nest = (inner: string) => `*a __b ~~c _d ${inner} d_ c~~ b__ a*`;
    expect(inlineText(inline(nest("**x**")))).toBe("a b c d **x** d c b a");
    expect(JSON.stringify(inline(nest("**x**")))).toContain('"text":"d **x** d"');
    const link = inline(`[${nest("**x**")}](https://a.example/)`);
    expect(JSON.stringify(link)).toContain('"text":"c _d **x** d_ c"');
  });

  test("an image with no description is named by its URL", () => {
    expect(inlineText(inline("![](https://a.example/i.png)"))).toBe(
      "image (https://a.example/i.png)",
    );
  });
});

test("a list item with no text is an empty item", () => {
  expect(items("- a\n-")).toEqual([
    { depth: 0, marker: "•", children: [text("a")], text: "a" },
    { depth: 0, marker: "•", children: [], text: "" },
  ]);
});

test("a backtick run past the longest a code span takes leaves later marks alone", () => {
  // 512 backticks: a key built from the run's length would be the key of `~~`.
  const ticks = "`".repeat(512);
  expect(inline(`a ${ticks} ~~gone~~`)).toEqual([
    text(`a ${ticks} `),
    { type: "del", children: [text("gone")] },
  ]);
});

// An escaped backtick leaves a shorter run after it than the run a closing search saw there, so
// only the remembered failed search of that length keeps each such run from searching to the end.
test(
  "backtick runs after an escaped backtick parse in linear time, sixteen long too",
  () => {
    const sixteen = "`".repeat(16);
    const inputs = [
      (size: number) => "`` " + "\\``` ".repeat(size / 5),
      (size: number) => `${sixteen} ` + `\\\`${sixteen} `.repeat(size / 19),
    ];
    expect(inline(inputs[0]!(10))).toEqual([text("`` ``` ```")]);
    for (const make of inputs) {
      const g = growth((size) => {
        const md = flat(make(size));
        return () => parseMarkdown(md);
      }, 40_000);
      expect(g.smallest, `${make(19).slice(0, 19)}: ${g.ratios}`).toBeLessThan(LINEAR_GROWTH);
    }
  },
  budget(60_000),
);

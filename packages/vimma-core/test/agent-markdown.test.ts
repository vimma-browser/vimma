// docs/specs/builtin-agent.md Behaviour 13 (Since changed), security.md M42: the Markdown subset
// of an agent's reply, read into a tree of plain strings that the window draws as text.
import { describe, expect, test } from "vitest";
import {
  MAX_CELLS,
  MAX_COLUMNS,
  MAX_DEPTH,
  MAX_LIST_DEPTH,
  MAX_ROWS,
  inlineText,
  parseMarkdown,
  type Block,
  type Inline,
} from "../src/agent/agent-markdown.mjs";
import { chatText } from "../src/agent/agent-chat.mjs";
import { INSTRUMENTED, LINEAR_GROWTH, allocated, budget, flat, growth } from "./budget.ts";

const text = (t: string): Inline => ({ type: "text", text: t });
const p = (...children: Inline[]): Block => ({ type: "p", children });

/** Every string the window shows of a tree, so a test can say what never appears in it. */
function leaves(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(leaves);
  if (node && typeof node === "object") {
    return Object.entries(node).flatMap(([k, v]) =>
      typeof v === "string" ? (["text", "url", "alt", "marker"].includes(k) ? [v] : []) : leaves(v),
    );
  }
  return [];
}

/** Every node type in a tree. */
function types(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(types);
  if (node && typeof node === "object") {
    const own = "type" in node ? [String((node as { type: unknown }).type)] : [];
    return [...own, ...Object.values(node).flatMap(types)];
  }
  return [];
}

describe("the reply's Markdown", () => {
  test("paragraphs keep their line breaks; a blank line starts the next", () => {
    expect(parseMarkdown("one\ntwo\n\nthree")).toEqual([
      p(text("one"), { type: "br" }, text("two")),
      p(text("three")),
    ]);
  });

  test("bold, italic, struck and inline code", () => {
    expect(parseMarkdown("a **b** *c* _d_ ~~e~~ `f` ***g***")).toEqual([
      p(
        text("a "),
        { type: "strong", children: [text("b")] },
        text(" "),
        { type: "em", children: [text("c")] },
        text(" "),
        { type: "em", children: [text("d")] },
        text(" "),
        { type: "del", children: [text("e")] },
        text(" "),
        { type: "code", text: "f" },
        text(" "),
        { type: "strong", children: [{ type: "em", children: [text("g")] }] },
      ),
    ]);
  });

  test("marks that do not open or close stay as they were written", () => {
    const plain = [
      "snake_case_name and 2 * 3 * 4",
      "** not bold**",
      "an unclosed **bold",
      "a lone ` tick",
      "a ~single~ tilde",
    ];
    for (const line of plain) {
      expect(inlineText((parseMarkdown(line)[0] as { children: Inline[] }).children)).toBe(line);
      expect(types(parseMarkdown(line))).toEqual(["p", "text"]);
    }
  });

  test("a backslash escapes a mark", () => {
    expect(parseMarkdown("\\*not em\\* \\`x\\`")).toEqual([p(text("*not em* `x`"))]);
  });

  test("code spans keep what is inside them as text, marks included", () => {
    expect(parseMarkdown("`**x** <b>` and `` a ` b ``")).toEqual([
      p({ type: "code", text: "**x** <b>" }, text(" and "), { type: "code", text: "a ` b" }),
    ]);
  });

  test("headings, rules and block quotes", () => {
    expect(parseMarkdown("# Title #\n### Sub\n---\n> quoted **x**\n> more")).toEqual([
      { type: "heading", level: 1, children: [text("Title")] },
      { type: "heading", level: 3, children: [text("Sub")] },
      { type: "hr" },
      {
        type: "quote",
        children: [
          p(
            text("quoted "),
            { type: "strong", children: [text("x")] },
            { type: "br" },
            text("more"),
          ),
        ],
      },
    ]);
  });

  test("a fenced code block keeps its lines and its marks as text", () => {
    expect(parseMarkdown("```js\nconst a = **1**;\n  <b>\n```\nafter")).toEqual([
      { type: "code", lang: "js", text: "const a = **1**;\n  <b>" },
      p(text("after")),
    ]);
  });

  test("an unclosed fence runs to the reply's end", () => {
    expect(parseMarkdown("before\n~~~\n# not a heading\n| a | b |")).toEqual([
      p(text("before")),
      { type: "code", lang: "", text: "# not a heading\n| a | b |" },
    ]);
  });

  test("bullet and numbered lists, nested by indentation, with numbers as written", () => {
    const md = "- one\n- two **b**\n  - inner\n    more of inner\n- three\n\n3. c\n4) d";
    const [bullets, numbers] = parseMarkdown(md) as [
      Extract<Block, { type: "list" }>,
      Extract<Block, { type: "list" }>,
    ];
    expect(bullets.items.map((i) => [i.depth, i.marker, inlineText(i.children)])).toEqual([
      [0, "•", "one"],
      [0, "•", "two b"],
      [1, "•", "inner\nmore of inner"],
      [0, "•", "three"],
      [0, "3.", "c"],
      [0, "4)", "d"],
    ]);
    expect(numbers).toBeUndefined();
  });

  test("a list after a paragraph line starts without a blank line", () => {
    expect(types(parseMarkdown("Steps:\n1. a\n2. b\nAfter."))).toEqual([
      "p",
      "text",
      "list",
      "text",
      "text",
      "p",
      "text",
    ]);
  });

  test("a table right after a paragraph line, as models write them", () => {
    const md =
      "returned **201 Created**:\n| Field | Value |\n|---|--:|\n| `id` | 101 |\n" +
      "| `title` | Hello |\n**The post isn't saved:** it echoes.";
    const [lead, table, after] = parseMarkdown(md) as [
      Block,
      Extract<Block, { type: "table" }>,
      Block,
    ];
    expect(lead).toEqual(
      p(text("returned "), { type: "strong", children: [text("201 Created")] }, text(":")),
    );
    expect(table.type).toBe("table");
    expect(table.align).toEqual([null, "right"]);
    expect(table.head.map(inlineText)).toEqual(["Field", "Value"]);
    expect(table.rows.map((r) => r.map(inlineText))).toEqual([
      ["id", "101"],
      ["title", "Hello"],
    ]);
    expect(table.rows[0]?.[0]).toEqual([{ type: "code", text: "id" }]);
    expect(table.more).toBe(0);
    expect(after?.type).toBe("p");
  });

  test("table rows are padded or cut to the header's columns; an escaped pipe stays", () => {
    const [table] = parseMarkdown("a | b | c\n:-|:-:|-\n| 1\n1 | 2 \\| 3 | 4 | 5") as [
      Extract<Block, { type: "table" }>,
    ];
    expect(table.align).toEqual(["left", "center", null]);
    expect(table.rows.map((r) => r.map(inlineText))).toEqual([
      ["1", "", ""],
      ["1", "2 | 3", "4"],
    ]);
  });

  test("a row ending in an escaped backslash still ends at its pipe", () => {
    const [table] = parseMarkdown("| a | b |\n|---|---|\n| x | y\\\\|") as [
      Extract<Block, { type: "table" }>,
    ];
    expect(table.rows.map((r) => r.map(inlineText))).toEqual([["x", "y\\"]]);
  });

  test("a heading's closing hashes go; a hash inside a word stays", () => {
    expect(parseMarkdown("# Title ##\n## C#\n#\n# a # b")).toEqual([
      { type: "heading", level: 1, children: [text("Title")] },
      { type: "heading", level: 2, children: [text("C#")] },
      { type: "heading", level: 1, children: [] },
      { type: "heading", level: 1, children: [text("a # b")] },
    ]);
  });

  test("a delimiter row of another width is no table", () => {
    expect(types(parseMarkdown("| a | b |\n|---|"))).toEqual(["p", "text", "br", "text"]);
  });
});

describe("hostile replies (security.md M42)", () => {
  test("HTML stays the characters it was written as", () => {
    const md = '<img src="https://x.example/?leak"> <script>alert(1)</script> <a href=x>y</a>';
    const tree = parseMarkdown(md);
    expect(types(tree)).toEqual(["p", "text"]);
    expect(leaves(tree).join("")).toBe(md);
  });

  test("a link keeps its URL as text, a javascript: one included; an image is never one", () => {
    const tree = parseMarkdown(
      "[click](javascript:alert(1)) [docs](https://e.example/a) ![x](https://e.example/leak?d=1) " +
        "<https://e.example/b>",
    );
    expect(tree).toEqual([
      p(
        text("[click](javascript:alert(1)) "),
        { type: "link", children: [text("docs")], url: "https://e.example/a" },
        text(" "),
        { type: "image", alt: "x", url: "https://e.example/leak?d=1" },
        text(" "),
        {
          type: "link",
          children: [text("https://e.example/b")],
          url: "https://e.example/b",
        },
      ),
    ]);
    const [para] = tree as [Extract<Block, { type: "p" }>];
    expect(inlineText(para.children)).toBe(
      "[click](javascript:alert(1)) docs (https://e.example/a) " +
        "image: x (https://e.example/leak?d=1) https://e.example/b",
    );
    const js = parseMarkdown("[click](javascript:void0)") as [Extract<Block, { type: "p" }>];
    expect(inlineText(js[0].children)).toBe("click (javascript:void0)");
  });

  test("a link's text is never itself a link or an image", () => {
    const tree = parseMarkdown("[![a](https://e.example/i)](https://e.example/l)");
    expect(types(tree).filter((t) => t === "link" || t === "image")).toEqual(["image"]);
  });

  test("bidi controls and C0/C1 controls are gone before the parse, as for any reply", () => {
    const tree = parseMarkdown(chatText("**a‮b** `c⁦d` | x\u0007 |\n|---|\n| ‏y |"));
    for (const leaf of leaves(tree)) {
      // eslint-disable-next-line no-control-regex -- the control characters are what it checks for
      expect(leaf).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/);
    }
  });

  test("a huge table keeps MAX_ROWS rows and MAX_COLUMNS columns and says what it left out", () => {
    const head = `|${Array.from({ length: 100 }, (_, i) => ` h${i} `).join("|")}|`;
    const delim = `|${"---|".repeat(100)}`;
    const rows = Array.from({ length: 5000 }, (_, r) => `|${" x |".repeat(100)} ${r}`);
    const [table] = parseMarkdown([head, delim, ...rows].join("\n")) as [
      Extract<Block, { type: "table" }>,
    ];
    expect(table.head).toHaveLength(MAX_COLUMNS);
    expect(table.align).toHaveLength(MAX_COLUMNS);
    expect(table.rows).toHaveLength(MAX_ROWS);
    expect(table.rows.every((r) => r.length === MAX_COLUMNS)).toBe(true);
    expect(table.more).toBe(5000 - MAX_ROWS);
    expect(table.cut).toBe(true);
  });

  test("a list indented a thousand levels deep is drawn at most MAX_LIST_DEPTH deep", () => {
    const md = Array.from({ length: 1000 }, (_, i) => `${" ".repeat(i * 2)}- level ${i}`).join(
      "\n",
    );
    const [list] = parseMarkdown(md) as [Extract<Block, { type: "list" }>];
    expect(list.items).toHaveLength(1000);
    expect(Math.max(...list.items.map((i) => i.depth))).toBe(MAX_LIST_DEPTH);
  });

  test("quotes and emphasis nested past MAX_DEPTH are read as text, without deep recursion", () => {
    const quotes = parseMarkdown(`${">".repeat(10_000)} deep`);
    const depth = (b: Block | undefined): number =>
      b?.type === "quote" ? 1 + depth(b.children[0]) : 0;
    expect(depth(quotes[0])).toBe(MAX_DEPTH);
    const em = parseMarkdown(`${"*a ".repeat(5000)}x${" a*".repeat(5000)}`);
    expect(types(em).filter((t) => t === "em").length).toBeLessThanOrEqual(MAX_DEPTH);
  });

  // Marks that open and never close, so that every opener would search to the reply's end, and
  // backtick runs of every length, each a kind of its own. The output stays one text node: a
  // reply of matched marks builds a tree as large as itself, whose collection, not the parse,
  // then leads the time.
  const units = ["**a ", "_a ", "~~a ", "*a ", "[a](", "<http", "![a]"];
  const ticks = (size: number) => {
    let md = "";
    for (let n = 1; md.length < size; n++) md += `a${"`".repeat(n)}`;
    return md;
  };
  test(
    "unmatched marks parse in linear time, up to 3,200,000 characters",
    () => {
      const inputs = [...units.map((u) => (size: number) => u.repeat(size / u.length)), ticks];
      for (const make of inputs) {
        const g = growth((size) => {
          const md = flat(make(size));
          return () => parseMarkdown(md);
        }, 3_200_000);
        expect(g.smallest, `${make(8).slice(0, 8)}: ${g.ratios}`).toBeLessThan(LINEAR_GROWTH);
      }
    },
    budget(120_000),
  );
  // Inputs that made one search or one regex scan to the reply's end for every mark: a single
  // `](` at the end kept every earlier `[` searching, and a heading's trailing spaces backtracked.
  test(
    "marks closed only at the reply's end, and a heading's trailing spaces, parse in linear time",
    () => {
      const inputs = [
        (size: number) => `${"[a]".repeat(size / 3)}(x)`,
        (size: number) => `${"[]]]]]]]".repeat(size / 8)}](x)`,
        (size: number) => `# a${" ".repeat(size)}b`,
        (size: number) => `# a${" \t".repeat(size / 2)}#`,
        (size: number) => `\`\`\`${" a".repeat(size / 2)}\``,
      ];
      for (const make of inputs) {
        const g = growth((size) => {
          const md = flat(make(size));
          return () => parseMarkdown(md);
        }, 400_000);
        expect(g.smallest, `${make(8).slice(0, 8)}: ${g.ratios}`).toBeLessThan(LINEAR_GROWTH);
      }
    },
    budget(120_000),
  );
  // A reply of marks that stay text builds no tree, so its parse has nothing to allocate: garbage
  // made per mark (a match object, a key string, a regex literal) was 5 to 40 MB for 400,000
  // characters. It overflowed V8's young generation in the large runs of the tests above alone,
  // which then paid page faults for its growth that the small runs never took (#1844, budget.ts).
  // Stryker's instrumentation calls a coverage counter at every statement, whose allocations are
  // not the parser's, so the test is left out under Stryker.
  test(
    "a reply of marks that stay text parses without garbage per mark",
    { skip: INSTRUMENTED },
    () => {
      const inputs = [
        ...units.map((u) => u.repeat(400_000 / u.length)),
        ticks(400_000),
        `${"[a]".repeat(400_000 / 3)}(x)`,
        `${"[]]]]]]]".repeat(400_000 / 8)}](x)`,
      ].map(flat);
      const over = inputs.flatMap((md) => {
        parseMarkdown(md);
        const bytes = allocated(() => parseMarkdown(md));
        return bytes < md.length ? [] : [`${md.slice(0, 8)}: ${bytes} bytes`];
      });
      expect(over).toEqual([]);
    },
  );

  test("a reply of many full tables draws at most MAX_CELLS cells; the rest stays text", () => {
    const head = `|${" h |".repeat(MAX_COLUMNS)}`;
    const delim = `|${"---|".repeat(MAX_COLUMNS)}`;
    const table = [head, delim, ...Array.from({ length: MAX_ROWS }, () => "|")].join("\n");
    const tree = parseMarkdown(Array.from({ length: 50 }, () => table).join("\n\n"));
    const cells = tree
      .filter((b): b is Extract<Block, { type: "table" }> => b.type === "table")
      .reduce((n, t) => n + t.head.length * (t.rows.length + 1), 0);
    expect(cells).toBeLessThanOrEqual(MAX_CELLS);
    expect(tree.some((b) => b.type === "p")).toBe(true);
  });
});

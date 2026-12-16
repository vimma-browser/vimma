import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Script, createContext, runInContext } from "node:vm";
import * as espree from "espree";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chromeClosePrompts,
  chromeWatchErrors,
  contentFocusField,
  jsonLiteral,
  probe,
} from "../probes.ts";

// probe() builds source text for the browser to evaluate, with the argument embedded as a
// literal. The literal must decode to the same value and carry no character that could end the
// surrounding code early when it is embedded elsewhere (CodeQL js/bad-code-sanitization).
describe("probe source", () => {
  const nasty = { s: "</script><!--     `${x}` \\ \" ' /", n: [1, null, true] };

  it("embeds the argument as a literal that decodes to the same value", () => {
    expect(JSON.parse(jsonLiteral(nasty))).toEqual(nasty);
  });

  it("escapes <, >, / and the line separators in the literal", () => {
    const lit = jsonLiteral(nasty);
    for (const ch of ["<", ">", "/", " ", " "]) expect(lit).not.toContain(ch);
  });

  it("uses that literal in the probe source", () => {
    const src = probe((a: unknown) => a, nasty);
    expect(src).toContain(jsonLiteral(nasty));
    expect(src).not.toContain("</script>");
  });
});

// contentFocusField runs in the page; these stand in for the few DOM calls it makes.
describe("contentFocusField", () => {
  /** A fake element that takes the focus unless `refuses`. */
  const field = (tag: string, attrs: Record<string, string>, refuses: boolean = false) => ({
    tagName: tag.toUpperCase(),
    id: attrs.id ?? "",
    getAttribute: (n: string) => attrs[n] ?? null,
    getBoundingClientRect: () => ({ left: 10, top: 40, width: 100, height: 20 }),
    focus() {
      if (!refuses) doc.activeElement = this;
    },
  });
  const doc: { activeElement: unknown; querySelectorAll: (s: string) => unknown[] } = {
    activeElement: null,
    querySelectorAll: () => [],
  };
  /** @param lists what each selector list the probe asks for matches, in turn */
  const page = (...lists: unknown[][]) => {
    let call = 0;
    doc.activeElement = null;
    doc.querySelectorAll = () => lists[call++] ?? [];
    vi.stubGlobal("document", doc);
    vi.stubGlobal("getComputedStyle", () => ({ visibility: "visible", display: "block" }));
  };
  afterEach(() => vi.unstubAllGlobals());

  it("skips a visible input that refuses the focus (regex101's hidden select input)", () => {
    page([field("input", { id: "base-ui-hidden-input" }, true), field("input", { name: "q" })]);
    expect(contentFocusField({ selector: null })).toEqual({
      found: true,
      desc: "input[name=q]",
      focused: true,
      at: { x: 60, y: 50 },
    });
  });

  it("falls back to a code editor's text box when no input takes the focus", () => {
    page([field("input", { id: "hidden" }, true)], [field("div", { id: "editor" })]);
    expect(contentFocusField({ selector: null })).toEqual({
      found: true,
      desc: "div#editor",
      focused: true,
      at: { x: 60, y: 50 },
    });
  });

  it("reports the first field it found when none takes the focus", () => {
    page([field("input", { id: "hidden" }, true)], []);
    expect(contentFocusField({ selector: null })).toEqual({
      found: true,
      desc: "input#hidden",
      focused: false,
      at: null,
    });
  });
});

// chromeWatchErrors runs in the browser window; these stand in for the console service it
// listens to. An error counts when our code is on its stack, as a hint's click() is.
describe("chromeWatchErrors", () => {
  class ScriptError {
    flags = 0;
    errorMessage: string;
    sourceName: string;
    stack: string;
    lineNumber: number;
    constructor(errorMessage: string, sourceName: string, stack: string, lineNumber: number) {
      this.errorMessage = errorMessage;
      this.sourceName = sourceName;
      this.stack = stack;
      this.lineNumber = lineNumber;
    }
  }
  const OURS = "click@chrome://browser/content/vimma/hints/HintsChild.sys.mjs:10:5";
  const PIP = "moz-src:///toolkit/actors/PictureInPictureChild.sys.mjs";
  /** The errors chromeWatchErrors keeps for these messages. */
  const kept = (...messages: ScriptError[]) => {
    const win: Record<string, any> = {};
    let listener: { observe(m: unknown): void } | null = null;
    vi.stubGlobal("window", win);
    vi.stubGlobal("Ci", {
      nsIScriptError: Object.assign(ScriptError, { warningFlag: 1, infoFlag: 8 }),
    });
    vi.stubGlobal("Services", {
      console: { registerListener: (l: typeof listener) => (listener = l) },
      obs: { addObserver: () => {} },
    });
    chromeWatchErrors();
    for (const m of messages) listener!.observe(m);
    return win.__vimmaSiteCompat.errors as string[];
  };
  afterEach(() => vi.unstubAllGlobals());

  // #1245: upstream Firefox's PiP toggle reads a null shadowRoot on a click with detail 0.
  it("ignores PictureInPictureChild's null shadowRoot error (#1245)", () => {
    const msg = 'TypeError: can\'t access property "getElementById", shadowRoot is null';
    expect(kept(new ScriptError(msg, PIP, OURS, 1627))).toEqual([]);
  });

  it("still reports another PictureInPictureChild error", () => {
    const msg = "TypeError: video is undefined";
    expect(kept(new ScriptError(msg, PIP, OURS, 1627))).toEqual([
      `${msg} (${PIP}:1627, via chrome://browser/content/vimma/hints/HintsChild.sys.mjs:10:5)`,
    ]);
  });

  it("still reports the null shadowRoot error from another source", () => {
    const msg = 'TypeError: can\'t access property "getElementById", shadowRoot is null';
    const src = "chrome://browser/content/vimma/hints/HintsChild.sys.mjs";
    expect(kept(new ScriptError(msg, src, OURS, 3))).toEqual([`${msg} (${src}:3)`]);
  });
});

// chromeClosePrompts runs in the browser window; these stand in for Firefox's doorhanger panel
// (PopupNotifications). A permission prompt the page raised takes Vimma's `y` and `n`
// (docs/specs/toolbar-toggle.md decision 11a), so the run closes it, unanswered, before a key
// check (docs/specs/site-compat.md decision 2).
describe("chromeClosePrompts", () => {
  /** A <popupnotification> with Firefox's message element. */
  const prompt = (popupid: string, message: string, hidden = false) => ({
    localName: "popupnotification",
    hidden,
    notification: { options: { persistent: true } },
    getAttribute: (n: string) => (n === "popupid" ? popupid : null),
    querySelector: (s: string) =>
      s === ".popup-notification-description" ? { textContent: `  ${message}\n ` } : null,
  });
  /** The panel in `state` with `children`, and the calls to close it. */
  const panelWith = (state: string, children: unknown[]) => {
    const panel = { state, children, hidden: 0, hidePopup: () => panel.hidden++ };
    vi.stubGlobal("document", {
      getElementById: (id: string) => (id === "notification-popup" ? panel : null),
    });
    return panel;
  };
  afterEach(() => vi.unstubAllGlobals());

  it("closes an open prompt unanswered and names it", () => {
    const local = prompt("loopback-network", "github.com wants to access other apps");
    const panel = panelWith("open", [local, prompt("geolocation", "hidden one", true)]);
    expect(chromeClosePrompts()).toEqual([
      { id: "loopback-network", text: "github.com wants to access other apps" },
    ]);
    expect(panel.hidden).toBe(1);
    // As Firefox's own dismissal does (PopupNotifications._dismiss), so it does not come back.
    expect(local.notification.options.persistent).toBe(false);
  });

  it("does nothing while no prompt is open", () => {
    const panel = panelWith("closed", [prompt("geolocation", "Allow x to access your location?")]);
    expect(chromeClosePrompts()).toEqual([]);
    expect(panel.hidden).toBe(0);
  });
});

// probes.ts is TypeScript (ADR-025), and probe() sends a function's source text to the browser,
// which cannot read type syntax. Node erases the types before it loads the module, so the text
// is the erased program: checked here in a child Node, as `npm run sites` loads the module, since
// Vitest compiles the file its own way.
describe("probe source sent from Node", () => {
  const PROBES = fileURLToPath(new URL("../probes.ts", import.meta.url));
  const sources: Record<string, string> = JSON.parse(
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(new URL("../probes.ts", import.meta.url).href)});
        const out = {};
        for (const [name, fn] of Object.entries(m))
          if (/^(content|chrome)/.test(name)) out[name] = m.probe(fn, { selector: null });
        process.stdout.write(JSON.stringify(out));`,
      ],
      { encoding: "utf8" },
    ),
  );

  it("has every content and chrome probe", () => {
    const declared = [
      ...readFileSync(PROBES, "utf8").matchAll(/^export function ((?:content|chrome)\w*)/gm),
    ];
    expect(Object.keys(sources).sort()).toEqual(declared.map((m) => m[1]).sort());
    expect(Object.keys(sources).length).toBeGreaterThan(20);
  });

  it("is plain JavaScript: each probe's text compiles, though the module has types", () => {
    for (const [name, src] of Object.entries(sources)) {
      expect(() => new Script(src, { filename: name }), name).not.toThrow();
    }
    // The checker has teeth: the same function as written in probes.ts does not compile.
    const written = /^export function contentScrollSnapshot\(\) \{\n[^]*?^\}$/m.exec(
      readFileSync(PROBES, "utf8"),
    )?.[0];
    expect(written).toMatch(/: Array</);
    expect(() => new Script(`(${(written as string).replace(/^export /, "")})`)).toThrow(
      SyntaxError,
    );
  });

  // The browser has none of this module's names, so a probe that read one would throw there and
  // nowhere in Node. An identifier that names a module-level declaration, other than the probe's
  // own name and a property after `.`, is such a read.
  it("reads nothing from the module's scope: no probe names a module-level declaration", () => {
    const module = [
      ...readFileSync(PROBES, "utf8").matchAll(
        /^(?:export )?(?:async )?(?:function\*? |const |let |var |class )([\w$]+)/gm,
      ),
    ].map((m) => m[1]);
    expect(module).toContain("LITERAL_ESCAPES");
    expect(module).toContain("jsonLiteral");
    for (const [name, src] of Object.entries(sources)) {
      const tokens = espree.tokenize(src, { ecmaVersion: "latest" });
      const reads = tokens.filter(
        (t, i) =>
          t.type === "Identifier" &&
          module.includes(t.value) &&
          t.value !== name &&
          tokens[i - 1]?.value !== "." &&
          tokens[i - 1]?.value !== "?.",
      );
      expect(
        reads.map((t) => t.value),
        name,
      ).toEqual([]);
    }
  });

  it("still evaluates: the sent contentFocusField finds the field outside Node's module", () => {
    let focused: unknown = null;
    const input = {
      tagName: "INPUT",
      id: "",
      getAttribute: (n: string) => (n === "name" ? "q" : null),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 20 }),
      focus() {
        focused = this;
      },
    };
    const page = createContext({
      document: {
        get activeElement() {
          return focused;
        },
        querySelectorAll: () => [input],
      },
      getComputedStyle: () => ({ visibility: "visible", display: "block" }),
    });
    expect(JSON.parse(runInContext(sources.contentFocusField as string, page))).toEqual({
      found: true,
      desc: "input[name=q]",
      focused: true,
      at: { x: 50, y: 10 },
    });
  });
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// about:vimma-guide's page script (spec: docs/specs/agent-help.md, behaviours 5 and 7, decision
// 15): the section the address's fragment names, with its subsections, the titles above it and
// the sections before and after, or, without a fragment, the contents. It runs with the system
// principal (about-pages.sys.mjs), so the guide's text is drawn from core's Markdown tree
// (agent-markdown.ts, the chat window's parser) with text nodes and a fixed set of elements: no
// markup in the guide becomes markup here. Each link's address is built here from core's
// linkTarget: a section of the build's documents is a fragment of this page, another file of the
// repository its page on GitHub at the build's release tag, and a web address stays itself; any
// other link is drawn as its text. The page loads nothing itself: the documents come with the
// build (services/GuideDocs.sys.mjs).

import type { Block, Inline } from "../core/agent-markdown.mjs";
import type { GuideSection } from "../core/guide-index.mjs";
import type { Guide } from "../services/GuideDocs.sys.mjs";

const { GuideDocs } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/GuideDocs.sys.mjs",
);
const { imageText, parseMarkdown } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-markdown.mjs",
);
const { sectionBody } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/guide-index.mjs",
);
const { docsRef, linkTarget, neighbours, sectionByHash, sectionHash, sectionPath, subsections } =
  ChromeUtils.importESModule("chrome://browser/content/vimma/core/guide-page.mjs");
const { ThemeHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ui/theme-host.mjs",
);
const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");

ThemeHost.attachDocument(document);

/** The build's release tag, where a file the build does not carry is read on GitHub. */
const ref: string = docsRef(AppConstants.MOZ_APP_VERSION_DISPLAY);

function el(tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

/** A link to a section of this page. */
const sectionLink = (s: GuideSection, ...label: (Node | string)[]) =>
  el("a", { href: `#${sectionHash(s)}` }, ...(label.length ? label : [s.title]));

/** Inline parts as nodes; `from` is the document whose links they are. */
function inline(guide: Guide, from: string, parts: readonly Inline[]): Node[] {
  return parts.map((p): Node => {
    switch (p.type) {
      case "text":
        return document.createTextNode(p.text);
      case "br":
        return el("br");
      case "code":
        return el("code", {}, p.text);
      case "image":
        return el("span", { class: "muted" }, imageText(p.alt, p.url));
      case "link": {
        const label = inline(guide, from, p.children);
        const target = linkTarget(guide.index, from, p.url, ref);
        if (!target) return el("span", {}, ...label);
        if (target.kind === "section") return sectionLink(target.section, ...label);
        return el("a", { href: target.url }, ...label);
      }
      default:
        return el(
          p.type === "strong" ? "strong" : p.type === "em" ? "em" : "del",
          {},
          ...inline(guide, from, p.children),
        );
    }
  });
}

/** A table, in a box of its own that scrolls sideways when its columns do not fit. */
function table(guide: Guide, from: string, b: Extract<Block, { type: "table" }>): Node[] {
  const row = (tag: "th" | "td", cells: readonly Inline[][]) =>
    el(
      "tr",
      {},
      ...cells.map((cell, i) => {
        const align = b.align[i];
        return el(
          tag,
          align ? { style: `text-align: ${align}` } : {},
          ...inline(guide, from, cell),
        );
      }),
    );
  const out: Node[] = [
    el(
      "div",
      { class: "guide-table" },
      el(
        "table",
        {},
        el("thead", {}, row("th", b.head)),
        el("tbody", {}, ...b.rows.map((r) => row("td", r))),
      ),
    ),
  ];
  if (b.more || b.cut) {
    const left = [
      ...(b.more ? [`${b.more} more row${b.more === 1 ? "" : "s"}`] : []),
      ...(b.cut ? ["more columns"] : []),
    ].join(" and ");
    out.push(el("p", { class: "muted" }, `${left} not shown`));
  }
  return out;
}

function blocks(guide: Guide, from: string, list: readonly Block[]): Node[] {
  return list.flatMap((b): Node[] => {
    switch (b.type) {
      case "p":
        return [el("p", {}, ...inline(guide, from, b.children))];
      case "heading":
        // A heading inside a section's text is not one of the index's: drawn as a line of bold.
        return [el("p", {}, el("strong", {}, ...inline(guide, from, b.children)))];
      case "code":
        return [el("pre", { class: "guide-code" }, b.text)];
      case "hr":
        return [el("hr")];
      case "quote":
        return [el("blockquote", {}, ...blocks(guide, from, b.children))];
      case "list":
        return [
          el(
            "div",
            { class: "guide-list" },
            ...b.items.map((item) =>
              el(
                "div",
                { class: "guide-item", style: `margin-inline-start: ${item.depth * 1.5}rem` },
                el("span", { class: "guide-marker" }, item.marker),
                el("span", {}, ...inline(guide, from, item.children)),
              ),
            ),
          ),
        ];
      default:
        return table(guide, from, b);
    }
  });
}

/** A section's own text as nodes. */
function body(guide: Guide, s: GuideSection): Node[] {
  const text = sectionBody(guide.lines.get(s.file) ?? [], s);
  return blocks(guide, s.file, parseMarkdown(text) as Block[]);
}

/** A heading of the drawn section: h2 for the section itself, one level deeper for each below. */
const headingTag = (s: GuideSection, top: GuideSection) =>
  `h${Math.min(6, 2 + s.level - top.level)}`;

/**
 * Section `s` with its subsections (decision 15). A document's own title (its level-1 heading)
 * is drawn with its text and the links to its subsections, not with the whole document, which
 * is the size decision 15 keeps the page from drawing.
 */
function sectionView(guide: Guide, s: GuideSection): Node[] {
  const index = guide.index;
  const path = sectionPath(index, s);
  const trail = el("nav", { class: "guide-path", "aria-label": "Where this section is" });
  trail.append(el("a", { href: "#" }, "Contents"));
  for (const p of path) trail.append(" › ", sectionLink(p));
  const out: Node[] = [trail];
  const under = subsections(index, s);
  if (s.level === 1) {
    out.push(el("h2", {}, s.title), ...body(guide, s));
    const next = under.filter((t) => t.level === 2);
    out.push(
      el("ul", { class: "guide-contents" }, ...next.map((t) => el("li", {}, sectionLink(t)))),
    );
  } else {
    for (const t of under) {
      const title = t === s ? t.title : sectionLink(t);
      out.push(el(headingTag(t, s), { "data-section": sectionHash(t) }, title), ...body(guide, t));
    }
  }
  const { before, after } = neighbours(index, s);
  const turn = el("nav", { class: "guide-turn", "aria-label": "The sections around this one" });
  turn.append(
    before ? el("span", {}, "Before: ", sectionLink(before)) : el("span"),
    after ? el("span", {}, "Next: ", sectionLink(after)) : el("span"),
  );
  out.push(turn);
  return out;
}

/** Every heading of the documents as a link, indented by its level (behaviour 5). */
function contentsView(guide: Guide, missing: string): Node[] {
  const out: Node[] = [];
  if (missing) out.push(el("p", { class: "error" }, `No section of the guide is at #${missing}.`));
  let list: HTMLElement | null = null;
  for (const s of guide.index.sections) {
    if (s.level === 1) {
      out.push(el("h2", {}, sectionLink(s)));
      list = el("ul", { class: "guide-contents" });
      out.push(list);
      continue;
    }
    list?.append(
      el("li", { style: `margin-inline-start: ${(s.level - 2) * 1.5}rem` }, sectionLink(s)),
    );
  }
  return out;
}

/** The fragment as text, or as it is when its escapes are malformed. */
function fragment(): string {
  const raw = location.hash.slice(1);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function render(): Promise<void> {
  const root = document.documentElement;
  delete root.dataset.ready;
  const guide = (await GuideDocs.load()) as Guide;
  const hash = fragment();
  const section = sectionByHash(guide.index, hash);
  const main = document.querySelector("main") as HTMLElement;
  main.replaceChildren(...(section ? sectionView(guide, section) : contentsView(guide, hash)));
  document.title = section ? `${section.title} · Vimma guide` : "Vimma guide";
  root.dataset.section = section ? sectionHash(section) : "";
  window.scrollTo(0, 0);
}

function draw(): void {
  render()
    .catch((e) => {
      console.error("vimma: about:vimma-guide failed", e);
      const main = document.querySelector("main") as HTMLElement;
      main.replaceChildren(el("p", { class: "error" }, "This build's guide could not be read."));
    })
    .finally(() => {
      document.documentElement.dataset.ready = "true";
    });
}

// A link to another section changes only the fragment: the page draws that section.
window.addEventListener("hashchange", draw);
draw();

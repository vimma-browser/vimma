/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// An agent's reply in the chat window, drawn from core's Markdown tree (agent-markdown.mjs;
// docs/specs/builtin-agent.md Behaviour 13, security.md M42). The reply can carry text a page
// wrote, and the window is chrome: every element here is one of a fixed set made with
// createElementNS, given only a class of Vimma's, and every string of the reply is set as
// textContent or a text node. Nothing is parsed as markup, no attribute comes from the reply, a
// link is drawn as its text and its URL (never an <a>), and an image is drawn as its
// description and URL (never an <img>), so nothing the model wrote loads, runs or is followed.

import { imageText } from "../core/agent-markdown.mjs";

/** @import { Block, Inline } from "../core/agent-markdown.mjs" */

const HTML_NS = "http://www.w3.org/1999/xhtml";

/**
 * @param {Document} doc @param {string} tag @param {string} [className] @param {string} [text]
 */
function make(doc, tag, className = "", text = "") {
  const node = /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, tag));
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/**
 * Inline parts as nodes: a line break is a "\n" text node, which the entry's pre-wrap keeps.
 * @param {Document} doc @param {Inline[]} parts
 * @returns {Node[]}
 */
function inlineNodes(doc, parts) {
  return parts.map((p) => {
    switch (p.type) {
      case "text":
        return doc.createTextNode(p.text);
      case "br":
        return doc.createTextNode("\n");
      case "code":
        return make(doc, "code", "vimma-agent-chat-md-code", p.text);
      case "image":
        return make(doc, "span", "vimma-agent-chat-md-url", imageText(p.alt, p.url));
      case "link": {
        const node = make(doc, "span", "vimma-agent-chat-md-link");
        const label = inlineNodes(doc, p.children);
        if (label.map((n) => n.textContent).join("") === p.url) {
          node.append(make(doc, "span", "vimma-agent-chat-md-url", p.url));
        } else {
          node.append(...label, " (", make(doc, "span", "vimma-agent-chat-md-url", p.url), ")");
        }
        return node;
      }
      default: {
        const node = make(doc, p.type === "strong" ? "strong" : p.type === "em" ? "em" : "del");
        node.append(...inlineNodes(doc, p.children));
        return node;
      }
    }
  });
}

/** @type {Readonly<Record<string, string>>} */
const ALIGN = Object.freeze({
  left: "vimma-agent-chat-md-left",
  center: "vimma-agent-chat-md-center",
  right: "vimma-agent-chat-md-right",
});

/**
 * A table in a box of its own, which scrolls sideways when its columns cannot fit the window.
 * @param {Document} doc @param {Extract<Block, { type: "table" }>} b
 */
function tableNode(doc, b) {
  const box = make(doc, "div", "vimma-agent-chat-md-table");
  const table = make(doc, "table");
  /** @param {"th" | "td"} tag @param {Inline[][]} row */
  const rowNode = (tag, row) => {
    const tr = make(doc, "tr");
    tr.append(
      ...row.map((cell, i) => {
        const td = make(doc, tag, ALIGN[b.align[i] ?? ""] ?? "");
        td.append(...inlineNodes(doc, cell));
        return td;
      }),
    );
    return tr;
  };
  const head = make(doc, "thead");
  head.append(rowNode("th", b.head));
  const body = make(doc, "tbody");
  body.append(...b.rows.map((r) => rowNode("td", r)));
  table.append(head, body);
  box.append(table);
  if (!b.more && !b.cut) return [box];
  const left = [
    ...(b.more ? [`${b.more} more row${b.more === 1 ? "" : "s"}`] : []),
    ...(b.cut ? ["more columns"] : []),
  ].join(" and ");
  return [box, make(doc, "div", "vimma-agent-chat-md-note", `${left} not shown; y copies them`)];
}

/**
 * The reply's blocks as nodes.
 * @param {Document} doc @param {Block[]} blocks
 * @returns {HTMLElement[]}
 */
export function blockNodes(doc, blocks) {
  return blocks.flatMap((b) => {
    switch (b.type) {
      case "p": {
        const node = make(doc, "div", "vimma-agent-chat-md-p");
        node.append(...inlineNodes(doc, b.children));
        return [node];
      }
      case "heading": {
        const node = make(doc, "div", "vimma-agent-chat-md-heading");
        node.append(...inlineNodes(doc, b.children));
        return [node];
      }
      case "code":
        return [make(doc, "pre", "vimma-agent-chat-md-pre", b.text)];
      case "hr":
        return [make(doc, "div", "vimma-agent-chat-md-hr")];
      case "quote": {
        const node = make(doc, "div", "vimma-agent-chat-md-quote");
        node.append(...blockNodes(doc, b.children));
        return [node];
      }
      case "list": {
        const node = make(doc, "div", "vimma-agent-chat-md-list");
        node.append(
          ...b.items.map((item) => {
            const row = make(
              doc,
              "div",
              `vimma-agent-chat-md-item vimma-agent-chat-md-depth-${item.depth}`,
            );
            const text = make(doc, "span", "vimma-agent-chat-md-text");
            text.append(...inlineNodes(doc, item.children));
            row.append(make(doc, "span", "vimma-agent-chat-md-marker", item.marker), text);
            return row;
          }),
        );
        return [node];
      }
      default:
        return tableNode(doc, b);
    }
  });
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The links of a reply in the chat window and which of them `gx` may open, pure
// (docs/specs/agent-chat-v2.md Behaviour 33, V19; docs/security/12-agents-mcp-built-in-agent.md
// M42). A link in a reply is model output, which a page may have talked the model into writing:
// it is drawn as text (ui/agent-chat-markdown.mjs), and `gx` opens it only after showing it in
// full, only as an http or https address, and only as a tab of the conversation in the agent
// workspace, never in the user's own.

import { hintLabels } from "../page/hints.mjs";
import { inlineText, parseMarkdown } from "./agent-markdown.mjs";

/**
 * @typedef {import("./agent-chat.mjs").Entry} Entry
 * @typedef {import("./agent-markdown.mjs").Block} Block
 * @typedef {import("./agent-markdown.mjs").Inline} Inline
 */

/** @param {Inline[]} parts @param {string[]} out */
function inlineLinks(parts, out) {
  for (const p of parts) {
    if (p.type === "link") {
      out.push(p.url);
      // ui/agent-chat-markdown.mjs draws a link whose text is its URL as the URL alone, without
      // the links nested in its text: they are not drawn, so they get no label.
      if (inlineText(p.children) !== p.url) inlineLinks(p.children, out);
    } else if (p.type === "strong" || p.type === "em" || p.type === "del") {
      inlineLinks(p.children, out);
    }
  }
}

/** @param {Block[]} blocks @param {string[]} out */
function blockLinks(blocks, out) {
  for (const b of blocks) {
    switch (b.type) {
      case "p":
      case "heading":
        inlineLinks(b.children, out);
        break;
      case "quote":
        blockLinks(b.children, out);
        break;
      case "list":
        for (const item of b.items) inlineLinks(item.children, out);
        break;
      case "table":
        for (const row of [b.head, ...b.rows]) for (const cell of row) inlineLinks(cell, out);
        break;
      default:
        break;
    }
  }
}

/**
 * The URLs of an entry's links, as written, in the order the window draws them (the order of
 * its `.vimma-agent-chat-md-link` elements, which the hints label). Only a reply is drawn from
 * Markdown, so only a reply has links; an image is never one.
 * @param {Entry} entry
 * @returns {string[]}
 */
export function entryLinks(entry) {
  if (entry.kind !== "agent") return [];
  /** @type {string[]} */
  const out = [];
  blockLinks(parseMarkdown(entry.text), out);
  return out;
}

/**
 * The longest URL `gx` opens: the question shows it whole, and a page-written URL of many
 * thousands of characters would fill the window with it.
 */
export const MAX_LINK_CHARS = 2048;

/** A refusal names the scheme, cut, since a page may have written a long one. */
const SCHEME_COLUMNS = 24;

/**
 * Whether `gx` may open `url`, and the address it opens: an absolute http or https URL without a
 * user name or password, as the URL parser writes it (a host in other scripts as its punycode,
 * so a look-alike shows as what it is). A relative link has no page to be relative to, and
 * every other scheme (`javascript:`, `data:`, `file:`, `about:`, `chrome:`) could run, read or
 * reach what an agent's own `vimma_open` cannot, so none opens.
 * @param {string} url
 * @returns {{ href: string } | { refused: string }}
 */
export function linkTarget(url) {
  /** @type {URL} */
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { refused: "the link is not a full web address, so it has nowhere to open" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    const scheme = [...parsed.protocol].slice(0, SCHEME_COLUMNS).join("");
    return { refused: `only http and https links open; this one is ${scheme}` };
  }
  if (parsed.username || parsed.password) {
    return { refused: "the link carries a user name or password; it is not opened" };
  }
  if (parsed.href.length > MAX_LINK_CHARS) {
    return { refused: `the link is longer than ${MAX_LINK_CHARS} characters; it is not opened` };
  }
  return { href: parsed.href };
}

/**
 * The y/N before a link opens: the whole address, and where it goes (V19).
 * @param {string} href  linkTarget's
 */
export const linkQuestion = (href) =>
  `Open ${href} as this conversation's tab in the agent workspace? y/N`;

/**
 * The labels of a reply's links, one per link in drawing order, as page hints are made.
 * @param {number} n
 */
export const linkHints = (n) => hintLabels(n);

/**
 * A key while the hints show: the label typed so far plus `key` picks a link, waits for more,
 * or ends the hints (Esc, or a key no label starts with).
 * @param {readonly string[]} labels @param {string} typed @param {string} key  core formatKey
 * @returns {{ kind: "pick", index: number } | { kind: "more", typed: string } | { kind: "end" }}
 */
export function linkHintKey(labels, typed, key) {
  if ([...key].length !== 1) return { kind: "end" };
  const next = typed + key;
  const index = labels.indexOf(next);
  if (index >= 0) return { kind: "pick", index };
  return labels.some((l) => l.startsWith(next)) ? { kind: "more", typed: next } : { kind: "end" };
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The links of a reply in the chat window and which of them `gx` may open, pure
// (docs/specs/agent-chat-v2.md Behaviour 33, V19; docs/security/12-agents-mcp-built-in-agent.md
// M42). A link in a reply is model output, which a page may have talked the model into writing:
// it is drawn as text (ui/agent-chat-markdown.mts), and `gx` opens it only after showing it in
// full, only as an http or https address, and only as a tab of the conversation in the agent
// workspace, never in the user's own.

import { hintLabels } from "../page/hints.ts";
import { GUIDE_PAGE_URL } from "../system/tutor.ts";
import { inlineText, parseMarkdown } from "./agent-markdown.ts";
import type { Entry } from "./agent-chat.ts";
import type { Block, Inline } from "./agent-markdown.ts";

function inlineLinks(parts: Inline[], out: string[]) {
  for (const p of parts) {
    if (p.type === "link") {
      out.push(p.url);
      // ui/agent-chat-markdown.mts draws a link whose text is its URL as the URL alone, without
      // the links nested in its text: they are not drawn, so they get no label.
      if (inlineText(p.children) !== p.url) inlineLinks(p.children, out);
    } else if (p.type === "strong" || p.type === "em" || p.type === "del") {
      inlineLinks(p.children, out);
    }
  }
}

function blockLinks(blocks: Block[], out: string[]) {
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
      // Stryker disable next-line ConditionalExpression: the last clause: an empty default also ends the switch
      default:
        break;
    }
  }
}

/**
 * The URLs of an entry's links, as written, in the order the window draws them (the order of
 * its `.vimma-agent-chat-md-link` elements, which the hints label). Only a reply is drawn from
 * Markdown, so only a reply has links; an image is never one.
 */
export function entryLinks(entry: Entry): string[] {
  if (entry.kind !== "agent") return [];
  const out: string[] = [];
  blockLinks(parseMarkdown(entry.text), out);
  return out;
}

/**
 * The links of an entry in the order the window draws them, each marked `own` when Vimma wrote
 * it: a reply's links first (model output), then the sections of its source line
 * (docs/specs/agent-help.md behaviour 24, decision 12), whose addresses Vimma built from the
 * guide's index. Only an `own` link opens without the full-address question (M140); a reply's
 * link that names the same page is still the model's and is asked about.
 */
export function entryTargets(entry: Entry): { url: string; own: boolean }[] {
  return [
    ...entryLinks(entry).map((url) => ({ url, own: false })),
    ...(entry.sources ?? []).map((s) => ({ url: s.url, own: true })),
  ];
}

/**
 * The address `gx` opens for a source line's section: the bundled guide page at a section's
 * fragment (an anchor, or `limits:` and an anchor, as core guide-page's sectionHash writes them),
 * or null for anything else, which opens nothing.
 */
export function guideTarget(url: string): string | null {
  const head = `${GUIDE_PAGE_URL}#`;
  if (!url.startsWith(head)) return null;
  return /^(?:[a-z]+:)?[\p{L}\p{N}_-]+$/u.test(url.slice(head.length)) ? url : null;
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
 */
export function linkTarget(url: string): { href: string } | { refused: string } {
  let parsed: URL;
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

/** The y/N before a link opens: the whole address (linkTarget's), and where it goes (V19). */
export const linkQuestion = (href: string) =>
  `Open ${href} as this conversation's tab in the agent workspace? y/N`;

/** The labels of a reply's links, one per link in drawing order, as page hints are made. */
export const linkHints = (n: number) => hintLabels(n);

type HintStep = { kind: "pick"; index: number } | { kind: "more"; typed: string } | { kind: "end" };

/**
 * A key while the hints show: the label typed so far plus `key` picks a link, waits for more,
 * or ends the hints (Esc, or a key no label starts with). `key`: core formatKey's.
 */
export function linkHintKey(labels: readonly string[], typed: string, key: string): HintStep {
  if ([...key].length !== 1) return { kind: "end" };
  const next = typed + key;
  const index = labels.indexOf(next);
  if (index >= 0) return { kind: "pick", index };
  return labels.some((l) => l.startsWith(next)) ? { kind: "more", typed: next } : { kind: "end" };
}

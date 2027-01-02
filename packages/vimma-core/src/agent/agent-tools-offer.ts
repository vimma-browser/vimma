/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The tools the `core` profile leaves out, added to a task's list when they can apply
// (docs/specs/agent-tools-core.md behaviours 6 and 7, decisions 8, 14 and 15). Each condition is
// a fact Vimma computes (a click's verdict, a call's own arguments, a listed element's kind, a
// tab's address, a config value), never a page's words, and a tool once added stays for the
// task, so that the request's cached prefix changes at most once for each tool. Which tools a
// model is told of changes nothing of what a call may do (decision 7).

import { COULD_NOT } from "./agent-results.ts";
import { isLocalName, isPrivateAddress } from "./agent-plan.ts";

import type { CallToolResult } from "./agent-results.ts";

/** The tools `core` leaves out of a task's start (behaviour 6), in the full list's order. */
export const CORE_LEFT_OUT = Object.freeze([
  "vimma_hover",
  "vimma_press",
  "vimma_console",
  "vimma_inspect",
  "vimma_bookmarklet",
]);

const KEYS_TOOLS = Object.freeze(["vimma_hover", "vimma_press"]);
const DEV_TOOLS = Object.freeze(["vimma_console", "vimma_inspect"]);

/**
 * Facts the host computes after a call: `widgets`, the element list the call gave held a widget
 * that takes keys (agent-browser-parity-2 behaviour 1), by the kind Vimma gave it, not by its
 * line's text; `tabUrl`, the address of the tab the task used last.
 */
export type OfferFacts = { widgets?: boolean; tabUrl?: string | null };

/**
 * Whether `url` is a site under development: an http(s) page on a loopback or private address,
 * or on a name of the user's own machine or network (`localhost`, `*.local`, a name with no
 * dot). A public address of numbers is not.
 */
export function isDevAddress(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  // Stryker disable next-line Regex: a host holds brackets only around an IPv6 address
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isPrivateAddress(host)) return true;
  // isLocalName counts every address of numbers as local; those were decided above.
  if (/^[\d.]+$/.test(host) || host.includes(":")) return false;
  return isLocalName(host);
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The left-out tools whose condition the call `name` with `args`, its command's `result` and
 * the host's `facts` meet (behaviour 6). `result` is the command's own (VimmaControl's reply),
 * read only for fields Vimma sets: a click's `changed` list, `navigated` and `loading`.
 */
export function toolsThatApply(
  name: string,
  args: Record<string, unknown>,
  result: unknown,
  facts: OfferFacts,
): string[] {
  const out: string[] = [];
  // A click that loaded no page and changed nothing Vimma watches: the control may want a hover
  // first, or keys (hover.md, agent-browser-parity-2).
  const clickChangedNothing =
    name === "vimma_activate" &&
    isObject(result) &&
    Array.isArray(result.changed) &&
    result.changed.length === 0 &&
    result.navigated !== true &&
    result.loading !== true;
  const askedHover = Array.isArray(args.kinds) && args.kinds.includes("hover");
  if (clickChangedNothing || askedHover || facts.widgets === true) out.push(...KEYS_TOOLS);
  if (typeof facts.tabUrl === "string" && isDevAddress(facts.tabUrl)) out.push(...DEV_TOOLS);
  return out;
}

/** The line a result that added tools ends with (behaviour 6). */
export function addedLine(names: readonly string[]): string {
  const list =
    names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `(Vimma added ${list} to your tools for this task.)`;
}

/**
 * One `core` task's added tools. `bookmarklets`: `[bookmarks] bookmarklets` is `"agent"` (M63),
 * which offers `vimma_bookmarklet` from the task's start.
 */
export class CoreOffer {
  #tools: string[] = [];
  #fresh: string[] = [];

  constructor({ bookmarklets }: { bookmarklets: boolean }) {
    if (bookmarklets) this.#tools.push("vimma_bookmarklet");
  }

  /** The tools added so far, for agentTools' `added`. */
  get tools(): readonly string[] {
    return this.#tools;
  }

  #add(names: readonly string[]): string[] {
    const added = names.filter((n) => CORE_LEFT_OUT.includes(n) && !this.#tools.includes(n));
    this.#tools.push(...added);
    return added;
  }

  /** Adds the tools a call met the condition of (toolsThatApply). */
  observe(name: string, args: Record<string, unknown>, result: unknown, facts: OfferFacts) {
    this.#fresh.push(...this.#add(toolsThatApply(name, args, result, facts)));
  }

  /** The tools observe added since the last take, which the call's result names. */
  takeAdded(): string[] {
    return this.#fresh.splice(0);
  }

  /**
   * The refusal of a call to `name`, a tool `core` left out and the request did not offer
   * (behaviour 7), which adds it so that the model's next call runs; null for any other tool,
   * which keeps the loop's own refusal (one that does not exist, or one offered under its own
   * condition, such as vimma_screenshot for a model with vision).
   */
  refuse(name: string): CallToolResult | null {
    if (!CORE_LEFT_OUT.includes(name)) return null;
    this.#add([name]);
    return {
      isError: true,
      content: [
        {
          type: "text",
          text:
            `${COULD_NOT}${name} is not offered in the core tool profile ` +
            `(tools = "core" in config.toml; tools = "full" offers every tool): call ${name} ` +
            "again, since Vimma has added it for this task.",
        },
      ],
    };
  }
}

/** `result` with the line that names the tools its call added, when it added any (behaviour 6). */
export function withAddedLine(offer: CoreOffer, result: CallToolResult): CallToolResult {
  const added = offer.takeAdded();
  if (added.length === 0) return result;
  return { ...result, content: [...result.content, { type: "text", text: addedLine(added) }] };
}

/**
 * Whether a message the user typed names Vimma (docs/specs/agent-help.md behaviour 12, decision
 * 21): a word that begins with `vimma`, in any case and inflection ("Vimma's", "Vimmassa"), so
 * that it works in any language. Only the user's typed text is tested, never a page, a tool's
 * result or a reply, so that a page's words cannot add `vimma_help` to a conversation. A word
 * that only holds the name ("myvimma") is not one.
 */
export function namesVimma(text: string): boolean {
  return /(?:^|[^\p{L}\p{N}_])vimma/iu.test(text);
}

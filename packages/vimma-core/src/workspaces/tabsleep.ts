/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Which tabs go to sleep (docs/specs/tab-sleep.md, decision 3): the host gathers plain facts
// per tab and calls Firefox's discard; the rules live here, so that the check and `:sleep`
// agree on what is safe.

import { matchSiteRule } from "../keys/editable.ts";

/** How often the host checks (decision 2): a tab sleeps up to this long after its limit. */
export const SLEEP_CHECK_MS = 5 * 60_000;

/** `[tabs] sleep_after` in minutes (decisions 11 and 22): 0 is off, else MIN to MAX. */
export const SLEEP_AFTER = Object.freeze({ default: 120, min: 5, max: 10080 });

/** One tab's facts, gathered by the host without touching its page. */
export type SleepTab = {
  id: string;
  /** ms: the later of its last selection and the last check that found it on screen (decision 4) */
  lastSeen: number;
  /** selected, or a pane of the split its window shows */
  onScreen: boolean;
  pinned: boolean;
  sound: boolean;
  /** shown in Picture-in-Picture */
  pip: boolean;
  /** camera, microphone, screen, or a WebRTC connection */
  sharing: boolean;
  private: boolean;
  /** in the agent workspace */
  agent: boolean;
  url: string;
  loading: boolean;
  /** no loaded page already */
  asleep: boolean;
};

/**
 * Why a tab stays awake, the first rule of Behaviour 2 that holds; "recent" is the time rule.
 */
export type SleepReason =
  | "onScreen"
  | "pinned"
  | "sound"
  | "pip"
  | "sharing"
  | "private"
  | "agent"
  | "page"
  | "site"
  | "loading"
  | "recent";

/**
 * How the plan was asked for: "time" by the check, "hand" by `:sleep` (no time rule), "named"
 * by `:sleep N` (no time, pin or site rule; decision 14).
 */
export type SleepMode = "time" | "hand" | "named";

/** Only web pages sleep (decision 9). */
const WEB_SCHEMES = new Set(["http:", "https:", "file:"]);

function parse(url: string) {
  try {
    return new URL(url);
  } /* Stryker disable next-line BlockStatement: the caller's !url takes undefined as null */ catch {
    return null;
  }
}

function protection(
  t: SleepTab,
  {
    mode,
    agentConnected,
    sites,
  }: {
    mode: SleepMode;
    agentConnected: boolean;
    sites: readonly { match: string; sleep: boolean }[];
  },
): SleepReason | null {
  if (t.onScreen) return "onScreen";
  if (t.pinned && mode !== "named") return "pinned";
  if (t.sound) return "sound";
  if (t.pip) return "pip";
  if (t.sharing) return "sharing";
  if (t.private) return "private";
  if (t.agent && agentConnected) return "agent";
  const url = parse(t.url);
  if (!url || !WEB_SCHEMES.has(url.protocol)) return "page";
  if (mode !== "named" && url.hostname && matchSiteRule(url.hostname, sites)?.sleep === false) {
    return "site";
  }
  if (t.loading) return "loading";
  return null;
}

/**
 * The tabs to put to sleep, and for each tab kept awake the first rule that keeps it. Tabs
 * already asleep are in neither list. With `mode` "time" and `sleepAfterMs` 0, nothing is
 * planned (Behaviour 3).
 */
export function planSleep({
  now,
  sleepAfterMs,
  tabs,
  sites,
  agentConnected,
  mode = "time",
}: {
  now: number;
  sleepAfterMs: number;
  tabs: readonly SleepTab[];
  sites: readonly { match: string; sleep: boolean }[];
  agentConnected: boolean;
  mode?: SleepMode;
}): { sleep: string[]; keep: { id: string; reason: SleepReason }[] } {
  const sleep: string[] = [];
  const keep: { id: string; reason: SleepReason }[] = [];
  if (mode === "time" && sleepAfterMs <= 0) return { sleep, keep };
  for (const t of tabs) {
    if (t.asleep) continue;
    let reason = protection(t, { mode, agentConnected, sites });
    if (!reason && mode === "time" && now - t.lastSeen <= sleepAfterMs) reason = "recent";
    if (reason) keep.push({ id: t.id, reason });
    else sleep.push(t.id);
  }
  return { sleep, keep };
}

/**
 * Why a tab stayed awake by hand: a rule of `planSleep`, or "unload", Firefox's own refusal
 * after the plan (a page that would ask before leaving, or a dialog over it; decision 10).
 */
export type AwakeReason = SleepReason | "unload";

/** What `:sleep` says in a private window (Behaviour 13). */
export const PRIVATE_SLEEP_TEXT = "Private tabs do not sleep";

/**
 * Each reason as `:sleep`'s report names it, in Behaviour 2's order, which breaks a tie: with
 * the start page and the tab on screen, "on screen" is the one the user is looking at.
 */
const REASON_TEXT: Readonly<Record<AwakeReason, string>> = Object.freeze({
  onScreen: "on screen",
  pinned: "pinned",
  sound: "playing sound",
  pip: "in Picture-in-Picture",
  sharing: "sharing a camera, microphone or screen",
  private: "private",
  agent: "an agent is connected",
  page: "not a web page",
  site: "its site has sleep = false",
  loading: "loading",
  recent: "seen recently",
  unload: "it would ask before leaving",
});

/** The reasons that read as a sentence alone; the others follow "it is". */
const OWN_SENTENCE = new Set(["agent", "site", "unload"]);

/**
 * `:sleep`'s report (Behaviour 9): `2 tabs asleep; 3 stay awake: on screen`, the most common
 * reason named, on a tie the one Behaviour 2 lists first.
 */
export function sleepReport({ slept, keep }: { slept: number; keep: readonly AwakeReason[] }) {
  const head = `${slept} ${slept === 1 ? "tab" : "tabs"} asleep`;
  if (!keep.length) return head;
  const counts: Map<AwakeReason, number> = new Map();
  for (const r of keep) counts.set(r, (counts.get(r) ?? 0) + 1);
  let top = keep[0]!;
  let most = 0;
  for (const r of Object.keys(REASON_TEXT)) {
    const n = counts.get(r as AwakeReason) ?? 0;
    if (n > most) [top, most] = [r as AwakeReason, n];
  }
  const stay = keep.length === 1 ? "stays" : "stay";
  return `${head}; ${keep.length} ${stay} awake: ${REASON_TEXT[top]}`;
}

/**
 * What happened to one tab put to sleep by hand: null once asleep, "asleep" when it had no
 * loaded page already (a restart's lazy tab, or the timed check's during the flush), "closed"
 * when it closed meanwhile, else why it stayed awake.
 */
export type SleepOutcome = AwakeReason | "asleep" | "closed" | null;

/**
 * What `:sleep N`, or `z` in the side panel, says (Behaviour 11): one tab by its number, or
 * several as `:sleep` reports them, leaving out the tabs that were asleep already or closed.
 */
export function namedSleepText(named: readonly { number: number; reason: SleepOutcome }[]) {
  const [only] = named;
  if (named.length === 1 && only) {
    const n = only.number;
    if (only.reason === null) return `Tab ${n} asleep`;
    if (only.reason === "asleep") return `Tab ${n} is asleep already`;
    if (only.reason === "closed") return `Tab ${n} closed`;
    if (only.reason === "onScreen") return `Tab ${n} is on screen`;
    const why = REASON_TEXT[only.reason];
    return `Tab ${n} stays awake: ${OWN_SENTENCE.has(only.reason) ? why : `it is ${why}`}`;
  }
  return sleepReport(outcomeReport(named.map((t) => t.reason)));
}

/**
 * The counts `sleepReport` takes from tabs' outcomes: the tabs asleep already and the tabs
 * closed meanwhile are in neither.
 */
export function outcomeReport(outcomes: readonly SleepOutcome[]): {
  slept: number;
  keep: AwakeReason[];
} {
  const keep: AwakeReason[] = [];
  let slept = 0;
  for (const o of outcomes) {
    if (o === null) slept++;
    else if (o !== "asleep" && o !== "closed") keep.push(o);
  }
  return { slept, keep };
}

/**
 * Above this many tabs, `:wake all` asks first (issue #2357): a slip across every workspace can
 * fill memory, while a workspace's own tabs are what the user is looking at.
 */
export const WAKE_ASK_ABOVE = 20;

/**
 * How many tabs `:wake` loads at once: Firefox's own limit for restoring tabs after a restart
 * (MAX_CONCURRENT_TAB_RESTORES, SessionStore.sys.mjs), so that a hundred tabs do not start
 * together.
 */
export const WAKE_AT_ONCE = 3;

/**
 * Whether `:wake` loads a tab: one asleep, and for `:wake all` (`all`) not the agent
 * workspace's, whose pages run under the agent's logins, nor a private window's.
 */
export function wakes(
  t: { asleep: boolean; agent: boolean; private: boolean },
  all: boolean,
): boolean {
  return t.asleep && !(all && (t.agent || t.private));
}

/** `:wake`'s and `:wake all`'s notice: how many tabs wake, in `:sleep`'s words. */
export function wakeReport(count: number): string {
  if (!count) return "no tabs asleep";
  return `${count} ${count === 1 ? "tab" : "tabs"} waking`;
}

/** `:wake N`'s notice: tab N wakes, or it is awake. */
export const namedWakeText = (n: number, asleep: boolean) =>
  asleep ? `Tab ${n} waking` : `Tab ${n} is awake`;

/** `:wake all`'s question before loading `count` tabs, or null when it loads without one. */
export const wakeAllQuestion = (count: number) =>
  count > WAKE_ASK_ABOVE ? `Load ${count} tabs? y/N` : null;

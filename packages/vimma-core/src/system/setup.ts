/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The setup's pure parts: the curated add-ons and the filter on AMO answers
 * (docs/specs/first-run-setup.md), and the chapter flow (docs/specs/setup-v2.md).
 */

import { CHAPTERS } from "./setup-steps.ts";
import type { SetupChapter, SetupStep } from "./setup-steps.ts";

/**
 * The curated content blockers, pinned by GUID and slug (decision 13): all three are AMO
 * "Recommended". An AMO answer for one of these slugs with another GUID is dropped.
 */
export const CURATED = Object.freeze([
  {
    slug: "ublock-origin",
    guid: "uBlock0@raymondhill.net",
    name: "uBlock Origin",
    author: "Raymond Hill",
    summary: "An efficient wide-spectrum content blocker, easy on CPU and memory.",
  },
  {
    slug: "adguard-adblocker",
    guid: "adguardadblocker@adguard.com",
    name: "AdGuard AdBlocker",
    author: "AdGuard",
    summary: "Blocks ads, pop-ups and trackers on every site.",
  },
  {
    slug: "privacy-badger17",
    guid: "jid1-MnnxcxisBPnSXQ@jetpack",
    name: "Privacy Badger",
    author: "EFF Technologists",
    summary: "Learns to block invisible trackers as you browse.",
  },
]);

/**
 * The curated password managers (docs/specs/password-storage.md decision 10), pinned by GUID and
 * slug as the content blockers are: two with an account of their own and one local vault.
 */
export const PASSWORD_MANAGERS = Object.freeze([
  {
    slug: "bitwarden-password-manager",
    guid: "{446900e4-71c2-419f-a6a7-df9c091e268b}",
    name: "Bitwarden",
    author: "Bitwarden Inc.",
    summary: "Fills logins from your Bitwarden vault, synced across devices.",
  },
  {
    slug: "proton-pass",
    guid: "78272b6fa58f4a1abaac99321d503a20@proton.me",
    name: "Proton Pass",
    author: "Proton AG",
    summary: "Fills logins from your Proton Pass vault, synced across devices.",
  },
  {
    slug: "keepassxc-browser",
    guid: "keepassxc-browser@keepassxc.org",
    name: "KeePassXC-Browser",
    author: "KeePassXC Team",
    summary: "Fills logins from the KeePassXC application on this computer; no account.",
  },
]);

export type CuratedAddon = (typeof CURATED)[number];

/**
 * The steps that offer add-ons, each with its curated list: the same list, search, marks and
 * install path for both (password-storage decision 6).
 */
export const ADDON_STEPS: Readonly<Record<string, readonly CuratedAddon[]>> = Object.freeze({
  content_blocker: CURATED,
  password_manager: PASSWORD_MANAGERS,
});

/** @returns a step that offers add-ons */
export const isAddonStep = (id: string | undefined): boolean =>
  // Stryker disable next-line ConditionalExpression: ADDON_STEPS has no "undefined" key, so
  // Object.hasOwn gives false for undefined as well
  id !== undefined && Object.hasOwn(ADDON_STEPS, id);

/**
 * The curated list before AMO answers, or offline (behaviour 7): shown, but with no file to
 * install, so it cannot be marked.
 * @param list  the step's curated list
 */
export function curatedOffline(
  installed: Set<string> = new Set(),
  list: readonly CuratedAddon[] = CURATED,
): AddonEntry[] {
  return list.map((c) => ({
    ...c,
    users: 0,
    url: "",
    hash: "",
    installed: installed.has(c.guid),
  }));
}

/** The AMO request timeout (behaviour 7). */
export const AMO_TIMEOUT_MS = 10_000;

/** AMO's public search: no key, no account (Research). */
export const AMO_API = "https://addons.mozilla.org/api/v5/addons/";

export function amoSearchUrl(terms: string, base: string = AMO_API) {
  const q = new URLSearchParams({ q: terms, app: "firefox", type: "extension", sort: "users" });
  return `${base}search/?${q}`;
}

/** The curated entries in one request: AMO's search takes a comma-separated `guid` list. */
export function amoCuratedUrl(base: string = AMO_API, list: readonly CuratedAddon[] = CURATED) {
  const q = new URLSearchParams({ guid: list.map((c) => c.guid).join(","), app: "firefox" });
  return `${base}search/?${q}`;
}

export type AddonEntry = {
  guid: string;
  slug: string;
  name: string;
  author: string;
  summary: string;
  /** average daily users */
  users: number;
  /** the signed .xpi on addons.mozilla.org */
  url: string;
  /** "sha256:…" */
  hash: string;
  installed: boolean;
};

/** A localised AMO string: the en-US text, else the first one. */
function text(v: unknown) {
  if (typeof v === "string") return v;
  // Stryker disable next-line ConditionalExpression: a number or boolean has no own values, so it
  // reads as "" either way
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const s = o["en-US"] ?? Object.values(o)[0];
    return typeof s === "string" ? s : "";
  }
  return "";
}

/** A JSON object (not null, not an array): AMO's answer is read one level at a time. */
function isRecord(v: unknown): v is Record<string, unknown> {
  // Stryker disable next-line ConditionalExpression: a string, number or boolean read as a record
  // has none of AMO's fields, so amoEntries skips it or reads "" from it either way
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Only an https file on addons.mozilla.org itself (decision 4). */
function amoFile(url: unknown) {
  // Stryker disable next-line ConditionalExpression,BooleanLiteral: amoEntries checks that the url
  // is a string before it asks
  if (typeof url !== "string") return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname === "addons.mozilla.org" && u.port === "";
  } /* Stryker disable next-line BlockStatement: undefined reads as false where amoFile is asked */ catch {
    return false;
  }
}

/**
 * AMO results the setup may offer (decision 4, Security "Only AMO, only signed"): an extension,
 * its file https on addons.mozilla.org with a sha256 hash. With `curated`, only the pinned
 * slug and GUID pairs of `list` pass.
 * @param results  `results` of an AMO search answer
 */
export function amoEntries(
  results: unknown[],
  {
    curated = false,
    installed = new Set(),
    list = CURATED,
  }: { curated?: boolean; installed?: Set<string>; list?: readonly CuratedAddon[] } = {},
): AddonEntry[] {
  const out: AddonEntry[] = [];
  // Stryker disable next-line ArrayDeclaration: the mutant's one entry is a string, no record, and
  // is skipped
  for (const r of Array.isArray(results) ? results : []) {
    if (!isRecord(r) || r.type !== "extension") continue;
    const { guid, slug } = r;
    if (typeof guid !== "string" || typeof slug !== "string") continue;
    const version = r.current_version;
    const file = isRecord(version) && isRecord(version.file) ? version.file : undefined;
    const url = file?.url;
    const hash = file?.hash;
    // Stryker disable next-line ConditionalExpression: amoFile refuses a url that is not a string;
    // the check here narrows its type
    if (typeof url !== "string" || !amoFile(url)) continue;
    if (typeof hash !== "string" || !/^sha256:[0-9a-f]+$/i.test(hash)) continue;
    if (curated && !list.some((c) => c.slug === slug && c.guid === guid)) continue;
    const first = Array.isArray(r.authors) ? r.authors[0] : undefined;
    const users = r.average_daily_users;
    out.push({
      guid,
      slug,
      name: text(r.name) || slug,
      author: isRecord(first) ? text(first.name) : "",
      summary: text(r.summary),
      // Stryker disable next-line ConditionalExpression: Number.isFinite is false for anything
      // but a number
      users: typeof users === "number" && Number.isFinite(users) ? users : 0,
      url,
      hash,
      installed: installed.has(guid),
    });
  }
  const at = (guid: string) => list.findIndex((c) => c.guid === guid);
  if (curated) out.sort((a, b) => at(a.guid) - at(b.guid));
  return out;
}

/** "1.2M users" style, for the list. */
export function formatUsers(n: number) {
  // Round first, then pick the unit, so 999_999 reads as 1.0M rather than 1000k (#1190).
  // Stryker disable next-line EqualityOperator,ConditionalExpression: from 1e6 up, n / 1e3 rounds
  // to 1000 or more, so the second test alone gives the same unit
  if (n >= 1e6 || Math.round(n / 1e3) >= 1000) return `${scaledUsers(n / 1e6)}M users`;
  if (n >= 1e3) return `${scaledUsers(n / 1e3)}k users`;
  return `${n} users`;
}

/** One decimal below 10 of the unit, whole units from there: 9.9k, then 10k rather than 10.0k. */
function scaledUsers(x: number) {
  const tenths = x.toFixed(1);
  return Number(tenths) < 10 ? tenths : x.toFixed(0);
}

/**
 * The steps of setup v2 the page draws so far: the delivery slices add theirs here, with a
 * renderer in the page (docs/specs/setup-v2.md, Delivery). The host saves only these, so a step
 * whose rules have not landed cannot be written through the page.
 */
export const BUILT_STEPS = Object.freeze([
  "content_blocker",
  "password_manager",
  "saved_passwords",
  "search_engine",
  "colours",
  "default_browser",
  "bring_your_data",
  "address_bar",
  "tab_line",
  "prefix_key",
  "hint_letters",
  "updates",
  "agents",
]);

/**
 * The chapters with only `built` steps, chapters left without one dropped; each keeps its
 * digit, so a later chapter's key never changes.
 */
export function flowChapters(built: readonly string[] = BUILT_STEPS): SetupChapter[] {
  return CHAPTERS.map((c) => ({ ...c, steps: c.steps.filter((s) => built.includes(s.id)) })).filter(
    (c) => c.steps.length,
  );
}

/** What one step of this run wrote, for the footer and stop screen. */
export type FlowSaved = {
  chapter: string;
  step: string;
  lines: string[];
};

export type FlowState = {
  screen: "welcome" | "step" | "stop" | "closed";
  chapters: readonly SetupChapter[];
  /** index into `chapters` */
  chapter: number;
  /** index into the chapter's steps */
  step: number;
  cursor: number;
  /** the content blocker's search field has the keys */
  searching: boolean;
  /** by GUID, kept across searches */
  marked: Map<string, AddonEntry>;
  saved: FlowSaved[];
  /** setting steps can only skip (a parse error, a private window) */
  blocked: boolean;
  /** the stop screen is the last one */
  done: boolean;
  /** the prefix step waits for a key (decision 21) */
  recording: FlowRecording | null;
  /**
   * the saved passwords step offers a primary password, after keep (password-storage
   * behaviour 5): two rows, set one now or not now
   */
  offer: boolean;
};

/**
 * The prefix step's wait for a key combination (decision 21): the chord pressed last, in
 * canonical notation, and why it cannot be the prefix. Kept in the page only: nothing of it
 * reaches the host but the chord saved at `enter`.
 */
export type FlowRecording = {
  chord: string | null;
  refused: string | null;
};

/**
 * What the page knows of the open step: the rows of its list, the row of the value in force of
 * any step (behaviour 9), and the content blocker's add-ons.
 */
export type FlowContext = {
  count: number;
  selected: (chapter: number, step: number) => number;
  addons: readonly AddonEntry[];
  /**
   * the open step's list, as the host sent it, is drawn: until then `enter` names no row, since
   * an index would point into a list the user has not seen
   */
  ready: boolean;
  /**
   * whether a row is the prefix step's own key: "new" waits for a key at `enter`, "in-force" (a
   * prefix of the user's own) writes nothing at `enter`; `space` waits for a key on either
   */
  recordRow?: (row: number) => "new" | "in-force" | null;
};

export type FlowEffect =
  | { type: "close" }
  | { type: "search" }
  | { type: "blur" }
  | { type: "run-search" }
  | { type: "save"; step: string; index: number; chord?: string }
  | { type: "action"; step: string; index: number }
  | { type: "install"; addons: AddonEntry[] }
  | { type: "primary-password" }
  | { type: "chapter-done"; chapter: string };

export function initialFlow({
  chapters,
  blocked = false,
}: {
  chapters: readonly SetupChapter[];
  blocked?: boolean;
}): FlowState {
  return {
    screen: "welcome",
    chapters,
    chapter: 0,
    step: 0,
    cursor: 0,
    searching: false,
    marked: new Map(),
    saved: [],
    blocked,
    done: false,
    recording: null,
    offer: false,
  };
}

export const flowStep = (s: FlowState): SetupStep | undefined =>
  // Stryker disable next-line OptionalChaining: chapter is always an index of chapters: every
  // screen takes it from there
  s.screen === "step" ? s.chapters[s.chapter]?.steps[s.step] : undefined;

function openStep(
  s: FlowState,
  chapter: number,
  step: number,
  ctx: FlowContext,
): { state: FlowState; effect: FlowEffect | null } {
  return {
    state: {
      ...s,
      screen: "step",
      chapter,
      step,
      cursor: ctx.selected(chapter, step),
      searching: false,
      done: false,
      recording: null,
      offer: false,
      // Marks belong to the add-on step they were made on: `enter` on another installs none.
      marked: new Map(),
    },
    effect: null,
  };
}

/** The stop screen of chapter `chapter` (behaviour 10); reaching it finishes the chapter. */
function openStop(s: FlowState, chapter: number): { state: FlowState; effect: FlowEffect | null } {
  // Stryker disable next-line OptionalChaining,StringLiteral: as in flowStep, chapter is always an
  // index of chapters
  const id = s.chapters[chapter]?.id ?? "";
  return {
    state: {
      ...s,
      screen: "stop",
      chapter,
      step: 0,
      cursor: 0,
      searching: false,
      done: chapter === s.chapters.length - 1,
      recording: null,
      // Stryker disable next-line BooleanLiteral: no caller is on the offer: flowAdvance clears it,
      // and h on the offer returns to the step before it can reach here
      offer: false,
      marked: new Map(),
    },
    effect: { type: "chapter-done", chapter: id },
  };
}

const savedFor = (s: FlowState, id: string): FlowSaved | undefined =>
  s.saved.find((x) => x.step === id);

/**
 * The step after the open one, or its chapter's stop screen; a step that wrote `lines` is
 * listed as saved, replacing what an earlier `enter` on it saved (behaviour 6), except that
 * add-ons installed on a second pass are added to those installed before. A skip, or a
 * save that wrote nothing, keeps what this run saved for the step: that write is still in the
 * file, and the stop screens list it. So an action step that did nothing this time keeps what
 * it did before: that cannot be undone.
 * @param lines  what the step wrote; none for a skip or "writes nothing"
 */
export function flowAdvance(
  s: FlowState,
  ctx: FlowContext,
  lines: readonly string[] = [],
): { state: FlowState; effect: FlowEffect | null } {
  const step = flowStep(s);
  if (!step) return { state: s, effect: null };
  const chapter = s.chapters[s.chapter];
  // Add-ons stay installed (an install cannot be undone here): a second pass adds to the
  // list, each add-on once, rather than replacing it.
  const before = isAddonStep(step.id) ? (savedFor(s, step.id)?.lines ?? []) : [];
  const saved = lines.length
    ? [
        ...s.saved.filter((x) => x.step !== step.id),
        // Stryker disable next-line OptionalChaining,StringLiteral: the open step's chapter always
        // exists
        { chapter: chapter?.id ?? "", step: step.id, lines: [...new Set([...before, ...lines])] },
      ]
    : s.saved;
  // Stryker disable next-line BooleanLiteral: openStep and openStop, which take `next`, set offer
  // to false again
  const next = { ...s, saved, marked: new Map(), offer: false };
  if (chapter && s.step + 1 < chapter.steps.length)
    return openStep(next, s.chapter, s.step + 1, ctx);
  return openStop(next, s.chapter);
}

/**
 * The saved passwords step's primary password offer, after keep was saved with no primary
 * password set (password-storage behaviour 5): its two rows, "set one now" first. The same
 * state on any other step.
 */
export function flowOffer(s: FlowState): FlowState {
  if (flowStep(s)?.id !== "saved_passwords") return s;
  return { ...s, offer: true, cursor: 0 };
}

/** The offer's rows: set a primary password, not now. */
const OFFER_ROWS = 2;

/**
 * A key combination pressed while the prefix step waits for one (decision 21): shown with why
 * it cannot be the prefix, if it cannot; `enter` then saves it. The same state when the page is
 * not waiting.
 * @param chord  canonical
 * @param refused  prefixRefusal's answer
 */
export function flowRecord(s: FlowState, chord: string, refused: string | null): FlowState {
  if (!s.recording) return s;
  return { ...s, recording: { chord, refused } };
}

/**
 * One key on the page (behaviours 3-11), in Vimma's key notation; in the search field only
 * `enter` and `esc` reach here. `enter` on a step returns what to do, and the page calls
 * flowAdvance once it is done; a failed save keeps the step open.
 */
export function flowKey(
  s: FlowState,
  key: string,
  ctx: FlowContext,
): { state: FlowState; effect: FlowEffect | null } {
  const stay = { state: s, effect: null };
  // The statement stays on one line: the Stryker comment covers the line after it only.
  // prettier-ignore
  // Stryker disable next-line BooleanLiteral: close is returned only when the search field is not
  // open
  const close: { state: FlowState; effect: FlowEffect } = { state: { ...s, screen: "closed", searching: false }, effect: { type: "close" } };
  if (s.screen === "closed") return stay;
  // Waiting for a key (decision 21): every other key is the chord itself, which the page hands
  // to flowRecord; only esc, back to the list, and enter, which saves a chord taken, are ours.
  if (s.recording) {
    if (key === "esc") return { state: { ...s, recording: null }, effect: null };
    const r = s.recording;
    const step = flowStep(s);
    if (key !== "enter" || !step || !r.chord || r.refused) return stay;
    return {
      state: s,
      effect: { type: "save", step: step.id, index: s.cursor, chord: r.chord },
    };
  }
  if (s.searching) {
    if (key === "esc") return { state: { ...s, searching: false }, effect: { type: "blur" } };
    if (key === "enter")
      return { state: { ...s, searching: false }, effect: { type: "run-search" } };
    return stay;
  }
  if (key === "q" || key === "esc") return close;
  const digit = s.chapters.findIndex((c) => String(c.digit) === key);
  if (digit >= 0) return openStep(s, digit, 0, ctx);
  if (s.screen === "welcome") return key === "enter" ? openStep(s, 0, 0, ctx) : stay;
  if (s.screen === "stop") {
    if (key === "h") {
      // Stryker disable next-line OptionalChaining: as in flowStep, chapter is always an index of
      // chapters
      return openStep(s, s.chapter, (s.chapters[s.chapter]?.steps.length ?? 1) - 1, ctx);
    }
    if (key !== "enter") return stay;
    return s.done ? close : openStep(s, s.chapter + 1, 0, ctx);
  }
  const step = flowStep(s);
  // Stryker disable next-line ConditionalExpression: the welcome and stop screens returned above,
  // so a step is open
  if (!step) return stay;
  const count = s.offer ? OFFER_ROWS : ctx.count;
  const move = (d: number) =>
    // Stryker disable next-line ConditionalExpression: with no rows the cursor is 0, and clamping
    // keeps it there
    count === 0
      ? stay
      : {
          state: { ...s, cursor: Math.max(0, Math.min(count - 1, s.cursor + d)) },
          effect: null,
        };
  switch (key) {
    case "j":
    case "down":
      return move(1);
    case "k":
    case "up":
      return move(-1);
    case "s":
      return flowAdvance(s, ctx);
    case "h":
      // Back from the offer to the step's own choices, the value in force selected.
      if (s.offer)
        return {
          state: { ...s, offer: false, cursor: ctx.selected(s.chapter, s.step) },
          effect: null,
        };
      if (s.step > 0) return openStep(s, s.chapter, s.step - 1, ctx);
      if (s.chapter > 0) return openStop(s, s.chapter - 1);
      // Stryker disable next-line BooleanLiteral: h reaches here only with the search field closed
      return { state: { ...s, screen: "welcome", searching: false }, effect: null };
  }
  if (s.offer) {
    if (key !== "enter") return stay;
    return s.cursor === 0
      ? { state: s, effect: { type: "primary-password" } }
      : flowAdvance(s, ctx);
  }
  if (isAddonStep(step.id)) {
    if (key === "/") return { state: { ...s, searching: true }, effect: { type: "search" } };
    if (key === "space") {
      const a = ctx.addons[s.cursor];
      if (!a || a.installed || !a.url) return stay;
      const marked = new Map(s.marked);
      if (marked.has(a.guid)) marked.delete(a.guid);
      else marked.set(a.guid, a);
      return { state: { ...s, marked }, effect: null };
    }
    if (key === "enter") {
      const addons = [...s.marked.values()].filter((a) => !a.installed);
      return addons.length
        ? { state: s, effect: { type: "install", addons } }
        : flowAdvance(s, ctx);
    }
    return stay;
  }
  const own = ctx.ready && !s.blocked ? ctx.recordRow?.(s.cursor) : null;
  if (own && (key === "space" || (key === "enter" && own === "new"))) {
    return { state: { ...s, recording: { chord: null, refused: null } }, effect: null };
  }
  if (key !== "enter" || !ctx.ready) return stay;
  if (step.kind === "action") {
    return { state: s, effect: { type: "action", step: step.id, index: s.cursor } };
  }
  if (s.blocked) return stay;
  return { state: s, effect: { type: "save", step: step.id, index: s.cursor } };
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The setup's pure parts: the curated add-ons and the filter on AMO answers
 * (docs/specs/first-run-setup.md), and the chapter flow (docs/specs/setup-v2.md).
 */

import { CHAPTERS } from "./setup-steps.mjs";

/** @import { SetupChapter } from "./setup-steps.mjs" */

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

/** @typedef {typeof CURATED[number]} CuratedAddon */

/**
 * The steps that offer add-ons, each with its curated list: the same list, search, marks and
 * install path for both (password-storage decision 6).
 * @type {Readonly<Record<string, readonly CuratedAddon[]>>}
 */
export const ADDON_STEPS = Object.freeze({
  content_blocker: CURATED,
  password_manager: PASSWORD_MANAGERS,
});

/** @param {string | undefined} id @returns {boolean} a step that offers add-ons */
export const isAddonStep = (id) => id !== undefined && Object.hasOwn(ADDON_STEPS, id);

/**
 * The curated list before AMO answers, or offline (behaviour 7): shown, but with no file to
 * install, so it cannot be marked.
 * @param {Set<string>} [installed]
 * @param {readonly CuratedAddon[]} [list]  the step's curated list
 * @returns {AddonEntry[]}
 */
export function curatedOffline(installed = new Set(), list = CURATED) {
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

/** @param {string} terms @param {string} [base] */
export function amoSearchUrl(terms, base = AMO_API) {
  const q = new URLSearchParams({ q: terms, app: "firefox", type: "extension", sort: "users" });
  return `${base}search/?${q}`;
}

/**
 * The curated entries in one request: AMO's search takes a comma-separated `guid` list.
 * @param {string} [base] @param {readonly CuratedAddon[]} [list]
 */
export function amoCuratedUrl(base = AMO_API, list = CURATED) {
  const q = new URLSearchParams({ guid: list.map((c) => c.guid).join(","), app: "firefox" });
  return `${base}search/?${q}`;
}

/**
 * @typedef {object} AddonEntry
 * @property {string} guid
 * @property {string} slug
 * @property {string} name
 * @property {string} author
 * @property {string} summary
 * @property {number} users      average daily users
 * @property {string} url        the signed .xpi on addons.mozilla.org
 * @property {string} hash       "sha256:…"
 * @property {boolean} installed
 */

/** A localised AMO string: the en-US text, else the first one. */
function text(/** @type {unknown} */ v) {
  if (typeof v === "string") return v;
  if (v && typeof v === "object") {
    const o = /** @type {Record<string, unknown>} */ (v);
    const s = o["en-US"] ?? Object.values(o)[0];
    return typeof s === "string" ? s : "";
  }
  return "";
}

/**
 * A JSON object (not null, not an array): AMO's answer is read one level at a time.
 * @param {unknown} v
 * @returns {v is Record<string, unknown>}
 */
function isRecord(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Only an https file on addons.mozilla.org itself (decision 4). */
function amoFile(/** @type {unknown} */ url) {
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
 * @param {unknown[]} results  `results` of an AMO search answer
 * @param {{ curated?: boolean, installed?: Set<string>, list?: readonly CuratedAddon[] }} [options]
 * @returns {AddonEntry[]}
 */
export function amoEntries(
  results,
  { curated = false, installed = new Set(), list = CURATED } = {},
) {
  /** @type {AddonEntry[]} */
  const out = [];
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
      users: typeof users === "number" && Number.isFinite(users) ? users : 0,
      url,
      hash,
      installed: installed.has(guid),
    });
  }
  /** @param {string} guid */
  const at = (guid) => list.findIndex((c) => c.guid === guid);
  if (curated) out.sort((a, b) => at(a.guid) - at(b.guid));
  return out;
}

/** "1.2M users" style, for the list. */
export function formatUsers(/** @type {number} */ n) {
  // Round first, then pick the unit, so 999_999 reads as 1.0M rather than 1000k (#1190).
  if (n >= 1e6 || Math.round(n / 1e3) >= 1000) return `${scaledUsers(n / 1e6)}M users`;
  if (n >= 1e3) return `${scaledUsers(n / 1e3)}k users`;
  return `${n} users`;
}

/** One decimal below 10 of the unit, whole units from there: 9.9k, then 10k rather than 10.0k. */
function scaledUsers(/** @type {number} */ x) {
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
 * @param {readonly string[]} [built]
 * @returns {SetupChapter[]}
 */
export function flowChapters(built = BUILT_STEPS) {
  return CHAPTERS.map((c) => ({ ...c, steps: c.steps.filter((s) => built.includes(s.id)) })).filter(
    (c) => c.steps.length,
  );
}

/**
 * @typedef {object} FlowSaved  what one step of this run wrote, for the footer and stop screen
 * @property {string} chapter
 * @property {string} step
 * @property {string[]} lines
 */

/**
 * @typedef {object} FlowState
 * @property {"welcome" | "step" | "stop" | "closed"} screen
 * @property {readonly SetupChapter[]} chapters
 * @property {number} chapter  index into `chapters`
 * @property {number} step     index into the chapter's steps
 * @property {number} cursor
 * @property {boolean} searching  the content blocker's search field has the keys
 * @property {Map<string, AddonEntry>} marked  by GUID, kept across searches
 * @property {FlowSaved[]} saved
 * @property {boolean} blocked  setting steps can only skip (a parse error, a private window)
 * @property {boolean} done     the stop screen is the last one
 * @property {FlowRecording | null} recording  the prefix step waits for a key (decision 21)
 * @property {boolean} offer  the saved passwords step offers a primary password, after keep
 *   (password-storage behaviour 5): two rows, set one now or not now
 */

/**
 * The prefix step's wait for a key combination (decision 21): the chord pressed last, in
 * canonical notation, and why it cannot be the prefix. Kept in the page only: nothing of it
 * reaches the host but the chord saved at `enter`.
 * @typedef {object} FlowRecording
 * @property {string | null} chord
 * @property {string | null} refused
 */

/**
 * What the page knows of the open step: the rows of its list, the row of the value in force of
 * any step (behaviour 9), and the content blocker's add-ons.
 * @typedef {object} FlowContext
 * @property {number} count
 * @property {(chapter: number, step: number) => number} selected
 * @property {readonly AddonEntry[]} addons
 * @property {boolean} ready  the open step's list, as the host sent it, is drawn: until then
 *   `enter` names no row, since an index would point into a list the user has not seen
 * @property {(row: number) => "new" | "in-force" | null} [recordRow]  whether a row is the
 *   prefix step's own key: "new" waits for a key at `enter`, "in-force" (a prefix of the user's
 *   own) writes nothing at `enter`; `space` waits for a key on either
 */

/**
 * @typedef {{ type: "close" } | { type: "search" } | { type: "blur" } | { type: "run-search" }
 *   | { type: "save", step: string, index: number, chord?: string }
 *   | { type: "action", step: string, index: number }
 *   | { type: "install", addons: AddonEntry[] }
 *   | { type: "primary-password" }
 *   | { type: "chapter-done", chapter: string }} FlowEffect
 */

/**
 * @param {{ chapters: readonly SetupChapter[], blocked?: boolean }} init
 * @returns {FlowState}
 */
export function initialFlow({ chapters, blocked = false }) {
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

/** @param {FlowState} s @returns {import("./setup-steps.mjs").SetupStep | undefined} */
export const flowStep = (s) =>
  // Stryker disable next-line OptionalChaining: chapter is always an index of chapters: every
  // screen takes it from there
  s.screen === "step" ? s.chapters[s.chapter]?.steps[s.step] : undefined;

/**
 * @param {FlowState} s @param {number} chapter @param {number} step @param {FlowContext} ctx
 * @returns {{ state: FlowState, effect: FlowEffect | null }}
 */
function openStep(s, chapter, step, ctx) {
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

/**
 * The stop screen of chapter `chapter` (behaviour 10); reaching it finishes the chapter.
 * @param {FlowState} s @param {number} chapter
 * @returns {{ state: FlowState, effect: FlowEffect | null }}
 */
function openStop(s, chapter) {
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

/** @param {FlowState} s @param {string} id @returns {FlowSaved | undefined} */
const savedFor = (s, id) => s.saved.find((x) => x.step === id);

/**
 * The step after the open one, or its chapter's stop screen; a step that wrote `lines` is
 * listed as saved, replacing what an earlier `enter` on it saved (behaviour 6), except that
 * add-ons installed on a second pass are added to those installed before. A skip, or a
 * save that wrote nothing, keeps what this run saved for the step: that write is still in the
 * file, and the stop screens list it. So an action step that did nothing this time keeps what
 * it did before: that cannot be undone.
 * @param {FlowState} s @param {FlowContext} ctx
 * @param {readonly string[]} [lines]  what the step wrote; none for a skip or "writes nothing"
 * @returns {{ state: FlowState, effect: FlowEffect | null }}
 */
export function flowAdvance(s, ctx, lines = []) {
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
 * @param {FlowState} s
 * @returns {FlowState}
 */
export function flowOffer(s) {
  if (flowStep(s)?.id !== "saved_passwords") return s;
  return { ...s, offer: true, cursor: 0 };
}

/** The offer's rows: set a primary password, not now. */
const OFFER_ROWS = 2;

/**
 * A key combination pressed while the prefix step waits for one (decision 21): shown with why
 * it cannot be the prefix, if it cannot; `enter` then saves it. The same state when the page is
 * not waiting.
 * @param {FlowState} s @param {string} chord  canonical
 * @param {string | null} refused  prefixRefusal's answer
 * @returns {FlowState}
 */
export function flowRecord(s, chord, refused) {
  if (!s.recording) return s;
  return { ...s, recording: { chord, refused } };
}

/**
 * One key on the page (behaviours 3-11), in Vimma's key notation; in the search field only
 * `enter` and `esc` reach here. `enter` on a step returns what to do, and the page calls
 * flowAdvance once it is done; a failed save keeps the step open.
 * @param {FlowState} s @param {string} key @param {FlowContext} ctx
 * @returns {{ state: FlowState, effect: FlowEffect | null }}
 */
export function flowKey(s, key, ctx) {
  const stay = { state: s, effect: null };
  /** @type {{ state: FlowState, effect: FlowEffect }} */
  // Stryker disable next-line BooleanLiteral: close is returned only when the search field is not
  // open
  const close = { state: { ...s, screen: "closed", searching: false }, effect: { type: "close" } };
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
  const move = (/** @type {number} */ d) =>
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

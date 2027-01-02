/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Compile defaults + user config into per-mode tries for the dispatcher.
 * See docs/specs/m0-core-dispatcher.md § Dispatcher contract, § Config input.
 */
import { removedAction, resolveActionName, suggestAction } from "./actions.ts";
import { COMMANDS, parseChain, parseUserCommand } from "./cmdline.ts";
import { DEFAULT_CONFIG, defaultKeys } from "../config/defaults.ts";
import {
  INSERT_EDIT_DOES,
  insertEditChords,
  insertEditCommand,
  matchSiteRule,
} from "./editable.ts";
import { SUGGESTION_ACTIONS } from "./suggestions.ts";
import { firefoxShortcuts } from "./firefox-keys.ts";
import {
  KeyNotationError,
  displayBinding,
  displayChordText,
  displayKey,
  formatKey,
  parseBinding,
  parseKey,
} from "./keys.ts";
import { MODES, isKeymapTable } from "./modes.ts";
import { formatPath } from "../config/toml.ts";
import { addonTargetText, parseAddonTarget } from "../ui/addon-run.ts";

import type { Chord } from "./keys.ts";
import type { BindingElement } from "./keys.ts";
import type { ActionDef } from "./actions.ts";
import type { Mode } from "./modes.ts";
import type { UserConfig } from "../config/defaults.ts";
import type { Context } from "./modes.ts";
import type { AddonTarget } from "../ui/addon-run.ts";
import type { UserCommands } from "./cmdline.ts";

/** The overlay group of the `[addons.keys]` bindings, the actions' own Add-ons group. */
export const ADDONS_GROUP = "Add-ons";

/**
 * A trie the keymap builds: one per mode, and `pdf` for normal mode in the pdf context
 * (docs/adr/024-keymap-contexts.md).
 */
export type KeymapTarget = Mode | "pdf";

const TARGETS: readonly KeymapTarget[] = Object.freeze([...MODES, "pdf"]);

/**
 * The modes whose keys type into a text field: a page's field or the address bar, the `:` line,
 * the help overlay's filter. Vim's text-field keys there are the field's before a default
 * [keys] binding (docs/specs/key-handling-batch.md § 2).
 */
const TEXT_FIELD_MODES: readonly KeymapTarget[] = Object.freeze(["insert", "command", "help"]);

/**
 * The ways out (docs/specs/unbind-all.md behaviour 4): in each mode, the action that leaves it,
 * and in normal mode and the PDF viewer the actions that open `:` and the key list, from which
 * every other key can be found and config.toml reopened. Each needs at least one key, or a config
 * could leave the user in a mode no key leaves.
 */
const WAYS_OUT: readonly (readonly [KeymapTarget, string, string])[] = Object.freeze([
  ...(
    [
      ["insert", "mode.normal"],
      ["visual", "mode.normal"],
      ["element", "mode.normal"],
      ["command", "command.cancel"],
      ["hint", "hint.cancel"],
      ["help", "help.close"],
      ["panel", "panel.close"],
      ["index", "index.close"],
      ["resize", "pane.resize_exit"],
    ] as const
  ).map(([m, id]) => [m, id, `leaves ${m} mode`] as const),
  ...(["normal", "pdf"] as const).flatMap((m) => {
    const where = m === "pdf" ? "in the PDF viewer" : "in normal mode";
    return [
      [m, "command.open", `opens the command line ${where}`] as const,
      [m, "help.show", `opens the key list ${where}`] as const,
    ];
  }),
]);

export interface TrieNode {
  /** keyed by formatKey(chord) */
  children: Map<string, TrieNode>;
  action?: ActionDef;
  /** display text for pending() ("prefix", "g", ...) */
  label: string;
}

export interface Entry {
  /** as written in config */
  text: string;
  action: ActionDef;
  /** canonical concrete sequence, e.g. "ctrl+b c" */
  seq: string;
  chords: Chord[];
  labels: string[];
  layer: "keys" | "modal";
  /** the modes it is bound in, and `pdf` for normal mode's pdf context */
  modes: Set<KeymapTarget>;
  /** written in the user's config, not a default */
  user: boolean;
  /** [keys] only: where it is written, e.g. keys.new_tab[1] */
  path?: string;
  /**
   * [keys] only: the modes where a modal binding on the same sequence hides it; it is that
   * binding's fallback there (keymap `fallback`)
   */
  shadowed?: Set<KeymapTarget>;
}

/** An `[addons.keys]` target with the keys bound to it (keymap `addonKeys`). */
export interface AddonKey {
  name: string;
  target: AddonTarget;
  description: string;
  bindings: string[];
}

export class KeymapError extends Error {
  /** The message without path and suggestion, for callers that format those themselves. */
  declare detail: string;
  declare path: string;
  declare suggestion: string | undefined;

  /**
   * @param path         config path, e.g. keys.new_tab[1]
   */
  constructor(message: string, path: string, suggestion?: string) {
    super(`${path}: ${message}${suggestion ? ` (did you mean "${suggestion}"?)` : ""}`);
    this.name = "KeymapError";
    this.detail = message;
    this.path = path;
    this.suggestion = suggestion;
  }
}

function resolveOrThrow(text: string, path: string): ActionDef {
  const a = resolveActionName(text);
  if (a) return a;
  const why = removedAction(text);
  if (why) throw new KeymapError(`action "${text}" was removed: ${why}`, path);
  throw new KeymapError(`unknown action "${text}"`, path, suggestAction(text));
}

/**
 * The binding a `:` value stands for (docs/specs/firefox-keys.md decision 5): it runs the rest
 * as a command line, of one command or a chain of them. One definition per line, so the same line
 * bound in two modes is one row.
 * @param text   as written, `:firefox Tools:Downloads`
 */
function commandOrThrow(
  text: string,
  path: string,
  cache: Map<string, ActionDef>,
  commands: UserCommands,
): ActionDef {
  const line = text.replace(/^[\s:]+/, "").trim();
  // The whole chain, every step, when the config loads (docs/specs/command-chains.md
  // behaviour 3): the host's runner parses the same line the same way, with the same names.
  const parsed = parseChain(line, { commands });
  if (parsed.kind === "empty") throw new KeymapError("expected a command after :", path);
  if (parsed.kind === "error") {
    throw new KeymapError(parsed.error.message, path, parsed.error.suggestions[0]);
  }
  const shown = `:${line}`;
  let def = cache.get(shown);
  if (!def) {
    def = { name: shown, id: "cmdline.run", line, group: "Commands", description: shown };
    cache.set(shown, def);
  }
  return def;
}

/**
 * `[commands]` (docs/specs/command-chains.md behaviour 18): each value parsed whole when the
 * config loads, as a `:` binding's line is, and none naming another of them. config.ts has
 * checked the names and that each value is a string.
 */
function userCommandsOrThrow(commands: UserCommands) {
  for (const [name, value] of Object.entries(commands)) {
    const path = formatPath(["commands", name]);
    const parsed = parseUserCommand(value, { commands });
    if (parsed.kind === "empty") throw new KeymapError("expected a command", path);
    if (parsed.kind === "error") {
      throw new KeymapError(parsed.error.message, path, parsed.error.suggestions[0]);
    }
  }
}

/**
 * A prefix or leader written as a sequence (`ctrl+b ctrl+b`), which parseKey would read as one
 * chord with an odd modifier (#1273). A lone space is the space key.
 */
function oneChord(text: unknown, path: string, message: string) {
  if (typeof text === "string" && /\s/.test(text.trim())) {
    throw new KeymapError(`${message}, got ${JSON.stringify(text)}`, path);
  }
}

function notation<T>(fn: () => T, path: string): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof KeyNotationError) throw new KeymapError(e.message, path);
    /* c8 ignore next */
    throw e;
  }
}

function asList(v: unknown, path: string): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v;
  throw new KeymapError("expected a key string or a list of key strings", path);
}

const target = (mode: Mode, context: Context): KeymapTarget =>
  mode === "normal" && context === "pdf" ? "pdf" : mode;

/**
 * The modes a `[keys]` binding reaches, by its first key. A chord with ctrl, alt or meta, or a
 * function key (firefox-keys decision 7), works in every mode, as Firefox's own keys do. A leader
 * binding works in the side panel too: `<leader>n` closes what it opened (m3-workspaces 6); the
 * panel takes plain keys itself, so a leader there types nothing.
 */
function keysModes(first: BindingElement | undefined): KeymapTarget[] {
  const global =
    !!first &&
    ("special" in first
      ? first.special === "prefix"
      : first.ctrl || first.alt || first.meta || /^f\d+$/.test(first.key));
  if (global) return [...TARGETS];
  const leader = !!first && "special" in first && first.special === "leader";
  return leader ? ["normal", "panel", "pdf"] : ["normal", "pdf"];
}

/**
 * `a`, `a and b`, `a, b and c`.
 */
function listText(items: string[]) {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * A trie over `entries`, which hold one binding per sequence. Its labels are what the status bar
 * shows of a pending key, with macOS's modifier names when `mac` (displayChordText).
 */
function buildTrie(entries: readonly Entry[], mac: boolean): TrieNode {
  // Stryker disable next-line StringLiteral: only child nodes' labels are shown (dispatcher), never the root's
  const root: TrieNode = { children: new Map(), label: "" };
  for (const e of entries) {
    let node = root;
    e.chords.forEach((c, i) => {
      const k = formatKey(c);
      let next = node.children.get(k);
      if (!next) {
        next = { children: new Map(), label: displayChordText(e.labels[i]!, { mac }) };
        node.children.set(k, next);
      }
      node = next;
    });
    node.action = e.action;
  }
  return root;
}

/**
 * Why a page never gets esc or the prefix (docs/specs/site-unbind.md decision 3), after the key's
 * name: a page holding either would leave the user no key back to Vimma.
 */
const KEPT_KEYS = Object.freeze({
  esc: "stays Vimma's on every site: it leaves insert mode and a pending key",
  prefix: "stays Vimma's on every site: it reaches every other command",
});

/**
 * One `[sites."<host>"] unbind` entry or one `:siteunbind` argument, read as one key in the
 * notation `[keys]` uses, so that the file and the command accept the same keys
 * (docs/specs/site-unbind.md behaviour 2, 4 and 5; site-unbind-command.md decision 2). `key` is
 * the canonical chord (`ctrl+k`). Refused: text that does not parse (`notation`), esc and the
 * prefix, alone or first (`esc`, `prefix`, with the reason in `message`), and more than one key
 * (`sequence`, with each key in `keys`), because Vimma consumes a sequence's first key and the
 * page would never see the second (site-unbind decision 1).
 */
export function readSiteKey(
  text: string,
  { prefix, leader }: { prefix: Chord; leader: Chord },
):
  | { ok: true; key: string }
  | { ok: false; why: "notation" | "esc" | "prefix"; message: string }
  | { ok: false; why: "sequence"; keys: string[] } {
  let els: BindingElement[];
  try {
    els = parseBinding(text);
  } catch (e) {
    /* c8 ignore next */
    if (!(e instanceof KeyNotationError)) throw e;
    return { ok: false, why: "notation", message: e.message };
  }
  const keys = els.map((e) =>
    formatKey("special" in e ? (e.special === "prefix" ? prefix : leader) : e),
  );
  const first = keys[0]!;
  if (first === "esc") return { ok: false, why: "esc", message: KEPT_KEYS.esc };
  if (first === formatKey(prefix)) return { ok: false, why: "prefix", message: KEPT_KEYS.prefix };
  if (keys.length !== 1) return { ok: false, why: "sequence", keys };
  return { ok: true, key: first };
}

/**
 * @param options  `mac`: macOS's default keys (defaults.ts MAC_KEYS) and inventory; `placeOf`:
 *   with config.toml's imports (docs/specs/config-imports.md behaviour 12), the place in merge
 *   order of the file that holds a user binding, by its path (`["keys", name]`,
 *   `["modal", mode, text]`): a key bound in two files goes to the later file's action, without a
 *   warning, and two bindings of one file on one key stay an error
 */
export function compileKeymap(
  user: UserConfig = {},
  { mac = false, placeOf }: { mac?: boolean; placeOf?: (path: string[]) => number } = {},
) {
  const defKeys = defaultKeys({ mac });
  const defModal = DEFAULT_CONFIG.modal as Record<string, unknown>;
  const userKeys = user.keys ?? {};
  const userModal: Record<string, unknown> = user.modal ?? {};
  const userKeyNames = new Set(Object.keys(userKeys));
  const commandDefs = new Map<string, ActionDef>();
  const overridden = new Set<string>();

  const prefixText = (userKeys.prefix as string) ?? (defKeys.prefix as string);
  oneChord(prefixText, "keys.prefix", 'the prefix is one chord, such as "ctrl+b"');
  const prefix = notation(() => parseKey(prefixText), "keys.prefix");
  // Stryker disable next-line LogicalOperator: the default is true, so for an unset, true or false user value && gives the same on or off as ??
  const insertEditing = userModal.insert_editing ?? defModal.insert_editing;
  // The prefix must work in every mode (pdf-mode decision 5), and a text-field key is the
  // field's in insert, command and help mode: refused, as the setup's prefix step does (#1367).
  const field =
    insertEditing !== false &&
    insertEditChords({ mac }).find(([chord]) => chord === formatKey(prefix));
  if (field) {
    throw new KeymapError(
      `${field[0]} ${INSERT_EDIT_DOES[field[1]]} in text fields ([modal] insert_editing), where` +
        ` the prefix would not work: pick another chord, such as ${defKeys.prefix}`,
      "keys.prefix",
    );
  }
  const leaderText = (userModal.leader as string) ?? (defModal.leader as string);
  oneChord(leaderText, "modal.leader", 'the leader is one key, such as "space"');
  const leader = notation(() => parseKey(leaderText), "modal.leader");
  const timeoutMs = userModal.timeout_ms ?? defModal.timeout_ms;
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new KeymapError("must be a non-negative number of milliseconds", "modal.timeout_ms");
  }
  // A copy without a prototype, so that the host's lookups see only the file's names.
  const userCommands: UserCommands = Object.freeze(
    Object.assign(Object.create(null) as Record<string, string>, user.commands),
  );
  userCommandsOrThrow(userCommands);

  const concretise = (
    els: BindingElement[],
  ): { chords: Chord[]; labels: string[]; seq: string } => {
    const chords = els.map((e) =>
      "special" in e ? (e.special === "prefix" ? prefix : leader) : e,
    );
    const labels = els.map((e) => ("special" in e ? e.special : formatKey(e)));
    return { chords, labels, seq: chords.map(formatKey).join(" ") };
  };

  const entries: Entry[] = [];
  /** the modes each entry was bound in before any later table took one, for the way-out check */
  const boundIn = new Map<Entry, ReadonlySet<KeymapTarget>>();
  /** the line of each [modal.<mode>] binding the user wrote */
  const modalPath = new Map<Entry, string>();
  /** each [modal.<mode>] binding a user line replaced on its sequence, with that line */
  const replaced: [Entry, string][] = [];
  /** the [modal.pdf] bindings, which only the pdf context's own switch removes */
  const pdfTable = new Set<Entry>();
  /** the bindings a [modal.pdf] binding on the same sequence hid in the pdf context */
  const pdfShadowed = new Set<Entry>();
  /** each [keys] binding the user wrote, with placeOf's place of its file */
  const places = new Map<Entry, number>();

  // [keys] layer: user lists replace default lists per action (Herdr semantics).
  const keyTable: Record<string, string | string[]> = { ...defKeys };
  /** by action: the name the user's list in force is written under, its alias or its own */
  const writtenAs = new Map<string, string>();
  for (const [name, value] of Object.entries(userKeys)) {
    if (name === "prefix") continue;
    const path = formatPath(["keys", name]);
    const action = resolveOrThrow(name, path);
    asList(value, path);
    // An action listed under two of its names (#2460) has the later file's list, or the later
    // line's, as an action listed twice under one name across files has.
    const other = writtenAs.get(action.name);
    if (other && placeOf && placeOf(["keys", other]) > placeOf(["keys", name])) continue;
    if (other) delete keyTable[other];
    writtenAs.set(action.name, name);
    delete keyTable[action.name];
    keyTable[name] = value;
    overridden.add(action.name);
  }
  for (const [name, value] of Object.entries(keyTable)) {
    if (name === "prefix") continue;
    // Stryker disable next-line ArrayDeclaration,StringLiteral: the path only names an error, and the loop above already resolved every user name; defaults always resolve
    const action = resolveOrThrow(name, formatPath(["keys", name]));
    // Stryker disable next-line ArrayDeclaration,StringLiteral: the path only names an error, and the loop above already checked every user value; defaults are lists of strings
    asList(value, formatPath(["keys", name])).forEach((text, i) => {
      const path = formatPath(Array.isArray(value) ? ["keys", name, i] : ["keys", name]);
      const els = notation(() => parseBinding(text), path);
      const modes = keysModes(els[0]);
      const { chords, labels, seq } = concretise(els);
      entries.push({
        text,
        action,
        seq,
        chords,
        labels,
        layer: "keys",
        modes: new Set(modes),
        user: userKeyNames.has(name),
        path,
      });
      boundIn.set(entries.at(-1)!, new Set(modes));
      if (placeOf && userKeyNames.has(name)) places.set(entries.at(-1)!, placeOf(["keys", name]));
    });
  }
  // A key two files bind to different actions is the later file's, in the modes both bind it
  // in; the earlier action keeps its other keys (config-imports decision 4).
  for (const [u, pu] of places) {
    for (const [e, pe] of places) {
      if (pe >= pu || e.seq !== u.seq || e.action === u.action) continue;
      for (const m of u.modes) e.modes.delete(m);
    }
  }

  // [modal.<mode>] layer: user entries are merged over default entries per sequence.
  for (const key of Object.keys(userModal)) {
    if (["leader", "timeout_ms", "hint_chars", "hint_filter", "insert_editing"].includes(key)) {
      continue;
    }
    if (!isKeymapTable(key)) {
      throw new KeymapError(
        `unknown mode "${key}"`,
        formatPath(["modal", key]),
        TARGETS.find((m) => m[0] === key[0]),
      );
    }
  }
  for (const mode of TARGETS) {
    const bySeq = new Map<string, Entry>();
    const tables: [Record<string, unknown>, boolean][] = [
      [(defModal[mode] as Record<string, unknown> | undefined) ?? {}, false],
      [(userModal[mode] as Record<string, unknown> | undefined) ?? {}, true],
    ];
    for (const [table, isUser] of tables) {
      // In merge order, so that a later file's binding of a sequence replaces an earlier one's.
      const rows = Object.entries(table);
      if (isUser && placeOf) {
        const place = new Map(rows.map(([text]) => [text, placeOf(["modal", mode, text])]));
        rows.sort(([a], [b]) => place.get(a)! - place.get(b)!);
      }
      for (const [text, value] of rows) {
        const path = `modal.${mode}.${JSON.stringify(text)}`;
        if (typeof value !== "string") throw new KeymapError("expected an action name", path);
        const action = value.startsWith(":")
          ? commandOrThrow(value, path, commandDefs, userCommands)
          : resolveOrThrow(value, path);
        const { chords, labels, seq } = concretise(notation(() => parseBinding(text), path));
        // The prefix layer must work in every mode and context (pdf-mode decision 5).
        if (mode === "pdf" && chords[0] && formatKey(chords[0]) === formatKey(prefix)) {
          // A built-in key the user never wrote: the mistake is the prefix (#1273).
          if (!isUser && "prefix" in userKeys) {
            throw new KeymapError(
              `${JSON.stringify(text)} is a [modal.pdf] key by default (${action.name}), and the` +
                " prefix must work in every mode: pick a chord such as ctrl+a",
              "keys.prefix",
            );
          }
          throw new KeymapError("[modal.pdf] cannot bind the prefix", path);
        }
        const prev = bySeq.get(seq);
        if (isUser) {
          overridden.add(action.name);
          if (prev) overridden.add(prev.action.name);
          if (prev && prev.action !== action) replaced.push([prev, path]);
        } else if (prev && prev.action !== action) {
          throw new KeymapError(`"${text}" is already bound to ${prev.action.name}`, path);
        }
        const entry: Entry = {
          text,
          action,
          seq,
          chords,
          labels,
          layer: "modal",
          // Normal mode's bindings are the pdf context's too, under [modal.pdf].
          modes: new Set(mode === "normal" ? ["normal", "pdf"] : [mode]),
          user: isUser,
        };
        boundIn.set(entry, new Set(entry.modes));
        if (isUser) modalPath.set(entry, path);
        if (mode === "pdf") pdfTable.add(entry);
        bySeq.set(seq, entry);
      }
    }
    for (const e of bySeq.values()) {
      // A modal binding shadows a [keys] binding with the same sequence in its mode; normal's
      // shadows it in the pdf context too, and [modal.pdf] shadows normal's there.
      for (const k of entries) {
        if (k.seq !== e.seq) continue;
        if (mode === "pdf") {
          if (k.modes.delete("pdf")) pdfShadowed.add(k);
        } else if (k.layer === "keys") {
          for (const m of e.modes) {
            if (!k.modes.delete(m)) continue;
            (k.shadowed ??= new Set()).add(m);
          }
        }
      }
      entries.push(e);
    }
  }

  // Vim's text-field keys (docs/specs/key-handling-batch.md § 2, decision on ctrl+j and ctrl+m):
  // a default [keys] binding on one, such as ctrl+m (mute_tab) and ctrl+j (web_search), which
  // carry Firefox's meaning, is not bound in the modes that type into a text field, so the key
  // is the field's there, as in Vim. A binding the user added stays and wins, as for ctrl+w; one
  // that repeats the default (a config.toml copied from defaults.toml) is still the default.
  if (insertEditing !== false) {
    /** action name and sequence of each default [keys] binding */
    const defaults = new Set<string>();
    for (const [name, value] of Object.entries(defKeys)) {
      // Stryker disable next-line StringLiteral: no action is named prefix, so reading its chord as a binding adds an entry no binding matches
      if (name === "prefix") continue;
      // Stryker disable next-line ArrayDeclaration,StringLiteral: the path only names an error, and the built-in defaults always parse
      for (const text of asList(value, formatPath(["keys", name]))) {
        defaults.add(`${name} ${concretise(notation(() => parseBinding(text), name)).seq}`);
      }
    }
    for (const e of entries) {
      if (e.layer !== "keys" || !e.chords[0]) continue;
      if (e.user && !defaults.has(`${e.action.name} ${e.seq}`)) continue;
      if (!insertEditCommand(formatKey(e.chords[0]), { mac })) continue;
      for (const m of TEXT_FIELD_MODES) {
        e.modes.delete(m);
        e.shadowed?.delete(m);
      }
    }
  }

  // [unbind] all and `<mode> = "all"` (docs/specs/unbind-all.md behaviours 1, 2 and 5, design 1):
  // every default binding leaves the modes they name, after both layers are built, so that
  // shadowing and the text-field rule above ran on the same entries as without the switch.
  const unbind = user.unbind ?? {};
  if (unbind.all !== undefined && typeof unbind.all !== "boolean") {
    throw new KeymapError("expected true or false", "unbind.all");
  }
  /** the modes the switch clears */
  const cleared = new Set<KeymapTarget>(unbind.all === true ? TARGETS : []);
  for (const [mode, value] of Object.entries(unbind)) {
    if (value !== "all") continue;
    if (!isKeymapTable(mode)) {
      throw new KeymapError(`unknown mode "${mode}"`, formatPath(["unbind", mode]));
    }
    cleared.add(mode);
  }
  /** each default binding the switch left in a mode as that mode's way out */
  const kept = new Set<Entry>();
  if (cleared.size) {
    /** whether the switch takes a default binding from mode `m` (behaviour 2) */
    const off = (e: Entry, m: KeymapTarget) =>
      !e.user &&
      // Normal mode's switch reaches its share of the PDF viewer, the pdf context's switch only
      // what [modal.pdf] adds.
      (m === "pdf" ? cleared.has(pdfTable.has(e) ? "pdf" : "normal") : cleared.has(m));
    /** each default binding taken from a mode, which a way out may give back */
    const taken: [Entry, KeymapTarget][] = [];
    for (const e of entries) {
      for (const m of [...e.modes]) {
        if (!off(e, m)) continue;
        e.modes.delete(m);
        e.shadowed?.delete(m);
        taken.push([e, m]);
      }
    }
    // Behaviour 3: a binding the file writes, or a default the switch leaves, that a removed
    // default on the same sequence hid, is bound again where nothing else holds that sequence.
    const free = (seq: string, m: KeymapTarget) =>
      !entries.some((o) => o.seq === seq && o.modes.has(m));
    for (const e of entries) {
      for (const m of [...(e.shadowed ?? [])]) {
        if (off(e, m) || !free(e.seq, m)) continue;
        e.shadowed!.delete(m);
        e.modes.add(m);
      }
      if (pdfShadowed.has(e) && boundIn.get(e)?.has("pdf") && !off(e, "pdf")) {
        if (free(e.seq, "pdf")) e.modes.add("pdf");
      }
    }
    // Behaviour 5: a way out keeps its default keys in a mode only while no key the file wrote
    // runs it there; otherwise the file's key is the only one. A default key another binding
    // now holds is not given back.
    const keepIn = new Set<string>();
    for (const [mode, id] of WAYS_OUT) {
      if (!entries.some((e) => e.user && e.action.id === id && e.modes.has(mode))) {
        keepIn.add(`${mode} ${id}`);
      }
    }
    for (const [e, m] of taken) {
      if (!keepIn.has(`${m} ${e.action.id}`) || !free(e.seq, m)) continue;
      e.modes.add(m);
      kept.add(e);
    }
  }
  /** by name, the actions whose keys the file writes: the only ones `*` marks under the switch */
  const written = new Set([
    ...writtenAs.keys(),
    ...entries.filter((e) => e.user).map((e) => e.action.name),
  ]);

  // [unbind] lists
  for (const [mode, list] of Object.entries(unbind)) {
    if (mode === "all" || list === "all") continue;
    const path = formatPath(["unbind", mode]);
    if (!isKeymapTable(mode)) throw new KeymapError(`unknown mode "${mode}"`, path);
    asList(list, path).forEach((text, i) => {
      const els = notation(() => parseBinding(text), formatPath(["unbind", mode, i]));
      const { seq } = concretise(els);
      for (const e of entries) {
        if (e.seq !== seq || !e.modes.delete(mode)) continue;
        // Unbound in normal mode is unbound in its pdf context too.
        if (mode === "normal") e.modes.delete("pdf");
        overridden.add(e.action.name);
      }
    });
  }

  /** the chords [firefox] enable gives back to Firefox */
  const givenBack = new Set<string>();
  // [firefox] enable gives a chord back to Firefox (docs/specs/firefox-keys.md decision 9): the
  // default bindings on it go, in every mode. A modal default goes only when it is that Firefox
  // key's own action (normal-mode esc is stop_loading); the side panel's esc stays the panel's.
  // A binding the user wrote cannot be dropped silently, so it is an error at the enable line.
  asList(user.firefox?.enable ?? [], "firefox.enable").forEach((text, i) => {
    const path = formatPath(["firefox", "enable", i]);
    const chord = formatKey(notation(() => parseKey(text), path));
    givenBack.add(chord);
    const firefoxActions = new Set(
      firefoxShortcuts({ mac })
        .filter((r) => r.chord === chord && r.action)
        .map((r) => r.action),
    );
    for (const e of entries) {
      if (e.modes.size === 0 || formatKey(e.chords[0]!) !== chord) continue;
      if (e.user) {
        const table = e.layer === "keys" ? "keys" : `modal.${[...e.modes][0]}`;
        throw new KeymapError(
          `${chord} is bound to ${e.action.name} in [${table}]; unbind it or drop it here`,
          path,
        );
      }
      // The suggestion keys count as the chord's own (page-suggestions decision 8): enable asks
      // for the key as Firefox runs it, everywhere.
      if (
        e.layer === "keys" ||
        firefoxActions.has(e.action.name) ||
        (SUGGESTION_ACTIONS as ReadonlySet<unknown>).has(e.action.id)
      ) {
        e.modes.clear();
        e.shadowed?.clear();
      }
    }
  });

  // A [keys] binding the user wrote wins over a default [keys] binding of the same sequence, in
  // the modes both are bound in, with a warning (#1633): a newer Vimma's new default key must not
  // refuse a config.toml that already uses that key. The default action keeps its other keys.
  /** each user binding and the default it took a key from */
  const taken: [Entry, Entry][] = [];
  for (const u of entries) {
    if (u.layer !== "keys" || !u.user) continue;
    for (const d of entries) {
      if (d.layer !== "keys" || d.user || d.seq !== u.seq || d.action === u.action) continue;
      let lost = false;
      // A mode where a modal binding shadows both is still lost: there `fallback` runs the
      // [keys] binding, which must be the user's.
      for (const m of [...u.modes, ...(u.shadowed ?? [])]) {
        if (d.modes.delete(m)) lost = true;
        if (d.shadowed?.delete(m)) lost = true;
      }
      if (lost) taken.push([u, d]);
    }
  }

  // [addons.keys] (docs/specs/keyboard-logins.md behaviour 12, decision 10): each entry is a
  // binding of addons.run whose add-on and command come from its key in config.toml, fixed here;
  // nothing typed later and no page supplies them. It reaches the modes a [keys] binding of the
  // same key does. It is read after every other table, so that a key another binding has, in any
  // of those modes, is refused at the entry and names that binding: only that binding is dropped,
  // and the other bindings, its own included, stand.
  /** by name, in config order */
  const addonDefs = new Map<string, ActionDef & { addon: AddonTarget }>();
  const addonRefused: { path: string; message: string }[] = [];
  for (const [key, value] of Object.entries(user.addons?.keys ?? {})) {
    const at = formatPath(["addons", "keys", key]);
    const read = parseAddonTarget(key);
    if ("error" in read) throw new KeymapError(read.error, at);
    const list = asList(value, at);
    const text = addonTargetText(read.target);
    // `<id>` and `<id>/_execute_action` are one target, so one row with the keys of both.
    const name = `addon:${text}`;
    let def = addonDefs.get(name);
    if (!def) {
      const { id, command } = read.target;
      def = Object.freeze({
        name,
        id: "addons.run",
        group: ADDONS_GROUP,
        description: command === null ? `Open the popup of ${id}` : `Run ${command} of ${id}`,
        addon: read.target,
      });
      addonDefs.set(name, def);
    }
    const action = def;
    list.forEach((binding, i) => {
      const path = Array.isArray(value) ? formatPath(["addons", "keys", key, i]) : at;
      const els = notation(() => parseBinding(binding), path);
      const modes = keysModes(els[0]);
      const { chords, labels, seq } = concretise(els);
      // The prefix or the leader alone would put the add-on on the node every other binding
      // starts from: after it, only the timeout would tell the two apart.
      const kept = seq === formatKey(prefix) ? "prefix" : seq === formatKey(leader) ? "leader" : "";
      if (kept) {
        const message = `${JSON.stringify(binding)} is the ${kept}, which must reach every other key`;
        addonRefused.push({ path, message });
        return;
      }
      const other = entries.find(
        (e) => e.seq === seq && e.action !== action && modes.some((m) => e.modes.has(m)),
      );
      if (other) {
        const message = `${JSON.stringify(binding)} is already bound to ${other.action.name}`;
        addonRefused.push({ path, message });
        return;
      }
      if (givenBack.has(formatKey(chords[0]!))) {
        const message = `${JSON.stringify(binding)} is given back to Firefox in [firefox] enable`;
        addonRefused.push({ path, message });
        return;
      }
      entries.push({
        text: binding,
        action,
        seq,
        chords,
        labels,
        // Stryker disable next-line StringLiteral: the later readers of layer test for "modal" (listBindings) or with shadowed (fallback), which an add-on entry never is or has
        layer: "keys",
        modes: new Set(modes),
        // Stryker disable next-line BooleanLiteral: add-on entries are added after every check that reads user
        user: true,
        path,
      });
    });
  }

  // Build one trie per mode and one for the pdf context; detect conflicts within each.
  const tries: Record<string, TrieNode> = {};
  const perMode: Record<string, Entry[]> = {};
  for (const mode of TARGETS) {
    const seen = new Map<string, Entry>();
    for (const e of entries) {
      if (!e.modes.has(mode)) continue;
      const prev = seen.get(e.seq);
      // No conflict is first found in the pdf context: an entry there is either [modal.pdf]'s,
      // one per sequence and shadowing every other there, or also bound in normal mode, which is
      // checked first (TARGETS lists "pdf" last), so the message never names the pdf context.
      if (prev && prev.action !== e.action) {
        throw new KeymapError(
          `"${e.text}" is already bound to ${prev.action.name} in ${mode} mode`,
          `keys.${e.action.name}`,
        );
      }
      if (!prev) seen.set(e.seq, e);
    }
    perMode[mode] = [...seen.values()];
    tries[mode] = buildTrie(perMode[mode]!, mac);
  }

  for (const [mode, id, does] of WAYS_OUT) {
    if (perMode[mode]!.some((e) => e.action.id === id)) continue;
    throw wayOutLost(mode, id, does);
  }

  /**
   * The error for a way out left with no key in `mode` (docs/specs/unbind-all.md behaviour 6),
   * at the line that took its last key: an [unbind] entry, a binding of the same key to another
   * action, a [keys] binding that took it, a [firefox] enable entry or the action's own [keys]
   * list. When several keys went, the line of the last one the defaults list is named.
   */
  function wayOutLost(mode: KeymapTarget, id: string, does: string) {
    const action = resolveOrThrow(id, "");
    const table = action.name in defKeys ? "[keys]" : `[modal.${mode}]`;
    // Normal mode's [unbind] list takes a key from its pdf context too.
    const unbindModes = mode === "pdf" ? ["pdf", "normal"] : [mode];
    const fix = `bind ${action.name} to another key in ${table} first`;
    let found: { message: string; path: string } | undefined;
    const had = entries.filter((e) => e.action === action && boundIn.get(e)?.has(mode));
    for (const [prev] of replaced) {
      if (prev.action === action && boundIn.get(prev)?.has(mode)) had.push(prev);
    }
    for (const e of had) {
      const at = (path: string) =>
        (found = { message: `${e.text} is the only key that ${does}; ${fix}`, path });
      const over = replaced.find(([prev]) => prev === e);
      if (over) {
        at(over[1]);
        continue;
      }
      const unbound = unbindModes.flatMap((m) => {
        const list = user.unbind?.[m];
        if (!Array.isArray(list)) return [];
        const i = list.findIndex(
          (text) => typeof text === "string" && concretise(parseBinding(text)).seq === e.seq,
        );
        return i < 0 ? [] : [formatPath(["unbind", m, i])];
      });
      if (unbound[0]) {
        at(unbound[0]);
        continue;
      }
      const shadow = entries.find(
        (o) => o !== e && o.user && o.seq === e.seq && boundIn.get(o)?.has(mode),
      );
      const took = taken.find(([, d]) => d === e)?.[0];
      const by = took ?? shadow;
      if (by) {
        at(by.path ?? modalPath.get(by)!);
        continue;
      }
      // The file's own key, which a default of the mode's table runs instead.
      const hidden = entries.find((o) => o !== e && o.seq === e.seq && o.modes.has(mode));
      if (e.user && e.path && hidden) {
        const where = `[modal.${mode === "pdf" && hidden.modes.has("normal") ? "normal" : mode}]`;
        found = {
          message: `${e.text} is ${hidden.action.name} in ${where}, so no key ${does}; ${fix}`,
          path: e.path,
        };
        continue;
      }
      const enable = asList(user.firefox?.enable ?? [], "firefox.enable").findIndex(
        (text) => formatKey(parseKey(text)) === formatKey(e.chords[0]!),
      );
      if (enable >= 0) at(formatPath(["firefox", "enable", enable]));
    }
    const written = writtenAs.get(action.name);
    if (!found && written) {
      const key = asList(defKeys[action.name] ?? [], "")[0] ?? action.name;
      found = {
        message: `${key} is the only key that ${does}; ${fix}`,
        path: formatPath(["keys", written]),
      };
    }
    const { message, path } = found ?? {
      message: `no key ${does}; ${fix}`,
      path: formatPath(["unbind", mode]),
    };
    return new KeymapError(message, path);
  }

  // [sites."<host>"] unbind (docs/specs/site-unbind.md): each table's first keys, which the
  // page gets in normal and insert mode instead of every binding they start.
  const siteRules = new Map<string, { match: string; keys: Set<string> }>();
  for (const [match, table] of Object.entries(user.sites ?? {})) {
    const keys = new Set<string>();
    const at = ["sites", match, "unbind"];
    const list = table?.unbind ?? [];
    if (!Array.isArray(list)) throw new KeymapError("expected a list of keys", formatPath(at));
    list.forEach((text, i) => {
      const path = formatPath([...at, i]);
      if (typeof text !== "string") throw new KeymapError("expected a string", path);
      const read = readSiteKey(text, { prefix, leader });
      if (read.ok) keys.add(read.key);
      else if (read.why === "notation") throw new KeymapError(read.message, path);
      else if (read.why === "sequence") {
        const first = read.keys[0]!;
        throw new KeymapError(
          `must be one key: on a site, "${first}" gives the page ${first} and every sequence it starts`,
          path,
        );
      } else
        throw new KeymapError(`${read.why === "esc" ? "esc" : "the prefix"} ${read.message}`, path);
    });
    siteRules.set(match, { match, keys });
  }
  const rules = [...siteRules.values()];
  const anyUnbound = rules.some((r) => r.keys.size > 0);
  /** built on first use (decision 6), keyed by mode and host */
  const siteTries = new Map<string, TrieNode>();

  const listBindings = (
    name: string,
    show: (text: string) => string,
    only?: ReadonlySet<Entry>,
  ): string[] => {
    const out: string[] = [];
    for (const e of entries) {
      if (e.action.name !== name || e.modes.size === 0 || (only && !only.has(e))) continue;
      const mode = [...e.modes][0]!;
      const keys = show(e.text);
      const text = e.layer === "modal" && mode !== "normal" ? `${keys} [${mode}]` : keys;
      if (!out.includes(text)) out.push(text);
    }
    return out;
  };

  // Named once every key is taken, so a default that loses two keys never lists one as kept.
  const takenWarnings = taken.map(([u, d]) => {
    const name = d.action.name;
    overridden.add(name);
    const kept = listBindings(name, (text) => text);
    return {
      path: u.path!,
      message: kept.length
        ? `"${u.text}" takes ${name}'s default key; ${name} keeps ${listText(kept)}`
        : `"${u.text}" takes ${name}'s default key, so ${name} has no key:` +
          " bind it under [keys] to get it back",
    };
  });
  const warnings = [...takenWarnings, ...addonRefused];

  return {
    prefix,
    leader,
    /** macOS's keys and names: what displayBinding and displayKey take as `mac` */
    mac,
    timeoutMs,
    /**
     * Each default key a [keys] binding of the user's took, at that binding's path (#1633), and
     * each `[addons.keys]` binding left out because another binding has its key.
     */
    warnings,
    /**
     * The trie a key is looked up in: the mode's, or the pdf context's in normal mode; on a site
     * that `site()` named, without the keys it unbinds (docs/specs/site-unbind.md).
     */
    trie: (mode: Mode, context: Context = "page", site: string | null = null): TrieNode => {
      const base = tries[target(mode, context)]!;
      // Decision 2: only where keys go to the page; Vimma's modes and the PDF viewer keep theirs.
      if (site === null || context !== "page" || (mode !== "normal" && mode !== "insert")) {
        return base;
      }
      const rule = siteRules.get(site);
      if (!rule || rule.keys.size === 0) return base;
      const key = `${mode} ${site}`;
      let trie = siteTries.get(key);
      if (!trie) {
        const kept = perMode[mode]!.filter((e) => !rule.keys.has(formatKey(e.chords[0]!)));
        trie = buildTrie(kept, mac);
        siteTries.set(key, trie);
      }
      return trie;
    },
    /**
     * Whether some `[sites]` table unbinds a key: without one, the host need not read a page's
     * host on every key (decision 6).
     */
    hasSiteUnbinds: () => anyUnbound,
    /**
     * Whether `site` (from `site()`) gives the page `key` (canonical chord, `ctrl+w`), so that
     * Vimma neither runs a binding on it nor edits a field with it (decision 9).
     */
    unbinds: (site: string | null, key: string) =>
      site !== null && !!siteRules.get(site)?.keys.has(key),
    /**
     * The `[sites."<host>"]` table, as written, whose `unbind` applies on `host` (a page's
     * `URL.hostname`), or null: none matches, or the most specific match unbinds nothing.
     */
    site: (host: string): string | null => {
      // Stryker disable next-line LogicalOperator: a shortcut only; with no keys unbound, or no host (matchSiteRule skips an empty table name), no rule with keys matches
      if (!anyUnbound || !host) return null;
      const rule = matchSiteRule(host, rules);
      return rule && rule.keys.size > 0 ? rule.match : null;
    },
    /**
     * One `:siteunbind` argument read as config.toml reads an `unbind` entry, with this keymap's
     * prefix and leader (readSiteKey).
     */
    siteKey: (text: string) => readSiteKey(text, { prefix, leader }),
    /** Every `[sites."<host>"]` table, as written, in file order. */
    siteTables: () => [...siteRules.keys()],
    /**
     * The keys `table` (as written) gives the page, canonical, in the order listed.
     */
    siteKeys: (table: string): string[] => [...(siteRules.get(table)?.keys ?? [])],
    /** What it was compiled from, for withSiteUnbinds. */
    source: Object.freeze({ user, mac }),
    // Stryker disable next-line StringLiteral: only "pdf" picks another trie (target), so any other default reads the page's
    sequences: (mode: Mode, context: Context = "page") =>
      perMode[target(mode, context)]!.map((e) => ({
        seq: e.seq,
        name: e.action.name,
      })),
    /**
     * Binding texts as written in config. Modal bindings outside normal mode carry their mode.
     */
    bindingsFor: (name: string) => listBindings(name, (text) => text),
    /**
     * The first key of every binding not written with `prefix`, in any mode, with the action
     * it runs (the first found): a chord the prefix cannot also be, since the prefix would take
     * it from that action (docs/specs/setup-v2.md decision 21). Bindings written with `prefix`
     * move with it, and an unbound one is no longer the action's.
     */
    keysOutsidePrefix: (): Map<string, string> => {
      const out = new Map<string, string>();
      for (const e of entries) {
        const first = e.chords[0];
        if (!first || e.modes.size === 0 || e.labels[0] === "prefix") continue;
        const key = formatKey(first);
        if (!out.has(key)) out.set(key, e.action.name);
      }
      return out;
    },
    /**
     * The keys a user presses for each binding, for help and listings: `prefix+b` shows as
     * `ctrl+b b` with this keymap's prefix and leader (displayBinding). Modal bindings outside
     * normal mode carry their mode: `esc [panel]`.
     */
    keysFor: (name: string) =>
      listBindings(name, (text) => displayBinding(text, { prefix, leader, mac })),
    /**
     * The keys of an action that run it in `mode` (or the pdf context), as keysFor shows them but
     * without their mode, in the order the defaults and the file list them: what a footer or a
     * notice names (docs/specs/unbind-all.md behaviour 11).
     */
    keysIn: (name: string, mode: KeymapTarget, context: Context = "page"): string[] =>
      perMode[mode === "pdf" ? "pdf" : target(mode as Mode, context)]!.filter(
        (e) => e.action.name === name,
      ).map((e) => displayBinding(e.text, { prefix, leader, mac })),
    /**
     * How a notice tells the user to run an action from normal mode: its first key there, else
     * the `:` command that runs it without an argument, else null (behaviour 11), so that a
     * notice never names a default key that no longer works.
     */
    howToRun: (name: string): string | null => {
      const e = perMode.normal!.find((x) => x.action.name === name);
      if (e) return displayBinding(e.text, { prefix, leader, mac });
      const id = resolveActionName(name)?.id;
      const cmd = COMMANDS.find((c) => c.action === id && c.argument !== "required");
      return cmd ? `:${cmd.name}` : null;
    },
    /**
     * What prefix and leader stand for, e.g. `prefix = ctrl+b · leader = space`. The leader is
     * named only when a live binding uses it: none of the defaults do.
     */
    legend: () =>
      entries.some((e) => e.modes.size > 0 && e.labels.includes("leader"))
        ? `prefix = ${displayKey(prefix, { mac })} · leader = ${displayKey(leader, { mac })}`
        : `prefix = ${displayKey(prefix, { mac })}`,
    /**
     * Whether config.toml changed an action's keys. With `all = true` (docs/specs/unbind-all.md
     * behaviour 10) every other action differs from its default, so only the actions whose keys
     * the file writes count; a per-mode switch leaves the other modes' defaults to compare with.
     */
    isOverridden: (name: string) =>
      unbind.all === true ? written.has(name) : overridden.has(name),
    /**
     * The modes `[unbind]` clears of their defaults: `"all"` for `all = true`, else the modes set
     * to `"all"`, in mode order; null when none is.
     */
    defaultsOff: (): "all" | KeymapTarget[] | null =>
      unbind.all === true ? "all" : cleared.size ? TARGETS.filter((m) => cleared.has(m)) : null,
    /**
     * The default keys of an action that stayed under the switch as a way out (behaviour 5), as
     * keysFor shows them: the overlay marks them `(kept)`.
     */
    keptKeys: (name: string) =>
      listBindings(name, (text) => displayBinding(text, { prefix, leader, mac }), kept),
    /**
     * The [keys] binding a modal binding on `seq` hides in `mode`, or null: what a suggestion key
     * runs outside a list (docs/specs/page-suggestions.md decision 6).
     * @param seq  canonical sequence, `ctrl+p`
     */
    fallback: (mode: Mode, seq: string): ActionDef | null =>
      entries.find((e) => e.layer === "keys" && e.seq === seq && e.shadowed?.has(mode))?.action ??
      null,
    /**
     * `[commands]`: each name and the line it runs, which the command line and the `:`
     * bindings' runner pass to parseChain (docs/specs/command-chains.md decision 17).
     */
    userCommands: (): UserCommands => userCommands,
    /**
     * The `:` bindings, one per command line, in config order: the overlay's Commands group.
     */
    commands: (): { line: string; bindings: string[]; name: string }[] =>
      [...commandDefs.values()]
        .map((d) => ({
          line: d.description,
          bindings: listBindings(d.name, (t) => displayBinding(t, { prefix, leader, mac })),
          name: d.name,
        }))
        .filter((c) => c.bindings.length > 0),
    /**
     * The `[addons.keys]` entries that bind a key, one per target, in config order: the
     * overlay's rows in the Add-ons group (docs/specs/keyboard-logins.md behaviour 12).
     */
    addonKeys: (): AddonKey[] =>
      [...addonDefs.values()]
        .map((d) => ({
          name: d.name,
          target: d.addon,
          description: d.description,
          bindings: listBindings(d.name, (t) => displayBinding(t, { prefix, leader, mac })),
        }))
        .filter((k) => k.bindings.length > 0),
  };
}

export type Keymap = ReturnType<typeof compileKeymap>;

/**
 * A keymap that `compile` makes at the first read of any of its members, once. A window starts
 * with the built-in keymap, but config.toml's, read before the window's document has loaded,
 * normally replaces it before any key: compiling it at the start cost about 15 ms before the
 * first paint, for nothing. A key pressed before config.toml is read still gets it.
 */
export function lazyKeymap(compile: () => Keymap): Keymap {
  let keymap: Keymap | null = null;
  const real = () => (keymap ??= compile());
  return new Proxy({} as Keymap, {
    get: (_, name) => Reflect.get(real(), name),
    has: (_, name) => Reflect.has(real(), name),
  });
}

/**
 * `keymap` with more keys given to the page per table (`:siteunbind` until restart,
 * docs/specs/site-unbind-command.md decision 4): each table's keys join the file's list for it,
 * or make a table of their own, so that they follow the file's rules exactly. A key that
 * config.toml has since made the prefix (or that this keymap refuses for another reason) is
 * left out, so a reload of config.toml never fails on a key given earlier.
 * @param keymap  config.toml's
 * @param extra  canonical keys by table
 */
export function withSiteUnbinds(
  keymap: Keymap,
  extra: ReadonlyMap<string, readonly string[]>,
): Keymap {
  if (extra.size === 0) return keymap;
  const { user, mac } = keymap.source;
  // Without a prototype, a table named after a page's host such as `__proto__` is an own key
  // like any other: on a plain object, assigning it would set the copy's prototype instead.
  const sites: NonNullable<UserConfig["sites"]> = Object.assign(Object.create(null), user.sites);
  for (const [table, all] of extra) {
    const keys = all.filter((k) => keymap.siteKey(k).ok);
    if (keys.length === 0) continue;
    const had = sites[table];
    sites[table] = { ...had, unbind: [...(had?.unbind ?? []), ...keys] };
  }
  return compileKeymap({ ...user, sites }, { mac });
}

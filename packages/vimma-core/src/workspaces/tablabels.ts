/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Tab rename (`prefix+shift+t`, spec m2-core-logic): a label override per tab id, and the label
 * every view shows (rename > a tab rule's name > title > URL). Persisted as the optional
 * `tabLabels` field of the state snapshot (schema v1, additive). No-ops return the input itself.
 */
import { graphemes } from "../text/textwidth.ts";

export type TabLabels = Readonly<Record<string, string>>;

export const MAX_TAB_LABEL = 100;

/** The snapshot field that carries the labels. */
export const TAB_LABELS_FIELD = "tabLabels";

export type TabLabelWarning = { path: string; message: string };

const EMOJI_START = /^\p{Extended_Pictographic}/u;

/**
 * The label as stored and shown. Format characters (`\p{Cf}`: bidi overrides and isolates, zero
 * width spaces, BOM, tags) are removed, except inside an emoji sequence (ZWJ, tag flags), so a
 * label cannot be invisible or reorder its neighbours. Control characters and whitespace runs
 * become one space; trimmed; at most MAX_TAB_LABEL grapheme clusters.
 */
export function normalizeTabLabel(text: string): string {
  return cutTabLabel(flatten(text).trim());
}

/** normalizeTabLabel before the trim and the cut: format characters out, runs as one space. */
function flatten(text: string): string {
  const visible = graphemes(String(text))
    .map(({ segment }) => (EMOJI_START.test(segment) ? segment : segment.replace(/\p{Cf}/gu, "")))
    .join("");
  return visible.replace(/[\s\p{Cc}]+/gu, " ");
}

/** `text` cut at MAX_TAB_LABEL grapheme clusters, without a space left at the cut. */
function cutTabLabel(text: string): string {
  const cut = graphemes(text)[MAX_TAB_LABEL];
  return cut ? text.slice(0, cut.index).trimEnd() : text;
}

/**
 * A `[[tab_rules]]` rule's `prefix`, `suffix` or `label` (docs/specs/tab-colors.md, decision 22),
 * cleaned as a rename is, but not cut: the one space at the end of a prefix and at the start of
 * a suffix is kept, as it separates the tag from the title. "" when only spaces are left.
 */
export function cleanTabRuleText(text: string, key: "prefix" | "suffix" | "label"): string {
  const flat = flatten(text);
  // Text with nothing visible flattens to spaces, which each trim below removes whole.
  if (key === "prefix") return flat.trimStart();
  return key === "suffix" ? flat.trimEnd() : flat.trim();
}

/**
 * A tab's name from a `[[tab_rules]]` rule (docs/specs/tab-colors.md, behaviour 16): fixed text
 * before or after the page's title, or in its place.
 */
export type TabName = {
  readonly prefix?: string;
  readonly suffix?: string;
  readonly label?: string;
};

function freeze(labels: Record<string, string>): TabLabels {
  return Object.freeze(labels);
}

/**
 * Sets a tab's label; a label that normalises to "" clears it.
 */
export function setTabLabel(labels: TabLabels, tabId: string, text: string): TabLabels {
  const label = normalizeTabLabel(text);
  if (!label) return clearTabLabel(labels, tabId);
  if (labels[tabId] === label) return labels;
  return freeze({ ...labels, [tabId]: label });
}

export function clearTabLabel(labels: TabLabels, tabId: string): TabLabels {
  if (!Object.hasOwn(labels, tabId)) return labels;
  return freeze(Object.fromEntries(Object.entries(labels).filter(([id]) => id !== tabId)));
}

export function tabLabel(labels: TabLabels, tabId: string): string | undefined {
  return Object.hasOwn(labels, tabId) ? labels[tabId] : undefined;
}

/**
 * Drops labels of tabs that no longer exist.
 */
export function pruneTabLabels(labels: TabLabels, liveTabIds: Iterable<string>): TabLabels {
  const live = new Set(liveTabIds);
  const kept = Object.entries(labels).filter(([id]) => live.has(id));
  return kept.length === Object.keys(labels).length ? labels : freeze(Object.fromEntries(kept));
}

/**
 * What the status bar, picker and side panel show: rename > the name of the tab's rule >
 * non-blank title > URL > "New Tab". A rename is shown bare; a rule's `prefix` and `suffix` go
 * around the title, or the URL while there is none, and the joined name is cut as a rename is
 * (docs/specs/tab-colors.md, behaviours 17 and 21).
 */
export function displayLabel({
  label,
  title,
  url,
  name,
}: {
  label?: string | null;
  title?: string | null;
  url?: string | null;
  name?: TabName | null;
}): string {
  if (label) return label;
  const page = title && title.trim() ? title : url || "";
  if (name && page) {
    if (name.label) return name.label;
    return cutTabLabel(`${name.prefix ?? ""}${page}${name.suffix ?? ""}`);
  }
  return page || "New Tab";
}

/**
 * Plain JSON for the snapshot's `tabLabels` field, keys sorted; undefined when there are none,
 * so a snapshot without renames is unchanged.
 */
export function writeTabLabels(labels: TabLabels): Record<string, string> | undefined {
  const keys = Object.keys(labels).sort();
  if (!keys.length) return undefined;
  return Object.fromEntries(keys.map((k) => [k, labels[k]!]));
}

/**
 * Reads the snapshot's `tabLabels` field (undefined = no renames) leniently, so a bad label never
 * fails a session restore: entries for unknown tabs or with non-string or empty values are dropped,
 * labels that are not normalised are normalised, and each such fix is reported as a warning.
 * @param tabIds every tab in the snapshot
 */
export function readTabLabels(
  raw: unknown,
  tabIds: ReadonlySet<string>,
): { labels: TabLabels; warnings: TabLabelWarning[] } {
  const warnings: TabLabelWarning[] = [];
  if (raw === undefined) return { labels: freeze({}), warnings };
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    warnings.push({ path: TAB_LABELS_FIELD, message: "not an object of tab id → label; ignored" });
    return { labels: freeze({}), warnings };
  }
  const kept: [string, string][] = [];
  for (const [id, value] of Object.entries(raw)) {
    const path = `${TAB_LABELS_FIELD}[${JSON.stringify(id)}]`;
    if (!tabIds.has(id)) {
      warnings.push({ path, message: "not a tab of this snapshot; dropped" });
      continue;
    }
    const label = typeof value === "string" ? normalizeTabLabel(value) : "";
    if (!label) {
      warnings.push({ path, message: "not a non-empty string; dropped" });
      continue;
    }
    if (label !== value) warnings.push({ path, message: "not normalised; normalised" });
    kept.push([id, label]);
  }
  return { labels: freeze(Object.fromEntries(kept)), warnings };
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The add-on picker (`prefix+e`, `:addons`) and `:addon <name>` (docs/specs/addon-manager.md):
 * which add-ons are listed, a row's text, the best name match and the remove question with its
 * stale-answer check. The host reads AddonManager into AddonRecords; nothing here knows Firefox.
 */
import { addonLabel } from "./addon-run.ts";
import { filterItems } from "./picker.ts";

/** What the host reads from one AddonManager add-on. */
export type AddonRecord = {
  id: string;
  name: string;
  version: string;
  /** "extension", "theme", "dictionary", ... */
  type: string;
  /** not user-disabled (it may still be inactive: blocked) */
  enabled: boolean;
  isSystem: boolean;
  isBuiltin: boolean;
  hidden: boolean;
  /** may run in private windows */
  privateAllowed: boolean;
  /** an update is waiting */
  update: boolean;
};
export type AddonItem = {
  kind: "addon";
  addonId: string;
  /** the name as shown (addonLabel): its id when the name shows as nothing */
  display: string;
  version: string;
  enabled: boolean;
  privateAllowed: boolean;
  update: boolean;
  /** never: no add-on is "the current one" */
  active: boolean;
};

/** Listed: an extension that is not a system, built-in or hidden add-on (spec decision 3). */
export function isListedAddon(a: AddonRecord) {
  return a.type === "extension" && !a.isSystem && !a.isBuiltin && !a.hidden;
}

/** The picker's rows: the listed add-ons, by name as shown (case-insensitive), then id. */
export function addonItems(records: readonly AddonRecord[]): AddonItem[] {
  const key = (a: AddonRecord) => addonLabel(a.name, a.id).toLocaleLowerCase();
  return records
    .filter(isListedAddon)
    .sort((a, b) => key(a).localeCompare(key(b)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((a): AddonItem =>
      Object.freeze({
        kind: "addon",
        addonId: a.id,
        display: addonLabel(a.name, a.id),
        version: a.version,
        enabled: a.enabled,
        privateAllowed: a.privateAllowed,
        update: a.update,
        active: false,
      }),
    );
}

/** The row's right-hand cell: `1.2 · enabled · private ok · update`. */
export function addonRowText(item: AddonItem) {
  return [
    item.version,
    item.enabled ? "enabled" : "disabled",
    ...(item.privateAllowed ? ["private ok"] : []),
    ...(item.update ? ["update"] : []),
  ].join(" · ");
}

/** `:addon <name>`: the best fuzzy match by name among the listed add-ons, or null. */
export function bestAddon(items: readonly AddonItem[], query: string): AddonItem | null {
  if (!query.trim()) return null;
  const best = filterItems(items, query)[0];
  return best ? (best.item as AddonItem) : null;
}

/** The y/N question `d` asks. */
export function removeAddonQuestion(item: AddonItem) {
  return `remove "${item.display}" ${item.version}? (y/N)`;
}

/**
 * Whether the add-on is no longer the one the user answered yes for: gone, renamed, or another
 * version (an update landed). Enabling it or its private access do not count.
 */
export function addonChanged(asked: AddonItem, now: AddonItem | null | undefined) {
  return !now || now.display !== asked.display || now.version !== asked.version;
}

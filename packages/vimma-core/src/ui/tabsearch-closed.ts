/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Apart from tabsearch.ts: config.ts and defaults.ts read these values, and tabsearch.ts's
// imports (the picker, then the API modules) lead back to the config modules, a cycle that
// leaves a module half-loaded when a test mocks defaults.ts.

/**
 * `[tabs] search_closed`: where recently closed tabs and windows go in tab search. "last" lists
 * a query's open matches before its closed ones, because finding an open tab is the picker's
 * main job and live grep orders its results the same way; "ranked" mixes them by score; "off"
 * lists none (docs/specs/tab-search.md, decision 3).
 */
export type TabSearchClosed = "last" | "ranked" | "off";
/** The values `search_closed` takes, in the order the docs list them. */
export const TAB_SEARCH_CLOSED_VALUES = Object.freeze<TabSearchClosed[]>(["last", "ranked", "off"]);
export const TAB_SEARCH_CLOSED_DEFAULT: TabSearchClosed = "last";

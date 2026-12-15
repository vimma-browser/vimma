/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Tabs put to sleep by hand (docs/specs/tab-sleep.md Behaviour 9-13): `:sleep`, `:sleep all`,
// `:sleep N` and the side panel's `z`; and woken by hand with `:wake` and its forms (issue
// #2357). TabSleep applies the rules; this module picks the tabs and words the outcome for the
// notice.

import { noTabText } from "../core/cmdline.mjs";
import {
  PRIVATE_SLEEP_TEXT,
  namedSleepText,
  namedWakeText,
  outcomeReport,
  sleepReport,
  wakeAllQuestion,
  wakeReport,
  wakes,
} from "../core/tabsleep.mjs";
import { TabSleep, tabAsleep } from "../services/TabSleep.sys.mjs";
import { selectableTabs } from "./tab-ops.mjs";

import type { Action } from "../core/dispatcher.mjs";
import type { SleepOutcome } from "../core/tabsleep.mjs";

const lazy = {} as Lazy<"PrivateBrowsingUtils">;
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

type Tab = MozTabbrowserTab;

const isPrivate = (win: BrowserWindow) => lazy.PrivateBrowsingUtils.isWindowPrivate(win);

/** `:sleep`'s report of `outcomes`. */
const report = (outcomes: readonly SleepOutcome[]) => sleepReport(outcomeReport(outcomes));

/**
 * `tab.sleep`: this workspace's tabs, `all` (every normal window's), or tab N by the number
 * `{N}gt` uses (`action.count`); `text` is N as typed, for "no tab N". Resolves to the notice.
 */
export async function sleepCommand(
  win: BrowserWindow,
  action: Action,
  text?: string,
): Promise<string> {
  if (isPrivate(win)) return PRIVATE_SLEEP_TEXT;
  if (text === "all") {
    const all: { win: BrowserWindow; tab: Tab }[] = [];
    for (const w of Services.wm.getEnumerator("navigator:browser")) {
      if (w.closed || !w.gBrowser || isPrivate(w)) continue;
      for (const tab of w.gBrowser.tabs as Tab[]) {
        if (!tab.closing) all.push({ win: w, tab });
      }
    }
    return report(await TabSleep.sleepTabs(all, "hand"));
  }
  const tabs = selectableTabs(win);
  if (action.count) {
    const tab = tabs[action.count - 1];
    if (!tab) return noTabText(text ?? String(action.count), tabs.length);
    const [reason = null] = await TabSleep.sleepTabs([{ win, tab }], "named");
    return namedSleepText([{ number: action.count, reason }]);
  }
  return report(
    await TabSleep.sleepTabs(
      tabs.map((tab) => ({ win, tab })),
      "hand",
    ),
  );
}

/**
 * The side panel's `z`: `rows`' tabs, each named as `:sleep N` names one (decision 14), said by
 * its row number. Resolves to the notice.
 */
export async function sleepRows(
  win: BrowserWindow,
  rows: readonly { tab: Tab; number: number }[],
): Promise<string> {
  if (isPrivate(win)) return PRIVATE_SLEEP_TEXT;
  const outcomes = await TabSleep.sleepTabs(
    rows.map(({ tab }) => ({ win, tab })),
    "named",
  );
  return namedSleepText(rows.map(({ number }, i) => ({ number, reason: outcomes[i] ?? null })));
}

/** The sleeping tabs `:wake all` loads: every normal window's, but the agent workspace's. */
function everySleepingTab(): { win: BrowserWindow; tab: Tab }[] {
  const all: { win: BrowserWindow; tab: Tab }[] = [];
  for (const w of Services.wm.getEnumerator("navigator:browser")) {
    if (w.closed || !w.gBrowser) continue;
    const priv = isPrivate(w);
    for (const tab of w.gBrowser.tabs as Tab[]) {
      if (tab.closing) continue;
      const facts = { asleep: tabAsleep(tab), agent: TabSleep.isAgentTab(tab), private: priv };
      if (wakes(facts, true)) all.push({ win: w, tab });
    }
  }
  return all;
}

/**
 * `tab.wake`: this workspace's sleeping tabs, `all` (every normal window's, but the agent
 * workspace's), or tab N by the number `{N}gt` uses (`action.count`); `text` is N as typed, for
 * "no tab N". None is selected. `:wake all` asks first above WAKE_ASK_ABOVE tabs; `say` takes
 * the notice once there is one.
 */
export function wakeCommand(
  win: BrowserWindow,
  action: Action,
  text: string | undefined,
  ask: (question: string, yes: () => void) => void,
  say: (text: string, error?: boolean) => void,
): void {
  if (text === "all") {
    const question = wakeAllQuestion(everySleepingTab().length);
    // Gathered again at the answer: tabs may have woken, closed or opened while it asked.
    const go = () => say(wakeReport(TabSleep.wakeTabs(everySleepingTab())));
    if (question) ask(question, go);
    else go();
    return;
  }
  const tabs = selectableTabs(win);
  if (action.count) {
    const tab = tabs[action.count - 1];
    if (!tab) return say(noTabText(text ?? String(action.count), tabs.length), true);
    const sleeping = tabAsleep(tab);
    if (sleeping) TabSleep.wakeTabs([{ win, tab }]);
    return say(namedWakeText(action.count, sleeping));
  }
  const sleeping = tabs.filter((tab) => tabAsleep(tab)).map((tab) => ({ win, tab }));
  say(wakeReport(TabSleep.wakeTabs(sleeping)));
}

// The startup benchmark's cases (docs/specs/startup-benchmark.md, behaviour 3). Each side of a
// run prepares its own copy of a case, so the two never share a profile (decision 3).
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { launch } from "./launch.ts";
import type { Build } from "../e2e/launcher.ts";

/** The cases this version runs. fresh, restore-30 and cache-dropped follow (spec, Delivery 3). */
export const CASES = ["warm"] as const;
export type CaseName = (typeof CASES)[number];

export function isCase(name: string): name is CaseName {
  return (CASES as readonly string[]).includes(name);
}

export interface PreparedCase {
  name: CaseName;
  /** The profile for the next measured launch. */
  profile(): string;
  /** The tabs a launch of this case must restore; another count loses the pair (behaviour 5). */
  expectedTabs: number;
}

/**
 * Chrome code for the launch that makes the warm profile: one tab with the new-tab page, the
 * others closed, so every measured launch restores the same single tab whatever the first run
 * opened beside it.
 */
const ONE_TAB = `
const done = arguments[arguments.length - 1];
const win = Services.wm.getMostRecentWindow("navigator:browser");
const gb = win.gBrowser;
const keep = gb.addTrustedTab(win.BROWSER_NEW_TAB_URL);
gb.selectedTab = keep;
for (const t of [...gb.tabs]) if (t !== keep) gb.removeTab(t, { animate: false });
win.setTimeout(() => done(gb.tabs.length), 500);
`;

export async function prepareCase(
  name: CaseName,
  { build, display, root }: { build: Build; display: string; root: string },
): Promise<PreparedCase> {
  switch (name) {
    case "warm": {
      // A profile that has started once; that start is not counted.
      const profile = mkdtempSync(join(root, "warm-"));
      const first = await launch({ build, display, profile, script: ONE_TAB });
      if (first.error) throw new Error(`warm: the profile's first start failed: ${first.error}`);
      if (first.scriptResult !== 1)
        throw new Error(`warm: the first start left ${String(first.scriptResult)} tabs, not 1`);
      return { name, profile: () => profile, expectedTabs: 1 };
    }
  }
}

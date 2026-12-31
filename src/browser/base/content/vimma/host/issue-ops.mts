/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `:bug`, `:feature` and `:version` (issue #2533): GitHub's issue forms, and the version line to
// read or copy. A form never opens in the agent workspace, whose tabs an agent reads and fills in,
// because the user writes the issue there and may paste the redacted report
// (docs/security/22-bug-report.md BG9).

import { FEATURE_FORM_URL, bugFormUrl, versionText } from "../core/report.mjs";
import { HostServices } from "./host-services.mjs";
import { openUrl } from "./tab-ops.mjs";
import { inAgentWorkspace, leaveAgentWorkspace } from "./whats-new-ops.mjs";

import type { WindowState } from "./VimmaHost.sys.mjs";

// The update client starts after the first paint (docs/specs/startup-lazy-modules.md, decision 6).
const lazy = {} as Lazy<"VimmaUpdates">;
ChromeUtils.defineESModuleGetters(lazy, {
  VimmaUpdates: "chrome://browser/content/vimma/updates/VimmaUpdates.sys.mjs",
});

/** The values of about:vimma's Version section, as one line. */
const versionLine = () =>
  versionText({
    vimma: lazy.VimmaUpdates.runningVersion,
    firefox: Services.appinfo.version,
    buildId: Services.appinfo.appBuildID,
  });

/** os-release's PRETTY_NAME, which Firefox reads at startup on Linux only; null without one. */
function distribution(): string | null {
  try {
    return Services.sysinfo.getProperty("distroDesc") as string;
  } catch {
    return null;
  }
}

/** How long `:bug` waits for the report before it says it was not copied. */
const REPORT_WAIT_MS = 10_000;

/** Copies `text`, naming the window it comes from, as copy-mode does for Firefox's checks. */
function copy(win: BrowserWindow, text: string) {
  Cc["@mozilla.org/widget/clipboardhelper;1"]
    .getService(Ci.nsIClipboardHelper)
    .copyString(text, win.browsingContext?.currentWindowContext);
}

/** The redacted report, or a rejection after REPORT_WAIT_MS, so a hung read still gets an answer. */
function reportWithin(win: BrowserWindow): Promise<string> {
  let timer = 0;
  const late = new Promise<never>((_, reject) => {
    timer = win.setTimeout(() => reject(new Error("the report took too long")), REPORT_WAIT_MS);
  });
  return Promise.race([HostServices.bugReport(win), late]).finally(() => win.clearTimeout(timer));
}

/**
 * Opens `url` in a new tab of the workspace shown, or of the one shown before the agent workspace.
 * @returns whether it opened; a notice says why not
 */
function openForm(s: WindowState, command: string, url: string): boolean {
  s.notice.hide();
  const refused = inAgentWorkspace(s.win) ? leaveAgentWorkspace(s.win, command) : null;
  if (refused) {
    s.notice.show(refused, { error: true });
    return false;
  }
  return openUrl(s.win, url, "tab", { fixup: false });
}

/** `:bug`: the form, then the redacted report on the clipboard, never in the form's address. */
export async function reportBug(s: WindowState): Promise<void> {
  const { installType } = lazy.VimmaUpdates;
  const url = bugFormUrl({
    version: versionLine(),
    installType,
    distribution: distribution(),
  });
  if (!openForm(s, ":bug", url)) return;
  try {
    const report = await reportWithin(s.win);
    copy(s.win, report);
    if (s.win.closed) return;
    s.notice.show("report copied: read it before you paste it into the form");
  } catch (e) {
    console.error("vimma: :bug could not copy the report", e);
    if (s.win.closed) return;
    s.notice.show("the form is open, but the report was not copied", { error: true });
  }
}

/** `:feature`: the form, with nothing filled in. */
export function requestFeature(s: WindowState): void {
  openForm(s, ":feature", FEATURE_FORM_URL);
}

/** `:version`: the line on the prompt; Enter copies it, any other key closes it. */
export function showVersion(s: WindowState): void {
  s.notice.hide();
  const text = versionLine();
  s.rename.choose(`${text} (enter copies)`, {
    Enter: () => {
      copy(s.win, text);
      s.notice.show(`copied ${text}`);
    },
  });
}

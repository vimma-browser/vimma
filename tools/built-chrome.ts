/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Where a build keeps Vimma's chrome files. It imports nothing outside Node, so that e2e.ts can
// tell a packaged build from a linked one without loading sync-browser.ts and its npm packages:
// the macOS smoke jobs run e2e.ts with no `npm ci`.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * The Vimma chrome folder of the build whose binary is `binary`, when the build keeps its chrome
 * files unpacked (an objdir's dist/bin, or a Vimma.app inside one); null for a packaged build,
 * whose chrome is inside omni.ja.
 */
export function builtChromeDir(binary: string): string | null {
  const bin = dirname(binary);
  const tail = "browser/chrome/browser/content/browser/vimma";
  for (const dir of [join(bin, tail), join(bin, "../Resources", tail)]) {
    if (existsSync(dir)) return dir;
  }
  return null;
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Where a build keeps Vimma's chrome files. It imports nothing outside Node, so that e2e.ts can
// tell a packaged build from a linked one without loading sync-browser.ts and its npm packages:
// the macOS smoke jobs run e2e.ts with no `npm ci`.
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * The Vimma chrome folder of the build whose binary is `binary`, when the build keeps its chrome
 * files unpacked (an objdir's dist/bin, or a Vimma.app inside one); null for a packaged build,
 * whose chrome is inside omni.ja.
 */
export function builtChromeDir(binary: string): string | null {
  // A link to an objdir's binary (~/bin/vimma, say) finds its build's folder.
  const bin = dirname(existsSync(binary) ? realpathSync(binary) : binary);
  const tail = "browser/chrome/browser/content/browser/vimma";
  for (const dir of [join(bin, tail), join(bin, "../Resources", tail)]) {
    if (existsSync(dir)) return dir;
  }
  return null;
}

/**
 * Whether e2e makes the checkout's erased copies before it runs `binary`: only a build that links
 * its chrome files to the checkout reads them. A packaged build (a tarball, given as undefined,
 * or a dmg's Vimma.app) runs its own from omni.ja.
 */
export function syncsSources(binary: string | undefined): boolean {
  return binary !== undefined && builtChromeDir(binary) !== null;
}

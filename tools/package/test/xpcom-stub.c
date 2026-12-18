/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/*
 * The stub app's `vimma` in tools/package/cask-check.sh --stub (#2461). It finds its bundle as
 * Firefox's launcher does (xpcom/build/BinaryPath.h: CFBundleGetMainBundle, then
 * CFBundleCopyExecutableURL) and looks for the bundle's Info.plist beside that path, where
 * Firefox looks for XUL: started through a link from outside the bundle, macOS gives it no
 * bundle, and it fails with Firefox's message. A compiled program, so that Homebrew's install
 * treats it as the real binary (signature, quarantine) and macOS resolves its bundle the same way.
 */
#include <CoreFoundation/CoreFoundation.h>
#include <libgen.h>
#include <limits.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

int main(void) {
  char path[PATH_MAX];
  CFBundleRef bundle = CFBundleGetMainBundle();
  CFURLRef url = bundle ? CFBundleCopyExecutableURL(bundle) : NULL;
  if (!url || !CFURLGetFileSystemRepresentation(url, false, (UInt8 *)path, sizeof path)) {
    fputs("Couldn't find the application directory.\n", stderr);
    return 1;
  }
  char plist[PATH_MAX];
  snprintf(plist, sizeof plist, "%s/../Info.plist", dirname(path));
  if (access(plist, R_OK) != 0) {
    fputs("Couldn't load XPCOM.\n", stderr);
    return 1;
  }
  puts("stub");
  return 0;
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The agent CLI mochitests' PATH for their fakes. Loaded with Services.scriptloader.loadSubScript
// into the test's scope.

"use strict";

/* exported installTools */

/**
 * The programs the fake runs by name (python3 for its own `#!/usr/bin/env python3`, and sleep),
 * each a script in a folder of its own that runs the system's copy. A PATH of the fake's folder
 * and this one holds no agent CLI the machine has installed, where `/usr/bin` may hold claude or
 * codex.
 * @param dir  the fake's folder
 */
async function installTools(dir: string) {
  const tools = PathUtils.join(dir, "tools");
  await IOUtils.makeDirectory(tools, { permissions: 0o700 });
  for (const name of ["python3", "sleep"]) {
    let system = null;
    for (const d of ["/usr/bin", "/bin"]) {
      if (!system && (await IOUtils.exists(PathUtils.join(d, name)))) {
        system = PathUtils.join(d, name);
      }
    }
    if (!system) throw new Error(`no ${name} in /usr/bin or /bin`);
    const script = PathUtils.join(tools, name);
    await IOUtils.writeUTF8(script, `#!/bin/sh\nexec '${system}' "$@"\n`);
    await IOUtils.setPermissions(script, 0o700);
  }
  return tools;
}

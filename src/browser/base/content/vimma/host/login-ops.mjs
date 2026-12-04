/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The login key, `login.fill` and `:login` (docs/specs/keyboard-logins.md behaviours 1 to 8): one
// key fills the page's login form from Firefox's saved logins or from a password manager add-on,
// which it runs through the extension layer (host/addon-ops.mjs). Chrome-only: VimmaHost runs it
// from the user's key and command line, never from a page or an agent (behaviour 14). Hidden
// while vimma.feature.keyboard_logins is off.

import { notImplementedText } from "../core/actions.mjs";
import { keyboardLoginsOn } from "./addon-ops.mjs";

/** @import { WindowState } from "./VimmaHost.sys.mjs" */

/**
 * `login.fill`. Resolves to the notice's text, or null.
 * @param {WindowState} _s
 * @param {{ enterInsert: (browser: MozBrowser) => void }} _options  puts the tab in insert mode
 *   once the login field has focus, as `gi` does
 * @returns {Promise<string | null>}
 */
// eslint-disable-next-line no-unused-vars -- the login key's signature, which its builder fills in
export async function fillLogin(_s, _options) {
  // A key bound to login_fill in config.toml, or a `:login` binding, reaches here while the
  // command is hidden.
  if (!keyboardLoginsOn()) return 'not a command: "login"';
  return notImplementedText({ id: "login.fill" });
}

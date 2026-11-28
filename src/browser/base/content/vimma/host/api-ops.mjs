/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `:api` (docs/specs/agent-apis.md behaviour 26): without a word, the services of apis.toml in
// about:vimma; `:api refresh <name>` downloads a service's description again. Hidden while
// vimma.feature.agent_apis is off (window-state.mjs). The services belong to the agent
// workspace, which a private window does not have (decision 18), so there it does nothing.

import { parseApiCommand } from "../core/api-services.mjs";
import { ApiHost } from "../services/ApiHost.sys.mjs";
import { openUrl } from "./tab-ops.mjs";

const lazy = /** @type {Lazy<"PrivateBrowsingUtils">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

/**
 * How long a refresh's outcome stays: it comes seconds after the command, and an error says
 * why at some length.
 */
const OUTCOME_MS = 5000;

/** Whether `:api` exists now: the feature's pref. */
export function apiCommandOn() {
  return ApiHost.enabled;
}

/**
 * `:api [refresh <name>]`.
 * @param {BrowserWindow} win
 * @param {string} text  the command's argument, "" without one
 * @param {(text: string, options?: { error?: boolean, ms?: number }) => void} say  the notice,
 *   for what is known only after the download
 * @returns {{ text: string, error: boolean } | null} the notice to show now, or null
 */
export function runApi(win, text, say) {
  // A key bound to api_command in config.toml reaches here while the command is hidden.
  if (!ApiHost.enabled) return { text: 'not a command: "api"', error: true };
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
    return { text: "no APIs for agents in a private window", error: true };
  }
  const command = parseApiCommand(text);
  if (command.kind === "refuse") return { text: command.text, error: true };
  if (command.kind === "list") {
    openUrl(win, "about:vimma#apis", "tab");
    return null;
  }
  const { name } = command;
  if (!ApiHost.services.some((s) => s.name === name)) {
    return { text: `no service ${name} in apis.toml`, error: true };
  }
  say(`api ${name}: downloading the description…`);
  ApiHost.refresh(name).then(
    (said) => say(said.text, { error: said.error, ms: OUTCOME_MS }),
    (e) => {
      console.error("vimma: :api refresh failed", e);
      say(`api ${name}: the description could not be converted`, { error: true, ms: OUTCOME_MS });
    },
  );
  return null;
}

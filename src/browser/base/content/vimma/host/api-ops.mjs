/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `:api` (docs/specs/agent-apis.md behaviours 5 and 26): without a word, the services of
// apis.toml in about:vimma; `:api refresh <name>` downloads a service's description again;
// `:api token <name>` opens the masked field that takes the service's token, and `--forget`
// removes it. Hidden while vimma.feature.agent_apis is off (window-state.mjs). The services and
// their tokens belong to the agent workspace, which a private window does not have (decision
// 18), so there it does nothing.

import { parseApiCommand } from "../core/api-services.mjs";
import { ApiHost } from "../services/ApiHost.sys.mjs";
import { openUrl } from "./tab-ops.mjs";

/** @import { ApiTokenField } from "../ui/api-token-field.mjs" */

const lazy = /** @type {Lazy<"PrivateBrowsingUtils">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

/**
 * How long a refresh's outcome stays: it comes seconds after the command, and an error says
 * why at some length.
 */
const OUTCOME_MS = 5000;

/** Whether `:api` exists now: the feature's pref (decision 33). */
export function apiCommandOn() {
  return ApiHost.enabled;
}

/**
 * `:api [refresh <name> | token <name> [--forget]]`. Every notice it gives stays OUTCOME_MS: a
 * refusal says what to do, and the default 1.5 s went before a sentence could be read.
 * @param {BrowserWindow} win
 * @param {string} text  the command's argument, "" without one
 * @param {(text: string, options?: { error?: boolean, ms?: number }) => void} say  the notice,
 *   for what is known only after the download or the store
 * @param {ApiTokenField} [field]  the window's masked token field
 * @returns {{ text: string, error: boolean, ms: number } | null} the notice to show now, or null
 */
export function runApi(win, text, say, field) {
  // A key bound to api_command in config.toml reaches here while the command is hidden.
  if (!ApiHost.enabled) return { text: 'not a command: "api"', error: true, ms: OUTCOME_MS };
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
    return { text: "no APIs for agents in a private window", error: true, ms: OUTCOME_MS };
  }
  const command = parseApiCommand(text);
  if (command.kind === "refuse") return { text: command.text, error: true, ms: OUTCOME_MS };
  if (command.kind === "list") {
    openUrl(win, "about:vimma#apis", "tab");
    return null;
  }
  const { name } = command;
  if (command.kind === "forget") {
    // Any name, in force or not, so a token whose entry was removed can still go (it would come
    // back with an entry of the same name and origin). Never repeated: a token typed in place
    // of the name may fit one.
    ApiHost.forgetToken(name).then(
      (said) => say(said.text, { error: said.error, ms: OUTCOME_MS }),
      (e) => {
        console.error("vimma: :api token --forget failed", /** @type {Thrown} */ (e)?.name);
        say("api: the token could not be removed", { error: true, ms: OUTCOME_MS });
      },
    );
    return null;
  }
  if (!ApiHost.services.some((s) => s.name === name)) {
    // `:api token <x>`: x may be a token typed in place of the name, so it is not repeated.
    return command.kind === "token"
      ? {
          text: "api token: no such service in apis.toml (:api lists them)",
          error: true,
          ms: OUTCOME_MS,
        }
      : { text: `no service ${name} in apis.toml`, error: true, ms: OUTCOME_MS };
  }
  if (command.kind === "token") {
    const target = ApiHost.tokenTarget(name);
    if ("error" in target) {
      return { text: `api ${name}: ${target.error}`, error: true, ms: OUTCOME_MS };
    }
    const { service } = target;
    if (!field) {
      return { text: `api ${name}: no token field in this window`, error: true, ms: OUTCOME_MS };
    }
    const opened = field.open(
      {
        name,
        origin: service.origin,
        file: ApiHost.file || "apis.toml",
        line: service.line,
        proposed: service.proposed,
        // Words after the name, most likely the token itself: never used or repeated, since the
        // command line shows what is typed; the field says so and takes the token.
        ...(command.extra
          ? {
              note: "what followed the name was not used (the command line shows it): type the token here",
            }
          : {}),
      },
      (token) => {
        ApiHost.storeToken(name, token, service.origin).then(
          (said) => say(said.text, { error: said.error, ms: OUTCOME_MS }),
          (e) => {
            console.error("vimma: :api token failed", /** @type {Thrown} */ (e)?.name);
            say(`api ${name}: the token could not be stored`, { error: true, ms: OUTCOME_MS });
          },
        );
      },
      // Focus moved off the field with something typed: it closed and emptied, and what the user
      // types next is no longer the token.
      () =>
        say(`api ${name}: the token field closed when focus moved; nothing was stored`, {
          error: true,
          ms: OUTCOME_MS,
        }),
    );
    if (!opened) {
      return {
        text: `api ${name}: leave fullscreen to enter a token`,
        error: true,
        ms: OUTCOME_MS,
      };
    }
    return null;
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

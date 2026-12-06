/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `:api` (docs/specs/agent-apis.md behaviours 5 and 26, decisions 59 and 60): without a word or
// with `list`, the list of the service files of apis/; `:api refresh <name>` downloads a
// service's description again; `:api token <name>` opens the masked field that takes the
// service's token, and `--forget` removes it; `:api remove <name>` moves a service's file aside
// after a y/N question, and `:api restore <name>` brings it back. `:api add <address> [<name>]`
// downloads a description the user names and asks to try or keep it, `:api keep <name>` writes a
// tried service's file and `:api drop <name>` ends a try (behaviours 32 to 34), and without an
// address takes the selected tab's when it shows JSON (behaviour 77); `:api rename <old>
// <new>` moves a kept service's file and token to a new name (behaviour 75). `:api confirm
// <name>` asks, then removes a kept service's `proposed` line, `:api set <name> write on|off`
// sets its `write`, and `:api token` on a service without `auth` sets it, or holds the token of a
// try of `:api add` in memory (behaviours 43 to 45). `:api set <name> on|off` turns a service on
// or off, `:api set <name> purpose|sites|max_chars|only|base` sets those keys, `base` after a
// question (behaviours 57 and 58), and `:api remove` on a try ends it as `:api drop` does
// (behaviour 59). The services and their tokens belong to the agent workspace, which a private window does not have (decision
// 18), so there it does nothing.

import {
  checkBasic,
  checkExpiry,
  checkToken,
  exportPlan,
  exportedNotice,
  parseApiCommand,
  recordQuestion,
  recordStartNotice,
  recordStopText,
  tabAddSpec,
} from "../core/api-services.mjs";
import {
  SEEN_ID,
  TRIED_ID,
  addQuestion,
  apiItems,
  apiRowKey,
  baseQuestion,
  confirmQuestion,
  forgetTokenQuestion,
  pickDefaultPurpose,
  pickKeepLabel,
  pickKeptValues,
  pickState,
  removeQuestion,
  serviceView,
  shownName,
  tokenItems,
} from "../core/api-list.mjs";
import { isPostSearch } from "../core/recorded-propose.mjs";
import { serviceFileName, serviceStem } from "../core/apis-file.mjs";
import { keptAgainNotice, replaceQuestion } from "../core/recorded-diff.mjs";
import { forgetRecordingQuestion } from "../core/recorded-waiting.mjs";
import { sharedSignInNotice } from "../core/agent-prompt.mjs";
import { ApiHost } from "../services/ApiHost.sys.mjs";
import { API_RECORD_PREF, ApiRecorder } from "../services/ApiRecorder.sys.mjs";
import { saveToDownloads } from "../services/SavedFile.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { openUrl } from "./tab-ops.mjs";

/**
 * `:api set <name> shared_sign_in on|off` (docs/specs/recorded-apis.md behaviour 42): `on` asks
 * nothing, because the user typed it; either way the notice says what the line now means for
 * every conversation and the command that changes it.
 * @param {string} name @param {boolean} on
 * @returns {Promise<{ text: string, error: boolean }>}
 */
async function setSharedSignIn(name, on) {
  const r = await ApiHost.setSharedSignIn(name, on);
  if ("error" in r) return { text: r.error, error: true };
  return { text: sharedSignInNotice(name, r.site, on), error: false };
}

/** @import { ApiTokenField } from "../ui/api-token-field.mjs" */
/** @import { PickState } from "../core/api-list.mjs" */
/** @import { RecorderHost } from "../services/ApiRecorder.sys.mjs" */
/**
 * What `:api` uses of its window: the masked token field, the list, the y/N question line, and
 * the same line with answers of its own (`:api add`'s t, k and n).
 * @typedef {{ field?: ApiTokenField, openList?: () => void,
 *   openLog?: (service: string) => void,
 *   ask?: (question: string, yes: () => void, no?: () => void,
 *     options?: { settleMs?: number }) => boolean,
 *   choose?: (question: string, choices: Record<string, () => void>,
 *     options?: { settleMs?: number, exact?: boolean }) => boolean,
 *   clear?: () => void }} ApiUi  `clear` hides the notice, so that one about the download does
 *   not stand over the question it led to
 * @typedef {(text: string, options?: { error?: boolean, ms?: number }) => void} Say  the notice
 */

const lazy = /** @type {Lazy<"PrivateBrowsingUtils">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

/**
 * Firefox's delay before a security dialog's buttons work, which the agent's question line uses
 * too: `:api add`'s question comes after a download of up to a minute, so a `k` typed meanwhile
 * into a page must not answer it (review of Delivery 10).
 */
const ARMING_PREF = "security.dialog_enable_delay";

/**
 * How long a refresh's outcome stays: it comes seconds after the command, and an error says
 * why at some length.
 */
const OUTCOME_MS = 5000;

/**
 * The rows of `:api list` (decision 60), then the stored tokens that no service uses
 * (behaviour 64).
 * @returns {Promise<import("../core/api-list.mjs").ApiItem[]>}
 */
export async function apiListRows() {
  const [rows, unused] = await Promise.all([ApiHost.list(), ApiHost.unusedTokens()]);
  return [...apiItems(rows, ApiHost.today()), ...tokenItems(unused)];
}

/**
 * `d` on a token without a service (behaviour 64): asks y/N with its name, origin and date, and
 * forgets it on `y`, since a forgotten token cannot be restored as a removed file can. Nothing is
 * decrypted before the answer.
 * @param {string} name
 * @param {(text: string, options?: { error?: boolean, ms?: number }) => void} say
 * @param {ApiUi["ask"]} ask
 * @param {() => void} [after]  runs once the question is answered or refused, either way
 */
export async function askForgetUnused(name, say, ask, after = () => {}) {
  const shown = shownName(name);
  const token = (await ApiHost.unusedTokens()).find((t) => t.name === name);
  if (!token) {
    say(`${shown}: no longer a token without a service; the list is read again`, {
      error: true,
      ms: OUTCOME_MS,
    });
    after();
    return;
  }
  const asked = ask?.(
    forgetTokenQuestion(token),
    () => {
      ApiHost.forgetUnused(token).then(
        (said) => {
          say(said.text, { error: said.error, ms: OUTCOME_MS });
          after();
        },
        (e) => {
          console.error("vimma: a token without a service could not be forgotten", e?.name);
          say(`api ${shown}: the token could not be forgotten`, { error: true, ms: OUTCOME_MS });
          after();
        },
      );
    },
    after,
  );
  if (!asked) {
    say(`${shown}: no question line in this window`, { error: true, ms: OUTCOME_MS });
    after();
  }
}

/**
 * The view of the list's row `id` (behaviour 60, decision 53), or null when it is gone.
 * @param {string} id
 */
export async function apiView(id) {
  const data = await ApiHost.view(id);
  return data && serviceView(data, ApiHost.today());
}

/**
 * The picker of the seen list whose row is `id` (docs/specs/recorded-apis.md behaviour 20),
 * nothing marked, or of the kept recorded service whose row it is (decision 63), its operations
 * marked; or why it does not open: only a stopped recording's seen list that no file has, and a
 * kept recorded service, are picked from.
 * @param {string} id  the list's row id
 * @returns {Promise<{ state: PickState } | { error: string }>}
 */
export async function apiPick(id) {
  const stem = id.startsWith(SEEN_ID) ? null : serviceStem(id);
  if (stem && id === serviceFileName(stem)) {
    const kept = await ApiHost.keptPick(stem);
    if ("error" in kept) return kept;
    const { service, description } = kept;
    return {
      state: pickState(
        stem,
        description,
        null,
        { only: service.only, readOps: service.readOps },
        isPostSearch,
      ),
    };
  }
  if (!id.startsWith(SEEN_ID) || id.endsWith(".toml")) {
    return { error: "only a seen list's or a recorded service's operations are picked" };
  }
  const name = id.slice(SEEN_ID.length);
  const seen = ApiRecorder.seen(name);
  if (!seen || !ApiHost.hasSeen(name)) {
    return { error: `${shownName(name)}: the seen list is gone; the list is read again` };
  }
  if (ApiRecorder.running?.name === name) {
    return { error: `the recording of ${name} still runs: :api record stop ends it` };
  }
  return { state: pickState(name, seen.description, seen.constants, null, isPostSearch) };
}

/**
 * Enter in the picker of a kept recorded service (recorded-apis decisions 63 and 65): the marks kept at
 * once, with no purpose prompt and no question, then `done`, which shows the service's view again.
 * @param {{ name: string, only: string[], readOps: string[] }} keep  the marked ids and labels
 * @param {PickState} pick  the picker as it was, opened on a kept service
 * @param {{ say: Say, done: () => void }} ui
 * @returns {Promise<void>}
 */
export async function keepRepicked(keep, pick, ui) {
  if (!pick.kept) return;
  try {
    const r = await ApiHost.keepRepicked(keep, pick.description, pick.kept);
    if ("error" in r) ui.say(r.error, { error: true, ms: OUTCOME_MS });
    else ui.say(r.notice || `kept ${keep.name}`, { ms: OUTCOME_MS });
  } catch (e) {
    console.error("vimma: api keep repicked", e);
    ui.say(`${keep.name} could not be kept; nothing was written`, { error: true });
  }
  ui.done();
}

/**
 * Enter in the picker (recorded-apis behaviour 20, decisions 8 and 65): the purpose prompt, then
 * the keep with no question, since marking the operations was the choice. An empty purpose keeps
 * with the site and the day it was recorded, which the placeholder names. A purpose the keep
 * refuses is asked for again with the text typed; Esc goes back to the picker with its marks.
 * @param {{ name: string, only: string[], readOps: string[] }} keep  the marked ids and labels
 * @param {PickState} pick  the picker as it was
 * @param {{ say: Say, prompt: (options: { label: string, value?: string,
 *   placeholder?: string, submit: (text: string) => void, escape?: () => void,
 *   dropHeld?: boolean, above?: string }) => boolean,
 *   back: () => void }} ui  `back`: the picker again, as it was
 * @param {string} [value]  the purpose typed before, when it is asked for again
 */
export function askKeepPicked(keep, pick, ui, value = "") {
  const fallback = pickDefaultPurpose(pick);
  ui.prompt({
    label: pickKeepLabel(pick),
    // Behaviour 60: no question follows, so the values the keep writes are listed here.
    above: pickKeptValues(pick),
    value,
    placeholder: `what agents may use it for (Enter alone: ${fallback})`,
    submit: (typed) => {
      const purpose = typed.trim() === "" ? fallback : typed;
      ApiHost.keepPicked({ ...keep, purpose }, pick.description).then(
        (r) => {
          if ("error" in r) {
            ui.say(r.error, { error: true, ms: OUTCOME_MS });
            if (r.purpose) askKeepPicked(keep, pick, ui, typed);
            return;
          }
          ui.say(r.notice || `kept ${keep.name}`, { ms: OUTCOME_MS });
        },
        (e) => {
          console.error("vimma: api keep picked", e);
          ui.say(`${keep.name} could not be kept; nothing was written`, { error: true });
        },
      );
    },
    // Esc alone goes back to the picker: a close for any other reason (a tab switch, another
    // question on the line) must not bring the modal list back over it (security review).
    escape: ui.back,
    // Enter held in the picker would otherwise keep with the default purpose at once.
    dropHeld: true,
  });
}

/**
 * The words `:api ` completes to (decision 62): every subcommand first, once each, so that a
 * blank `:api ` lists them all within the command line's 20 candidates before any service
 * exists; then each service's name after those that take one, and the removed ones after `restore`.
 * Recording and export only while recorded APIs are on; `record` also with MCP off, since its
 * refusal names `:mcp on`.
 * @returns {string[]}
 */
export function apiCompletions() {
  const recordedOn = Services.prefs.getBoolPref(API_RECORD_PREF, false);
  const names = ApiHost.rows.flatMap((r) => {
    const stem = serviceStem(r.fileName);
    return stem && /^[a-z][a-z0-9-]{0,31}$/.test(stem) ? [stem] : [];
  });
  return [
    "list",
    "add ",
    // recorded-apis behaviours 1 and 4: one recording at a time. Beside `add`, the other way a
    // service comes, so that both show in the list's first rows.
    ...(recordedOn ? [ApiRecorder.running ? "record stop" : "record ", "export "] : []),
    // Alone, `refresh` refreshes every kept service that is on (behaviour 65).
    "refresh",
    ...["token", "set", "rename", "log", "confirm", "keep", "drop", "remove", "restore"].map(
      (verb) => `${verb} `,
    ),
    ...["refresh", "token", "remove"].flatMap((verb) => names.map((n) => `${verb} ${n}`)),
    ...names.map((n) => `token ${n} --forget`),
    // Behaviour 62: a try's calls are in the log as a kept service's are.
    ...[...new Set([...names, ...ApiHost.triedNames])].map((n) => `log ${n}`),
    // A kept service's name alone: a file with an error is refused.
    ...ApiHost.services.map((s) => `rename ${s.name} `),
    ...ApiHost.services.filter((s) => s.proposed).map((s) => `confirm ${s.name}`),
    // `write on` waits for `:api confirm` on a proposed service (behaviour 44); on or off, the
    // one that changes something (behaviour 58).
    ...ApiHost.services.flatMap((s) => [
      `set ${s.name} ${s.enabled ? "off" : "on"}`,
      ...(s.proposed ? [] : [`set ${s.name} write on`]),
      `set ${s.name} write off`,
      `set ${s.name} write_allowance ${s.writeAllowance ? "off" : "on"}`,
      // recorded-apis behaviour 42: a recorded service's only; both while the file names none.
      ...(recordedOn && s.source === "recorded"
        ? (s.sharedSignIn ?? null) === null
          ? [`set ${s.name} shared_sign_in on`, `set ${s.name} shared_sign_in off`]
          : [`set ${s.name} shared_sign_in ${s.sharedSignIn ? "off" : "on"}`]
        : []),
      ...["purpose ", "sites ", "max_chars ", "only +", "only -", "base "].map(
        (key) => `set ${s.name} ${key}`,
      ),
    ]),
    ...ApiHost.removedNames.map((n) => `restore ${n}`),
    // recorded-api-export behaviour 1: the recorded services, kept or seen, but the one that
    // still records, while the feature is on (the export refuses otherwise); MCP plays no part.
    ...(recordedOn
      ? [
          ...new Set([
            ...ApiHost.services.filter((s) => s.source === "recorded").map((s) => s.name),
            ...ApiRecorder.seenNames,
          ]),
        ]
          .filter((n) => n !== ApiRecorder.running?.name)
          .sort()
          .map((n) => `export ${n}`)
      : []),
    // Behaviour 59: `remove` ends a try as `drop` does.
    ...["keep", "drop", "remove"].flatMap((verb) => ApiHost.triedNames.map((n) => `${verb} ${n}`)),
  ];
}

/**
 * Asks to remove the service file `fileName` (decision 59), naming the files moved aside, and
 * removes it on `y`. Shared by `:api remove` and `d` in the list.
 * @param {string} fileName
 * @param {(text: string, options?: { error?: boolean, ms?: number }) => void} say
 * @param {ApiUi["ask"]} ask
 * @param {() => void} [after]  runs once the question is answered, either way
 * @returns {{ text: string, error: boolean, ms: number } | null} a refusal to show now, or null
 */
export function askRemove(fileName, say, ask, after = () => {}) {
  const plan = ApiHost.removal(fileName);
  const stem = shownName(serviceStem(fileName) ?? fileName);
  if (!plan) return { text: `${stem}: no such service file in apis/`, error: true, ms: OUTCOME_MS };
  if (!ask)
    return { text: `${stem}: no question line in this window`, error: true, ms: OUTCOME_MS };
  const service = plan.row.service;
  // Never decrypts: a question must not ask for the primary password first (ApiKeys.peek).
  // A broken file with a valid name may have a stored token, which the removal forgets too.
  const tokenAsked = service
    ? ApiHost.mayHaveToken(service.name)
    : Promise.resolve(/^[a-z][a-z0-9-]{0,31}$/.test(stem));
  tokenAsked
    .catch(() => false)
    .then((token) => {
      const asked = ask(
        removeQuestion(stem, plan.files, !!token),
        () => {
          ApiHost.remove(fileName, plan.files).then(
            (said) => {
              say(said.text, { error: said.error, ms: OUTCOME_MS });
              after();
            },
            (e) => {
              console.error("vimma: :api remove failed", e);
              say(`${stem}: could not be removed`, { error: true, ms: OUTCOME_MS });
              after();
            },
          );
        },
        () => {
          say(`${stem}: kept`, { ms: OUTCOME_MS });
          after();
        },
      );
      // The question line does not show over a page in DOM fullscreen.
      if (!asked)
        say(
          `${stem}: cannot ask now (another question is open, or full screen); nothing was done`,
          {
            error: true,
            ms: OUTCOME_MS,
          },
        );
    });
  return null;
}

/**
 * `:api remove <name>` and `d` on a recording that was not kept (docs/specs/recorded-apis.md
 * behaviour 14, decision 67): asks y/N, since a forget cannot be undone as a removed file's move
 * aside can, and forgets it on `y` unless a new recording of the name replaced it meanwhile.
 * @param {string} name
 * @param {(text: string, options?: { error?: boolean, ms?: number }) => void} say
 * @param {ApiUi["ask"]} ask
 * @param {() => void} [after]  runs once the question is answered or refused, either way
 * @returns {{ text: string, error: boolean, ms: number } | null}
 */
export function askForgetRecording(name, say, ask, after = () => {}) {
  const seen = ApiRecorder.seen(name);
  if (!seen || !ApiHost.hasSeen(name)) {
    return { text: `${name}: no recording waits under that name`, error: true, ms: OUTCOME_MS };
  }
  if (!ask)
    return { text: `${name}: no question line in this window`, error: true, ms: OUTCOME_MS };
  const asked = ask(
    forgetRecordingQuestion(name, seen.description.operations.length),
    () => {
      if (ApiRecorder.seen(name) !== seen) {
        say(`${name}: a new recording replaced it meanwhile; nothing was forgotten`, {
          error: true,
          ms: OUTCOME_MS,
        });
      } else if (ApiHost.forgetSeen(name)) {
        say(`${name}: recording forgotten`, { ms: OUTCOME_MS });
      } else {
        say(`${name}: kept or gone meanwhile; nothing was forgotten`, { ms: OUTCOME_MS });
      }
      after();
    },
    () => {
      say(`${name}: nothing forgotten`, { ms: OUTCOME_MS });
      after();
    },
  );
  // The question line does not show over a page in DOM fullscreen.
  if (!asked) {
    after();
    return {
      text: `${name}: cannot ask now (another question is open, or full screen); nothing was done`,
      error: true,
      ms: OUTCOME_MS,
    };
  }
  return null;
}

/**
 * The description address `:api add` takes from `win`'s selected tab (behaviour 77): the tab's
 * own address and the content type its document was loaded with, both as the browser holds
 * them, so that nothing the page says or shows chooses the address.
 * @param {BrowserWindow} win
 */
function tabSpec(win) {
  const tab = win.gBrowser?.selectedTab;
  const browser = tab?.linkedBrowser;
  return tabAddSpec({
    contentType: browser?.documentContentType,
    address: browser?.currentURI?.spec,
    agent: WorkspaceStore.isAgentContainer(tab?.userContextId),
  });
}

/**
 * `:api add` (behaviours 33 and 54, decisions 29 and 47): the description downloaded and checked
 * first, every refusal said before any question; then the question with `t`, `k` and `n`.
 * @param {string} spec @param {string | null} name  as typed, the address maybe the tab's
 * @param {string | null} base  as typed
 * @param {(text: string, options?: { error?: boolean, ms?: number }) => void} say
 * @param {ApiUi["choose"]} choose @param {ApiUi["clear"]} clear
 * @param {boolean} fromTab  whether the address is the selected tab's (behaviour 77)
 */
function askAdd(spec, name, base, say, choose, clear, fromTab) {
  /** @param {{ text: string, error: boolean }} said */
  const tell = (said) => say(said.text, { error: said.error, ms: OUTCOME_MS });
  say("api add: downloading the description…");
  ApiHost.prepareAdd(spec, name, { fromTab, base }).then(
    (prepared) => {
      if ("error" in prepared) {
        tell({ text: `api add: ${prepared.error}`, error: true });
        return;
      }
      const shown = prepared.proposal.name;
      clear?.();
      const asked = choose?.(
        addQuestion(prepared.proposal, prepared.operations, prepared.signIn.text, prepared.outside),
        {
          t: () => tell(ApiHost.tryAdded(prepared)),
          k: () => {
            ApiHost.keepAdded(prepared).then(tell, (e) => {
              console.error("vimma: :api add failed", e);
              tell({ text: `${shown}: could not be kept`, error: true });
            });
          },
          n: () => tell({ text: `${shown}: not added`, error: false }),
          Escape: () => tell({ text: `${shown}: not added`, error: false }),
        },
        // `t` and `k` only as typed, and not within the arming delay of the question showing.
        { settleMs: Services.prefs.getIntPref(ARMING_PREF, 1000), exact: true },
      );
      if (!asked) {
        tell({ text: `${shown}: leave full screen to answer; nothing was added`, error: true });
      }
    },
    (e) => {
      console.error("vimma: :api add failed", e);
      tell({ text: "api add: the description could not be converted", error: true });
    },
  );
}

/**
 * Opens the masked token field for `name` (behaviour 5): `store` gets the token and its expiry
 * date once the field has closed.
 * @param {string} name @param {{ extra?: true }} command
 * @param {(text: string, options?: { error?: boolean, ms?: number }) => void} say
 * @param {ApiTokenField | undefined} field
 * @param {{ target: import("../ui/api-token-field.mjs").TokenTarget,
 *   store: (token: string, expires: string | null) => void }} what
 * @returns {{ text: string, error: boolean, ms: number } | null}
 */
function openTokenField(name, command, say, field, { target, store }) {
  if (!field) {
    return { text: `api ${name}: no token field in this window`, error: true, ms: OUTCOME_MS };
  }
  // Words after the name, most likely the token itself: never used or repeated, since the
  // command line shows what is typed; the field says so and takes the token.
  const extra = command.extra
    ? "what followed the name was not used (the command line shows it): type the token here"
    : "";
  const note = [target.note ?? "", extra].filter(Boolean).join(" · ");
  const opened = field.open(
    { ...target, ...(note ? { note } : {}) },
    store,
    // Focus moved off the field with something typed: it closed and emptied, and what the user
    // types next is no longer the token.
    () =>
      say(`api ${name}: the token field closed when focus moved; nothing was stored`, {
        error: true,
        ms: OUTCOME_MS,
      }),
    // The token's check, so a refusal comes before the date is asked, and the date line's
    // (behaviour 76), against the local date as Enter is pressed.
    {
      token: (text) => {
        // Behaviour 53: basic authentication takes `user name:password`.
        const checked = target.basic ? checkBasic(text) : checkToken(text);
        return "error" in checked ? checked.error : null;
      },
      date: (text) => checkExpiry(text, ApiHost.today()),
    },
  );
  if (!opened) {
    return { text: `api ${name}: leave fullscreen to enter a token`, error: true, ms: OUTCOME_MS };
  }
  return null;
}

/**
 * `:api confirm <name>` (behaviour 43, decision 38): `base` and `spec` whole, the purpose and the
 * operations in the question line, `y` removes the `proposed` line. On a kept service without
 * it, the operations added under `only` are recorded as seen, with no question (behaviour 56).
 * @param {string} name
 * @param {(text: string, options?: { error?: boolean, ms?: number }) => void} say
 * @param {ApiUi["ask"]} ask
 */
function askConfirm(name, say, ask) {
  /** @param {{ text: string, error: boolean }} said */
  const tell = (said) => say(said.text, { error: said.error, ms: OUTCOME_MS });
  ApiHost.confirmPlan(name).then(
    (plan) => {
      if ("error" in plan) {
        tell({ text: plan.error, error: true });
        return;
      }
      // Behaviour 56: recording what the user has seen changes nothing an agent can call.
      if ("seen" in plan) {
        ApiHost.confirmSeen(plan.seen, plan.ids, plan).then(tell, (e) => {
          console.error("vimma: :api confirm failed", e);
          tell({ text: `${name}: could not be confirmed`, error: true });
        });
        return;
      }
      const { service, operations, ids } = plan;
      const asked = ask?.(
        confirmQuestion({ ...service, operations, recorded: plan.recorded }),
        () => {
          ApiHost.confirm(service, ids).then(tell, (e) => {
            console.error("vimma: :api confirm failed", e);
            tell({ text: `${name}: could not be confirmed`, error: true });
          });
        },
        () => tell({ text: `${name}: not confirmed; it stays proposed`, error: false }),
      );
      if (!asked) {
        tell({ text: `${name}: leave full screen to answer; nothing was confirmed`, error: true });
      }
    },
    (e) => {
      console.error("vimma: :api confirm failed", e);
      tell({ text: `${name}: could not be confirmed`, error: true });
    },
  );
}

/**
 * `:api set <name> base <address>` (behaviour 57, decision 50): both addresses whole in the
 * question line, and, when the origin moves for a service with a token, that the token stays
 * bound to the old one; `y` writes the line only while the file still reads as it was asked.
 * @param {string} name @param {string} base  as checkBase wrote it
 * @param {(text: string, options?: { error?: boolean, ms?: number }) => void} say
 * @param {NonNullable<ApiUi["ask"]>} ask
 * @returns {{ text: string, error: boolean, ms: number } | null}
 */
function askBase(name, base, say, ask) {
  /** @param {{ text: string, error: boolean }} said */
  const tell = (said) => say(said.text, { error: said.error, ms: OUTCOME_MS });
  const plan = ApiHost.basePlan(name, base);
  if ("error" in plan) return { text: plan.error, error: true, ms: OUTCOME_MS };
  const { service } = plan;
  // Without decrypting (ApiKeys.peek): the question must not ask for the primary password, and
  // speaks of the token only when one may be stored for the origin the service leaves.
  const token =
    plan.newOrigin && service.auth !== "none"
      ? ApiHost.mayHaveToken(name).catch(() => true)
      : Promise.resolve(false);
  token.then((stays) => {
    const asked = ask(
      baseQuestion({ name, from: service.base, to: base, token: stays ? service.origin : null }),
      () => {
        ApiHost.setBase(service, base).then(tell, (e) => {
          console.error("vimma: :api set base failed", e);
          tell({ text: `${name}: base could not be set`, error: true });
        });
      },
      () => tell({ text: `${name}: base unchanged`, error: false }),
    );
    if (!asked)
      tell({ text: `${name}: leave full screen to answer; nothing was written`, error: true });
  });
  return null;
}

/**
 * `:api record [<name>]` (recorded-apis behaviours 1 and 2, decision 69): the refusals first,
 * then the notice that says what a recording keeps, answered with `y` or `n`. Without a name the
 * check names it, and the question shows that name. `y` checks again, since the tab or the state
 * may have changed while the question waited, and starts only on the site asked about.
 * @param {BrowserWindow} win @param {string | null} given
 * @param {(text: string, options?: { error?: boolean, ms?: number }) => void} say
 * @param {ApiUi["choose"]} choose
 * @returns {{ text: string, error: boolean, ms: number } | null}
 */
function askRecord(win, given, say, choose) {
  const checked = ApiRecorder.check(win, given);
  if ("error" in checked)
    return { text: `api record: ${checked.error}`, error: true, ms: OUTCOME_MS };
  const { name } = checked;
  if (!choose) {
    return { text: "api record: no question line in this window", error: true, ms: OUTCOME_MS };
  }
  /** @param {string} text @param {boolean} error */
  const tell = (text, error) => say(text, { error, ms: OUTCOME_MS });
  const no = () => tell(`${name}: not recorded`, false);
  const asked = choose(
    recordQuestion(checked.site, name, checked.keptAs ?? null),
    {
      y: () => {
        const again = ApiRecorder.check(win, name);
        if ("error" in again) return tell(`api record: ${again.error}`, true);
        if (again.site !== checked.site) {
          return tell(
            `api record: the tab is on ${again.site} now, not ${checked.site}; nothing was recorded`,
            true,
          );
        }
        const started = ApiRecorder.start(win, name);
        if ("error" in started) return tell(`api record: ${started.error}`, true);
        return tell(recordStartNotice(name, started.site), false);
      },
      n: no,
      Escape: no,
    },
    // `y` only as typed, and not within the arming delay of the question showing, so that a key
    // meant for the page does not start a recording.
    { settleMs: Services.prefs.getIntPref(ARMING_PREF, 1000), exact: true },
  );
  if (!asked) {
    return {
      text: "api record: leave full screen to answer; nothing was recorded",
      error: true,
      ms: OUTCOME_MS,
    };
  }
  return null;
}

/** @typedef {(text: string, options?: { error?: boolean, ms?: number }) => void} SayFn */
/**
 * @typedef {(question: string, choices: Record<string, () => void>,
 *   options: { settleMs: number, exact: boolean }) => boolean} ChooseFn
 */

/**
 * The diff of a new recording of a kept recorded service against its kept description
 * (recorded-apis behaviour 30, RA13), or null when `name` is no kept recorded service or
 * nothing can be asked; a refusal is said.
 * @param {string} name @param {SayFn} say
 */
async function replacePlan(name, say) {
  const plan = await ApiHost.replacePlan(name);
  if (plan && "error" in plan) {
    say(plan.error, { error: true, ms: OUTCOME_MS });
    return null;
  }
  return plan;
}

/**
 * The question of `plan`: `y` replaces the kept description (ApiHost replaceRecorded), `n`, Esc
 * or the question closed unanswered keeps it. `y` counts only as typed, and not within the
 * arming delay, so that a key meant for the page does not replace a description.
 * @param {import("../services/ApiHost.sys.mjs").PreparedReplace} plan
 * @param {SayFn} say @param {ChooseFn} choose
 */
function askPlan(plan, say, choose) {
  const { name } = plan;
  /** @param {string} text @param {boolean} error */
  const tell = (text, error) => say(text, { error, ms: OUTCOME_MS });
  let answered = false;
  /** @param {() => void} fn */
  const once = (fn) => () => {
    if (answered) return;
    answered = true;
    fn();
  };
  // Decision 60: `n` names what is still stale, since the user recorded again to clear it.
  const keep = once(() => tell(keptAgainNotice(name, plan.stale), false));
  const asked = choose(
    replaceQuestion({
      name,
      site: plan.service.site ?? "",
      diff: plan.diff,
      dropped: plan.dropped,
    }),
    {
      y: once(() => {
        ApiHost.replaceRecorded(plan).then(
          (r) => tell(r.text, r.error),
          (e) => {
            console.error("vimma: a recorded description was not replaced", e?.name);
            tell(`${name}: the description could not be replaced`, true);
          },
        );
      }),
      n: keep,
      Escape: keep,
    },
    { settleMs: Services.prefs.getIntPref(ARMING_PREF, 1000), exact: true },
  );
  if (!asked) tell(`${name}: leave full screen to answer; the kept description stays`, true);
}

/**
 * `:api record stop` of a kept recorded service (recorded-apis behaviour 30): the diff's
 * question in the window the command was typed in.
 * @param {string} name @param {SayFn} say @param {ChooseFn} choose
 * @returns {Promise<void>}
 */
export async function askReplace(name, say, choose) {
  const plan = await replacePlan(name, say);
  if (plan) askPlan(plan, say, choose);
}

/**
 * Runs `fn` with the most recent window once its prompt line and command line are closed and
 * no page field has the keys: at once, or at its first state change that leaves it so; `fn`
 * runs in the same turn as that check, so nothing can take the keys between the two.
 * @param {RecorderHost} host
 * @param {(win: BrowserWindow) => void} fn
 */
function whenFree(host, fn) {
  const win = /** @type {BrowserWindow | null} */ (
    Services.wm.getMostRecentWindow("navigator:browser")
  );
  if (!win) return;
  if (!host.promptBusy(win)) {
    fn(win);
    return;
  }
  let done = false;
  const off = host.onStateChange(win, () => {
    if (done || host.promptBusy(win)) return;
    done = true;
    off();
    fn(win);
  });
}

/**
 * A recording stopped by anything but `:api record stop` (its tab, the agent workspace, MCP, a
 * cap; recorded-apis behaviours 4 and 30): for a kept recorded service, the diff is made at once
 * and asked in the most recent window once no field of it has the keys, so that it does not
 * open under keys typed into a page; not at all when a newer recording of the name took its
 * place meanwhile.
 * @param {string} name @param {RecorderHost} host
 */
export function askReplaceLater(name, host) {
  const recent = () =>
    /** @type {BrowserWindow | null} */ (Services.wm.getMostRecentWindow("navigator:browser"));
  /** @type {SayFn} */
  const sayRecent = (text, options) => {
    const win = recent();
    if (win) host.say(win, text, { ms: options?.ms });
  };
  replacePlan(name, sayRecent).then(
    (plan) => {
      if (!plan) return;
      whenFree(host, (win) => {
        if (ApiRecorder.seen(name)?.description !== plan.fresh) return;
        askPlan(
          plan,
          (text, options) => host.say(win, text, { ms: options?.ms }),
          (question, choices, options) => host.choose(win, question, choices, options),
        );
      });
    },
    (e) => console.error("vimma: the recording's diff was not asked", e?.name),
  );
}

/**
 * `:api record stop` (recorded-apis behaviour 4): ends the recording and says what it saw; for
 * a kept recorded service, the diff's question follows (behaviour 30).
 * @param {(text: string, options?: { error?: boolean, ms?: number }) => void} say
 * @param {ApiUi["choose"]} choose
 * @returns {{ text: string, error: boolean, ms: number }}
 */
function stopRecording(say, choose) {
  const running = ApiRecorder.running;
  const caps = ApiRecorder.caps;
  if (!running || !caps)
    return { text: "api record: no recording runs", error: true, ms: OUTCOME_MS };
  ApiRecorder.stop("command");
  const seen = ApiRecorder.seen(running.name)?.description;
  if (seen && choose) {
    askReplace(running.name, say, choose).catch((e) =>
      console.error("vimma: the recording's diff was not asked", e?.name),
    );
  }
  return {
    text: recordStopText({
      name: running.name,
      reason: "command",
      operations: seen?.operations.length ?? 0,
      excluded: seen?.excluded ?? running.excluded,
      telemetry: seen?.telemetry ?? running.telemetry,
      notCovered: seen?.notCovered ?? null,
      minutes: caps.minutes,
      requests: caps.requests,
    }),
    error: false,
    ms: OUTCOME_MS,
  };
}

/**
 * `:api [list | add [<address>] [<name>] | keep <name> | drop <name> | refresh [<name>] |
 * token <name> [--forget] | remove <name> | restore <name> | rename <name> <new name>]`.
 * Every notice it gives stays OUTCOME_MS: a refusal says what to do, and the default 1.5 s went
 * before a sentence could be read.
 * @param {BrowserWindow} win
 * @param {string} text  the command's argument, "" without one
 * @param {(text: string, options?: { error?: boolean, ms?: number }) => void} say  the notice,
 *   for what is known only after the download or the store
 * @param {ApiUi | ApiTokenField} [ui]  the window's token field, list and question line (a field
 *   alone, as tests hand it)
 * @returns {{ text: string, error: boolean, ms: number } | null} the notice to show now, or null
 */
export function runApi(win, text, say, ui = {}) {
  const { field, openList, openLog, ask, choose, clear } = /** @type {ApiUi} */ (
    ui && "open" in ui ? { field: /** @type {ApiTokenField} */ (ui) } : ui
  );
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
    return { text: "no APIs for agents in a private window", error: true, ms: OUTCOME_MS };
  }
  const command = parseApiCommand(text);
  if (command.kind === "refuse") return { text: command.text, error: true, ms: OUTCOME_MS };
  if (command.kind === "list") {
    if (!openList) return { text: "api: no list in this window", error: true, ms: OUTCOME_MS };
    openList();
    return null;
  }
  if (command.kind === "add") {
    if (!choose)
      return { text: "api add: no question line in this window", error: true, ms: OUTCOME_MS };
    let { spec } = command;
    if (spec === null) {
      const taken = tabSpec(win);
      if ("refuse" in taken) return { text: taken.refuse, error: true, ms: OUTCOME_MS };
      spec = taken.spec;
    }
    askAdd(spec, command.name, command.base, say, choose, clear, command.spec === null);
    return null;
  }
  if (command.kind === "record") return askRecord(win, command.name, say, choose);
  if (command.kind === "record-stop") return stopRecording(say, choose);
  if (command.kind === "export") {
    exportApi(command.name).then(
      (said) => say(said.text, { error: said.error, ms: OUTCOME_MS }),
      (e) => {
        console.error("vimma: :api export failed", e);
        say(`api export: ${command.name} could not be exported`, { error: true, ms: OUTCOME_MS });
      },
    );
    return null;
  }
  if (command.kind === "refresh" && command.name === null) return refreshAll(say);
  // Every kind left names its service: only `refresh` may name none, and that returned above.
  const name = /** @type {string} */ (command.name);
  if (command.kind === "log") {
    // Behaviour 62: any service's name, since the log keeps the rows of one removed or dropped.
    if (!openLog) return { text: "api log: no log in this window", error: true, ms: OUTCOME_MS };
    openLog(name);
    return null;
  }
  if (command.kind === "keep") {
    ApiHost.keep(name).then(
      (said) => say(said.text, { error: said.error, ms: OUTCOME_MS }),
      (e) => {
        console.error("vimma: :api keep failed", e);
        say(`${name}: could not be kept`, { error: true, ms: OUTCOME_MS });
      },
    );
    return null;
  }
  if (command.kind === "rename") {
    const { to } = command;
    ApiHost.rename(name, to).then(
      (said) => say(said.text, { error: said.error, ms: OUTCOME_MS }),
      (e) => {
        console.error("vimma: :api rename failed", e);
        say(`${name}: could not be renamed`, { error: true, ms: OUTCOME_MS });
      },
    );
    return null;
  }
  if (command.kind === "drop") {
    const said = ApiHost.drop(name);
    return { text: said.text, error: said.error, ms: OUTCOME_MS };
  }
  if (command.kind === "confirm") {
    if (!ask) {
      return { text: "api confirm: no question line in this window", error: true, ms: OUTCOME_MS };
    }
    askConfirm(name, say, ask);
    return null;
  }
  if (command.kind === "set" && command.key === "base") {
    if (!ask) {
      return { text: "api set: no question line in this window", error: true, ms: OUTCOME_MS };
    }
    return askBase(name, command.value, say, ask);
  }
  if (command.kind === "set" || command.kind === "only") {
    const set =
      command.kind === "only"
        ? ApiHost.setOnly(name, command.add, command.entry)
        : command.key === "write"
          ? ApiHost.setWrite(name, command.value)
          : command.key === "write_allowance"
            ? ApiHost.setWriteAllowance(name, command.value)
            : command.key === "shared_sign_in"
              ? setSharedSignIn(name, command.value)
              : command.key === "enabled"
                ? ApiHost.setEnabled(name, command.value)
                : ApiHost.setValue(name, command);
    set.then(
      (said) => say(said.text, { error: said.error, ms: OUTCOME_MS }),
      (e) => {
        console.error("vimma: :api set failed", e);
        say(`${name}: could not be set`, { error: true, ms: OUTCOME_MS });
      },
    );
    return null;
  }
  if (command.kind === "token" && ApiHost.hasTry(name)) {
    // agent-apis behaviour 45, decision 38: a try of `:api add` holds a token in memory; a try of
    // an agent's proposal takes none until it is kept (decision 35).
    const target = ApiHost.tryTokenTarget(name);
    if ("error" in target) return { text: `api ${target.error}`, error: true, ms: OUTCOME_MS };
    return openTokenField(name, command, say, field, {
      target: {
        name,
        origin: target.service.origin,
        file: "tried, no file",
        line: 0,
        proposed: false,
        basic: target.service.auth === "basic",
        note: `held in memory until the try ends; :api keep ${name} stores it`,
      },
      store: (token, expires) => {
        const said = ApiHost.holdTriedToken(name, token, target.service.origin, expires);
        say(said.text, { error: said.error, ms: OUTCOME_MS });
      },
    });
  }
  if (command.kind === "restore") {
    ApiHost.restore(name).then(
      (said) => say(said.text, { error: said.error, ms: OUTCOME_MS }),
      (e) => {
        console.error("vimma: :api restore failed", e);
        say(`${name}: could not be restored`, { error: true, ms: OUTCOME_MS });
      },
    );
    return null;
  }
  if (command.kind === "remove") {
    const fileName = serviceFileName(name);
    // Behaviour 59, decision 52: one verb in any state; a try wrote nothing, so it ends at once,
    // as `:api drop` ends it, with nothing to move aside or ask about.
    if (!ApiHost.rows.some((r) => r.fileName === fileName) && ApiHost.hasTry(name)) {
      const said = ApiHost.drop(name);
      return { text: said.text, error: said.error, ms: OUTCOME_MS };
    }
    // docs/specs/recorded-apis.md behaviour 14, decision 67: a recording that was not kept is
    // asked about, since nothing brings it back.
    if (!ApiHost.rows.some((r) => r.fileName === fileName) && ApiHost.hasSeen(name)) {
      return askForgetRecording(name, say, ask);
    }
    if (!ApiHost.rows.some((r) => r.fileName === fileName)) {
      const names = ApiHost.rows.map((r) => serviceStem(r.fileName) ?? r.fileName);
      return {
        text: `no service ${name} in apis/: ${names.length ? names.join(", ") : "none is added"}`,
        error: true,
        ms: OUTCOME_MS,
      };
    }
    return askRemove(fileName, say, ask);
  }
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
          text: "api token: no such service in apis/ (:api lists them)",
          error: true,
          ms: OUTCOME_MS,
        }
      : { text: `no service ${name} in apis/ (:api lists them)`, error: true, ms: OUTCOME_MS };
  }
  if (command.kind === "token") {
    const target = ApiHost.tokenTarget(name);
    if ("error" in target) {
      return { text: `api ${name}: ${target.error}`, error: true, ms: OUTCOME_MS };
    }
    const { service, setsAuth } = target;
    return openTokenField(name, command, say, field, {
      target: {
        name,
        origin: service.origin,
        file: service.file,
        line: service.line,
        proposed: service.proposed,
        basic: service.auth === "basic",
        // Behaviour 45: the field says what storing does to the file before a token is typed.
        ...(setsAuth
          ? { note: `storing a token also sets auth = "token" in ${service.file}` }
          : {}),
      },
      store: (token, expires) => {
        ApiHost.storeToken(name, token, service.origin, expires, {
          ...(setsAuth ? { setsAuth: service } : {}),
          basic: service.auth === "basic",
        }).then(
          (said) => say(said.text, { error: said.error, ms: OUTCOME_MS }),
          (e) => {
            console.error("vimma: :api token failed", /** @type {Thrown} */ (e)?.name);
            say(`api ${name}: the token could not be stored`, { error: true, ms: OUTCOME_MS });
          },
        );
      },
    });
  }
  say(`${name}: downloading the description…`);
  refreshOne(name, say);
  return null;
}

/**
 * `:api refresh <name>`'s download and its notice (behaviour 65).
 * @param {string} name @param {Say} say
 */
function refreshOne(name, say) {
  return ApiHost.refresh(name).then(
    (said) => say(said.text, { error: said.error, ms: OUTCOME_MS }),
    (e) => {
      console.error("vimma: :api refresh failed", e);
      say(`${name}: description unreachable (it could not be converted)`, {
        error: true,
        ms: OUTCOME_MS,
      });
    },
  );
}

/**
 * `:api export <name>` (docs/specs/recorded-api-export.md behaviours 1 to 5): the recorded
 * service's description as an OpenAPI document in the download folder, a new file each time,
 * listed as the user's own download. Nothing is asked, since the user typed it, and nothing
 * reaches the agent gate, `:mcp log` or a model: no agent command or tool leads here.
 * @param {string} name
 * @returns {Promise<{ text: string, error: boolean }>} the notice
 */
async function exportApi(name) {
  const source = await ApiHost.exportSource(name);
  if ("error" in source) return { text: `api export: ${source.error}`, error: true };
  const plan = exportPlan(name, source.description);
  if ("refused" in plan) return { text: `api export: ${plan.refused}`, error: true };
  try {
    const { file, dir, listed } = await saveToDownloads(
      plan.fileName,
      plan.text,
      "application/json",
    );
    const text = exportedNotice(name, plan, file, dir);
    return listed
      ? { text, error: false }
      : { text: `${text} · it could not be listed in the downloads`, error: true };
  } catch (e) {
    console.error("vimma: :api export could not write its file", e);
    return {
      text: `api export: the file could not be written: ${/** @type {Thrown} */ (e)?.message ?? e}`,
      error: true,
    };
  }
}

/**
 * `:api refresh` with no name (behaviour 65, decision 56): every kept service that is on (one
 * that is off downloads nothing, behaviour 58), one after the other, so that a folder of large
 * descriptions is not downloaded and converted all at once; each ends in its own notice, which
 * `:messages` keeps.
 * @param {Say} say
 * @returns {{ text: string, error: boolean, ms: number } | null}
 */
function refreshAll(say) {
  const names = ApiHost.services.filter((s) => s.enabled).map((s) => s.name);
  if (!names.length) {
    return { text: "api: no service to refresh (:api lists them)", error: true, ms: OUTCOME_MS };
  }
  say(`api: refreshing ${names.length} ${names.length === 1 ? "service" : "services"}…`);
  (async () => {
    for (const name of names) await refreshOne(name, say);
  })();
  return null;
}

/**
 * A row of the list as behaviour 61's keys need it, read from the folder and the tries as they
 * are now, or null when it is gone.
 * @param {string} id  the row's ApiItem.apiId
 * @returns {import("../core/api-list.mjs").ApiKeyRow | null}
 */
function keyRow(id) {
  if (id.startsWith(SEEN_ID) && !id.endsWith(".toml")) {
    const name = id.slice(SEEN_ID.length);
    if (!ApiHost.hasSeen(name)) return null;
    return { fileName: "", name, state: "recorded, not kept", write: false, path: null, file: "" };
  }
  if (id.startsWith(TRIED_ID) && !id.endsWith(".toml")) {
    const name = id.slice(TRIED_ID.length);
    if (!ApiHost.hasTry(name)) return null;
    return { fileName: "", name, state: "tried", write: false, path: null, file: "" };
  }
  const row = ApiHost.rows.find((r) => r.fileName === id);
  if (!row) return null;
  const s = row.service;
  const home = Services.dirsvc.get("Home", Ci.nsIFile).path;
  return {
    fileName: row.fileName,
    name: serviceStem(row.fileName) ?? row.fileName,
    state: !s ? "error" : s.proposed ? "proposed" : "kept",
    write: s?.write ?? false,
    path: row.path,
    file: row.path.startsWith(`${home}/`) ? `~${row.path.slice(home.length)}` : row.path,
  };
}

/** @param {string} text */
function copy(text) {
  Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text);
}

/**
 * What the keys of `:api`'s list use of its window (behaviour 61).
 * @typedef {object} ApiKeyUi
 * @property {(text: string, options?: { error?: boolean, ms?: number }) => void} say
 * @property {() => void} close  closes the list, for a field, a question, a tab or the log
 * @property {() => void} [reopen]  opens the list again, read again
 * @property {() => void} [reread]  reads the open list, or its view, again
 * @property {(service: string) => void} [openLog]  `:mcp log` for one service
 * @property {ApiTokenField} [field]
 * @property {ApiUi["ask"]} [ask]
 */

/**
 * A key of behaviour 61 on the list's row `id`, or on the service its view shows (decision 53):
 * each does what its command does, through runApi, with the same question, refusals and
 * notice. A key that does not apply says why and leaves the list open. The token field and the
 * question line take the keys, so `t` and `c` close the list first; `c` opens it again once
 * answered, as `d` does, and a command that refused at once opens it again too.
 * @param {BrowserWindow} win @param {string} key  as formatKey writes it @param {string} id
 * @param {ApiKeyUi} ui
 */
export function runApiRowKey(win, key, id, ui) {
  /** @param {string} text @param {boolean} [error] */
  const tell = (text, error = false) => ui.say(text, { error, ms: OUTCOME_MS });
  // As runApi: the services belong to the agent workspace, which a private window has not.
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
    tell("no APIs for agents in a private window", true);
    return;
  }
  const row = keyRow(id);
  if (!row) {
    tell("that service is no longer listed; the list is read again", true);
    ui.reread?.();
    return;
  }
  const plan = apiRowKey(key, row);
  if (!plan) return;
  if ("refuse" in plan) {
    tell(plan.refuse, true);
    return;
  }
  if ("copy" in plan) {
    copy(plan.copy);
    tell(plan.said);
    return;
  }
  if ("open" in plan) {
    // A tab opens in the workspace shown, and a tab of the agent workspace is one an agent can
    // read (docs/security/12-agents-mcp.md).
    if (WorkspaceStore.isAgentContainer(win.gBrowser?.selectedTab?.userContextId)) {
      tell(
        `${shownName(row.name)}: o opens the file outside the agent workspace; switch workspace first`,
        true,
      );
      return;
    }
    ui.close();
    // Read-only, as `:config` opens config.toml: Vimma has no editor of its own.
    openUrl(win, `view-source:${PathUtils.toFileURI(plan.open)}`, "tab");
    return;
  }
  if ("log" in plan) {
    ui.close();
    ui.openLog?.(plan.log);
    return;
  }
  const closes = !!plan.closes;
  if (closes) ui.close();
  /** @type {ApiKeyUi["say"]} */
  const said = (text, options) => {
    ui.say(text, options);
    if (closes) {
      if (key === "c") ui.reopen?.();
    } else ui.reread?.();
  };
  // The question comes after the list closes and the plan is read: a key typed in that rhythm,
  // such as the list's `y`, must not answer it, so it waits Firefox's dialog delay first, as
  // `:api add`'s question does (security review).
  const settleMs = Services.prefs.getIntPref(ARMING_PREF, 1000);
  /** @type {ApiUi["ask"]} */
  const ask = ui.ask && ((question, yes, no) => ui.ask?.(question, yes, no, { settleMs }) ?? false);
  const now = runApi(win, plan.command, said, { field: ui.field, ...(ask ? { ask } : {}) });
  if (now) {
    ui.say(now.text, { error: now.error, ms: now.ms });
    if (closes) ui.reopen?.();
  }
}

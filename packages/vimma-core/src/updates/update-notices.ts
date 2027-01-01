/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// How an update reaches the user without a modal window (docs/specs/update-notices.md): when a
// check is due, the one-time message for a new version, the once-per-session question for a
// security update, and the restart question once one is installed (m6a-updater Behaviour 6). Pure rules; the host (updates/VimmaUpdates.sys.mts, host/update-ui.mts)
// brings the clock, the prefs and the windows.

import { FLATPAK_UPDATE_COMMAND } from "./updates.ts";
import type { InstallType, Offer } from "./updates.ts";

/** A failed attempt (host unreachable) is tried again after this, not at every start. */
export const CHECK_RETRY_MS = 600_000;
/** The shortest interval honoured: the timer that asks whether a check is due runs hourly. */
const MIN_INTERVAL_S = 3600;

/** What the question line shows once it takes keys. */
export const QUESTION_HINT = "y show · n or Esc: not this session";
/** What the restart question's line shows once it takes keys. */
export const RESTART_HINT = "y restart · n or Esc: not now";
/** An answered restart question is asked again after this, in a session that runs on
 * (m6a-updater decision 21): rare enough not to train a reflex `n`. */
export const RESTART_REASK_MS = 24 * 3_600_000;

/**
 * Whether a check is due: checks on, not a source build, and no successful check within the
 * interval (`app.update.interval`). A failed attempt does not count as a check, so a host that
 * was unreachable is tried again, but not sooner than CHECK_RETRY_MS after it, so restarting
 * Vimma in a loop sends no burst of requests. A last check in the future (the clock was set
 * back) makes one due, so a wrong clock never stops checks.
 * @param input
 *   `okAt`: the last check that got a verified answer; `triedAt`: the last attempt of any kind
 */
export function checkDue({
  enabled,
  installType,
  okAt,
  triedAt,
  now,
  intervalSeconds,
}: {
  enabled: boolean;
  installType: InstallType;
  okAt: number | null;
  triedAt: number | null;
  now: number;
  intervalSeconds: number;
}): boolean {
  if (!enabled || installType === "source") return false;
  if (triedAt !== null && triedAt <= now && now - triedAt < CHECK_RETRY_MS) return false;
  if (okAt === null || okAt > now) return true;
  return now - okAt >= Math.max(MIN_INTERVAL_S, intervalSeconds) * 1000;
}

/**
 * How far an AppImage got with replacing its own file (spec m6a-updater, decision 19): `none`
 * when it does not (another install type, or the replacement failed), `pending` while it
 * downloads, `staged` once the new file is in place.
 */
export type Stage = "none" | "pending" | "staged";

/**
 * The AppImage's own replacement as far as this process got with it: `retry` when the last
 * attempt failed in a way a later one may not (the download stalled, the host failed, the disk
 * was full), never for a download that was refused (a wrong size or hash) or a folder it cannot
 * write, which would only download 110 MB again for nothing.
 */
export type Replacement = { stage: Stage; buildId: string | null; retry: boolean };

/**
 * The failed attempts at one offer, kept across restarts (the pref `vimma.update.appImageTries`):
 * how many failed, and whether one was refused. Anyone can edit the pref, and all it can do is
 * stop retries, never start a download: that still needs a check verified in this process.
 */
export type AppImageTries = { buildId: string; failures: number; refused: boolean };

/**
 * Failed downloads of one offer after which the AppImage stops retrying on its own and waits for
 * the 12-hour check, so that a link that always stalls or a disk that always fills costs at most
 * this many downloads of about 110 MB.
 */
export const MAX_APPIMAGE_RETRIES = 3;

/** The saved tries, if the pref's text has their form; anything else counts as none. */
export function savedTries(value: unknown): AppImageTries | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { buildId, failures, refused } = value as Record<string, unknown>;
  if (typeof buildId !== "string" || !/^\d{14}$/.test(buildId)) return null;
  if (!Number.isSafeInteger(failures) || (failures as number) < 0) return null;
  if (typeof refused !== "boolean") return null;
  return { buildId, failures: failures as number, refused };
}

/** The tries after one more failure at `buildId`. */
export function triesAfter(
  tries: AppImageTries | null,
  buildId: string,
  refused: boolean,
): AppImageTries {
  const same = tries?.buildId === buildId ? tries : null;
  return {
    buildId,
    failures: (same?.failures ?? 0) + 1,
    refused: (same?.refused ?? false) || refused,
  };
}

/**
 * When a check is due so that an AppImage tries its saved or failed offer again, or null when
 * none is wanted (#2881). An offer restored from the saved result (a download that a quit, a
 * crash or a suspend cut short) is installed only once a check in this process verifies it
 * (docs/security/16-update-check.md UP10), and the 12-hour interval would put that check up to 12
 * hours away; a download that failed in this session would wait as long. The check is never
 * sooner than CHECK_RETRY_MS after the last attempt, as in checkDue; a time at or before `now`
 * means now, one after it is when to ask again. An offer whose download was refused (a wrong size
 * or hash), or failed MAX_APPIMAGE_RETRIES times, in this session or an earlier one, is left to
 * the 12-hour check.
 * @param input
 *   `verifiedBuildId`: the offer a check in this process verified; `tries`: the saved failures;
 *   `triedAt`: the last attempt
 */
export function appImageRetryAt({
  enabled,
  installType,
  offerBuildId,
  verifiedBuildId,
  replacement,
  tries = null,
  triedAt,
  now,
}: {
  enabled: boolean;
  installType: InstallType;
  offerBuildId: string | null;
  verifiedBuildId: string | null;
  replacement: Replacement;
  tries?: AppImageTries | null;
  triedAt: number | null;
  now: number;
}): number | null {
  if (!enabled || installType !== "appimage" || offerBuildId === null) return null;
  if (
    tries?.buildId === offerBuildId &&
    (tries.refused || tries.failures >= MAX_APPIMAGE_RETRIES)
  ) {
    return null;
  }
  const tried = replacement.buildId === offerBuildId;
  if (tried && replacement.stage !== "none") return null;
  // A verified offer not tried yet is started without a check; a failure is retried only when
  // another attempt can end otherwise.
  if (offerBuildId === verifiedBuildId && !(tried && replacement.retry)) return null;
  if (triedAt === null || triedAt > now) return now;
  return triedAt + CHECK_RETRY_MS;
}

type Announce = {
  enabled: boolean;
  installType: InstallType;
  offer: Offer | null;
  announced: string;
  stage?: Stage;
};

/**
 * The one-time message for an offer whose version was not announced before, or null. It
 * names `:update`, or for a Flatpak the command itself. An
 * AppImage that is replacing its file waits until it is done, then says to restart.
 * @param input  `announced`: the last version announced (pref), "" for none
 */
// Stryker disable next-line StringLiteral: stage is only compared with "pending" and "staged" here
export function announcement({ enabled, installType, offer, announced, stage = "none" }: Announce) {
  if (!enabled || installType === "source" || !offer) return null;
  if (offer.displayVersion === announced || stage === "pending") return null;
  const what = offer.urgent ? "fixes security issues" : "is available";
  if (stage === "staged") {
    const done = offer.urgent ? what : "is installed";
    return `Vimma ${offer.displayVersion} ${done} · restart Vimma to use it`;
  }
  // The Flatpak's command is fixed and short, so the message names it (spec flatpak, decision 10).
  if (installType === "flatpak") {
    return `Vimma ${offer.displayVersion} ${what} · run ${FLATPAK_UPDATE_COMMAND}`;
  }
  return `Vimma ${offer.displayVersion} ${what} · :update shows the command`;
}

/**
 * Whether to ask the security question now: an urgent offer, a version not asked about in
 * this session, checks on, not a source build, and a normal window. An AppImage that replaces
 * its own file has no command to show.
 * @param input
 *   `asked`: the versions asked about in this session
 */
export function shouldAsk({
  enabled,
  installType,
  offer,
  asked,
  privateWindow,
  stage = "none",
}: {
  enabled: boolean;
  installType: InstallType;
  offer: Offer | null;
  asked: readonly string[];
  privateWindow: boolean;
  stage?: Stage;
}): boolean {
  if (!enabled || installType === "source" || privateWindow || stage !== "none") return false;
  return !!offer?.urgent && !asked.includes(offer.displayVersion);
}

/**
 * Whether to ask the restart question now (m6a-updater Behaviour 6): an urgent update already
 * in place (`staged`), checks on, not a source build, a normal window, and the version not
 * answered in this session, or answered at least RESTART_REASK_MS ago. An answer time in the
 * future (the clock was set back) asks again, so a wrong clock never silences it.
 * @param input
 *   `dismissed`: when each version's question was answered in this session
 */
export function shouldAskRestart({
  enabled,
  installType,
  offer,
  stage,
  dismissed,
  now,
  privateWindow,
}: {
  enabled: boolean;
  installType: InstallType;
  offer: Offer | null;
  stage: Stage;
  dismissed: Readonly<Record<string, number>>;
  now: number;
  privateWindow: boolean;
}): boolean {
  if (!enabled || installType === "source" || privateWindow || stage !== "staged") return false;
  if (!offer?.urgent) return false;
  const at = dismissed[offer.displayVersion];
  if (at === undefined || !Object.hasOwn(dismissed, offer.displayVersion)) return true;
  return at > now || now - at >= RESTART_REASK_MS;
}

/**
 * The restart question. A restart closes the private workspace's tabs, which session restore
 * does not bring back, so it says so when there are any; when session restore brings no tab back
 * (core/restart.mjs restartKeepsTabs), it says that instead.
 */
export function restartQuestion(
  offer: Offer,
  { privateTabs, tabsKept }: { privateTabs: boolean; tabsKept: boolean },
): string {
  const what = !tabsKept
    ? "Tabs will not come back."
    : privateTabs
      ? "Tabs come back. Private tabs will close."
      : "Tabs come back.";
  return `Security update ${offer.displayVersion} is ready. Restart now? ${what} (y/N)`;
}

export function securityQuestion(offer: Offer): string {
  return `Vimma ${offer.displayVersion} fixes security issues. Show the update command? (y/N)`;
}

/**
 * A key as the question reads it (key notation, keys.mjs): `y` shows the steps; any other key
 * says no, as every `y/N` in Vimma.
 */
export function questionAnswer(key: string): "yes" | "no" {
  return key === "y" || key === "Y" || key === "shift+y" ? "yes" : "no";
}

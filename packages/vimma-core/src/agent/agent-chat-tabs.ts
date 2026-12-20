/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The conversation's tabs, in the chat window's words (docs/specs/agent-chat-v2.md, Behaviours
// 17-19): `gt` and `:agent tab` go to its tab, `:agent release` hands a tab back, and giving or
// releasing another conversation's tab names that conversation. These texts reach the user
// only: a model's tool call on another conversation's tab keeps the error that names no one
// (V10, builtin-agent B17).

import { builtinLabel } from "./agent.ts";

export const NO_TAB = "this conversation has no tab";

/**
 * The transcript's line for a tab given with `P` or `:agent give` (Behaviour 38): it was
 * reopened by its address in the conversation's own container, so it has none of the logins it
 * had.
 */
export const givenReopenedNotice = (title: string) =>
  `you gave tab "${title}" (reopened signed out)`;

/** The transcript's line for a released tab. */
export const releasedNotice = (title: string) => `you released tab "${title}"`;

/**
 * Giving or releasing another conversation's tab (Behaviour 19), with that conversation's
 * label as the agent line shows it. `title`: the tab's, as the transcript names it; `owner`: the
 * owning conversation's title, "" before its first task; `ownerProvider`: its provider, so that
 * an agent CLI's conversation is named after the CLI.
 */
export const ownerRefusal = (
  title: string,
  owner: string,
  ownerProvider?: { kind?: string; cli?: string },
) =>
  `tab "${title}" belongs to ${builtinLabel(owner || "New conversation", ownerProvider)}; ` +
  "release it there first";

type ReleaseQuery = {
  id: number;
  owner: number | null;
  ownerTitle: string;
  running: boolean;
  title: string;
  ownerProvider?: { kind?: string; cli?: string };
};

/**
 * Why conversation `id` may not release the tab, or null (Behaviour 18): only its own tab, and
 * not while its task runs, so that a running task never loses a tab under it. `owner`: the
 * conversation that owns the tab, or null.
 */
export function releaseRefusal({
  id,
  owner,
  ownerTitle,
  ownerProvider,
  running,
  title,
}: ReleaseQuery): string | null {
  if (owner === null) return "that tab is no conversation's";
  if (owner !== id) return ownerRefusal(title, ownerTitle, ownerProvider);
  if (running) return "a task is running; s stops it";
  return null;
}

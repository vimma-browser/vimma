/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the chat window's empty transcript says (docs/specs/agent-chat-v2.md Behaviour 28, V21):
// three starter tasks and the five keys a first task needs. The tasks are text the user may
// write in their own words; no key sends one, because sending a task is the grant and must be
// the user's own text and key press. They show only until the user's first task, from any
// conversation: after it they repeat what the user knows, while the keys still serve. The keys
// are the window's own, which config.toml does not remap, so they are fixed here as the window's
// hint lines are.

export type IntroKey = { readonly key: string; readonly what: string };
export type EmptyTranscript = {
  readonly lead: string;
  readonly tasks: readonly string[];
  readonly keys: readonly IntroKey[];
};

const EMPTY: EmptyTranscript = Object.freeze({
  lead: "Write a task in the input below, such as:",
  tasks: Object.freeze([
    "Compare the price of oat drink in three shops",
    "Summarise the page I gave you",
    "Find the opening hours of the nearest library",
  ]),
  keys: Object.freeze(
    [
      { key: "Enter", what: "sends" },
      { key: "ctrl+Enter", what: "sends and asks at every step" },
      { key: "Esc then s", what: "stops" },
      { key: "Esc then P", what: "gives the agent the selected tab" },
      { key: "Esc then m", what: "changes the model" },
    ].map((k) => Object.freeze(k)),
  ),
});

const LATER: EmptyTranscript = Object.freeze({
  lead: "Write a task in the input below.",
  tasks: Object.freeze([]),
  keys: EMPTY.keys,
});

/**
 * The empty transcript's lead line, starter tasks and keys.
 * @param opts  `firstUse`: no task was sent yet in this profile (see `firstUse`)
 */
export function emptyTranscript({ firstUse = true }: { firstUse?: boolean } = {}): EmptyTranscript {
  return firstUse ? EMPTY : LATER;
}

/**
 * Whether the user has yet to send a task in this profile: neither remembered as sent
 * (`sentBefore`) nor found as a user message among `conversations`' entries, stored ones
 * included, so a profile from before the rule counts its stored messages.
 */
export function firstUse({
  sentBefore,
  conversations,
}: {
  sentBefore: boolean;
  conversations: Iterable<readonly { readonly kind: string }[]>;
}): boolean {
  if (sentBefore) return false;
  for (const entries of conversations) if (entries.some((e) => e.kind === "user")) return false;
  return true;
}

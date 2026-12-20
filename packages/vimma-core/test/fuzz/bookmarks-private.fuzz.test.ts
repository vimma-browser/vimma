/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Fuzzing what a private window gives a bookmark (docs/specs/bookmarks-tags-keywords.md,
// Behaviour 16) over random sequences of changes and runs: bookmarks-private-model.ts holds the
// model and the two rules. The first property draws from every change; the others each draw from
// the few changes of one route by which a private value once reached the file, or a normal one
// was kept out of it, so that a short run finds that route again.
import { describe, test } from "vitest";
import { FUZZ_TIMEOUT, fuzz } from "./harness.ts";
import { EVERYTHING, type Profile, privateValues } from "./bookmarks-private-model.ts";

const ROUTES: [string, Profile][] = [
  ["any sequence of changes, write_back values and pauses", EVERYTHING],
  [
    "a private tag whose bookmark gets a new URL in the Library",
    { acts: ["tag", "url", "file"], privateOnly: ["tag"], normalOnly: ["url"], pauses: true },
  ],
  [
    "a keyword a private window gives to another bookmark",
    { acts: ["keyword", "tag", "quiet"], normalOnly: ["tag"], start: true },
  ],
  [
    "a bookmark made in a private window, with its keyword, that gets a new URL",
    {
      acts: ["add", "keyword", "url", "title"],
      privateOnly: ["add", "keyword"],
      normalOnly: ["url", "title"],
    },
  ],
  [
    "a normal tag or keyword beside a bookmark made in a private window",
    { acts: ["add", "tag", "keyword"], privateOnly: ["add"], normalOnly: ["tag", "keyword"] },
  ],
  [
    "a value that left Places while its table was paused and came back in a private window",
    {
      acts: ["tag", "untag", "keyword", "noKeyword"],
      modes: ["all", "vimma"],
      pauses: true,
      oneUrl: true,
      steps: 9,
    },
  ],
];

describe("bookmarks.toml: what a private window gives a bookmark", () => {
  test.each(ROUTES)(
    "is never written, and a normal change is: %s",
    (title, profile) => fuzz(`bookmarks-private: ${title}`, privateValues(profile)),
    FUZZ_TIMEOUT,
  );
});

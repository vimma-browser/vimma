/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Fuzzing whose a keyword is (docs/specs/bookmarks-tags-keywords.md, Behaviour 6 and Design
// decision 5) over random sequences of file edits, changes in Firefox and runs:
// bookmarks-keywords-model.ts holds the model and its checks. The first property draws from every
// change; the others each draw from the few changes of one route by which a file once took a
// keyword the user had set, so that a short run finds that route again.
import { describe, test } from "vitest";
import { FUZZ_TIMEOUT, fuzz } from "./harness.ts";
import { EVERYTHING, type Profile, keywordsStay } from "./bookmarks-keywords-model.ts";

const ROUTES: [string, Profile][] = [
  ["any sequence of edits, changes in Firefox, write_back values and pauses", EVERYTHING],
  [
    "lines edited and added beside a bookmark outside the mirrored folders",
    { acts: ["file"], fileEdits: ["value", "value", "add"], sameUrl: true, steps: 5 },
  ],
  [
    "a line that gets another URL, or is removed with its table",
    {
      acts: ["file"],
      fileEdits: ["value", "value", "remove", "add", "dropTable", "addTable"],
      start: ["home", "menu"],
    },
  ],
  [
    "a keyword given and removed in Firefox between edits",
    { acts: ["file", "keyword", "noKeyword"], modes: ["all", "vimma"], start: ["home", "menu"] },
  ],
  [
    "a keyword given or removed in Firefox while a run applies a line's new URL or removal",
    {
      acts: ["file"],
      fileEdits: ["value", "value", "remove", "add"],
      modes: ["all", "vimma"],
      races: true,
      start: ["home", "menu"],
      steps: 4,
    },
  ],
  [
    "keywords of URLs without a bookmark, which a removal makes Firefox delete",
    {
      acts: ["file", "keyword"],
      fileEdits: ["value", "value", "remove", "add", "dropTable", "addTable"],
      modes: ["all", "all", "vimma"],
      orphans: true,
      start: ["home", "menu"],
      steps: 5,
    },
  ],
  [
    "Firefox quits, or a write fails, in the middle of a run",
    {
      acts: ["file", "keyword", "noKeyword"],
      fileEdits: ["value", "value", "remove", "add"],
      modes: ["all", "all", "vimma"],
      stops: true,
      orphans: true,
      start: ["home", "menu"],
      steps: 5,
    },
  ],
  [
    "a line renamed in the file, a bookmark renamed or moved in Firefox, and a write that fails",
    {
      acts: ["file", "title", "move", "keyword"],
      fileEdits: ["rename", "rename", "value", "remove", "add"],
      modes: ["all", "all", "vimma"],
      stops: true,
      start: ["home", "menu"],
      steps: 5,
    },
  ],
  [
    "a run that asks before it removes, and gets a yes or a no",
    {
      acts: ["file", "add", "remove", "keyword"],
      fileEdits: ["value", "remove", "remove", "add", "dropTable", "addTable"],
      modes: ["all", "vimma"],
      asks: true,
      start: ["home", "menu"],
      steps: 5,
    },
  ],
  [
    "forget, a lost base and restarts between edits",
    { acts: ["file", "forget", "lose", "restart", "keyword"], modes: ["all", "vimma"] },
  ],
  [
    "a bookmark's URL edited in Firefox, and bookmarks added and removed there",
    {
      acts: ["file", "url", "add", "remove", "keyword"],
      modes: ["all", "vimma", "none"],
      pauses: true,
      start: ["home", "menu"],
    },
  ],
  [
    "a private window's change to a bookmark held without a line, pauses, and a quit in a run",
    {
      acts: ["file", "private", "private", "title", "move", "keyword"],
      fileEdits: ["remove", "remove", "add", "value"],
      modes: ["all", "all", "vimma"],
      stops: true,
      waits: true,
      start: ["home", "menu"],
      steps: 6,
    },
  ],
  [
    "forget after a private window made, renamed, moved or sorted bookmarks, or moved a folder",
    {
      acts: ["file", "private", "private", "private", "forget", "forget", "title", "move"],
      fileEdits: ["add", "add", "value", "remove", "rename"],
      privately: ["add", "add", "title", "url", "move", "sort", "table", "table"],
      modes: ["all", "all", "vimma"],
      waits: true,
      start: ["home"],
      steps: 9,
    },
  ],
  [
    "a workspace's folder dragged into another table's folder, or a folder without a line there",
    {
      acts: ["file", "nest", "nest", "keyword", "private"],
      fileEdits: ["remove", "remove", "add"],
      modes: ["vimma", "vimma", "none", "all"],
      stops: true,
      start: ["home"],
      steps: 5,
    },
  ],
];

describe("bookmarks.toml: a keyword set outside the file", () => {
  test.each(ROUTES)(
    "is never removed, replaced or moved by a run: %s",
    (title, profile) => fuzz(`bookmarks-keywords: ${title}`, keywordsStay(profile)),
    FUZZ_TIMEOUT,
  );
});

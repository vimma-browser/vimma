# ADR-029: The mochitests are TypeScript, erased into the engine tree

- Status: Accepted; the pilot (decision 12) passed in #2452, and every test and head file has
  converted (#2443)
- Date: 2026-12-16
- Amends: [ADR-004](004-javascript-jsdoc.md) ("JavaScript ES modules with JSDoc types") and
  [ADR-028](028-browser-typescript-erased.md), decision 15, for the mochitests and their
  `head*.js` files under `tests/browser/`
- Issue: #2443

## Context

ADR-025, ADR-027 and ADR-028 moved `tools/`, `packages/vimma-core` and the browser modules to
TypeScript. ADR-028 left the mochitests out (decision 15): the harness loads them by path through
`browser.toml`, and that record judged that erasing them would need a generated test tree and a
generated manifest.

The mochitests are now nearly all the JavaScript left. Counted at `18d0407a`:

- `tests/browser/` holds 319 `.js` files, 6.30 MB and 148,295 lines: 302 tests
  (`browser_vimma_*.js`), 14 shared scripts (`head.js` and 13 `head_vimma_*.js`, 3,187 lines) and
  3 scripts that test pages load (`file_vimma_*.js`, 60 lines). It also holds 24 `.sjs` handlers
  (0.12 MB, 3,030 lines).
- The repository's tracked `.js`, `.mjs`, `.cjs` and `.sjs` files come to 6.60 MB, so the tests
  and their handlers are 97% of it. GitHub's language statistic reads 16.96 MB of TypeScript and
  6.57 MB of JavaScript.
- `tests/e2e/` has one `.js` file, a script of a fixture page; its scenarios are TOML.
  `tests/contract/` has none.
- The tests carry about 7,700 JSDoc type tags and about 3,050 casts of the form
  `/** @type {T} */ (x)`, counted with simple patterns.

The gain in type safety is small, and this record does not claim more. `tests/tsconfig.json`
already checks these files with `checkJs` and `strict`; it turns `noUncheckedIndexedAccess` off
and leaves `noUnusedLocals` and `noUnusedParameters` off until #2395 and #2400 have landed.
(Since changed: #2400 turns them on; the head files are checked apart, in
`tests/tsconfig.head.json`, without `noUnusedLocals`, because their helpers are the tests'
globals.)
`types/mochitest/head.d.ts`, which `npm run gen-mochitest-head` writes, declares the head files'
helpers to every test, and `tools/sjs-typecheck.ts` checks the handlers.

What follows was read at `18d0407a`, against Firefox 162.0.1's harness in `engine/`, Surfer
1.14.9 and amaro 1.3.0 on Node 22.23.3:

- `surfer import` links each file under `tests/` to the same path under
  `engine/browser/base/zen-components/tests/`, one link per file, git-ignored files included
  (`copy-patches.js`). For a name it links, it first removes a file there that is not a link. It
  touches nothing else in that folder.
- The one manifest, `tests/browser/browser.toml`, reaches the build through
  `BROWSER_CHROME_MANIFESTS` in `src/browser/base/content/vimma/moz.build`, which names the path
  in `engine/`. An artifact object directory installs each test file as a link to that path in
  `engine/` (seen in a lane's `obj-artifact/_tests/`), so the harness reads whatever is at
  `engine/…/tests/browser/<name>`, link or file.
- The harness loads `head.js` from the folder of the test it runs
  (`testing/mochitest/browser-test.js`, "Import head.js script if it exists"), with
  `loadSubScript`, as a script and not a module. A test loads a `head_vimma_*.js` file the same
  way, by its `chrome://mochitests/` URL; 85 tests load `head_vimma_control.js`.
- So a test in a subfolder would need its own `head.js` there, would get another URL, and would
  find its support files under another path.
- Every run of the suite goes through `npm run mochitest`: the three Linux shards and the three
  macOS shards (`e2e.yml`), the nightly full build (`nightly.yml`) and the lane check
  (`tools/lanes/lane-setup.ts`). It already calls `syncSources` before `mach`.
- A lane's engine is reset before its import: `git checkout -- .` restores `engine/.gitignore`,
  and `git clean -fd` then removes everything the source checkout's import added under
  `zen-components/` (`tools/lanes/lanes.ts`, `resetEngine`).
- `stripTypes` of `tools/sync-core.ts`, the one erase function (ADR-028, decision 5), returns
  each of the 319 files unchanged, in 0.6 s for all of them, so none uses syntax that amaro
  refuses. A typed script with top-level declarations and no import comes back with the same
  length and line breaks and blanks over its types, and an `import type` line comes back blank.
- `tests/tsconfig.json` sets `moduleDetection: "force"`, so that each test's top-level names are
  its own; `tools/gen-mochitest-head.ts` emits the head files' declarations with
  `moduleDetection: "legacy"`, where a file without an import or export is a script whose
  top-level names are global.
- httpd.js runs a file as a handler when its extension is `sjs` (`SJS_TYPE`,
  `netwerk/test/httpserver/httpd.sys.mjs`).
- Documents name test files in about 2,400 places, 1,655 of them in `docs/security/`, where
  `npm run security-links` resolves each link.

So ADR-028's reason does not hold: the erased file can take the place of Surfer's link in
`engine/`, under the name and in the folder the manifest, the URLs and the support files already
use. No generated tree in the repository, no generated manifest and no upstream patch is needed.

Not verified: no mochitest was run with an erased file for this record; the pilot is the first
run (decision 12). Whether the macOS content sandbox reads a test file from `engine/` as it reads
one linked from `tests/` was not traced; the pilot's macOS shards show it. Whether the build
fails on a manifest entry whose file is missing was read in `manifestparser.py` and not run.
Whether Semgrep and CodeQL read the tests today was not checked. (Since changed: the pilot,
#2452, ran erased files on the Linux and macOS shards and in a nightly full build, all green, so
the macOS content sandbox reads a test file from `engine/`.)

## Decision

1. **Tests and head files convert; `browser.toml` does not change.** `browser_vimma_x.js` becomes
   `browser_vimma_x.ts` and `head*.js` becomes `head*.ts`, in the same folder, because a tree left
   half converted keeps two ways of writing types (ADR-027, decision 8). The sources are `.ts`
   and not `.mts`, because the harness loads them as scripts and `.mts` tells tsc a file is a
   module. The manifest, the `loadSubScript` URLs, `tools/mochitest-times.json` and the shard
   split keep the `.js` names, which are the names the harness loads, as `jar.mn` kept each
   module's URL (ADR-028, decision 4).
2. **The erased file is written into `engine/`, in place of Surfer's link.** A step,
   `tools/sync-tests.ts`, writes `engine/browser/base/zen-components/tests/browser/<name>.js` for
   each `tests/browser/<name>.ts`, as a real file. Reasons:
   - the harness, the manifest and every URL see the file where they always did, so no test,
     support file or manifest line changes (Context);
   - `engine/` is already git-ignored and belongs to one checkout or lane, so the repository
     gains no generated folder, no `.gitignore` line and no file that eslint, prettier, tsc or a
     scan would see twice;
   - a conversion needs no `npm run import` and no build afterwards, because the object
     directory's link still names the same path.
3. **The step leaves the folder exact.** After it, each `.ts` source has its erased file, written
   through a temporary file and a rename so that it replaces a link and never writes through
   one; a real `.js` file there with no `.ts` source is removed, and so is a link whose target is
   gone. A `.ts` source with a `.js` twin beside it in `tests/browser/` fails the step. A failed
   erasure removes that file's erased copy and names the file, line and column, so an earlier
   text cannot stay loadable (ADR-028, decision 5). (Since changed: the step also links every
   other file of `tests/browser/` as Surfer does, in place of a missing entry, a dangling link, a
   link to another path or a real file, because a checkout moved through a commit that lacked a
   file lost its link, and the harness then found no test there until `npm run import`.)
4. **One erase function, the blanks-only check, and a parse as a script.** The step calls
   `stripTypes`, so the erased text has the source's length and line breaks and differs by
   spaces only. (Since changed: and by the `;` amaro 2 writes over a declaration it erases on a
   line of its own after a `}`, after the script's `"use strict";` or at the top of the file;
   ADR-027, decision 4.) It then parses the result as a script, because a leftover `import` or `export`
   would load as a syntax error in every test that needs the file; the step reports it first,
   with the line.
5. **No source map.** A failure at `browser_vimma_x.js:120` in a log or a stack trace is line
   120, same column, of `browser_vimma_x.ts`. Only the extension differs.
6. **The step runs wherever the harness starts.** `npm run mochitest` runs it through
   `syncSources` on every run, before `mach`, and `npm run import` runs it after `surfer import`,
   because the links it replaces must exist first and the files must be there when the build
   reads the manifest. Every CI job and lane runs the suite through these two commands
   (Context), so none needs a change. `npm run mochitest` accepts a test's `.ts` path and its
   `.js` name. `npm run typecheck`, `npm start` and `npm run e2e` do not run the step: tsc and
   eslint read the sources, and nothing else loads a mochitest. `./mach mochitest` run by hand
   uses the files of the last run, as it uses the last erased modules (ADR-028, decision 7).
7. **Only erasable syntax.** `tests/tsconfig.json` gains `erasableSyntaxOnly` and
   `verbatimModuleSyntax` and includes `browser/**/*.ts`. A class declares its fields with
   `declare` (ADR-027, decision 5). A test may use `import type`, which erases to blanks; a head
   file may not, and names a type as `import("…").T`, because an import would turn it into a
   module whose helpers are no longer global. The strictness flags do not change during the
   conversion (ADR-028, decision 8). (Since changed: whether `noUncheckedIndexedAccess` is turned
   on for the tests, which reports 1,726 errors there, is decided in #2400 and never inside a
   conversion batch, because turning it on needs changes of logic and a batch carries none,
   decision 11.)
8. **`types/mochitest/head.d.ts` stays generated.** `tools/gen-mochitest-head.ts` reads
   `head*.ts` and emits the same declarations from annotations instead of JSDoc, and its drift
   test stays. It also fails on a head file that has become a module. The tests cannot read the
   head files' globals from the sources directly: that needs every file of the program to be a
   script, and 302 scripts in one program would share one scope (Context).
9. **The `.sjs` handlers and the page scripts stay JavaScript.** httpd.js picks a handler by its
   `.sjs` extension, a page loads `file_vimma_*.js` by name, and together they are 27 files and
   about 3,100 lines, 2% of the tests' JavaScript. `tools/sjs-typecheck.ts` keeps checking the
   handlers. Erasing them is possible with the same step and is left as an open question.
   (Since changed: the handlers stay JavaScript, because httpd.js picks a handler by its `.sjs`
   extension, so a source would need a double extension (`x.sjs.ts`) and a second naming rule in
   the step, and `tools/sjs-typecheck.ts` already type-checks them.)
10. **Nothing else under `tests/` converts.** The e2e scenarios are TOML, the contract fixtures
    are JSON, and the one e2e `.js` file is a page's script. The e2e harness is already
    TypeScript under `tools/e2e/`.
11. **A conversion changes no test, and a check proves it.** A conversion is a rename plus types
    moved from comments to syntax: no assertion, wait, fixture or test name changes. The
    same-program check that #2385 removed with the last browser module is restored for
    `tests/browser/`: the `.js` at the base commit and the erased `.ts` must parse to the same
    program, ignoring positions and comments. Each batch is also run in a lane, file by file, and
    its pass counts per file must equal `main`'s, because the same-program check does not see how
    a file is loaded. A type error that needs a change of logic is fixed first, in its own pull
    request against the `.js` file. (Since changed: the check, `tools/mochitest-same-program.ts`,
    was removed with the last conversion, because it compares a `.ts` file with its `.js` at a
    base commit and no `.js` test is left to compare with.)
12. **A pilot first, and the conversion stops if it finds a cost.** The pilot converts `head.js`,
    `head_vimma_control.js` and three tests: one that loads that head file, one with support
    files and a `.sjs` handler, and one that fails on purpose in a throwaway run, to read its
    reported line. It is the first time the harness loads an erased file, so the Linux shards,
    the macOS shards and one nightly full build must be green on it before anything else
    converts. (Since changed: the pilot merged as #2452 with all three green, and the batches
    followed.)
13. **The tools learn `.ts` before the pilot.** With a test that plants a `.ts` file for each:
    the type check, eslint (through amaro, with script globals, as for `.mts`), the head
    generator, the `any` ratchet (which counts `any` in syntax too), the source scans under
    `tools/test/` that read tests, the comment wording check and `npm run security-links`. That
    step checks whether Semgrep and CodeQL read the tests and keeps them reading. Reason: a scan
    that stops seeing a renamed file is a check switched off without notice (ADR-028,
    decision 11).
14. **A ratchet from the pilot on.** `tools/test/mjs-ratchet.test.ts` fails on a
    `browser_vimma_*.js` or `head*.js` file under `tests/browser/` that is not on the allowlist
    of files still to convert, and on a listed one that is gone, so a new test is `.ts` and the
    backlog only shrinks. `file_vimma_*.js` is outside the rule. (Since changed: the list emptied
    and was removed with the last conversion; the ratchet now fails on any `browser_vimma_*.js`
    or `head*.js` file under `tests/browser/`.)
15. **Head files first, then batches of about 30 tests by area.** The remaining 12 head files
    follow the pilot in one pull request, because every test reads their types. The tests then
    convert by area (agent, MCP, APIs, workspaces and tabs, and so on; the tracking issue lists
    the batches), about 30 files and at most about 15,000 lines each, so that a reviewer can
    read a batch's type diff. A batch converts only files that no open pull request touches, and
    merges within a day. A batch rewrites the links to its files in `docs/security/` in the same
    pull request; `docs/specs/README.md` gets one note for every frozen spec that names a
    `.js` test. (Since changed: rewriting the links stays the rule, and every batch has done so,
    because a link on GitHub should open the file; the link check does not map a `.js` name to
    its `.ts` source.) (Since changed: every head file and every test has converted but
    `browser_vimma_setup_v2_flow.js` and `browser_vimma_start_page.js`, which stay JavaScript
    until #2462 merges, because it edits both and a batch converts only files that no open pull
    request touches.) (Since changed: those two converted after #2462 merged, in the pull request
    that removed the allowlist and the same-program check.)
16. **After the helper sweep and the unused-code flags.** The pilot waits for #2395 (its last
    part is #2433) and for #2400's `noUnusedLocals` and `noUnusedParameters` in the tests,
    because both rewrite many of these files, and a conversion must carry no change of logic.
17. **Reviews.** The pull request that adds the step and each batch get a fresh reviewer, who
    re-runs the same-program check and reads the diff of types: no `any`, and no `as` where the
    JavaScript checked a value at run time. The mochitests do not ship, so the step is not on
    the release path and needs no security review; a batch that renames tests which
    `docs/security/` cites runs `npm run security-links`. (Since changed: the same-program check
    went with the last conversion, decision 11, so a review of a new test reads its types only.)
    (Since changed: since #2445 the step
    runs in `npm run import` (decision 6), which `release.yml` runs on the release builder, so it
    is on the release path, and it stays there. Reasons: every build, release builds included,
    then prepares the tree through one code path; the step uses only `stripTypes`, which the
    release path already runs through sync-core, and Node's own parser (`node:vm`), so it adds no
    package to the release path; and it writes only into the engine's test folder,
    `engine/browser/base/zen-components/tests/browser/`, so nothing it writes ships. Skipping it
    in release builds would add a branch that only the release builder takes, to save about
    0.6 s.)
18. **The tests that find the repository read its path from the runner.**
    `browser_vimma_agent_cli_codex`, `browser_vimma_agent_cli_gemini`,
    `browser_vimma_agent_cli_run`, `browser_vimma_about`, `browser_vimma_control` and
    `browser_vimma_licence` used to resolve `gTestPath` through the link Surfer makes into
    `tests/` to find the repository, and `tools/vimma-ctl/target/*/vimma-ctl` in it. The step
    writes a real file in place of that link (decision 2), so a converted copy looked under
    `engine/` and found no vimma-ctl, which fails where `VIMMA_REQUIRE_CTL=1` is set (CI's Linux
    shards); a lane without a built vimma-ctl skips those tasks on both sides, so the pass counts
    of decision 11 did not catch it. The six find the repository through `repoPath()` in
    `head.ts`, which reads `VIMMA_REPO`, the checkout's path that `npm run mochitest` passes to
    the browser (#2498); they converted after that, in #2501. Reasons: the erase step replaces the
    link they used to resolve, a path passed in does not depend on how a file reached `engine/`,
    one helper replaces six copies of the same lookup, and the helper's change of logic stayed out
    of a conversion, which carries none (decision 11).

## Costs

- A step between an edit and a run: about 0.6 s for all tests, run by `npm run mochitest`
  itself.
- Generated files, though in `engine/` and not in the repository. A reader who opens
  `engine/…/browser_vimma_x.js` sees blanks where the types were.
- About 17 pull requests, most with a rename of up to 30 files, a full CI run and a review, and
  about 1,650 links in `docs/security/` to rewrite.
- A pull request that edits a test while its batch is open conflicts with the rename once.
- A checkout moved back to a commit from before the step keeps the erased files in `engine/`,
  and that commit's `npm run mochitest` does not know to replace them: `npm run import` does,
  because Surfer replaces a real file with its link. A lane starts from a reset engine and is not
  affected.

## What it gains

- Types in syntax: annotations, `as` and `satisfies` instead of about 7,700 JSDoc tags and
  3,050 comment casts, and `import type` in tests.
- One way to write a feature's core half, its browser half and its tests.
- The repository's JavaScript falls from 6.6 MB to about 0.3 MB, so the language statistic
  shows what the code is written in.
- No new class of error is caught: the files are checked today.

## Alternatives rejected

- **Leaving the mochitests as JavaScript** (ADR-028, decision 15): its reason, a generated tree
  and manifest, turned out not to apply, and the tests are 97% of the JavaScript left.
- **A git-ignored `tests/browser/erased/` that `browser.toml` names**: `head.js` is loaded from
  the test's own folder, so it would be needed in both folders during the conversion, and every
  test's URL and support-file path would change.
- **A git-ignored `tests/browser/erased/` with links of our own from `engine/`**: it works, and
  it adds a generated folder under `tests/` that Surfer also links, an ignore line and an
  exclusion in each tool, to hold files that only `engine/` needs.
- **The erased file beside its source in `tests/browser/`**: Surfer would link it with no step of
  ours, but every tool that reads the folder would see each test twice, and an edit made to the
  generated twin would be lost at the next run.
- **A generated mirror of all of `tests/browser/` with its own manifest**: it copies or links the
  folder's 147 other files to change the extension of 316.
- **`.mts` sources**: tests and head files are scripts.
- **Dropping the head declarations' generator**: decision 8.
- **A ratchet alone, with new tests in `.ts`**: it leaves a mixed folder with no end date.
- **Converting all 316 files in one pull request**: nobody can review 148,000 lines of renames,
  and it would conflict with every open pull request that touches a test.
- **Converting before #2395 and #2400**: decision 16.

## Settled questions

The questions this record left open, tracked in #2443, are settled in the decisions they
belong to:

- The 24 `.sjs` handlers stay JavaScript (decision 9).
- `noUncheckedIndexedAccess` for the tests is decided in #2400, never inside a conversion batch
  (decision 7).
- A batch rewrites its `docs/security/` links (decision 15).
- The erase step stays on the release path (decision 17).
- The six tests that found the repository through their own file's link read its path from
  `repoPath()`, which `npm run mochitest` feeds through `VIMMA_REPO` (decision 18).

## Consequences

- The contributor documentation (`CONTRIBUTING.md`, `ARCHITECTURE.md`, the runbook) describes
  the step and the `.ts` rule once the pilot has merged. (Since changed: they have since #2452.)
- A new test is still added as today: a `.ts` file, a `browser.toml` section naming
  `browser_vimma_<name>.js`, and whatever the build needs for a new manifest entry.
- The allowlist and the same-program check are removed when the last test has converted.
  ADR-004 then decides for `vimma.js`, the `.sjs` handlers, the page scripts and the
  default-pref files only. (Since changed: both were removed with the last two tests, and
  ADR-004 carries the note.)

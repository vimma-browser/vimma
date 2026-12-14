# Spec: browser-typescript

Status: accepted (Delivery steps 2 and 3 built: `tools/sync-browser.ts`, the `erased/` folder, the packaging rule and the stale-build message; every tool reads a browser `.mts` module, Semgrep in a second pass; step 4, the pilot: six modules converted and the ratchet with its allowlist of 148; step 5, the contributor docs in `CONTRIBUTING.md`, the contributor instructions, `ARCHITECTURE.md`, the runbook and `docs/specs/README.md`; step 6 built: `omarchy/`, `about/`, `split/`, `setup/`, `agent/`, `workspaces/`, `config/`, all of `host/` (its keys, small ops, bookmarks, PDF, private swap and service registry, then its tabs, pages, find, prompts, update notices and MCP switch, then its workspaces, panes, downloads, add-ons, logins, private windows, bookmark actions and last-tab rule, then its restart, tab search, live grep, agent line and chat ops, then its runners, window state, API commands and parent actor, then the window host `VimmaHost.sys`, then the agent gate `AgentGate.sys`), `ui/` and all of `actors/` (its twelve leaf modules, five page reading modules, three agent page modules and the actor pair), all of `services/` (the eight process services, then the API tokens, recorder, request channel and index worker, then the API host `ApiHost.sys`), and eight agent command helpers of `ctl/` (tab model, task sites, refusals, waits, steps, console, screenshot and agent pages), the control socket server `VimmaControl.sys`, and the agent's clicks and fills, key steps and downloads (`AgentAct.sys`, `AgentDrive.sys`, `AgentDownloads.sys`), and the update check `VimmaUpdates.sys`, then the agent commands `agent-commands` converted, no module left on the allowlist; step 7 to come) · Area: `src/browser/base/content/vimma/` (every module outside `core/`: `.mjs`
becomes `.mts`), `src/browser/base/content/vimma/jar.mn`, a new `tools/sync-browser.ts`,
`tools/sync-core.ts` (shares its erase function), `tools/core-ts.ts` (the same-program check),
`package.json` scripts, `tsconfig.json`, `eslint.config.mjs`, `tools/gen-vimma-modules.ts`,
`tools/layering/` (the packaging rule), `tools/security/test/chrome-source.test.ts`,
`tools/test/user-activation.test.ts`, `.gitignore`, `docs/security/12-agents-mcp.md`,
`docs/security/14-build-and-release-supply-chain.md` · Upstream patches: none · ADR: amends
[ADR-004](../adr/004-javascript-jsdoc.md) and decision 11 of
[ADR-027](../adr/027-core-typescript-erased.md); the first pull request of Delivery records the
accepted design as a new ADR (Since changed: recorded as
[ADR-028](../adr/028-browser-typescript-erased.md).)

Issue: [#2174](https://github.com/vimma-browser/vimma/issues/2174)

## Summary

Vimma's browser-side code, the 154 modules under `src/browser/base/content/vimma/` that Firefox
loads, is JavaScript with JSDoc types. This spec designs its move to TypeScript: the sources
become `.mts`, and a sync step writes each one with its types replaced by spaces into one
git-ignored folder that `jar.mn` packages under the URL the module has today. Nothing changes
for a user. A contributor writes types as syntax in the browser code, as in vimma-core, its
tests and the tools, and pays for it with one automatic step between an edit and the next launch.

## Problem

After [ADR-027](../adr/027-core-typescript-erased.md) vimma-core is TypeScript, and so are its
tests and `tools/` ([ADR-025](../adr/025-typescript-for-tools.md)). The browser-side code is the
last body of product code whose types live in comments, and it is the larger half: counted at
`d7d19fa9`, 154 `.mjs` modules and 89,218 lines in fifteen folders (`host/` 23,897, `actors/`
13,088, `ctl/` 12,315, `ui/` 11,065, `services/` 10,615, and ten smaller ones), 42 of them
`.sys.mjs`. Counted by line with simple patterns, they carry about 9,000 JSDoc type tags (`@param`,
`@returns`, `@type`, `@typedef` and the like), about 1,100 inline casts of the form
`/** @type {T} */ (x)`, 262 `@import` tags and 201 `import("…").T` type references.

A feature usually touches both sides: an action in core and the host code that applies it. Its
core half and its tests are then written with types in syntax and its browser half with types in
comments, in one pull request.

ADR-027 left this code out (decision 11), because Firefox loads these files as they are, through
Surfer's symlinks from `src/` into `engine/`, and erasing their types needs generated files
between the sources and those symlinks. ADR-027 counted such a generated tree as the build step inside the Firefox tree that ADR-004
rejected. This spec re-examines that judgement: it designs the step so that it runs outside
`mach` and keeps every line and column, says what it costs, and says whether it is worth it.

## Behaviour

Requirements on the sync step and the checks. `<vimma>` is `src/browser/base/content/vimma`.

1. `npm run sync-browser` **must** write, for every `<vimma>/<path>/<name>.mts` outside `core/`
   and `erased/`, the file `<vimma>/erased/<path>/<name>.mjs` holding the source with its types
   replaced by spaces. `Foo.sys.mts` becomes `Foo.sys.mjs`.
2. The erased text **must** have the source's length and line breaks, and each of its characters
   **must** be the source's character or a space; otherwise the step fails with the file, line and column, and removes that file's erased
   copy, so that a failed step cannot leave the previous text loadable.
3. The step **must** fail on syntax that cannot be erased (an `enum`, a parameter property, a
   `namespace` with code), naming the file and line.
4. The step **must** remove every file under `erased/` that has no `.mts` source, and every dangling link under `engine/browser/base/content/vimma/`, so that a deleted or
   renamed module cannot stay loadable in a local build. It **must** write only files whose
   text changed, each through a temporary file and a rename, so that a running build never
   reads a missing or half-written module.
5. `npm run import`, `npm start`, `npm run mochitest`, `npm run e2e` and `npm run typecheck`
   **must** run the step before anything reads the erased files. `npm run e2e` runs it for a
   build that links its chrome files to the checkout and skips it for a packaged one (a tarball,
   a dmg's Vimma.app), because a packaged build reads its own copies from `omni.ja` and the
   macOS smoke jobs run the harness with Node alone, without the npm packages the step needs.
6. A converted module **must** be served at the `chrome://browser/content/vimma/<path>/<name>.mjs`
   URL it had before, so that no import, actor registration, worker URL, page `<script>`,
   category entry or mochitest changes.
7. `npm run typecheck` **must** check a `.mjs` module, a mochitest and the URL map in
   `types/vimma-modules.d.ts` against the types of a `.mts` source, and **must not** read
   `erased/`.
8. A test **must** fail on a `.mjs` module under `<vimma>` that is not on the allowlist of
   modules still to convert, and on a listed one that is gone, so that the list only shrinks.
9. The same-program check **must** fail when a converted module, erased, does not parse to the
   program of its `.mjs` at the base commit, ignoring positions and comments.
10. With no `.mts` file in the tree, the step **must** leave the tree that Firefox packages
    byte-identical to the one before it existed.

## Research

Checked against Firefox 161.0.1 (`engine/config/milestone.txt`), Surfer 1.14.9, TypeScript 7.0.2
and amaro 1.3.0 on Node 22.23.3, at `d7d19fa9`.

**How a module reaches Firefox today.**

- `surfer import` makes one symbolic link in `engine/` for every file under `src/` that is not a
  `.patch` (`node_modules/@zen-browser/surfer/dist/commands/patches/copy-patches.js:61-65` lists
  them, `:45` links each with `ensureSymlink`). Files of any kind are linked: the folders'
  `README.md` files are in `engine/` today. vimma-core's git-ignored copy,
  `<vimma>/core/`, is linked the same way.
- `<vimma>/moz.build` declares `JAR_MANIFESTS += ["jar.mn"]`, and `browser/base/moz.build` reaches
  it through the `DIRS` line of `src/browser/base/moz-build.patch`. `jar.mn` has one line per browser
  module, `content/browser/vimma/host/tab-ops.mjs (host/tab-ops.mjs)`: the path inside the
  `chrome://browser/content/` package, then the source. Only `core/` is a pattern (`core/**/*.mjs`). One line already packages a generated,
  git-ignored file under a URL path that differs from its source:
  `content/browser/vimma/about/patches.json (/browser/config/vimma/patches.json)`.
- The build reads each line in `engine/python/mozbuild/mozbuild/frontend/emitter.py`
  (`_expand_jar_section`, lines 2188-2281). The destination and the source are independent
  paths. A source that does not exist in the source directory when the build is configured is
  looked for in the object directory instead, without a message (lines 2226-2238), so an
  erased file that is missing at that moment fails the build later, as a missing file in the
  object directory. A `*` before a line runs
  Mozilla's preprocessor over the file (`engine/python/mozbuild/mozbuild/jar.py:119-142`), which
  is line-based and knows `#if`-style directives only
  (`engine/python/mozbuild/mozbuild/preprocessor.py:4-21`); it cannot erase types, and a pattern
  cannot be preprocessed (emitter.py lines 2246-2250).
- In a local or artifact object directory the install is a link, not a copy
  (`engine/python/mozbuild/mozbuild/backend/fastermake.py:101-108`; the recursive make backend
  does the same, `recursivemake.py:1911`): `dist/bin/browser/chrome/…` links to `engine/…`,
  which links to `src/…` (`docs/runbook/testing.md`, "In a local objdir the chrome files are
  symlinks"; seen in a built tree). An edit to a module is therefore in place for the next
  launch with no build, which is how the code is developed today; how Firefox's startup cache
  treats an edited module was not traced. A new or moved file, or a changed `jar.mn` line,
  needs `npm run import` and `npx surfer build --ui`, because Surfer makes the links and the
  build records each install. Packaged builds pack `core/` and `patches.json` through the same
  links today; the packager itself was not traced.
- A content process may read these links only because `npm start` and the e2e harness set
  `security.sandbox.content.read_path_whitelist=<repo>/src/` (`tools/start.ts`,
  `docs/runbook/testing.md`; on macOS `security.sandbox.content.mac.testing_read_path1`, and
  the mochitest runner passes `--sandbox-read-whitelist`). A
  generated file outside `src/` would not be readable by a content process in a local build.
- A lane's `npm run lane:setup` copies the primary checkout's `engine/`, removes the links into
  that checkout and runs the worktree's own `npm run import`
  (`docs/runbook/parallel-browser-lanes.md`), so a step inside `npm run import` reaches every
  lane without a change to lanes.

**How modules are named and loaded.** Every browser module is loaded by its `chrome://` URL,
never by a file path:

- static and dynamic imports, and `ChromeUtils.importESModule`;
- the JSWindowActor pairs, registered with `esModuleURI`
  (`<vimma>/actors/VimmaActors.sys.mjs:209-212` and `:280-281`; the parent's URL comes from
  `vimma.js`);
- two `ChromeWorker` modules (`actors/grep-matcher.mjs:66`, `services/ApiHost.sys.mjs:1037`);
- three pages with `<script type="module" src="chrome://…">` (`about/about.html`,
  `setup/setup.html`, `start/start.html`), none with inline script;
- one category entry in `jar.mn` (`browser-before-ui-startup`, `services/AppLauncher.sys.mjs`);
- six upstream patches that import a Vimma module by URL.

No `loadSubScript`, frame script or `resource://` load of a Vimma module was found.

The mochitests name Vimma's modules by URL in about 1,300 places; a source path appears there only
inside a JSDoc type (`import("../../src/…/host/restart.mjs").Startup`). Outside `<vimma>`, what Firefox loads by path is the mochitests themselves, their `head*.js` and `.sjs` files (through `browser.toml`), the
default-pref files under `src/browser/branding/`, and `licence/*.html` (inputs of a generated
file in `moz-build.patch`).

**What the type checker does with `.mts`.** Measured in a throwaway project with the options of
the root `tsconfig.json` plus `erasableSyntaxOnly` and `verbatimModuleSyntax`:

- An import of `./Gate.sys.mjs` resolves to `Gate.sys.mts` beside the importer, from a `.mts`
  module, from a checked `.mjs` module and from a JSDoc `import("./ask.mjs").Ask`.
- `typeof import("../host/Gate.sys.mjs")` in a declaration file, the form
  `types/vimma-modules.d.ts` uses for each URL, resolves to the `.mts` source too.
- amaro in strip-only mode erases `Gate.sys.mts` to text of the same length: an `import type`
  line becomes blanks, an import of values is left as it is, and a `declare` field becomes
  blanks.

Node does not load `./x.mjs` from `x.mts`, which is why ADR-027 chose `.ts` for core (decision
6). No Node code imports a browser module: the tools that read them, read them as text
(`tools/security/test/chrome-source.test.ts`, `tools/layering/`, `tools/gen-vimma-modules.ts`).

**The packaging rule.** `npm run layering` fails on a `jar.mn` line whose module source differs
from its URL path (`tools/layering/packaging.ts`, `jarErrors`: "a module's URL must be its source
path"), a rule of `docs/security/12-agents-mcp.md` ("Packaging and file types"). The same check
knows the file types allowed under `<vimma>`, and `.mts` is not among them.

**Cost of the step.** `node tools/sync-core.ts` erases and writes core's 146 modules in about
0.1 s.

**Mutation testing.** Stryker mutates vimma-core only (`stryker.config.mjs`: the Vitest runner
over core's unit tests). The browser-side code has no mutation testing, because its tests are
mochitests and e2e scenarios that take minutes per run.

**Pace of change.** In the 14 days before `d7d19fa9`, 215 of about 480 commits touched the browser-side
code (`host/` 110, `services/` 89, `ctl/` 85, `ui/` 49, `actors/` 32) and 231 touched core.

## Design

1. **All browser modules convert, behind a pilot.** The 154 modules become TypeScript, because a
   tree left half converted keeps two ways of writing types for as long as it lasts (ADR-027,
   decision 8), and after core's conversion the browser code is where most types are still
   comments. The gain is stated plainly: types in syntax in place of 8,745 tags and 1,030 comment
   casts, `import type`, generics, overloads and `satisfies` without JSDoc workarounds, and one
   style across a feature's core half, browser half and tests. The gain in type safety is small,
   because this code is already checked with `strict` and `noUncheckedIndexedAccess`, and the
   hand-written declarations of Firefox's own interfaces (`types/firefox.d.ts`) stay as they are.
   The conversion stops after the pilot if the pilot shows a cost this spec did not find, because
   the pilot is the first time the step meets each way a module is loaded. Rejected: leaving the
   browser code as JavaScript with JSDoc, as ADR-027 decision 11 says today, because two ways of
   writing types would then stay for good; a ratchet in which old modules convert only when
   someone chooses to, because it leaves a mixed tree with no end date; and converting everything
   except `ctl/`, `actors/`, `updates/` and the agent gate, because the most sensitive code would
   stay the least readable.
2. **Sources are `.mts`, and imports do not change.** A module `x.mjs` becomes `x.mts` and
   `Foo.sys.mjs` becomes `Foo.sys.mts`, because the type checker resolves an import of `./x.mjs`
   to `x.mts` (Research), so every import, in code and in JSDoc, keeps the specifier Firefox
   resolves at run time: `./x.mjs`, `../core/y.mjs` or a `chrome://` URL. A conversion then
   touches no importer, and the erased text needs no rewriting. Rejected: `.ts` with `./x.ts`
   imports, as core has, because core's reason is that Node runs it unbuilt, which does not apply
   here, and it would make sync rewrite specifiers and every conversion edit its importers.
3. **The erased files go to one git-ignored folder, `<vimma>/erased/`.** `tools/sync-browser.ts`
   writes `erased/<path>/<name>.mjs` for each source, mirroring the folders, because one folder
   takes one `.gitignore` line and one exclusion in each tool, as `core/` does, and no folder
   ever holds a source and its generated twin. It lies under `src/`, so that Surfer links it and
   a content process may read it (Research). Rejected:
   - the erased file beside its source, because `.gitignore` cannot say "ignore `x.mjs` where
     `x.mts` exists", and every tool that globs `<vimma>` would see each module twice;
   - moving the sources to a package and generating all of `<vimma>`, because it renames every
     file twice over and breaks the paths that more than 120 documents name;
   - `GENERATED_FILES` in `moz.build` with the erased files in the object directory, which the
     jar manifest would find (Research), because it runs Node and a package from this repository
     inside `mach build`, the build step in the Firefox tree that ADR-004 rejected, and because
     an edit would then need a build instead of a launch;
   - the jar manifest's preprocessor, because it cannot erase types (Research).
4. **`jar.mn` names the erased file, under the same URL.** A converted module's line changes
   from `(host/tab-ops.mjs)` to `(erased/host/tab-ops.mjs)` and its destination stays
   `content/browser/vimma/host/tab-ops.mjs`, so that the module keeps its URL (Behaviour 6) and no importer learns of the conversion.
   The packaging rule (Research) is narrowed to match: a module's source is its URL path, or
   exactly `erased/<URL path>` where a tracked `<path>.mts` exists and no `.mjs` twin does,
   because the rule exists so that a URL cannot serve an unexpected file, and that still holds.
   `docs/security/12-agents-mcp.md` states the new rule, and the change is security-reviewed
   with the erase step. The lines stay explicit, one per module,
   because `jar.mn` is the reviewed list of what ships and `tools/gen-vimma-modules.ts` builds
   the URL map from it; that tool maps a line whose source is under `erased/` to the `.mts` source. The cost is
   that a conversion changes `jar.mn` lines, so after a slice merges, every checkout and lane
   that takes it needs `npm run import` and `npx surfer build --ui` once, as after any pull
   request that adds a module (26 commits changed `jar.mn` in the 14 days measured). The sync
   step fails with that instruction when a link in the built tree does not lead to the file
   `jar.mn` names, so that a stale build is an error message and not a module that fails to
   load.
5. **One erase function, with the blanks-only check.** `tools/sync-browser.ts` calls the
   `stripTypes` function of `tools/sync-core.ts`: amaro in strip-only mode, then the check that
   the result differs from the source by blanks alone (ADR-027, decisions 3 and 4), because one
   stripper and one check for everything Firefox loads leave one place to review and to update.
   For browser modules the invariant is stronger than for core, since nothing is rewritten
   afterwards: the file Firefox loads is the reviewed file with spaces over its types, and
   anyone can compare the two.
6. **No source map, and stack traces keep their positions.** Blanking keeps every line and
   column, so `chrome://browser/content/vimma/host/tab-ops.mjs:120:7` in a stack trace, a
   mochitest failure or the Browser Console is line 120, column 7 of `host/tab-ops.mts`. The Browser Toolbox is expected to show the module with blanks where the types were, as for
   core; the pilot confirms it. A `sourceMappingURL`
   comment was rejected, because it would add text to the erased file, which decision 5's check
   refuses, for a mapping that is the identity.
7. **The step runs by itself wherever a build is started.** `npm run import`, `npm start`,
   `npm run mochitest`, `npm run e2e` and `npm run typecheck` run it first, because today an edit
   to a browser module applies at the next launch with no command, and a forgotten manual step
   would run the old code without any error. It costs about 0.1 s (Research). Inside `npm run import` it runs before `surfer import`, where `sync-core` runs, because the
   erased files must exist when Surfer links them and when the build is configured (Research).
   A new or converted module still needs `npm run import` and `npx surfer build --ui`
   (decision 4). The same commands run
   `sync-core` too, so that an edit to core stops needing a manual step. Rejected: a manual
   `npm run sync-browser` after each edit, because a forgotten run fails silently, and a file
   watcher, because it is one more process to start and it misses edits made while it is not
   running. A build started without
   these commands (the binary run by hand) runs the last erased files, as it runs the last copy
   of core today.
8. **Only erasable syntax.** The configuration that checks `.mts` files sets
   `erasableSyntaxOnly` and `verbatimModuleSyntax`, and a class declares its fields with
   `declare`, because a plain field declaration survives erasure as a property definition
   (ADR-027, decision 5); the browser code has 60 classes, actors among them. The strictness
   flags stay as they are during the conversion, because a new flag would force changes of logic
   into pull requests that must make none.
9. **A conversion changes no behaviour, and a check proves it.** A conversion is a rename plus
   types moved from comments to syntax. `tools/core-ts.ts same-program` is extended to browser
   modules: the `.mjs` at the base commit and the erased `.mts` must parse to the same program,
   ignoring positions and comments. This check carries more weight here than in core, because no
   mutation testing covers this code (Research); core's conversion removes that tool
   with its last module (ADR-027, Consequences), and step 3 of Delivery restores it if it has
   gone by then. A type error that needs a change of logic is fixed first, in its own pull
   request against the `.mjs` file.
10. **The tools learn `.mts` before the first module converts.** Every tool that finds browser
    modules by suffix is changed first, with a test that plants a `.mts` file: the type check's `include` and the test of it, eslint (through amaro, as for `tools/`, with
    `erased/` ignored as `core/` is), the source scans of
    `tools/security/test/chrome-source.test.ts` and `tools/test/user-activation.test.ts` (which
    must read `.mts` and skip `erased/`), `tools/test/chrome-css.test.ts`,
    `tools/test/feature-prefs.test.ts`, `tools/test/typescript-tools.test.ts`, the layering check
    with its list of file types, the diagrams, arch-lint, the comment wording check and
    `gen-vimma-modules`. An eslint block that names one module (the blocks that allow the
    component registrar in named files, for example) is changed to match both suffixes in the
    same step, so that no slice can drop a restriction by renaming a file. Whether Semgrep and
    CodeQL, the required scans, read `.mts` files was not checked; that step checks it and
    fixes their configuration (`.semgrepignore` gains `erased/`) before any module converts. Reason: a scan that silently
    stops seeing a converted file is a security check switched off by a rename.
11. **Small folders first, security-sensitive folders last.** The order is in Delivery. The
    pilot covers each way a module is loaded once (a system module, a page's module, a module in
    a content process and a worker), because loading is where erasure can fail in a way no unit
    test sees. `ctl/`, `actors/`, `host/AgentGate.sys.mjs`, `services/` and `updates/` convert
    last, so that the step has run on the rest of the tree and through several releases before
    it touches the control socket, the agent gate, the content process and the updater. Each of
    their slices gets a security review by a fresh session, and `updates/` also an update
    rehearsal (decision 14), because a mistake there reaches the agent boundary or the update
    chain. Rejected: these folders first, while reviewers are most alert, because the step would
    then meet its first unknowns in the code where a fault costs most.
12. **Feature work has the right of way.** In 14 days 215 commits touched this code (Research),
    so a conversion is planned around features, not the other way round:
    - conversion pull requests are open together only as a batch of two or three slices in
      different folders that edit no neighbouring lines in the three files every slice edits
      (`jar.mn`, `tools/test/browser-mjs-allowlist.txt` and `types/vimma-modules.d.ts`) and no
      shared host file. Lines are neighbours when they are next to each other in a file as it
      will be when the batch starts, because the allowlist shrinks as slices merge and so makes
      new neighbours. Hunks that do not touch merge in any order, so a conflict between the
      slices of a batch cannot occur by construction, and the wave takes 18 rounds instead of 30.
      A slice that touches `host/VimmaHost.sys.mjs` runs alone, because changes to shared host
      files run one after another. Rejected: one conversion pull request at a time, because it
      holds back slices that cannot conflict; and slices open together by folder alone, because
      the shared files interleave folders (`host/` appears in nine separate runs of `jar.mn`),
      so slices of different folders can still be neighbours there;
    - a slice converts only files that no open pull request touches, and shrinks or waits when
      one appears;
    - a slice is opened and merged within a day, and holds at most about 4,000 lines, so that
      a conflicting branch meets it once;
    - `services/ApiHost.sys.mjs` and `ctl/agent-commands.mjs`, the two most edited files (68
      and 67 commits in those 14 days), and `host/VimmaHost.sys.mjs`, the largest host module,
      each convert alone, right after a release is tagged, unlike the pilot (Delivery 4) and the
      other slices, because each is a large or central file: converted at the start of a release
      cycle, it gets a full cycle of nightly runs alone before a release carries it;
    - from the pilot on a new module is `.mts` (Behaviour 8), so the backlog only shrinks.
13. **What stays JavaScript.**
    - Mochitests, their `head*.js` files and `.sjs` handlers, because the harness loads them by
      path through `browser.toml`, so erasing them would need a generated test tree and
      manifest; they are type-checked as they are (`tests/tsconfig.json`,
      `tools/sjs-typecheck.ts`).
    - `vimma.js`, because it is a classic script that `browser.xhtml` loads into the window's
      global scope, 253 lines that only wire modules together.
    - The default-pref files under `src/browser/branding/`, which Firefox's build preprocesses,
      and the pages' HTML, CSS and `omarchy/vimma-theme-reload.sh`.
    - `core/`, which `sync-core` owns.
14. **Reviews follow the risk.** The pull request that adds the erase step is on the release
    path: it gets a security review by a fresh session and merges only with the maintainer's
    approval, as ADR-027 decision 10 requires for core's. Each slice of a security-sensitive
    folder gets a security review by a fresh session (Security and privacy). Every other slice
    gets a fresh reviewer who re-runs the same-program check and reads the diff of types, and
    merges when green, since that check shows the slice changes no behaviour. The maintainer
    approves step 2 of Delivery only; agents merge every other pull request once it is green and
    its review has passed, including the security-sensitive slices, because the same-program
    check shows that a slice changes no behaviour and the security review reads the types.
15. **The groundwork runs alongside core's conversion, and the pilot once core's remaining
    modules lie outside the pilot's folders.** Steps 1 to 3 of Delivery may merge while core's
    conversion (#1246) is still under way, because they convert no file and conflict with
    nothing. The pilot (step 4) may start while core still converts `updates/` and `index.mjs`,
    because those modules lie outside the pilot's folders (`start/`, `search/` and `actors/`), so
    the two waves no longer rename the same files and the conflict this decision guards against
    cannot occur. The wave (step 6) waits until core's conversion has closed, so that the two
    waves never rename files at the same time.
    Rejected: waiting for core's conversion and a release with core fully erased before any step,
    because the groundwork gains nothing from the wait; holding the pilot until core's
    conversion has closed, because the files it guarded are no longer shared; and converting
    browser modules in parallel with the bulk of core's wave, because two renaming waves would
    conflict.

## Security and privacy

The change adds a step between the reviewed text and the text Firefox loads, for code that runs
with full privileges. No new surface is exposed to a page, an agent or the network.

- **The packaging rule** changes as decision 4 says, and `docs/security/12-agents-mcp.md` with
  it.
- **The erase step.** A faulty or compromised stripper can remove text but cannot add any
  (decision 5), and a removal that changes behaviour has to pass the parser, the mochitests and
  the e2e scenarios, which load the erased files. amaro is already on the release path
  (`docs/security/14-build-and-release-supply-chain.md`, B3 and B24). The first pull request adds
  an item beside B24 for the browser-side step.
- **Checks that read source.** `docs/security/` rules such as "no string reaches the DOM as HTML"
  are tests over the source text (`tools/security/test/chrome-source.test.ts`), and eslint
  restricts some interfaces to named files. Decision 10 moves them to `.mts` first.
- **`ctl/`** (the control socket, `docs/security/01-control-socket.md`, and the agent commands,
  `docs/security/12-agents-mcp.md`), **`host/AgentGate.sys.mjs`** (the agent gate) and
  **`services/`** (recorded APIs, `docs/security/23-recorded-apis.md`): each slice passes the
  same-program check, re-run by the reviewer; the reviewer confirms that no added type is `any`
  and that no `as` stands where the JavaScript validated a value at run time (the check already
  proves the validation code is unchanged); the full mochitest and e2e suites run on the slice,
  as on every pull request; and the paths that `docs/security/` names are renamed in the same
  slice, with `npm run security-links` passing.
- **`actors/`** (the content process, `docs/security/13-page-modes.md`, `15-live-grep.md`,
  `20-pdf-viewer.md`): the same, and the slice is run in a local build with the default content
  sandbox, where a module the content process cannot read fails the e2e scenario
  `m0-content-actor` and logs `Failed to load chrome://browser/content/vimma/…`.
- **`updates/VimmaUpdates.sys.mjs`:** the same, with a full security review and an update
  rehearsal (`docs/runbook/ci-update-keys-and-update-host.md`), because this module decides
  which update the browser accepts and installs.
- **Mutation testing** does not apply: Stryker covers vimma-core only (Research).

## Tests

Written first and seen to fail, in Vitest under `tools/test/` unless another layer is named.

- Behaviour 1: `sync-browser writes erased/<path>/<name>.mjs for each .mts, .sys.mts included`.
- Behaviour 2: `sync-browser refuses erased text that is not the source with blanks`, with a
  faulty stripper passed in.
- Behaviour 3: `sync-browser fails on an enum, a parameter property and a namespace with code`.
- Behaviour 4: `sync-browser removes an erased file whose source is gone`.
  Also `sync-browser removes a dangling link under engine/` and `sync-browser leaves an unchanged
erased file untouched`.
- Behaviour 5: `import, start, mochitest, e2e and typecheck run sync-browser first`, over
  `package.json` and the tools' entry points.
- Behaviour 6: `gen-vimma-modules maps a line with an erased source to the same URL and the .mts
file`, and the pilot's mochitests, unchanged, load the converted modules by URL.
- Behaviour 7: a type-check fixture in which a `.mjs` module and a URL import each misuse a `.mts`
  module's export and get the error; `the type check does not read erased/`.
- Behaviour 8: `a browser .mjs module is on the allowlist or fails` (`mjs-ratchet.test.ts`).
- Behaviour 9: `same-program fails on a field without declare, a stray value import and an
edited condition` in a browser module.
- Behaviour 10: `with no .mts file, the packaged tree is unchanged`, comparing `jar.mn` and the
  files it names before and after.
- Decision 4: `jarErrors: a module is packaged from its own path or from erased/ with a .mts
source and no .mjs twin` (`tools/layering/test/layering.test.ts`), and `sync-browser fails with
the import instruction when a built link does not lead to the file jar.mn names`.
- Decision 10: for each tool, a test that plants a `.mts` file and expects the tool to report on
  it.
- Mochitest and e2e: no new test. The existing suites load every converted module from
  `erased/`, and a nightly run (a full build and package) must be green on the pilot before the
  next slice.

## Docs and changelog

No `docs/guide.md` change and no user-visible changelog line. A new ADR records the decisions
and amends ADR-004 and ADR-027 decision 11, each of which gets a note pointing to it.
`CONTRIBUTING.md` gains "TypeScript in the browser code" beside "TypeScript in vimma-core";
the contributor instructions name `npm run sync-browser` and the `.mts` rule; `ARCHITECTURE.md` names `erased/`;
`docs/runbook/testing.md` says that an edit applies at the next launch through the sync step.
`docs/specs/README.md` gets one "Since changed" note saying that `<name>.mjs` under
`src/browser/base/content/vimma/` in a spec names `<name>.mts` once its folder has converted,
because about 1,400 references in more than 120 documents name these files and implemented specs are frozen.

## Delivery

Each pull request is `Part of` the issue; the last one closes it. Sizes are source lines.

1. docs: the ADR, with the notes in ADR-004 and ADR-027.
2. build: `tools/sync-browser.ts`, `npm run sync-browser`, the commands that run it
   (Behaviours 1 to 5 and 10), `.gitignore`, the item in `docs/security/14-…`, the packaging rule and its text in
   `docs/security/12-agents-mcp.md`, the stale-build message of decision 4. No `.mts` file.
   Security review; the maintainer approves.
3. test: every tool sees a browser `.mts` (decision 10, Behaviours 7 to 9).
4. refactor: the pilot, about 900 lines in six modules: `start/` (a system module and a page's
   module), `search/` (two system modules) and `actors/grep-matcher.mjs` with
   `actors/grep-worker.mjs` (a content-process module and its worker); the ratchet with its
   allowlist of the 148 modules left. It merges once green and reviewed, without waiting for a
   release tag, because the mochitest and e2e suites and the nightly run gate it as they gate any
   change, so holding it for a tag gains nothing, and several steps may ship in one release. A
   nightly run must be green on it before step 5. Go or stop is decided here (decision 1).
5. docs: `CONTRIBUTING.md`, the contributor instructions, `ARCHITECTURE.md`, the runbook, the note in
   `docs/specs/README.md`.
6. The wave, one slice per pull request, in this order, in batches where decision 12 allows:
   - `omarchy/` (187), `about/` (1,064), `split/` (1,828), `setup/` (1,968);
   - `agent/` (3,305), `workspaces/` (3,646), `config/` (4,170);
   - `ui/` (11,065) in three slices;
   - `host/` (23,897) without `AgentGate.sys.mjs`, in seven slices that follow the layering
     check's order of imports, `VimmaHost.sys.mjs` (3,372) alone and last;
   - `services/` (10,615) in three slices, `ApiHost.sys.mjs` (6,363) alone; security review;
   - `actors/` (13,088) in four slices; security review;
   - `ctl/` (12,315) in four slices, `agent-commands.mjs` (5,327) alone; security review;
   - `host/AgentGate.sys.mjs` (988); security review;
   - `updates/` (1,355); full security review and an update rehearsal.
7. chore: the allowlist is empty; remove it and what only the conversion used.

That is about 35 pull requests.

## Open questions

None. The questions this spec raised are answered in Design, decisions 1, 2, 3, 7, 11, 14 and 15.

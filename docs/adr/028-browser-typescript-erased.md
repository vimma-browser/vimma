# ADR-028: The browser-side code is TypeScript, erased by sync-browser

- Status: Accepted; decision 15 amended by [ADR-029](029-mochitests-typescript-erased.md) (the
  mochitests and their head files move to TypeScript)
- Date: 2026-12-08
- Amends: [ADR-004](004-javascript-jsdoc.md) ("JavaScript ES modules with JSDoc types") and
  [ADR-027](027-core-typescript-erased.md), decision 11, for the modules under
  `src/browser/base/content/vimma/`
- Spec: [browser-typescript](../specs/browser-typescript.md), issue #2174

## Context

ADR-004 chose JavaScript with JSDoc types so that the code Firefox loads needs no compile step
inside the Firefox tree. ADR-025 moved `tools/` and vimma-core's tests to TypeScript, and ADR-027
decided the same for `packages/vimma-core/src`, whose types `npm run sync-core` erases on the way
to the browser; that conversion is under way (#1246). (Since changed: it has completed.) ADR-027 left the browser-side code out (decision 11): Firefox loads those files as they
are, through Surfer's symlinks from `src/` into `engine/`, and that record counted a generated
tree between the two as the build step ADR-004 rejected.

Once core has converted, the browser-side code is the last body of product code whose types live
in comments, and it is the larger half. Counted at `d7d19fa9`, `src/browser/base/content/vimma/` (`<vimma>`
below) holds 154 `.mjs` modules outside `core/`, 42 of them `.sys.mjs`, and 89,218 lines in
fifteen folders. Counted by line with simple patterns, they carry about 9,000 JSDoc type tags,
about 1,100 casts of the form `/** @type {T} */ (x)`, 262 `@import` tags and 201 `import("…").T`
type references. A feature usually touches both sides, an action in core and the host code that
applies it, so one pull request is written in two styles.

The gain in type safety is small, and this record does not claim more: the code is already
checked with `strict` and `noUncheckedIndexedAccess`, and the hand-written declarations of
Firefox's own interfaces (`types/firefox.d.ts`) stay as they are. What the move buys is types in
syntax instead of comments, `import type`, generics, overloads and `satisfies` without JSDoc
workarounds, and one way to write a feature's core half, its browser half and its tests.

The spec re-examined ADR-027's judgement against Firefox 161.0.1, Surfer 1.14.9, TypeScript 7.0.2
and amaro 1.3.0 on Node 22.23.3. What it found, with file and line references in its Research
section:

- `surfer import` links every file under `src/` that is not a `.patch` into `engine/`, generated
  and git-ignored files included: `<vimma>/core/`, sync-core's copy, is linked that way today.
- A `jar.mn` line names a destination inside the `chrome://browser/content/` package and a
  source, and the two are independent paths. One line already packages a generated file under a
  URL path that differs from its source (`about/patches.json`).
- In a local or artifact object directory an installed chrome file is a link to `engine/`, which
  links to `src/`. An edit to a module is therefore in place at the next launch with no build (how
  Firefox's startup cache treats an edited module, and the packager of a release build, were not
  traced). A
  new or moved file, or a changed `jar.mn` line, needs `npm run import` and
  `npx surfer build --ui`.
- A content process in a local build may read those links only because the launch commands allow
  it to read `<repo>/src/`. A generated file outside `src/` would not be readable there.
- Every browser module is loaded by its `chrome://` URL, never by a file path: imports,
  `ChromeUtils.importESModule`, the JSWindowActor registrations, two workers, three pages' module
  scripts, one category entry and the upstream patches (five import a module; a sixth loads
  `vimma.js`). The mochitests name these URLs in about
  1,300 places.
- tsc resolves an import of `./x.mjs` to `x.mts` beside the importer: from a `.mts` module, from
  a checked `.mjs` module, from a JSDoc `import("./x.mjs").T`, and from the
  `typeof import("…")` form that `types/vimma-modules.d.ts` uses for each URL.
- amaro in strip-only mode erases a `.mts` module to text of the same length, as it does for
  core.
- No Node code imports a browser module; the tools that read them, read them as text.
- `node tools/sync-core.ts` reads and writes core's 146 modules, erasing the converted ones, in
  about 0.1 s.
- Stryker mutates vimma-core only. The browser-side code has no mutation testing, because its
  tests are mochitests and e2e scenarios that take minutes per run.
- In the 14 days before `d7d19fa9`, 215 of about 480 commits touched the browser-side code, and
  26 changed `jar.mn`.

So a step that erases types can run outside `mach`, write its output where Surfer already links
generated files, and keep every URL, line and column. That is the ground for amending ADR-027's
decision 11.

## Decision

1. **All browser modules convert, behind a pilot.** The 154 modules become TypeScript, because a
   tree left half converted keeps two ways of writing types for as long as it lasts (ADR-027,
   decision 8), and after core's conversion the browser code is where most types are still
   comments. The conversion stops after the pilot if the pilot shows a cost the spec did not
   find, because the pilot is the first time the step meets each way a module is loaded.
2. **Sources are `.mts`, and imports do not change.** `x.mjs` becomes `x.mts` and `Foo.sys.mjs`
   becomes `Foo.sys.mts`, because tsc resolves an import of `./x.mjs` to `x.mts` (Context). Every
   import, in code and in JSDoc, keeps the specifier Firefox resolves at run time (`./x.mjs`,
   `../core/y.mjs` or a `chrome://` URL), so a conversion touches no importer and the erased text
   needs no rewriting.
3. **The erased files go to one git-ignored folder, `<vimma>/erased/`.** `tools/sync-browser.ts`
   (`npm run sync-browser`) writes `erased/<path>/<name>.mjs` for each `<path>/<name>.mts`,
   mirroring the folders. One folder takes one `.gitignore` line and one exclusion in each tool,
   as `core/` does, and no folder ever holds a source beside its generated twin. It lies under
   `src/`, so that Surfer links it and a content process may read it (Context). The step removes
   an erased file whose source is gone, and a dangling link under
   `engine/browser/base/content/vimma/`, so that a deleted or renamed module cannot stay loadable
   in a local build. It writes only files whose text changed, each through a temporary file and
   a rename, so that a running build never reads a missing or half-written module.
4. **`jar.mn` names the erased file, under the same URL.** A converted module's line changes from
   `(host/tab-ops.mjs)` to `(erased/host/tab-ops.mjs)`, and its destination stays
   `content/browser/vimma/host/tab-ops.mjs`, so the module keeps its URL and no import, actor
   registration, worker URL, page script, category entry or mochitest changes. The packaging rule
   of `npm run layering` (`tools/layering/packaging.ts`: "a module's URL must be its source
   path"; `docs/security/12-agents-mcp.md`, "Packaging and file types") is narrowed to match: a module's source is its URL path, or
   exactly `erased/<URL path>` where a tracked `<path>.mts` exists and no `.mjs` twin does. The
   rule exists so that a URL cannot serve an unexpected file, and that still holds. The lines
   stay explicit, one per module, because `jar.mn` is the reviewed list of what ships and
   `tools/gen-vimma-modules.ts` builds the URL map from it; that tool maps a line whose source is
   under `erased/` to the `.mts` source. The sync step fails, naming `npm run import` and
   `npx surfer build --ui`, when a link in the built tree does not lead to the file `jar.mn`
   names, so that a stale build is an error message and not a module that fails to load.
5. **One erase function, with the blanks-only check.** `tools/sync-browser.ts` calls the
   `stripTypes` function of `tools/sync-core.ts`: amaro in strip-only mode, then the check that
   the result has the source's length and line breaks and that each character is the source's or
   a space (ADR-027, decisions 3 and 4). One stripper and one check for everything Firefox loads
   leave one place to review and to update. A failed check names the file, line and column and
   removes that file's erased copy, so that a failed step cannot leave the previous text
   loadable. For browser modules the invariant is stronger than for core, since nothing is
   rewritten afterwards: the file Firefox loads is the reviewed file with spaces over its types.
   (Since changed: with amaro 2, the check also accepts the `;` amaro writes over the first
   character of a declaration it erases on a line of its own after a `}`, after the declaration
   before or at the top of the module, and nothing else; ADR-027, decision 4.)
6. **No source map.** Blanking keeps every line and column, so
   `chrome://browser/content/vimma/host/tab-ops.mjs:120:7` in a stack trace, a mochitest failure
   or the Browser Console is line 120, column 7 of `host/tab-ops.mts`.
7. **The step runs by itself wherever a build is started.** `npm run import`, `npm start`,
   `npm run mochitest`, `npm run e2e` and `npm run typecheck` run it before anything reads the
   erased files, because today an edit to a browser module applies at the next launch with no
   command, and a forgotten manual step would run the old code without any error. Inside
   `npm run import` it runs before `surfer import`, where sync-core runs, because the erased
   files must exist when Surfer links them and when the build is configured. The same commands
   run sync-core too, so that an edit to core stops needing a manual step. A build started
   without these commands (the binary run by hand) runs the last erased files, as it runs the
   last copy of core today.
8. **Only erasable syntax.** The configuration that checks `.mts` files sets `erasableSyntaxOnly`
   and `verbatimModuleSyntax`, and the step fails on an `enum`, a parameter property or a
   `namespace` with code, naming the file and line. A class declares its fields with `declare`,
   because a plain field declaration survives erasure as a property definition (ADR-027,
   decision 5); the browser code has 60 classes, actors among them. The strictness flags stay as
   they are during the conversion, because a new flag would force changes of logic into pull
   requests that must make none. (Since changed: after the last module converted, #2403 turned
   on six more flags in the root `tsconfig.json`, for the browser code as for core; ADR-027,
   decision 5, lists them and why.)
9. **The type check reads the sources, never `erased/`.** A `.mjs` module, a mochitest and the
   URL map in `types/vimma-modules.d.ts` are checked against the types of a `.mts` source, which
   tsc finds by itself (Context). Core needed a generated `core/<name>.d.mts` for this (ADR-027,
   decision 7); the browser code needs none.
10. **A conversion changes no behaviour, and a check proves it.** A conversion is a rename plus
    types moved from comments to syntax. `tools/core-ts.ts same-program` is extended to browser
    modules: the `.mjs` at the base commit and the erased `.mts` must parse to the same program,
    ignoring positions and comments. The check carries more weight here than in core, because no
    mutation testing covers this code (Context). A type error that needs a change of logic is
    fixed first, in its own pull request against the `.mjs` file.
11. **The tools learn `.mts` before the first module converts.** Every tool that finds browser
    modules by suffix is changed first, with a test that plants a `.mts` file: the type check,
    eslint (through amaro, with `erased/` ignored as `core/` is), the source scans under
    `tools/security/` and `tools/test/`, the layering check with its list of file types, the
    diagrams, arch-lint, the comment wording check and `gen-vimma-modules`. An eslint block that
    names one module is changed to match both suffixes in the same step. Whether Semgrep and
    CodeQL read `.mts` files was not checked; that step checks it and fixes their configuration
    (`.semgrepignore` gains `erased/`). Reason: a scan that silently stops seeing a
    converted file is a security check switched off by a rename.
12. **A ratchet from the pilot on.** A test fails on a `.mjs` module under `<vimma>` that is not
    on the allowlist of modules still to convert, and on a listed one that is gone, so a new
    module is `.mts` and the backlog only shrinks.
13. **Small folders first, security-sensitive folders last.** The pilot covers each way a module
    is loaded once (a system module, a page's module, a module in a content process and a
    worker), because loading is where erasure can fail in a way no unit test sees. It merges
    right after a release is tagged, and a nightly run (a full build and package) must be green
    on it before anything else converts. (Since changed: the pilot merges without waiting for a
    release tag; spec browser-typescript, Delivery step 4.) `ctl/`, `actors/`, `host/AgentGate.sys.mjs`, `services/`
    and `updates/` convert last, so that the step has run on the rest of the tree and through
    several releases before it touches the control socket, the agent gate, the content process
    and the updater.
14. **Feature work has the right of way.** In 14 days 215 commits touched this code (Context), so
    a conversion is planned around features. One browser-side conversion pull request is open at
    a time, because slices of `host/` share importers. A slice converts only files that no open
    pull request touches (it shrinks or waits when one appears), holds at most about 4,000 lines and is opened and merged within a day,
    so that a conflicting branch meets it once. `services/ApiHost.sys.mjs`,
    `ctl/agent-commands.mjs` and `host/VimmaHost.sys.mjs` each convert alone, right after a
    release is tagged, because the first two are the most edited files and the third is the
    largest host module. (Since changed: slices may be open together in batches of two or three
    that edit no neighbouring lines in `jar.mn`, the allowlist and `types/vimma-modules.d.ts`
    and no shared host file, so the wave takes 18 rounds instead of 30 without a conflict; these
    three still convert alone after a release tag; spec browser-typescript, decision 12.)
15. **What stays JavaScript.**
    - Mochitests, their `head*.js` files and `.sjs` handlers, because the harness loads them by
      path through `browser.toml`, so erasing them would need a generated test tree and
      manifest. They are type-checked as they are. (Since changed:
      [ADR-029](029-mochitests-typescript-erased.md) moves the mochitests and their head files
      to TypeScript, because the erased file can take the place of Surfer's link in `engine/`
      with no generated tree or manifest; the `.sjs` handlers stay JavaScript; #2443.)
    - `vimma.js`, because it is a classic script that `browser.xhtml` loads into the window's
      global scope, 253 lines that only wire modules together.
    - The default-pref files under `src/browser/branding/`, which Firefox's build preprocesses,
      and the pages' HTML, CSS and `omarchy/vimma-theme-reload.sh`.
    - `core/`, which sync-core owns (ADR-027).
16. **Reviews follow the risk.** The pull request that adds the erase step is on the release
    path: it gets a security review by a fresh session and merges only with the maintainer's
    approval, as ADR-027 decision 10 requires for core's. Each slice of `ctl/`, `actors/`,
    `services/`, the agent gate and `updates/` gets a security review by a fresh session, and
    `updates/` also an update rehearsal, because a mistake there reaches the agent boundary or
    the update chain. That review confirms that no added type is `any` and that no `as` stands
    where the JavaScript validated a value at run time. Every other slice gets a fresh reviewer who re-runs the same-program check
    and reads the diff of types. Every pull request but the erase step's merges once it is green
    and its review has passed, the security-sensitive slices included, because the same-program
    check shows that a slice changes no behaviour and the security review reads the types.
17. **The groundwork runs alongside core's conversion, the pilot after it.** The erase step and
    the tools' changes may merge while core's conversion (#1246) is under way, because they
    convert no file and conflict with nothing. The pilot and the slices after it wait until
    core's conversion has closed, so that the two never rename files at the same time. With no
    `.mts` file in the tree, the step leaves the tree that Firefox packages byte-identical to the
    one before it existed.

## Reasoning

- **ADR-004's property is kept, not its letter.** ADR-004 wanted no compile step inside the
  Firefox tree, patches and stack traces that map one to one to the source, and a Browser
  Toolbox that works directly. The step runs in Node before `surfer import`, outside `mach`;
  `moz.build` and the Surfer integration do not change; and blanking keeps every position.
- **ADR-027's objection was to where the step runs, and it does not run there.** Decision 11 of
  that record equated a generated tree with a build step in the Firefox tree. The generated
  folder is one more set of files under `src/` that Surfer links, as `core/` has been since
  sync-core existed.
- **The check is the trust boundary, not the stripper.** As for core, the repository trusts a
  comparison of two strings that runs wherever the erased files are made. A faulty or compromised
  stripper can remove text but never add any, and a removal that changes behaviour has to pass
  the parser, the mochitests and the e2e scenarios, which load the erased files.
- **The same route has been walked twice, and core is on it now.** `tools/` and core's tests
  moved by rename plus types-to-syntax, one area per pull request, and core's pilot has merged
  the same way. The browser code follows the same steps with core's erase function and core's
  same-program check.

## Alternatives rejected

- **Leaving the browser code as JavaScript with JSDoc**, as ADR-027 decision 11 said: two ways of
  writing types would then stay for good.
- **A ratchet alone, converting a module when someone chooses to**: it leaves a mixed tree with
  no end date.
- **Converting everything except `ctl/`, `actors/`, `updates/` and the agent gate**: the most
  sensitive code would stay the least readable.
- **Those folders first, while reviewers are most alert**: the step would meet its first unknowns
  in the code where a fault costs most.
- **`.ts` sources with `./x.ts` imports, as core has**: core's reason is that Node runs it
  unbuilt, which does not apply here, and it would make the step rewrite specifiers and every
  conversion edit its importers.
- **The erased file beside its source**: `.gitignore` cannot say "ignore `x.mjs` where `x.mts`
  exists", and every tool that globs `<vimma>` would see each module twice.
- **Moving the sources to a package and generating all of `<vimma>`**: it renames every file
  twice over and breaks the paths that more than 120 documents name.
- **`GENERATED_FILES` in `moz.build`, with the erased files in the object directory**: it runs
  Node and a package from this repository inside `mach build`, the build step in the Firefox
  tree that ADR-004 rejected, and an edit would then need a build instead of a launch.
- **The jar manifest's preprocessor**: it is line-based and knows `#if`-style directives only, so
  it cannot erase types.
- **A `sourceMappingURL` comment**: it would add text to the erased file, which decision 5's
  check refuses, for a mapping that is the identity.
- **A manual `npm run sync-browser` after each edit**: a forgotten run fails silently.
- **A file watcher**: one more process to start, and it misses edits made while it is not
  running.
- **Waiting for core's conversion and a release with core fully erased before any step**: the
  groundwork gains nothing from the wait.
- **Converting browser modules in parallel with core's wave**: two renaming waves would conflict.

## Consequences

- Between an edit and the next launch there is one step, about 0.1 s, which the launch commands
  run by themselves. A build started by hand needs `npm run sync-browser` first.
- A conversion changes `jar.mn` lines, so after a slice merges, every checkout and lane that
  takes it needs `npm run import` and `npx surfer build --ui` once, as after any pull request
  that adds a module. The step's stale-build message says so.
- The Browser Toolbox is expected to show a converted module with blanks where the types were,
  under the URL it has today, as it shows core. The pilot confirms it.
- The conversion is about 35 pull requests: this record, the erase step, the tools, the pilot (six modules,
  about 900 lines), the contributor documentation, and one slice per pull request after that, in
  the order of the spec's Delivery section, and a last one that removes the allowlist.
- `docs/security/12-agents-mcp.md` states the narrowed packaging rule, and
  `docs/security/14-build-and-release-supply-chain.md` gains an item for the browser-side erase
  step beside the one for core's, in the pull request that adds the step. amaro is already on
  the release path (ADR-027, decision 3).
- Core's conversion removes the same-program tool with its last module (ADR-027, Consequences);
  the pull request that teaches the tools `.mts` restores it if it has gone by then.
- A slice of a security-sensitive folder renames the paths that `docs/security/` names in the
  same pull request, and `npm run security-links` must pass. A slice of `actors/` is also run in
  a local build with the default content sandbox, where a module the content process cannot read
  fails the e2e scenario `m0-content-actor`.
- Contributor documentation (`CONTRIBUTING.md`, `ARCHITECTURE.md`, the runbook) names
  `npm run sync-browser`, `erased/` and the `.mts` rule once the pilot has merged. A spec that
  names `<name>.mjs` under `<vimma>` is not rewritten: `docs/specs/README.md` gets one note that
  covers them, because about 1,400 references in more than 120 documents name these files and
  implemented specs are frozen.
- The allowlist, and what only the conversion used, are removed when the last module has
  converted. ADR-004 then decides for the mochitests, `vimma.js` and the other files of
  decision 15 only. (Since changed: the last module, `ctl/agent-commands.mts`, converted in
  #2383, and the next pull request removed `tools/test/browser-mjs-allowlist.txt` and the
  same-program check, `tools/core-ts.ts`, which only conversions used; `mjs-ratchet.test.ts`
  fails on any `.mjs` module under `src/browser/base/content/vimma/` outside `core/` and
  `erased/`, #2174.)

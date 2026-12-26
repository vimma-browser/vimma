# ADR-027: `vimma-core` is TypeScript, erased by sync-core

- Status: Accepted; decision 11 amended by [ADR-028](028-browser-typescript-erased.md) (the
  browser-side modules are TypeScript too, erased by `npm run sync-browser`)
- Date: 2026-12-07
- Amends: [ADR-004](004-javascript-jsdoc.md) ("JavaScript ES modules with JSDoc types") and
  [ADR-025](025-typescript-for-tools.md), decision 6, for `packages/vimma-core/src` only

## Context

ADR-004 chose JavaScript with JSDoc types so that the code Firefox loads needs no compile step.
ADR-025 moved `tools/` to TypeScript that Node runs unbuilt, and vimma-core's tests after it, but
kept `packages/vimma-core/src` as JavaScript (decision 6), because `npm run sync-core` copies it
into the browser unbuilt.

That left core as the largest body of code whose types live in comments. Counted on the day of
this record, without the vendored TOML parser, `packages/vimma-core/src` holds 146 modules and
78,600 lines with 10,300 JSDoc type tags, up from 86 modules and 36,500 lines when issue #1246
first weighed the move. Its tests (246 `.ts` files) are TypeScript already, so a feature's test and
the module it tests are written in two styles.

Core does not reach Firefox byte for byte today either. `tools/sync-core.ts` reads every module
and rewrites its relative imports for the flat copy, `core/<name>.mjs` (#937), so there is already
one place where each module's text passes through a tool on its way to the browser.

The gain in type safety is small, and this record does not claim more: core is already checked
with `strict` and `noUncheckedIndexedAccess`, and `tools/test/core-any-ratchet.test.ts` holds its
count of `any` at zero. TypeScript files are a little stricter than checked JavaScript (closed
object literals, declared class fields, no implicit `any` type arguments). What the move buys is
types in syntax instead of comments, `import type`, generics, overloads and `satisfies` without
JSDoc workarounds, and one way to write core, its tests and the tools.

What stood against it is that the text Firefox loads would no longer be the text that is reviewed.
Decision 4 answers that.

Measured with amaro 1.3.0 and TypeScript 7.0.2, on Node 22.23.3 (the version `.nvmrc` pins) unless
another is named:

- amaro in strip-only mode replaces each type with spaces. The output has the length of the
  source in UTF-16 code units and the same line breaks, and every character is either the source's
  or U+0020. A non-ASCII character inside a type (`"→"`) becomes one U+0020.
- Node's own `module.stripTypeScriptTypes` gave the same text on the sample, with one
  difference: that `"→"` becomes U+2002, a space of the same UTF-8 length. On 22.23.3 and on
  24.11.1 it prints an `ExperimentalWarning` on stderr ("stripTypeScriptTypes is an experimental
  feature and might change at any time"), and its stripper is the amaro inside that Node
  (`process.versions.amaro`: 1.1.8 and 1.1.4).
- amaro throws `UnsupportedSyntax` on an `enum`, a parameter property and a `namespace` with code.
- A class field `x: number;` strips to `x;`, which defines a property when the class is built;
  `declare x: number;` strips to nothing.
- tsc resolves an import of `./x.mjs` to an `x.d.mts` beside it before `x.mjs`: with both present,
  `--listFiles` names the declaration file and not the module.
- tsc and Node both accept a `.mjs` module that imports `./x.ts` and a `.ts` module that imports
  `./y.mjs`.

## Decision

1. **Core's source is TypeScript.** The modules of `packages/vimma-core/src` are written as `.ts`,
   so that core, its tests and the tools share one way of writing types. `vendor/smol-toml` stays
   `.mjs` with its `.d.mts`, because it is third-party text generated unchanged (ADR-012).
2. **sync-core erases the types on the way to the browser.** For a `.ts` module,
   `tools/sync-core.ts` replaces the types with spaces, checks the result (decision 4), rewrites
   the imports as it does today and writes `core/<name>.mjs`. Firefox, `jar.mn`
   (`core/**/*.mjs`), the `chrome://browser/content/vimma/core/<name>.mjs` URLs, the browser
   code's `../core/<name>.mjs` imports and the mochitests see the file names they see today, so
   nothing in the engine tree or in the Surfer integration changes. Complicating that integration
   is what ADR-004 rejected a build step for.
3. **The stripper is amaro in strip-only mode, behind one function.** amaro is already a
   development dependency, because eslint reads `.ts` files through it (ADR-025, decision 5): MIT,
   no dependencies, no install script. It blanks types instead of reprinting the code, so the lines
   and columns of the erased module are those of the `.ts` file and no source map is needed. Its
   version comes from `package-lock.json`, so every contributor and every CI job erases with the
   same stripper whatever Node they run. It joins the release path: `ROOTS` in
   `tools/deps/release-path.ts` names it, so a Dependabot update of it waits for a person
   (`docs/security/14-build-and-release-supply-chain.md`, B3). The step sits behind one exported
   function, so that moving to Node's built-in stripper, once Node marks it stable, is a change in
   one place.
4. **The erased text may differ from the source only by blanks.** On every run, and not only in a
   test, sync-core checks that the erased text has the source's length and line breaks and that
   each character is either the source's or a space. It compares JavaScript strings, not UTF-8
   bytes, because amaro blanks one space per UTF-16 code unit. A faulty or compromised stripper
   can then remove text but never add any, and a removal that changes behaviour has to pass the
   parser and the tests that run the erased copy (the mochitests and the e2e scenarios load it).
   The module Firefox loads is therefore the reviewed file with its annotations blanked, and every
   build checks that. (Since changed: amaro 2.0 writes a `;` over the first character of an erased
   declaration where the code before it does not end in `;`, so that the statements on either side
   stay apart, and it has no option to turn that off. Staying on amaro 1.x would keep the stripper
   from its fixes, security fixes included, so the check accepts that `;` in the layout amaro writes
   it in Vimma's code and refuses every other added character. The layout is read in the source as
   well as in the erased text, so that a stripper cannot make it by blanking: the source character
   is the first letter of `export`, `import`, `type`, `interface`, `function` or `namespace` at the
   start of its line; the rest of that line of the erased text is blank; only `\n` ends the lines
   involved; and the nearest line above that is neither blank nor a comment is the same in the
   source and the erased text and ends in a `}` that is code (no comment, string or template
   substitution on that line), or is a script's `"use strict";` with only comments above it, or
   holds only such a `;` in the same column (the declaration before), or there is none and no string
   statement follows (the `;` would keep it from being a directive). A `;` there is an empty
   statement where the source already ends one: a word at the start of a line cannot continue an
   expression that ends in `}`, and the `;` cannot be the body of an `if`, a loop or a label, whose
   heads do not end in `}`. It adds no code. The other layouts in which amaro 2 writes a `;` (after
   a line that ends in neither `;` nor `}`, at the top of a function body, before a comment on the
   declaration's first line, before a script's directive) are refused, with a message that says how
   to lay the declaration out, and so is every `;` in a file with `\r` line ends. ⚠ In a template
   literal whose text has a line ending in `}`, such a `;` can change the text, as a blank can; the
   parser and the tests remain the backstop there. Of the 682 files sync-core, sync-browser and
   sync-tests write, 495 come out the same with amaro 1.3.0 and 2.0.1, and the other 187 differ only
   by 436 spaces that became `;`.)
5. **Only syntax that can be erased.** A new `packages/vimma-core/tsconfig.json` checks `src/`
   with `erasableSyntaxOnly`, `verbatimModuleSyntax` and `types: []`, as the configurations of
   `tools/` and of core's tests do, and `npm run typecheck` runs it. amaro throws on the same
   syntax, so a sync fails with the file and line. A converted class declares its fields with
   `declare`, because a plain field declaration survives erasure as a property definition and
   would change the program. Core has no default exports and sync-core refuses one in a `.ts`
   module, because decision 7's one-line `export *` does not carry a default export. The
   strictness flags stay as they are during the conversion, because a new flag would force logic
   changes into pull requests that must change none. (Since changed: with core and the browser
   code converted, #2403 (issue #2400) turned on `noFallthroughCasesInSwitch`, `noImplicitOverride`,
   `noImplicitReturns`, `noUnusedLocals`, `noUnusedParameters` and `allowUnreachableCode: false`
   in the root `tsconfig.json`, which every type-check configuration extends, because together
   they cost about 30 fixes in product code and catch real slips: unreachable statements, returns
   on some paths only, a missing `override`, names left unused. Those fixes change no behaviour.
   `override` is erasable syntax. The mochitests' configuration keeps the two `noUnused*` flags
   off until their shared helpers move into `head.js` (#2395), and allows unreachable code,
   because `Assert.ok` narrows with `asserts` without throwing, so the line after a failed
   assertion reads as unreachable. Since changed again: issue #2400 turns both `noUnused*` flags
   on for the tests. The head files are checked in `tests/tsconfig.head.json`, without
   `noUnusedLocals`, because a head file's helpers are the tests' globals, which a program that
   checks each file as a module reads as unused; eslint's `no-unused-vars` checks those against
   each head file's `/* exported */` list.)
6. **Files are `.ts`, and an import names the real file, `./x.ts`.** This is the rule of `tools/`
   and of the tests (ADR-025, decision 2). Node runs core unbuilt from the tools that import it
   (`tools/gen-docs.ts`, the e2e control client, `tools/update/manifest.ts` and others), and Node
   loads only the file an import names. `.mts` was rejected for that reason: tsc maps `./x.mjs` to
   `x.mts`, which would let today's specifiers stand, but Node does not. sync-core rewrites
   `./x.ts` and `../keys/x.ts` to the flat `./x.mjs`, as it rewrites folders today, and refuses
   two modules of one name whatever their extensions. While both kinds exist, a `.mjs` module
   imports a `.ts` one by its real name, in code and in JSDoc.
7. **The browser code is checked against the TypeScript source.** An erased copy carries no
   types, so for each `.ts` module sync-core also writes `core/<name>.d.mts`, one line that
   re-exports the source module by its relative path. tsc reads it in place of the erased `.mjs`,
   so the code under `src/browser/base/content/vimma/`, the mochitests and
   `types/vimma-modules.d.ts` (unchanged: it still maps each URL to `core/<name>.mjs`) are checked
   against the types as they are written. `jar.mn`'s glob does not match `.d.mts`, so the file
   never ships; the vendored `smol-toml.d.mts` is copied the same way today.
8. **All of core converts, folder by folder, behind a ratchet.** A tree left half converted keeps
   two styles, and JSDoc imports of `.ts` files, for as long as it lasts, so the conversion runs to
   the end instead of converting a module when it is next touched. The order is chosen so that
   each step can be undone alone:
   - The erase step lands first, with no `.ts` file in core: the flat copy must be byte-identical
     before and after it.
   - Then every check that finds core's modules by their `.mjs` suffix (the coverage gate,
     Stryker's `mutate` list, the layering check, the `any` ratchet, the security tests that read
     source) learns `.ts`, so that no check silently stops seeing a converted file.
   - Then a pilot converts one small folder, `panes/` (four modules), and a nightly run (a full
     build and package) must be green on it before anything else converts. The pilot merges
     after a release is tagged, not before one, so that the first release to ship erased code
     has a week of nightly builds behind it.
   - Then one folder per pull request, a large folder in slices one after another, and at most
     two conversion pull requests open at once, because every conversion renames files that other
     work edits.

   From the pilot on, the allowlist of `tools/test/mjs-ratchet.test.ts` names the `.mjs` modules
   still to convert and only shrinks, so a new core module is `.ts`. A conversion is a rename plus
   types moved from comments to syntax, with no change of logic, and a check (same-program, below)
   proves it: the old `.mjs` at the base commit and the erased `.ts` must parse to the same
   program, ignoring positions, comments and the suffix of import specifiers.

9. **A folder converts only after its mutation round has merged.** A mutation round is the open
   work that adds tests against a folder's surviving mutants
   (`docs/runbook/ci-mutation-testing.md`). Its survivors are listed by file, line and column, and
   its branch adds tests and `// Stryker disable` comments against those positions, so a rename
   under an open round makes the list stale and the branch conflict. A folder with a round in
   progress converts after that round merges; a folder that has had none converts first, so that
   its round works on the final file names and line numbers. Pausing every round until all of
   core has converted was rejected, because it would stop test work on every folder while one or
   two are being converted. A folder likewise converts only while no open pull request touches
   it, because the rename would conflict with that pull request too.
10. **The erase step and `updates/` get the strictest review.** The pull request that adds the
    erase step is on the release path, so it gets a security review by a fresh session and merges
    only with the maintainer's approval, because it changes how the shipped copy of core is made
    for every release after it. The conversion of `updates/` gets a full security review and an
    update rehearsal, because `update-publish.yml` runs those modules under Node with the update
    signing secrets. Every other conversion gets a fresh reviewer who re-runs the same-program
    check and reads the diff of types, and merges when green, since that check shows the slice
    changes no behaviour.
11. **The browser-side code stays JavaScript with JSDoc.** Firefox loads the 155 JavaScript files
    under `src/browser/base/content/vimma/` (89,400 lines) as they are, through Surfer's symlinks
    from `src/` into `engine/`. Erasing their types would need a generated tree between `src/`
    and those symlinks, which is the build step inside the Firefox tree that ADR-004 rejected.
    ADR-004 still decides for that code, and converting it is outside this record.
    (Since changed: the browser-side modules move to TypeScript as `.mts` files
    ([ADR-028](028-browser-typescript-erased.md), #2174). The erased files are written by a Node
    step that runs before `surfer import`, into a git-ignored folder under `src/` that Surfer
    links as it links `core/`, so nothing runs inside the Firefox tree's build and the symlinks
    stay as they are.)
12. **This decision has a record of its own.** It amends ADR-004 and ADR-025's decision 6, and
    each carries a note that points here. One more note inside ADR-025 was rejected, because that
    record's argument is that the file that runs is the file in the repository, and this decision
    puts a step between the two, with its own alternatives and its own invariant (decision 4).

## Reasoning

- **ADR-004's property is kept, not its letter.** ADR-004 wanted patches and stack traces to map
  one to one to the source and the Browser Toolbox to work directly. Blanking keeps every line
  and column, so a stack trace from `core/keys.mjs` points at the same position in `keys.ts`.
- **The check is the trust boundary, not the stripper.** The repository does not have to trust
  that amaro erases correctly. It has to trust a comparison of two strings, which is a few lines
  of sync-core with tests of its own, and that runs wherever the copy is made.
- **Sooner costs less.** Core doubled in three weeks (Context), and each new module written with
  JSDoc is one more to convert. Once the ratchet lands, the backlog only shrinks.
- **The same route has been walked twice.** `tools/` and core's tests moved by rename plus
  types-to-syntax, one area per pull request (`CONTRIBUTING.md`, "TypeScript in tools/"); core
  follows the same steps, with the same-program check added because its output ships.

## Alternatives rejected

- **Node's `module.stripTypeScriptTypes`**: nothing new on the release path, but it warns on
  stderr that it is experimental, and its stripper version follows each contributor's Node, so
  two machines could erase the same commit differently. Its blanks also differ from amaro's for a
  non-ASCII character in a type (Context), so a move to it must widen decision 4's check to the
  spaces it writes.
- **esbuild, swc or `tsc` emitting JavaScript**: they reprint the code, so stack traces need
  source maps and the shipped text no longer lines up with the reviewed text. esbuild and swc
  would be new dependencies with native binaries.
- **ts-blank-space**: it needs TypeScript's JavaScript API, which TypeScript 7 does not have
  (the reason ADR-025 rejected typescript-eslint).
- **Declaration files emitted by tsc for the browser code's type check**: a second generated
  artefact and a slower type check, for the types the source already states. `rootDirs` needs
  `.mts` and no erased file in the way, and leaving the copy untyped would stop checking the
  browser code against core.
- **A ratchet alone, converting a module when it is next touched**: decision 8 says why.
- **Converting the browser-side code too**: decision 11 says why. (Since changed:
  [ADR-028](028-browser-typescript-erased.md) converts it.)

## Consequences

- Three tools erase core's types: amaro in sync-core for Firefox, Vite for the unit tests, and
  Node for the tools that import core. Erasable syntax and `verbatimModuleSyntax` leave them one
  result as a program, though not always as bytes; a test compares the syntax tree of amaro's
  output with that of Node's, and the mochitests and e2e scenarios run the shipped copy.
- The Browser Toolbox shows core with blanks where the types were, under the flat paths
  (`core/<name>.mjs`) it shows today.
- eslint reads a core `.ts` file through amaro with the rules a `.mjs` module gets, the purity
  rule of ADR-005 among them. A value used only in a type is reported as unused, as in `tools/`
  (ADR-025, decision 5).
- `docs/security/14-build-and-release-supply-chain.md` gains a rule for the erase step, and B3
  names amaro among the roots of the release path, in the pull request that adds the step.
- What names a core file changes with that file's folder: the Rust tests of
  `tools/vimma-ctl/src/protocol.rs`, which read `control/control.mjs` and `keys/modes.mjs` as
  text, and the generators of `agent-tools-data`, `update-keys` and `textwidth`. (Since changed:
  the Rust tests read `control/control.ts` and `keys/modes.ts`.)
- After a folder converts, the mutation report's line references for its files are stale until
  the next weekly run.
- Contributor documentation names the `.ts` files once the pilot has merged. An implemented spec
  that names a core `.mjs` file is not rewritten: `docs/specs/README.md` gets one note that covers
  them, because implemented specs are frozen.
- The tools for the conversion (the same-program check and the import fixer) and the allowlist
  are removed when the last module has converted. (Since changed: `index.ts`, the last module,
  converted in the pull request that closed #1246. The same-program check stays, because ADR-028 decision 9 extends
  it to the browser modules. The import fixer and the now empty `tools/test/mjs-allowlist.txt`
  go with the browser conversion's allowlist in its last step, because the browser pilot edits
  `tools/core-ts.ts` and the ratchet test, and removing them first would conflict with it.)
  (Since changed: that last step removed `tools/core-ts.ts`, the same-program check and the
  import fixer together, and `tools/test/mjs-allowlist.txt`, #2174; the ratchet test fails on
  any core `.mjs` module outside `vendor/`.)

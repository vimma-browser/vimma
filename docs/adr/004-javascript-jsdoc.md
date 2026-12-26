# ADR-004: Language: JavaScript ES modules with JSDoc types

- Status: Accepted; amended by [ADR-025](025-typescript-for-tools.md) (Node-side tooling under
  `tools/` is TypeScript that Node runs unbuilt), by [ADR-027](027-core-typescript-erased.md)
  (`packages/vimma-core` is TypeScript, whose types `npm run sync-core` erases) and by
  [ADR-028](028-browser-typescript-erased.md) (the modules under
  `src/browser/base/content/vimma/` are TypeScript, whose types `npm run sync-browser` erases)
  and by [ADR-029](029-mochitests-typescript-erased.md) (the mochitests and their head files
  move to TypeScript, erased into the engine tree; #2443)
- Date: 2026-10-09

## Context

Firefox chrome code is JS (`.sys.mjs` / `.mjs`). We want type safety without a compile step inside the Firefox tree.

## Decision

Write plain ES modules with JSDoc types, type-checked by `tsc --checkJs` (no emit) in CI.

## Reasoning

No transpile step means patches and stack traces map 1:1 to source; debugging in the Browser Toolbox works directly.

## Alternatives rejected

- **TypeScript with a build step**: complicates Surfer integration and debugging inside the Firefox tree.

## Consequences

JSDoc is more verbose than TS syntax; tsc strictness must be enforced in CI.

Amended by [ADR-025](025-typescript-for-tools.md): this decision still covers the code Firefox
loads and `packages/vimma-core`; `tools/`, which only Node runs, moves to TypeScript with no build
step, since Node 22.18 erases the types itself. (Since changed: vimma-core's tests move to
TypeScript too, and its `src/` stays here; ADR-025 decision 6, #1114.)

Since changed: `packages/vimma-core/src` moves to TypeScript, folder by folder
([ADR-027](027-core-typescript-erased.md), #1246). `npm run sync-core`, which already rewrote
each module's imports for the copy Firefox loads, also replaces the types with spaces and checks
that the copy differs from the source by blanks only. A line and column in the copy are those of
the `.ts` file, so patches and stack traces still map one to one to the source, and the Firefox
tree still has no compile step. This decision still covers the code Firefox loads from
`src/browser/base/content/vimma/`, which stays JavaScript with JSDoc types.

Since changed: the modules under `src/browser/base/content/vimma/` move to TypeScript too, as
`.mts` files, behind a pilot and then folder by folder
([ADR-028](028-browser-typescript-erased.md), #2174). `npm run sync-browser` writes each one with
its types replaced by spaces into the git-ignored `erased/` folder there, after the check that
the copy differs from the source by blanks only, and `jar.mn` packages that copy under the URL
the module had. The step runs in Node before `surfer import`, so the Firefox tree still has no
compile step, and a line and column in a stack trace are those of the `.mts` file. This decision
still covers the mochitests with their helpers and `.sjs` handlers, `vimma.js` and the
default-pref files, which stay JavaScript.

Since changed: the JavaScript under `tests/` (the mochitests in `tests/browser/` and the scripts
in `tests/e2e/`) is checked the same way (issue #959), with the harness's globals declared in
`types/mochitest/`; the files not fixed yet are listed in
`tools/test/mochitest-allowlist.txt`, which only shrinks. A test imports Vimma's modules by
`chrome://` URL, which a generated map (`types/vimma-modules.d.ts`) types as the source
module, so the tests are checked against the product's own JSDoc. (Since changed: the list
emptied and was removed, and the `.sjs` handlers are checked too, through
`tools/sjs-typecheck.ts`; issue #1070.)

Since changed: the mochitests and their head files under `tests/browser/` are TypeScript, erased
into the engine tree ([ADR-029](029-mochitests-typescript-erased.md), #2443); the last two
converted, and the allowlist of files still to convert and the same-program check went with
them. This decision now covers only `vimma.js`, the `.sjs` handlers, the scripts pages load
(`file_vimma_*.js`) and the default-pref files, which stay JavaScript.

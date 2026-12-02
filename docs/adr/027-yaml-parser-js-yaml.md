# ADR-027: The vendored YAML parser is js-yaml (MIT)

- Status: Accepted
- Date: 2026-12-02
- Follows: [ADR-012](012-toml-parser-smol-toml.md) ("The vendored TOML parser is smol-toml"), for
  a second vendored parser

## Context

Agent APIs read a service's OpenAPI description in a worker of the parent process (spec
[agent-apis](../specs/agent-apis.md), decisions 9, 10 and 45). Six of the 25 descriptions
measured in Delivery 14 are published only as YAML, so decision 45 calls for one YAML parser,
added as a dependency with its licence check. The converter is in `packages/vimma-core`, which
imports nothing from Firefox and runs unchanged in Node's tests and in the worker; Firefox's tree
ships no YAML parser for chrome code. A description is untrusted input from the network.

## Decision

The vendored parser is **js-yaml 5.5.0, MIT**, in `packages/vimma-core/src/vendor/js-yaml/`. Its
`dist/js-yaml.mjs` is copied by `tools/vendor-js-yaml.ts` with its source-map comment removed and
Surfer's licence marker added; the code is unchanged. `api/openapi-yaml.mjs` is its only user,
and reads with YAML 1.2's core schema and limits on aliases, depth and item count (decision 45).

## Reasoning

- js-yaml is one ES module with no imports and no dependencies, so it is vendored as one file,
  as ADR-012 requires for Surfer's licence check, without a bundler. Its authors report that it
  passes the YAML test suite; it is maintained, and has the limits untrusted text needs (`maxAliases`, `maxDepth`); its
  default schema is the core schema, which refuses every tag outside it.
- It is already the repository's devDependency (5.5.0, the version vendored), used by the tools'
  tests to read workflows, so its licence is already checked by `npm run license-check`.
  `tools/test/vendor-js-yaml.test.ts` keeps the vendored copy equal to the devDependency, so an
  update of one, a security fix above all, cannot leave the shipped parser behind.
- The `yaml` package (ISC) also bounds aliases, but it is many modules that would need a bundler
  to make one file, and it would be a second YAML parser in the repository.

## Consequences

- We keep the MIT notice: the header in `js-yaml.mjs` and the `LICENSE` file next to it, and an
  entry in `about:license` (`vimma/licence/`), which `tools/package/test/licence-notices.test.ts`
  and `browser_vimma_licence.js` check, as ADR-012 set up.
- Two files under `src/` now carry Surfer's licence marker. Surfer matches it with one global
  regex for the whole run, so `js-yaml.mjs` carries it as its second line as well as its last,
  which `vendor-js-yaml.test.ts` checks with Surfer's own function in both orders.
- A flaw in js-yaml can at most give the converter wrong data or no answer inside the worker,
  which holds no token, makes no request and is stopped by the job's time limit; the converter
  treats whatever it gets as untrusted (`docs/security/12-agents-mcp.md`, M70).

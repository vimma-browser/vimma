# js-yaml (vendored)

- Upstream: <https://github.com/nodeca/js-yaml>, npm `js-yaml@5.5.0`, integrity
  `sha512-paNr4LFIFPjeeSmwNYdrb8FafLLG/Cr2Af3GjbsHJ5CxIjH4r0c2emlmRdAtpPAieP1gRVzk6buBbVP5gBMGAg==`
  (the same version and integrity as the repository's own devDependency in `package-lock.json`).
- Licence: MIT, Copyright (C) 2011-2015 by Vitaly Puzrin; see `LICENSE`. `js-yaml.mjs` keeps the
  upstream licence header at its top.
- `js-yaml.mjs` is the tarball's `dist/js-yaml.mjs`, one ES module with no imports, copied by
  `tools/vendor-js-yaml.ts`. Its source-map comment is removed and Surfer's licence marker,
  `// Ignore license in this file: …`, is added as its second line and its last, which lets
  `surfer license-check` (which wants MPL headers in `src/`) accept a file under another licence
  beside `smol-toml.mjs`; the generator's header says why both places. Code is otherwise unchanged.
- `js-yaml.d.mts` is vimma's, not upstream's, and declares only what vimma uses.
- Used by `api/openapi-yaml.mjs` to read an OpenAPI description published only as YAML, with the
  core schema and limits on aliases and depth (`docs/specs/agent-apis.md`, decision 45). To
  update: `npm pack js-yaml@<version>`, unpack, `node tools/vendor-js-yaml.ts package`, update the
  version and integrity here and in `licence/body.html`, run `npm test`. Do not edit `js-yaml.mjs`
  by hand.

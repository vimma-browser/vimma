# Developing Vimma

How to build, run and test Vimma, and how changes get in.

- **Why Vimma exists:** the [README](README.md).
- **What it does and how to use it:** the [user guide](docs/guide.md).
- **Reporting a bug or asking for a feature:**
  [Reporting bugs and requesting features](#reporting-bugs-and-requesting-features) below; it
  needs no build.

## Requirements

| What    | Needed                                                         |
| ------- | -------------------------------------------------------------- |
| System  | Linux x86_64 for a full build                                  |
| Disk    | About 35 GB free                                               |
| Node.js | 22.18 or later in the 22 line, or 24.3 or later in the 24 line |
| Python  | 3.10 to 3.14                                                   |
| Also    | git                                                            |

- **System.** Releases ship for Linux x86_64 and for macOS on Apple Silicon. The macOS build is
  cross-compiled on Linux, and a Mac runs the front-end tests on an artifact build (see
  "Building on macOS").
- **Disk.** As measured on one machine: `engine/` 27 GB (source and the full build), the sccache
  compiler cache 6.8 GB, toolchains in `~/.mozbuild` 3.1 GB and the Firefox source download in
  `.surfer/` 0.8 GB.
- **Node.js.** Those versions run the TypeScript tools under `tools/` without a flag or a
  warning ([ADR-025](docs/adr/025-typescript-for-tools.md)). Node 26 fails `npm run import`
  (issue #1538), which stops up front on it. `.nvmrc` pins the version CI uses.
- **Python.** The range is the one `engine/mach` declares it supports. A newer Python breaks
  mach in places; Python 3.15 cannot parse the test manifests.
- **Time.** The first full build took 39 min on a 16-thread Ryzen with 58 GB RAM. The Firefox
  source download took 12.5 min. See [docs/runbook/](docs/runbook/README.md).

## Reporting bugs and requesting features

| You have                                                                 | It goes to                                                                                                              |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| A bug                                                                    | The bug report form; `:bug` in Vimma opens it with the version filled in                                                |
| A small idea: a key, an option, a change to something that already works | The feature request form; `:feature` in Vimma opens it                                                                  |
| A larger feature                                                         | The spec proposal form                                                                                                  |
| A vulnerability                                                          | [Private vulnerability reporting](https://github.com/vimma-browser/vimma/security/advisories/new), never a public issue |
| A question, or an idea that is not yet a concrete request                | [Discussions](https://github.com/vimma-browser/vimma/discussions)                                                       |

- **Use the forms.** [New issue](https://github.com/vimma-browser/vimma/issues/new/choose)
  offers a bug report, a feature request and a spec proposal form; blank issues are turned off.
- **A bug report** needs the Vimma version (`:version` copies it), the install type and the
  steps to reproduce.
- **Security goes private**, as [SECURITY.md](SECURITY.md) describes.
- **Questions go to Discussions**, as does how something works.

### Feature request or spec proposal

A feature request fits a small idea. A spec proposal fits:

- a larger feature;
- anything in an area that [docs/security/](docs/security/) covers (the control socket, agents
  and MCP, the updater, add-on installs, config writes from a page);
- a new `config.toml` section.

A spec proposal's fields follow the template in [docs/specs/README.md](docs/specs/README.md):
summary, problem, behaviour, research, design, security and privacy, tests, delivery and open
questions, with platform notes. It is labelled `spec-proposal`.

The maintainer decides whether a proposal becomes a spec. An accepted proposal is turned into a
draft spec under `docs/specs/` following that page, and the proposer is thanked on the issue.

### Triage

Every new issue carries `needs-triage` until the maintainer has read it. Triage reproduces a bug
or asks for what is missing, closes duplicates and requests outside Vimma's scope with a reason,
and removes `needs-triage`.

An issue moves onto the [roadmap](https://github.com/orgs/vimma-browser/projects/1) in three
steps:

1. **Triage:** the issue is read and kept, labelled `bug` or `enhancement`.
2. **Accepted:** the maintainer decides Vimma should have it. A bug fix is accepted as it is; a
   feature gets a draft spec ([docs/specs/README.md](docs/specs/README.md)) and the label
   `spec:draft`, then `spec:accepted` once its questions are answered.
3. **Planned:** it gets the label `planned` and a card in the board's Planned column; the card
   moves to In progress when work starts, and to Done when the last pull request closes it.

Labels are set by the maintainer only: a reporter's issue gets the form's labels and nothing
more, and no workflow reads labels from an issue's title or text.

**The two security labels.** Two labels concern security, and they mean different things. A pull
request can carry both.

| Label          | What it does                                                                                                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `security`     | Routes a change: it touches an area [docs/security/](docs/security/README.md) covers and gets a separate review by a fresh session before it merges, whether it is a feature or a fix.                   |
| `security-fix` | Sets the update's urgency: it marks a fix users should be urged to install, so the release that carries it is offered as a security update (shown in red, with a restart question once it is installed). |

- **A Firefox bump.** Only a Firefox bump also counts with `security` alone, because the
  upstream autopilot uses that label for a bump whose advisories it could not read
  ([docs/runbook/ci-update-keys-and-update-host.md](docs/runbook/ci-update-keys-and-update-host.md),
  step 7).
- **On the issues the autopilot opens** (a Firefox release with advisories, a release-key
  change, drift past the limit), `security` means the issue needs action within days, as the
  label's description says.

### Thanking contributors

[CONTRIBUTORS.md](CONTRIBUTORS.md) thanks the people whose reports, proposals and fixes shaped
Vimma.

- Each implemented issue is thanked on the issue.
- Once five of the issues a person opened are implemented (closed as completed by a merged
  change, bug reports and proposals alike), the pull request for the fifth adds them to that
  page and credits them with a `Co-authored-by:` trailer.

The threshold rewards sustained help rather than a single report.

## Build and run

```sh
npm ci                  # dev tools, including Surfer
npx surfer download     # Firefox source for the version in surfer.json, into engine/
npm run verify-source   # that tarball against Mozilla's signed SHA512SUMS (needs gpgv);
                        # npm run import refuses an engine/ it has not verified
npx surfer bootstrap    # Mozilla's toolchains into ~/.mozbuild (once)
npm run import          # apply Vimma's files and patches, select the vimma brand
npm run build           # full build (npx surfer build under a supported Python)
```

`npm run build` runs `npx surfer build` with a Python inside the range `engine/mach` declares,
chosen as `npm run mochitest` chooses one (see [Testing](#testing)), so a newer `python3` first
on `PATH`, for example 3.15 from mise, does not break the build. It stops with the range and the
interpreters it found when none fits.

| Command                      | What it does                                     |
| ---------------------------- | ------------------------------------------------ |
| `npm run build -- --ui`      | Rebuilds only the front end                      |
| `npm run build -- --mach`    | Runs `./mach build` (after a `moz.build` change) |
| `npm run build -- --dry-run` | Prints the command and the Python it would use   |

It also adds `~/.mozbuild/sccache`, where `npx surfer bootstrap` puts sccache, to the end of
`PATH`, so configure finds the compiler cache the mozconfig names.

Google Safe Browsing (phishing and malware protection) needs an API key, which is not in this
repository. A build without one works but shows the protection as off. To turn it on, get a free
key from Google and save it as `~/.config/vimma/keys/safebrowsing` before building
([runbook](docs/runbook/ci-google-safe-browsing-key.md#google-safe-browsing-key-spec-m0-safebrowsing-key)).
Release packages are built with a key.

Run it, then press `ctrl+b ?` to see every binding:

```sh
npm start               # full build if present, else the artifact build; ~/.cache/vimma-dev-profile
npm start -- --fresh    # a throwaway profile instead
npm start -- --import   # run `npm run import` first
npm start -- --profile DIR -- --jsconsole   # another profile; after the second -- browser flags
```

`npm start` (`tools/start.ts`) passes its own profile, so it never touches your Firefox profile
(remoting is keyed by app name and profile: a `vimma` command line never reaches Firefox), and
refuses to start a second instance on the same profile.

It adds these lines to the profile's `user.js` (other lines are kept):

- `security.sandbox.content.read_path_whitelist` set to this checkout's `src/`. A local build's
  front-end files are symlinks into `src/`, outside the Firefox tree, and without that pref the
  content sandbox refuses them, so Vimma's page actor never loads (packaged builds copy the
  files and do not need it). `npx surfer run` uses a scratch profile without it.
- `vimma.config.path` set to `<profile>/vimma/config.toml`, so a dev build reads and writes a
  `config.toml` of its own and never the installed Vimma's `~/.config/vimma/config.toml` (a
  setting only the dev build knows would break that release). Copy your own file there to try it
  with your settings; a `vimma.config.path` the `user.js` already sets is kept.

`npm start` also builds `tools/vimma-ctl` when it is missing or older than its sources
(`cargo build --release --locked`) and sets `vimma.agent.cli.vimmaCtl` to it, so the agent CLI in
`ctrl+b i` finds a `vimma-ctl` that matches the build.

After editing JavaScript or CSS under `src/`, run `npm run import && npm run build -- --ui`.
That rebuilds only the front end. Changes to branding, `configs/` or `moz.configure` need a full
`npm run build`.

`npm run import` first restores the upstream files our `.patch` files touch
(`tools/import/restore-patched.ts`, the `+++ b/` paths, `--dry-run` to list them), so an edited
patch re-applies cleanly instead of failing on its old version; nothing else in `engine/` is
reset. After moving the checkout to another path, run
`node tools/import/relocate-checkout.ts --from <old path>` before importing: it retargets
`engine/`'s absolute symlinks and rewrites the old path in the objdir
([runbook](docs/runbook/moving-the-checkout.md#moving-the-checkout)).

### vimma-ctl from source

Every release package ships `vimma-ctl` (spec [ship-vimma-ctl](docs/specs/ship-vimma-ctl.md)).
To build it yourself, for a source build of Vimma or while changing it (Rust, no dependencies;
`rust-toolchain.toml` pins the toolchain):

```sh
cd tools/vimma-ctl
cargo build --release --locked   # → target/release/vimma-ctl
```

Its version is Vimma's, read from `surfer.json`'s `displayVersion` by `build.rs`, so a client
and a browser built from one checkout match and the agent notice for an older `vimma-ctl` stays
quiet.

Release builds:

- They are static Linux binaries (`--target x86_64-unknown-linux-musl`) and native arm64 ones on
  macOS; `release.yml`'s `ctl` and `macos-ctl` jobs build them.
- `tools/package/ctl-notices.ts` gathers the notices of what the toolchain links into them
  (Rust's standard library, and musl and LLVM's libunwind on Linux) from that toolchain, for the
  packages, and the SBOM entry.
- A Rust update that brings a new musl stops that step until the new musl's `COPYRIGHT` is in
  `tools/package/notices/` (`tools/package/vendor/README.md`).

## Testing

```sh
npm test                 # Vitest: vimma-core and tools (fast, no browser)
npm run typecheck        # tsc --checkJs: browser code, tools/, core tests, then the mochitests
npm run lint             # eslint, prettier, wording, spec, architecture and changelog checks
npm run mochitest -- tests/browser/                       # browser tests on your full build
npm run mochitest -- tests/browser/browser_vimma_tabstrip.ts
npm run sites -- --offline --artifact                     # recorded pages, no network: the PR gate
```

The live site-compatibility run (`npm run sites` without `--offline`) is for CI only (nightly or
dispatched): run
from a developer machine, it gets that machine's IP address blocked by the sites' bot protection.

`npm run e2e -- --artifact --xvfb` runs the socket-driven e2e scenarios and compares their
screenshots with baselines made on CI.

- **Xvfb.** On Linux it needs Xvfb (`xvfb` on Ubuntu, `xorg-server-xvfb` on Arch,
  `xorg-x11-server-Xvfb` on Fedora) and nothing else.
- **Fonts.** The fonts the scenarios render with are in `tests/e2e/fonts/`, so the machine's own
  fonts do not matter.
- **Port.** The fixture pages are served on the fixed port 28471, so their URLs read as in the
  baselines. A second e2e run on the same machine finds that port taken and stops with a message
  (`--port N` or `VIMMA_E2E_PORT=N` runs it elsewhere, with a few digits of difference).
- **Baselines** come from CI, never from a local run; the runbook's "Baselines" section says how
  to re-record one and what a local run still differs by ([runbook](docs/runbook/README.md)).

`npm run mochitest` and the artifact build (`npm run lane:setup`) run mach with the first
`python3`, then `python3.N`, on `PATH` whose
version is inside the range `engine/mach` declares, and says which one it chose when it skipped
another. It stops with the interpreters it found when none fits. Set `VIMMA_MACH_PYTHON` to an
interpreter's path to choose one yourself.

The mochitests are moving to TypeScript ([ADR-029](docs/adr/029-mochitests-typescript-erased.md),
#2443): every head file (`head.ts`, `head_vimma_*.ts`) and the first tests are converted, and the
rest follow in batches by area.

- `npm run mochitest` and `npm run import` run `tools/sync-tests.ts`, which erases each
  `tests/browser/<name>.ts` into a real `<name>.js` in
  `engine/browser/base/zen-components/tests/browser/`, in place of Surfer's link.
- So `browser.toml`, `loadSubScript` URLs and support-file lists keep the `.js` names, and a
  failure reported at `browser_vimma_x.js:120` is line 120, same column, of
  `browser_vimma_x.ts`.
- `npm run mochitest` accepts a test's `.ts` path as well as its `.js` name.

A test that needs a temp dir makes it with `tempDir(prefix)` from `tools/test/temp-dir.ts`,
which removes it when the test ends, also when it fails. `npm test` runs with a `TMPDIR` of its
own and fails if a test leaves anything in it. A mochitest removes its temp files in
`registerCleanupFunction`, and a Rust test drops its temp dir guard.

`npm run typecheck` type-checks the mochitests as it does the rest (`tests/tsconfig.json`), so a new
test file passes it from its first commit:

- **Types.** Annotate a helper's parameters with their types. Where Firefox's type is wider than
  the test knows (an element `getElementById` returns, an about: page's document), cast it with
  `expr as T` (`/** @type {T} */ (expr)` in a `.js` test not yet converted) rather than adding a
  guard that changes what the test does.
- **Unused names.** A name or parameter a test leaves unused fails the check; a parameter a
  signature needs but the body does not read takes a leading underscore (`_state`).
- **Head files.** They are checked in `tests/tsconfig.head.json`, with every option except
  `noUnusedLocals`, which is off: a head file's helpers are the tests' globals, which tsc,
  checking each file as a module, cannot see used. eslint checks them instead, against the head
  file's `/* exported */` list, so a new helper goes on that list.
- **Vimma's modules.** A Vimma module a test imports by its `chrome://` URL has the module's own
  types there, so a test that knows more than they say (a window whose workspaces are built, a
  workspace that has its container) casts to one of the named types in
  `types/mochitest/vimma.d.ts`.
- **`.sjs` handlers.** The `.sjs` handlers that serve test pages are checked too
  (`tools/sjs-typecheck.ts`): give `handleRequest`
  `@param {nsIHttpRequest} request @param {nsIHttpResponse} response` (`_request` when the
  handler does not read it). The state functions httpd.js gives a handler (`getState`,
  `setSharedState` and the rest) are declared in `types/sjs/sjs.d.ts`.
- **A handler that waits.** DOM globals the handler's sandbox lacks (`setTimeout`, `document`)
  are not caught, so a handler that waits uses `nsITimer`.
- **Generated declarations.** After changing a `tests/browser/head*` file, run
  `npm run gen-mochitest-head`; after adding, moving or removing a module,
  `npm run gen-vimma-modules`.

You can also test the front end without a full build. An artifact build puts our front end on
top of Mozilla's compiled binaries for the same release, and is what PR CI uses
([ADR-010](docs/adr/010-pr-artifact-builds.md)):

```sh
npm run import
node tools/artifact-build/artifact-build.ts    # ~25 s warm; first run downloads 163 MB
npm run mochitest -- --artifact tests/browser/
```

An artifact build cannot check compiled-in settings (the `--version` string, the crash reporter
flag). A PR that touches patches, `configs/`, `moz.configure` or branding must report a
mochitest run on a full build.

### Building on macOS

Vimma ships for macOS 15 or later on Apple Silicon
([spec macos-build](docs/specs/macos-build.md)). The release build is cross-compiled on Linux
(see "Known build and CI limits"), so on a Mac Vimma's front end runs on an artifact build only:
the tool fetches Mozilla's macOS arm64 build of the release in `surfer.json`. A full build on a
Mac is not supported.

- **Tools.** Xcode's command line tools (`xcode-select --install`), Python 3 and
  `brew install gnu-tar gnupg`: Surfer unpacks the Firefox source with GNU tar (`gtar`) on macOS,
  and the source check needs `gpgv`.
- **Node.js** 22.18 or later in the 22 line, or 24.3 or later in the 24 line: they run the `.ts`
  tools without a flag or a warning ([ADR-025](docs/adr/025-typescript-for-tools.md)). Homebrew's
  `node` is 26, which `npm run import` refuses (issue #1538): use `.nvmrc`'s through nvm. `.nvmrc`
  pins the version CI uses.

```sh
npm ci
tools/upstream/firefox-source.sh                # download, verify, unpack into engine/
npm run import
node tools/artifact-build/artifact-build.ts    # Mozilla's macosx64-aarch64 build
npm run mochitest -- --artifact tests/browser/  # headless
```

`tools/upstream/firefox-source.sh` deletes `engine/` without asking, objdir included; in an
existing checkout use `npx surfer download` and `npm run verify-source` instead, as in "Build and
run". The artifact build's app is `engine/obj-artifact/dist/Vimma.app`, with its own bundle id
(`dev.vimma.browser.artifact`) and no `http` or `https` handlers, so links clicked in other apps
keep going to the installed Vimma while it runs.

Pull requests run the same steps on hosted Macs, split into four shards
(`mochitest (artifact build, macOS, shard 1/4)` to `shard 4/4` in `e2e.yml`); those checks are
informational, and a failure there blocks a merge only in a file the pull request touches
([runbook](docs/runbook/ci-macos-mochitests.md#macos-mochitests-e2eyml-spec-macos-build)).

## Project layout

[ARCHITECTURE.md](ARCHITECTURE.md) is the map of the code: what Vimma adds to Firefox, the
processes and how they talk, a line for every folder, the dependencies between them and the trust
boundaries. [docs/README.md](docs/README.md) says which document covers what. The top level:

| Path                              | What                                                                                                                                                                       |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/vimma-core/`            | Pure ES modules with no Firefox imports: keys, actions, keymap, dispatcher, config, theme, the browser model, the agent logic. Vitest.                                     |
| `src/browser/base/content/vimma/` | Our browser code: key host, actors, UI, workspaces, split panes, config, control socket, agents. `core/` is copied in by `sync-core`, `erased/` written by `sync-browser`. |
| `src/**/*.patch`                  | The small upstream patches, each listed in [ADR-003](docs/adr/003-own-files-minimal-patches.md).                                                                           |
| `configs/`                        | mozconfigs, branding inputs and the updater's certificates.                                                                                                                |
| `tests/`                          | Mochitests (`browser/`), socket-driven e2e scenarios (`e2e/`) and contract fixtures (`contract/`).                                                                         |
| `tools/`                          | vimma-ctl (Rust), the e2e harness, builds and packaging, the upstream autopilot, release and update tooling, and the lints.                                                |
| `.github/workflows/`              | CI, nightly and scheduled checks, the upstream autopilot, release and publishing.                                                                                          |
| `docs/`                           | [User guide](docs/guide.md), [bindings](docs/bindings.md), [limits](docs/limits.md), [roadmap](docs/roadmap.md), specs, ADRs, [runbook](docs/runbook/README.md).           |

## TypeScript in tools/

Vimma's code is TypeScript in four places:

| Code                                                   | How it runs            | More                                                                                         |
| ------------------------------------------------------ | ---------------------- | -------------------------------------------------------------------------------------------- |
| `src/browser/base/content/vimma/`, which Firefox loads | Erased by sync-browser | [ADR-028](docs/adr/028-browser-typescript-erased.md), "TypeScript in the browser code" below |
| `packages/vimma-core/src`                              | Erased by sync-core    | [ADR-027](docs/adr/027-core-typescript-erased.md), "TypeScript in vimma-core" below          |
| The Node-side tools under `tools/`                     | Node runs it as it is  | [ADR-025](docs/adr/025-typescript-for-tools.md), #946                                        |
| vimma-core's tests (`packages/vimma-core/test/`)       | Node runs it as it is  | #1114                                                                                        |

For the tools and those tests:

- `npm run typecheck`, `npm run lint` and `npm test` treat a `.ts` file as they treat a `.mjs`
  one, and also type-check `.ts` tests.
- Write only syntax Node can erase (`tsc` rejects the rest), `import type` for a type-only
  import, and the real file name in a relative import: `./x.ts`.
- New Node code under `tools/` is written as `.ts`; Rust, shell and Python stay as they are.
- `tools/test/mjs-ratchet.test.ts` fails on a `.mjs`, `.js` or `.cjs` file there; a script a
  browser page loads is a `.js` file in a `fixtures/` folder, which it does not count.
- `ERR_UNKNOWN_FILE_EXTENSION` for a `.ts` file, from any tool, means the Node running it is
  older than `package.json`'s `engines`: use `.nvmrc`'s.

Two kinds of file stay `.mjs` for good (ADR-025, decision 7):

- **The hooks of `tools/claude-plugin`** (`hooks/`) run on each contributor's own Node; their
  tests are `.ts`.
- **The base-branch guards** (`tools/ci/docs-only.mjs`, `tools/ci/key-guard.mjs` and its test)
  run on the runner's own Node, because nothing runs in a pull request's checkout before a guard
  from the base branch (`git show "$BASE:tools/…" > "$RUNNER_TEMP/…"`): no setup-node or other
  action but the checkout, no `node`, `npm`, `npx` or `yarn` step (#2173;
  docs/security/14-build-and-release-supply-chain.md, B18). `tools/test/runner-node.test.ts`
  checks the rule.

Setting up Node in a workflow:

- A job that runs any other `.ts` tool sets up Node from `.nvmrc` first.
- A setup-node in a job that runs on trusted refs (a push to `main`, a schedule, a dispatch) has
  no cache and says `package-manager-cache: false` and `env: YARN_IGNORE_PATH: "1"` when a guard
  or a tool with a write token runs after it.

### TypeScript in vimma-core

vimma-core's modules are `.ts`; they moved from `.mjs` with JSDoc one folder per pull request
(#1246, [ADR-027](docs/adr/027-core-typescript-erased.md)), and only the vendored TOML parser
stays `.mjs`.

Firefox still loads JavaScript:

- `npm run sync-core` replaces each `.ts` module's types with spaces and writes
  `core/<name>.mjs`, so a stack trace's line and column point at the same place in the `.ts`
  file.
- It fails when the erased text differs from the source by anything but blanks and the `;` amaro
  writes over a declaration it erases (below), or when the stripper (amaro) meets syntax it
  cannot erase.
- The code under `src/browser/base/content/vimma/` is `.mts`, erased in the same way
  ("TypeScript in the browser code" below).

Writing a core module in TypeScript:

- A new module is `.ts`. `tools/test/mjs-ratchet.test.ts` fails on a core `.mjs` outside
  `vendor/`.
- Only syntax that can be erased: no `enum`, no namespace with code, no parameter properties, and
  no `<T>x` cast (amaro rejects it). `packages/vimma-core/tsconfig.json` sets
  `erasableSyntaxOnly` and `verbatimModuleSyntax`, so `npm run typecheck` reports them first.
- sync-core also refuses layouts in which amaro moves or adds text instead of blanking it: a
  return type on its own line before `=>`, and a type declaration after a line without a
  semicolon, at the top of a function body, or with a comment after its first line.
- amaro writes a `;` over the first letter of a type declaration (`type`, `interface`,
  `import type`, `export type`, an overload, a namespace of types) that follows a `}` or opens
  the module; sync-core accepts that `;` only on a line of its own (ADR-027, decision 4).
- A relative import names the real file, `./x.ts` or `../keys/x.ts`, because Node runs core
  unbuilt from the tools that import it; sync-core rewrites it to the flat `./x.mjs`. A type-only
  import is `import type`.
- A class field is declared with `declare` (`declare keys: string[];`): a plain `keys: string[];`
  survives erasure as a property definition and changes the program.
- No default export: the `core/<name>.d.mts` that sync-core writes for the browser code's type
  check re-exports with `export *`, which does not carry one, and sync-core refuses it.
- Use `as` only around one of these, which hold no mutant and which readers of `unknown` data
  need:
  - a bare identifier (`node as Split`);
  - a plain property read of one (`doc.schema as number`, with no computed key and no call);
  - a literal index read of one (`m[1] as string`, `found[0] as Pane`).
- Stryker 10.1.1 treats an `as` expression as a type node and skips everything inside it, so
  `expr as T` and `"x" as const` around anything larger silently drop every mutant in `expr`,
  and the module's score looks no worse.
- Instead of `as`, write:
  - `x!` to drop `undefined`;
  - a type argument on a helper (`nodeAt<Split>(tree, id)`) to narrow;
  - `satisfies` to check a value's shape;
  - a type predicate (`(n): n is Split`) to narrow through a test;
  - a return type annotation instead of `as const`.
- For a frozen literal, a type argument (`Object.freeze<{ kind: "x" }>({ kind: "x" })`) keeps
  the string's mutants, where `"x" as const` would hide them.
- A `// Stryker disable next-line` comment covers one line only. When it sits above an exported
  function whose signature the added types make longer than the line limit, name the parameter
  or return type above the function (`type Opts = …`), so the signature fits on one line and a
  default value that the disable covers stays on its first line. Do not use `// prettier-ignore`
  there: prettier 3.10.2 prints a `;` after an ignored `export function` in a `.ts` file, an
  empty statement that changes the program.
  `// prettier-ignore` suits only a statement that is not exported, with a comment that says why.
- The any ratchet (`tools/test/core-any-ratchet.test.ts`) counts the word `any` anywhere in a
  type's text, including a comment inside a type literal (`// takes any key`): reword such a
  comment rather than raise the limit.
- Before pushing, also run `npx surfer license-check`: the `core/<name>.d.mts` files that
  sync-core writes for each `.ts` module are under `src/` and carry the MPL header it requires.
- A spec that names a core `.mjs` file is not edited: `docs/specs/README.md` notes the rename
  once for every spec.

### TypeScript in the browser code

The modules Firefox loads from `src/browser/base/content/vimma/` are `.mts`; they moved from
`.mjs` with JSDoc one slice per pull request (#2174,
[ADR-028](docs/adr/028-browser-typescript-erased.md)). `vimma.js`, the `.sjs` handlers and the
default-pref files stay JavaScript; the mochitests and their head files convert as "TypeScript in
the mochitests" below describes (ADR-029).

Firefox still loads JavaScript:

- `npm run sync-browser` replaces the types of each `<path>/<name>.mts` with spaces and writes
  `erased/<path>/<name>.mjs`, in a git-ignored folder that mirrors the others; `Foo.sys.mts`
  becomes `Foo.sys.mjs`.
- `jar.mn` packages the erased file under the URL the module always had,
  `chrome://browser/content/vimma/<path>/<name>.mjs`, which imports, actor registrations, worker
  URLs, page `<script>`s and mochitests name.
- A stack trace's line and column point at the same place in the `.mts` file.
- The step uses sync-core's stripper and check: it fails when the erased text differs from the
  source by anything but blanks, or when amaro meets syntax it cannot erase, and it removes an
  erased file whose source is gone.
- Never edit a file under `erased/`: the next run overwrites it.

`npm run import`, `npm start`, `npm run mochitest`, `npm run e2e` and `npm run typecheck` run
sync-core and sync-browser first, so an edit to a module that exists applies at the next launch
through those commands. A build started any other way (its
binary run by hand) loads the files of the last sync: run `npm run sync-browser` first. The type
check reads the `.mts` sources, never `erased/`.

Writing a browser module in TypeScript:

- A new module is `.mts` (`Name.sys.mts` for a system module). `tools/test/mjs-ratchet.test.ts`
  fails on a browser `.mjs` module, with "write it as .mts".
- Its `jar.mn` line names the erased file as the source and keeps the `.mjs` URL:
  `content/browser/vimma/host/tab-ops.mjs (erased/host/tab-ops.mjs)`. The layering check
  (`npm run layering`, part of `npm run lint`) accepts a source under `erased/` only at exactly
  the module's URL path, with a tracked `.mts` source and no `.mjs` twin
  ([docs/security/12-agents-mcp.md](docs/security/12-agents-mcp.md), "Packaging and file types").
- After adding, moving or removing a module, run `npm run gen-vimma-modules`, then
  `npm run import` and `npx surfer build --ui` (in a lane,
  `node tools/artifact-build/artifact-build.ts`): Surfer makes the links and the build records
  each install. `npm start`, `npm run mochitest` and `npm run e2e` stop with "the build is older
  than jar.mn" and these commands when a built link does not lead to the file `jar.mn` names.
- An import keeps the specifier Firefox resolves at run time: `./x.mjs`, `../core/y.mjs` or a
  `chrome://` URL. The type checker resolves `./x.mjs` to `x.mts`, from a `.mts` module and from
  a JSDoc `@import` or `import("./x.mjs").T`. A type-only import is `import type`.
- Only syntax that can be erased: no `enum`, no namespace with code, no parameter properties, and
  no `<T>x` cast (amaro rejects it; write `x as T`). The root `tsconfig.json` sets
  `erasableSyntaxOnly` and `verbatimModuleSyntax`, so `npm run typecheck` reports them first.
  Keep a return type on the line of its `)`, end the line before a type alias with `;`, and
  start a type declaration on its own line, after a statement and not first in a function body:
  in the other layouts amaro moves or adds text instead of blanking it, and the step refuses the
  file.
- A class field is declared with `declare` (`declare keys: string[];`): a plain `keys: string[];`
  survives erasure as a property definition and changes the program.
- The root `tsconfig.json`, which every type-check configuration extends, sets `strict`,
  `noUncheckedIndexedAccess`, `noFallthroughCasesInSwitch`, `noImplicitOverride`,
  `noImplicitReturns`, `noUnusedLocals`, `noUnusedParameters` and `allowUnreachableCode: false`
  ([ADR-027](docs/adr/027-core-typescript-erased.md), decision 5). A method that overrides one
  says `override`, which erases; a parameter that a signature requires but the body does not use
  takes a leading underscore (`_conn`).
- The declarations of Firefox's own interfaces stay hand-written in `types/`
  (`types/firefox.d.ts`, `types/firefox-modules.d.ts`); a module's types need no import for them.
- eslint lints the `.mts` source and ignores `erased/`. A block of `eslint.config.mjs` that
  allows an interface in one named module matches both suffixes (`ApiHost.sys.{mjs,mts}`); a new
  block is written the same way, so a rename cannot drop the restriction.
- Semgrep and CodeQL read `.mts` files ([runbook](docs/runbook/ci-security-scanning.md)).
- A spec that names a browser module as `<name>.mjs` is not edited: `docs/specs/README.md` notes
  the rename once for every spec.

### TypeScript in the mochitests

A new test is `tests/browser/browser_vimma_<name>.ts`, with a `browser.toml` section that names
`browser_vimma_<name>.js`; `tools/test/mjs-ratchet.test.ts` fails on any `browser_vimma_*.js` or
`head*.js` file there, because every test and head file is TypeScript. The file is a script, as
the harness loads it, and only erasable syntax passes (`erasableSyntaxOnly`): annotations, `as`, `satisfies`, `type` aliases and interfaces, and
`declare` for a class's fields; no `enum`, no `namespace` with values, no parameter properties.

- A test may `import type` a type, which erases to blanks. A head file may not: an import makes
  it a module, whose helpers are no longer the tests' globals, so it names a type as
  `import("…").T`.
- A cast is written `x as T`. Mind its reach: `a ?? b as T` casts only `b`; write
  `(a ?? b) as T` to cast the whole expression.
- Run `npm run gen-mochitest-head` after changing a head file, and link a test from
  `docs/security/` by its `.ts` name (`npm run security-links` fails on a `.js` name).

## Startup: when a module loads

Every module `vimma.js` imports, and every module those import statically, loads before the
window's first paint, so a new static import can make every start slower. A module loads at one
of three points: before the first paint, in the after-startup step, or on first use
(`ARCHITECTURE.md`, "Module map"; [startup-lazy-modules](docs/specs/startup-lazy-modules.md)).
A new module that the first paint, the first key press or the first tab does not need loads
later:

- **On first use**, by default. Import it through a lazy getter, which loads the module the first
  time a member is read and keeps the call site synchronous:

  ```js
  const lazy = {};
  ChromeUtils.defineESModuleGetters(lazy, {
    Tutor: "chrome://browser/content/vimma/tutor/Tutor.sys.mjs",
  });
  ```

  Where the caller already awaits (a command that answers later), `await import(url)` does the
  same without blocking the main thread. Types come with `import type`, which costs nothing at
  run time. A module the host needs from a higher folder is handed to it as a loader
  (`agent/host-loaders.mts`), never imported upwards (ADR-026).

- **In the after-startup step**, when every start needs it but nothing shows before the window is
  up: add a `part(...)` to the step in `vimma.js`, which runs as the window's delayed startup
  ends. A part that fails is logged and the others still run. The order of its parts is part of
  the security model (`docs/security/01-control-socket.md`, S16): a change to it is
  security-sensitive.
- **Before the first paint** only when the window draws it, a key needs it before the next key
  arrives, or it must be in place before a restored tab loads, as the agent workspace's page
  guards must.

`tests/browser/startup-modules.json` lists the modules loaded before the first paint, once as
the import graph reaches them (`eager`) and once as a real start loads them (`firstPaint`), each
with a limit. Two tests hold a change to it:

- `tools/layering/test/eager-closure.test.ts`, in `npm test`, fails on a module the list does not
  name and prints the chain of imports that reached it (`vimma.js > host/VimmaHost.sys.mjs > …`):
  make the import lazy where that chain starts to matter. It also fails when a module left the
  first paint and is still listed: remove it from both lists and lower both limits in the same
  pull request, so that no later module takes its place unseen.
- `tests/browser/browser_vimma_startup_modules.ts`, in the browser jobs, reads the modules loaded at the
  first window's first paint (its manifest sets `browser.startup.record`) and fails when there
  are more than `firstPaint` allows, naming the new ones. It catches what the import graph cannot see, such as a module an observer loads
  between `vimma.js` and the paint.

The limits only go down. Raising one needs the reason in the commit body, as a changed screenshot
baseline does. To see what a change does to startup time, run the startup benchmark against
`main` (`docs/runbook/ci-startup-bench.md`).

## How Vimma is built

Features start as written specs, are built test-first, reviewed, and checked by CI and by the
security model in [docs/security/](docs/security/README.md). The author tries each change in daily
use before it goes into a release.

## Workflow

Vimma follows a spec-first, test-first loop:

- **Issues.** Every planned feature has one GitHub issue (label `planned`) with a short reason,
  a link to its spec and the spec's open questions. The issues are the backlog; the
  [Vimma roadmap](https://github.com/orgs/vimma-browser/projects/1) board tracks them, and
  [docs/roadmap.md](docs/roadmap.md) keeps only the milestones and their order.
- **Specs.** Every feature starts as `docs/specs/<feature>.md`, written to
  [docs/specs/README.md](docs/specs/README.md).
  - A spec merges to `main` at once as a draft with its open questions.
  - The maintainer answers them in the feature's issue, each answer is a small edit merged at
    once, and the spec is accepted when nothing is open (the "Lifecycle" section of that page).
  - Boundary changes and new upstream patches need an ADR in `docs/adr/`.
  - Every Markdown file states decisions with their reasons, never who asked for them or when;
    `npm run lint` (`tools/md-wording`) fails on that kind of wording.
- **Comments.** A comment says why: a constraint, a Firefox quirk with its source path, a
  decision with its spec or `docs/security/` rule. It does not restate the code or record who
  asked or which review found it; `npm run lint` (`npm run comment-wording`) checks the wording.
- **Pull requests.** A pull request is only for work that is ready to merge. Work that waits on a
  decision is a question in its issue, not an open pull request.
- **Unfinished features.** `main` is always releasable, because a merged Firefox security bump
  can release it with no person in the loop
  ([docs/specs/firefox-versions.md](docs/specs/firefox-versions.md), decision 16). A feature that
  lands over several pull requests therefore goes behind a pref that defaults off:
  - Add `pref("vimma.feature.<name>", false);` to
    `src/browser/branding/vimma/pref/firefox-branding.js`, with a comment naming the spec.
  - Read it with `Services.prefs.getBoolPref("vimma.feature.<name>", false)`. While it is off,
    nothing of the feature shows: no key, command, panel or status bar segment.
  - Tests turn it on: `SpecialPowers.pushPrefEnv({ set: [["vimma.feature.<name>", true]] })` in a
    mochitest, the `prefs` of an e2e scenario.
  - The pull request that finishes the feature removes the pref, every read of it and the test
    setup that turns it on, and adds the docs and changelog line a user-visible change needs.
  - Try an unfinished feature by setting the pref to `true` in `about:config`.

  `tools/test/feature-prefs.test.ts` fails when a `vimma.feature.*` default is not `false`, or
  when code reads one with a `true` fallback. A feature that fits in one pull request needs no
  pref.

- **TDD.** Write the failing test and run it, then implement until it passes. Never loosen a test.
  A bug fix starts with a failing test at the lowest layer that can reproduce it: vimma-core's
  Vitest before a mochitest, a mochitest before an e2e scenario.
- **Versioned formats.** A change to the config schema, the control protocol or a state file
  raises its version and adds valid and invalid fixtures for the new version in
  `tests/contract/`; a config schema change also adds a migration step (`MIGRATIONS` in
  `packages/vimma-core/src/config/config.ts`), so older files keep loading.
- **Commits.** Use Conventional Commits with a body: the subject is the changelog line; the body
  explains why.
  `npx commitlint --from origin/main` checks this, and CI rejects `feat`, `fix` and `revert`
  commits without a body.
- **Changelog.** release-please writes `CHANGELOG.md` from the Conventional Commits on `main`
  ([docs/runbook/ci-releases.md](docs/runbook/ci-releases.md), Releases), so the squash commit's
  subject is the changelog line; do not edit the file by hand.
- **Screenshot baselines and snapshots.** Never change one without a commit body that says why
  it changed: an updated baseline is a visible change, and the body is how a reviewer knows it
  was meant. `npm run e2e -- --update-baselines` writes new baselines and reminds you of this.
- **Docs.** A user-visible change updates [docs/guide.md](docs/guide.md) (its "Features at a
  glance" too when it changes what works), and the README's status line if it changes that. See
  [Writing user docs](#writing-user-docs) and
  [docs/review-checklist.md](docs/review-checklist.md).
- **Agents.** [AGENTS.md](AGENTS.md) sets the rules for AI coding agents (Claude Code loads it
  through [CLAUDE.md](CLAUDE.md)). They apply to human contributors too. <!-- process-wording: points at the coding agents' rules file -->

Before pushing, run `npm test`, `npm run typecheck`, `npm run lint`, `npm run test:py`,
`npm run license-check` and `npx surfer license-check`.

### Writing user docs

The guide is read a section at a time: on GitHub, and inside Vimma through `:help <words>` and
`about:vimma-guide`, which draw one section with its subsections. Write each section so that it
answers its question on one screen.

- **Lead with what the reader gains**, in one or two sentences, before any key or detail.
- **Short paragraphs:** two or three sentences, one idea each. A list item that needs more is a
  subsection.
- **One idea per section.** A section that answers two questions becomes two, each under a
  heading in the words a reader would type after `:help`.
- **Keys, commands and options go in a table**, or in a list when each needs a sentence.
- **A task is a numbered list** of what to press and what then shows.
- **Details come last:** edge cases and exact messages in a list under the main answer, or in a
  subsection of their own. What Vimma cannot do goes to [docs/limits.md](docs/limits.md), and the
  reason for a design to its spec.
- **No superlatives and no exclamation marks.**
- **Name no other product in the guide or `limits.md`**, because Vimma shows them in the browser:
  describe the key or the behaviour itself. Firefox, which Vimma is built on, and a product the
  section is about (a package format, an app a rule names) are named. The README may say Vim- and
  tmux-style.
- **Say that keys can be changed**, with the names to use in `config.toml`.
- **Headings are addresses.** Every heading of `guide.md` and `limits.md` has its own anchor,
  which `:help`, the search fixture (`packages/vimma-core/test/fixtures/guide/`), the README and
  other sections link to. Keep a heading's text, or change every link to it in the same pull
  request; two headings of one file cannot share an anchor.
- **Move, do not drop.** A rewrite keeps every fact; its pull request lists anything cut as
  repetition.

### Claude Code plugin

The repository is a Claude Code plugin marketplace (`.claude-plugin/marketplace.json`) with one
plugin, `vimma-guardrails` (`tools/claude-plugin/`). Its hooks turn the costliest rules for coding
agents into checks that block the command before it runs, with a reason that says what to do
instead, because a written rule is only as good as the memory of whoever follows it. It also
ships the `vimma-pr` agent, which takes one pull request or issue to merge in its own worktree
and ends with a fixed report. <!-- process-wording: describes the plugin for coding agents -->

Install it from GitHub with auto-update on, so new and fixed hooks arrive without a reinstall. In
Claude Code, run `/plugin marketplace add vimma-browser/vimma`, then
`/plugin install vimma-guardrails@vimma`, and turn on auto-update under `/plugin` > Marketplaces >
`vimma` > Enable auto-update. The same setup as settings, for a checkout in `.claude/settings.json`
(git-ignored, so each checkout opts in) or for every project in `~/.claude/settings.json`:

```json
{
  "extraKnownMarketplaces": {
    "vimma": {
      "source": { "source": "github", "repo": "vimma-browser/vimma" },
      "autoUpdate": true
    }
  },
  "enabledPlugins": { "vimma-guardrails@vimma": true }
}
```

The plugin's manifest has no `version` field on purpose: Claude Code caches a plugin from a git
marketplace under its version and falls back to the commit SHA when none is set, so every commit
on `main` is a new version that auto-update picks up. A pinned version would keep everyone on the
cached copy until someone remembered to bump it.

To work on the plugin itself, point the marketplace at a local checkout instead:
`"source": { "source": "directory", "path": "/absolute/path/to/vimma" }`. A directory marketplace
is read in place, not copied to the cache, so `/reload-plugins` applies edits at once.
`claude plugin validate tools/claude-plugin` checks the manifests, and `npm test` runs the hooks'
tests (`tools/claude-plugin/test/`).

GitHub Copilot CLI installs the same plugin from the same marketplace: it reads
`.claude-plugin/marketplace.json` and `plugin.json`, runs Claude-format `PreToolUse` hooks with
Claude's tool names, and offers the agent as `vimma-guardrails:vimma-pr`. Install it with
`copilot plugin marketplace add vimma-browser/vimma` and
`copilot plugin install vimma-guardrails@vimma`, then turn on auto-update in
`~/.copilot/settings.json`. Copilot CLI honours `autoUpdate` only from user settings, not from a
repository's, and applies it at the start of each session in a trusted folder:

```json
{
  "extraKnownMarketplaces": {
    "vimma": {
      "source": { "source": "github", "repo": "vimma-browser/vimma" },
      "autoUpdate": true
    }
  },
  "enabledPlugins": { "vimma-guardrails@vimma": true }
}
```

Copilot CLI records an install by a hash of its files, so here too every change on `main` is an
update without a version bump. `copilot plugin update vimma-guardrails@vimma` pulls one at once,
and `copilot --plugin-dir tools/claude-plugin` loads a local checkout's copy for one session.

What the hooks block, on every Bash command (including those inside `bash -c`, `eval`, `$(...)`
and pipelines, but not text that only mentions them, such as a commit message or a heredoc):

- **`gh pr merge`** without `--subject` and `--body-file <file>`, or with a body file that is
  missing or empty, or with a message that fails `npx commitlint`. The hook lints the exact
  squash message itself, so a merge can no longer run after a failed check: a command chained
  with `;` once merged a pull request with an empty message (#278), and unwrapped squash bodies
  turned `main` red. Merges through `gh api .../pulls/N/merge` are blocked too. Write the body
  file in an earlier command: the hook reads it before the command runs.
- **`pkill -f`**, **`pgrep -f ... | xargs kill`** and **`kill $(pgrep -f ...)`**: a pattern
  matched against whole command lines also matches the shell that runs it. Kill by exact PID.
- **Force pushes**: `--force`, `-f`, `--force-with-lease` and `+refspec`. Pushed history is never
  rewritten; update a branch with `git merge origin/main`.
- **Dismissing code-scanning, secret-scanning or Dependabot alerts** (`gh api` writes to
  `.../alerts/...`, and the same request through `curl`), and **`gh workflow disable`**: a check
  is made green by fixing the finding, never by switching it off.

And on Edit, Write and NotebookEdit: a **subagent** may not change files in a repository's
primary checkout (a working tree whose `.git` is a directory), because a dev build runs from it.
It works in a linked worktree under `.claude/worktrees/` instead. The main session is not
affected (Claude Code marks hook input from a subagent with `agent_id`), nor are the git-ignored
notes `TESTING.md`, `CURRENT-STATE.md` and `.claude/`. Bash commands that write files are not
checked: a shell command's targets cannot be read reliably without running it. Set
`VIMMA_GUARD_ALLOW_MAIN_CHECKOUT=1` in Claude Code's environment to turn this check off.

## Branch policy

A ruleset protects `main`:

- **Pull requests only.** Nobody pushes to `main` directly. PRs are squash-merged, so history
  stays linear and each PR is one commit whose subject is the PR's changelog line.
- **Required checks.** A PR merges only when these pass: "lint, typecheck, test, commitlint,
  licences" (`ci.yml`), "mochitest (artifact build)" (`e2e.yml`), the Semgrep check
  (`semgrep.yml`), "CodeQL (javascript-typescript)" and "CodeQL (rust)". A PR that changes only
  prose Markdown skips the build and the tests, and those checks still pass; prettier,
  commitlint, the Markdown checks, Semgrep and CodeQL run on every PR
  ([runbook](docs/runbook/ci-docs-only-pull-requests.md#docs-only-pull-requests-issue-245)).
- **Code scanning gate.** A PR that adds a code-scanning alert of severity high or above
  cannot merge. Fix the alert; a false positive is dismissed on GitHub with a reason, never
  silenced in the code.
- **No force-push or deletion** of `main`.
- **Branches are deleted on merge.** Start new work from a fresh `origin/main`.
- **Auto-merge is available.** Turn it on for a PR and it squash-merges once the checks pass.

## Dependency updates

Dependabot ([.github/dependabot.yml](.github/dependabot.yml)) keeps npm, the vimma-ctl crate,
its Rust toolchain and the GitHub Actions current:

- **Weekly, grouped.** On Monday mornings (Helsinki) it opens one PR per ecosystem with every
  minor and patch update, and one PR per major update. A release must be three days old first.
  Titles read `build(deps): bump …` (older Dependabot versions wrote `Bump`). Dependabot's
  casing, title length and long release-note lines are not configurable, so commitlint skips its
  commits and their squashes (`tools/commitlint`).
- **Security fixes come at once.** A Dependabot alert gets its fix PR as soon as there is one,
  outside the schedule. When a parent package pins the vulnerable version, add an `overrides`
  entry to the root `package.json` instead (as for `sharp` and `qs`) and say why in the PR.
  An `overrides` entry also replaces a dependency a package names by git with its registry
  release (as for `is-apple-silicon`), so every lockfile entry has a registry hash.
- **Auto-merge when green.** [dependabot-automerge.yml](.github/workflows/dependabot-automerge.yml)
  turns on auto-merge for security, patch and minor updates. They merge only once every
  required check above passes, licences included: a new licence or a new version of a package
  with a licence exception fails `npm run license-check` until a person reviews it.
- **Majors need review.** Major updates and every GitHub Actions update (workflows hold write
  tokens) get a comment and wait for a person to read the changelog, fix what breaks and merge.
- **The release path is always reviewed.** The release build runs `@zen-browser/surfer` and
  `ajv`, and with them every package they depend on (about 220, listed by
  `node tools/deps/release-path.ts`). Surfer is pinned to an exact version, and no change to any
  release-path package auto-merges, security updates and transitive bumps in grouped updates
  included: the workflow's `classify` job compares the two lockfiles and holds the PR. Surfer and
  `ajv` come in their own `release-path` group, so a held update does not hold the others.
- **Reading the held PR.** Its comment links the run. The `classify` job's summary lists each
  changed release-path package with its old and new version, then the published diff
  (`npm diff --diff=<name>@<old> --diff=<name>@<new>`), the code that will run in the build. A
  summary is cut at about 1 MB; the full diff is the run's `release-path-diff` artifact (30
  days). Read it for new network calls, `child_process`, obfuscated code and files unrelated to
  the release notes, then merge.
- **No install scripts.** `.npmrc` sets `ignore-scripts=true`, so `npm ci` and `npm install` run
  no package's install scripts (`npm run` still runs ours). A new dependency that needs one is a
  security decision for its PR, not a reason to drop the setting.
- **By hand.** Node in `.nvmrc` (see the bench baseline in [docs/runbook/](docs/runbook/README.md)),
  with `@types/node`'s major, which follows it (Dependabot updates only its minor and patch),
  and the Semgrep image digest in `semgrep.yml` are not covered; bump them in their own PR.

## Known build and CI limits

User-facing limits are in [docs/limits.md](docs/limits.md); these concern building and testing
Vimma.

- The macOS build (Apple Silicon) is cross-compiled on Linux by `macos.yml`, weekly, by hand and
  on pull requests that touch `configs/macos/` or its scripts; a hosted Mac only runs the result
  ([ADR-018](docs/adr/018-macos-cross-build.md),
  [runbook](docs/runbook/ci-macos-build.md#macos-build-macosyml)). To try it locally, run
  `SURFER_PLATFORM=darwin npx surfer build` on Linux, then `tools/package/macos-dmg.sh` on the
  `.dmg` from `./mach package`.

- PR CI runs the mochitests on an artifact build, which cannot see compiled-in config: the C++
  `--version` string, `MOZ_APP_NAME` and the crash-reporter flag
  ([ADR-010](docs/adr/010-pr-artifact-builds.md), Known gaps). PR CI's builds also have no Google
  Safe Browsing key, so Safe Browsing is off in them.
- The nightly full build is live: `nightly.yml` builds `main` on a GitHub-hosted runner in the
  night (it starts at about 00:00 to 02:00 UTC and takes about 2 hours) and runs the whole
  mochitest suite on it, `skip-if = ["artifact"]` tests included
  ([runbook](docs/runbook/ci-full-builds.md#full-builds-nightlyyml-releaseyml)). It sees a
  change only after the change has merged.
- `RELEASE_ENABLED` is set, but each release is a draft that runs no build until the maintainer
  publishes it ([runbook](docs/runbook/ci-releases.md#releases-release-pleaseyml)).
- PRs that touch patches, `configs/`, `moz.configure` or branding must report a full-build run
  ([ADR-010](docs/adr/010-pr-artifact-builds.md), [runbook](docs/runbook/README.md)).
- Nightly builds are not published as a release until the repository variable
  `NIGHTLY_RELEASE_ENABLED` is set: each one is a workflow artifact of its run, kept 7 days,
  with no release page or stable link. It is not private: the repository is public, so anyone
  signed in to GitHub can download it for those 7 days
  ([runbook](docs/runbook/ci-full-builds.md#full-builds-nightlyyml-releaseyml);
  [build-supply-chain](docs/specs/build-supply-chain.md), decision 23). With the variable set,
  each nightly also goes to the rolling `nightly` pre-release with a signed MAR and update
  manifest ([m6a-updater](docs/specs/m6a-updater.md), decisions 42 and 43).
- Artifact builds depend on Mozilla's Taskcluster index for the pinned release, which expires
  after a year ([ADR-010](docs/adr/010-pr-artifact-builds.md)).
- PRs opened by `GITHUB_TOKEN` (upstream bumps, Claude, release-please) do not trigger CI by
  themselves ([runbook](docs/runbook/README.md)).
- Firefox bumps are meant to need no manual step: the upstream autopilot detects a release,
  dry-runs every patch, runs the suites and opens the bump PR
  ([rebase playbook](docs/rebase.md), [m7-upstream-autopilot](docs/specs/m7-upstream-autopilot.md)).
  Gaps that still need a person: merging a green bump PR, pasting a refreshed pref copy that
  `upstream-prefs.ts` reports, and re-exporting a patch that no longer applies
  ([#259](https://github.com/vimma-browser/vimma/issues/259)); releasing the merged bump
  ([#220](https://github.com/vimma-browser/vimma/issues/220),
  [#224](https://github.com/vimma-browser/vimma/issues/224)).
- The ASRouter `cfr` provider pref is a copy of upstream's value. The bump PR's suites fail when
  it is stale, but the refreshed line is pasted by hand
  ([runbook](docs/runbook/ci-upstream-bumps.md#upstream-bumps-upstreamyml-the-upstream-autopilot);
  [#259](https://github.com/vimma-browser/vimma/issues/259)).
- Mozilla's signature on `SHA512SUMS` proves Mozilla built and signed the tarball, not that it is
  the release: a superseded build candidate (`candidates/X-candidates/buildN/`) lists the same
  file name in a `SHA512SUMS` signed by the same key, so someone who controls the connection to
  archive.mozilla.org could serve an abandoned respin of the version `surfer.json` names
  ([ADR-021](docs/adr/021-mozilla-release-key.md)).
- `surfer import` stops at the first patch that fails, and `git apply` has no fuzz: a hunk whose
  context drifted fails like one whose code is gone. `tools/upstream/patch-check.py` reports
  every patch and hunk, and tells the two apart
  ([m0-rebase-playbook](docs/specs/m0-rebase-playbook.md)).
- A change to build config needs a full rebuild of 15–30 min on 16 threads: 927 s
  ([m0-app-version](docs/specs/m0-app-version.md)), 977 s
  ([m0-branding](docs/specs/m0-branding.md)), 1763 s
  ([m0-mozilla-services](docs/specs/m0-mozilla-services.md)) and 1805 s (`m0-updater`, PR #15).
  The first full build took 39 min ([runbook](docs/runbook/README.md)).
- Builds from before the app-version change report `0.1.0` instead of the Firefox version as
  their app version, so they see newer profiles as a downgrade and refuse them. Use a separate
  `--profile` or `--allow-downgrade` ([runbook](docs/runbook/smoke-check.md#smoke-check)).
- `vimma-ctl` checks the discovery file's permissions on Unix only; on Windows `check_mode` does
  nothing (ACLs, not mode bits)
  ([m0-control-protocol-and-vimma-ctl](docs/specs/m0-control-protocol-and-vimma-ctl.md)).
- Packaged installs carry `is-packaged-app`, which turns off Firefox's warning about missing
  unprivileged user namespaces (`security/sandbox/common/SandboxUtils.sys.mjs:25`) and its
  `about:support` flag (`toolkit/content/aboutSupport.js:1551`; Firefox 158.0); the user-facing
  effect is in [docs/limits.md](docs/limits.md#platforms-and-packaging).

## More

- [docs/runbook/](docs/runbook/README.md): builds, CI, e2e tests, parallel browser lanes and
  releases.
- [docs/rebase.md](docs/rebase.md): moving to a new Firefox release.
- [docs/review-checklist.md](docs/review-checklist.md): what a PR needs before merge.
- [docs/security/](docs/security/README.md): the security model, a rule per risky component with the tests that enforce it. A change that touches one of those components keeps its rules true
  and its test links valid (CI checks them); vulnerabilities are reported as
  [SECURITY.md](SECURITY.md) says.
- [docs/adr/](docs/adr/) and [docs/specs/](docs/specs/): decisions and feature specs.
- [ARCHITECTURE.md](ARCHITECTURE.md): how the code fits together.
- [docs/roadmap.md](docs/roadmap.md): the milestones and the risks.
- [docs/README.md](docs/README.md): the index of every document.

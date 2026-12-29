# Spec: local-text-files

Status: draft · Area: core (`packages/vimma-core/src/config/defaults.ts`, the config validator), a
new host module under `src/browser/base/content/vimma/` that applies the list, `docs/guide.md`,
`docs/security/` · Upstream patches: none planned; open question 1 names the one alternative that
needs a patch · ADR: none

Issue: [#2744](https://github.com/vimma-browser/vimma/issues/2744)

## Summary

A local file whose extension is on a list in `config.toml` opens in the tab as plain text instead
of being offered for saving. The list comes filled with common text formats, TOML and YAML among
them, so `file:///home/ada/.config/vimma/config.toml` shows its text without a setting. The list
applies to `file://` addresses only: on the web, the server's type keeps deciding. It is worth
doing because Vimma works well as a keyboard viewer for text (hints, find, copy mode), and today
the files a user is most likely to open this way, their own config files, are the ones that do
not show.

## Problem

Firefox decides how to treat a local file from its extension, and on Linux the desktop's MIME
database answers before Firefox's own fallbacks. That database gives many text formats a type
that does not start with `text/`, and Firefox shows as text only `text/*`, JSON and JavaScript
types (Research, items 1 to 4). Examples on a Linux desktop with shared-mime-info 2.5.1:

- `config.toml` is `application/toml`: Firefox offers to save it.
- `compose.yaml` is `application/yaml`, `schema.sql` is `application/sql`, `app.desktop` is
  `application/x-desktop`: the same.
- `module.mts` is `video/mp2t`: Firefox treats a TypeScript module as video.

The one route that works is typing `view-source:` in front of the address, which the guide does
not mention for local files. `gf` (`view_source`) cannot help, because the page never loads.
Vimma has no setting for any of this: no key in `packages/vimma-core/src/config/defaults.ts`
names a file type, and nothing under `src/browser/base/content/vimma/` touches the type of a
local file.

## Behaviour

1. A top-level `file://` load of a regular file whose extension is on the list **must** show the
   file in the tab as a `text/plain` document, however Firefox or the desktop would have typed
   it. Opening it by `:open`, `:tabnew`, the address bar, a link in a folder listing, the command
   line or `vimma-ctl open` makes no difference.
2. The extension is the part of the file name after its last dot, compared without regard to
   case: `Cargo.TOML` and `a.b.toml` match `toml`. A name without a dot, and a name that ends in
   a dot, never match.
3. A `file://` load whose extension is not on the list **must** behave exactly as it does
   without the feature: `.txt`, `.md`, `.html`, `.pdf`, `.json` and images keep their Firefox
   handling, and an unknown binary type is still offered for saving.
4. An `http://` or `https://` load **must not** be affected, whatever its address ends in and
   whatever type its server sends or leaves out. The same holds for every other scheme
   (`view-source:`, `data:`, `blob:`, `about:`, `moz-extension:`).
5. A file picked for upload on a web page **must** report the same type to the page as it does
   without the feature.
6. The list is a key in `config.toml` (open question 4 settles its name and table). A list in
   the file replaces the default list as a whole. An empty list turns the feature off. A changed
   list applies to the next load after the config is reloaded, without a restart.
7. An entry **must** be 1 to 20 characters of ASCII letters, digits, `_`, `+` and `-`, written
   without the dot; the validator lower-cases it. Any other entry is a config error naming the
   key and the entry, and the rest of the list still applies.
8. The default list is: `toml`, `yaml`, `yml`, `ini`, `conf`, `cfg`, `env`, `lock`, `json5`,
   `jsonc`, `sql`, `rb`, `pl`, `pm`, `php`, `fish`, `nu`, `ps1`, `bat`, `cmd`, `m4`, `desktop`,
   `ts`, `mts`, `cts`, `tsx`, `jsx`, `dart`, `srt`.
9. A page shown this way is an ordinary text page: hints, find, copy mode, zoom, `y` and
   `gf` work as on a `.txt` file, and the address stays the `file://` address.

## Research

Checked in Firefox 162.0.2 (`surfer.json`), by reading the engine source. Nothing in this section
was run in a build; the first delivery verifies it with a failing test before any code.

1. **A local file's type comes from its extension.** `nsFileChannel::MakeFileInputStream` asks
   the MIME service for the file's type unless the load already carries a type hint
   (`engine/netwerk/protocol/file/nsFileChannel.cpp:319-324`). `GetTypeFromFile` takes the text
   after the last dot of the leaf name and calls `GetTypeFromExtension`
   (`engine/uriloader/exthandler/nsExternalHelperAppService.cpp:3215-3238`).
2. **The lookup order puts the operating system second.** `GetTypeFromExtension` tries
   Firefox's built-in table, then the operating system, then an extras table, then the
   `ext-to-type-mapping` category (`nsExternalHelperAppService.cpp:3067-3115`). The built-in
   table has `txt`, `properties`, `locale` and `ftl` as `text/plain` and no `toml` (lines
   495-512). A category entry cannot override the operating system's answer, because it is
   asked last.
3. **On Linux the operating system step is three sources.** The user's own mime.types file,
   then the desktop's MIME database through GIO, then the system mime.types file
   (`engine/uriloader/exthandler/unix/nsOSHelperAppService.cpp:1204-1232`). The two files are
   named by the prefs `helpers.private_mime_types_file` (default `~/.mime.types`) and
   `helpers.global_mime_types_file` (default `/etc/mime.types`), which exist on Unix other than
   macOS and Android (`engine/modules/libpref/init/all.js:2646-2663`). The file names are
   cached, and the cache is cleared when either pref changes (`nsOSHelperAppService.cpp:204,
209-214`). macOS's `nsOSHelperAppService.mm` reads neither file.
4. **Which types show as text.** `nsContentUtils::IsPlainTextType` accepts every `text/*` type
   except a short list (HTML, XML, calendar and card types), every JSON type and every
   JavaScript type (`engine/dom/base/nsContentUtils.cpp:6093-6142`). So `.md` (`text/markdown`),
   `.py` (`text/x-python`), `.rs` (`text/rust`) and `.log` (`text/x-log`) already show, and
   `application/toml` does not.
5. **An extension nobody knows is sniffed.** When no source has a type, the channel keeps the
   unknown type and `nsBaseChannel::OnStartRequest` runs the unknown-type sniffer on the first
   bytes (`engine/netwerk/base/nsBaseChannel.cpp:810-833`), which is how a text file with an
   unlisted extension such as `.ini` can already show. shared-mime-info 2.5.1 has no entry for
   `ini`, `conf`, `cfg`, `env`, `lock`, `jsonc` or `jsx` (`/usr/share/mime/globs`); other
   desktops and versions may.
6. **The desktop database's answers.** In shared-mime-info 2.5.1 (`/usr/share/mime/globs`, Arch
   package 2.5.1-2): `toml` is `application/toml`, `yaml` and `yml` `application/yaml`, `json5`
   `application/json5`, `sql` `application/sql`, `rb` `application/x-ruby`, `pl` and `pm`
   `application/x-perl`, `php` `application/x-php`, `fish` `application/x-fishscript`, `nu`
   `application/x-nuscript`, `ps1` `application/x-powershell`, `bat` and `cmd`
   `application/x-bat`, `m4` `application/x-m4`, `desktop` `application/x-desktop`, `cts`
   `application/typescript`, `mts` `video/mp2t`, `tsx` `application/x-tiled-tsx`, `dart`
   `application/vnd.dart`, `srt` `application/x-subrip`, and `ts` has three entries, one of them
   `video/mp2t`. What macOS answers for these extensions was not checked.
7. **Content sniffers run on document loads of any scheme.** A document load carries
   `LOAD_CALL_CONTENT_SNIFFERS` (`engine/docshell/base/nsDocShellLoadState.cpp:1455`). With that
   flag, `nsBaseChannel::OnStartRequest` hands the first bytes to every component in the
   `net-content-sniffers` category, and a sniffer that returns a type replaces the channel's
   type, known or not (`nsBaseChannel.cpp:799-807, 836-838`; `engine/netwerk/base/nsNetUtil.cpp:
2869-2932`, where the first sniffer to answer wins). Firefox's JSON viewer is such a sniffer
   written in JavaScript, and it is how a local `.json` file opens in the viewer
   (`engine/devtools/client/jsonview/Sniffer.sys.mjs:48-98`, registered in
   `engine/devtools/client/jsonview/components.conf:8-17`). Vimma already registers components
   at run time without a patch (`src/browser/base/content/vimma/start/StartPage.sys.mts:159-164`).
8. **The same lookup types uploaded files.** A `File` made from a path takes its `type` from
   `GetTypeFromFile` (`engine/dom/file/FileBlobImpl.cpp:234`), so anything that changes the
   extension lookup itself also changes what a web page is told about a picked file.
9. **Agents cannot open local files.** `agent-open` loads only `http` and `https`
   (`docs/security/12-agents-mcp.md`, M6).

## Design

1. **A list of extensions in `config.toml`, not MIME types.** The setting names extensions,
   because the extension is the only thing a local file has: Firefox derives the type from it
   (Research 1), and the type the desktop invents differs between systems (Research 5 and 6), so
   a user cannot know which MIME type to list. Rejected: a list of MIME types, because the same
   `.toml` would need a different entry on each desktop.
2. **`file://` only.** The list is consulted for a `file:` address and nothing else, because on
   the web the type is the server's statement about its own content and a browser that
   overrides it by the address's ending turns downloads into pages and breaks sites that serve
   data at such addresses. Behaviours 4 and 5 make that testable, and behaviour 5 is the reason
   the mechanism may not simply change the extension lookup (Research 8).
3. **The only type ever assigned is `text/plain`.** The feature never gives a file an active
   type, because a `text/plain` document runs no script and loads nothing, so a file from an
   untrusted source that carries a listed extension is no more dangerous shown than saved.
   Rejected: a map from extension to any type, because it could make a local file render as HTML
   through a config line, for no need anyone has stated.
4. **Top-level loads only.** A listed file opens as text when it is the tab's document, not when
   a local page embeds it in a frame or requests it from script, so that the feature reaches
   nothing but what the user opened. Firefox's JSON viewer draws the same line
   (`Sniffer.sys.mjs:61-66`).
5. **On by default, with a list of common formats.** The default list (behaviour 8) holds the
   text formats that the desktop database types as something Firefox does not show (Research 6),
   plus `ini`, `conf`, `cfg`, `env`, `lock`, `jsonc` and `jsx`, which have no entry in the
   checked version but may have one elsewhere. It is on by default because a text file that
   offers to save itself is a surprise with no upside, and a user should not need to find a
   setting to read their own `config.toml`. Left out on purpose: formats Firefox already shows
   (Research 4), `xml` and `svg`, which Firefox renders, and certificate and key files (`pem`,
   `crt`), whose types Firefox handles itself.
6. **A list in the file replaces the default.** The user's list is the whole list, so that an
   entry can be removed as well as added and so that an empty list is the off switch; this is
   how Vimma's other list keys behave. Rejected: merging with the default, because removing one
   default entry would then need a second key.
7. **No restart.** A changed list applies to the next load, because the list is looked up at
   each load and has no state to migrate, so nothing is gained by waiting for a restart.

How the list reaches Firefox's type decision is open question 1. Its recommended answer is a
content sniffer in the parent process: a small component in `net-content-sniffers` that returns
`text/plain` for a top-level document load of a `file:` address with a listed extension, and an
empty answer, at once, for everything else.

## Security and privacy

The feature changes how a local file is typed, and with the recommended mechanism it adds
parent-process code that Firefox calls on every document load, web pages included, with the
first bytes of the response. `docs/security/` has no page for local file loads today; the
nearest are `04-opening-urls-from-untrusted-text.md` (what may open a `file:` address) and
`09-privacy-defaults.md`. The implementation therefore adds rules to `docs/security/` and gets
the separate security review before it merges. The rules it must state and test:

- The component answers only for a `file:` scheme, a top-level document load and a listed
  extension; for anything else it returns the empty answer without reading the bytes.
- Its only non-empty answer is `text/plain` (decision 3).
- It never throws into the load: an exception leaves the type as Firefox set it.
- It does not log, store or send the address or the bytes.
- A page cannot change the list: it is read from `config.toml` alone, and no control-socket or
  agent command writes it (`docs/security/08-config-toml.md`).

What stays as it is: which addresses may open a `file:` URL, the agent workspace (agents cannot
open local files, Research 9), and the content process a local file runs in. A `text/plain`
document of a local file has the reach every `.txt` file has today.

## Tests

Written first and seen to fail.

- vitest (`packages/vimma-core/test/`):
  - `the text extension list defaults to the documented formats`
  - `a list in the file replaces the default, and an empty list is valid`
  - `an entry with a dot, a slash or over 20 characters is a config error naming it`
  - `entries are lower-cased`
  - `the extension of a file name is the text after its last dot, without regard to case`
  - `a name without a dot or ending in a dot has no extension`
- mochitest (`tests/browser/browser_vimma_local_text_files.ts`), with temporary files:
  - `a .toml file opens as a text/plain document at its file:// address` (behaviours 1 and 9)
  - `a .mts file opens as text, not as media`
  - `an upper-case extension matches`
  - `a .txt, .html and .json file open as they do without the list` (behaviour 3)
  - `an extension that is not listed is still offered for saving`
  - `an http page whose address ends in .toml with type application/toml is not shown as text`
    (behaviour 4, with an `.sjs` handler)
  - `an http page with no Content-Type whose address ends in .toml is typed as before`
  - `a .toml file picked in a file input reports its former type to the page` (behaviour 5)
  - `a listed file in a frame of a local page is not retyped` (decision 4)
  - `an empty list turns the feature off, and a reloaded list applies to the next load`
    (behaviour 6)
- e2e (`tests/e2e/`): `local-text-file`, which opens a fixture `.toml` by `:open`, finds a word
  with `/` and yanks a line in copy mode.

## Docs and changelog

- `docs/guide.md`: a short section on reading local files (what opens as text, the key, how to
  add an extension, `view-source:` for a file of any other kind), and a line in "Features at a
  glance".
- `docs/config.md` and `defaults.toml`, regenerated by `npm run gen-docs`.
- `docs/security/`: the rules listed above.
- Changelog, from the commit subject: `feat(files): local TOML, YAML and other text files open
as text`.

## Delivery

1. The config key, the mechanism, its tests, the guide section and the security rules, in one
   pull request with the `security` label. It starts with the mochitest that proves or refutes
   Research 7 in a build; if it is refuted, open question 1 is reopened before any more code.
2. The command of open question 2, if its answer is yes: a small pull request of its own.

Neither delivery changes a default key. No feature flag: delivery 1 is complete on its own.

## Open questions

1. **The mechanism.** How does the list reach Firefox's decision?
   - (a) A content sniffer in the parent process (Research 7). No upstream patch; the same code
     on Linux and macOS; confined to `file:` document loads by its own check, so uploads keep
     their type (behaviour 5); it sees the first bytes, which question 3 needs. Cost: it is
     called on every document load, so its early return must be cheap, and it is new
     parent-process code that needs the security review. Read in the source, not yet run.
   - (b) A generated mime.types file, named by `helpers.private_mime_types_file` (Research 3).
     No patch and no code on the load path. Linux only: macOS would stay as it is. The pref
     takes one file, so the generated file must copy the user's own `~/.mime.types` into itself
     and goes stale when that file changes. It changes the extension lookup itself, so a picked
     `.toml` is reported to web pages as `text/plain` (Research 8), which breaks behaviour 5,
     and it cannot look at the bytes.
   - (c) Reload the address under `view-source:` when a listed local file is opened. No patch,
     both platforms. The address changes, the page is the source viewer rather than a text
     page, and the reload must win a race against Firefox's save prompt.
   - (d) An upstream patch: more rows in Firefox's built-in table (`defaultMimeEntries`), or a
     hook in `nsFileChannel`. The table is asked first, so it works on both platforms, but its
     rows are fixed at build time, so the list could not be a setting, it has the upload side
     effect of (b), and the patch needs a line in ADR-003's register and care at every Firefox
     bump.
   - Recommendation: (a), because it is the only option that meets every behaviour on both
     platforms without a patch. If delivery 1's first test refutes it, (b) on Linux with
     behaviour 5 dropped, and macOS left to a later change.
2. **Any file as text.** Should there be a way to open a file of any extension as text?
   - (a) No new feature: the guide documents `view-source:file:///…`.
   - (b) A `:` command that opens a local path under `view-source:` (the name, for example
     `:viewsource <path>`, is settled with the answer), with path completion. No default key.
   - (c) A wildcard entry (`"*"`) in the list, so every local file shows as text.
   - Recommendation: (b), in delivery 2. A command is a deliberate act for one file, where (c)
     would turn every archive and image opened from a folder listing into a page of bytes, and
     (a) leaves the user typing a prefix the browser could type for them.
3. **A large or binary file with a listed extension.** `.ts` is also a video container and
   `.lock` can be anything.
   - (a) No check: a listed extension always shows as text, as `.txt` does today whatever it
     holds.
   - (b) Decline when the first bytes hold a NUL byte, so the file falls back to what Firefox
     would have done (usually the save prompt). Possible with mechanism (a) only.
   - (c) As (b), plus a size limit above which the file is offered for saving.
   - Recommendation: (b), with no size limit. The byte check is nearly free where the bytes
     are already at hand, and it keeps a video named `.ts` out of a text page. A size limit
     would be an arbitrary number that Firefox does not apply to `.txt` or `.log` files, and a
     user who opens a large log expects to see it.
4. **The key's name and table.**
   - (a) `[files] text_extensions = ["toml", …]`: a new table for how local files open.
   - (b) `[files] text = […]`: shorter; says less about what the list holds.
   - (c) `[firefox] text_extensions`: no new table, but `[firefox]` is about Firefox's own
     shortcuts today.
   - Recommendation: (a). The name states what an entry is, and a `[files]` table leaves room
     for later keys about local files without stretching a table meant for something else.

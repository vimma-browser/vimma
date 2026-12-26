## 22. The `:bug` report (`ui/report.ts`)

`:bug` (or **Copy redacted report** on `about:vimma`) copies a plain-text report of Vimma's state
to the clipboard, made to be pasted into a public GitHub issue. These rules keep addresses and
your home directory out of it; what they cannot keep out is under Limits. `:bug` also opens the
bug report form on GitHub with the version, the install type and the distribution filled in
(BG9). Spec: [m5-about-vimma](../specs/m5-about-vimma.md).

**Reach:** only you, with `:bug`, `:about`, the page's button or a key you bind to them: no web
page, agent command or `vimma_keys` step runs one. The report goes to the clipboard and nowhere
else. Paths in it come from your config, your theme and Firefox's
errors.

- BG1. The report **never** contains a URL: every `scheme://…` (web pages, `file:///`,
  extensions) becomes `<url>`, and page titles **never** enter it.
  [`drops URLs, whatever the scheme`](../../packages/vimma-core/test/report.test.ts),
  [`bug_opens_the_form_and_copies_the_redacted_report`](../../tests/browser/browser_vimma_issue_forms.ts),
  [`the_bug_fragment_copies_a_redacted_report`](../../tests/browser/browser_vimma_about.ts)
- BG2. Every path under `$HOME` **must** start with `~`, with the home matched as a whole name:
  what follows it in the report is the end or a character that ends a name. Those are
  whitespace, `/`, `\`, the ASCII punctuation around a path in the report or an error message
  (`:` `;` `,` `"` `'` `` ` `` `<` `>`), any opening, closing or quotation punctuation (`(` `)`
  `[` `]` `{` `}` `“` `”` `‘` `’` `«` `»` `「` `」` …), and past ASCII: any dash or other
  punctuation (Unicode `Pd` and `Po`: `—` `–` `…` `·` `•` `。` `、` `，` `：` `‼` `¿` …),
  the arrow blocks U+2190–U+21FF, U+27F0–U+27FF and U+2900–U+297F (`→` `↔`, emoji among them),
  the bullets `∙` `○` `●` `◦`, the soft hyphen U+00AD and the zero-width space U+200B. A run of
  `.`, `!` and `?` also ends a name when the end or one of those characters follows it
  (`/home/alice... done`, `(see /home/alice.)`, `"/home/alice?"`).
  [`turns paths under $HOME into ~`](../../packages/vimma-core/test/report.test.ts),
  [`ends a home at whitespace, a path separator or the punctuation that delimits a path`](../../packages/vimma-core/test/report.test.ts),
  [`a home that ends in punctuation is whole before a slash, a space or the end`](../../packages/vimma-core/test/report.test.ts),
  [`redacts a home the cut leaves right before its …`](../../packages/vimma-core/test/report.test.ts)
- BG3. The home **must** match whatever Unicode normal form the home and the path are written
  in (an NFD `$HOME` is common on macOS), and the rest of the report keeps its own characters.
  [`matches a home and a path in different Unicode normal forms (#1173)`](../../packages/vimma-core/test/report.test.ts),
  [`redactReport redacts exactly what the brute-force rule does`](../../packages/vimma-core/test/fuzz/strings.fuzz.test.ts)
- BG4. A path that only begins with the home's text, such as another user's home
  (`/home/alicebob`, `/home/alice+b`, `/home/josé` for a home of `/home/jos`), is **never**
  partly redacted when the next character continues a name: every character BG2 does not list.
  That is letters in any script, marks, digits, emoji, joiners, variation selectors, connector
  punctuation, symbols (`©` `°` `€` `×` …), format characters other than U+00AD and U+200B, and
  ASCII `-` `_` `+` `~` `@` `#` `=` `|` `*` `&` `%` `$` `^`.
  [`leaves other paths and look-alike prefixes alone`](../../packages/vimma-core/test/report.test.ts),
  [`reads letters past ASCII as part of a name`](../../packages/vimma-core/test/report.test.ts),
  [`reads +, emoji, joiners and connector punctuation as part of a name (#1173)`](../../packages/vimma-core/test/report.test.ts)
- BG5. Redaction **must** run in linear time, whatever the home and the report (CodeQL
  `js/polynomial-redos`): a scan, not a regular expression built from `$HOME`.
  [`strips a home's trailing slashes in linear time (CodeQL js/polynomial-redos)`](../../packages/vimma-core/test/report.test.ts),
  [`redacts a 500 KB report in linear time, in either normal form`](../../packages/vimma-core/test/report.test.ts),
  [`stays linear on near misses and on one long run of non-ASCII text`](../../packages/vimma-core/test/report.test.ts),
  [`each runs in bounded time on long runs of one character`](../../packages/vimma-core/test/fuzz/strings.fuzz.test.ts)
- BG6. The control socket's token **never** appears in `about:vimma` or the report.
  [`the_control_token_never_appears`](../../tests/browser/browser_vimma_about.ts)
- BG7. The agent APIs appear in `about:vimma` and the report as counts only: services kept,
  tried and off, files with an error and services paused
  ([agent-apis](../specs/agent-apis.md) behaviour 67, decision 58). Neither **ever** holds a
  service's name, purpose, `base` or `spec` address, file path or the text of a file's error,
  because the services set up say which ones a person uses and a parser's message can carry the
  file's own text; the report's line is the page's, with nothing to strip.
  [`the counts of about:vimma's APIs section`](../../packages/vimma-core/test/api-list.test.ts),
  [`the_apis_section_counts_services_and_names_none`](../../tests/browser/browser_vimma_about.ts),
  [`the_report_holds_no_service_name_purpose_or_address`](../../tests/browser/browser_vimma_about.ts)
- BG8. A file config.toml imports appears in the report by its name alone, in its list of files
  and in each error or warning located in it, never by its folder
  ([config-imports](../specs/config-imports.md) behaviour 26), because BG2 redacts only paths
  under the home and an import may live elsewhere (`/work/<employer>/vimma.toml`). An error
  about an `import` line still shows the path as the user wrote it there.
  [`about_vimma_lists_the_files_in_order`](../../tests/browser/browser_vimma_config_imports.ts)
- BG9. The address `:bug` opens reaches GitHub when the page loads, before you submit anything, so
  it **must** hold only the form's name, the Vimma version, the Firefox version, the build ID, the
  install type where the form lists it and, on Linux, the distribution's name (`PRETTY_NAME` of
  `os-release`, one line of at most 80 characters, encoded as one value). It **never** holds the
  report, a page's address or title, or anything from `config.toml` or the profile. The address of
  `:feature` holds only the form's name. Neither form **ever** opens in the agent workspace, whose
  tabs an agent reads and fills in: from there the command first goes back to the workspace shown
  before.
  [`opens the bug form with the version, the install type and the system`](../../packages/vimma-core/test/report.test.ts),
  [`leaves out the system of a Flatpak, which sees its runtime's, and an odd one`](../../packages/vimma-core/test/report.test.ts),
  [`bug_opens_the_form_and_copies_the_redacted_report`](../../tests/browser/browser_vimma_issue_forms.ts),
  [`from_the_agent_workspace_the_forms_open_where_the_user_came_from`](../../tests/browser/browser_vimma_issue_forms.ts)

**Limits.** Read the report before you paste it. Redaction knows only `$HOME` and URLs:

- Your user name elsewhere stays: in a path outside your home (`/run/media/alice/…`,
  `/tmp/alice-…`), in a workspace name, or in a home reached another way (a symlinked `/home`
  shown as `/var/home/alice`, or different letter case on a case-insensitive disk).
- The home's text is redacted wherever it is followed by one of BG2's characters, not only at
  the start of a path: `/srv/home/alice/x` with a home of `/home/alice` becomes `/srv~/x`, and a
  sibling named `/home/alice,old` becomes `~,old`.
- A name that ends in `.`, `!` or `?` before a space, the end or another of BG2's characters is
  read as a sentence's end (`/home/alice.` is the home).
- Everything else continues a name (BG4), so the home is not found in `HOME=/home/alice|x`,
  `/home/alice!x` or `/home/alice©`, and those stay as written. The other side of the trade:
  names that hold one of BG2's characters past ASCII (a Catalan `·`, a Hebrew `׳`, a Tibetan
  `་`, a dash) are cut there, so a sibling such as `/home/alice—old` becomes `~—old`.
- An error longer than 200 characters is cut with `…`. When the cut falls inside the home, what
  is left of it is no longer the home and stays: `/home/ali…` keeps the start of your user name.

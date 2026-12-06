# Spec: hint-text-filter

Status: accepted (Delivery 1, the core, implemented) · Area: core (`packages/vimma-core/src/page/hints.mjs`,
`packages/vimma-core/src/config/config.mjs`, `packages/vimma-core/src/config/defaults.mjs`,
`packages/vimma-core/src/keys/keymap.mjs`, `packages/vimma-core/src/ui/statusbar.mjs`), actors
(`actors/hint-collect.mjs`, `actors/VimmaChild.sys.mjs`, `actors/VimmaActors.sys.mjs`), chrome
(`host/VimmaHost.sys.mjs`, `host/key-log.mjs`, `ui/hint-overlay.mjs`,
`config/ConfigHost.sys.mjs`) · Upstream patches: none · ADR: none. Builds on
[m1-hints](m1-hints.md), [m1-core-logic](m1-core-logic.md) § Hints and
[follow-link-switch](follow-link-switch.md).

Issue: [#1652](https://github.com/vimma-browser/vimma/issues/1652)

## Summary

An opt-in way to type in link hints: with `hint_filter = "text"` under `[modal]` in `config.toml`,
`f` and the other hint keys draw numbers instead of letter labels, the letters typed filter the
targets by their text, and a number picks one of those left. When one target is left it is
followed at once. The user types part of the word they are already reading instead of reading a
label first, which is how hints work in Vimperator, Tridactyl and qutebrowser for the people who
prefer it. The default stays the letter labels, and no default key changes.

## Problem

Link hints have one way to pick a target: read its label, then type it
(`packages/vimma-core/src/page/hints.mjs`, `hintKey`: a key narrows the labels by prefix, and
nothing reads a target's text). On a page with many targets the labels are two letters each, and
the eyes go from the link to its label and back to the keyboard.

- A documentation page with 60 links: the reader is looking for "Release notes" and knows the
  words, but has to find the label `KD` beside it first.
- A user who comes from Vimperator, Tridactyl (`hintfiltermode`) or qutebrowser (`hints.mode =
number`) has typed link text for years and finds no such setting.
- `hint_chars = "1234567890"` is valid today (`hintLabels` takes any two or more distinct
  characters without upper case), so numbers as labels already work. What is missing is the
  filter: with digits as labels the letters do nothing.

## Behaviour

"Target" is anything a hint key labels: a link, button or field for `f`, a link for `gF`, a text
block for `F` (element focus), a hover target for `gh`. Decision 6 defines a target's "text".
Requirements in bold are tested (Tests).

1. **The setting.** `[modal] hint_filter` takes `"label"` (the default) or `"text"`. Any other
   string **must** be the config error `modal.hint_filter: must be "label" or "text"`, with a
   suggestion for a near miss such as `"txt"`, and a value that is not a string **must** be a
   type error. As with every config error, the file is then not applied and the config in force
   stays (decision 16). With `"label"`, or without the key, hints **must** behave exactly as
   before this spec. A change to the key applies to the next hint session, as `hint_chars`
   does.

   ```toml
   [modal]
   hint_filter = "text"   # letters filter hints by text, numbers pick; "label" types labels
   ```

2. **Which keys.** With `"text"`, every page hint action uses numbers and the filter:
   `hint.follow` (`f`), `hint.follow_new_tab` (`gF`), `hint.follow_new_tab_fg`, `hint.element`
   (`F`), `hint.hover` (`gh`), and `hint.show_target` and `hint.copy_target` in the PDF viewer.
   The tab line's `gb` (`tabline.hint`) and an agent's `f<label>` **must** keep their letter
   labels (decisions 2 and 3).
3. **Numbers.** Each target on screen gets a number made of the digits `1 2 3 4 5 6 7 8 9 0`, in
   reading order, as the letter labels are placed today. Up to ten targets get one digit each
   (`1` to `9`, then `0`). With more, the first ones keep one digit and the rest get two or
   more, so that no number is the start of another (`1` … `8`, then `91` … `90`, `01` … for 25
   targets): a number is complete at its last digit, with no `Enter` and no wait
   (decision 5).
4. **Letters filter.** A key that types one character other than a digit, and `space`, is added
   to the filter. A target stays when its text contains the filter, compared without regard to
   case, accents or runs of white space (decision 7). The targets that do not match lose their
   hint, and those left **must** be numbered again from `1` in reading order, so that after a
   few letters the numbers are one digit.
5. **One match is followed.** When a filter key leaves exactly one target, that target **must**
   be picked at once, as if its number had been typed. Only a filter key does this: a session
   that starts with one target, and a page that changes under the hints, wait for a key.
6. **A key that matches nothing is ignored.** A filter key that would leave no target **must
   not** change the filter, as a label key that matches no label is ignored today, so a typing
   mistake does not empty the page of hints.
7. **Digits pick.** A digit narrows the numbers on screen by prefix, as a label key does today;
   the number typed so far is underlined in each hint. The digit that completes a number picks
   its target. A digit that starts no number on screen is ignored.
8. **Letters after digits.** A filter key typed after digits **must** drop those digits before
   it is added, because the filter numbers the targets again and the digits named the old
   numbers.
9. **`Enter`.** `Enter` picks the first hint on screen: the lowest number, or the first number
   that starts with the digits typed. In label typing `Enter` stays ignored.
10. **`Backspace` and `Esc`.** `Backspace` removes the last digit, or the last filter character
    when no digit is typed, and is ignored when both are empty. `Esc` leaves hint mode at once,
    whatever was typed.
11. **What a pick does** does not change: `f` follows, presses or focuses, `gF` opens in a
    background tab, `F` focuses the text block, `gh` hovers. Case never matters in the filter,
    so `gF` **must** always open in the background with text filtering; the bindable
    `hint.follow_new_tab_fg` switches to the new tab (decision 9).
12. **Keys typed past an automatic follow.** After behaviour 5 picks a target, the keys that
    continue the word **must not** act in normal mode on the page, or be typed into the field
    the pick focused (decision 10).
13. **The status bar** shows the filter and how many targets it leaves while a filter is typed
    (decision 11).

### Key by key

`filter` and `digits` are the two strings of a session; `shown` is the list of targets whose
text contains `filter`, numbered again each time `filter` changes.

| Key                                               | Condition                             | Effect                                                      |
| ------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------- |
| A chord with `ctrl`, `alt` or `meta`              |                                       | Ignored by hints, as today                                  |
| `Esc`                                             |                                       | Leave hint mode                                             |
| `Backspace`                                       | `digits` not empty                    | Remove the last digit                                       |
| `Backspace`                                       | `digits` empty, `filter` not empty    | Remove the last filter character; number `shown` again      |
| `Backspace`                                       | both empty                            | Ignored                                                     |
| `Enter`                                           |                                       | Pick the first of `shown` whose number starts with `digits` |
| A digit                                           | some number starts with `digits` + it | Add it; pick when it completes a number                     |
| A digit                                           | no number starts with `digits` + it   | Ignored                                                     |
| One other character, or `space`                   | no target contains `filter` + it      | Ignored                                                     |
| One other character, or `space`                   | exactly one target contains it        | Add it, clear `digits`, pick that target                    |
| One other character, or `space`                   | several targets contain it            | Add it, clear `digits`, number `shown` again                |
| Any other key (`Tab`, an arrow, a function key)   |                                       | Ignored                                                     |
| A filter key when `filter` is 64 characters long  |                                       | Ignored                                                     |
| `space` when `filter` is empty or ends in a space |                                       | Ignored: text is compared with single spaces                |

### How it looks

The hints are the labels of today with digits in them: the same box, font, size and place (the
top left of each target), drawn in chrome over the page with the theme's `--vimma-hint-bg` and
`--vimma-hint-fg` (`themes/shared/vimma/hints.css`). No colour token and no style rule is added,
so the numbers follow the Omarchy theme and the stock themes as the letters do; the rules that
set the letters' case (`text-transform`, `data-case`) have no effect on digits. The page's own
text is not marked, because Vimma draws nothing inside a page (m1-hints, "Rendering in
chrome").

A documentation page after `f`, with `hint_filter = "text"`:

```text
 [1]Guide   [2]Download   [3]Settings                       [4][ search the docs      ]

 [5]Getting started
 [6]Settings reference
 [7]Keys and modes
 [8]Release notes
 [9]Report a problem

 HINT                                                              docs.example · 1/4
```

After `s` `e` `t`, two targets contain "set" ("Settings" and "Settings reference"; "Getting
started" and the search field's placeholder do not), and they are numbered again:

```text
            [1]Settings

 [2]Settings reference

 HINT  "set" · 2 of 9                                              docs.example · 1/4
```

`2` follows "Settings reference". Typing `r` instead is ignored, since no target contains
"setr". Typing on, `t` `i` `n` `g` `s` keeps both, and a `space` after them leaves only "Settings
reference" and follows it.

From the first picture, `r` `e` `l` leaves only "Release notes" (`r` leaves five targets, `re`
three, `rel` one), and the link is followed on the `l`:

```text
 HINT  "re" · 3 of 9             then `l`:            NORMAL
```

A search results page where every result ends in the same link text: `f`, then `m` `o` `r` `e`
leaves the "Read more" links, numbered `1` to `7`; a digit follows one.

With more than ten targets and no filter, the first numbers have one digit and the later ones
two, and the digit typed is underlined as a typed label letter is today:

```text
 [1]Home [2]News [3]Sport ... [8]Weather [91]Travel [92]Food ... [01]Contact
```

`gF` with a filter shows its outcome after the count, as it does today after the label:

```text
 HINT  "set" · 2 of 9 · 1 background
```

## Research

- **Vimma today.** `hintKey` (`packages/vimma-core/src/page/hints.mjs`) accepts only keys that
  are in `hint_chars`, narrows by label prefix and ignores a key that matches no label.
  `hintLabels` builds prefix-free labels over any charset of two or more distinct characters
  without upper case, digits included. A collection reply carries a target's `text` only for an
  agent's link list (`parseHintReply`, option `texts`; `actors/hint-collect.mjs`, `linkText`:
  the rendered text, else `aria-label`, `title`, or the `alt` of an image inside, at most
  `HINT_REPLY_MAX_TEXT` = 512 code units). The user's own hint sessions collect no text. The
  status bar has a `hint` segment for `gF` only (`packages/vimma-core/src/ui/statusbar.mjs`,
  `hintSegmentText`). The agent's `f<label>` reads labels over the default characters whatever
  `hint_chars` is (follow-link-switch decision 7).
- **Vimma today, around a hint session.**
  - A key in hint mode is first looked up in the dispatcher's `hint` table (`[modal.hint]`,
    which binds only `<Esc>` to `hint.cancel` by default), and a key bound nowhere goes to
    `hintKey` (`host/VimmaHost.sys.mjs`, `_dispatch`). Digits are not a count in hint mode
    (`packages/vimma-core/src/keys/modes.mjs`, `COUNT_MODES`).
  - A status bar segment can be cut at its end, in its middle or as a URL (`statusbar.mjs`,
    `Segment.cut`), not at its start.
  - The keys of `[modal]` that are settings, not modes, are named in `config/config.mjs`
    (`MODAL_KEYS`, `validate`), in `keys/keymap.mjs` (`compileKeymap` reports any other key as
    `unknown mode`) and in `config/defaults.mjs` (the annotated lines that become
    `defaults.toml` and `docs/config.md`). A config file with an error is not applied: the last
    good config stays (`config/ConfigHost.sys.mjs`).
  - The targets of an extension's frame embedded in a page come from the `VimmaFrameHints`
    actor, whose reply holds rectangles and kinds and no text (keyboard-logins decision 9;
    `parseFrameHintsReply`).
  - After a wheel that moved the targets, the hints are collected again and the keys typed while
    they were hidden are dropped, except `Esc`; after a wheel that moved nothing, the same hints
    come back and those keys are replayed (`host/VimmaHost.sys.mjs`, `_wheelCheck`).
  - about:vimma's last keys, which a `:bug` report includes, record each dispatched key by
    name, hint mode's too; a plain key typed in insert mode or on the command line is recorded
    as `·` (`host/key-log.mjs`).
  - The control socket's `state` names its fields one by one: the mode, the dispatcher's
    pending keys, tabs and panes; no status bar segment and nothing of a hint session
    (`ctl/VimmaControl.sys.mjs`, `COMMANDS.state`). Its `send-keys` presses keys through the
    window's own key events (`pressChords`), the path typed keys take.
- **Tridactyl** (`src/lib/config.ts` on its `master` branch, read from the repository).
  `hintfiltermode` is `simple` by default; `vimperator` filters links by their names when the
  user types characters that are not hint characters, and `vimperator-reflow` also updates the
  hint labels after filtering. Its comment recommends setting `hintchars` to digits with it.
  `hintdelay` (default 300 ms) is "the delay in milliseconds in `vimperator` style hint modes
  after selecting a hint before you are returned to normal mode", there to prevent normal-mode
  bindings running when people type more than is needed. `hintautoselect` (default `true`)
  follows a single match without confirmation.
- **qutebrowser** (its settings reference at `qutebrowser.org/doc/help/settings.html`, which
  names no version). `hints.mode` is `letter` by default; `number` uses numeric hints and lets
  the user type letters from the hinted element to filter. `hints.auto_follow` is
  `unique-match` by default (follow when the filter has a unique non-empty match); `never`
  always needs `Enter`. `hints.auto_follow_timeout` (default 0) is the time in milliseconds to
  ignore normal-mode key bindings after a successful auto-follow.
- Both tools therefore ship the automatic follow together with a setting that swallows the keys
  typed after it, which is the hazard behaviour 12 covers.
- Not checked: Vimperator itself (discontinued; its behaviour is known here only through the two
  tools above), and how either tool forms numbers past ten targets.

## Design

1. **One setting, `[modal] hint_filter`, with `"label"` as the default.** The key sits beside
   `hint_chars` and says what typing narrows the hints by, because that is the one thing that
   differs between the two ways. It is not named `hint_mode`, because "hint mode" is already
   the modal mode whose bindings are the `[modal.hint]` table. The default stays `"label"`
   because label typing needs no readable text, works the same on every page and is what the
   guide and the setup page teach. Rejected: turning the filter on whenever `hint_chars` holds
   only digits, because a config that is valid today would change behaviour.
2. **Every page hint action follows the setting; `gb` does not.** One rule for `f`, `gF`, `F`
   and `gh`, because a user who has to remember which key takes letters as text and which as
   labels mistypes both. `tabline.hint` keeps the letters of `hint_chars`, because tabs already
   have a number (`gb` with a count goes to that tab) and a filter by title (tab search), so
   text filtering there adds a third way to do the same. Rejected: separate actions such as
   `hint.follow_text`, which a user would bind to a second key to have both ways on one page,
   because each of the seven hint actions would need a twin, and the keymap, the bindings docs
   and the agent's keymap would grow with them. Not built now: a per-site value
   (`[sites."example.com"] hint_filter`) for sites whose links have little text, because one
   setting is the smallest thing that answers the request and does not close a per-site value
   off; it is added if use shows sites where text filtering gets in the way.
3. **An agent's hints keep letter labels.** The agent's `f<label>` and `vimma_elements` use
   labels over the default characters whatever the user's `hint_chars` is, so that the agent's
   tools mean the same in every profile; `hint_filter` is a preference about the user's typing
   and stays out of them for the same reason.
4. **The digits are fixed: `1234567890`.** In text filtering `hint_chars` is not used for page
   hints (it still sets `gb`'s labels), because any letter in it could not be typed into the
   filter. The digits are in the order of the number row, so the first hints sit under the
   left hand's first keys. No second setting for them, because no layout was found that types
   digits and also wants other pick characters; a layout that needs `Shift` for digits (French
   AZERTY) types them with `Shift`, or filters and presses `Enter` (Limits).
5. **Numbers are prefix-free, built by `hintLabels`.** The numbers are
   `hintLabels(n, "1234567890")` over the targets shown, so that a number is complete at its
   last digit: no timeout decides between `1` and `12`, and the code and tests of today's
   labels carry over. The cost accepted is that the numbers are not a count, and that the
   first hints past the single digits start with `9` or `0`. Rejected: counting numbers (`1`,
   `2`, … `25`), because `1` is then also the start of `12`, so a pick of `1` needs `Enter` or
   a wait of `[modal] timeout_ms` whenever a longer number starts with it; the wait makes
   following a link slower exactly when the right key was typed, and after one or two filter
   letters the numbers are one digit in both schemes.
6. **A target's text is read in the page's process, bounded, and only when the setting is
   `"text"`.** The parent asks for it with a flag of its own in `Vimma:CollectHints`
   (`filterTexts`), apart from the agent's `texts`, because that flag means links only, with up
   to 512 code units each, and changes what the child stores. With the flag, the child sends
   for each target the first of these that is not empty, what is drawn before what is only
   announced, because the user types what they read:
   - its rendered text (`innerText`), unless the element is a field (an `<input>`, a
     `<textarea>`, a `<select>` or an editable region);
   - for a button made of an `<input>` (`button`, `submit`, `reset`), its `value`;
   - for a field, its `placeholder`;
   - for a field, a check box or a radio button, the rendered text of its `<label>` elements
     (`labels`);
   - its `aria-label`, then its `title`, then the `alt` of an image inside it.

   This extends `linkText`, which the agent's link list already uses and which reads a link in
   this order, to the other kinds, because one function then defines "what a target says" for
   both. A hover target (`gh`) is read by the same rule, so `parseHintReply` takes `text` on a
   `hover` target when the flag is set and keeps refusing it otherwise. A text block (`F`), and
   a hover target that is a text block or was found by its listeners, is read with a walk over
   its text nodes that stops once 128 code units are collected, as `hasText` stops at the first
   character (`actors/hint-collect.mjs`), because such an element can hold a whole article or a
   long `<pre>` and only its first words can match. The value of a text field, text area, list box or editable
   region is never sent, because what the user wrote stays in the page's process (the rule of
   `docs/security/` for agents' element lists applies to this list too). The text is cut to 128
   code units (`HINT_FILTER_MAX_TEXT`) after white space is collapsed, because a filter matches
   the first words of a link or paragraph, and 5,000 targets (the reply's cap) then carry at
   most 640,000 code units; the parent checks the bound again in `parseHintReply`. With
   `"label"` no text is collected, so the default costs nothing new. A target in an extension's
   frame carries no text in either setting (decision 17).

7. **The filter is a folded substring.** Both the target's text and the filter are lower-cased,
   decomposed (NFKD) and stripped of combining marks, and runs of white space become one space;
   a target matches when its folded text contains the folded filter. Accents are folded because
   the user can type only what their layout has: `cafe` then finds "Café", and `ä` typed on a
   Nordic layout finds both "ä" and "a", which over-matches harmlessly. A space is part of the
   filter, in place, because "one substring" is a rule the user can predict from the page.
   Rejected: matching each space-separated word anywhere in the text, because the order typed
   then no longer says what will match; and fuzzy matching, because the hints left must be
   explainable by looking at the page.
8. **Filtering numbers the hints again.** After each change to the filter the targets left are
   numbered from `1`, because the point of the filter is that the target wanted ends up with one
   digit, or alone. The cost is that a number read before a letter is typed is void after it;
   behaviour 8 makes that safe (a letter drops the digits typed), and the digits typed always
   name numbers that are on screen at that moment. Rejected: numbers that stay with their
   target while filtering (Tridactyl's `vimperator` without `-reflow`), because the target then
   keeps a two-digit number that the filter was typed to avoid.
9. **`gF` opens in the background; no upper-case switch.** The filter ignores case, and a digit
   has no upper case, so the upper-case last key of follow-link-switch decision 1 has nothing to
   read. This is that spec's decision 10 (a label whose last character has no upper case opens
   in the background) applied to every number, so the status bar shows the background half only
   and `hint.follow_new_tab_fg` is the way to switch. Rejected: `Shift+Enter` to switch, because
   it would be a second rule that holds only in one setting.
10. **The keys that finish the word are swallowed after an automatic follow.** When a filter key
    picks the last target (behaviour 5), the window takes no page or mode key until typing
    pauses: every key without `ctrl`, `alt` or `meta` that arrives within
    `vimma.hints.textFollowGuardMs` (300 ms) of the pick or of the last swallowed key is dropped,
    in normal mode and in insert mode, because the user who types `settings` when `set` was
    enough would otherwise run `t`, `i`, `n`, `g`, `s` as commands on the next page, or type
    them into the field the pick focused. `Esc`, a chord with a modifier (the prefix, `ctrl+b`)
    and a mouse click end the guard at once and act as usual, so the user is never locked out.
    A pick by a digit or `Enter` starts no guard, because that key is the deliberate last one.
    The time is a pref, like `vimma.hints.frameTimeoutMs`, so that tests set it and nobody has
    to learn a config key for it. Keys sent with the control socket's `send-keys` are swallowed
    like typed ones, because they arrive as key events on the same path; an agent's keys take
    another path and are not (decision 3). A swallowed key is dropped before the dispatcher, so
    it is in no key record (decision 18). The cost accepted is that a command typed within
    300 ms of an automatic follow is lost. Rejected: never following from the filter, so that a
    unique match waits for `Enter` or its digit (qutebrowser's `hints.auto_follow = never`),
    because every pick by text then costs one more key, and the one-word follow is what the
    setting is for. Rejected: following with no guard (qutebrowser's default), because the extra
    letters then run as commands on the new page (`x` closes the tab, `d` scrolls).
11. **The status bar's `hint` segment shows the filter.** While the filter is not empty the
    segment reads `"<filter>" · <shown> of <all>`, followed for `gF` by ` · <number> background`
    (today's text for a label without upper case) and for `hint.follow_new_tab_fg` by
    ` · <number> go there`. With an empty filter the segment is what it is today (none for `f`).
    The status bar is where a hint session already reports (`hintSegmentText`), and it is always
    visible; the command line is not used, because it is an input with a mode of its own and
    hint mode must not look like a place where `Enter` runs a command. The quotes make a
    trailing space visible. The segment shows at most the last 24 columns of the filter, with
    `…` in place of what comes before, because the end is where the user is typing;
    `hintSegmentText` makes that cut, since a segment itself cannot be cut at its start
    (Research). The segment keeps its cut at the end, so on a narrow bar the outcome of `gF`
    gives way first, then the count. The filter is set as text, never as markup.
12. **Accessibility.** The hints stay `aria-hidden`, as the labels are (m7-a11y). When a
    session with text filtering starts, the live region says `hint mode: type text to filter, a
number to pick` once, because a screen-reader user cannot see the numbers appear. The
    segment is text in the bar's `role=status` element and is read on demand; the count is not
    announced on every key, because that would speak over the user's typing.
13. **A wheel scroll keeps the filter and drops the digits.** When a wheel moves the targets and
    the hints are collected again (m1-hints, Limits), the filter typed before the wheel is
    applied to the new targets, because it describes text that is likely still wanted, and the
    digits are dropped, because they named numbers that are gone. The keys typed while the
    hints were hidden are dropped except `Esc`, as in label typing, because they were typed at
    hints that could not be seen. If the filter matches one target after that, nothing is
    followed until a key (behaviour 5); if it matches none, the filter is cleared so that hints
    show. A wheel that moves nothing brings the same hints back with the filter and the digits
    and replays the keys typed meanwhile, and the keys typed while a session's first targets
    are being collected are replayed in order, both as in label typing.
14. **The setup page does not offer it.** The setup page's "Hint letters" step keeps choosing
    `hint_chars`, because a first-run page should ask only what most people must decide, and
    this is a preference of people who already know it from another tool; the guide documents
    the key.
15. **No feature pref.** The setting is off by default (`"label"`), and the pull request that
    makes config accept `hint_filter` also reads it in the host and carries the guard of
    decision 10, so `main` never holds half of the feature: before that pull request the key is
    unknown, and after it `"text"` works whole. The core logic lands first and is unused until
    then (Delivery). Rejected: a `vimma.feature.hint_text` pref with the guard in a third pull
    request, because a pref that only hides an opt-in setting between two merges is one more
    thing to remove.
16. **Config names the key in three places, and an error is the file's.** `hint_filter` is added
    to `MODAL_KEYS` and checked in `validate` (`config/config.mjs`), to the keys of `[modal]`
    that `compileKeymap` skips as settings (`keys/keymap.mjs`), and to the annotated `[modal]`
    lines of `config/defaults.mjs`, from which `npm run gen-docs` writes `defaults.toml` and
    `docs/config.md`. The parsed config carries it as `hintFilter`, beside `hintChars`, and
    `ConfigHost` hands it to `VimmaHost.configure`. A wrong value fails the file like any other
    error, and no special case keeps the rest of the file, because a file applied in part is
    harder to reason about than one that names its error.
17. **A target in an extension's frame has no text.** A password manager's list embedded in a
    page is labelled through the `VimmaFrameHints` actor, whose reply holds rectangles and
    kinds only, because the list shows the user's account names (keyboard-logins decision 9).
    With `"text"` these targets get numbers, match only the empty filter and are picked by
    number; in the login key's list (keyboard-logins decision 24), where every target is one of
    them, a letter matches nothing and is ignored (behaviour 6). The actor is not changed,
    because a filter is not worth sending account names to the parent for.
18. **Filter keys are not kept in the last keys.** In a session with text filtering, a key that
    types one character other than a digit, and `space`, is recorded in about:vimma's last keys
    as `·`, as text typed in insert mode is (`host/key-log.mjs`), because the filter is words of
    the page the user is reading and the last keys go into a `:bug` report. Digits, `Enter`,
    `Backspace` and `Esc` are recorded by name, because they say what hint mode did without
    saying what was read. Label typing is recorded as before.
19. **A key bound in `[modal.hint]` runs its binding.** The dispatcher's `hint` table is asked
    before `hintKey`, as in label typing, so a key the user bound there never reaches the
    filter. This stays, because it is how `Esc` leaves hint mode and how a user gives hint mode
    a key of their own; the default table binds `Esc` only, so no letter is taken unless the
    user takes it.

### Limits

- A target with no text of any kind in decision 6 (an icon or image link with no `aria-label`,
  `title` or `alt`; a link in the PDF viewer, which is a rectangle over the page's text; a
  target in an extension's frame, decision 17) matches only the empty filter: it is picked by
  its number before any letter is typed. The first filter key hides its hint, and `Backspace`
  to an empty filter shows it again.
- A name given only by `aria-labelledby` is not read, because resolving it costs a lookup per
  target for a name the user often cannot see; such a target is picked by number.
- A text block, and a hover target found by its listeners, is matched by its first 128 code
  units in document order, text the page hides included. A paragraph is not found by words
  further in, and a block whose start is scrolled off screen is found by its start, not by the
  line its hint sits on.
- Digits in a link's text cannot be filtered on, because digits pick. A row of page numbers
  (`1 2 3 … 9`) is picked by hint number; "2026 report" is found by typing `report`.
- Text that needs an input method (Chinese, Japanese, Korean) cannot be typed in hint mode,
  which takes key presses, not composed text; those pages are used by number.
- On a layout whose digits need `Shift`, numbers are typed with `Shift`.
- The page decides its text: a link's `aria-label` or `title` may differ from what is drawn.
  The hint that stays is still on that link, so the user sees which target a filter left.
- Letters without a lower-case pair in Unicode's default mapping (the Turkish dotless `ı`
  against `I`) match only themselves.

## Security and privacy

- **What crosses.** With `hint_filter = "text"`, each frame's child sends the parent up to 128
  code units of text per target, for the targets on screen, when the user starts a hint
  session. It is page content the parent can already read through other actor messages; it is
  parsed by `parseHintReply` (a string within the bound, or the whole reply is dropped) and
  used only to compare with the filter. It **must not** be drawn in chrome, logged, written to
  disk or exposed on the control socket. A frame's text reaches the parent only, never another
  frame.
- **What does not cross.** The value of a field, text area, list box or editable region is
  never read (decision 6). The filter is matched in the parent, so the keys typed in hint mode
  go to no content process, and the page cannot observe the filter, as it cannot observe label
  keys today.
- **The filter in the status bar** is the user's own typing in hint mode, kept for the session
  only. The control socket's `state` reports no status bar segment and nothing of a hint
  session (Research), so the filter does not reach the socket, and no field is added for it.
- **The last keys** keep no filter key (decision 18), so a `:bug` report does not carry the
  words the user picked a link by.
- **A page cannot trigger a follow.** Only a key press picks a target (behaviour 5, decision
  13), so a page that removes all but one target while hints show gains nothing.
- **Agents** are not affected (decision 3): no new text reaches an agent, and the guard of
  decision 10 applies to the user's keys only.
- The collection change is in a content actor, so the pull request that makes it updates
  `docs/security/13-page-modes.md` and gets the separate review that area requires.

## Tests

Vitest, `packages/vimma-core/test/hints.test.ts` (and `hint-text.test.ts` for the new cases):

- `numbers are prefix-free over 1234567890` (1, 10, 11, 25, 5,000 targets).
- `a filter key keeps the targets whose text contains it and numbers them again`.
- `the filter ignores case, accents and runs of white space`.
- `a filter key that leaves one target selects it`; `a session of one target waits for a key`.
- `a filter key that matches nothing is ignored and leaves the filter as it was`.
- `a digit narrows by prefix and the completing digit selects`.
- `a letter after digits drops the digits`.
- `enter selects the first hint shown, and is ignored in label typing`.
- `backspace removes a digit, then a filter character, then is ignored`.
- `esc cancels with a filter typed`.
- `a target without text matches only the empty filter`.
- `space is ignored at the start of the filter and after a space`; `the filter stops at 64
characters`.
- `follow_new_tab never switches in text filtering`.
- `label typing is unchanged by the new state fields` (the existing cases run with
  `hint_filter = "label"`).
- `parseHintReply` with `filterTexts` takes `text` on every kind, hover targets included, and
  refuses text over 128 code units; without it a hover target with text stays refused and
  other text is dropped, as before.
- `config.test.ts`: `hint_filter` accepts `"label"` and `"text"`, defaults to `"label"`, and
  reports any other string as `must be "label" or "text"` with a suggestion for a near miss,
  and a number as a type error; `config-reference.test.ts` lists the key; `keymap.test.ts`:
  `compileKeymap` takes a `[modal]` table with `hint_filter` and reports no unknown mode.
- `statusbar.test.ts`: the segment for a filter (`"set" · 2 of 9`), with `gF`'s outcome, with
  an empty filter (unchanged), and a filter of 30 columns shown as `…` and its last 23.
- A property test: for any targets and any key sequence, the numbers shown are unique and
  prefix-free, and a select names a target whose text contains the filter.

Mochitest, a new `tests/browser/browser_vimma_hints_text.js` with `file_vimma_hints_text.html`
(links with text, an icon link with `aria-label`, an image link with `alt`, a button, a field
with a placeholder and a value, seven links with the same text, a cross-origin frame):

- `f` draws digits on every target; with `hint_filter = "label"` the same page draws letters.
- Letters hide the targets that do not match and the rest show `1`, `2`, …; a digit follows.
- A filter that leaves one link follows it; the keys typed within the guard reach neither the
  new page nor normal mode, and a key after the pause does.
- A filter that leaves one field focuses it, and the keys typed within the guard are not in
  the field.
- `Esc` and `ctrl+b` end the guard.
- The field's value is not in the collection reply; its placeholder is.
- A link in the cross-origin frame is found by its text and numbered with the top frame's.
- The seven identical links stay, numbered `1` to `7`.
- The page sees none of the keys, and a MutationObserver records nothing.
- An agent's `f` in the same profile still gets letter labels.
- A wheel scroll while a filter is typed keeps the filter and draws new numbers.
- `gb` draws letters with `hint_filter = "text"`.
- about:vimma's last keys show `·` for a filter key and name a digit; in label typing they name
  the label keys as before.
- `ctrl+b` and a key bound in `[modal.hint]` run their bindings with a filter typed.
- In `browser_vimma_extension_frames.js` and `browser_vimma_login_list.js`, with text
  filtering on: the targets of an extension's frame get numbers, no text of the frame reaches
  the parent, a digit presses an entry, and in the login key's list a letter is ignored.
- 2,000 links with text collection on stay within the collection budget that
  `browser_vimma_hints.js` asserts.

e2e, `tests/e2e/scenarios/issue-1652-hint-text-filter.json` and its `-omarchy` pair, on a
`fixture:` page: screenshots of the numbers after `f`, of the filtered hints with the status
bar's segment, and of the page reached by typing a unique filter.

## Docs and changelog

- `docs/guide.md`: a subsection under "Link hints" ("Typing link text instead of labels") with
  the setting, the keys, the automatic follow and the limits; a line in "Features at a glance";
  the `hint_filter` line in the config reference (generated by `npm run gen-docs`).
- `docs/security/13-page-modes.md`: the text in the user's hint collection (Security and
  privacy).
- Changelog, from the commit subject: `feat(hints): type link text to filter hints, numbers to
pick (hint_filter = "text")`.

## Delivery

No default key changes, so the keymap, `docs/bindings.md` and the help snapshot stay as they
are.

1. **Core.** `hints.mjs`: the text-filter state (`filter`, `digits`), the folding, the numbering,
   `hintKey`'s branch and `hintStatus`; `parseHintReply`'s `filterTexts`; the status bar
   segment and the announcement. Pure and unused by the host, with no config key yet, so
   nothing changes for a user. Vitest.
2. **The setting, whole.** The `hint_filter` key (decision 16); text collection in
   `hint-collect.mjs`, and the flag through `VimmaChild` and `VimmaActors`; the host passes
   the setting, draws the numbers again after a filter key, runs the guard
   (`vimma.hints.textFollowGuardMs`) and masks the last keys; the overlay's relabelling; the
   mochitests, the e2e scenario and its baselines; `docs/guide.md`, `docs/config.md` and
   `docs/security/13-page-modes.md`. Security review. The status becomes `implemented`.

## Open questions

None. How numbers past ten are formed is decision 5, what protects the next page after an
automatic follow is decision 10, and one setting for every hint key is decision 2.

# Spec: lean-page-reading

Status: implemented · Area: `src/browser/base/content/vimma/`
(`ctl/agent-commands.mjs`: `agent-read`; `actors/`: a page outline read from the live document);
`packages/vimma-core/src/` (new `agent/page-parts.mjs`: sections, find and paging over extracted
text; `agent/agent-act.mjs`: element lists without `href`; `control/control.mjs`: `agent-read`'s
arguments; `agent/agent-tools-data.mjs`, regenerated); `tools/vimma-ctl` (`src/mcp/`: the
schemas of `vimma_read_page`, `vimma_elements`, `vimma_open`, `vimma_activate` and `vimma_fill`,
argument checks and result text; `INSTRUCTIONS`);
`docs/guide.md`, `docs/security/12-agents-mcp.md` · Upstream patches: none · ADR: none

Issue: [#1661](https://github.com/vimma-browser/vimma/issues/1661)

Builds on [vimma-mcp](vimma-mcp.md) (the tools and the agent gate), [mcp-forms](mcp-forms.md)
(element lists), [agent-speed](agent-speed.md) (element lists that leave out lines already sent,
decisions "S1" and so on) and [builtin-agent](builtin-agent.md) (the built-in agent's tool list
and result pruning). Vimma paths are under `src/browser/base/content/vimma/` unless they start
with `packages/`, `tools/`, `tests/` or `docs/`. Measurements were made at commit `480399f2` on
an artifact build of Firefox 161.0.

## Summary

`vimma_read_page` returns the whole text of a page, links written out with their full URLs: on
the real pages measured, 2,500 to 23,000 tokens a call, a fifth to two thirds of it link URLs.
An agent that only needs to find a link, fill a form or check a price pays for all of it, and
every later request carries it again. This spec makes a read return an overview first (the
title, an outline of the page's sections, its forms and fields, and the opening of its text,
without link URLs) and lets the agent ask for a section, the passages that hold some words, or
the next page of text when the overview is not enough.

## Problem

An agent that uses Vimma over MCP, or Vimma's built-in agent, works in a context window that
every request fills again: the system text, the tool definitions and every earlier result.
Page reads are the largest results it gets.

- On the English Wikipedia article "Web browser", `vimma_read_page` returns 51,787 characters,
  16,298 tokens. 59 % of the characters are link URLs, and 25 % are footnote links that read
  `moz-nullprincipal:{…}#cite_ref-17`, which no agent can use (Research, "What dominates").
- The same read as plain text (`format: "text"`) is 4,690 tokens, but the agent has to know to
  ask for it, and it is still the whole page.
- A shopping or form task needs a page's links, buttons and fields. `vimma_open` with
  `elements: true` gives those for what is on screen in 130 to 4,800 tokens, but an agent that
  then needs one fact further down the page has only one tool for it: the whole text.
- A local 27B model on the bench machine's CPU takes about 90 seconds a step
  ([agent-bench.md](../agent-bench.md)), and reading a changed request again costs it about
  120 seconds (`KEEP_RESULTS_LOCAL`, `packages/vimma-core/src/agent/agent-loop.mjs`); a
  32,768-token context, the bench's Ollama setting, holds one 16,000-token read beside the tool
  definitions and the system text, and little else.

There is no way to ask for less than the whole page except `max_chars`, which cuts the text at a
length and loses everything after it.

## Behaviour

1. As an agent, when I call `vimma_read_page` with only a tab, over `vimma-ctl mcp` or as the
   built-in agent, I get the page's overview: its URL, title and language; its outline, each
   section with a number, its heading and its length in characters; its forms, each field of the
   whole page with its type and caption and no label; the number of links, buttons and fields on
   the whole page; and the opening of its main text, at most 1,500 characters or `max_chars` if
   smaller, in which links keep their text and lose their URLs. The overview ends with a line
   saying how to ask for more.
2. As an agent, with `section: "<n>"` I get the text of that section of the outline, up to
   `max_chars`, with the number of the next section.
3. As an agent, with `find: "<words>"` I get the passages of the page's text that hold every
   word, ignoring case, at most 10 passages of at most 400 characters each, each with the number
   of its section.
4. As an agent, with `offset` and `max_chars` I get that range of the page's text, and the
   result says which characters it holds out of how many and the offset of the next range.
5. As an agent, with `links: true` on a section, find or range, links keep their URLs, written
   as today (`[text](url)`); a link within the page is written with the page's URL and its
   fragment, never `moz-nullprincipal:`.
6. As an agent, with `format: "markdown"` or `format: "text"` and none of `section`, `find` or
   `offset`, I get the whole text as today, so a client that asks for a format keeps today's
   result.
7. As an agent, every one of these results is inside the untrusted-content delimiters, under the
   same header as today, and within `[mcp] max_read_chars`.
8. As a script that sends `agent-read` over the control socket with only a tab, I get the whole
   text as today.
9. As an agent, the element lists of `vimma_elements` and `elements: true` give each link without
   its URL, marked when it leaves the page's site; with `hrefs: true` I get the URLs as today.
10. As an agent, with `read: true` on `vimma_open`, `vimma_activate` or `vimma_fill` I get the
    overview of the page the call leaves the tab on, in the same result.
11. As a Vimma user, nothing changes in what an agent may read: a read asks, or runs under a
    grant, exactly as today, whatever part it reads.

## Research

### What the tools return today

Each page was opened in a throwaway profile of the lane's artifact build under its own Xvfb,
and read over `vimma-ctl mcp` (stdio) by a Node script modelled on the agent bench's
(`tools/agent-bench/mcp-client.ts`, `tools/agent-bench/run.ts`), with the session granted. Pages
named `fixture:` are files of `tests/e2e/fixtures/` served from `127.0.0.1`; the
`fixture:sites/` ones are the site suite's recorded copies of real pages. The public pages were
opened read-only, with no login and no form sent except the search in the address.

Each cell is characters / characters ÷ 4 / tokens counted with OpenAI's `o200k_base` encoding (a
byte-pair tokenizer run offline from its published rank file). Other models' tokenizers differ by
some tens of percent; the ratios between columns hold.

| Page                                   | `vimma_open`  | `vimma_open` with `elements: true` | `vimma_read_page` (markdown, the default) | `vimma_read_page` with `format: "text"` | `vimma_elements` with `full: true` | `vimma_elements` again, same site |
| -------------------------------------- | ------------- | ---------------------------------- | ----------------------------------------- | --------------------------------------- | ---------------------------------- | --------------------------------- |
| `fixture:article.html`                 | 129 / 32 / 38 | 751 / 188 / 214                    | 1028 / 257 / 268                          | 949 / 237 / 231                         | 651 / 163 / 184                    | 441 / 110 / 112                   |
| `fixture:long.html`                    | 126 / 32 / 39 | 489 / 122 / 128                    | 308 / 77 / 74                             | 308 / 77 / 74                           | 392 / 98 / 97                      | 392 / 98 / 97                     |
| `fixture:form.html`                    | 126 / 32 / 38 | 974 / 244 / 266                    | 348 / 87 / 85                             | 348 / 87 / 85                           | 877 / 219 / 236                    | 524 / 131 / 144                   |
| `fixture:shop.html`                    | 126 / 32 / 38 | 633 / 158 / 173                    | 445 / 111 / 146                           | 445 / 111 / 146                         | 536 / 134 / 143                    | 446 / 112 / 116                   |
| `fixture:sites/wikipedia.html`         | 137 / 34 / 40 | 9015 / 2254 / 2929                 | 45844 / 11461 / 17086                     | 20815 / 5204 / 5479                     | 8907 / 2227 / 2897                 | 867 / 217 / 309                   |
| `fixture:sites/mdn.html`               | 131 / 33 / 40 | 4968 / 1242 / 1540                 | 37228 / 9307 / 10635                      | 25180 / 6295 / 5303                     | 4866 / 1217 / 1508                 | 636 / 159 / 212                   |
| `fixture:sites/python-docs.html`       | 139 / 35 / 41 | 6402 / 1601 / 1921                 | 77534 / 19384 / 23065                     | 54893 / 13723 / 13189                   | 6292 / 1573 / 1888                 | 766 / 192 / 247                   |
| en.wikipedia.org, "Web browser"        | 135 / 34 / 32 | 7621 / 1905 / 1957                 | 51787 / 12947 / 16298                     | 19469 / 4867 / 4690                     | 7630 / 1908 / 1963                 | 795 / 199 / 261                   |
| developer.mozilla.org, `<a>` reference | 164 / 41 / 40 | 6092 / 1523 / 1593                 | 23735 / 5934 / 5794                       | 14419 / 3605 / 2975                     | 7334 / 1834 / 2096                 | 739 / 185 / 244                   |
| news.ycombinator.com, front page       | 123 / 31 / 33 | 15816 / 3954 / 4805                | 12896 / 3224 / 4008                       | 4045 / 1011 / 1173                      | 15722 / 3931 / 4780                | 1023 / 256 / 430                  |
| github.com, a public repository        | 132 / 33 / 35 | 7041 / 1760 / 1982                 | 9303 / 2326 / 2467                        | 7146 / 1787 / 1810                      | 10299 / 2575 / 3022                | 841 / 210 / 287                   |
| html.duckduckgo.com, a search          | 142 / 36 / 40 | 8323 / 2081 / 3025                 | 7737 / 1934 / 3084                        | 2900 / 725 / 670                        | 8210 / 2053 / 2993                 | 629 / 157 / 187                   |

For scale, the tool definitions `vimma-ctl mcp` lists
(`tools/vimma-ctl/tests/fixtures/mcp/tools-list.json`, 13 tools) are 20,359 characters, 4,923
tokens, which every request carries: about 380 tokens a tool.

### What dominates

- **`vimma_read_page` is the largest result** on every real page: 2,467 to 23,065 tokens, two to
  twelve times the element list of the same page. `vimma_open` without elements is about 35
  tokens, and a second element list of a site already listed is 187 to 430 tokens, because it
  leaves out the lines already sent (agent-speed S4).
- **Link URLs** are 22 % to 66 % of the characters of a markdown read (59 % on Wikipedia, 66 % on
  Hacker News, 62 % on the search results). Writing each link as its text alone gives the token
  counts below; `format: "text"` already does this, but it is not the default.
- **Footnote and in-page links are unusable.** On the real Wikipedia and MDN pages and their
  snapshots, every link to a fragment of the same page is written `moz-nullprincipal:{<uuid>}#…`:
  166 links on the Wikipedia article, 25 % of its characters, and 211 on the Python
  documentation snapshot, 22 %. The cause is in Firefox: when a page is readerable,
  `PageExtractorChild.getText` with `removeBoilerplate` parses Reader View's output with
  `DOMParser` (`engine/toolkit/components/pageextractor/PageExtractorChild.sys.mjs:467-502`,
  Firefox 161.0), a document without the page's base URL, and `DOMExtractor` writes each link
  from the resolved `anchor.href`
  (`engine/toolkit/components/pageextractor/DOMExtractor.sys.mjs:629-637`), which for `#frag`
  resolves against the null principal's URL.
- **The read has no outline.** The extractor writes links as markdown but not headings: a
  heading comes out as a line of plain text ("History", "Features" on the Wikipedia article), so
  an agent cannot tell sections from paragraphs, and Vimma has nothing to cut sections at
  without reading the headings itself.
- **In element lists, `href` is 39 % to 51 % of the characters.** An agent follows a link by its
  label (`vimma_keys` with `f` and the label, or `vimma_activate`), so the URL is information
  for deciding, not for acting.
- **A page-wide link list would cost more than the text.** The recorded Wikipedia page has 1,096
  links, the Python documentation page 489, the Rust standard library page 3,653 (counted from the
  snapshots' `<a href>`). At about 35 tokens a line in today's element lists (2,897 tokens for 81
  lines on the Wikipedia snapshot, 4,780 for 133 on Hacker News), a list of every link exceeds the
  page's whole text, so "links first" can only mean the links on screen, the links of one section,
  or the links near some words.

Token counts after removing parts of the same results (o200k_base tokens):

| Page                                   | Read, markdown | Same-site links relative, in-page links as `#frag` | Links as their text only | Element list | `href` relative for the same site | Element list without `href` |
| -------------------------------------- | -------------- | -------------------------------------------------- | ------------------------ | ------------ | --------------------------------- | --------------------------- |
| `fixture:sites/wikipedia.html`         | 17086          | 9358                                               | 5616                     | 2897         | 2083                              | 1372                        |
| `fixture:sites/mdn.html`               | 10635          | 7271                                               | 5507                     | 1508         | 1123                              | 808                         |
| `fixture:sites/python-docs.html`       | 23065          | 15991                                              | 13345                    | 1888         | 1404                              | 906                         |
| en.wikipedia.org, "Web browser"        | 16298          | 10920                                              | 5011                     | 1963         | 1727                              | 1142                        |
| developer.mozilla.org, `<a>` reference | 5794           | 4708                                               | 2978                     | 2096         | 1943                              | 1172                        |
| news.ycombinator.com, front page       | 4008           | 3059                                               | 1176                     | 4780         | 3964                              | 2285                        |
| github.com, a public repository        | 2467           | 2314                                               | 1804                     | 3022         | 2780                              | 1639                        |
| html.duckduckgo.com, a search          | 3084           | 3077                                               | 670                      | 2993         | 2972                              | 1300                        |

The snapshots' links point at the live sites, not at `127.0.0.1`, so "relative" saves little on
them; on the live pages it is the saving of the origin alone.

### Outline size

Counted from the recorded pages (`tests/e2e/fixtures/sites/`), `<h1>` to `<h3>` written as
`## Heading` lines: Wikipedia 20 headings, 300 characters; Python documentation 28, 708; MDN 42,
1,328; Rust standard library 111, 6,379. An outline is cheap on articles and needs a cap on
reference pages.

### Vimma today

- `agent-read` (`ctl/agent-commands.mjs:677`) asks or checks the grant, then calls Firefox's
  `PageExtractor` actor with `removeBoilerplate: true`, `useSimpleText` for `format: "text"`, and
  `sufficientLength` set to the cap: the smallest of `max_chars`, `[mcp] max_read_chars`
  (200,000 by default, `DEFAULT_MAX_READ`, `:136`) and `MAX_READ_CHARS` (500,000,
  `packages/vimma-core/src/control/control.mjs:133`). It removes user names and passwords from
  link URLs, makes the text well-formed, cuts it at the cap and adds the page's selection (what a
  `vimma_keys` find matched) and language.
- `vimma-ctl` puts the result under the untrusted header and inside the delimiters; the browser
  has already scrubbed look-alike delimiters (`wrapUntrusted`,
  `packages/vimma-core/src/agent/agent.mjs:988`; [security M7](../security/12-agents-mcp.md)).
- The control protocol's validator refuses an unknown field of `agent-read`
  (`packages/vimma-core/src/control/control.mjs:185`, `:664`), so new arguments need a browser
  that knows them.
- The built-in agent's tool list and system text are generated from vimma-ctl's tool fixture and
  `INSTRUCTIONS` (`npm run gen-agent-tools`, `packages/vimma-core/src/agent/agent-tools-data.mjs`),
  and its loop keeps the latest 6 results whole for a hosted provider and 20 for a local one,
  older ones cut to their first line (`KEEP_RESULTS`, `KEEP_RESULTS_LOCAL`,
  `packages/vimma-core/src/agent/agent-loop.mjs`). Pruning bounds a long task; it does not make a
  single read smaller.

## Design

1. **A read without a part returns the overview.** `vimma_read_page` with a tab and none of
   `section`, `find`, `offset` or `format` returns: the header as today (URL, title, language); the
   outline (decision 3); the page's forms, each with its method, its action's host and each field's
   type and caption, with no values, at most 32 fields; the number of links, buttons and fields on
   the whole page; and the opening of the extracted text, at most 1,500 characters or `max_chars` if
   smaller, cut at a sentence or line end, with links as their text alone; then a line naming the
   arguments that give more. Estimated from the measurements (the header about 70 tokens, 1,500
   characters about 400, the outline 75 to 700, the forms and counts about 150), this is under about
   1,300 tokens on the measured pages instead of 2,500 to 23,000, so that the agent reads the rest
   only when the overview is not enough. Field values are left out because `vimma_elements` shows
   them with labels the agent can act on, and a value typed by the user does not belong in a
   summary. The fields are those of the whole page, not only the screen, each with its type and
   caption and no label, because a form below the fold is what an agent most often misses, and
   labels belong to the elements on screen: the agent scrolls or calls `vimma_elements` with a
   `query` to get one. Rejected: the screen's fields with labels, because they repeat
   `vimma_elements`; counts alone, because they do not say which form is there.
2. **More comes from arguments of `vimma_read_page`, not new tools.** `section`, `find`,
   `offset` with `max_chars`, and `links` are optional arguments of the same tool and of
   `agent-read`, because each tool definition costs every request about 380 tokens (Research),
   and one tool keeps one question, one grant check, one cap and one header for every part of a
   page. Rejected: `vimma_outline` and `vimma_find_text` as tools of their own, because they would
   cost more context than they save on short tasks.
3. **The outline is read from the live document by Vimma's actor.** A new child-actor message
   lists the page's `<h1>` to `<h3>` (`<h4>` too when there are fewer than five sections) and its
   landmarks (`main`, `nav`, `search`, `form` with an accessible name), in document order, at
   most 50 entries; each section gets a number and the length of its text. That depth keeps an
   article's subsections, and the cap holds a reference page's outline to about 700 tokens: the
   Rust standard library page has 111 headings to `<h3>`, about 57 characters each (Research,
   "Outline size"). Vimma reads the headings itself because the extractor's output marks none
   (Research), and an upstream change to `DOMExtractor` would add a patch to rebase on every
   Firefox release. Rejected: every heading level, because deep levels crowd out the top ones
   under the cap; `<h1>` and `<h2>` only, because articles lose their subsections; guessing
   headings from short lines of the extracted text, because a price, a button label or a table
   cell is a short line too.
4. **Sections, finds and ranges cut the same extracted text.** The text is the one `agent-read`
   extracts today; a section is the text between its heading's line and the next heading's line
   in that text, found in order by the heading's text as a whole line; a heading not found in it
   (boilerplate that Reader View removed) leaves its section empty, listed with length 0. So does
   a heading whose first line from there lies past every line of two or more later headings,
   because taking it would leave those headings without a line, more than the one left empty
   instead; such a line is most likely a later one with the same words (a figure caption, a
   heading text that recurs). The cutting is pure
   code in `packages/vimma-core/src/agent/page-parts.mjs`, so that it is tested in Vitest
   without a browser, and every part is a slice of text that has passed the same scrub and cap.
   Rejected: extracting each section from the live DOM, because a second extraction can differ
   from the first and would need its own scrub.
5. **Find returns passages, not a match count.** `find` takes words, matched as
   `vimma_elements`' `query` matches (every word, ignoring case), and returns at most 10 passages
   of at most 400 characters around the matches, each with its section's number and offset, so
   that the agent gets the fact it looks for in one call. The browser's own find (`vimma_keys`
   `/text<CR>`) stays as it is: it moves the page and makes a selection, which this does not.
6. **Ranges are by character offset.** `offset` with `max_chars` returns that slice and says
   `characters A to B of N; next offset B`, because offsets are stable for one load of the page
   and need no state in the browser. A page that changed between calls gives a different text;
   the result names the page's URL so the agent can tell a new page.
7. **Links lose their URLs unless asked.** The overview, sections, finds and ranges write a link
   as its text, because URLs are 22 % to 66 % of a read and the agent acts on links by label;
   `links: true` writes `[text](url)` as today. A link to a fragment of the same page is written
   with the page's URL and the fragment, so that `moz-nullprincipal:` never reaches an agent; the
   whole-text read (Behaviour 6) gets the same correction, because it is a bug in today's
   result, not a change of shape.
8. **The whole-text read stays.** `format: "markdown"` or `format: "text"` without a part
   returns today's result, so that a client or a prompt that asks for a format keeps working and
   an agent that wants everything can still have it in one call.
9. **Protocol 2 gains optional fields.** `agent-read` takes `section`, `find`, `offset` and
   `links` as optional fields, and `overview: true`, which asks for the overview (decision 10);
   the protocol version stays 2 because no existing field changes. At most one of `overview`,
   `section`, `find` and `offset` comes in a request, `links` only with one of the last three,
   and `format` not with `overview`, because each combination left out has no meaning: the
   overview writes no URLs and is the read without a format, and the whole text keeps its URLs.
   The validator refuses them on an older browser (`control.mjs:185`); `vimma-ctl` ships with
   the browser, so the two match, and a `vimma-ctl` newer than its browser shows that refusal as
   the tool's error.
10. **The overview is the default for agents, the whole text for the socket.** `vimma_read_page`
    over `vimma-ctl mcp` and the built-in agent's read return the overview when no part or format
    is given; `agent-read` on the control socket returns the whole text when none is given, and
    the overview when asked for it. Agents are where context is short, and a script that reads the
    socket has no context to save and keeps today's result. Rejected: the overview as the default
    everywhere, because scripts written against `agent-read` would break; the whole text as the
    default everywhere, because few agents ask for a lean form unless their prompt tells them to.
11. **The opening text is 1,500 characters, smaller with `max_chars`.** The agent knows when it
    needs less, so `max_chars` lowers the opening as it caps every other part. Rejected: a config
    key (`[mcp] overview_chars`), because a number few would change is friction for the user to
    tune; a fixed length, because an agent that needs less could not ask for it.
12. **Element lists leave out `href` unless asked.** `vimma_elements` and `elements: true` write a
    link with its label, kind and text, and a `site` field with the link's host when it leaves the
    page's site; `hrefs: true` writes every `href` as today. `href` is 39 % to 51 % of an element
    list's characters, and leaving it out saves 42 % to 57 % of the tokens on the measured pages
    (Research, "What dominates"); an agent acts on a link by its label, and what it needs to decide
    is mostly whether the link stays on the site. The site is decided as `vimma_activate` decides
    it (mcp-forms F10), so that the list tells the agent which links a click refuses, and a link
    that is no web page (`mailto:`, an app's scheme) names its scheme, because a click refuses it
    too. `agent-elements` and a step's list on the control socket keep `href` unless asked with
    `hrefs: false`, which is what `vimma-ctl mcp` and the built-in agent send, as Design 10 keeps
    the socket's read whole: a script has no context to save. Rejected: keeping `href`, because it
    is the largest part of the list; writing a same-site `href` as a path, because that saves only
    1 % to 17 % on the live pages.
13. **`read: true` returns the overview with an action.** `vimma_open`, `vimma_activate` and
    `vimma_fill` take `read: true`, like `elements: true`, and add the overview of the page the
    call leaves the tab on to their result, because an overview after every page change is the
    common pattern and the flag saves a round trip each time; agents that do not set it keep small
    results. The read asks, or runs under a grant, as `vimma_read_page` does. Rejected: no flag,
    because every page change would cost a second call; the outline added to `elements: true`,
    because it mixes two results and gives the headings without the forms and the opening text.
    The browser makes the read with `agent-read`'s own handler, after the step and its list, and
    the step's result carries it as `read` (agent-read's result, an overview only) or why there is
    none as `unread` (`loading`, `changed`, `failed`, `error` with `loadError`, or `denied`),
    because one command keeps one reply for vimma-ctl and the built-in agent alike, and a read
    that starts only once the step is done can never run while the step's question, a checkpoint
    included, waits. A no to the read, or a read that fails, leaves the step's result standing,
    because the step has run and an agent told it failed would run it again; for the same reason
    the read's question is withdrawn in time for vimma-ctl's wait for the call's answer. `read` needs no
    list and takes no `max_chars`, because the overview's opening is already short. `vimma_open`
    with `read` waits for its page as with `elements`. `vimma_hover` takes no `read`, because a
    hover rarely loads a page and its result says what changed in place.

## Security and privacy

No new reach: every part is read from a tab of the agent workspace that `agent-read` can read
today, under the same question or grant, and nothing is read that the whole-text read does not
already return. The outline's headings, the forms' captions and hosts, and the counts are page
content, so they go inside the untrusted-content delimiters with the text and through the same
scrub (M7); the overview's closing line, which names the arguments, is Vimma's own and goes after
the closing delimiter. The new actor message returns only headings, landmark names and lengths
from the agent workspace's content process, checked in the parent as any child's answer. Field
values are not in the overview, so a value the user typed reaches an agent only through
`vimma_elements`, as today. `docs/security/12-agents-mcp.md` M7 gets a line that every part of
a read is capped and wrapped as the whole text is. `read: true` on an action is a read of the
same tab under the same question or grant as `vimma_read_page`, and an element list without
`href` returns less than today, never more.

## Tests

Vitest (`packages/vimma-core`):

- `page-parts: the overview holds the outline, the forms, the counts and at most 1500
characters of opening text`
- `page-parts: a section is the text between its heading and the next one; a heading not in the
text gives an empty section`
- `page-parts: a heading found only past the lines of later headings leaves its section empty, not
the ones after it`
- `page-parts: find returns at most 10 passages of at most 400 characters that hold every word`
- `page-parts: a range says which characters it holds and the next offset`
- `page-parts: links lose their URLs unless links is true; an in-page link gets the page's URL`
- `control: agent-read takes section, find, offset and links, and refuses them out of range`
- `agent-tools-data: vimma_read_page's schema lists section, find, offset and links`
- `agent-act: an element list leaves out href unless hrefs is true`
- `agent-act: a link that leaves the page's site names its site`

Rust (`tools/vimma-ctl`):

- `vimma_read_page` arguments: `section`, `find`, `offset`, `links` checked and passed on; the
  overview's closing line outside the delimiters.
- `vimma_read_page` with only a tab asks `agent-read` for the overview.
- `hrefs` on `vimma_elements` and `elements: true`, and `read` on `vimma_open`, `vimma_activate`
  and `vimma_fill`, checked and passed on.

Mochitest (`tests/browser/browser_vimma_mcp_agent.js`):

- `test_agent_read_overview_holds_the_outline_forms_counts_and_opening`
- `test_agent_read_section_find_and_range_of_a_hidden_tab`
- `test_agent_read_writes_in_page_links_with_the_page_url` (red today: `moz-nullprincipal:`)
- `test_agent_read_with_a_format_returns_the_whole_text`
- `test_agent_read_over_the_socket_without_a_part_returns_the_whole_text`

Mochitest (`tests/browser/browser_vimma_mcp_step_read.js`), for Design 13:

- `test_open_with_read_gives_the_overview_of_the_page_it_loaded`
- `test_a_read_after_a_click_that_left_the_site_asks_of_the_new_page`
- `test_fill_with_read_reads_the_page_after_the_fill`
- `test_a_read_never_outruns_a_checkpoint`
- `test_a_page_that_moves_on_during_the_reads_question_is_not_read`
- `test_read_is_a_boolean_of_the_steps_that_change_a_page`
- `test_a_withdrawn_call_reads_nothing`

e2e: a scenario that opens `fixture:article.html` and a long fixture with headings over
`vimma-ctl mcp`, reads the overview, a section and a find, and checks each result's size against
a budget, so that a later change that makes reads larger fails.

## Docs and changelog

- `docs/guide.md`, the agents section: a read gives an overview first, and how an agent asks for
  a section, words or the whole text; element lists without link URLs, and `hrefs: true`;
  `read: true` on `vimma_open`, `vimma_activate` and `vimma_fill`.
- `docs/security/12-agents-mcp.md` M7: the line in Security and privacy.
- `CHANGELOG.md` (from the commit subjects): "agents read a page's overview first and ask for a
  section, a find or the whole text", and the in-page link fix as its own line.

## Delivery

1. The in-page link fix (Design 7, second half) on the whole-text read, with its mochitest: a
   bug fix that stands alone.
2. `page-parts.mjs` with its Vitest tests, and `agent-read`'s new optional fields in the
   validator.
3. The outline actor message and `agent-read`'s overview, section, find and range, with the
   mochitests.
4. `vimma-ctl`: the schema, argument checks, result text and `INSTRUCTIONS`; `npm run
gen-agent-tools`; the e2e budget scenario; the guide and the security line. The overview
   becomes the default of `vimma_read_page` (Design 10).
5. Element lists without `href`, `hrefs: true` and the `site` field (Design 12), with their
   tests.
6. `read: true` on `vimma_open`, `vimma_activate` and `vimma_fill` (Design 13), with their
   tests.

## Open questions

None.

# Spec: agent-browser-parity

Status: implemented (deliveries 1 to 17: behaviours 2 to 5 and 8 to 14 (1, 6 and 7 being rules each of them follows), P14, P15, P16, P17's double-click, P19, P22, P23, P24; behaviour 2 for
every refusal the agent commands write, every error `vimma-ctl mcp` words itself, and the API tools' service messages from `packages/vimma-core/src/api/`, `ApiHost` and `ApiRecorder`) · Area: `tools/vimma-ctl` (`src/mcp/`: the tool list, the argument checks, the
results and `INSTRUCTIONS`; `tests/fixtures/mcp/tools-list.json`); `packages/vimma-core/src/agent/`
(`agent.ts`, `agent-act.ts`, `agent-element.ts`, `agent-results.ts`, `agent-prompt.ts`, `agent-marks.ts`, `mcp-sites.ts`,
`agent-tools.ts`, `agent-tools-data.ts`, `agent-plan.ts`); `src/browser/base/content/vimma/` (`ctl/agent-commands.mts`,
`ctl/AgentAct.sys.mts`, `ctl/AgentShot.sys.mts`, `ctl/AgentConsole.sys.mts`,
`actors/agent-page.mts`, `actors/agent-fields.mts`, `host/AgentGate.sys.mts`, `host/agent-ui.mts`, `host/agent-marks.mts`,
`host/mcp-ops.mts`, `ctl/agent-sites.mts`, `ui/` for the tab marker and `:mcp sites`); `packages/vimma-core/src/config/` (`[mcp] sites`); `docs/guide.md`, `docs/security/12-agents-mcp.md`, `docs/limits.md` ·
Upstream patches: none · ADR: [ADR-019](../adr/019-agents-over-mcp.md) (unchanged: agents reach
Vimma over MCP through the confined agent role). No new dependency.

Issue: [#2582](https://github.com/vimma-browser/vimma/issues/2582)

Builds on [vimma-mcp](vimma-mcp.md) (the agent workspace, the question line, the limits),
[mcp-drive](mcp-drive.md), [mcp-forms](mcp-forms.md), [mcp-grants](mcp-grants.md),
[mcp-session-grants](mcp-session-grants.md), [mcp-checkpoints](mcp-checkpoints.md),
[agent-task-sites](agent-task-sites.md), [agent-typed-sends](agent-typed-sends.md) and
[agent-speed](agent-speed.md), which are implemented and stay as they are. This spec's decisions
are written "P1", "P2", and so on. Two parts of it already have issues of their own, which this
spec orders but does not restate:
[#2580](https://github.com/vimma-browser/vimma/issues/2580) (`vimma_elements` says how many
elements are off screen) and [#2581](https://github.com/vimma-browser/vimma/issues/2581)
(`vimma_batch`).

## Summary

A person who uses an agent tool such as Claude Code with Vimma should be able to hand it the
browser tasks that Anthropic's Claude in Chrome tools handle in Chrome: read a page, find and use
its controls, fill forms, look at the result, and debug a web app. This spec compares the two
tool sets behaviour by behaviour, says for each one whether Vimma has it, extends a tool, adds
one, or leaves it out on purpose, and orders the work as small pull requests. Vimma's side stays
its own: `vimma-ctl mcp`, the agent workspace with its own container, the agent gate and its
checkpoints.

## Problem

Vimma's agent tools cover reading, links, clicks, fills, hovers, screenshots and console errors
(`tools/vimma-ctl/tests/fixtures/mcp/tools-list.json`). Measured against what Claude in Chrome
offers an agent, these are missing or weaker today:

- An agent cannot wait for a condition (a text or an element to appear); it calls a tool again
  until the page has changed.
- A screenshot is the whole viewport; there is no cheaper image of one element or region.
- `vimma_elements` lists only what is on screen and does not say that more exists (#2580), and
  its `query` cannot find a control further down the page.
- Console reading has no filter, and requests that succeeded cannot be listed, so an agent that
  debugs a web app cannot see which calls a page made.
- A page worked through step by step costs one model round trip per step (#2581).
- Rich text editors and widgets that react only to key presses cannot be filled
  ([mcp-forms](mcp-forms.md) F12 and F13), double-clicks and drags do not exist, and file fields
  are refused.
- Nothing marks, on the tab itself, that an agent is acting in it at this moment, and no page
  lists what the user has allowed so far.
- Refusals are worded tool by tool (`that element is gone: call vimma_elements again`,
  `stale labels: call vimma_elements again`,
  `no element has the label "sd": call vimma_elements again`, in
  `packages/vimma-core/src/agent/agent-act.ts` and `ctl/AgentAct.sys.mts`), so an agent learns
  several phrasings for one situation.

Some of what Claude in Chrome offers does not fit Vimma's security model
([docs/security/12-agents-mcp.md](../security/12-agents-mcp.md)) and is left out with a stated
reason, so that the question is not reopened with every request for it.

## Behaviour

What an agent, and the user watching it, can observe once the deliveries below are in. The parity
table in Research gives the verdict for every Chrome tool; this list holds the behaviours Vimma
commits to. What deliveries 9 to 17 add is stated in decisions P14 to P25.

### Results and errors

1. A filter that matches nothing is a result, never a tool error: `vimma_elements` with a `query`
   or `kinds`, `vimma_read_page` with `find`, and the filters this spec adds to `vimma_console`
   **must** return a normal result that says nothing matched and which argument widens the
   search, and **must not** set the MCP result's `isError`.
2. Every refusal and error of an agent tool **must** have one form: what was refused, a colon,
   and the next step, naming the tool or argument to use, as in
   `that element is gone: call vimma_elements again`. The same cause **must** read the same from
   every tool. (Since delivered: every refusal that is not a denial reads
   `Vimma could not do it: <cause>: <next step>.`, and a refusal of the arguments, by vimma-ctl
   or by Vimma,
   `Vimma could not do it: the arguments were refused (<why>): correct them and call <tool> again.`,
   with the reason in brackets so that its own colons stay in the cause. The
   denials, the rate limit and the wait that is treated as a denial keep their words, because
   an agent and the tools that read its results tell the user's no from a failure by them. The
   refusals that older specs quote keep their causes and gain the next step after a colon.
   The API tools' failures, and the problem line of a reply that is not a success, follow the
   same form; a step that depends on the service, such as the wait a 429 asks for, is Vimma's
   own words, and the service's text stays in the result's untrusted part. A select's refusal
   lists its options, inside the untrusted-content delimiters, before its fixed next step, so
   that no option's words stand where the agent reads what to do.)
3. A refused element names its label and, when the cause is the page, what the page did: the
   element was removed, hidden, covered by another element, or the page loaded anew.
4. `vimma_activate`, `vimma_hover` and `vimma_fill` **must** refuse an element that is no longer
   rendered when the call runs (its box is empty, it is `display: none` or `visibility: hidden`,
   or an ancestor hides it), and **must not** click, hover or fill it or anything in its place.
5. A `vimma_fill` value a select does not have is refused with the select's options, each with
   its value and text, at most 20 of them and then a count of the rest.
6. Every new result has a stated cap, and a result that leaves something out says what, how much
   and which argument returns it, in one bracketed line, as `vimma_read_page` does for a range.
7. No tool returns an image unless the call asked for one.

### New and extended tools

8. `vimma_elements` ends its result with the number of listed kinds of element that are off
   screen, above and below (#2580).
9. `vimma_screenshot` takes `label`, a label of the agent's current `vimma_elements` list, and
   returns an image of that element's box with a margin, under the same refusals as a whole
   screenshot ([mcp-forms](mcp-forms.md) F21).
10. `vimma_wait` waits until a text is on the page, or until an element matches a `query`, for at
    most 30 s, and returns which of the two happened or that the time ran out; running out of
    time is a result, not an error.
11. `vimma_console` takes `pattern` (words that an entry must hold), `limit`, and `levels` to add
    `console.log` and `console.info`; with `requests: "all"` it also lists the tab's requests that
    succeeded, each with its method, status, type and address. Values in addresses and messages
    are redacted as P9 says.
12. `vimma_batch` runs several steps in one call, each through the agent gate as if it came alone
    (#2581). When a step fails or is denied, the result keeps every earlier step's result whole,
    names the step that stopped it and lists the steps not run, in the one error form of
    behaviour 2.
13. While an agent's call acts in an agent tab, and for 3 s after, that tab's entry in the tab
    line carries the agent mark `◇`, and the status bar of a window that shows the tab says which
    agent is acting (`◇ claude-code working here`). Both are drawn by Vimma, outside the page.
14. `:mcp sites` lists, for each connected agent, its grant and how long it lasts, the sites its
    task may use, and the buttons allowed with `a always here`; a key on a row ends that one
    allowance.

## Research

### How Claude in Chrome was examined

The design rests on observed behaviour and public documentation only: Vimma's tools are designed
from what Claude in Chrome's tools return, not from how they are built.

- **Version and method.** The Claude in Chrome extension, version 1.0.123, was driven from
  Claude Code, in Chrome on Linux, in December 2026, in two sessions that called each tool on
  public pages (a Wikipedia article and form, frame and scroll test pages), recorded each input
  and output, sent no form and downloaded nothing. The tool list had 20 tools.
- **Documentation.** Anthropic's Claude Code documentation page on Chrome
  (`code.claude.com/docs/en/chrome`), its help-centre articles on Claude in Chrome (articles
  12012173, 12902446 and 12902428) and its announcement (`claude.com/blog/claude-for-chrome`),
  read in December 2026.
- **Not measured.** Timings (the tools report none), what a successful GIF export returns, and
  whether a form fill fires a `change` event. Permission prompts shown in Chrome's own interface
  were not visible to the sessions.

### How the two differ in kind

| Topic                | Claude in Chrome (observed or documented)                                                                                                       | Vimma                                                                                                                                                                             |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connection           | A browser extension; Claude Code connects with `claude --chrome`, through a native messaging host and Anthropic's service, on a claude.ai login | `vimma-ctl mcp`, an MCP server over stdio that talks to the local control socket in the agent role; no account and no service ([vimma-mcp](vimma-mcp.md) 1)                       |
| Where the agent acts | A tab group per session in the user's own profile, with the user's cookies and logins                                                           | The agent workspace, with a container of its own, so its cookies and logins are apart from the user's ([vimma-mcp](vimma-mcp.md) 7)                                               |
| Permission           | Modes: ask, act with a classifier checking each action, or skip; a site is allowed once or always                                               | The first call asks; `a` grants that agent session; paying, sending a form with text or personal details and a site the task has not used still ask ([mcp-grants](mcp-grants.md)) |
| Purchases            | Documented as never done                                                                                                                        | Allowed after a payment checkpoint that asks every time ([mcp-checkpoints](mcp-checkpoints.md))                                                                                   |
| Page content         | Classifiers on incoming content and on each action                                                                                              | Delimiters that mark page text as untrusted ([vimma-mcp](vimma-mcp.md) 34), and rules that do not depend on a model                                                               |

### Parity table

"Exists" means Vimma has the behaviour today; "extend" adds to an existing tool; "new" adds a
tool or a surface; "not" is left out on purpose. P numbers point to Design.

| Claude in Chrome                                                                                                                                                        | Vimma today                                                                                                                                                                               | Verdict                                        | Reason                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Element addressing.** `ref_N`, per tab and page load, shared by reading, finding, clicking and filling; stable while the element exists; clicks also take coordinates | Labels from `vimma_elements` (hint labels such as `sd`), valid while the page and the element last; a repeated list keeps the labels of unchanged lines ([agent-speed](agent-speed.md) 4) | Exists; coordinates not                        | P3: a label names an element, so the question can show what is clicked and the checkpoints can read its form; a coordinate names none                  |
| **Stale elements.** A removed element fails with a clear message; after a navigation numbering restarts at `ref_1`, so an old ref can name another element              | A label of an earlier page or list is refused; a removed element is refused                                                                                                               | Exists; extend the wording                     | Behaviours 2 and 3: one wording. Labels never carry over to another page, because a list belongs to one page generation ([mcp-forms](mcp-forms.md) F3) |
| **Hidden elements.** A click on an element the page has hidden reports success; in one run it landed elsewhere and left the page                                        | Only elements on screen are listed. A click on an element the page hid after the list was not refused: the page got the click (found with delivery 1's tests)                             | Extend                                         | Behaviour 4, P6                                                                                                                                        |
| **Reading structure.** `read_page`: the accessibility tree with `depth`, a subtree by `ref_id`, `max_chars` (50,000 by default), and `filter: interactive`              | `vimma_read_page`: an overview, then `section`, `find`, `offset` and `max_chars`; `vimma_elements` with `query` and `kinds`                                                               | Exists; the tree not                           | P4: the overview answers "what is on this page" in about 2,800 characters where the tree took 178,712                                                  |
| **Reading text.** `get_page_text` with `max_chars`, cut at a paragraph end                                                                                              | `vimma_read_page` with `format`, cut at its own limit                                                                                                                                     | Exists                                         |                                                                                                                                                        |
| **Subtree of one element**                                                                                                                                              | A section of the text by number; no element list of one region                                                                                                                            | Extend: P14                                    | A whole-page `query` covers the need with one argument fewer                                                                                           |
| **Off-screen elements.** The interactive list covers the viewport and ends with a count of the rest                                                                     | The list covers the viewport, at most 200, with no count                                                                                                                                  | Extend                                         | #2580                                                                                                                                                  |
| **Frames.** Frame contents get no refs, and no note says they are missing                                                                                               | Frames are listed, those of other sites included ([mcp-forms](mcp-forms.md) F2); a frame that cannot be checked is named in a screenshot refusal                                          | Exists                                         |                                                                                                                                                        |
| **State in reads.** A checkbox, radio or text area shows no state in a read; only an image reveals it                                                                   | `vimma_elements` gives a field's value, a checkbox's state and a select's options                                                                                                         | Exists                                         |                                                                                                                                                        |
| **`find`.** A natural-language query answered with up to 20 elements, each with a written reason; off-screen and hidden elements included; no match is an error         | `vimma_elements` `query`: every word, ignoring case, over label, text, caption and name, on screen; no match is a result                                                                  | Exists; whole page: P14                        | P5: matching by words costs no model call and gives the same answer every time; the calling agent is the model. Behaviour 1                            |
| **Form fill.** `form_input`: one field a call; text, select, checkbox, radio, text area; sets a state and reports the previous one                                      | `vimma_fill`: up to 32 fields a call, the same kinds; reports the values the page put back                                                                                                | Exists; extend the select refusal              | Behaviour 5. Fills go through `setUserInput` ([mcp-forms](mcp-forms.md) F12)                                                                           |
| **Typing.** `type` sends text to the focused element, also inside a frame's rich text editor                                                                            | Rich text editors and key-only widgets are not filled                                                                                                                                     | Extend: P15                                    |                                                                                                                                                        |
| **`key`.** Any key or chord to the page                                                                                                                                 | `vimma_keys` runs Vimma's own page keys; the page sees no key press ([mcp-drive](mcp-drive.md) D9)                                                                                        | Extend, a fixed set: P16                       |                                                                                                                                                        |
| **`scroll`**, by ticks, returning a screenshot                                                                                                                          | `vimma_keys` (`j`, `d`, `G`, counts), returning where the page is scrolled to                                                                                                             | Exists; the image not                          | P7                                                                                                                                                     |
| **`scroll_to`** an element                                                                                                                                              | Find a text with `vimma_keys` (`/text`); every listed element is on screen already                                                                                                        | Extend: P14                                    | It is needed only once an element off screen can be named                                                                                              |
| **`hover`**, by ref or coordinate                                                                                                                                       | `vimma_hover` by label, held until released                                                                                                                                               | Exists                                         |                                                                                                                                                        |
| **`double_click`, `triple_click`, `right_click`**                                                                                                                       | None                                                                                                                                                                                      | Extend for a double-click; the others not: P17 |                                                                                                                                                        |
| **`left_click_drag`**                                                                                                                                                   | None                                                                                                                                                                                      | Not yet: P17                                   |                                                                                                                                                        |
| **`zoom`**, an image of a region                                                                                                                                        | A whole-viewport image, at most 1,024 or 1,280 pixels wide                                                                                                                                | Extend                                         | Behaviour 9: by label, since a label is what the agent already holds                                                                                   |
| **`wait`**, a number of seconds                                                                                                                                         | A step answers once the page has settled ([mcp-forms](mcp-forms.md) F11); no wait of its own                                                                                              | New                                            | Behaviour 10: a condition, so the agent does not guess a duration                                                                                      |
| **Screenshots.** On request, and after every scroll, and with some batch failures; JPEG with a pointer drawn                                                            | On request only; labels drawn on request; refused while a password or card value shows                                                                                                    | Exists                                         | P7                                                                                                                                                     |
| **Console.** `read_console_messages` with `pattern`, `onlyErrors`, `limit`, `clear`; all levels                                                                         | `vimma_console`: errors and warnings, newest first, `since`                                                                                                                               | Extend                                         | Behaviour 11, P9                                                                                                                                       |
| **Network.** `read_network_requests` with `urlPattern` and `limit`: address, method, status; recorded from the first call on                                            | `vimma_console` lists failed requests, the last 100 a tab, recorded while agents are on                                                                                                   | Extend: P18                                    | Behaviour 11, P9                                                                                                                                       |
| **Value redaction.** A hidden input's value reads `[value redacted]`                                                                                                    | Sensitive fields are listed without a value and never filled ([mcp-forms](mcp-forms.md) F6)                                                                                               | Exists; extend to console and network          | P9                                                                                                                                                     |
| **Tabs.** A context call lists the session's tab group; create; close; `navigate` with a URL, `back` or `forward`                                                       | `vimma_tabs`, `vimma_open` (a new tab, or `tab`), `vimma_close_tab`, `vimma_keys` `H` and `L`                                                                                             | Exists                                         |                                                                                                                                                        |
| **A tab list after every result**                                                                                                                                       | A step's result gives the page it left the tab on                                                                                                                                         | Not                                            | It repeats on every call what one `vimma_tabs` call gives, and an agent works in one tab ([vimma-mcp](vimma-mcp.md) 47)                                |
| **The user's own tabs and logins**                                                                                                                                      | Never reached; a shared tab is reopened signed out ([vimma-mcp](vimma-mcp.md) 11)                                                                                                         | Not                                            | P2                                                                                                                                                     |
| **Batch.** `browser_batch`: steps in order, stop at the first error; three failure formats, one of which drops earlier images                                           | None                                                                                                                                                                                      | New                                            | #2581, behaviour 12, P10                                                                                                                               |
| **GIF recording and saving a screenshot to disk**                                                                                                                       | None; an image is returned to the agent only                                                                                                                                              | Extend for a PNG; no GIF: P19                  |                                                                                                                                                        |
| **File upload.** `file_upload` with local paths; `upload_image` with an earlier screenshot                                                                              | File fields are never filled ([mcp-forms](mcp-forms.md) F13)                                                                                                                              | Not: P20                                       |                                                                                                                                                        |
| **`resize_window`**                                                                                                                                                     | None                                                                                                                                                                                      | Not: P21                                       |                                                                                                                                                        |
| **`javascript_tool`**, any expression in the page                                                                                                                       | `vimma_bookmarklet`: one of the user's own bookmarklets by title, off by default, asked every time                                                                                        | Not; a bounded reader is P22                   | P8                                                                                                                                                     |
| **Plan approval** before acting, in the mode that asks                                                                                                                  | The first call's question; the task's sites ([agent-task-sites](agent-task-sites.md))                                                                                                     | New: P23                                       |                                                                                                                                                        |
| **Per-site permission**, once or always, and a page of approved sites with history                                                                                      | A grant per agent session, never written to disk; `y allow this site` for the grant; `:mcp log`                                                                                           | New review page; "always" is P24               | Behaviour 14                                                                                                                                           |
| **Visual indicator** in the page while the agent works, and a pointer that moves                                                                                        | `◇ agent granted` in the status bar and a notice per call                                                                                                                                 | New, outside the page: P25                     | Behaviour 13, P11                                                                                                                                      |
| **Stop key**                                                                                                                                                            | `ctrl+b shift+a` with no question waiting ends every grant and stops the built-in agent's tasks; `x` mutes an agent                                                                       | Exists                                         |                                                                                                                                                        |
| **Shortcuts and saved workflows**                                                                                                                                       | The agent tool's own (skills, slash commands); [recorded APIs](recorded-apis.md) for a task that repeats                                                                                  | Not: P26                                       |                                                                                                                                                        |
| **Classifiers** on content and on actions                                                                                                                               | None                                                                                                                                                                                      | Not                                            | P12                                                                                                                                                    |
| **Several browsers** (`list_connected_browsers`, `select_browser`, `switch_browser`)                                                                                    | One profile per `vimma-ctl mcp` process (`VIMMA_PROFILE`)                                                                                                                                 | Not                                            | The agent tool's MCP configuration already chooses the profile                                                                                         |
| **Dialogs** of the page                                                                                                                                                 | The agent learns the text; only the user answers ([mcp-forms](mcp-forms.md) F11)                                                                                                          | Exists                                         |                                                                                                                                                        |
| **Downloads** ask                                                                                                                                                       | Ask, are kept in the agent download folder and are never opened ([vimma-mcp](vimma-mcp.md) 31)                                                                                            | Exists                                         |                                                                                                                                                        |

### Where Vimma should do better

Each item is a behaviour observed in the sessions above that cost the agent a step, hid a failure
or spent context, with the Vimma behaviour that answers it.

- **No match was an error.** A `find` with no match failed with a paragraph of prose whose advice
  was wrong for that page (it blamed frame rendering), and it stopped the batch it ran in. An
  empty answer is information, so in Vimma it is a result (behaviour 1); `vimma_elements` already
  says that a filter matched nothing (`packages/vimma-core/src/agent/agent-results.ts`).
- **One problem, several wordings.** A reference that names no element read
  `No element found with reference: …` from the click and fill tools and
  `Element with ref_id '…' not found` from the reading tool, each with different advice, and
  `find` errors were free prose. Vimma has three wordings for a label that no longer works
  (Problem). Behaviour 2 gives one.
- **A click on a hidden element succeeded.** After the page hid a button, a click by its
  reference returned `Clicked on element ref_10`, and the tab was then on another page of the
  site. `find` also offered a hidden field without saying so, and the click on it did nothing.
  Behaviour 4 refuses, and Vimma lists no hidden element.
- **A result confirmed the request, not its effect.** `Clicked on element ref_10` was returned
  whether or not anything happened, and a ticked checkbox read the same as an unticked one.
  `vimma_activate` already returns what changed in place, or that nothing did
  ([mcp-forms](mcp-forms.md) F11), and `vimma_elements` gives a checkbox's state; new tools do
  the same (P6).
- **Output sizes.** The default read of an encyclopedia article was 178,712 characters, cut at
  50,000, much of it menus and 145 language links, and it ended partway through the article. Its
  list of interactive elements took about 8,000 characters for one viewport. Vimma's overview of
  the same article is about 2,800 characters and its whole text with link addresses about 46,000
  (`docs/guide.md`, "Reading a page"). New results keep to that scale (behaviour 6, P4).
- **Images that were not asked for.** Every scroll returned a full-size screenshot, and some
  batch failures added one. An image costs far more context than a scroll position, so Vimma
  returns one only on request (behaviour 7).
- **A batch failure lost earlier results.** One of three failure formats replaced earlier images
  with `[Image omitted due to error]`, and a batch could not act on a page after navigating to
  it. Behaviour 12 keeps every earlier result, and a step waits for its page as it does alone.
- **A refusal without a cause.** A navigation was refused with
  `Navigation to this domain is not allowed`, which does not say whether a policy, a setting or
  the user refused. Vimma's refusals name the cause (a no from the user, the site is one the task
  has not used, a rate with its seconds), and behaviour 2 keeps that for every new tool.
- **Frames were missing without a note.** A page of four frames read as one line, and nothing
  said that their contents were left out. Vimma lists frames, and a result that leaves a frame
  out says so (behaviour 6).

## Design

1. **Vimma's own tools, through `vimma-ctl mcp` only.** Every capability in this spec is a tool
   or an argument of Vimma's MCP server, named and shaped for Vimma, because that server is the
   one path the agent gate covers ([ADR-019](../adr/019-agents-over-mcp.md)). Rejected: accepting
   the connection that `claude --chrome` makes (a native messaging host, or Anthropic's service),
   because it would tie Vimma to another product's private protocol and account, and would give
   an agent a path the gate was not written for. Rejected: copying Claude in Chrome's tool names
   and schemas, because Vimma's tools take labels and tab ids and ask through the gate, so the
   same name would promise behaviour Vimma does not have.
2. **The agent workspace and the gate stay as they are.** Each new tool or argument states which
   question it asks, whether a grant covers it and its rate, and none reaches a tab outside the
   agent workspace, because the user's other workspaces hold the logins that the agent workspace
   exists to keep apart ([vimma-mcp](vimma-mcp.md) 7 and 12). Paying and sending a form with text
   or personal details ask every time, and an address on a site the task has not used asks once,
   whatever tool causes them, a step inside a batch included, since the checkpoints are the
   limit that holds when a page misleads the agent.
3. **Elements are named by labels, never by coordinates.** New tools take a label of the agent's
   current `vimma_elements` list, because the gate's question names the element, the payment and
   form checkpoints read the element's own text and form, and the user's log says what was
   clicked; a coordinate gives the gate a point whose element the page can swap between the
   question and the click. Rejected: a second identifier such as `ref_N` beside labels, because
   labels are already drawn on `vimma_screenshot` and are what the user's own hints show.
4. **No page tree; an overview first.** Vimma does not add a tool that returns the page's
   accessibility tree, because the measured tree of one article was 178,712 characters against
   about 2,800 for the overview that answers the same first question, and an agent's context is
   the cost the user pays for. Structure reaches the agent as the overview's outline, the forms
   and the element list.
5. **Finding is matching words, not a model's judgement.** `query` matches every word, ignoring
   case, because the answer is then the same each time, costs no model call and needs no service;
   the calling agent is a model and can choose the words. Rejected: a natural-language `find`
   answered by a model inside the tool, because Vimma would need a model of its own in the path
   of every search.
6. **An action reports its effect, and a refused action says why.** A new action tool returns
   what `vimma_activate` returns (the page after it, a new page or what changed in place), and an
   element that is not rendered is refused rather than acted on, so that the agent never reads a
   success that did nothing. The refusal is safer than a fallback, since a click that lands on
   another element is an action nobody asked for.
7. **Images only on request.** No tool attaches a screenshot to another result, because an image
   is the most expensive result a tool has and the text result already says where the page is;
   an agent that wants one asks, and with `label` it gets a small one.
8. **No tool evaluates code in a page.** Vimma adds no tool that takes script text, because code
   in the page can send any form, read any field and reach any address of that site without a
   question, which undoes the checkpoints ([docs/security/12-agents-mcp.md](../security/12-agents-mcp.md)
   M30; `vimma_bookmarklet` runs only the user's own saved code and asks every time). A reader of
   fixed facts about one element is P22.
9. **Console and request reads redact values.** In every `vimma_console` result, the value of an
   address's query parameter whose name says it is a secret (`token`, `key`, `secret`, `password`,
   `auth`, `session`, `signature`, `code` and names that contain them), and any run of text shaped
   like a bearer token or a JSON Web Token in a message or an address, is replaced by
   `[redacted]`, because these results go to the agent's model provider and such a value gives
   access to an account. Request and response headers and bodies are never returned, since they
   hold cookies and the user's data. The match is by shape and name, so a secret under another
   name passes; the result's untrusted-content note keeps saying so. Delivery 5 reads the names as `pass`,
   `sess` and `sig` (so `passwd`, `PHPSESSID` and a signed address's `sig` count) and adds `pwd`,
   `cookie`, `cred`, `jwt`, `otp` and a card's security code (`cvv`, `cvc`, `csc`), an
   authorization or cookie header, a secret key's value in logged JSON, a user name and password
   in an address inside a message, well-known services' key shapes and a card number that passes
   the Luhn check, because a login page, a signed
   storage address and a payment form log these most often; a name is decoded and normalised
   before it is compared, and a message is redacted before it is cut, so an encoding or a cut
   cannot let part of a secret through (security.md M99).
10. **A batch is a list of ordinary calls.** `vimma_batch` gives each step to the gate exactly as
    a call of its own, counts it against the same rates and logs it as its own row, because a
    batch that asked once for all its steps would be a way around every question. It stops at the
    first step that fails, is denied or would ask a checkpoint the user refuses, and returns all
    earlier results. Settled with #2581:
    - **`vimma-ctl mcp` runs it, and the browser has no batch command**, because a step it sends
      as a request of its own, only once the step before is answered, is a call the browser
      cannot tell from one that came alone, so no part of the gate needs to know about batches.
      Rejected: an `agent-batch` command run in the browser, because the gate would then need a
      batch path of its own to keep exactly as strict as the single path.
    - **At most 20 steps, and no step starts once the batch has run 60 s or its results pass
      4 MB**; a step already sent runs to its end under its own limits, because cutting a step
      off mid-question would leave the user's answer unused, and the size cap keeps the reply,
      held until the batch ends, within what an agent tool takes. 20 steps cover a form of several pages; a page that misleads an
      agent is bounded by the gate and the rates, as for 20 calls in a row. A question's wait
      counts toward the 60 s, so a batch that waited on the user may end early and list the steps
      not run.
    - **Refused as steps: `vimma_batch`, `vimma_show`, `vimma_bookmarklet`, `vimma_api_propose`
      and `vimma_api_record`**, each called alone, because a batch in a batch would multiply the
      step limit, and the others hand the tab or a decision to the user or run the user's own
      code, which the agent should plan only after reading what came before. The whole batch is
      refused, before any step is sent, when a step is one of these, names no tool, or has
      arguments its tool would refuse.
    - **A step that leaves out `tab` works in the tab the step before it named or opened**, so a
      batch can open a page and work in it; this names no tab the agent could not have named.
    - **The result** keeps each step's result whole under a line `[step N of M: tool]`, and a
      last line in behaviour 2's form names the step that stopped it and the steps not run; it is
      an error when a step failed or did not run.
    - **Vimma's own agent does not get it**, because its loop already runs one turn's tool calls
      one after another, each through the gate, which is what a batch gives an MCP client.
11. **What shows an agent at work is drawn outside the page.** The tab mark and the status bar
    segment of behaviour 13 are Vimma's own interface, because a mark inside the page can be
    hidden, covered or imitated by the page, and it would change the page that the agent reads
    and screenshots. The mark is static, so that it reads the same under
    `prefers-reduced-motion`.
12. **No classifier in the gate.** Vimma does not judge page content or actions with a model,
    because that needs a model service that receives every page the agent reads, and Vimma has
    no service and sends nothing of its own; a local model would make a security decision that
    differs from run to run. The limits that hold are the ones that do not depend on judgement:
    the workspace's own container, the checkpoints, the site question, sensitive fields and the
    rates. An agent tool's own checks, such as Claude Code's permission modes, still apply on
    top, since they run in the agent tool and not in Vimma.
13. **No feature flag.** Each delivery is complete and useful alone, so `main` stays releasable
    without one; a delivery that needs more than one pull request gets `vimma.feature.<name>`
    then (`CONTRIBUTING.md`, "Unfinished features").
14. **A `query` reaches the whole page; a plain list stays the viewport.** `vimma_elements` with
    a `query` returns the matches anywhere in the page, each one off screen marked
    `"offscreen": true`, at most 50 with behaviour 6's note for the rest, and `vimma_activate`,
    `vimma_fill` and a new way to scroll a label into view take their labels, because a query
    keeps the result small and "find the submit button" then takes one call on a long page. A
    list without a `query` stays the viewport, as the user's own hints are, and a hidden element
    is listed in neither. Rejected: no match off screen, because the agent then scrolls and lists
    again for every control further down, even with #2580's count. Rejected: the whole page in
    every list, because it would bring back the large lists that [agent-speed](agent-speed.md)
    removed.
    Delivery 10 settled the details. The way to scroll a label into view is a `label` argument of
    `vimma_keys`, run as the call's first step and shown in its question, because scrolling is
    what that tool already does and asks for, and a new tool or key would add a grant and a
    keymap change for one step. A query finds off screen exactly what behaviour 8 counts, by the
    same rules and in the same frames, so the count and the reach never disagree; with a query
    the count then means the matches past the 50. `vimma_activate`, `vimma_fill` and
    `vimma_hover` scroll a match into view only when none of it is on screen, and check it again
    there, a click reaching it included, because the refusals of behaviour 2 must hold where the
    step acts. Off screen, a query gives only what scrolling could reach (not behind a modal
    dialog, inert, without pointer events, clipped away or before the page's start), because the
    list's hit test cannot run there and a list must not show what a person could not. `kinds` alone keeps
    to the screen, because a query is what keeps a whole-page list small.
    (Since changed: a list whose `query` or `kinds` match nothing leaves the connection's
    earlier list of the page as it was, and says so with `kept` and the last line
    `(your labels from the list before this one still stand: a list that matches nothing replaces none of them)`,
    because an empty search otherwise cost the agent its labels and a call to list them again
    ([#2619](https://github.com/vimma-browser/vimma/issues/2619)). No rule on label freshness
    is weakened: [mcp-forms](mcp-forms.md) F3's replacement is of a list that gives labels, and a
    kept label is still refused once its page, document or element changes (behaviours 2 and 3;
    security.md M25). A list with a match still replaces the labels, even of elements it leaves
    out, because the agent reads its last list as the page's state.)
15. **A rich text editor takes text as an insertion.** `vimma_fill` sets the text of a labelled
    editable element through the editor's own insert-text path, with no key events and no focus
    kept, and that text counts as typed text for the send question
    ([agent-typed-sends](agent-typed-sends.md)), because this covers mail composers, chat boxes
    and issue editors while the page still sees no key the user did not press, and the send
    checkpoint already knows what the agent typed. This changes [mcp-forms](mcp-forms.md) F13,
    which gets its "Since changed" note with the delivery. How Firefox's editor is driven from a
    background tab was not checked and is the first task of the delivery. Rejected: leaving such
    pages to the user, because much of what a web app lets a person write goes through such an
    editor. Rejected: key presses to the focused element, because a key goes wherever the page
    has moved the focus, not to the element the question named (P3).
    Delivery 11 settled the details. Firefox's editor is driven from a background tab without
    focus: the editor's contents are selected and the document's own editor inserts the value
    over them (`nsIEditor.insertText`, the path a typed key takes once it is handled), so the
    page gets a trusted `beforeinput` and `input` of type `insertText`, can take the insertion
    over in `beforeinput` as editors with their own model do, and can undo it, while the text
    goes in as text, never as markup. The value replaces the editor's text, as a fill replaces a
    field's value, because an agent that fills states what the field should hold. A selection the
    Selection API puts in an editor focuses it in Firefox, so the focus and the page's own selection
    are put back at once, and a tab the user watches sees the focus come and go without a key.
    An editor named as a password, one-time code or card field, marked with such an
    `autocomplete`, or drawn as dots is refused as such a field is, because a page can draw a
    secret field with a region as easily as with an input; the names are read in English, as
    form autofill's own patterns mostly are. Only an editor's root is filled, never an element
    inside it, because the root's name is what says whether the editor is a secret. Text
    inserted in an editor counts as free text that any form of its document sends, and that a
    click in another frame of the tab sends, because a page's script sends an editor's text,
    usually through a hidden field it fills on submit, wherever the editor sits: outside the
    form, in a shadow root, or in a frame. Rejected: `document.execCommand("insertText")`, because Firefox handles it
    as the page's own script command, not as input. Rejected: setting the editor's
    content, because no event would tell the page's editor, whose model would then disagree
    with what it shows.
16. **A fixed set of page keys, to one labelled element.** An agent may send `Enter`, `Escape`,
    `Tab`, the arrows and `Space` to one labelled element, never text and never with a modifier,
    because some widgets react only to keys (`Enter` in a search or chat box, `Escape` to close a
    layer, arrows in a list box) and this set covers them and cannot type. `Enter` in a form's
    field is asked as that form's submission, so that a key is no way around the form
    checkpoint. It is built after P15, since `Enter` in a chat box is of use only once the box
    can hold the agent's text. This changes [mcp-drive](mcp-drive.md) D9, which gets its "Since
    changed" note with the delivery. Rejected: no page keys, because key-only widgets would stay
    out of an agent's reach. Rejected: any key or chord, because a page's shortcuts could then do
    what a click would be asked about.
    Delivery 14 settled the details. The keys are a tool of their own, `vimma_press` (agent
    command `agent-press`), with a tab, a label and one key, because its question, its log line
    and its notice then name the key, and `vimma_keys`, whose keys never reach the page and
    whose result describes scrolling, would have mixed two kinds of key in one tool. One key per
    call, because `vimma_batch` already sends a sequence as steps that are each asked and
    counted. It is checked, asked, granted, counted and logged as a click on the same element
    is, under the click rate, because a key to an element is as much an action as a click on
    it. The browser dispatches the key's `keydown`, `keypress` (for `Enter` and `Space` only, and
    only when the `keydown` was not prevented) and `keyup` at the element as the page's own,
    untrusted events, with the page's own `KeyboardEvent`, and focuses nothing: Firefox runs no
    default action of an untrusted key but a link's, so no text is typed, no button is pressed
    and no focus or caret moves, while the page's own key handlers, which are what
    key-only widgets are made of, run. The one default action Vimma runs itself is `Enter`'s
    submission of a field's form, as Firefox makes it (the form's default button, or the form
    when its only single-line field is this one), and only when the page prevented neither
    event and the question named that submission, because that is what a person's `Enter` in
    the field would do and the form checkpoint has already asked about it. A key never reaches
    an element that is a password, one-time-code, payment card or file field, nor the control
    a `<label>` names, nor any part of a rich text editor that says it is one, because a page's
    key handler could act on such a field as on typed text. On a page that may pay, every key
    is asked as a payment, because the page's script decides what a key does there; `Enter`
    and `Space` after the agent typed in the document ask as a script's send
    ([agent-typed-sends](agent-typed-sends.md) Y1 to Y3), since those are the keys a page sends
    from, as from a button. A submission a page's own key handler starts without a question is
    stopped and reported as a click's is (M28). Firefox follows the link an `Enter` keypress
    passes through even when the page dispatched it, so `Enter` to an element in a link is
    refused and the agent is pointed to `vimma_activate`, because that is where a link's
    destination is checked. Rejected: a `key` argument of `vimma_activate`,
    because a click and a key differ in what they reach and the question must say which.
    Rejected: trusted key events, because they would type into the focused field wherever the
    page moved the focus, which is the problem P3 rules out.
17. **A double-click now; a drag when a task needs it.** `vimma_activate` takes `count: 2` for a
    double-click, because it is one event more on a path that exists. A drag is not built with
    this spec: it needs synthesised pointer events that [mcp-forms](mcp-forms.md) F8 chose not to
    send for clicks, so it waits for a task that needs it, gets an issue of its own then, and
    goes from one label to another, never by coordinates (P3). Right-click and triple-click are
    left out, because the context menu is the browser's own interface and selection has
    `vimma_keys`' find.
18. **Successful requests are listed on request.** `vimma_console` with `requests: "all"` adds
    the method, status, type and redacted address of the tab's last 100 requests, never headers
    or bodies, because "which calls did this page make" is the first question when debugging a
    web app, and the addresses are ones the agent could mostly read from the page already; P9's
    redaction applies. Without the argument the result holds failed requests only, so that an
    agent that did not ask pays no context for them. Rejected: failed requests only, because a
    call that succeeded with the wrong data is as much a bug as one that failed. Delivery 9 keeps the
    requests that did not fail in a log of their own beside the failed ones, the last 100 of each per
    tab while MCP is on, and lists the newest 100 of both, because a page that makes many calls
    would otherwise push its failures out of a plain read; each address is redacted as it is
    logged, so no secret of it is kept, and leaves out a redirect's hop, which a cross-site
    redirect hides from the page's own script (security.md M103).
19. **A screenshot can be saved as a PNG; no recording.** `vimma_screenshot` takes `save_as` and
    writes a PNG to the agent download folder after a question each time, as a file the built-in
    agent saves asks ([agent-export](agent-export.md)), because a saved image for a bug report is
    the common need and the question and the folder exist. Rejected: saving nothing, because not
    every agent tool can write the image it receives to a file. Rejected: a recording of a task
    as numbered images, because each image would raise the question again and no task has needed
    one. Rejected: an animated GIF, because it needs an encoder Vimma does not have, and no new
    dependency is worth it for this. Delivery 16 saves the image in place of returning it, with
    one line naming the file, because a saved file is for the user, not a look for the agent, and
    a declined save then gives the agent nothing of the page either; it is always a PNG of the
    image the call would return (`label` and `labels` included), up to 16 MiB, and its question
    names the page's host and the image's pixels, because an image has no text for
    `:mcp request` to show (security.md M106).
20. **File fields stay refused.** `vimma_fill` keeps refusing a file field and the user chooses
    the file, because an upload sends a local file to a site, the one thing the agent workspace
    otherwise cannot do. Should tasks need it, the next step is a file from one folder the user
    names in `config.toml`, off by default, each upload a checkpoint that asks every time and
    names the file, its size and the site; that is a change to this spec with its own threat
    review. Rejected: any path the agent gives, because every file the user can read would be one
    question away from a page.
21. **No viewport size.** An agent tab has the size of the user's window, and no tool changes
    it, because resizing that window is not an agent's to do, and testing a layout at several
    sizes is a developer's test run rather than a task in the user's browser: a case for
    Playwright (`docs/guide.md`, "When to use Playwright instead"). Rejected: a per-tab viewport
    through Firefox's Responsive Design Mode, because the need does not justify a developer tool
    driven in a background tab, where it was not checked to work.
22. **`vimma_inspect` reads fixed facts about one element.** With a label it returns the
    element's tag, a fixed list of attributes (`id`, `class`, `role`, `aria-*`, `href`, `type`,
    `name`, `disabled`), its box, whether it is visible, and a fixed list of computed styles
    (`display`, `visibility`, `color`, `background-color`, `font-size`); never the value of a
    sensitive field, and no expression of the agent's, because that answers the layout and state
    questions agents otherwise use page script for with a fixed, reviewable set of facts and
    runs no code of the agent's (P8). Rejected: no reader, because "is it visible, what size,
    which class" then costs a screenshot. Rejected: a count for a CSS selector the agent writes,
    because a selector is harmless to evaluate but invites using it as an addressing scheme
    beside labels (P3).
23. **`vimma_plan` asks for the task and its sites in one question.** The agent states its task
    in one line and the sites it will use; the question shows them as the agent's claim, `y` or
    `a` answers as the first call's question does, and the sites join the task's sites
    ([agent-task-sites](agent-task-sites.md)), because one question up front replaces several
    during the task and the user sees the sites before anything opens. Checkpoints are unchanged
    (P2), and a step on a site outside the plan is asked as it is today. Rejected: refusing steps
    outside the plan, because Vimma would have to judge whether a step fits a plan written in
    prose (P12).
24. **`[mcp] sites` in `config.toml` removes the site question, and nothing else.** The sites the
    user lists there start every task's site list, so they never raise the site question; they
    give no grant, and every checkpoint still asks, because the file is the user's own statement
    and an agent cannot write it. Rejected: no lasting allowance, because a user who sends
    agents to the same few sites every day answers the same question every day. Rejected: a
    stored "always allow this agent on this site", because any later program that names itself
    as that agent would act without a question, since the name is the agent's claim
    (`docs/guide.md`, "What Vimma protects"), and Vimma writes no grant to disk
    ([vimma-mcp](vimma-mcp.md) 22). Each entry is a bare host name that stands for its
    registrable domain, as a host named in a message does ([agent-task-sites](agent-task-sites.md)
    T2), compared with a page's site whole and in ASCII form, because a list that removes a
    question must allow no more than it says: no wildcard (a host already covers its site), and
    an entry with a scheme, path, port or user name is left out with a warning rather than
    guessed at, while the rest of the file applies, because one typo should not undo the user's
    other settings. As a task site, a listed site is not called new in the show and pay
    questions and a redirect to it is not stopped, because the agent could open it unasked anyway.
    `:mcp sites` lists the entries as `config` rows, and `d` there ends only the site's other
    sources, because only an edit of the file can take the entry away.
25. **The tab mark and the status bar segment first; an outline later; no pointer.** Behaviour 13
    is what Vimma builds now, because the user's question is "is something acting here, and
    who". Both are static, so their CSS needs no rule under `prefers-reduced-motion`
    (`tools/test/chrome-css.test.ts` allows a `transition` or an `animation` in Vimma's chrome
    CSS only when a rule under `@media (prefers-reduced-motion: reduce)` in the same sheet sets
    it to `none !important` for the same selector, and allows an opacity below 1 only for the
    status bar's load line). Should the segment ever fade in or out, it carries that cancelling
    rule and the test's allowance is widened in the same change. An outline around the element
    last acted on, drawn by Vimma over the content area while the user views the tab, follows
    once it can be drawn where the page cannot reach it (P11), and gets an issue of its own
    then. Rejected: a pointer that moves between elements, because it is motion that tells the
    user nothing the outline does not, and it would have no meaning left under reduced motion.
26. **No saved prompts in Vimma.** `vimma-ctl mcp` serves no prompts, because a prompt belongs to
    the tool the user types it in: the agent tool has its own (skills and slash commands), and
    Vimma's own agent brings back earlier messages with `ctrl+p`. Rejected: serving the user's
    prompts from `config.toml` through MCP's prompts capability, because a second place to keep
    them would have to be kept in step with the first.

## Security and privacy

- **No new reach.** Nothing here reaches outside the agent workspace, runs code in a page, or
  changes what a grant leaves asked (P2, P8).
- **More to read under a grant.** `requests: "all"` and the added console levels give an agent
  more of what a page did. They are covered by a grant as `vimma_console` is, with P9's
  redaction, and P18 keeps a listed request to its method, status, type and address.
- **Waiting is a read.** `vimma_wait` tells the agent whether a text is on the page, so it is
  asked, granted and logged as `vimma_read_page` is, and counts against its own rate.
- **A crop is a screenshot.** `vimma_screenshot` with `label` is refused in every case in which
  the whole screenshot is ([mcp-forms](mcp-forms.md) F21), since the secret may be inside or
  beside the box.
- **A batch changes speed, not permission** (P10). A page that misleads an agent gets more steps
  per model turn, so the batch's step limit and the existing rates are what bound it.
- **Every decision that adds an action** (P15, P16 and P17) needs its own threat review and
  rules in `docs/security/12-agents-mcp.md` before it is built, and a review by a session that
  did not write the change. So does a file upload or a drag, should P20 or P17 be taken further.
- **A file on disk is asked every time** (P19): a saved image goes only to the agent download
  folder, under the question a saved file already asks. (Since changed, at
  [agent-one-question](agent-one-question.md) delivery 5: under a grant the file is written
  without a question, as a saved file is; security.md M122.)
- **The user's own site list gives no grant** (P24): `[mcp] sites` removes the site question for
  the sites it names and nothing else, and only the user's `config.toml` can name them.

## Tests

Written first and seen to fail, by layer.

- `tools/vimma-ctl` (`cargo test`): `no_match_is_a_result_not_an_error` for `vimma_elements`,
  `vimma_read_page` `find` and `vimma_console` `pattern` (behaviour 1);
  `every_refusal_has_cause_colon_next_step`, which walks every refusal string of the renderer
  (behaviour 2); `left_out_note_names_count_and_argument` (behaviour 6);
  `no_result_holds_an_image_unless_asked` (behaviour 7); the fixture `tools-list.json` for each
  new tool and argument.
- vitest in `packages/vimma-core`: `agent-act` gives one refusal text for a label of an old page,
  an old list and a removed element (behaviours 2 and 3); the select refusal lists at most 20
  options (behaviour 5); the redaction of query values and token shapes, with the names of P9 and
  cases that must pass through unchanged (behaviour 11). The batch's stop rules (behaviour 12)
  are `cargo test`s of `vimma-ctl mcp` against a fake Vimma, since vimma-ctl runs the batch
  (`tools/vimma-ctl/tests/mcp.rs`).
- mochitest (`tests/browser/browser_vimma_agent_parity_*.ts`): `activate_refuses_hidden_element`,
  `hover_refuses_hidden_element` and `fill_refuses_hidden_field`, on a page that hides the
  element after the list (behaviour 4); `elements_counts_off_screen` (behaviour 8);
  `screenshot_of_label_is_cropped` and `screenshot_of_label_refused_beside_password`
  (behaviour 9); `wait_returns_on_text`, `wait_returns_on_element` and `wait_times_out_as_result`
  (behaviour 10); `console_pattern_limit_levels` and `console_requests_all_redacts`
  (behaviour 11); `batch_keeps_earlier_results_on_denial` (behaviour 12, a `cargo test`, and
  the e2e scenario `m0-mcp-batch`, which runs it on a real build with the real gate);
  `tab_marks_agent_at_work` and `mark_is_outside_the_page` (behaviour 13); `mcp_sites_lists_and_ends`
  (behaviour 14).
- e2e (`tests/e2e`): the tab mark and `:mcp sites` as screenshots, with the Omarchy theme and a
  stock theme.
- Deliveries 10 to 17 write theirs first in the same layers, at least:
  `query_lists_off_screen_matches_capped_at_50` and `plain_list_stays_the_viewport` (P14);
  `fill_inserts_into_rich_text_without_key_events` and `inserted_text_asks_the_send_question`
  (P15); `page_keys_refuse_text_and_modifiers` and `enter_in_a_form_field_asks_as_its_submission`
  (P16); `activate_count_2_double_clicks` (P17); `save_as_asks_every_time` and
  `save_as_stays_in_the_agent_download_folder` (P19); `inspect_returns_only_the_fixed_facts` and
  `inspect_never_returns_a_sensitive_value` (P22); `plan_adds_its_sites_and_leaves_checkpoints`
  (P23); `config_sites_skip_only_the_site_question` (P24).

## Docs and changelog

- `docs/guide.md`, under "Agent workspace": "Listing a page's buttons and fields" (the off-screen
  count), "Seeing a page" (`label`), a new "Waiting for a page", "Reading a page's errors" (the
  filters, all requests, redaction), a new "Several steps in one call", "Answering an agent" (the
  tab mark) and "The `:mcp` commands" (`:mcp sites`). "When to use Playwright instead" keeps
  what P17, P20 and P21 leave out: drags, file uploads and viewport sizes. Deliveries 10 to 17
  each add their own section or paragraph, and delivery 17 adds `[mcp] sites` to `docs/config.md`
  through `npm run gen-docs`.
- `docs/security/12-agents-mcp.md`: a rule for each delivery marked security-sensitive below.
- `docs/limits.md`: the new rates and caps.
- `INSTRUCTIONS` in `tools/vimma-ctl/src/mcp/instructions.rs` and the tool descriptions, then
  `npm run gen-agent-tools`, so that Vimma's own agent gets the same tools.
- `CHANGELOG.md` is written by release-please from each delivery's commit subject.

## Delivery

Small pull requests, ordered by what an agent's user gains for the effort. "Security-sensitive"
says whether the change adds something an agent can do or read and therefore needs new rules in
`docs/security/` and its own threat review; every delivery touches the MCP surface, so each one
is reviewed by a fresh session whatever the mark says.

| #   | Delivery                                                                                              | Gain                                        | Effort | Security-sensitive           | Waits for   |
| --- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------ | ---------------------------- | ----------- |
| 1   | One refusal wording, the select refusal with its options, hidden elements refused (behaviours 2 to 5) | Fewer wasted steps, no false successes      | Small  | No: it only refuses more     |             |
| 2   | The off-screen count of `vimma_elements` (#2580, behaviour 8)                                         | No blind scrolling                          | Small  | No: a count only             |             |
| 3   | `vimma_screenshot` with `label` (behaviour 9)                                                         | Cheaper looks at one element                | Small  | Yes: a new way to an image   |             |
| 4   | `vimma_wait` (behaviour 10)                                                                           | No polling on slow pages                    | Small  | Yes: a read                  |             |
| 5   | `vimma_console`: `pattern`, `limit`, `levels`, and redaction (behaviour 11, P9)                       | Usable for debugging a web app              | Medium | Yes                          |             |
| 6   | The tab mark and the status bar segment (behaviour 13, P25)                                           | The user sees where an agent acts           | Medium | Yes: the gate's interface    |             |
| 7   | `:mcp sites` (behaviour 14)                                                                           | The user sees and ends what they allowed    | Medium | Yes: the gate's interface    |             |
| 8   | `vimma_batch` (#2581, behaviour 12)                                                                   | Fewer round trips on routine pages          | Large  | Yes                          | #2581       |
| 9   | `vimma_console` with `requests: "all"` (P18)                                                          | The calls a page made                       | Small  | Yes                          | Delivery 5  |
| 10  | Whole-page `query`, and scrolling a label into view (P14)                                             | One call to find a control anywhere         | Medium | Yes: more of the page listed |             |
| 11  | Text into rich text editors (P15)                                                                     | Editors and chat boxes work                 | Large  | Yes: a new action            |             |
| 12  | `vimma_inspect` (P22)                                                                                 | Layout and state questions without script   | Medium | Yes: a read                  |             |
| 13  | `vimma_plan` (P23)                                                                                    | One question in place of several            | Large  | Yes: the gate's interface    |             |
| 14  | Page keys to a labelled element (P16)                                                                 | Key-only widgets work                       | Medium | Yes: a new action            | Delivery 11 |
| 15  | `count: 2` on `vimma_activate` (P17)                                                                  | Double-click                                | Small  | Yes: a new action            |             |
| 16  | `save_as` on `vimma_screenshot` (P19)                                                                 | An image for a bug report                   | Small  | Yes: a file on disk          |             |
| 17  | `[mcp] sites` in `config.toml` (P24)                                                                  | No site question for the user's usual sites | Small  | Yes: the site question       |             |

Each delivery updates the guide, the security page and the tool fixture in its own pull request,
and the last one sets this spec to `implemented`. No delivery waits for a decision. A delivery
with nothing in "Waits for" can be built in any order that keeps two changes to the same files
apart; the numbers give the order of preference. Not delivered with this spec, each with an
issue of its own when it is taken up: a drag between labels (P17), an upload from a folder the
user names (P20) and the outline around the element last acted on (P25).

## Open questions

None.

# Spec: agent-browser-parity

Status: draft · Area: `tools/vimma-ctl` (`src/mcp/`: the tool list, the argument checks, the
results and `INSTRUCTIONS`; `tests/fixtures/mcp/tools-list.json`); `packages/vimma-core/src/agent/`
(`agent.ts`, `agent-act.ts`, `agent-element.ts`, `agent-results.ts`, `agent-prompt.ts`,
`agent-tools-data.ts`); `src/browser/base/content/vimma/` (`ctl/agent-commands.mts`,
`ctl/AgentAct.sys.mts`, `ctl/AgentShot.sys.mts`, `ctl/AgentConsole.sys.mts`,
`actors/agent-page.mts`, `actors/agent-fields.mts`, `host/AgentGate.sys.mts`, `host/agent-ui.mts`,
`ui/` for the tab marker); `docs/guide.md`, `docs/security/12-agents-mcp.md`, `docs/limits.md` ·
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
commits to. Behaviours that depend on an open question say so.

### Results and errors

1. A filter that matches nothing is a result, never a tool error: `vimma_elements` with a `query`
   or `kinds`, `vimma_read_page` with `find`, and the filters this spec adds to `vimma_console`
   **must** return a normal result that says nothing matched and which argument widens the
   search, and **must not** set the MCP result's `isError`.
2. Every refusal and error of an agent tool **must** have one form: what was refused, a colon,
   and the next step, naming the tool or argument to use, as in
   `that element is gone: call vimma_elements again`. The same cause **must** read the same from
   every tool.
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
tool or a surface; "not" is left out on purpose. Q numbers point to Open questions, P numbers to
Design.

| Claude in Chrome                                                                                                                                                        | Vimma today                                                                                                                                                                               | Verdict                               | Reason                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Element addressing.** `ref_N`, per tab and page load, shared by reading, finding, clicking and filling; stable while the element exists; clicks also take coordinates | Labels from `vimma_elements` (hint labels such as `sd`), valid while the page and the element last; a repeated list keeps the labels of unchanged lines ([agent-speed](agent-speed.md) 4) | Exists; coordinates not               | P3: a label names an element, so the question can show what is clicked and the checkpoints can read its form; a coordinate names none                  |
| **Stale elements.** A removed element fails with a clear message; after a navigation numbering restarts at `ref_1`, so an old ref can name another element              | A label of an earlier page or list is refused; a removed element is refused                                                                                                               | Exists; extend the wording            | Behaviours 2 and 3: one wording. Labels never carry over to another page, because a list belongs to one page generation ([mcp-forms](mcp-forms.md) F3) |
| **Hidden elements.** A click on an element the page has hidden reports success; in one run it landed elsewhere and left the page                                        | Only elements on screen are listed. Whether a click is refused when the page hides the element after the list was not checked                                                             | Extend                                | Behaviour 4, P6                                                                                                                                        |
| **Reading structure.** `read_page`: the accessibility tree with `depth`, a subtree by `ref_id`, `max_chars` (50,000 by default), and `filter: interactive`              | `vimma_read_page`: an overview, then `section`, `find`, `offset` and `max_chars`; `vimma_elements` with `query` and `kinds`                                                               | Exists; the tree not                  | P4: the overview answers "what is on this page" in about 2,800 characters where the tree took 178,712                                                  |
| **Reading text.** `get_page_text` with `max_chars`, cut at a paragraph end                                                                                              | `vimma_read_page` with `format`, cut at its own limit                                                                                                                                     | Exists                                |                                                                                                                                                        |
| **Subtree of one element**                                                                                                                                              | A section of the text by number; no element list of one region                                                                                                                            | Extend, with Q1                       | A whole-page `query` covers the need with one argument fewer                                                                                           |
| **Off-screen elements.** The interactive list covers the viewport and ends with a count of the rest                                                                     | The list covers the viewport, at most 200, with no count                                                                                                                                  | Extend                                | #2580                                                                                                                                                  |
| **Frames.** Frame contents get no refs, and no note says they are missing                                                                                               | Frames are listed, those of other sites included ([mcp-forms](mcp-forms.md) F2); a frame that cannot be checked is named in a screenshot refusal                                          | Exists                                |                                                                                                                                                        |
| **State in reads.** A checkbox, radio or text area shows no state in a read; only an image reveals it                                                                   | `vimma_elements` gives a field's value, a checkbox's state and a select's options                                                                                                         | Exists                                |                                                                                                                                                        |
| **`find`.** A natural-language query answered with up to 20 elements, each with a written reason; off-screen and hidden elements included; no match is an error         | `vimma_elements` `query`: every word, ignoring case, over label, text, caption and name, on screen; no match is a result                                                                  | Exists; whole page with Q1            | P5: matching by words costs no model call and gives the same answer every time; the calling agent is the model. Behaviour 1                            |
| **Form fill.** `form_input`: one field a call; text, select, checkbox, radio, text area; sets a state and reports the previous one                                      | `vimma_fill`: up to 32 fields a call, the same kinds; reports the values the page put back                                                                                                | Exists; extend the select refusal     | Behaviour 5. Fills go through `setUserInput` ([mcp-forms](mcp-forms.md) F12)                                                                           |
| **Typing.** `type` sends text to the focused element, also inside a frame's rich text editor                                                                            | Rich text editors and key-only widgets are not filled                                                                                                                                     | Open: Q2                              |                                                                                                                                                        |
| **`key`.** Any key or chord to the page                                                                                                                                 | `vimma_keys` runs Vimma's own page keys; the page sees no key press ([mcp-drive](mcp-drive.md) D9)                                                                                        | Open: Q3                              |                                                                                                                                                        |
| **`scroll`**, by ticks, returning a screenshot                                                                                                                          | `vimma_keys` (`j`, `d`, `G`, counts), returning where the page is scrolled to                                                                                                             | Exists; the image not                 | P7                                                                                                                                                     |
| **`scroll_to`** an element                                                                                                                                              | Find a text with `vimma_keys` (`/text`); every listed element is on screen already                                                                                                        | Extend, with Q1                       | It is needed only once an element off screen can be named                                                                                              |
| **`hover`**, by ref or coordinate                                                                                                                                       | `vimma_hover` by label, held until released                                                                                                                                               | Exists                                |                                                                                                                                                        |
| **`double_click`, `triple_click`, `right_click`**                                                                                                                       | None                                                                                                                                                                                      | Open: Q4                              |                                                                                                                                                        |
| **`left_click_drag`**                                                                                                                                                   | None                                                                                                                                                                                      | Open: Q4                              |                                                                                                                                                        |
| **`zoom`**, an image of a region                                                                                                                                        | A whole-viewport image, at most 1,024 or 1,280 pixels wide                                                                                                                                | Extend                                | Behaviour 9: by label, since a label is what the agent already holds                                                                                   |
| **`wait`**, a number of seconds                                                                                                                                         | A step answers once the page has settled ([mcp-forms](mcp-forms.md) F11); no wait of its own                                                                                              | New                                   | Behaviour 10: a condition, so the agent does not guess a duration                                                                                      |
| **Screenshots.** On request, and after every scroll, and with some batch failures; JPEG with a pointer drawn                                                            | On request only; labels drawn on request; refused while a password or card value shows                                                                                                    | Exists                                | P7                                                                                                                                                     |
| **Console.** `read_console_messages` with `pattern`, `onlyErrors`, `limit`, `clear`; all levels                                                                         | `vimma_console`: errors and warnings, newest first, `since`                                                                                                                               | Extend                                | Behaviour 11, P9                                                                                                                                       |
| **Network.** `read_network_requests` with `urlPattern` and `limit`: address, method, status; recorded from the first call on                                            | `vimma_console` lists failed requests, the last 100 a tab, recorded while agents are on                                                                                                   | Extend, with Q5                       | Behaviour 11, P9                                                                                                                                       |
| **Value redaction.** A hidden input's value reads `[value redacted]`                                                                                                    | Sensitive fields are listed without a value and never filled ([mcp-forms](mcp-forms.md) F6)                                                                                               | Exists; extend to console and network | P9                                                                                                                                                     |
| **Tabs.** A context call lists the session's tab group; create; close; `navigate` with a URL, `back` or `forward`                                                       | `vimma_tabs`, `vimma_open` (a new tab, or `tab`), `vimma_close_tab`, `vimma_keys` `H` and `L`                                                                                             | Exists                                |                                                                                                                                                        |
| **A tab list after every result**                                                                                                                                       | A step's result gives the page it left the tab on                                                                                                                                         | Not                                   | It repeats on every call what one `vimma_tabs` call gives, and an agent works in one tab ([vimma-mcp](vimma-mcp.md) 47)                                |
| **The user's own tabs and logins**                                                                                                                                      | Never reached; a shared tab is reopened signed out ([vimma-mcp](vimma-mcp.md) 11)                                                                                                         | Not                                   | P2                                                                                                                                                     |
| **Batch.** `browser_batch`: steps in order, stop at the first error; three failure formats, one of which drops earlier images                                           | None                                                                                                                                                                                      | New                                   | #2581, behaviour 12, P10                                                                                                                               |
| **GIF recording and saving a screenshot to disk**                                                                                                                       | None; an image is returned to the agent only                                                                                                                                              | Open: Q6                              |                                                                                                                                                        |
| **File upload.** `file_upload` with local paths; `upload_image` with an earlier screenshot                                                                              | File fields are never filled ([mcp-forms](mcp-forms.md) F13)                                                                                                                              | Open: Q7                              |                                                                                                                                                        |
| **`resize_window`**                                                                                                                                                     | None                                                                                                                                                                                      | Open: Q8                              |                                                                                                                                                        |
| **`javascript_tool`**, any expression in the page                                                                                                                       | `vimma_bookmarklet`: one of the user's own bookmarklets by title, off by default, asked every time                                                                                        | Not; a bounded reader is Q9           | P8                                                                                                                                                     |
| **Plan approval** before acting, in the mode that asks                                                                                                                  | The first call's question; the task's sites ([agent-task-sites](agent-task-sites.md))                                                                                                     | Open: Q10                             |                                                                                                                                                        |
| **Per-site permission**, once or always, and a page of approved sites with history                                                                                      | A grant per agent session, never written to disk; `y allow this site` for the grant; `:mcp log`                                                                                           | New review page; "always" is Q11      | Behaviour 14                                                                                                                                           |
| **Visual indicator** in the page while the agent works, and a pointer that moves                                                                                        | `◇ agent granted` in the status bar and a notice per call                                                                                                                                 | New, outside the page; Q12            | Behaviour 13, P11                                                                                                                                      |
| **Stop key**                                                                                                                                                            | `ctrl+b shift+a` with no question waiting ends every grant and stops the built-in agent's tasks; `x` mutes an agent                                                                       | Exists                                |                                                                                                                                                        |
| **Shortcuts and saved workflows**                                                                                                                                       | The agent tool's own (skills, slash commands); [recorded APIs](recorded-apis.md) for a task that repeats                                                                                  | Open: Q13                             |                                                                                                                                                        |
| **Classifiers** on content and on actions                                                                                                                               | None                                                                                                                                                                                      | Not                                   | P12                                                                                                                                                    |
| **Several browsers** (`list_connected_browsers`, `select_browser`, `switch_browser`)                                                                                    | One profile per `vimma-ctl mcp` process (`VIMMA_PROFILE`)                                                                                                                                 | Not                                   | The agent tool's MCP configuration already chooses the profile                                                                                         |
| **Dialogs** of the page                                                                                                                                                 | The agent learns the text; only the user answers ([mcp-forms](mcp-forms.md) F11)                                                                                                          | Exists                                |                                                                                                                                                        |
| **Downloads** ask                                                                                                                                                       | Ask, are kept in the agent download folder and are never opened ([vimma-mcp](vimma-mcp.md) 31)                                                                                            | Exists                                |                                                                                                                                                        |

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
   fixed facts about one element is Q9.
9. **Console and request reads redact values.** In every `vimma_console` result, the value of an
   address's query parameter whose name says it is a secret (`token`, `key`, `secret`, `password`,
   `auth`, `session`, `signature`, `code` and names that contain them), and any run of text shaped
   like a bearer token or a JSON Web Token in a message or an address, is replaced by
   `[redacted]`, because these results go to the agent's model provider and such a value gives
   access to an account. Request and response headers and bodies are never returned, since they
   hold cookies and the user's data. The match is by shape and name, so a secret under another
   name passes; the result's untrusted-content note keeps saying so.
10. **A batch is a list of ordinary calls.** `vimma_batch` gives each step to the gate exactly as
    a call of its own, counts it against the same rates and logs it as its own row, because a
    batch that asked once for all its steps would be a way around every question. It stops at the
    first step that fails, is denied or would ask a checkpoint the user refuses, and returns all
    earlier results. Its limits and the tools it refuses are settled with #2581.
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

## Security and privacy

- **No new reach.** Nothing here reaches outside the agent workspace, runs code in a page, or
  changes what a grant leaves asked (P2, P8).
- **More to read under a grant.** `requests: "all"` and the added console levels give an agent
  more of what a page did. They are covered by a grant as `vimma_console` is, with P9's
  redaction, and Q5 asks whether successful requests belong there at all.
- **Waiting is a read.** `vimma_wait` tells the agent whether a text is on the page, so it is
  asked, granted and logged as `vimma_read_page` is, and counts against its own rate.
- **A crop is a screenshot.** `vimma_screenshot` with `label` is refused in every case in which
  the whole screenshot is ([mcp-forms](mcp-forms.md) F21), since the secret may be inside or
  beside the box.
- **A batch changes speed, not permission** (P10). A page that misleads an agent gets more steps
  per model turn, so the batch's step limit and the existing rates are what bound it.
- **Every open question that adds an action** (Q2, Q3, Q4, Q7) needs its own threat review and
  rules in `docs/security/12-agents-mcp.md` before it is built, and a review by a session that
  did not write the change.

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
  cases that must pass through unchanged (behaviour 11); the batch's stop rules (behaviour 12).
- mochitest (`tests/browser/browser_vimma_agent_parity_*.ts`): `activate_refuses_hidden_element`,
  `hover_refuses_hidden_element` and `fill_refuses_hidden_field`, on a page that hides the
  element after the list (behaviour 4); `elements_counts_off_screen` (behaviour 8);
  `screenshot_of_label_is_cropped` and `screenshot_of_label_refused_beside_password`
  (behaviour 9); `wait_returns_on_text`, `wait_returns_on_element` and `wait_times_out_as_result`
  (behaviour 10); `console_pattern_limit_levels` and `console_requests_all_redacts`
  (behaviour 11); `batch_keeps_earlier_results_on_denial` (behaviour 12);
  `tab_marks_agent_at_work` and `mark_is_outside_the_page` (behaviour 13); `mcp_sites_lists_and_ends`
  (behaviour 14).
- e2e (`tests/e2e`): the tab mark and `:mcp sites` as screenshots, with the Omarchy theme and a
  stock theme.

## Docs and changelog

- `docs/guide.md`, under "Agent workspace": "Listing a page's buttons and fields" (the off-screen
  count), "Seeing a page" (`label`), a new "Waiting for a page", "Reading a page's errors" (the
  filters, all requests, redaction), a new "Several steps in one call", "Answering an agent" (the
  tab mark) and "The `:mcp` commands" (`:mcp sites`). "When to use Playwright instead" keeps
  whatever the open questions leave out.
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

| #   | Delivery                                                                                              | Gain                                      | Effort | Security-sensitive           | Waits for |
| --- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------ | ---------------------------- | --------- |
| 1   | One refusal wording, the select refusal with its options, hidden elements refused (behaviours 2 to 5) | Fewer wasted steps, no false successes    | Small  | No: it only refuses more     |           |
| 2   | The off-screen count of `vimma_elements` (#2580, behaviour 8)                                         | No blind scrolling                        | Small  | No: a count only             |           |
| 3   | `vimma_screenshot` with `label` (behaviour 9)                                                         | Cheaper looks at one element              | Small  | Yes: a new way to an image   |           |
| 4   | `vimma_wait` (behaviour 10)                                                                           | No polling on slow pages                  | Small  | Yes: a read                  |           |
| 5   | `vimma_console`: `pattern`, `limit`, `levels`, and redaction (behaviour 11, P9)                       | Usable for debugging a web app            | Medium | Yes                          |           |
| 6   | The tab mark and the status bar segment (behaviour 13)                                                | The user sees where an agent acts         | Medium | Yes: the gate's interface    | Q12       |
| 7   | `:mcp sites` (behaviour 14)                                                                           | The user sees and ends what they allowed  | Medium | Yes: the gate's interface    |           |
| 8   | `vimma_batch` (#2581, behaviour 12)                                                                   | Fewer round trips on routine pages        | Large  | Yes                          | #2581     |
| 9   | `vimma_console` with `requests: "all"`                                                                | The calls a page made                     | Small  | Yes                          | Q5        |
| 10  | Whole-page `query`, and scrolling a label into view                                                   | One call to find a control anywhere       | Medium | Yes: more of the page listed | Q1        |
| 11  | Text into rich text editors                                                                           | Editors and chat boxes work               | Large  | Yes                          | Q2        |
| 12  | The bounded element reader                                                                            | Layout and state questions without script | Medium | Yes                          | Q9        |
| 13  | Plan approval                                                                                         | One question in place of several          | Large  | Yes                          | Q10       |
| 14  | Double-click and drag; page keys; saving an image; file upload; viewport size                         | Each a narrower case                      | Varies | Yes                          | Q3 to Q8  |

Each delivery updates the guide, the security page and the tool fixture in its own pull request,
and the last one sets this spec to `implemented`. Deliveries 1 to 5 and 7 need no answer below.

## Open questions

Each answer moves into Design as a decision with its reason.

**Q1. May `vimma_elements` with a `query` list elements that are off screen?** Today the list is
the viewport, as the user's own hints are.

- (a) No: the agent scrolls and lists again, helped by #2580's count.
- (b) Yes, with a `query` only: matches anywhere in the page, each marked `"offscreen": true`, at
  most 50, and `vimma_activate`, `vimma_fill` and a new scroll-into-view take their labels. A
  plain list stays the viewport.
- (c) Yes, always: the whole page, capped.
- Recommendation: (b), because a query keeps the result small and "find the submit button" then
  takes one call on a long page; (c) would bring back the large lists that
  [agent-speed](agent-speed.md) removed. Hidden elements stay unlisted in every option.

**Q2. May an agent put text into a rich text editor?** `vimma_fill` skips them
([mcp-forms](mcp-forms.md) F13), so mail composers, chat boxes and issue editors cannot be used.

- (a) No: such pages stay the user's to type in.
- (b) Yes, as an insertion: `vimma_fill` sets the text of a labelled editable element through the
  editor's own insert-text path, with no key events and no focus kept, and the text counts as
  typed text for the send question ([agent-typed-sends](agent-typed-sends.md)).
- (c) Yes, as key presses to the focused element.
- Recommendation: (b), because it covers the common case while the page still sees no key the
  user did not press, and the send checkpoint already knows what the agent typed. How Firefox's
  editor is driven from a background tab was not checked and is the first task of the delivery.

**Q3. May an agent send a fixed set of key presses to a labelled element?** Some widgets react
only to keys: `Enter` in a search or chat box, `Escape` to close a layer, arrows in a list box.

- (a) No ([mcp-drive](mcp-drive.md) D9 as it stands).
- (b) A fixed set (`Enter`, `Escape`, `Tab`, the arrows, `Space`), sent to one labelled element,
  never text and never with a modifier; `Enter` in a form's field is asked as that form's
  submission.
- (c) Any key or chord.
- Recommendation: (b) after Q2 is built, because the set covers the widgets seen in practice and
  cannot type; (c) would let a page's shortcuts do what a click would be asked about.

**Q4. Double-click and drag.**

- (a) Neither.
- (b) `count: 2` on `vimma_activate` for a double-click; no drag.
- (c) Both, the drag from one label to another, never by coordinates.
- Recommendation: (b) now and (c) when a task needs it, because a double-click is one event more
  on a path that exists, while a drag needs synthesised pointer events that
  [mcp-forms](mcp-forms.md) F8 chose not to send for clicks. Right-click and triple-click are
  left out: the context menu is the browser's own interface, and selection has `vimma_keys`' find.

**Q5. Should `vimma_console` list requests that succeeded?**

- (a) No: failed requests only, as today.
- (b) Yes, on request (`requests: "all"`): method, status, type and the redacted address of the
  last 100 requests of the tab, never headers or bodies.
- Recommendation: (b), because "which calls did this page make" is the first question when
  debugging a web app, and the addresses are ones the agent could mostly read from the page
  already; P9's redaction applies.

**Q6. Saving what the agent sees: an image file, or a recording.**

- (a) Neither: the image goes to the agent, whose tool may save it.
- (b) `save_as` on `vimma_screenshot`: a PNG in the agent download folder, after a question each
  time, as a file the built-in agent saves asks ([agent-export](agent-export.md)).
- (c) (b), and a recording of a task as numbered images in that folder.
- (d) An animated GIF, as Claude in Chrome makes.
- Recommendation: (b), because a saved image for a bug report is the common need and the
  question and folder exist; a GIF needs an encoder Vimma does not have, and no new dependency is
  worth it for this.

**Q7. File upload.** File fields are never filled today.

- (a) Keep refusing; the user chooses the file.
- (b) Allow a file from one folder the user names in `config.toml` (off by default), each upload
  a checkpoint that asks every time and names the file, its size and the site.
- (c) Any path the agent gives, with the same checkpoint.
- Recommendation: (a) for now and (b) if tasks need it, because an upload sends a local file to
  a site, the one thing the agent workspace otherwise cannot do, and (c) would make every file
  the user can read one question away from a page.

**Q8. Viewport size for responsive testing.**

- (a) No: an agent tab has the size of the user's window, and resizing that window is not an
  agent's to do; testing a layout at several sizes is a case for Playwright (`docs/guide.md`,
  "When to use Playwright instead").
- (b) A per-tab viewport through Firefox's Responsive Design Mode. Whether it works in a
  background tab was not checked.
- Recommendation: (a), because the need is a developer's test run rather than a task in the
  user's browser.

**Q9. A bounded reader in place of a JavaScript tool.** Agents use page script mostly to ask
small questions: is this element visible, what is its size, which class or attribute does it
have, how many elements match.

- (a) Nothing: `vimma_elements`, `vimma_read_page` and `vimma_screenshot` are the readers.
- (b) `vimma_inspect` with a label: the element's tag, a fixed list of attributes (`id`, `class`,
  `role`, `aria-*`, `href`, `type`, `name`, `disabled`), its box, whether it is visible, and a
  fixed list of computed styles (`display`, `visibility`, `color`, `background-color`,
  `font-size`); never a value of a sensitive field, and no expression of the agent's.
- (c) (b), and a count for a CSS selector the agent writes.
- Recommendation: (b), because it answers the layout and state questions with a fixed, reviewable
  set of facts and runs no code of the agent's (P8); a selector in (c) is harmless to evaluate
  but invites using it as an addressing scheme beside labels (P3).

**Q10. Plan approval.** An MCP agent's sites are learned one question at a time
([agent-task-sites](agent-task-sites.md)), since Vimma does not see the user's message to the
agent tool.

- (a) As today.
- (b) `vimma_plan`: the agent states its task in one line and the sites it will use; the question
  shows them as the agent's claim, and `y` or `a` answers as the first call's question does and
  adds those sites to the task's sites. Checkpoints are unchanged.
- (c) (b), and steps outside the plan are refused rather than asked.
- Recommendation: (b), because one question up front replaces several during the task and the
  user sees the sites before anything opens; (c) would need Vimma to judge whether a step fits a
  plan written in prose.

**Q11. A site allowed for good.** Claude in Chrome can allow a site always; Vimma writes no grant
to disk ([vimma-mcp](vimma-mcp.md) 22).

- (a) No: an allowance ends with the agent's session, and `:mcp sites` shows what is in force.
- (b) Sites the user lists in `config.toml` (`[mcp] sites`) start every task's site list, so they
  never raise the site question; they give no grant.
- (c) A stored "always allow this agent on this site".
- Recommendation: (b), because the file is the user's own statement and only removes the site
  question; (c) would let any later program that names itself as that agent act without a
  question, since the name is the agent's claim (`docs/guide.md`, "What Vimma protects").

**Q12. How the tab shows an agent at work.**

- (a) The mark in the tab line and the status bar segment only (behaviour 13).
- (b) (a), and an outline around the element last acted on, drawn by Vimma over the content area
  while the user views the tab, until the next action.
- (c) (b), with a pointer that moves between elements.
- Recommendation: (a) first and (b) once it can be drawn where the page cannot reach it, because
  the user's question is "is something acting here, and who"; a moving pointer is an animation,
  which Vimma's interface avoids (`docs/guide.md`, "Accessibility").

**Q13. Saved prompts.** Claude in Chrome has shortcuts for prompts the user repeats.

- (a) Nothing in Vimma: the agent tool has its own (skills and slash commands), and Vimma's own
  agent brings back earlier messages with `ctrl+p`.
- (b) `vimma-ctl mcp` serves the user's prompts from `config.toml` through MCP's prompts
  capability.
- Recommendation: (a), because a prompt belongs to the tool the user types it in, and a second
  place to keep them would have to be kept in step with the first.

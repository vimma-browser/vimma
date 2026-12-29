# Spec: agent-browser-parity-2

Status: accepted (deliveries 1 to 6 built, delivery 4 but for behaviour 17: widgets listed and
staying listed, state fields and kinds, image names and `image`, regions and their images; the
wait's conditions, its list and read, and behaviour 22; the guide's paragraph) · Area:
`tools/vimma-ctl` (`src/mcp/`: the tool list, the argument checks, the results and `INSTRUCTIONS`;
`tests/fixtures/mcp/tools-list.json`); `packages/vimma-core/src/agent/`
(`agent-element.ts`, `agent-results.ts`, `agent-wait.ts`, `agent-tools-data.ts`);
`src/browser/base/content/vimma/` (`actors/agent-fields.mts`, `actors/agent-page.mts`,
`actors/hint-collect.mts`, `ctl/agent-page-commands.mts`, `ctl/AgentShot.sys.mts`,
`ctl/AgentAct.sys.mts`); `docs/guide.md`, `docs/security/12-agents-mcp.md`, `docs/limits.md` ·
Upstream patches: none · ADR: [ADR-019](../adr/019-agents-over-mcp.md) (unchanged). No new
dependency.

Issue: [#2623](https://github.com/vimma-browser/vimma/issues/2623)

Builds on [agent-browser-parity](agent-browser-parity.md), which is implemented and stays as it
is; its decisions are cited as "P1", "P2" and so on, and its behaviours as "parity behaviour N".
This spec's decisions are cited by their number in Design. The security rules "M25", "M98" and
so on are those of [docs/security/12-agents-mcp.md](../security/12-agents-mcp.md).

## Summary

An agent that works a custom widget, such as a list box driven by the arrow keys, sees the widget
and its state in `vimma_elements` after every step, instead of reading each option with a call of
its own. It finds a link or a button that shows only an image by the image's name, waits for
something to change or go away without guessing the text that comes next, and gets an image of a
figure or a table that is not a control. The guide says which agent tools work in a tab that is
not shown. Each of these cost an agent extra calls in a measured run; none adds a way to act on a
page.

## Problem

A measurement of the agent tools on eight read-only tasks (Research) found five gaps, all in
what an agent can see or name, and one fact the guide does not state:

- **A widget drops out of the list.** On a list box that takes arrow keys, the list box itself
  (a `ul` with `role="listbox"` and the caption "Transuranium elements:") was in the first
  `vimma_elements` list and in none after the first key press, so a query for its caption found
  nothing and the agent sent the later keys to an option, from which they reached the list box
  only because the page's handler caught them there.
- **The list gives no widget state.** An element with `role="option"` is listed as
  `"kind": "click"`, as any clickable `div` is, with nothing that says whether it is selected.
  Checking the result of each key took one `vimma_inspect` call per option. The task took 13 and
  17 calls in two runs, against 2 to 5 for each of the other seven tasks.
- **An image-only link has no name to query.** A link that holds only an image matched no
  `query` for its image's file name, and the agent listed every link with `hrefs: true` to find
  it.
- **A wait needs the text in advance.** `vimma_wait` waits for a text or an element to appear.
  An agent that pressed a button and waited for the result had to guess the words the page would
  show, and there is no way to wait for a busy indicator to end or for one element to change.
- **Only a listed element can be cropped.** `vimma_screenshot` with `label` gives an image of one
  element, but only what `vimma_elements` lists has a label, and it lists controls. A figure, a
  table or an article's summary box has none.
- **The guide does not say what works out of view.** Each tool's section says "in the
  background" for itself, but nothing tells a reader in one place that an agent's tab need not
  be the one shown.

Three faults found by the same measurement are fixed apart from this spec and are not covered
here: a key or click that changes only a widget's state reported that nothing changed (#2618), a
query that matched nothing dropped the earlier list's labels (#2619), and an off-screen count
that named elements no scrolling reaches (#2620).

## Behaviour

What an agent, and the user reading its questions, can observe once the deliveries are in.

### Widgets in the element list

1. `vimma_elements` **must** list a widget that takes keys, with a label: an element with the
   role `listbox`, `menu`, `menubar`, `tablist`, `tree`, `radiogroup`, `combobox` or `slider`
   that can take the focus or carries `aria-activedescendant`. Its `caption` is its accessible
   label (`aria-labelledby`, else `aria-label`), and its `text` is empty when it has entries of
   its own in the list, so that a list box does not repeat every option's text.
2. A listed widget **must** stay in the list, findable by a `query` for its caption, for as long
   as it is in the page and rendered, whatever a key, a click or the page's script changes in
   its text, its entries or its state. In a repeated list it keeps its label
   ([agent-speed](agent-speed.md) decision 4), and its line is given again when its state
   changed.
3. `vimma_elements` **must** give the state of what it lists, from a fixed set of fields and only
   when the page states it:
   - `selected` (`true` or `false`) for an element with `aria-selected`;
   - `expanded` (`true` or `false`) for an element with `aria-expanded`;
   - `pressed` (`true`, `false` or `"mixed"`) for an element with `aria-pressed`;
   - `checked` also as `"mixed"` for `aria-checked="mixed"` (today `true` or `false` only);
   - `active: true` for the entry its widget's `aria-activedescendant` names;
   - `disabled: true` also for `aria-disabled="true"`;
   - `value`, `min` and `max`, as numbers, for a `slider`, from `aria-valuenow`, `aria-valuemin`
     and `aria-valuemax`.
4. An entry and a widget are listed with a kind that says what they are: `option` (the roles
   `option` and `treeitem`), `tab`, `menuitem`, `slider`, and `widget` for the other widgets of
   behaviour 1, each with a `role` field holding its role. `kinds` takes the new values. The
   roles that list as `checkbox`, `radio`, `button` and `link` today keep those kinds.
5. A sensitive field (M27) **must** get none of the state fields of behaviour 3, and an element
   with the role `spinbutton`, `textbox` or `searchbox` no `value`.

### Images as names

6. A link, a button or another listed element that shows no text of its own **must** have a
   `text` in the list, from the first of these that is not empty: its accessible label, its
   `title`, the `alt`, accessible label and `title` of the images inside it (an `img`, an
   `input type="image"`, an `svg` with a `title` child or an accessible label, an element with
   `role="img"`), each image once and in document order.
7. Such an element **must** also carry `image`, the file name of its first image: the last path
   segment of the image's address, without query and fragment, percent-decoded, at most 64
   characters, and only for an `http` or `https` address. A `query` matches `image` as it
   matches `text`, `caption` and `name`.

Behaviour 18 belongs with these two; it is numbered last because the numbers are cited.

### Waiting for a change

8. `vimma_wait` takes `text_gone`: the wait ends when the text is not on the page, by the same
   comparison and in the same part of the page as `text` (parity behaviour 10). A text that is
   not on the page when the wait starts ends it at once, and the result says that it was absent
   from the start.
9. `vimma_wait` takes `query_gone`: the wait ends when no element on screen matches the query,
   with the same answer at the start as behaviour 8.
10. `vimma_wait` takes `changes`, a label of the agent's current `vimma_elements` list: the wait
    ends when that element's line, as the list would give it now (its `text`, `caption` and the
    state fields of behaviour 3), differs from its line when the wait started, or when the page
    removed or hid the element. A sensitive field's label is refused.
11. A call may name several of `text`, `query`, `text_gone`, `query_gone` and `changes`; the wait
    ends at the first that holds, and the result names it. The result **must** carry what a wait
    carries today (M98): the page's address and title, which condition held or that the time ran
    out, and the time waited; for `changes`, also which of the fields named in behaviour 10
    changed, by name, never their contents. Running out of time stays a result, not an error.
    `vimma_wait` also takes `read: true` and `elements: true`, as `vimma_activate` does: when a
    condition held, the result carries the page's overview or its new element list as well,
    made, asked and granted as `vimma_read_page` and `vimma_elements` are. A wait without them
    **must** return no page text, and a wait that ran out of time **must** return neither.

### Images of a region

12. `vimma_elements` with `kinds` holding `region` also lists the regions on screen, each with a
    label and the kind `region`: a `figure`, a `table`, an `img`, `svg`, `canvas` or `video`
    that is not inside a listed element (behaviour 21 narrows this), and an element with the
    role `figure`, `img`, `table` or `region`, when its box is at least 48 by 48 CSS pixels. A region's `text` is its caption
    (a `figcaption`, a table's `caption`, an `alt` or its accessible label), else its first
    heading or header cell, at most 200 characters; never its body text. A list without `region`
    in `kinds` holds no region, and a `query` finds a region only when `kinds` holds `region`.
13. `vimma_screenshot` with a region's label returns an image of that region's box with the
    margin of an element's crop, under every refusal of a whole screenshot
    ([mcp-forms](mcp-forms.md) F21) and of a label's crop (parity behaviour 9).
    `vimma_inspect` and `vimma_keys` with `label` take a region's label too.
14. `vimma_activate`, `vimma_fill`, `vimma_hover` and `vimma_press` **must** refuse a region's
    label, in the one refusal form (parity behaviour 2), saying that it names a region and that
    `vimma_elements` without `region` lists what can be acted on.
15. A region larger than the viewport is drawn as the part of it that is on screen, and the
    result says so in one bracketed line that names `vimma_keys` with the label as the way to
    see the rest (parity behaviour 6).

### Telling nameless elements apart

These three belong with the region images; they are numbered after 18 because the numbers are
cited.

19. A listed element that shows no name, whose caption is Vimma's description of it (its role or
    element name, its place among the alike ones and its size), **must** also carry `at`, its
    box on screen: four whole numbers, x, y, width and height in CSS pixels of the top frame's
    viewport, as `vimma_inspect` gives a box. No tool takes `at`, or any coordinate, as input.
20. `vimma_screenshot` **must** take `label` together with `labels: true`: the image of that
    element's box, as behaviour 13 gives it, with the labels of the listed elements whose
    centre is inside that box drawn at their top left corners, at least at the size of the
    user's hints, and no other label. The result says how many it drew. It is refused whenever
    the crop alone would be, and a list that is stale for drawing labels (the page scrolled
    since, or the list is over 2 minutes old) refuses it rather than drawing none.
21. A graphic inside a listed element **must** be a region when that element holds another
    listed element: a board, a canvas wrapper or a list box drawn as a picture, whose parts are
    listed. A graphic inside a listed element that holds no other listed element, such as an
    image inside a link or a button, stays out of the list of regions, and so does a graphic or a
    table inside a `figure`, a `table` or another graphic that is a region. A table's region box
    holds its caption.

### The guide

16. `docs/guide.md`, under "Agent workspace", says in one place that an agent's tools work in a
    tab that is not the one shown, lists the tools this holds for, and says what was not checked.

### A lost answer

17. When `vimma-ctl mcp` gets no answer to a call that acts on a page (`vimma_activate`,
    `vimma_fill`, `vimma_press`, `vimma_hover`, `vimma_keys`, or a `vimma_batch` step that is one
    of them), because its own wait ended or the connection to Vimma closed after the request was
    sent, the result **must** say that the step may have run: check before retrying. It names
    the check, `vimma_elements` or `vimma_read_page` on that tab, and **must not** say that the
    call was denied or tell the agent to try again. A call that was never sent keeps its wording,
    which says that nothing ran.

### Names of svg shapes

18. A listed svg element that shows no text of its own and has no `aria-label` or `title`
    attribute **must** have a `text` from its own `title` child, else from the accessible label,
    `title` attribute or `title` child of the nearest `g` it is in, within the same drawing, and
    never from a group further up or from the drawing's own `title`.

### A list that waits for the page

22. A step asked for its element list (`vimma_open`, `vimma_activate` and `vimma_press` with
    `elements: true`) **must** make the list only once the page has settled after the step: no
    change for `listQuiet` (1.1 s) since its last change, counted from the step's own wait for
    the page when there was one, or none at all for `listStill` (0.3 s), and no request open
    that it started since the step began; at most `listBusy` (2.5 s) more than the step took
    before. A page that is still changing then is listed as it is. The list, its question, its
    rate and its result are otherwise unchanged. (Since changed: added after acceptance, with
    delivery 4; decision 28.)

## Research

- **The measurement.** In December 2026 the agent tools of Vimma's `main` after
  [agent-browser-parity](agent-browser-parity.md)'s last delivery (commit `3a260f48`) and the
  Claude in Chrome extension were each given the same eight read-only tasks on public pages by
  the same model with the same prompt, with no tool but the one browser's. Tool calls and errors
  were counted from the sessions' logs. One run per task and side, two for Vimma's list box
  task. Vimma answered all eight in 42 calls with 1 error; the extension answered five outright
  and two more after retries, in 70 calls with 20 errors, in a Chrome window that was partly
  hidden, which probably caused its failed captures. The design rests on what the tools
  returned; the extension's code was not read.
- **The list box task.** The page was the W3C ARIA Authoring Practices Guide's scrollable list
  box example. Both runs showed the widget missing from every list after the first key, and
  options listed as `"kind": "click"` with no state. The extension's page read showed no
  selected state either.
- **Why a list box has no label.** The element walk that the user's hints and the agent's list
  share gives a target found only because it can take the focus no label when it holds an entry
  of a list (`[role=option]`, `menuitem`, `treeitem`, `tab`), because for a person choosing a
  hint the wrapper is not a control (`src/browser/base/content/vimma/actors/hint-collect.mts`,
  the comment on `FOCUSABLE` and `ENTRIES`). That explains the widget's absence. Why it was in
  the first list of the measured page was not established, and is the first thing delivery 1's
  failing test pins down.
- **What kinds exist.** `kindOf` and `ROLE_KINDS` in
  `src/browser/base/content/vimma/actors/agent-fields.mts` map the roles `button`, `link`,
  `checkbox`, `switch`, `menuitemcheckbox`, `radio` and `menuitemradio` to a kind, and every
  other role to `click`. `checked` is the only state read from ARIA
  (`describeAgentElements`, same file).
- **What names an image link today.** An element's text is its rendered text, else its
  `aria-label`, else its `title`, else the `alt` of the first `img[alt]` inside it (`linkText`
  in `hint-collect.mts`). An image with an empty `alt`, an `svg`, the image's own `title` and
  its file name give nothing. The measured link held an image whose file name the agent knew
  from the page's text; the image's `alt` on that page was not recorded.
- **What a name is read by.** The payment check reads a target's accessible label so that the
  model is never shown a name that the checkpoint does not read (the comment on `ariaLabelOf`
  in `agent-fields.mts`; [mcp-checkpoints](mcp-checkpoints.md) C6). Whether the payment and send
  checks read an inner image's `alt` today was not checked.
- **What a wait does today.** `vimma_wait` looks at the page every 250 ms for at most 30 s
  (`AGENT_WAIT_FOR` in `packages/vimma-core/src/agent/agent-wait.ts`), keeps nothing, and returns
  no page text (M98).
- **What an inspect leaves out.** `vimma_inspect` gives a sensitive field no `aria-value*`
  attribute, because it holds the control's current value, and names a custom widget with
  `role="textbox"` as outside its sensitive-field test (M105).
- **Hover-only elements are a precedent** for a kind that is listed only on request:
  `kinds` with `hover` ([hover](hover.md) decision 10).
- **What a lost answer says today.** `vimma-ctl mcp` words a lost answer as "may have been
  made: do not send any of them again before a read shows that they were not" for
  `vimma_api_call` alone (`tools/vimma-ctl/src/mcp/render.rs`, `tool_result`, the
  `Failure::NoAnswer` arm for `ToolCall::ApiCall` and `ToolCall::ApiBatch`). For every other
  tool, `failure_text_of` in the same file says "Vimma did not answer within N s; treated as
  denied." when `vimma-ctl`'s wait ends, and "the connection to Vimma closed before it answered
  (…): try again if Vimma is still running" when the connection closes. Neither separates a
  click that did not run from one that ran and whose answer was lost, and the second invites a
  second click. Vimma's own agent calls the commands inside the browser's process
  ([builtin-agent](builtin-agent.md)), with no socket to lose an answer on; the 5 s limit for a
  page's process (`answered`, `ctl/agent-waits.mts`) is used by reads only
  (`ctl/agent-page-commands.mts`). Checked at commit `3f122cdc`.
- **A visual editor's board.** In December 2026 a keycap design tool was read through Vimma's
  agent tools: its board is one inline `svg` of 68 keys with no text, title or label, each a
  shape with a click listener of its own, under a container that listens for panning and
  zooming. Once the keys were listed ([m1-hints](m1-hints.md), "Follow-up: parts of a listening
  container"), the model still had to tell 68 lines of `rect 3 of 68, 54×54 px` apart, and the
  whole-viewport screenshot, shrunk to 1,024 pixels wide, drew 68 labels too small to read.
  Under behaviour 12 as first written, the board's `svg` could not be a region while its
  container was listed.
- **Not checked.** Whether the agent tools work while Vimma's window is minimised or wholly
  covered by another window: the measurement ran Vimma under Xvfb with its window shown. No
  claim about Firefox's engine is made here; each delivery that depends on one (how a region
  larger than the viewport is drawn, when `aria-activedescendant` changes are observed) cites
  the engine path and version in its pull request.

## Design

1. **Widgets are added to the agent's list only; the user's hints stay as they are.** The
   agent's list adds the widgets of behaviour 1 after the shared walk, because an agent sends a
   key to the widget (`vimma_press`), while a person's hint clicks, and a click on a list's
   wrapper does nothing a person wants. Rejected: giving wrappers a hint for everyone, because
   every menu and list on a page would gain a label that follows to nothing.
2. **A widget is listed by its role and its place in the page, not by its contents.** Whether a
   widget is listed depends on its role, on whether it can take the focus or names an active
   descendant, and on whether it is rendered, so that a key press that rewrites its entries or
   moves its active option cannot take it out of the list. Rejected: listing it only while it
   has the focus, because an agent's key focuses nothing (P16) and the agent needs the label
   before the first key.
3. **State is a fixed set of fields, each a boolean, a number or one fixed word.** The fields of
   behaviour 3 are read in the element's frame from the named attributes only and checked by the
   parent, which refuses a reply with any other state field or value shape, because a state
   that can only be `true`, `false`, `"mixed"` or a finite number gives a page no place to write
   words to the agent, and a fixed set can be reviewed. Rejected: passing every `aria-*`
   attribute into the list, because `vimma_inspect` already gives them for one element, and in
   a list of 200 lines they would undo [agent-speed](agent-speed.md)'s sizes.
4. **A field is given only when the page states it.** An element without `aria-selected` gets no
   `selected` field, since a missing attribute does not mean "not selected" for every role, and
   a line with no state costs nothing.
5. **A slider's value is its number, never its text.** `value`, `min` and `max` are parsed as
   finite numbers, and `aria-valuetext` is not read, because a number cannot carry an
   instruction, and the widget's own text is in the list already. A `spinbutton`, `textbox` or
   `searchbox` gets no `value`, because such a widget holds what a person types, which may be a
   one-time code or a card number that no field type marks as sensitive (M105's "not covered").
6. **Every name the list shows is a name the checkpoints read.** Each source of text that
   behaviour 6 adds is read by the payment check and the send check from the same function, so
   that an image-only button whose `alt` says "Place order" is asked as a payment, because a
   name shown to the model and not to the checkpoint is a way past it
   ([mcp-checkpoints](mcp-checkpoints.md) C6). The payment check reads an element's `image` as well, since the
   list shows it to the model. An accessible label that `aria-labelledby` gives stays the
   line's `caption`, as for every other target, where the query and the checks already read
   it, so that a line does not change shape for elements that were listed before.
7. **A file name is a fallback of its own field.** The file name goes in `image`, not in `text`,
   because `text` is what the page says the element is, and a file name such as `IMG_0412.jpg`
   says nothing; kept apart, an agent can weigh it. It is only the last path segment, without
   query and fragment and at most 64 characters, because an image's address may carry a signed
   token in its query, and a list's lines must stay short. Only an element that shows no text
   of its own carries it, because the measured miss was a query for the file name of an
   image-only link, and an element with text is found by that text. Rejected: the image's whole
   address, because `hrefs: true` exists for addresses and an image's address is no link.
   Rejected: `image` on every link and button that holds an image, because it adds a field to
   most lines of a shop's product grid. Rejected: no file name at all, because `alt`, `title`
   and accessible labels gave the measured link no name an agent could query.
8. **A wait's new conditions are arguments of `vimma_wait`, checked by the same looks.**
   `text_gone`, `query_gone` and `changes` use the wait's existing loop, its 250 ms period, its
   30 s limit, its one wait per connection and its rate (M98), because they are the same read
   asked the other way round. Each is an argument of its own, and a call may combine them with
   each other and with `text` and `query` (behaviour 11), so that one call can wait for "the
   busy indicator goes or the error appears". Rejected: a new tool, because it would need its
   own question, grant line and rate for the same reach. Rejected: one argument `until` with
   `appears` or `gone` applied to `text` and `query`, because it is shorter but a call could
   then not wait for one thing to go and another to appear.
9. **`changes` compares what the list shows, and says only which field changed.** The element's
   line is built by the list's own code at each look and compared in the parent, and the result
   names the changed fields (`text`, `selected`, and so on) without their contents, because a
   wait must tell the agent no more than an element list of the same page would (M98), and
   because the list's code never reads a sensitive value. A sensitive field's label is refused
   outright, because the moments at which such a field changes are the moments the user types
   in it.
10. **An absent text ends a `gone` wait at once, and says so.** The result tells "was never
    there" from "went away", because an agent that names the wrong words for a busy indicator
    would otherwise read an instant answer as "the page is ready".
11. **A region is a kind of its own, listed only on request.** Regions get labels through
    `kinds` with `region`, as hover-only elements do through `hover`
    ([hover](hover.md) decision 10), because a text page has a region for every picture and
    table, which would flood the default list, and an agent asks for regions only when its task
    needs an image of one. The label is an ordinary label of the list, so `vimma_screenshot`,
    `vimma_inspect` and `vimma_keys` take it with no new argument, and it is never a coordinate
    (P3); a label is what every other tool takes, and the region's box is known before the image
    is asked for. Rejected: a section number of `vimma_read_page`'s outline as an argument of
    `vimma_screenshot`, because a section runs from its heading to the next, is usually taller
    than the screen, and cannot name a figure inside it. Rejected: the container of a listed
    element a number of levels up, because the page's markup would decide what the agent gets,
    and the agent could not know it before the image.
12. **A region's label acts on nothing.** The action tools refuse it (behaviour 14), because the
    gate's question for a click names a control and the checkpoints read a control's form and
    text; a region has neither, and a click in the middle of a table is a click on whatever
    lies there, which is what P3 rules out.
13. **A region's image shows only what is on screen.** The crop is clipped to the viewport,
    because the refusal that protects a typed password or card number looks at the fields on
    screen ([mcp-forms](mcp-forms.md) F21), and an image that reached past the screen would show
    fields that check never saw. The result says in one line that the image is a part
    (behaviour 15), so that the agent still gets an image in one call and knows to scroll for
    the rest. Rejected: stitching a tall region from several captures, because each capture is a
    state of the page at another moment. Rejected: refusing a tall region and telling the agent
    to scroll, because the call would then return no image, although the part on screen can be
    drawn under the same check.
14. **A region's text is its caption, capped.** The list gives a region's caption, heading or
    header cell, at most 200 characters, and never its body, because the body of a table is
    page text that `vimma_read_page` already returns in bounded parts, and a region line that
    held it would make the list the largest read there is.
15. **The guide states what Vimma does, and names no other product.** Behaviour 16's paragraph
    lists Vimma's tools and the tests that show each one working in a tab that is not selected,
    because a comparison with another product was measured once, in one setup that probably
    disadvantaged it, and would be wrong after that product's next release. It claims nothing
    for a minimised or covered window until a test shows it.
16. **No feature flag.** Each delivery is complete and useful alone, so `main` stays releasable
    without one ([agent-browser-parity](agent-browser-parity.md) P13).
17. **Entries and widgets have kinds of their own, each with a role.** The kinds `option`, `tab`,
    `menuitem`, `slider` and `widget` of behaviour 4 replace `click` for these elements, and
    `role` holds the element's role from Vimma's fixed list, because the kind is the first thing
    an agent reads on a line, and the `kinds` filter is what keeps a list small:
    `kinds: ["option"]` lists a list box's options in one call. The cost is accepted: the `kinds`
    enum grows by five, and a call that asked for `click` to get options gets fewer lines.
    Rejected: keeping the kinds and adding only `role`, because options could then not be
    filtered and would still read as `click`. Rejected: one kind `widget` for entries and
    widgets alike, because a filter could then not tell a list box from its options.
18. **A widget that takes keys is in every list.** The widgets of behaviour 1 are listed without
    a `kinds` value that asks for them, because an agent does not know that it needs the widget
    until it sees it, and pages hold few of them, so the cost is one line for each widget on
    screen. Rejected: listing them only with `kinds` holding `widget`, as hover-only elements
    are, because the measured fault was an agent that had no label to send its keys to.
19. **A wait can return the page's overview or element list.** `vimma_wait` takes `read: true`
    and `elements: true` with the meaning and the rules they have on `vimma_activate`
    (behaviour 11, M98), because "wait, then read" is otherwise two calls for every wait, and
    the two arguments already exist on the action tools with their questions, grants and caps.
    The read is made by the handlers of `vimma_read_page` and `vimma_elements` after the wait
    ended, so that the wait's own looks still keep and return no page text. It is built with
    delivery 4, because the arguments change the wait's result shape, which that delivery
    defines. Rejected: a wait that only names the condition, because every caller would follow
    it with a read. Rejected: returning the changed element's new line, because it makes the
    wait a second, differently bounded list.
20. **The wait delivery is built first.** Delivery 4 comes before the others (Delivery), because
    it saves the most calls for the least work: every wait is followed by a read today, so
    `read` and `elements` on the wait remove one call for each wait in every task, where widget
    state and regions help only the tasks that meet a widget or a figure. The saving is largest
    for a model that runs on the user's own machine, where each call is a model turn of tens of
    seconds ([agent-speed](agent-speed.md), "Local models on this machine") and a guessed wait
    text that never appears costs a whole timeout. It also changes other files than deliveries 1
    to 3, so they need not wait for it.
21. **A lost answer of an acting call says that it may have run.** Behaviour 17 replaces
    "treated as denied" and "try again" for the tools that act, because an agent that is told a
    click was denied sends it again, and a click that did run then runs twice: two items in a
    basket, a toggle switched back. The API tools already say so for a write (Research); the
    page tools get the same rule. The wording is `vimma-ctl`'s, since only it knows that a
    request was sent and no answer came; the browser's refusals are unchanged. It is built with
    delivery 4, which already changes `render.rs` and the wait's result texts. Rejected: sending
    the call again from `vimma-ctl`, because it cannot know whether the first one ran. Rejected:
    asking Vimma afterwards whether the step ran, because the answer was lost on the same
    connection, and `:mcp log` is for the user, not a tool.

22. **An svg shape is named by itself or its nearest group, and by nothing further up.** A bar
    of a chart, a seat of a seat map or a node of a diagram is often a `rect` or a `path` that
    takes the clicks while its name sits on the `g` that holds it with its label, so behaviour
    18 reads that group, as behaviour 6 reads the images inside a link: the shape becomes one an
    agent can find by `query` instead of a "rect 3 of 12" caption. Only the nearest group is
    read, because a group further up, or the drawing's `title`, names the whole chart, and every
    bar would then list with the same name. The text comes from the same function that the
    payment and send checks read (decision 6). Rejected: the text of `text` elements beside the
    shape, because which label belongs to which shape is a guess of layout, where a group's
    `title` or label is the page's own statement. Rejected: listing the group instead of the
    shape, because the shape is what the hit test finds and what takes the click.

23. **A nameless element's box goes out with its line, never in.** `at` gives each nameless
    element its box on screen, so that a model can order a board's keys by row and column and
    tell a wide key from a narrow one without an image, because a caption's place in reading
    order says nothing of where a row breaks. It is a read: no tool takes a coordinate, and a
    key is still clicked by its label (agent-browser-parity decision 3). Only nameless elements
    carry it, because a named element is found by its name, and a box on every line would grow
    the list by about a fifth. Rejected: a row and column number, because Vimma would have to
    guess the grid from boxes that a page lays out freely; the box lets the model judge.
24. **A labelled crop draws the labels inside it, at full size.** `vimma_screenshot` with
    `label` and `labels` draws the labels of the listed elements whose centre is in the crop's
    element, because one call then maps every key of a board to its label: a whole-viewport
    image shrinks the labels with the page to 1,024 pixels, and a crop is drawn at the device's
    pixels. The centre decides, because an element half inside belongs to its neighbour as much
    as to the container. The labels are never drawn smaller than the user's hints, because they
    are what the model must read. The crop keeps every refusal of a screenshot and the list's
    staleness rule (no scroll since the list, 2 minutes), because the boxes are the list's. A
    stale list refuses the call rather than returning an image without labels, because the
    agent asked for the labels and would otherwise read an unlabelled board as having none.
    Rejected: a new argument for the labels inside, because `labels` already means "draw my
    list's labels", and inside a crop no other label can be on the image.
25. **A listed container's graphic is a region; a control's is not.** A graphic inside a listed
    element is left out of the regions only when that element holds no other listed element,
    because an image inside a link or a button is that control, whose own label gives its image,
    while a graphic inside a listed container whose parts are listed (a board, a list box drawn
    as a picture) is the picture of those parts, which an agent wants as one image. A graphic or
    a table inside a figure, a table or another graphic region is not listed apart, because the
    outer region's image shows it and its caption names it; a landmark (`role="region"`) is not
    such a holder, because a page's section holds figures an agent wants alone. Rejected:
    listing every graphic, because each image of a shop's product links would then be a region
    beside its link. A listed container that is itself such a graphic (a drawn map with zoom
    buttons on it) is listed twice, as the control it is and as a region, each entry described
    as what it is, because its click and its image are both useful and a label must not be
    both.
26. **A region's box is its whole box, its table caption included.** A region's crop starts from
    the element's bounding box, cut to the screen, rather than its first drawn box, because
    Gecko draws a table's caption outside the table's own box, and the crop would cut off the
    words that name the table.
27. **The core tool profile names regions in its kinds, and nothing more.** `--tools core` keeps
    `region` among `vimma_elements`' `kinds`, because the core profile changes no argument's
    checks ([agent-tools-core](agent-tools-core.md) behaviour 5) and a core task with vision gets
    `vimma_screenshot` to take a region's image. Its ten tools stood at 5,996 of the 6,000
    characters that profile allows them; the kind's nine characters are paid for by dropping
    "page" from `vimma_keys`' short text, which says the same thing, so they stand at 6,000. The
    short text of `vimma_elements` does not mention regions or `at`, which the full texts and
    the results explain.

28. **A step's list waits for the page to settle, within 2.5 s.** Behaviour 22 makes the list
    of a step asked with `elements` wait until the page has stopped changing, because a
    measured run on a single-page app editor got a list of the view before the one the step
    brought twice: once after a `vimma_open`, whose page drew its controls after it had loaded,
    and once after a click, whose page disabled the button at once and swapped the view a moment
    later. Each cost a second `vimma_elements` call, and a list of the old view invites an agent
    to act on labels that are about to go. The quiet period after a change is 1.1 s, because an
    agent's tab is hidden and a hidden tab's page timers fire at most once a second
    (`dom.min_background_timeout_value`, `TimeoutManager::MinSchedulingDelay` in
    `dom/base/TimeoutManager.cpp`, Firefox 162), so a view swapped in from a timer after the
    step's own change comes within that. It counts from the step's own last change, so a click
    that changed nothing, whose wait already lasted 1.3 s, adds nothing, and a page that does not
    change at all after an open adds 0.3 s. A request the step started keeps the list waiting,
    because a view drawn from fetched data changes the page only once the data came. The bound,
    2.5 s, keeps a page that never stops (a ticker, an animation) from holding the call. The
    cost is accepted: a step on a page that changes adds up to 2.5 s to its call, which is less
    than one more model turn. Only the steps that return a list wait; a step without `elements`,
    `vimma_fill`, `vimma_hover` and `vimma_wait` keep their timing, because a fill or a hover
    rarely swaps a view, and a wait's own condition says when its page is ready. Rejected: a
    fixed extra delay, because it costs every page the same and still misses a slower one.
    Rejected: waiting until the page's network is idle, because a page with a long-lived
    request (a chat, a live score) would always take the whole bound.

## Security and privacy

No delivery adds an action: nothing here clicks, types, sends or opens anything that the tools
cannot already, nothing reaches outside the agent workspace, and no tool takes a coordinate, a
selector or code (P2, P3, P8). What changes is what a read gives, so each part is weighed as a
read under a grant.

- **Widgets and state (behaviours 1 to 5).**
  - _What a page could do with it._ A page chooses its roles and `aria-*` values, so it chooses
    which of its elements list as widgets and what state they show. It cannot write words
    there: a kind and a role come from Vimma's fixed lists, and a state is a boolean, `"mixed"`
    or a number, checked by the parent (decision 3). A page that marks thousands of elements as
    widgets is bounded by the list's caps (200 lines, 50 off-screen matches).
  - _What is read._ State of custom widgets is what the page already shows on screen. A selected
    option's text was in the list before; `selected` adds one bit to it. No state is read for a
    sensitive field, and no value for a widget a person types in (decision 5).
  - _Not covered._ A page that draws a secret with a slider, or that marks the user's choice
    (an account, a plan) as selected, shows the agent that choice, as a screenshot would.
- **Image names (behaviours 6 and 7).**
  - _Prompt injection._ `alt`, `title` and file names are page text, and an `alt` may be a
    sentence written for an agent. They reach the agent only inside the untrusted-content
    delimiters, prepared as every page string of the list is (M31: NFKC, no invisible
    characters, no literal `<` or line separator), within the list's existing text cap.
  - _Checkpoints._ Decision 6: the checks read every name the list shows.
  - _Leak through a file name._ Only the last path segment is given, without query and
    fragment. Not covered: a site that puts a token in the path segment itself, which
    `hrefs: true` would show as well.
  - _Svg shapes (behaviour 18)._ A group's label and title are page text as an image's `alt`
    is, read under the same rules and by the same checks. A page can give a shape a name that
    is not what it draws, as it can give any button a label.
- **Wait conditions (behaviours 8 to 11).**
  - _A wait is a read_ (M98): asked, granted, logged and counted as today, at most 30 s, one at
    a time. The new conditions answer one bit a look about the page the agent may already read.
  - _A timing channel._ `changes` on a field could tell an agent when the user types. Decision
    9 compares no value and refuses a sensitive field, and a wait already ends when the user
    presses the login key on the tab (M93). Not closed: another element that follows a sensitive
    field (a sign-in button enabled once a password is typed, a strength meter) can still be
    watched, at a look's pace rather than a list's; the login key is the answer for a sign-in.
  - _No page text in the wait's own result._ Field names only, from Vimma's fixed list.
  - _A read with the wait._ `read: true` and `elements: true` add the overview or the element
    list that `vimma_read_page` or `vimma_elements` would give in the next call, made by the
    same handlers under the same question, grant, caps and delimiters (decision 19). They give
    an agent nothing that a second call would not.
- **Region images (behaviours 12 to 15).**
  - _A crop is a screenshot._ Every refusal of a whole screenshot applies (a password or card
    value on screen, a frame Vimma cannot check, an extension's frame), since the secret may be
    inside or beside the box. A region can at most be the viewport, which the agent may already
    capture, so a page that calls its whole body a region gains nothing.
  - _Never coordinates._ A region is named by a label of the agent's own list; the page cannot
    move a label to another element between the list and the capture, because a label of an
    earlier page or of a removed element is refused (M25).
  - _Prompt injection._ Text in an image is untrusted web content, as the tool says today; a
    region's caption is page text inside the delimiters.
  - _No action._ Decision 12.
  - _Boxes and labels inside a crop (behaviours 19 to 21)._ `at` is four whole numbers from the
    list's own box, a fact about an element the agent may already list and inspect; no tool
    takes it back. A labelled crop draws only labels of the agent's own current list, inside a
    box the list gave, under every refusal of the crop. A page that marks its whole body as a
    container of listed parts gains a region it could already be cropped as through its
    viewport. Graphics inside a control stay out of the regions, so a region's label is never a
    second name for a link or a button.
- **A list that waits (behaviour 22).** No surface: the list is the same list, made the same
  way under the same question and rate, a moment later and at most 2.5 s later. It reads no more
  of the page; whether the page changed is kept only as a time.
- **The guide note (behaviour 16).** No surface. It must not promise more than the tests show
  (decision 15), because a reader may rely on it when deciding what to leave an agent to do
  unwatched.
- **A lost answer (behaviour 17).** No surface: the wording is `vimma-ctl`'s own, holds no page
  text, and changes what an agent is told only when no answer came. It makes a repeated click
  less likely, never more.

Every delivery but the last touches what an agent reads from a page, so each gets rules in
`docs/security/12-agents-mcp.md` (new rules, or a "Since changed" extension of M25, M31, M98 and
the screenshot rules) and a review by a session that did not write it.

## Tests

Written first and seen to fail, by layer.

- vitest in `packages/vimma-core`: `parseAgentElement` accepts the new kinds, `role` and state
  fields and refuses any other value shape (`state is a boolean, "mixed" or a finite number`,
  `a role outside the list is a malformed reply`); `a sensitive field carries no state`; the
  file name rule (`only the last path segment, no query, no fragment, 64 characters`,
  `no file name for a data: or blob: address`); the wait's verdicts
  (`a text absent from the start ends a gone wait as absent`,
  `changes names fields, never contents`, `the first condition that holds ends the wait`,
  `a wait that ran out of time carries no read`);
  `every action tool refuses a region's label in the one refusal form`.
- `tools/vimma-ctl` (`cargo test`): the fixture `tools-list.json` for each new argument and
  `kinds` value; the renderer writes the new fields inside the untrusted-content delimiters and
  refuses a result with a state of another shape; `wait_result_holds_no_page_text` (a wait
  without `read` and `elements`); `wait_read_is_inside_the_delimiters`.
- mochitest (`tests/browser/browser_vimma_agent_parity2_*.ts`), on fixture pages:
  `listbox_is_listed_with_its_caption` and `listbox_stays_listed_after_each_key` (behaviours 1
  and 2, on a list box that rewrites its active option on every arrow key);
  `option_lists_selected_and_active`, `menu_button_lists_expanded`, `slider_lists_value_min_max`
  and `spinbutton_and_sensitive_field_list_no_state` (behaviours 3 to 5);
  `user_hints_give_a_list_wrapper_no_label` (decision 1);
  `image_only_link_is_named_by_alt_title_and_svg_title` and `query_finds_a_link_by_its_image_file`
  (behaviours 6 and 7); `svg_shape_is_named_by_its_own_or_its_group_title_and_label`
  (behaviour 18, decision 22); `image_only_pay_button_is_asked_as_a_payment` (decision 6);
  `wait_ends_when_text_goes`, `wait_ends_when_no_element_matches`,
  `wait_ends_when_a_labelled_element_changes` and `wait_changes_refuses_a_sensitive_field`
  (behaviours 8 to 11); `wait_with_read_returns_the_overview`,
  `wait_with_elements_returns_the_new_list` and `wait_read_is_asked_as_a_read` (behaviour 11,
  decision 19); `regions_are_listed_only_on_request`, `screenshot_of_a_region_is_cropped`,
  `region_crop_is_refused_beside_a_password`, `tall_region_is_clipped_and_says_so` and
  `activate_refuses_a_region` (behaviours 12 to 15); `nameless_element_carries_its_box`,
  `labelled_crop_draws_the_labels_inside`, `table_region_holds_its_caption` and
  `listed_container_is_also_a_region_apart` (behaviours 19 to 21, decisions 23 to 26).
- vitest and `cargo test`, behaviours 19 to 21: `a nameless element's line carries at, its box
on screen in whole CSS pixels`, `only the labels of elements whose centre is inside the
container, moved into the crop`, `a_labelled_or_clipped_crop_says_so` and
  `region_and_box_lines_are_of_their_shapes`.
- Behaviour 22: vitest for the bounds (`a hidden tab's timer interval after a change, a moment
without one, at most 2.5 s`) and mochitests `open_list_waits_for_the_page_to_settle` and
  `click_list_waits_for_the_page_to_settle`, on a fixture that draws its view after a request and
  swaps it from a timer after a click.
- e2e (`tests/e2e`): one scenario that works the list box fixture through `vimma-ctl mcp` with
  the real gate, from the first list to the selected option, and counts its calls.
- `tools/vimma-ctl` (`cargo test`), behaviour 17:
  `a_lost_answer_of_an_acting_call_says_it_may_have_run` (each of the five tools, for a wait
  that ended and for a closed connection), `a_lost_answer_of_a_read_keeps_its_wording`,
  `a_call_never_sent_says_nothing_ran` and `a_batch_names_the_step_whose_answer_was_lost`.
- Behaviour 16: each claim of the guide's paragraph names a test above or an existing one that
  runs the tool in a tab that is not selected; where none exists, the delivery adds it.

## Docs and changelog

- `docs/guide.md`, under "Agent workspace": "Listing a page's buttons and fields" (widgets, the
  state fields, the new kinds, image names, regions on request), "Waiting for a page" (the three
  conditions, `read` and `elements`), "Seeing a page" (a region's image, and its clipping),
  "Pressing a key on a page" (the widget as the key's target), and the paragraph of behaviour 16.
- `docs/security/12-agents-mcp.md`: the rules named under Security and privacy.
- `docs/limits.md`: the region's size floor, the caption and file name caps.
- `INSTRUCTIONS` in `tools/vimma-ctl/src/mcp/instructions.rs` and the tool descriptions, then
  `npm run gen-agent-tools`, so that Vimma's own agent gets the same tools.
- `CHANGELOG.md` is written by release-please from each delivery's commit subject.

## Delivery

Small pull requests, each mergeable and tested alone. "Security-sensitive" says whether the
delivery changes what an agent reads and so needs rules in `docs/security/` and a review by a
fresh session. Delivery 4 is built first (decision 20); the numbers are kept, since decisions
and behaviours cite them. Deliveries 1 and 2 change the same files and run one after the other;
the others can be built in any order after delivery 4.

| #   | Delivery                                                                                                                                                                                                         | Gain                                                                                         | Effort | Security-sensitive           |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------ | ---------------------------- |
| 1   | Widgets listed, and staying listed (behaviours 1 and 2)                                                                                                                                                          | A key-only widget keeps its label                                                            | Medium | Yes: more of the page listed |
| 2   | State fields and kinds (behaviours 3 to 5)                                                                                                                                                                       | A widget's result is read from one list                                                      | Medium | Yes: more read from a page   |
| 3   | Image names and `image` (behaviours 6, 7 and 18)                                                                                                                                                                 | Image-only links and buttons, and named svg shapes, found by query                           | Small  | Yes: names the checks read   |
| 4   | Built first: `text_gone`, `query_gone`, `changes`, `read` and `elements` on `vimma_wait` (behaviours 8 to 11), a step's list after the page settled (behaviour 22), and the lost answer's wording (behaviour 17) | No guessing the next text, no call to read after a wait, no second click after a lost answer | Medium | Yes: a read                  |
| 5   | Regions and their images (behaviours 12 to 15 and 19 to 21)                                                                                                                                                      | An image of a figure or a table; a board's keys told apart                                   | Medium | Yes: a new way to an image   |
| 6   | The guide's paragraph (behaviour 16), a docs-only pull request                                                                                                                                                   | A reader knows the tab need not be shown                                                     | Small  | No                           |

The last delivery to merge sets this spec to `implemented`.

## Open questions

None.

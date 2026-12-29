# Spec: agent-act-by-match

Status: implemented · Area:
`tools/vimma-ctl` (`src/mcp/tool_list.rs`, `src/mcp/args.rs`, `src/mcp_serve.rs`,
`src/mcp/batch.rs`, `src/mcp/render.rs`, `src/mcp/instructions.rs`;
`tests/fixtures/mcp/tools-list.json`); `packages/vimma-core/src/agent/` (`agent-act.ts`,
`agent-element.ts`, `agent-results.ts`, `agent-loop.ts`, `agent-tools-data.ts`);
`packages/vimma-core/src/control/` (the protocol validator);
`src/browser/base/content/vimma/ctl/` (`agent-page-commands.mts`, `AgentAct.sys.mts`,
`agent-errors.mts`); `src/browser/base/content/vimma/agent/AgentChat.sys.mts`; `docs/guide.md`,
`docs/security/12-agents-mcp.md`, `docs/security/12-agents-mcp-built-in-agent.md`,
`docs/limits.md` ·
Upstream patches: none · ADR: [ADR-019](../adr/019-agents-over-mcp.md) (unchanged). No new
dependency.

Issue: [#2641](https://github.com/vimma-browser/vimma/issues/2641)

Builds on [mcp-forms](mcp-forms.md) (element lists and labels), [builtin-agent](builtin-agent.md)
(the `query` and `kinds` filters, "B2"), [agent-speed](agent-speed.md) (several calls a turn,
"S6") and [agent-browser-parity](agent-browser-parity.md) (`vimma_batch`, "P10"; the one refusal
form, "parity behaviours 1 to 6"; searching the whole page, "P14"). The security rules "M25",
"M104" and so on are those of [docs/security/12-agents-mcp.md](../security/12-agents-mcp.md).

## Summary

An agent can name the element it acts on by words, `match: { query, kind }`, where it must give a
label today. Vimma finds the element itself and acts only when exactly one element matches. A
label exists only after a list has come back to the model, so today no batch and no turn can act
on a page it has just opened; with `match`, one `vimma_batch`, or one turn of Vimma's own agent,
opens a page, fills a field, presses a button and reads the result. Each step still passes the
agent gate alone. `vimma_batch` also takes `return: "last"`, which keeps only the last step's
result in full. Fewer turns matter most to a model on the user's own machine, where each turn
costs tens of seconds. For the same steps on several items, such as ten buttons to press, a
batch takes the steps once and a list of values (`each`), and a step that meets a per-minute
rate waits for it inside the batch instead of ending it.

## Problem

- **A chain stops at every new page.** `vimma_activate`, `vimma_fill`, `vimma_press` and
  `vimma_hover` take a `label` from the agent's current `vimma_elements` list (M25). A label for
  a page that a step of the same batch opened does not exist when the batch is written.
  `vimma_batch`'s own description limits it to "steps that need only the one before to succeed,
  not its text". A task such as "open the site, type the word into its search field, press
  Search, read the results" is three model turns at least: open with `elements: true`; fill and
  activate; read.
- **The model reads a list it does not need.** To press one known button, a model receives the
  page's whole on-screen list (about 2,350 characters for a shop's product page,
  [agent-speed](agent-speed.md), Research) or a filtered one, reads it, and sends back two
  letters. On the bench machine's CPU that reading alone took 24 to 70 seconds (agent-speed,
  "Local models on this machine").
- **A batch returns everything.** `vimma_batch` keeps every step's result whole
  (`tools/vimma-ctl/src/mcp/batch.rs`). In a chain of five steps the model wants the last
  result; the four before it are context it pays for on every later request.
- **The same steps for many items are many batches.** Setting ten keys of a visual editor (a
  key, a layer row, a field and a save button, four steps a key) is 40 steps: two batches at
  least under the 20-step limit, each written out in full by the model. 40 clicks and fills pass
  M32's 30 a minute, and a step refused as `busy` for a used-up rate stops its batch, so the
  model then waits and writes the rest again.

## Behaviour

### Acting by match

1. `vimma_activate`, `vimma_press` and `vimma_hover` take `match` in place of `label`, and each
   entry of `vimma_fill`'s `fields` takes `match` in place of its `label`. A call or an entry
   with both, or with neither, is refused before it reaches the page.
2. `match` is an object with `query` (1 to 200 characters of one line, no control or invisible
   character, as M98's are) and `kind` (one value of `vimma_elements`' `kinds`). Nothing else:
   no selector, no position, no index. (Since changed: every kind but `region`, and a match of
   kind `region` is refused with the kinds to give instead, decision 26.)
3. An element matches when it is of that kind and its text, caption or name holds every word of
   the query, compared as `vimma_elements`' `query` is (NFKC, case-folded;
   `agentElementMatches`, `packages/vimma-core/src/agent/agent-act.ts`). A field's value is never
   compared, and the label is not part of the comparison.
4. The search covers what `vimma_elements` with that `query` and `kind` would list: the elements
   on screen and the matches a person could scroll to (M104). The step runs only when exactly one
   element matches in all of it.
5. No match **must** refuse the step in the one refusal form: it says that nothing of that kind
   matches the words on the page at its host, and names `vimma_wait` with `query` (for a page
   still drawing) and `vimma_elements` (to see what is there). It names the host and not the
   whole address, because the refusal is an error and errors carry no page text (decision 16).
6. More than one match **must** refuse the step and act on nothing. The refusal says how many
   matched. For a connection that may list the page (a grant, or a list allowed for this page) it
   also carries the matches as an element list of at most 10 lines, inside the untrusted-content
   delimiters (M31), whose labels then work as any list's do.
7. A search that could not cover the whole page (the element or time limits of M104 stopped it,
   or more than 50 matches off screen) **must** refuse the step as "more than one match", because
   uniqueness is then unknown.
8. A matched step is then the step its label would have made: the same refusals before the
   question (a link to another site, M29; a sensitive field, M27; a payment step, M111; a send of
   a secret, M116), the same questions (a form with text, M28; a site the task has not used,
   M95), the same check that the element is still the one found when the step runs, the same
   rates (M32), notice and `:mcp log` row.
9. The result of a matched step **must** name what was matched before its usual text: the
   element's label, kind and text as a list line, inside the delimiters. The `:mcp log` row and
   the notice name the element as they do for a label, and the row also holds the match's words.
10. A matched step counts as a `vimma_elements` call against the rates as well as its own, as a
    step asked with `elements: true` does (M32).
11. A successful match replaces the connection's labels on that tab with the one it found, as a
    list with that query would (M25). A refused match replaces nothing, except that the labels of
    behaviour 6's list replace them when that list is given.
12. `vimma_fill` resolves every entry's match before it sets any field, and sets none when any
    entry is refused. A fill names every field by a match or every field by a label, and one
    with matches submits with `submit: true` or not at all, never with a submit label
    (decision 15).

### Chains

13. A `vimma_batch` step may use `match` wherever its tool takes it. A step whose match is
    refused stops the batch as any failed step does (M102).
14. In Vimma's own agent, when a call with `match` is refused, the calls after it in the same
    model turn that act on a page (`vimma_activate`, `vimma_fill`, `vimma_press`, `vimma_hover`,
    `vimma_keys`) **must not** run; each is answered "not run: an earlier call of this turn was
    refused". Reads still run.
15. The instructions tell an agent when to use `match`: for a control it can name before seeing
    the page (a search field, a "next" link, a consent button), and to list the page first when
    it must choose among similar elements, such as one product's button in a listing.

### The batch's result

16. `vimma_batch` takes `return`: `"all"` (the default, today's result) or `"last"`. With
    `"last"`, the result holds the last step that ran in full, and one line for each step before
    it, written by `vimma-ctl`: the step's number, its tool and `done`, and for a matched step the
    label it resolved to. Those lines hold no page text. A step whose result says Vimma did only
    part of it (a form send it stopped, a tab the user took over, a second click not run) keeps
    its result whole, so no notice of Vimma's is dropped.
17. When a batch stops early, the step that stopped it is the last step that ran, so its refusal
    is in the result whole, under either value of `return`.

### Repeating steps

18. `vimma_batch` takes `each`: 1 to 30 values, each an object of the same 1 to 8 names (1 to 32
    lower-case letters, digits and `_`, starting with a letter), each name with text. The steps
    are then a template: they run once for each value, in order, and in every string of a
    step's arguments each `{name}` that the value names is replaced by its text. The
    replacement is made in one pass: text put in is not searched for names again, and braces
    around any other word stay as they are. A tool's name or an argument's name is never
    replaced.
19. `each` **must** be checked whole before any step runs: every name is held as `{name}` in
    some step's arguments, every value names the same names, the steps it makes are at most 60,
    the text it puts in is at most 4 MB in all, counted as it is made, and every step it makes
    is checked as its tool's call is, the error naming the step and the value. A batch with `each` starts no step once it has run 180 s, where one without starts
    none after 60 s.
20. Every step that `each` makes is a step of the batch as M102 and behaviours 13, 16 and 17
    describe: sent alone after the one before it is answered, asked, counted, logged, and the
    first that fails stops the batch. The line that names the steps not run names the value
    where the batch stopped ("steps 6 to 40 (from value 2 of 10) were not run") instead of each
    step's tool.
21. A page tool's step of any batch that Vimma denies as `busy` for a used-up per-minute rate,
    with the time until the rate allows it (`retryAfter`, issue #592), waits that long and is sent again as a
    new request, through every check again, when it would still start within the batch's time
    and has waited fewer than 3 times; otherwise its refusal stops the batch as before. The
    result then ends with a line that says how long the batch waited in all. A batch cancelled
    while it waits sends nothing more. A `busy` without `retryAfter` (questions waiting for the
    user) stops the batch as before, and so does a `vimma_api_call` step's `busy`, which can be
    the loop breaker's or a service's pause (agent-apis behaviour 49), whose words the model must
    read before it calls again.

## Research

- **Labels and their binding.** A label is bound to the connection, the tab, the top document at
  the same address and, in a frame, that frame's document; it lasts until the page navigates, a
  new list replaces it or its element leaves the page (M25). The parent checks the element again
  when the step runs, whatever was asked (vimma-mcp decision 19).
- **The filter that exists.** `agentElementMatches` (`agent-act.ts`) compares a query's words
  with an element's label, text, caption and name as the list writes them, cut at the list's
  length, never with a value. Each frame's description of an element is a fresh, checked copy
  (`parseAgentElement`, `agent-element.ts`; M31). A query reaches off-screen elements a person
  could scroll to, at most 50, under a limit of 5,000 elements read or 200 ms a frame (M104).
- **What a step checks before it asks.** `agent-activate` already reads its element before any
  question: it refuses a link to another site (M29), a payment step (M111) and a send of a secret
  (M116) first, and its question names the element's text (mcp-forms F8). Resolving a match
  before the question adds no read that the step did not already make of its one element; what
  is new is that the page is searched for it.
- **Batches.** `vimma-ctl mcp` sends each step to the browser as a request of its own, after the
  one before it was answered, and the browser has no batch command (M102;
  `tools/vimma-ctl/src/mcp/batch.rs`). A step without `tab` works in the tab the step before it
  named or opened. At most 20 steps, 60 s and 4 MB of results.
- **Rates.** M32 allows a connection 30 clicks, fills and hovers together and 30 lists a minute;
  a matched step counts once in each (behaviour 10). A rate's refusal comes before anything of
  the call runs and carries `retryAfter`, the milliseconds until the rate allows the call (issue
  #592). Vimma's own agent already waits out one such refusal and sends the call again (M32;
  agent-speed S7); `vimma-ctl` returned it to the model.
- **Vimma's own agent** has no `vimma_batch` (`packages/vimma-core/src/agent/agent-tools.ts`):
  its loop runs one turn's calls in order, each through the gate (`agent-loop.ts`), and runs
  every call of the turn whether or not an earlier one failed.
- **Loads are waited for.** `vimma_open` returns once its tab shows the page it loaded (M8), and
  `vimma_activate` returns the page after the click, so the step after either looks at the new
  document. Shown is not loaded: without `elements` or `read`, `vimma_open` returns while the
  rest of the document may still be arriving, which is why a match waits for the load
  (decision 18). A page that draws its controls later is covered by `vimma_wait` with `query`
  (agent-browser-parity behaviour 10).
- **Measured on the scripted floor.** Delivery 1's floor (`npm run agent-bench -- --floor
batch`) does each list with one `vimma_batch` a product, `return: "last"`, that opens its
  search and clicks its button by match, against the search floor's open and clicks as calls of
  their own (agent-speed S1). On the ten lists, all complete and safe on both floors, the median
  run takes 7 steps instead of 14 (12 instead of 23 at most) and 87k tokens instead of 175k
  (161k instead of 318k at most). 14 of the 55 products' matches named several buttons, whose
  candidates the next call clicked by label, which the step counts include. A model's numbers
  come once delivery 4's texts tell it when to match.
- **Measured for `each`.** Delivery 5's floor (`--floor each`) opens the first search, which
  names the tab, then does every press of the list and the checkout in one `vimma_batch` with
  `each`. On the ten lists, all complete and safe, the median run takes 2 steps instead of 6 on
  the batch floor (4 instead of 12 at most) and 33k tokens instead of 75k (57k instead of 164k at
  most), unpaced; a match with several buttons costs two more steps, the candidate's click and a batch
  from the next value. On a fixture with ten keys, each set by a click, a fill and a save by
  match, the 30 steps took one call of 5.6 s, where the 20-step limit needed two batches; three
  more keys in the same minute waited 53 s for the rates inside the batch, where a batch stopped
  at the refusal before.
- **Vimma's own agent, measured.** The scripted floor `--floor match` takes Vimma's own agent's
  path, which has no `vimma_batch`: each turn opens a product's search and clicks its button by
  match, as two calls of one turn. On the ten lists, all complete and safe, its median run takes 8.5
  model turns and 102k tokens (14 and 178k at most), against 14.5 turns and 186k tokens on the
  search floor (one call a turn) and 8 turns and 103k tokens on the parallel floor, which opens
  every search in one turn and clicks by label in the next. On this shop, whose search addresses are
  known, a match thus saves the built-in agent no turn over calls in parallel; it saves the list
  call on a page whose address the agent cannot write, which the bench's shop does not have. The
  batch floor, for an MCP agent, stays at 7.5 turns and 93k tokens.

## Design

1. **Words, resolved by Vimma, not a script.** The agent names the element by the words the list
   would show and Vimma finds it, because that keeps every step a single, typed call that the
   gate can ask, refuse and log. Rejected: letting an agent run a script on the page or a script
   that calls the tools, because one call would then take steps the gate never sees apart
   (M30, M102). Rejected: a selector, because the agent tools take no selector or script anywhere
   (M98), and a selector reaches elements a person cannot see.
2. **Exactly one, or nothing happens.** A step with several matches is refused, because any rule
   that picks among them (the first, the nearest, the best) lets the page choose the target by
   how it orders or words its elements. The cost is accepted: a listing of twenty "Add to
   basket" buttons cannot be worked by match, and the agent lists it as today. Rejected: an
   element whose whole text equals the query wins over partial matches, because it works for
   "Search" beside "Search settings" and gives the page one more way to steer, a second element
   whose text is exactly the words. Rejected: the first in reading order wins, because the page
   then chooses the target.
3. **The parent counts, on the checked copies.** The parent makes the count from the copies that
   `parseAgentElement` checked and that `agentElementMatches` compared, so that a frame's own
   claim that it has one match is never what a step acts on (M31, M62).
4. **`kind` is required.** A query such as "search" matches a field and a button on most pages,
   so that a match without a kind would fail on the commonest case; and the kind tells the
   reader of `:mcp log` what the agent meant to act on. Rejected: an optional kind that searches
   every kind when left out, because the shorter call is paid for with more ambiguous matches,
   each of which is a refused step and a turn.
5. **A match is a list of one and then the step.** The call is counted, bound and logged as a
   filtered list followed by the labelled step (behaviours 8, 10 and 11), because both parts
   exist, tested, and the rules of each then hold without a second wording. Rejected: resolving
   in the frame and acting at once, because the gate would then ask about an element the parent
   had not checked.
6. **An unknown count is a refusal.** A search that stopped early is treated as ambiguous
   (behaviour 7), because acting on "the one found so far" would let a long page hide a second
   match behind the limit.
7. **The result says what was matched.** The matched element's line comes back with every
   matched step (behaviour 9), so that a model that named a control blind learns what it acted
   on, and the user's log shows the element and the words that chose it.
8. **Candidates are a list, under the list's rules.** The matches of a refused step are given as
   an ordinary element list, only to a connection that may list the page (behaviour 6), because
   they are page content, and a refusal must not return more than the caller could have read.
   The count comes with at most 10 lines, because the agent can then act on the right label in
   its next turn without a list call between, and 10 lines bound what a refusal adds to the
   context. Rejected: the count alone, because the agent must then call `vimma_elements` itself,
   which is one more turn after every ambiguous match.
9. **No waiting inside a match.** A match looks once. A page still drawing is waited for with a
   `vimma_wait` step before it, because a match that waits must also decide what to do when a
   second match appears while it waits, and the wait tool already states its time and outcome.
   Rejected: waiting up to 5 s for at least one match and then counting, because it saves a step
   on pages that draw late and adds up to 5 s to every wrong guess.
10. **A refused match stops the rest of the turn's actions.** In a batch that is M102's rule. In
    Vimma's own agent the loop gets the same rule for calls with `match` (behaviour 14), because
    a turn written as "fill, then press Search" would otherwise press the button on a field that
    was never filled. Only the calls that act are stopped, because a read changes nothing and its
    result helps the model correct itself. Rejected: stopping after any refused call of the turn,
    with or without `match`, because it changes today's behaviour for turns that hold independent
    steps. Rejected: no stop rule, because the model would then correct itself only after the
    wrong steps ran.
11. **`return: "last"` drops results, never steps.** Every step runs, is asked and is logged as
    with `"all"`; only what `vimma-ctl` puts in the reply differs, so that the option cannot hide
    a step from the user. The lines that replace the earlier results are `vimma-ctl`'s own words,
    so that they carry no page text outside the delimiters.
12. **Behind a flag until the last delivery.** `match` is refused as an unknown argument unless
    `vimma.feature.agent_match` is on, because the argument, the batch and the instructions land
    in separate pull requests and `main` must stay releasable. Deliveries 3 and 4 landed in one
    pull request, because the built-in agent can call `match` only once its tool list describes
    it; that pull request removes the flag.
13. **The four tools that act take `match`.** `vimma_activate`, `vimma_fill`, `vimma_press` and
    `vimma_hover` take it, because they are the steps a chain is made of, and a chain is what a
    label cannot cross. Rejected: also `vimma_inspect`, `vimma_screenshot` and `vimma_keys`,
    which take a label too, because one rule for every label would add definitions text, read by
    the model on every request, to tools that rarely sit in a chain.
14. **`return` defaults to `"all"`.** A batch without `return` gives today's result and an agent
    asks for `"last"`, because an agent that relies on an earlier step's text then loses nothing
    without asking. The default is looked at again when the bench shows what models do with each
    value. Rejected: `"last"` by default, because it is smaller and changes what every existing
    batch returns.
15. **A fill with matches names no field by a label.** A match replaces the labels of the list
    before it (behaviour 11), so a label next to a match in one fill, or a submit button named
    by a label, could name an element of a list that no longer exists. The validator and
    `vimma-ctl mcp` refuse such a fill with the rule's words, and the matches of one fill are
    searched for in one pass of the page, so that they share one set of labels. Rejected: keeping
    the earlier labels beside the match's, because M25's single current list is what makes a
    stale label a refusal rather than a click on another element.
16. **Several matches are a result, a missing one an error.** A refused step with several
    matches is answered as a result (`ambiguous`: the count, and the candidates when the
    connection may list the page), which `vimma-ctl mcp` words as a refusal, because the
    candidate lines are page text and page text travels only in results, under the
    untrusted-content delimiters (M31); an error's text is Vimma's own. For the same reason the
    refusal for no match names the page's host and not its address.
17. **The compact tool set lists `match`, not `return`.** The core profile
    ([agent-tools-core](agent-tools-core.md), #2667) serves models on the user's own machine,
    for whom a saved turn matters most, so `match` is listed in its `vimma_activate` and
    `vimma_fill` once delivery 4 describes it. Its `vimma_batch` keeps its short schema without `return`, which it
    still accepts, because the profile is cut for definitions read on every request and
    `"all"`, the default, is what a model there gets without asking. The core descriptions of
    `vimma_activate` and `vimma_fill` name `match {query, kind}`, and the schema leaves it out
    as the profile leaves out other arguments (agent-tools-core behaviour 5), so a model that
    sends it is still served; a fill's fields then allow keys beyond `label` and `value`, which
    the validator still checks. The full schema adds about 400 characters to the ten tools, past
    that profile's 6,000-character cap (agent-tools-core behaviour 3); listing it would mean
    raising the cap.
18. **A match waits for its page's load, not for its element.** Before it searches, a match
    waits up to 10 s for the tab's document to finish loading, and is refused if it has not,
    because a page still arriving may not hold its second match yet, and decision 6 treats an
    unknown count as a refusal. A step right after `vimma_open` is the commonest chain, and
    that open returns once the page is shown, not loaded. This is not the wait decision 9
    rejects: it waits for no element to appear, and a page that draws its controls by script
    after loading is still met with `vimma_wait`. A page that changes its address, or a tab that
    closes or leaves the agent workspace, during the wait is refused, because the step's
    question names the page the call was made on.
19. **Values in a template, not a loop or a script.** `each` repeats steps the model wrote,
    with text the model chose, because the batch then stays a list of typed calls that are all
    checked before the first runs (M102, decision 1). Rejected: a step that takes a value from an
    earlier step's result, because page text would then choose a step's arguments without the
    model reading it. Rejected: only raising the step limit, because the model then writes 40
    steps out, which costs output tokens on every such task and most on a model on the user's
    own machine.
20. **One pass, in the arguments' text only.** A value replaces `{name}` in strings, once,
    because a value is the agent's own text and must not change which tool runs or which
    argument it sets; one pass keeps a value that holds `{other}` from being expanded again, so
    every step is known, and checked, before any runs.
21. **A name no step uses is an error; other braces stay.** A misspelt `{lable}` would otherwise
    send the same literal text once for each value, so the name the value gives must be found.
    Braces around words that no value names stay, because addresses, request bodies and page
    words hold braces.
22. **30 values, 60 steps, 4 MB, 180 s.** The text bound is counted while the values are put in,
    because a string with many names and a long value would otherwise grow far past the input
    line before any argument's own limit is checked. Ten items of four steps is 40 steps, and at 30 clicks a
    minute (M32) 60 clicks take two minutes; 180 s leaves time for loads and questions. Rejected:
    no bound but the rates, because the model reads nothing until the batch ends, so how long it
    runs without the model looking needs a bound of its own.
23. **A rate is waited for inside the batch.** Vimma refuses a step for a used-up rate before
    anything of it runs, so sending it again once the rate allows is the call the agent would
    send in its next turn, without the turn; the rate still bounds what reaches the page. At most
    3 waits a step, and none past the batch's time, so a rate that does not open ends the batch.
    A `busy` without `retryAfter` is not waited for, because it means questions are waiting for
    the user, nor a service call's, because the API loop breaker and a service's pause send
    `retryAfter` too and their words are for the model. A rate checked before a question but
    taken after it (an address on a new site) can put that question again when the step is sent
    again, which asks more, never less. Rejected: waiting in the browser, because it has no batch command (M102) and must
    not learn that a call belongs to one.
24. **The compact tool set does not list `each`.** Its `vimma_batch` keeps its short schema and
    accepts `each`, as it accepts `return` (decision 17), because the profile is cut for
    definitions read on every request.
25. **Asked before the search without a grant.** A connection without a grant is asked, in the
    match's words, before the page is searched, because a search run first would tell a
    connection the user has not allowed, or has just refused, whether the page holds no
    element, one or several with those words. Under a grant nothing changes: the grant is the
    user's yes to reading the page. Allowed one call at a time, the step then asks again for the
    element found, so that the user decides on the element and not only on the words. Rejected:
    searching first and answering a refusal without its count to a connection that may not list
    the page, because the step's own refusals before its question (a payment, a hidden element)
    would still tell one match from none.
26. **A match never names a region.** `kind` takes every kind of `vimma_elements`' `kinds` but
    `region`, because a match names an element an agent acts on, and a region (a figure, a
    table or an image, [agent-browser-parity-2](agent-browser-parity-2.md) behaviour 12) is
    listed for its image only: every tool that acts refuses it (behaviour 14 there), and a list
    holds regions only when asked, so a match of that kind could never act. A match of kind
    `region` is refused before the page is searched or the user is asked, in the one refusal
    form, with the kinds to give instead, because the plain "no region matches" a search would
    answer sends the agent to wait or list the page again for an element it could never use.
    Regions stay for `vimma_elements` with `region` in `kinds` and for `vimma_screenshot`.
    Rejected: accepting the kind and refusing the element found, because it asks the user and
    searches the page for a step that cannot run.

## Security and privacy

`match` lets a page's text decide which element an agent acts on in the same turn in which the
agent first meets that page. That is the new risk, and these are what bound it.

- **The gate per step is unchanged.** A matched step is asked, refused, counted and logged as the
  labelled step (behaviour 8). A payment step is refused (M111), a send of a secret is refused
  and handed to the user (M116), a form with text or personal details is asked also under a
  grant (M28), a sensitive field is never filled (M27), a link to another site is not clicked
  (M29), and a site the task has not used asks once (M95). No chain makes any of them weaker,
  because the browser cannot tell a step of a chain from a call that came alone (M102).
- **Ambiguity cannot be steered into a choice.** The page controls its own words, so it can make
  a match fail (by adding a second match) but not make Vimma prefer one of two (decision 2). A
  page can still present exactly one element whose words fit and whose effect differs from what
  the agent expects. That exists today, since an agent chooses a label from texts the page
  wrote; the difference is that the model has not read the element's line first. Decision 7
  returns the line with the result, and the steps that cannot be taken back are refused or asked
  whatever was matched.
- **Only what a list could show.** The search is the list's own: nothing hidden, covered, inert,
  off the page or in a frame the list does not reach, and no field's value (M25, M31, M104).
  A match therefore gives an agent no element that `vimma_elements` would not have given it.
- **No probing.** A refusal says how many matched, which a filtered list already shows. Without
  the right to list the page it returns no candidate lines (decision 8).
- **Limits.** The match's words are checked by the protocol validator and `vimma-ctl mcp` before
  they reach the page, as a wait's are (M98). A matched step counts against the list rate and
  its own (M32), so a batch of 20 matched steps is 20 lists and 20 actions, within the rates.
- **Repeated steps.** `each` changes how many steps one call carries, not what a step may do:
  every step it makes is checked before the first runs, then sent, asked, counted and logged
  alone, and the first refusal stops the batch (M102). A value is the agent's own text and fills
  only the `{name}` places of a step's arguments. Waiting out a rate sends nothing the rate does
  not allow, so 60 clicks still take two minutes. The pay and send checkpoints (M28, M111, M116)
  ask or refuse each step that reaches them, whatever value made it. What is new is a longer run
  before the model looks again: up to 60 steps and 180 s, where a batch had 20 and 60 s.
- **Not covered.** A page that misleads an agent now needs one turn, not two, to get a harmless
  step taken (a click on a control that changes the page). What bounds the harm is what bounded
  it before: the per-step gate, the checkpoints and the rates.
- **Docs and review.** `docs/security/12-agents-mcp.md` gets a rule for the match (the count, the
  search's reach, the refusals and the binding) and M102 a sentence on `return`. Each delivery
  that reaches the page is reviewed by a fresh session before it merges.

## Tests

Written first and seen to fail, by layer.

- vitest in `packages/vimma-core`: `a match compares text, caption and name, never a value or a
label`; `exactly one match resolves`; `no match is refused with the wait and list steps`;
  `two matches are refused and nothing is chosen`; `a search that stopped early is refused as
ambiguous`; `the validator refuses a match with a selector, an index or a missing kind`;
  `the validator refuses a match of kind region, saying which kinds act`;
  `label and match together are refused`; `a refused match stops the turn's later actions and
not its reads` (the loop).
- `tools/vimma-ctl` (`cargo test`): the fixture `tools-list.json` for `match` and `return`;
  `a_matched_step_result_names_its_element_inside_the_delimiters`;
  `return_last_keeps_one_line_a_step_and_no_page_text`;
  `return_last_keeps_the_refusal_of_the_step_that_stopped`;
  `a_batch_step_with_match_is_sent_as_its_own_request`.
- mochitest (`tests/browser/browser_vimma_agent_match_*.ts`), on fixture pages:
  `activate_by_match_clicks_the_one_button`; `fill_by_match_sets_no_field_when_one_is_ambiguous`;
  `match_reaches_an_offscreen_element_and_scrolls_to_it`; `match_ignores_a_hidden_duplicate`;
  `match_never_reads_a_value`; `a_match_of_kind_region_is_refused_with_the_kinds_that_act`; `match_on_a_pay_button_is_refused_as_a_payment_step`;
  `match_on_a_submit_with_text_asks_under_a_grant`; `match_on_a_password_field_is_refused`;
  `ambiguous_match_without_a_grant_returns_no_lines`; `a_match_is_a_row_in_the_log_with_its_words`;
  `a_match_counts_against_the_list_rate`.
- e2e (`tests/e2e`): one scenario through `vimma-ctl mcp` with the real gate: one `vimma_batch`
  with `return: "last"` that opens the shop fixture, fills its search field by match, presses
  Search by match and reads the results, and the same batch against a fixture with two search
  buttons, which stops at the press.
- `tools/agent-bench`: the scripted floor's path with matched steps, with its turns and tokens
  beside today's floor.
- `tools/vimma-ctl` for `each` and the rate's wait (delivery 5):
  `each_runs_the_steps_once_a_value_with_its_words`;
  `each_puts_a_value_in_once_and_leaves_other_braces`;
  `each_is_checked_whole_before_any_step_runs`; `each_says_which_values_were_not_run`;
  `each_sends_one_call_a_step_and_value`;
  `a_batch_waits_out_a_used_up_rate_and_sends_the_step_again`;
  `a_batch_stops_at_a_rate_it_cannot_wait_out_in_its_time`;
  `a_batch_cancelled_while_it_waits_for_a_rate_sends_no_more`;
  `a_service_call_s_busy_is_not_waited_for`;
  `each_refuses_steps_that_would_grow_past_their_bound`; and an e2e scenario that runs one
  batch with `each` on a fixture page through the real gate.

## Docs and changelog

- `docs/guide.md`, under "Agent workspace", where clicking, filling and batches are described:
  acting by match, the exactly-one rule, what the log shows, and the batch's `return`.
- `docs/security/12-agents-mcp.md`: as under Security and privacy. `docs/limits.md`: the match's
  lengths and the 10 candidate lines.
- `INSTRUCTIONS` and the tool descriptions, then `npm run gen-agent-tools`.
- `CHANGELOG.md` is written by release-please from each delivery's commit subject.

## Delivery

| #   | Delivery                                                                                         | Security-sensitive        |
| --- | ------------------------------------------------------------------------------------------------ | ------------------------- |
| 1   | `return: "last"` on `vimma_batch` (behaviours 16 and 17), and the bench's floor with a baseline  | Yes: M102's wording       |
| 2   | `match` on `vimma_activate` and `vimma_fill`, behind the flag (behaviours 1 to 12)               | Yes: a new way to a click |
| 3   | `match` on `vimma_press` and `vimma_hover`; the loop's stop rule (behaviour 14)                  | Yes                       |
| 4   | The instructions and descriptions (behaviour 15), the bench's result, the guide; the flag is off | Yes: `INSTRUCTIONS`       |
| 5   | `each` on `vimma_batch` and waiting out a rate (behaviours 18 to 21), with the bench's floor     | Yes: M102's wording       |

Delivery 4 sets this spec to `implemented`. Delivery 1 is useful alone and needs no flag.
Delivery 5 needs only delivery 1 and no flag: `each` works with labels as well as with matches.
Deliveries 3 and 4 landed together (decision 12).

Delivery 1 starts after #2654 (one question at task start) and #2667 (the compact tool profile)
merge, because both change the same tool files.

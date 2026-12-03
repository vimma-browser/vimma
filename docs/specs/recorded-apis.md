# Spec: recorded-apis

Status: accepted (phase 0, the technical check on `fixture:` pages, passed: phases 1 to 4 can be
built) · Area: `packages/vimma-core/src/api/` (new `recorded-shape.mjs`: one request and
its reply in, a shape out; new `recorded-index.mjs`: a recorded description in, the operation
index of agent-apis out; `config/apis-file.mjs` for `source`; `api/api-allowance.mjs` and
`agent/agent-prompt.mjs` for a recorded write's allowance); `src/browser/base/content/vimma/`
(new `services/ApiRecorder.sys.mjs`: the recording, its observer and its caps;
`services/ApiHost.sys.mjs` and `services/api-net.mjs` for a recorded service's calls;
`ctl/agent-commands.mjs`; `host/AgentGate.sys.mjs`; `ui/` for the status bar's mark, the
question and the picker); `tools/vimma-ctl/src/mcp/` (the instructions); `docs/guide.md`;
`docs/security/` · Upstream patches: none · ADR: none new
([019](../adr/019-agents-over-mcp.md) and [026](../adr/026-module-layering.md) apply)

Issues: [#1716](https://github.com/vimma-browser/vimma/issues/1716),
[#1717](https://github.com/vimma-browser/vimma/issues/1717) (phase 0)

Builds on [agent-apis](agent-apis.md) (services in `apis/`, the operation index, `vimma_api_find`,
`vimma_api_call`, `vimma_api_propose`, try and keep, purpose and `only`, batches, rates and
back-off), [vimma-mcp](vimma-mcp.md) (the agent workspace and the agent gate),
[mcp-checkpoints](mcp-checkpoints.md) (payment signals) and [mcp-grants](mcp-grants.md). Rule
numbers such as M33 and F1 are those of `docs/security/`. Engine paths are relative to `engine/`
and were read in Firefox 161.0 (`config/milestone.txt`). Vimma paths are under
`src/browser/base/content/vimma/` unless they start with `packages/`, `tools/`, `tests/` or
`docs/`; they were read at commit `445c63f2`, and those cited in behaviours 36 to 40 and
decisions 22 to 24 at commit `151cb911`. Anything not confirmed from source or by
measurement is marked **unverified**.

## Summary

A site that publishes no API description still has an API: the JSON requests its own pages make.
With this feature the user records those requests while the site is used in the agent workspace,
by hand or by an agent, and Vimma writes a description of the operations it saw. An agent can
then propose the few operations its task needs, the user answers one question, and later tasks
call those operations as structured requests instead of driving pages. Vimma stores shapes
only, never values. A recorded service's write asks; under a grant the user may answer a
write's question with `m`, which allows 50 more writes of that operation.

## Problem

agent-apis gives an agent a service's published API, described by an OpenAPI document. Most
sites a person uses every week publish none: a grocery shop, a library, a transport operator.
For these an agent works through pages (agent-apis decision 32), which costs many steps and
much context for data the site's own pages fetch as compact JSON:

- **Steps.** Adding ten products to a basket through pages is, for each product, a search page,
  an element list and a click. The site's page does the same with one search request and one
  basket request per product.
- **Context.** A search result read as a page carries navigation, filters, banners and footers.
  The JSON behind it carries the products, and `fields` (agent-apis behaviour 11) keeps only
  the fields the task needs.
- **Repetition.** A weekly task pays the same page cost every week, although the site's
  requests have the same shape each time.

agent-apis left this out for stated reasons. Its decision 19 rejects cookie authentication for
published APIs and leaves "learning an API from a page's own JSON requests" to a spec of its
own, naming three questions: which requests are safe to repeat, how long a learnt shape lives,
and what a page can plant. Its decision 32 rejects a description that an agent wrote, because a
question cannot show the user whether such a description is honest. This spec answers those
questions and keeps both rejections where they stand.

## Behaviour

Terms: a **recording** is the time between `:api record <name>` and its stop. The **site** of a
recording is the registrable domain (the public suffix plus one label) of the tab it started
on, and its **own hosts** are that domain and the hosts under it. A **shape** is what Vimma
keeps of a request and its reply: names, types and structure, with no value. A **seen
operation** is one shape with an id. A **recorded service** is a service of agent-apis whose
file says `source = "recorded"`. The **caller** of a call is the agent that makes it, and the
**caller's container** is the one that agent's pages are in: the agent workspace's own
container for an **MCP agent**, which here is an MCP client's connection that belongs to no
conversation, and the conversation's own container for a conversation of the built-in agent,
an agent CLI it runs included (M52; [agent-chat-v2](agent-chat-v2.md) Behaviours 36 to 41;
M80). Everything here is behind `vimma.feature.api_record` (default `false`) and needs
agent-apis to be in force.

### Recording

1. `:api record <name>` starts a recording of the current tab's site. The name follows
   agent-apis behaviour 2. The command is refused, with the reason, when the current tab is not
   in the agent workspace, when its page is not `https`, when its host fails agent-apis
   behaviour 4 (a local address), in a private window, when a recording is already running,
   and when the name is taken by a service that is not a recording of the same site.
2. Before the recording starts, Vimma shows a notice in its own interface and takes `y` or
   `n`:

   ```text
   Record shop.example as "shop"? Vimma keeps the shapes of the site's JSON requests, not their
   values. The site may not allow automated use and may restrict your account.   y record · n no
   ```

3. While a recording runs, the status bar shows a mark with the name and the number of seen
   operations, `● rec shop 9`, in every window. The mark **must** be visible for as long as any
   request is observed.
4. A recording stops on `:api record stop`; when the tab it started on closes; when the agent
   workspace is closed or removed; when Vimma quits; when MCP or the feature is turned off; and
   at a cap of time or of observed requests (behaviour 33). A stop for any reason but the
   command shows a notice that names the reason.
5. Only the user starts, stops and approves a recording. No agent tool, page or control-socket
   command does: `vimma_api_propose` for a name that is not recorded, and any tool argument
   that asks for a recording, is a tool error that says the user starts one with
   `:api record <name>`.
6. While a recording runs, the user or an agent may use the site's pages in the agent
   workspace. Page tools work as they do without a recording, with every question, checkpoint
   and limit they have.
7. A request is observed only when all of these hold: it comes from a tab of the agent
   workspace whose top-level page is on the site; its address is `https` on one of the site's
   own hosts; a page's script made it with `fetch` or `XMLHttpRequest`; and its reply's content
   type is JSON (`application/json` or a type ending in `+json`). A GraphQL request is such a
   request whose JSON body, or query string, holds a `query` or a persisted-query hash. Every
   other request is ignored: documents, images, scripts, fonts, beacons, WebSockets, requests
   to other sites, and requests of other workspaces.
8. A request is **never** recorded when its path, its GraphQL operation name or its body's
   top-level field names hold one of the words order, checkout, pay, payment, purchase, buy,
   billing or card, or a phrase of `PAY_PHRASES`, matched as agent-apis behaviour 50 matches
   words; or when the tab's page shows a payment signal of M33 (a payment card field in any
   frame) at the time of the request. Such a request leaves no shape. The seen list gives only
   their number, `3 requests not recorded (order or payment)`.

### What is kept

9. From an observed request Vimma keeps, as its shape:
   - the method, the host and a **path template**: each path segment stays literal only when
     it is 1 to 32 characters of letters, `-` and `_`; every other segment becomes a parameter
     (`/api/products/{p1}`), and a literal segment seen with several values at the same place
     becomes one too;
   - the names of its query parameters and, for a JSON body, the names and JSON types of its
     fields to three levels;
   - for GraphQL, the operation's name, its type (query, mutation or subscription), the names
     and types of its variables, the persisted-query hash when the request carried one, and the
     query document when it holds no string literal;
   - from the reply, its status and the names and JSON types of its fields to three levels.
10. Vimma **must never** keep a value: no query value, body value, reply value, cookie, or
    value of an `Authorization`, anti-forgery or other header. The names of the request
    headers a page's script set are kept, without values.
11. Requests of one method, host and path template (for GraphQL, one operation name and type)
    are one seen operation. Its id is derived from them (`get-api-products-p1`,
    `query-SearchProducts`), is unique in the recording, and is the id `only` and
    `vimma_api_call` use.
12. A seen operation is a **read** when its method is `GET` or `HEAD`, or when it is a GraphQL
    operation of type query. Every other method, every GraphQL mutation and subscription, and
    every request whose kind Vimma cannot tell is a **write**. Only the user relabels a write
    as a read (behaviour 20).
13. Raw traffic (addresses with their values, headers, bodies) is held in the parent process's
    memory while the recording runs and is discarded when it stops. It **must never** reach the
    profile, a file, the browser console, `:mcp log`, a tool result or a model.
14. After a stop, the seen list (shapes only) stays in memory until Vimma quits, until
    `:api remove <name>`, or until a new recording of that name replaces it. `:api` lists it as
    `recorded, not kept`, and its view shows every seen operation with its id, method, host,
    path template, `read` or `write`, and the number of times it was seen.

### The proposal

15. `vimma_api_find(service)` on a recorded name returns the seen operations as agent-apis
    behaviour 10 returns a published service's, inside the untrusted-content delimiters (M7),
    marked `not approved` until the user has answered a proposal for them.
16. `vimma_api_propose(name, purpose, only)` on a recorded name asks the user to let the agent
    use some of the seen operations. `purpose` follows agent-apis behaviour 35. `only` lists 1
    to 20 seen operation ids. The proposal is refused before anything is asked when a
    recording of that name still runs, when an id is not in the seen list, when an operation's
    host is not one of the site's own hosts, and when `spec` or `base` is given. An operation
    that behaviour 8 excludes has no id, so it cannot be named.
17. Vimma asks one question, every time, under any grant, with `t`, `k` and `n` only
    (agent-apis behaviour 30):

    ```text
    ▲ agent proposes shop (recorded) · for: weekly groceries · 5 of 9 operations: search-products, get-product, get-basket (reads); add-to-basket, set-basket-quantity (writes, asked)   t try · k keep · n no
    ```

    The question names every proposed operation, reads first, and the site. The full seen
    list stays in the service's view.

18. `t` puts the proposed operations in force in memory, for the proposing agent, as a tried
    service is (agent-apis behaviour 31); a tried recorded service reads only. `k` writes the
    service's files (behaviour 21). `n` leaves the seen list as it was.
19. Widening is a new proposal: a proposal that names more seen operations of a recorded
    service in force asks again and shows what it adds, as agent-apis behaviour 55 does.
20. Without an agent, the user opens the seen list from `:api` and marks operations in a
    picker; `k` there keeps the marked ones, with a purpose the user types. No question
    follows, because marking them is the choice. In the picker, `r` on a seen write marks it
    as a read before the keep, and `r` again takes the mark off; the row shows the
    operation's method, path template and field names while it is selected. An agent's
    proposal never carries such a label. An operation's id cannot be renamed, in the picker or
    later.

### A kept recorded service

21. A kept recorded service is two files in `apis/`, both written with mode 0600 through the
    writer of F1:

    ```toml
    # ~/.config/vimma/apis/shop.toml
    source = "recorded"
    site = "shop.example"
    purpose = "weekly groceries"
    only = ["search-products", "get-product", "get-basket", "add-to-basket"]
    write = false
    proposed = true
    ```

    and `apis/shop.recorded.json`, the recorded description: every seen operation's shape, in
    Vimma's own format, with the date of the recording. A file with `source = "recorded"`
    **must not** hold `spec`, `base`, `auth`, `token_header`, `token_query` or a `[headers]`
    table; `site` takes the place of `base`. `source` defaults to `"published"`.

22. Vimma compiles the recorded description to the operation index of agent-apis, so
    `vimma_api_find` and `vimma_api_call` work on a recorded service as on a published one,
    with `fields`, `max_chars` and the untrusted-content delimiters.
23. A call of a recorded operation is built from its shape and the agent's arguments: the
    recorded host and path template with each path argument encoded as one segment, the
    declared query parameters, and a JSON body whose top-level fields are among the recorded
    ones. A request **must** go only to an `https` address on one of the site's own hosts; an
    operation outside `only`, an argument the shape does not hold and a redirect are handled
    as agent-apis behaviour 13 handles them. Two checks are made on path arguments before anything is asked, because a segment
    recorded as a parameter takes any value the agent passes: a call **must** be refused
    when a path argument equals, compared without regard to case, a literal segment that
    another operation of the description has at that place for the same method and host;
    and a call whose method is not `GET` or `HEAD` **must** be refused when a path argument
    holds a word or phrase of behaviour 8, also when the user labelled the operation a
    read. A recorded call **must not** reach a loopback or
    local network address. The origin a call is made for (the `https` origin of the page its
    operation was recorded from, in the caller's container) holds a session-only deny of the
    loopback and local network permissions, so while the deny is held, at most until Vimma
    quits, pages of that origin in that container are refused the loopback and local network
    as well, without a prompt. The deny is set in each container a call is made from, and in
    no other (decision 11).
24. A call is made in the caller's container: the request carries that container's cookies
    for its host, and no other credential, so a conversation's call uses the conversation's
    own sign-in on the site and an MCP agent's call the agent workspace's. A cookie that
    supplies a derived value (behaviour 27) is read from the same container, and the read
    that supplies one is made in it. A call **must** be refused before anything is asked or
    sent when the caller's container holds no cookie for any of the site's own hosts, and
    the check is made again after a question's yes, before the request is sent. The tool
    error says where to sign in first:
    `sign in on the site's page in this conversation first` for a conversation,
    `sign in on the site's page in the agent workspace first` for an MCP agent. The refusal
    marks nothing stale and counts towards no daily cap (decision 21). `:api token` is
    refused on a recorded service.
25. The first call of a recorded service on a connection asks even under a grant, once, as a
    token service's first read does (agent-apis behaviour 16), and says whose sign-in the
    call uses: `this conversation's sign-in on shop.example` for a conversation,
    `the agent workspace's sign-in on shop.example` for an MCP agent. The question of a
    write (behaviour 26) names the sign-in in the same words.
26. A write of a recorded service **must** ask, showing the request as agent-apis behaviour
    17 shows it, unless a standing allowance covers it (behaviours 36 to 40). So the first
    write of each operation on a connection under a grant always asks, and without a grant
    every write asks, with `y` and `n` only. The question of a GraphQL write shows the
    operation's name and each variable as a field with its value, as a body's top-level
    fields are shown, whether the operation is sent by `POST` or by `GET`; for an operation
    of unknown type it also says `Vimma cannot tell whether it reads or writes`. A batch of
    writes (agent-apis behaviours 38 and 51) is allowed and asks once for the batch, with
    `y` and `n` only. `write` is `false` until the user runs `:api set <name> write on`,
    which is refused, as for a published service, while the file carries `proposed = true`
    (agent-apis behaviour 44). `:api confirm <name>` on a recorded service shows its site,
    its purpose and the approved operations, reads and writes, in place of the `base` and
    `spec` a published service's shows, and takes `y` or `n`. The notice of `write on` says that a write asks, that `m` on its question
    allows 50 more of that operation, and that `:api set <name> write_allowance off` turns
    that off.
27. A value the site derives is fetched fresh for each call and never stored: the recorded
    description says where it comes from, as `X-CSRF-Token: field csrfToken of get-session`
    or `X-XSRF-TOKEN: cookie XSRF-TOKEN`. When the source is a field of another reply, Vimma
    calls that operation itself. It may be any read of the kept description, in `only` or not.
    The call counts as a read for the rates and the daily cap (behaviours 28 and 33) and is
    logged in `:mcp log` as Vimma's own; its reply never reaches the agent. The question of a
    write that needs it names it (`with a token from get-session`), and Vimma makes it again
    for each write an allowance covers (behaviour 40). A call whose derived value cannot be
    fetched is a tool error that says to use the pages.
28. Recorded calls run at the pace of a person: writes, the writes an allowance covers
    (behaviour 40) and batches at the batch pace of
    agent-apis behaviour 51 (one request a second), reads at the rates agent-apis
    behaviour 47 gives a published service's reads, by the same rows, and all of them under a
    daily cap per service (behaviour 33). The site's back-off
    is kept as agent-apis behaviour 48 keeps it. A recorded service is called only during an
    agent's task that the user started: Vimma makes no scheduled or background call to it.

### Drift

29. An operation is marked **stale** when a call's reply is not JSON (an HTML page or a
    challenge), when a top-level field the shape holds is missing from a reply of the recorded
    status class, when a GraphQL reply reports an unknown persisted query (the code
    `PERSISTED_QUERY_NOT_FOUND`, whatever the status), or when three calls of the operation in
    a row get a reply of a status class other than the recorded one. The tool error says that
    the operation no longer matches the site and to use the pages. A stale operation is
    refused before anything is sent, until the service is recorded again; `:api` shows the
    service as `stale` with the number of stale operations.

    One JSON reply with a 4xx or 5xx status marks nothing: it goes back to the agent as a
    tool error with its status and its body as untrusted content, as agent-apis behaviour 14
    returns a 4xx reply. A reply that asks for back-off is handled as behaviour 28 says, and
    any other reply with status 401 or 403 is a tool error that says to sign in on the site's
    pages: `in this conversation` for a conversation's call, `in the agent workspace` for an
    MCP agent's. These two mark nothing, JSON or not, and leave the count of three as it is; a
    reply of the recorded status class starts the count again.

30. Recording a kept service again is the user's act: `:api record <name>` on the same site.
    At its stop Vimma shows a diff against the kept description (operations added, gone and
    changed, by id) and takes `y` to replace the description or `n` to keep the old one.
    Operations in `only` that are gone are listed and removed from `only`; no operation is
    added to `only` by a new recording.
31. A kept description older than 30 days shows a warning in `:api` and in the first-call
    question of behaviour 25, with its age and the remedy (`recorded 34 days ago; record it
again with :api record shop`). Calls keep working; the warning goes when the service is
    recorded again.
32. With the feature off, in a private window, and outside the agent workspace, nothing is
    observed, no recorded service is in force and `:api record` says why.

### Caps and their settings

33. A recording stops after 30 minutes or 1,000 observed requests, whichever comes first. A
    recorded service makes at most 1,000 reads and 200 writes a day, counted for each service
    across connections over the 24 hours before the call, and across restarts (only the times
    of calls are kept, never a value). A call over a daily cap is denied as `busy` with the
    time it frees, before anything is asked or sent, and the error says to use the pages.
34. The four caps are keys of `[mcp]` in `config.toml`:

    | Key                       | Default | Bounds      | What it caps                         |
    | ------------------------- | ------- | ----------- | ------------------------------------ |
    | `record_max_minutes`      | 30      | 1 to 120    | The length of one recording          |
    | `record_max_requests`     | 1,000   | 10 to 5,000 | The observed requests of a recording |
    | `recorded_reads_per_day`  | 1,000   | 1 to 5,000  | A recorded service's reads a day     |
    | `recorded_writes_per_day` | 200     | 0 to 1,000  | A recorded service's writes a day    |

    Each is an integer. A value that is not an integer or is outside its bounds is a config
    error, as for every `[mcp]` key: the status bar names it and the config last loaded stays
    in force (`docs/security/08-config-toml.md`, F2). No value turns a cap off. `0` writes a
    day lets no recorded service write, whatever its `write` says.

35. A change to a key applies when `config.toml` is next read: a running recording keeps the
    caps it started with, and a daily count already above a lowered cap denies the next call.

### A standing allowance for writes of one recorded operation

36. Under a grant, the question of a single write offers `m` beside `y` and `n`, as agent-apis
    behaviours 39 and 50 offer it for a published service. `m` sends this write and allows,
    for that connection under that grant, up to 50 more writes of the same operation, which
    then run without a question. A count typed before `m` is ignored. Whatever behaviours 36
    to 40 do not state is as agent-apis behaviours 39 to 42 and 50 state it for a published
    service, and as M86 states it: a kept service only, `x`'s mute, and `m` pressed after the
    grant ended being a yes to that write alone.

    ```text
    ▲ agent wants to send a request with this conversation's sign-in on shop.example: shop → POST https://shop.example/api/basket/lines  productId "771" quantity 2   y send it · m this and 50 more post-api-basket-lines · n stop · :mcp request shows it whole
    ▲ agent wants to send a request with this conversation's sign-in on shop.example: shop → PUT https://shop.example/api/basket/lines/771  quantity 3   y send it · m this and 50 more put-api-basket-lines-p1, any p1 · n stop · :mcp request shows it whole
    ```

    The hint names the operation by its id and, as agent-apis behaviour 50 does, the value of
    every path argument that is fixed and the name of the last when it is free (behaviour
    38). A recorded path's arguments are named `p1`, `p2` by their place (behaviour 9), which
    is also where the id shows them. The id is shown as M90 shows one, in the hint, the
    notices, the status bar and the log.

37. `m` is offered only when all of these hold:
    - the connection has a grant in force; without one the question has `y` and `n` only;
    - the question is a single write's, never a batch's;
    - the service's file does not set `write_allowance = false`. The key is the one of
      agent-apis behaviours 3 and 40, with the same default (`true`) and the same command,
      `:api set <name> write_allowance on|off`;
    - the method is not `DELETE`;
    - the operation's id, its path template, its GraphQL name and the value of every path
      argument of the request hold none of the payment phrases and none of the words of
      agent-apis behaviour 50 (delete, remove, destroy, cancel, revoke, transfer, archive,
      merge, publish, invite, send), each matched as that behaviour matches words;
    - none of the words password, email and phone is in those places, in the names of the request's top-level body fields or variables, or in the field names
      one level down in a field or variable whose value is an object;
    - the request's address is on the operation's recorded host and fits its path template,
      so that every path argument is read from it.

    None of these withholds `m`: a derived value (behaviour 27); a GraphQL operation of
    unknown type, sent only as a persisted-query hash; a description older than 30 days
    (behaviour 31). A service that still carries `proposed = true` has no writes (behaviour
    26), so the question of `m` does not arise for it.

38. A later write is covered only when all of these hold; any other write asks as behaviour 26
    says, and the allowance stays for those that fit:
    - it is a single write of the connection that was asked, under the grant `m` was pressed
      under, and it is sent in the container the asked write was sent in (the caller's,
      behaviour 24). An allowance **must never** cover a write of another conversation, of
      another MCP agent or of another container;
    - it is a write of the same service and the same operation id, and that operation is, in
      the description in force, what it was when the question was made: nothing that the
      diff of behaviour 30 compares differs (its method, hosts, path template, query and
      header names, body and reply shapes, GraphQL shape, the sources of its derived values,
      its label as a read or a write), for the operation and for the read each of its
      derived values comes from. Replacing the description moves the service's revision, so
      a question that waited across it sends nothing and makes no allowance (agent-apis
      behaviour 18);
    - its own question would still offer `m` (behaviour 37), read from this write's path
      arguments and field names;
    - it is shaped like the write that was asked, as agent-apis behaviour 50 says: the same top-level body field names, the same field names one level down in each field
      whose value is an object, the same query parameter names, and a body no longer than
      twice the one asked, or 2,000 characters when that is more. For a GraphQL operation
      the variables stand for the body wherever they are sent, in the body or, by `GET`, in
      the query: their names, their fields one level down and their length as JSON;
    - every path argument but the last has the value it had. The last one is free only when
      its value in the write that was asked holds a digit, and a covered write's value must
      hold one too; a last argument without a digit is fixed like the others.

39. The allowance ends, and the next write of that operation asks again, when any of these
    happens:
    - 50 covered writes have been sent;
    - the grant ends, the service's file changes or is removed, or Vimma quits, as agent-apis
      behaviour 41 says;
    - the kept description is replaced (`y` at the diff of behaviour 30), which ends every
      allowance for that service on every connection, or the operation no longer is what it
      was (behaviour 38);
    - the operation is marked stale (behaviour 29);
    - a covered write fails: a status of 400 or above, a timeout, an unknown outcome, a
      redirect, one reply of another status class than the recorded one, a reply that is not
      JSON or lacks a top-level field the shape holds, an unknown persisted query, for a
      GraphQL operation a reply whose top level holds `errors`, a derived value that cannot
      be fetched, or the refusal of a container that holds no cookie for the site (behaviour
      24).

    A covered write that is denied as `busy` (the write rate, the site's back-off or the
    day's cap) sends nothing and leaves the allowance as it was. An agent holds at most
    one allowance for an operation, and `m` on a later question of the same operation starts a
    new count of 50, never adds to one.

40. Every covered write is built and checked as any recorded call is (behaviours 23 and 24),
    and counts as a write towards the day's cap (behaviour 33), the write rate of agent-apis
    behaviour 47 and the pace of behaviour 28. The read Vimma makes for a derived value is
    made for each covered write and counts as a read. Every covered write is shown as it
    happens, as agent-apis behaviour 42 shows one: a `:mcp log` row with the outcome
    `allowed (writes of post-api-basket-lines, 3 of 50)`, a notice with the method, the whole
    address and its number, `shop POST https://shop.example/api/basket/lines (allowed, 3 of
50)`, the same text as a transcript line in Vimma's chat, the status bar's
    `▲ shop post-api-basket-lines 47 left`, and a line in `:mcp`. The notice after `m` says
    whose sign-in the writes use, in the words of behaviour 25:

    ```text
    allowed shop POST https://shop.example/api/basket/lines and 50 more post-api-basket-lines with this conversation's sign-in on shop.example, without asking, until the grant ends (ctrl+b shift+a ends it)
    ```

    No agent command, agent key or page reaches `m`, `write_allowance` or `:api set`, and the
    agent instructions tell an agent never to ask for the allowance or suggest it, as for a
    published service (M86).

## Research

### Vimma today

- **Three observers already watch the agent workspace's requests, none reads a body.**
  `ctl/AgentConsole.sys.mjs` logs failed requests from `http-on-stop-request`, keeps only
  requests whose `loadInfo.originAttributes.userContextId` is the agent container's and that
  carry no `privateBrowsingId`, and finds the tab by `loadInfo.browsingContext.top.browserId`.
  `actors/submit-marks.mjs` cancels a form submission the user was not asked about from
  `http-on-opening-request`. `ctl/AgentPages.sys.mjs` observes `http-on-examine-response` and
  its cached and merged forms for documents of the agent container. A recorder needs the same
  filters, and in addition the request's and the reply's body.
- **The API channel sends no cookie.** `services/api-net.mjs` makes each request on a channel
  whose loading principal is the system principal and whose triggering principal is
  `https://agent-api.vimma.invalid` in the agent container, with `LOAD_ANONYMOUS`,
  `INHIBIT_CACHING` and `redirectionLimit = 0` (agent-apis decision 5). A recorded call needs
  the same channel without `LOAD_ANONYMOUS`.
- **Payment signals exist.** `PAY_PHRASES` (`packages/vimma-core/src/agent/agent-checkpoint.mjs`)
  and the card-field check of M33 are what the page tools use to ask before a payment step.
- **The index and the tools take any source.** The operation index is built by a pure module
  from a parsed description (agent-apis decision 10); nothing in `vimma_api_find` or
  `vimma_api_call` depends on OpenAPI once the index exists. This was read from the spec, not
  from the module's code: **unverified**. (Since verified: read in the code at commit
  `55e6ddb8`. `indexDescription` in `packages/vimma-core/src/api/openapi-index.mjs` is the only
  place a description is read, called from `services/api-index-worker.mjs`; `vimma_api_find`
  and `vimma_api_call` (`api-agent.mjs`, `api-request.mjs`) read only the index. The index
  holds fields a description fills (`openapi`, `servers`, `schemes`, checked by
  `readCacheEntry` in `api-services.mjs`), so a recorded index fills them itself, and the
  route that gets an index (download, worker, cache) is the part a recorded source replaces.)

### Capturing a body from chrome code (Firefox 161.0)

- DevTools' `NetworkObserver` captures bodies in the parent process without a debugger
  attached to a page. For a reply it wraps the channel's listener: `nsITraceableChannel`'s
  `setNewListener` with an `nsIStreamListenerTee` that copies the stream into a pipe
  (`devtools/shared/network-observer/NetworkObserver.sys.mjs:1286-1326`). For a request it
  reads the upload stream (`NetworkHelper.readPostDataFromRequest`,
  `devtools/shared/network-observer/NetworkHelper.sys.mjs:184`, called at
  `NetworkObserver.sys.mjs:1344`). Its constructor takes an `ignoreChannelFunction` that
  filters channels and a `bodyLimit` (`NetworkObserver.sys.mjs:245-281`).
- WebDriver BiDi uses that class from chrome code with its own filter and no DevTools server:
  `remote/shared/listeners/NetworkListener.sys.mjs:73-79`.
- The DevTools files are packaged with the browser
  (`browser/installer/package-manifest.in:239-244`). Whether Vimma's release build loads
  `resource://devtools/shared/network-observer/NetworkObserver.sys.mjs` is **unverified**.
  (Since verified: the module loads in Vimma's build
  (`browser_vimma_api_record_probe_capture.js`), and the 0.1.24 package holds it in
  `browser/omni.ja` under the `resource://devtools/` mapping of its `chrome.manifest`.)
- Whether a tee on a reply's listener changes what the page receives or when (content
  decoding, a reply served by a service worker or from the cache) was not run: **unverified**,
  and measured in phase 0. (Since verified by `browser_vimma_api_record_probe_capture.js`:
  with an `ignoreChannelFunction` for the agent container, the request body and the decoded
  reply body of a page's `fetch` and `XMLHttpRequest`, plain and gzip-encoded, are captured,
  and the page receives the same text as with no observer. A reply from the HTTP cache is
  captured and marked as such (`addCacheDetails`). A reply a service worker makes is captured
  and marked as from the worker; a reply a worker passes on with `fetch` is seen twice, as the
  page's request and as the worker's own, both with both bodies, so the recorder keeps one of
  the two. Requests of another container, or of none, reach the filter and are not captured.)

### Cookies on a parent request

- agent-apis' research left this open: whether SameSite cookies go with a system-principal
  request without a browsing context depends on `CookieCommons::IsSameSiteForeign`
  (`netwerk/cookie/CookieCommons.cpp:612-728`), **unverified**. A site's own requests are
  same-site and send `SameSite=Strict` and `Lax` cookies alike, so a recorded call that is
  treated as cross-site lacks the session. (Since verified by
  `browser_vimma_api_record_probe_cookies.js`: the API channel with the agent container's
  origin attributes and without `LOAD_ANONYMOUS` sends no cookie at all, because a channel made
  without a document gets cookie jar settings that block every cookie
  (`netwerk/base/LoadInfo.cpp`, `CreateCookieJarSettings`). Given cookie jar settings made by
  `nsICookieJarSettings.initWithURI` with the request's address, as Firefox does for a
  download an extension starts (`toolkit/components/downloads/DownloadCore.sys.mjs`), it sends
  the container's `SameSite=Strict`, `Lax` and `None` cookies, none of another container and
  none without a container. With the system principal as the loading principal this holds for
  every triggering principal tried (the system principal, `https://agent-api.vimma.invalid`,
  the site's origin, another site's origin), and with the site's origin as both. The
  triggering principal decides `Sec-Fetch-Site`: `cross-site` for the API principal and
  another site, `none` for the system principal, `same-origin` for the site's own origin.)
- Sites check more than cookies on their internal endpoints: an `Origin` or `Referer` of the
  site, an anti-forgery header whose value a page or a cookie supplies, and sometimes a
  signature a script computes. Which of these a parent request can supply is the subject of
  phase 0; nothing here was measured. (Since verified by
  `browser_vimma_api_record_probe_csrf.js`, against a fixture endpoint that checks the
  `Origin`, a `Referer` of the site and an `X-CSRF-Token` header equal to a cookie: with the
  site's origin in the agent container as the triggering principal, Firefox writes the site's
  `Origin` itself (`nsHttpChannel::SetOriginHeader`), a `referrerInfo` sends the page's full
  `Referer`, and the token read from the container's cookie passes. The API principal sends
  its own `Origin`, which is refused; an `Origin` set with `setRequestHeader` is kept but
  `Sec-Fetch-Site` stays `cross-site`; the system principal trims the `Referer` to the origin.
  A signature a script computes was not probed. A persisted GraphQL query replays from the
  parent with the captured hash, and an unknown hash answers status 200 with
  `PersistedQueryNotFound` (code `PERSISTED_QUERY_NOT_FOUND`), so drift is read from the body,
  not the status (`browser_vimma_api_record_probe_graphql.js`).)

## Design

1. **The user starts and stops a recording, and no agent can.** `:api record <name>` and
   `:api record stop` are commands of the command line, which agent keys do not have
   (mcp-drive D9), because a recording decides what is observed and what later becomes
   callable with the user's sign-in, and that choice must not be within reach of an agent
   that a page can steer. An agent may ask in words. Rejected: an agent tool that asks the
   user to start one, because a question an agent can raise at any moment turns the
   recording into something the user allows by habit.
2. **A recording is visible, bounded and tied to one site.** The status bar shows a mark while
   it runs, and it stops on the command, with its tab or the agent workspace, and at a cap of
   time and requests (behaviours 3 and 4), so that an observer of request bodies never runs
   unnoticed or without end. It observes only the agent workspace, because that container
   holds none of the user's other sign-ins (vimma-mcp decision 7), and only the named site's
   own hosts, because a recording that followed a page's third-party requests would describe
   services the user did not name.
3. **Only script-made JSON requests are observed, GraphQL included.** `fetch` and
   `XMLHttpRequest` requests with a JSON reply are what a site's pages use as their API, so
   they are what a structured call can repeat; documents and form submissions stay page steps
   with their own checkpoints. GraphQL is in scope here, although agent-apis leaves it out,
   because sites without a published API use it often and its operations carry a name and a
   type that tell reads from writes (decision 9).
4. **Vimma writes the description from the traffic, whoever drives the pages.** The user or an
   agent may use the site during a recording, because the description holds only what the site
   itself sent and received in that time. An agent supplies no part of it: it cannot add an
   operation, name a host or state a shape. agent-apis decision 32 rejects a description an
   agent wrote, since a question cannot show whether it is honest; here the browser is the
   author and the agent is at most the hand on the page, so that objection does not apply.
   What an agent can still influence is which requests the site makes, which decisions 5, 6
   and 8 bound. Rejected: an agent submitting a description for Vimma to check against
   traffic, because checking a free-form document is harder to get right than not accepting
   one.
5. **Shapes only.** Vimma keeps path templates, names, types, GraphQL operation names and
   persisted-query hashes, and never a value (behaviours 9 and 10), because a recording sees
   the user's signed-in traffic: addresses, baskets, session cookies and anti-forgery tokens.
   A file of shapes can be kept, read and shared with a model without holding any of them.
   Raw traffic stays in memory and is discarded at the stop (behaviour 13), so that a crash
   report, the log or the profile never holds it. A path segment stays literal only when it
   is short and made of letters, because identifiers are mostly numbers, hashes or mixed
   strings; the rule errs towards a parameter. A GraphQL document is kept only without string
   literals, because the document is the site's program text while a string literal in it may
   be the user's data. Rejected: keeping sample values to make calls easier to build, because
   one sample is one leaked value; keeping reply bodies as examples, for the same reason.
6. **Order, checkout and payment requests are never recorded.** A request whose path,
   operation name or field names read as ordering or paying, and any request made while the
   page shows a payment signal of M33, leaves no shape (behaviour 8), so that no proposal,
   picker or later call can name it. Paying stays a page step with its checkpoint, which shows
   the user the page and its total. The filter is by words and signals, so it can miss an
   operation worded otherwise; decision 9 is the second line, since the first write of each
   operation still asks and shows its method, whole address and fields, and an allowance
   covers only more of that operation (decision 22). The filter is applied again when a call
   is built (behaviour 23), because a path segment that was recorded as a parameter (three
   actions at one place, `/cart/add`, `/cart/update` and `/cart/coupon`, are one operation
   `/cart/{p1}`) takes any value the agent passes: a call whose method is not `GET` or `HEAD` and whose path argument holds one of the
   words is refused, so that `/cart/checkout` cannot be reached as an argument, and an
   argument equal to another operation's literal segment is refused, so that an operation
   outside `only` cannot be reached through one inside it. The check is by method and not
   by label, because a `POST` the user labelled a read runs without a question. `GET` and
   `HEAD` calls are not checked for the words, because a product's name in a path
   (`/products/gift-card`) would be refused and a read pays for nothing. The two checks
   stop these two cases and no more: an action that was never recorded and holds none of
   the words (`/cart/submit`) can still be named by an argument, and then asks as a single
   write that shows its whole address.
   Rejected: recording such operations and refusing them at call time, because a description
   that holds them invites a later change that lets them through.
7. **The agent picks the operations its task needs, and Vimma asks one question.** After the
   recording the agent names seen operations and states a purpose, and the user answers `t`,
   `k` or `n` once (behaviours 16 to 18), because the agent knows what its task needs while a
   list of every seen operation is noise to a user, and one question with a purpose and named
   operations can be judged at a glance, as agent-apis decision 30 argues for published
   services. Vimma refuses an operation it did not record, a host outside the site and
   anything decision 6 excludes, so the agent's only freedom is to choose a subset of what the
   browser saw. The full list stays in the service's view, so that the user can see what was
   left out. Widening is a new proposal, because the user's yes covered named operations.
   Rejected: approving every seen operation at once, because the reach of the service would
   then be whatever the site happened to request during the recording.
8. **Without an agent, the user picks from the seen list.** The picker of behaviour 20 keeps
   marked operations without a question, since marking them is the choice itself and a question
   would repeat that choice.
9. **Everything that is not plainly a read is a write, and a write asks.** Every non-`GET`
   request, every GraphQL mutation and every request of unknown kind is a write (behaviour
   12), and a write asks with its method, whole address and fields shown (behaviour 26), because the call is
   made with the user's sign-in and a recorded shape carries no summary or documentation, so
   the request itself is what the user can judge. The one exception is a write that an
   allowance covers, which the user gave with `m` on a question of that operation (decision
   22). Batches stay, because a batch shows every request before it is sent. Only the user
   relabels a write as a read, because a site may change state on any request and the label
   decides whether a call runs without a question. Rejected: reading an operation's name to
   guess that it is harmless, because names in a site's internal API promise nothing; the
   words of behaviour 37 only ever withhold `m`, and no word makes a call quieter.
10. **A recorded service is a file in `apis/` with `source = "recorded"` and a description in
    Vimma's own format.** `apis/<name>.toml` holds the approved operations and
    `apis/<name>.recorded.json` the shapes; the description compiles to the operation index of
    agent-apis (behaviours 21 and 22), so that the tools, the rates, the log and `:api` are the
    ones a user and an agent already know. The format is not OpenAPI, because OpenAPI has no
    place for a GraphQL operation with a persisted-query hash, for a value derived from
    another reply or a cookie, or for session authentication scoped to a container, and a
    document bent to hold them would be read wrongly by every other OpenAPI tool. The file is
    JSON because it is written and read only by Vimma, and its name does not end in `.toml`,
    so the folder's reader does not take it for a service (agent-apis behaviour 27). An export
    of a kept description as an OpenAPI document is not part of this spec and has its own
    issue ([#1940](https://github.com/vimma-browser/vimma/issues/1940)), because it has no
    behaviour yet (no command, no place for the file, no rule for which operations fit) and
    nothing in phases 1 to 4 depends on it, so it must not hold up the feature.
11. **Recorded calls carry the cookies of the caller's container: a scoped exception to
    agent-apis decision 5.** A call of a service with `source = "recorded"` is sent from the
    parent process on the API channel with the origin attributes of the caller's container
    and without `LOAD_ANONYMOUS`, and for no other service. Decision 5 sends no cookie so that
    no cookie travels with a token and no signed-in request is made that the user did not ask
    for; a recorded service has no token (behaviour 24), its requests go only to the site's
    own hosts, and the cookies are those of the container the caller's own pages are in, which
    the caller already uses through that site's pages, so the exception gives no reach that
    pages do not give. It is the point of the feature: these endpoints accept nothing else.
    The container is the caller's, the agent workspace's own for an MCP agent and the
    conversation's own for a conversation, because that argument holds for a conversation
    only then: no page of a conversation carries the agent workspace's sign-in (M80), so a
    call in the shared container would act with a sign-in that none of the caller's pages
    can use. It also keeps a call and its fallback, the site's pages, in one session, so
    that what a call changes (a basket) is what the caller's page then shows, and it is what
    agent-chat-v2 V27 and M69 already say of a conversation's API calls. The cost is a
    sign-in in each conversation that calls a recorded service, the cost agent-chat-v2 V28
    accepts for pages. Rejected: every recorded call in the agent workspace's shared
    container, so that one sign-in serves every caller, because that is an exception to M80
    and gives a conversation a sign-in its pages do not have. A container that holds no
    cookie for the site sends nothing (decision 21). The request is made by the parent, not
    by a script in the page, so that the page's scripts cannot see or change it and the
    address rules are enforced where a page has no say. This holds only if phase 0
    shows that such a request carries the session (SameSite cookies, `Origin`, anti-forgery
    values); if it does not, the feature stops at a draft, since no other route keeps the
    request out of the page's reach. Rejected: `auth = "cookies"` as a mode any service can
    set, because agent-apis decision 19's reasons still hold for published APIs. (Since
    verified: phase 0 showed that the session is carried when the channel also has cookie jar
    settings for the site, because without them Firefox sends no cookie, and the site's origin
    in the agent container as its triggering principal with a `referrerInfo` for a page of the
    site, because that gives the site's `Origin` and `Sec-Fetch-Site: same-origin`. Phase 1
    gives the call's principal, the site's origin in the caller's container, the session-only
    denies of the loopback and local network permissions that the API principal holds
    (`services/api-net.mjs`), because the local network check asks about the triggering
    principal. Research, "Cookies on a parent request". The cookie probe ran with the agent
    workspace's own container and with a second one, each sending only its own cookies; the
    `Origin`, `Referer` and anti-forgery probe ran in the agent workspace's own only. A
    conversation's container is a container like those (M80), and that its call
    passes a site's checks is **unverified** until the test of the call covers one.) That
    deny is held by the origin the call is made for, in the caller's container, so while it
    is held (it is session-only: at most until Vimma quits) it also stops pages of that
    origin in that container from reaching the loopback and local network. It is set in each
    container a call is made from, because Vimma keeps permissions for each container
    (`permissions.isolateBy.userContext`, set in
    `src/browser/branding/vimma/pref/firefox-branding.js:249`;
    `extensions/permissions/PermissionManager.cpp:258-270`, `GetOriginAttributesStripFlags`,
    drops the container from the key of these two permissions only without that pref), so a
    deny held in one container covers neither a call nor a page of another. This is
    accepted, because the recorded call needs the site's origin as its triggering principal
    and, between a deny that also covers the origin's pages and a recorded call that holds
    none, the deny is the safer side. Rejected: keeping the API principal and setting
    `Origin` by hand, because
    `Sec-Fetch-Site` then stays `cross-site` and a site that checks it refuses the call. The
    deny alone does not cover every recorded call: Firefox grants local network access
    without asking the permission manager when the triggering principal is same-origin with
    the request, is secure and the connection is not routed elsewhere
    (`netwerk/protocol/http/nsHttpChannel.cpp`,
    `nsHttpChannel::UpdateLocalNetworkAccessPermissions`), which is the case of a recorded
    call to the host its page was on. What refuses such a call to a local address before its
    cookies are written is **unverified**; the pull request that builds the call settles it
    with a test, and its security review confirms it, because behaviour 23's rule must hold
    for every recorded call and not only for one to another of the site's hosts.
12. **Derived values are described, not stored.** An anti-forgery token or a similar value is
    recorded as its source, a field of another recorded reply or a cookie echoed as a header,
    and fetched fresh for each call (behaviour 27), because such a value is a credential with
    a short life, and storing it would break decision 5 and stop working within hours.
    Finding the source means comparing values across requests, which happens in memory
    before the raw traffic is discarded. When the source is a field of another reply, Vimma
    may call any read of the kept description to get it; that call counts as a read, is logged
    as Vimma's own, gives its reply to no agent, and is named in the question of the write
    that needs it (behaviour 27), because the question then says everything the user's yes
    sends. Rejected: requiring the source read in `only`, because the user would have to
    approve an operation the agent never calls and whose reply it never sees.
13. **No anti-bot emulation and no signed requests.** Vimma does not reproduce a signature a
    script computes, a device fingerprint, a challenge's answer or timing meant to look human.
    A site that needs one fails its calls by the rules of decision 14 and the agent falls
    back to pages, because defeating a site's protection is not something a browser should do
    for an agent, and such code would break with every change of the site.
14. **Drift marks an operation stale and sends the agent back to the pages.** HTML where JSON
    was expected, a missing field, a persisted-query error or three replies of another status
    class in a row mark the operation stale, and it is refused until the user records again
    (behaviour 29), because an internal API changes without notice and a call that half-fits
    is worse than a page step that works. The pages are always the fallback, so a stale
    service costs speed, never the task. One JSON reply with a 4xx or 5xx status goes back to
    the agent and marks nothing, and a 401 or 403 says to sign in on the site's pages, marks
    nothing whatever its body, and is not counted among the three, because a wrong id (404),
    a validation error (422) and an expired sign-in are not changes of the site and must not
    cost the user a new recording. A reply that asks for back-off is not counted either,
    because the site's pace is no change of its API (behaviour 28). Rejected: marking an
    operation stale on the first reply of another status class, because one wrong argument
    would then put the operation out of use.
    Recording again is the user's act and shows a diff (behaviour 30), because a new
    description changes what the approved ids mean, and the approval was given for the old one.
    Rejected: refreshing a description on its own from the agent's page traffic, because that
    is a recording nobody started.
15. **Local only, with a plain notice, at the pace of a person.** Vimma ships no recorded
    description and has no way to share one, because a description of a site's internal API
    is made from one user's use of it, and distributing them would make Vimma a tool for
    using sites against their terms at scale. `:api record` says before it starts that the
    site may not allow automated use and may restrict the account (behaviour 2), because that
    risk is the user's and should be taken knowingly. Calls are paced and capped by day, the
    site's back-off is kept, and nothing runs in the background or on a schedule (behaviour
    28), so that a recorded service's traffic stays within what the user's own use of the
    site would produce.
16. **The feature is behind `vimma.feature.api_record`, and phase 0 comes before any product
    code.** The pref defaults to `false` through every phase, so that `main` stays releasable
    (`CONTRIBUTING.md`, "Unfinished features"). Phase 0 is tests against `fixture:` pages and a
    local test server only, because decision 11 rests on three facts that were read and not
    run (Research), and building the recorder before knowing them risks a feature that can
    describe operations it can never call.
17. **Caps that stay out of the way, which the user can change within bounds.** A recording
    stops at 30 minutes or 1,000 requests and a service makes at most 1,000 reads and 200
    writes a day (behaviour 33), because a grocery order with an agent driving the pages
    takes longer than a short cap allows, and a cap that stops a task part-way costs the user
    the task while the site's back-off (agent-apis behaviour 48) and the questions of writes
    (behaviours 26 and 36) still bound what is sent. The four are keys of `[mcp]` (behaviour 34), because the user
    knows the site and the account at stake: one who shops on a strict site can lower them,
    and one whose recording keeps stopping can raise them. The bounds exist for security: an
    observer of request bodies must end by itself and a recorded service must stay near a
    person's use of the site, so no value turns a cap off and the upper bounds (2 hours and
    5,000 requests for a recording, 5,000 reads and 1,000 writes a day) keep each key a cap
    even when `config.toml` is written by a setup step or copied from elsewhere. A running
    recording keeps the caps it started with, so that the cap the user saw when it began is
    the one that ends it. Rejected: 5 minutes and 200 requests with 100 reads and 20 writes,
    and 15 minutes and 500 requests with 300 reads and 50 writes, because both stop an
    ordinary agent-driven order; and fixing the numbers in code, because a user who meets a
    cap would have no remedy but to stop using the feature.
18. **Recorded reads are rated as published reads.** They use agent-apis behaviour 47's rows,
    by the service's state, and no lower rate, because the daily cap of decision 17 and the
    site's own back-off already bound the volume, a lower rate would only make each task
    slower, and one set of rates is simpler to explain and to test. Rejected: 20 reads a
    minute and one a second, because a task of 50 reads would take three minutes where a page
    of results takes seconds.
19. **A kept description warns at 30 days and keeps working.** Drift detection (decision 14)
    catches a change that breaks a call, not one that changes what an operation means, so
    after 30 days `:api` and the first-call question say how old the description is and how
    to record it again (behaviour 31), because a warning costs nothing and names the remedy,
    and 30 days is a span in which a site's front end usually ships several times. Rejected:
    no age rule, because a meaning that changed would go unnoticed; and refusing the service
    after 90 days, because it would break a weekly task that still works.
20. **The user can label a write as a read before keeping; ids are never renamed.** `r` in the
    picker (behaviour 20) marks a seen write as a read, because the user who opens the picker is
    looking at the operation's method, path template and fields at that moment, and without the
    label a search sent as `POST` would run as a write, with a write's questions, rate and daily cap. The label never applies
    to a `DELETE`, `PUT` or `PATCH`, a GraphQL mutation or subscription, or a GraphQL operation of
    unknown type (only ever sent as a persisted-query hash, with no document to read): these stay
    writes and ask as behaviour 26 says, because the method or type says the operation changes something,
    and for an operation of unknown type nobody, the user included, can see whether it reads or
    writes. An agent's proposal carries no label, because the label decides whether a call runs
    without a question (decision 9). Ids cannot be renamed, because ids derived from the traffic are
    what a new recording's diff compares (behaviour 30). Rejected: labelling only after the keep, in
    the service's view, because the first task would then ask at its searches before the user could
    act.
21. **A container without a cookie for the site sends nothing.** A call is refused before
    anything is asked or sent when the caller's container holds no cookie for any of the
    site's own hosts (behaviour 24), because a site answers a signed-out request with its
    sign-in page, which is not JSON, and behaviour 29 would then mark the operation stale
    for every caller, although the site has not changed: the sign-in is each caller's
    (decision 11), while a stale mark is the service's. The check is made again after a
    question's yes, because a question can wait while the cookies expire or are cleared. The
    refusal counts towards no daily cap, because nothing is sent. Its text says to sign in,
    because a recorded service is kept for use with a sign-in, although the check reads only
    that a cookie is there. So the check stops a container that never opened the site, and
    no more: a container that opened the site without signing in still sends, and so does
    one whose only cookie belongs to another of the site's hosts or is one the request does
    not carry. A 401 or 403 in reply then marks nothing (decision 14), while a sign-in page
    with another status marks the operation stale as any reply that is not JSON does.
    Rejected: sending the request and leaving a signed-out caller to the 401 and 403 rule,
    because a site may answer a signed-out request with a sign-in page instead of such a
    status.
22. **A recorded write has the standing allowance of agent-apis, with a count of 50.** Under a
    grant, `m` on a write's question sends it and allows 50 more writes of that operation
    (behaviours 36 to 40), because the task this feature exists for cannot be done with a
    question at every write. A weekly shop of 40 products is about 40 searches and 40 basket
    writes: with every write asked it costs 40 questions beside the grant's and the
    first-call question, and a user who is asked 40 times answers `y` without reading, so the
    questions then protect nothing (the argument of agent-apis decision 37). With the
    allowance the same shop costs one question for each write operation it uses, usually one
    or two. What the user keeps is what decision 9 is for: the first write of each operation
    in each grant is shown and asked, the writes after it are that operation with that
    shape and no other (decision 23), and each is shown as it happens and can be stopped with
    `ctrl+b shift+a`. What the user gives up is the same as for a published service: the
    values of up to 50 requests are chosen by an agent that a page it reads can steer, and
    are not shown before they are sent.

    The count is 50 where a published service's is 10, because the task needs it: 10 asks
    four times in a shop of 40 lines (at the 1st, 12th, 23rd and 34th write), and 50 asks
    once, and twice only past 51 lines. The one thing a recorded service's writes lack is
    paying, where the filter of decision 6 caught it: a covered write of such a site can
    fill or change a basket, and buying it stays a page step where the user sees the basket
    and its total. In every other respect a session reaches more than a token (decision
    24), and on a site whose writes reach other people a covered write is one of those, so
    50 is an accepted cost of the task and not a claim that a recorded write is safer. 50
    is also a quarter of the default cap of 200 writes a day (behaviour 33), so that the
    day's writes of one operation are never used up under fewer than four questions. The
    number is fixed in code and is not a key, because reaching it costs the user one
    question and never the task, unlike the caps of decision 17.

    Rejected: no allowance, every write asked on every call, because of the 40 questions
    above. The case for it is that a recorded shape has no summary to judge an operation by;
    that holds for the first write as for the later ones, and the user judges the first by
    the request the question shows. Rejected: batches alone, because a batch holds at most
    20 writes that the agent must list before the first is sent (agent-apis behaviour 38), so
    an agent that adds each product as it finds it still asks once a line. Rejected: an
    allowance until the grant ends with no count, because an MCP client's grant can last as
    long as its connection, and only the day's cap would then bound the unseen writes.
    Rejected: the count of 10, for the four questions above. Rejected: a count the user
    types, because a typed number on a question that otherwise means one step is easy to get
    wrong (agent-apis decision 37).

23. **An allowance is bound to the operation as it was recorded, to the description in force
    and to the caller.** The allowance records what the diff of behaviour 30 compares of its
    operation, and a covered write must find the operation unchanged (behaviour 38), because
    an id alone does not fix what is sent: a new recording, or a description edited by hand
    in the user's folder, can give the same id another method, host or path, and the user's
    `m` was for the operation the question showed. Using the diff's comparison keeps one
    definition of "changed" (`packages/vimma-core/src/api/recorded-diff.mjs`). Replacing the
    kept description ends every allowance for the service, also for operations the diff does
    not list, because the yes was given for the description as it stood and a new allowance
    costs one question. The allowance belongs to the connection that was asked, under its
    grant, and to the container the asked write was sent in, because the question named one
    sign-in (behaviour 25) and `m` speaks for that one: a conversation's allowance covers no
    write of another conversation or of an MCP agent, which act with other sign-ins
    (decision 11) in tasks the user did not answer for. A covered write that fails, whose
    reply is a drift signal, or that finds no cookie for the site ends the allowance,
    because each means that the site, the sign-in or the agent's course is not what it was
    when the user answered, and the next question then shows the request with the failure in
    view. A `busy` denial ends nothing, because nothing was sent and nothing changed. The
    shape rules are those of agent-apis decision 42, with a GraphQL operation's variables
    in place of the body, wherever they are sent, because a GraphQL request's body always
    has the same keys and its variables are what the agent supplies; field names are compared one level down, in a body as in variables, because a mutation
    commonly takes one variable, `input`, and a body one object (`customer`), whose fields
    are what the user saw. The last path argument stays free, as
    there, because it is what a useful repetition changes (the line whose quantity is set),
    but only when its value holds a digit, in the write asked and in each covered one. An
    argument of letters only is fixed like the others, because on a site whose paths name
    the action (`/cart/add.js`, or three actions merged into `/cart/{p1}`) that argument
    chooses what is done, and a free one would let `m` on an add cover a clear or a share;
    ids of lines, products and baskets are numbers or hold digits, so the rule costs a
    question only on a site whose ids are words. A recorded path's arguments have no names
    of their own, so the hint names the free one by its place (`any p1`), which the id
    beside it shows. The allowance is bound to the operation as it was when the question
    was made, not when `m` was pressed, because a question can wait while a new recording
    replaces the description, and the question showed the old one. Rejected: an
    allowance for the service across connections, so that a second conversation need not
    ask, because that conversation's user was shown nothing and its sign-in may be another
    account's. Rejected: fixing every path argument because they are unnamed, because the
    allowance would then never cover a change of quantity of one line after another.

24. **`m` is withheld only where a named threat outweighs the questions it costs.** Each
    exclusion of behaviour 37 stops something specific. `DELETE`, the payment phrases and the
    words of agent-apis behaviour 50 are kept for the reasons of agent-apis decisions 37 and
    42: these writes are least often undone or reach other people, and in a shop they are
    rare (a line removed from a basket), so they cost a question now and then. Password,
    email and phone are added for a recorded service, because its calls carry a session,
    which reaches the account itself where a published service's token usually cannot change
    the account's sign-in: one covered write with a value the user did not see could set the address a
    password reset is sent to. These cost nothing in a task that does not change them. The
    words are read from the operation's id, path template and GraphQL name, since a recorded
    operation has no summary, and from the values of the request's path arguments, because
    a segment recorded as a parameter may hold the action (decision 6). The three account
    words are read from the names of the request's fields and variables as well, because
    such a change is often a field of a general operation (`PATCH /api/me` with `email`),
    where the first write shows the user's own address and a covered one could set another.
    `write_allowance = false` remains the user's answer for a site where no write should
    repeat unseen.

    Three things do not withhold `m`, because withholding would cost many questions and stop
    no threat that the rules above leave open:
    - _A derived value._ Nearly every write of a site that signs in with a session carries
      an anti-forgery token, so withholding `m` for them would leave no allowance at all.
      Vimma fetches the value from the source the description fixes, and the agent neither
      chooses it nor sees it (decision 12).
    - _A GraphQL operation of unknown type._ On a site that sends persisted queries, every
      operation is recorded with a hash and no document, searches included, and each is a
      write (behaviour 12). Withholding `m` would ask at each of a shop's 40 searches. What
      the first question shows, the operation's name and its variables with their values
      (behaviour 26), is all that anyone can know of such an operation, and a covered write
      differs from it only in the values of those variables' fields, exactly as for a
      mutation whose document is kept. The question says that Vimma cannot tell whether the
      operation reads or writes, so that `m` on a search is not pressed by habit on
      something else. It still cannot be relabelled as a read, because a label lasts and removes every
      question, while an allowance is counted, shown and ends with the grant.
    - _A description older than 30 days._ Decision 19 keeps an old description working with
      a warning, the first write of each operation still asks, and the allowance ends at the
      first reply that does not fit the description (decision 23).

    A service that an agent proposed has no writes until `:api confirm` (behaviour 26), as a
    published one, so `proposed` needs no rule here.

    Rejected: `write_allowance` defaulting to `false` for a recorded service, because writes
    are already off until the user runs `:api set <name> write on`, and a second switch
    would leave the user who turned writes on with a question at every write until they find
    another key; one key with one default for both kinds of service is also easier to
    explain. Rejected: reading the words of agent-apis behaviour 50 from field names and
    GraphQL documents too, because a field such as `publishedAt` or `removable` would
    withhold `m` from a basket write, while the names that say what an operation does are
    its path and its GraphQL name, which are read. Rejected: withholding `m` from every
    operation with a path argument that is not its last segment, because a path such as
    `/items/{p1}/quantity` is as common as the kind it would protect, and each would then ask
    at every line.

## Security and privacy

**What is new.** Vimma reads request and reply bodies of the agent workspace for the first
time, and an agent's structured call can carry a sign-in on a site: the agent workspace's
for an MCP agent, a conversation's own for a conversation. Both are bounded as follows.

- **A recording is the user's, visible and bounded** (decisions 1 and 2). No agent, page or
  socket command starts, stops or approves one.
- **Only the agent workspace is observed**, never another workspace or a private window, and
  only the named site's own hosts (behaviour 7).
- **Nothing sensitive is stored.** Only shapes reach the files, the tools and the
  model; raw traffic lives in memory and is discarded at the stop (behaviours 10 and 13).
- **Paying is out of reach** of a recorded service (decision 6), and a write asks (decision
  9).
- **A standing allowance is the user's, bounded and shown.** Only `m`, pressed by the user on
  a question that shows a request's method, whole address and fields, makes one; no agent
  command, key or page reaches it.
  It covers at most 50 more writes of that one operation with that shape, for the connection
  that was asked, in its container, under its grant, and ends with anything that changes
  what was approved (behaviours 36 to 40, decisions 22 to 24). The accepted threat is that of
  agent-apis decision 37 with the user's sign-in in place of a token: after `m`, a page that
  steers the agent can choose the values of up to 50 requests of that operation, within what
  the sign-in reaches, and the user sees each only as it is sent. Where an operation's only
  path argument is a container (`/baskets/{p1}/lines`), that argument is the free one when
  it holds a digit, and the hint says so (`any p1`).
- **A path argument is checked.** A call that is not a `GET` or `HEAD` and whose path
  argument holds an order or payment word, and any call whose path argument equals another
  operation's literal segment, is refused before anything is asked (behaviour 23, decision
  6), and under an allowance an argument without a digit stays as it was (decision 23).
- **A call reaches no more than the site's pages do** for the same agent: same container, same
  cookies, the site's own hosts only, no redirect followed (decision 11). The container is
  the caller's (behaviour 24): a conversation's call **must not** carry a cookie of the agent
  workspace's own container or of another conversation's, an MCP agent's call **must not**
  carry a conversation's, and no cookie is copied between containers (M80). The first call
  on a connection asks even under a grant and names whose sign-in it uses (behaviour 25).
- **A container without a cookie for the site sends nothing.** A call from it is refused
  before anything is asked or sent (behaviour 24), so a caller that never opened the site
  cannot make a signed-out request whose reply marks an operation stale for every other
  caller; decision 21 says what this does not stop. The refusal tells the agent only that
  the caller's container holds no cookie for the site.
- **The local network is out of reach, for the call and for the origin's pages.** A recorded
  call **must not** reach a loopback or local network address (behaviour 23). Its triggering
  principal is the site's origin in the caller's container, and that origin holds a
  session-only deny of the loopback and local network permissions, set in each container a
  call is made from. The same deny stops pages of that origin in that container from
  reaching the local network while it is held; a page loses reach there and gains none.
  Firefox does not ask about the deny for a same-origin request, so the refusal of such a
  call is settled and tested with the call (decision 11).
- **The read behind a derived value is Vimma's own.** Vimma may call a read outside `only` to
  fetch a derived value. The agent neither chooses that read nor receives its reply, the call
  is counted and logged, and the write's question names it (behaviour 27, decision 12).
- **A page can plant only shapes.** A hostile or steered page can make requests during a
  recording, so that operations of its choosing appear in the seen list with names of its
  choosing. They are still operations of the site's own hosts, shown to the user by id in the
  question, callable only after the user's `t` or `k`, and writes among them ask (behaviour
  26).
  Operation ids, field names and GraphQL names come from the site and are untrusted content
  wherever a model reads them (behaviour 15). The question shows ids, so an id is cut and
  escaped as other untrusted text in a question is.
- **Everything is rated and logged** as agent-apis does, writes at one a second, and a
  recorded service is capped by day (behaviours 28 and 33). A write an allowance covers is
  rated, counted, logged and shown as any write (behaviour 40).

Not covered, to be stated in `docs/security/`: a value inside a short, letter-only path
segment (a user name in a path) is kept as a literal when it was seen with one value; a `GET`
that changes state on a site that misuses the method runs as a read; the word filter of
decision 6 misses an order operation worded otherwise, which then asks as a write and, when
the user answers its question with `m`, repeats up to 50 times with other values; an action named by a path argument that holds a digit, or by a value in the body, is free
under an allowance; an action that was never recorded and holds none of the words of
behaviour 8, one left out for the page's payment signal included, can be named by a path
argument, and then asks as a single write, or runs unasked when the operation is a `POST`
the user labelled a read; the words
that withhold `m` are English and never complete, as agent-apis decision 42 says of its
list; an allowance follows the container's sign-in, whichever account that is at the time of
each write; a caller
whose container holds a cookie for the site but no sign-in still sends, and a sign-in page
answered with a status other than 401 or 403 then marks the operation stale for every caller,
a conversation steered by a page included (decision 21); and a site may treat any automated
use as a breach of its terms whatever the pace.

**Documentation in `docs/security/`**, written with the phase that builds each part:

- A new page, `docs/security/23-recorded-apis.md`: the recorder's rules (who starts it, what
  is observed, the caps, the mark), the storage rule (shapes only, raw traffic in memory), the
  exclusion of order and payment requests, the proposal's checks, whose sign-in a call
  carries, and the tests for each.
- `12-agents-mcp.md`: the cookie exception for `source = "recorded"` beside the rule that API
  calls are anonymous, with whose container a call uses and the refusal of a call from a
  container without a cookie for the site; the local-network deny on the site's origin in
  that container and what it does to the site's pages there; the first-call question and
  the sign-in it names; the standing allowance of a recorded write, with what differs from a
  published service's (M86); the read Vimma makes for a derived value; ids
  and names as untrusted content; the refusal of an agent-started recording.
- `08-config-toml.md`: the two files a keep writes, their writer (F1) and that no agent text
  but `purpose` and approved ids reaches them; the four keys of behaviour 34 with their
  bounds, and that no value turns a cap off; `write_allowance` in a recorded service's
  file.
- `09-privacy-defaults.md`: what a recording reads, what it keeps and where.
- `11-out-of-scope-and-trust-boundaries.md`: sites' terms, anti-bot measures and signed
  requests, with whose sign-in a recorded call carries.

Each phase that adds a rule gets the separate security review that every security-sensitive change gets.

## Tests

Written first and seen to fail, in the phase that builds each part.

### Phase 0 (mochitests against `fixture:` pages and a local test server; no product code)

- `browser_vimma_api_record_probe_cookies.js`: a parent channel with the agent container's
  origin attributes and without `LOAD_ANONYMOUS` sends the container's `SameSite=Strict`, `Lax`
  and `None` cookies to a same-site endpoint, sends none of another container, and reports
  which triggering principal each case needed.
- `browser_vimma_api_record_probe_csrf.js`: the same request passes a fixture endpoint that
  checks `Origin`, `Referer` and a cookie echoed as a header.
- `browser_vimma_api_record_probe_capture.js`: `NetworkObserver` with an `ignoreChannelFunction`
  for the agent container captures the request body and the decoded reply body of a page's
  `fetch` and `XMLHttpRequest`, the page receives its reply unchanged, and a request of
  another container is not captured.
- `browser_vimma_api_record_probe_graphql.js`: a fixture with a persisted-query endpoint
  answers a replayed hash, and answers a wrong hash with the error the drift rule reads.

### Vitest (`packages/vimma-core`)

- `recorded-shape.test.ts`: path templates (literal and parameter segments, a literal seen with
  two values), field names and types to three levels, no value in any output (a property test
  that plants marker strings in every value position and finds none in the shape), GraphQL
  name, type, variables and hash, a document with a string literal not kept.
- `recorded-shape-exclude.test.ts`: order, checkout and payment words in a path, an operation
  name and field names; `PAY_PHRASES`; the payment-signal flag.
- `recorded-index.test.ts`: a recorded description compiles to the operation index; reads and
  writes by method and GraphQL type; unknown kinds are writes; a relabelled read; never a
  relabelled GraphQL operation of unknown type.
- `apis-file.test.ts`: `source = "recorded"` with `site`; refused beside `spec`, `base`,
  `auth` and `[headers]`; `write_allowance` defaults to `true`, and `false` is kept.
- `recorded-request.test.ts`: a `POST` whose path argument holds a word of behaviour 8 is refused, also when it is
  labelled a read, and a `GET`'s is not; a path argument equal to another operation's
  literal segment at that place, in any case of letters, is refused.
- `api-allowance.test.ts`, for a recorded service: `m` is offered with a count of 50, also
  with a derived value and a GraphQL operation of unknown type; never for `DELETE`, a word
  of the list in an id, a path, a GraphQL name or a path argument's value, or password,
  email and phone there or in a field or variable name, one level down included; a covered
  write has the fields of the one asked one level down, in a body and in GraphQL variables
  sent in the body or by `GET`; a last path argument with a digit is free, and one without
  is fixed; an operation the diff calls changed, or whose derived value's read changed, is
  not covered; a write of another container is not covered; a published service's count
  stays 10.
- `api-agent.test.ts`: a GraphQL write's question shows the operation's name and each
  variable as a field, sent by `POST` or by `GET`, and says of an operation of unknown type
  that Vimma cannot tell whether it reads or writes.
- `config` tests: the four keys of behaviour 34 default to 30, 1,000, 1,000 and 200; a value
  outside its bounds or not an integer is an error and keeps the last config.
- `recorded-caps.test.ts`: the daily counts over 24 hours, per service across connections; a
  call over a cap is `busy` with the time it frees; `recorded_writes_per_day = 0` denies every
  write; the age warning after 30 days.
- `recorded-drift.test.ts`: a non-JSON reply, a missing field in a reply of the recorded
  status class, a persisted-query error by its code, a JSON reply of another status class
  reported as a status signal, a 401 and a 403 with a JSON and an HTML body, a reply that
  asks for back-off.
- `agent-prompt.test.ts`: the first-call question and a write's question name the caller's
  sign-in, `this conversation's` for a conversation and `the agent workspace's` for an MCP
  agent; a recorded write's question offers `m` with its count of 50 and the free argument
  by its place; the notice after `m` names the sign-in; a proposal's writes read
  `(writes, asked)`.

### Mochitests (`tests/browser/`)

- `browser_vimma_api_record.js`: start and stop, the mark, each refusal of behaviour 1, the
  notice, each stop reason, the caps of behaviour 33 and lowered caps from `config.toml`.
- `browser_vimma_api_record_picker.js`: `r` marks a seen write as a read and `r` again takes
  the mark off; a kept relabelled operation runs as a read; no key renames an id.
- `browser_vimma_api_record_scope.js`: requests of another workspace, another site, a private
  window, a document load and a non-JSON reply are not observed.
- `browser_vimma_api_record_payment.js`: a request on a page with a card field leaves no shape.
- `browser_vimma_api_record_memory.js`: after a stop, no marker value from the traffic is in
  the profile folder, the log or the console.
- `browser_vimma_api_record_propose.js`: the question's text; an unrecorded id, an off-site
  host and a running recording are refused before asking; `t`, `k` and `n`; the files a keep
  writes; an agent command cannot start a recording.
- `browser_vimma_api_record_call.js`: a read with the container's cookies, the first-call
  question, a write asked without a grant with `y` and `n` only, a batch; a conversation's read with the
  cookies of its own container and none of the agent workspace's or of a second
  conversation's, an MCP agent's read with none of a conversation's, and the question of
  each naming its own sign-in; a call from a container with no cookie for the site refused
  before anything is asked or sent, with its text for a conversation and for an MCP agent,
  with nothing marked stale and nothing counted, and refused after the yes when the cookies
  went while the question waited; a derived value's cookie read, and its read made, in the
  caller's container; a call to a loopback
  address refused, to the host of its page and to another of the site's hosts, a page of
  that origin in the caller's container refused the loopback after it, and the deny held by
  that origin in the caller's container and in no other; a derived value fetched fresh by a
  read outside `only`, counted and logged as Vimma's own, its reply absent from the tool
  result and its id in the write's question.
- `browser_vimma_api_record_allowance.js`: `m` sends the write and the next 50 writes of
  that operation run unasked, each a log row, a notice and a status bar count; the 52nd
  asks; a write of another operation, with another body field or another fixed path
  argument asks and the allowance stays; a second conversation's write and an MCP agent's
  write of the same operation ask; `y` at a new recording's diff ends the allowance, and
  `n` keeps it; a question that waited across that `y` sends nothing and makes no
  allowance; a stale mark made by another caller ends it; a covered write whose reply is not
  JSON, one with status 422, a GraphQL reply with `errors` and status 200, and one from a
  container whose cookies were cleared each end it; a covered write over
  `recorded_writes_per_day` is `busy` and the allowance stays; covered writes count towards
  the day's cap and run no faster than one a second; the derived value is fetched again for
  each covered write; `write_allowance = false` and a batch offer no `m`; `m` is offered
  for a GraphQL operation of unknown type; `:api set <name> write on` is refused while the
  file carries `proposed = true`, and its notice names `m` and `write_allowance off`.
- `browser_vimma_api_record_stale.js`: each drift signal, the refusal after it, `:api`'s
  `stale`; a JSON 404 and 422 returned with nothing marked, a 401 that says to sign in (in
  this conversation for a conversation's call, in the agent workspace for an MCP agent's)
  and three of them marking nothing, two
  replies of another status class then one of the recorded class marking nothing, three in a
  row marking the operation stale; the diff of a new recording.

### End to end

- `recorded-api.e2e`: on a fixture shop, record, propose, keep, read through the API, add to
  the basket with a question answered with `m`, add two more lines without a question, and
  see the basket on the page.

## Docs and changelog

- `docs/guide.md`: a section "Recording a site's API" under the agents chapter, with
  `:api record`, the mark, the proposal's question, what is stored, the notice about a site's
  terms, `stale`, what `m` on a write's question allows (50 more writes of that operation,
  whose values are not shown before they are sent, how to end it, and
  `write_allowance = false`), that each conversation signs in on the site in its own tab before its
  calls work, and that a recorded site's pages cannot reach the local network in a container
  a call was made from; "Features at a glance" when phase 2 is on by default.
- `docs/limits.md`: the caps of behaviour 33 with their keys, and the rates of behaviour 28.
- `docs/guide.md`'s `[mcp]` example: the four keys of behaviour 34.
- `docs/security/`: as listed above.
- `CHANGELOG.md`: written by release-please from the commits; nothing user-visible before the
  pref is removed.

## Delivery

Each phase is one or more pull requests behind `vimma.feature.api_record`, each mergeable and
tested on its own.

0. **Technical check.** The four probe mochitests above with their fixtures, and a
   `(Since verified: …)` note in this spec's Research for each **unverified** fact. No product
   code. If the cookie or anti-forgery probe fails, the spec stays a draft and its issue
   records why.
1. **Record and propose.** The recorder, the mark, the caps, shapes, the exclusion of order
   and payment requests, the seen list in `:api`, `vimma_api_find` on a recorded name, the
   proposal and its question, `t` and `k`, the two files. Reads only are callable.
2. **Reads with drift detection.** The cookie-carrying call and its refusal of the local
   network (decision 11), the first-call question, the rates and daily caps, stale operations
   and the fallback to pages, the age warning.
3. **Writes.** Basket-level writes, asked, batches, `:api set <name> write on`, and the
   standing allowance of behaviours 36 to 40. The proposal's question, built in phase 1,
   changes its `(writes, asked each time)` to `(writes, asked)` with it
   (`packages/vimma-core/src/api/recorded-propose.mjs`,
   `packages/vimma-core/src/agent/agent-prompt.mjs`).
4. **Derived values and re-recording.** Derived values fetched fresh, the diff of a new
   recording, the picker of behaviour 20. The OpenAPI export is not delivered here:
   [#1940](https://github.com/vimma-browser/vimma/issues/1940) holds it (decision 10).

## Open questions

None.

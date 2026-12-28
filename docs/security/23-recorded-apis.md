## 23. Recorded site APIs (`services/ApiRecorder.sys.mts`, `api/recorded-*.mjs`)

A recording watches the JSON requests a site's own pages make in the agent workspace and keeps
their shapes, so that an agent can later call the few operations its task needs as structured
requests instead of driving pages. It is the first part of Vimma that reads request and reply
bodies, and its calls carry a sign-in on the site: the caller's own, which is the agent
workspace's for an agent connected over MCP and a conversation's own for a conversation of the
built-in agent, or the agent workspace's for a conversation too once you allowed that for the
service (M87). So these rules bound what is observed, what is kept and what a call may reach. Spec:
[recorded-apis](../specs/recorded-apis.md). Recorded site APIs are part of every build: no pref
turns them on, so these rules are what holds them. A recording starts only while MCP is on, by
your command and your `y` (RA1). The rules on the agent tools, the config
files and privacy are in [12-agents-mcp.md](12-agents-mcp.md) (M87 to M90),
[08-config-toml.md](08-config-toml.md) (F11, F12) and
[09-privacy-defaults.md](09-privacy-defaults.md) (P13).

**Reach:** only you start and keep a recording: with `:api record` and its question, or with
your `y` to the question an agent's `vimma_api_record` raises (RA14); you stop any recording,
and an agent stops only the one it asked for. Every recording observes the agents' tabs. Pages
of the recorded site, and an agent driving them, decide which requests the site makes while it
runs. An agent connected over MCP, and a conversation of the built-in agent, reaches a kept
recorded service only through `vimma_api_find` and `vimma_api_call`, under the agent gate. Your
`k` on a proposal turns on the writes its question lists (RA8; in the default mode
`[mcp] ask = "start"` such a write that reads as neither paying nor irreversible runs under an
agent's grant, and one that reads as paying is refused in both modes, M124), `r` also labels the searches
sent by `POST` that Vimma picked as reads (RA19), and your answer to one question
for a service decides whether conversations use the agent workspace's sign-in for it (M87). Only your `:api export` writes a recorded description to a file (RA21).

**Groundwork.** Two facts of Firefox that the rules rely on are checked by probes that run no
Vimma code, so that a Firefox release that changes one fails a test of its own: an observer in
the parent can tell a request's container and turn away the requests of another container or of
none (RA4), and a request the parent makes with a container's origin attributes carries that
container's cookies and no other's (M87).
[`other_containers_are_not_captured`](../../tests/browser/browser_vimma_api_record_probe_capture.ts),
[`each_container_sends_only_its_own`](../../tests/browser/browser_vimma_api_record_probe_cookies.ts)

**Built in part.** RA15 to RA20 are the rules for the values a recording keeps, the parameters
it fetches, what it leaves out and what it says it did not cover (spec behaviours 56 to 70).
Of them, RA17, RA18, RA19 and RA20 are built (RA17's parameters from page storage as RA23), and RA15 and RA16 are built but for what their
gap marks name. Until the pull request that builds a part replaces its mark with its tests, RA5
to RA8 and RA12 hold as they are written.

- RA1. Only you start and approve a recording. `:api record <name>` and `:api record stop` are
  commands of the command line, which agent keys do not have, and a recording starts only after
  your `y` to a notice in Vimma's own interface that says what is kept and that the site may not
  allow automated use: the notice of your command, or the same two sentences in the question an
  agent's start raises (RA14). No page, no other agent tool and no other control-socket command
  starts, stops or approves one: an argument of the API tools that asks for a recording is
  refused as an unknown argument, and while MCP is off, when `:api record` is refused and only
  a conversation of the built-in agent can propose, a proposal of a recording is refused before
  anything is asked, with words that name `spec` and `base` for a published API; with MCP on, a
  proposal of a name nobody recorded is the tool error of behaviour 5, which says that a
  recording comes first, through `vimma_api_record` or your `:api record <name>` (spec
  behaviours 1, 2, 5 and 54, decisions 1 and 29). `:api record` without a name takes it from the tab's site, as
  Vimma reads it, or from the site's kept service, and the question shows it before your `y`; a
  made-up name another service holds is refused as a typed one is, so no file is replaced
  (decision 73). Full control (`:control on`, S13) can type the
  command and its `y` as it can any key; nothing less can. Only the agent role's
  `agent-api-record` names a recording, and the MCP instructions tell an agent to ask for one
  only when you have asked for it:
  [`only agent-api-record names a recording, and only in the agent role`](../../packages/vimma-core/test/control-api.test.ts),
  [`no API command takes an argument that asks for a recording`](../../packages/vimma-core/test/control-api.test.ts),
  [`only_the_record_tool_starts_a_recording_and_a_proposal_needs_no_address`](../../tools/vimma-ctl/src/mcp/tool_list.rs),
  [`the_instructions_say_to_record_only_when_the_user_asked`](../../tools/vimma-ctl/src/mcp/instructions.rs),
  [`a_proposal_without_spec_and_base_is_refused_and_counted`](../../tests/browser/browser_vimma_agent_apis_propose.ts),
  [`a_name_nobody_recorded_is_refused_with_the_users_command`](../../tests/browser/browser_vimma_api_record_propose.ts),
  [`with_mcp_off_a_conversations_proposal_of_a_recording_is_refused`](../../tests/browser/browser_vimma_api_record_propose.ts).
  No pref stands between a build and these rules, and one left in a profile by an earlier build
  changes nothing:
  [`no_pref_gates_recorded_apis`](../../tests/browser/browser_vimma_api_record_seen.ts),
  [`recording_needs_mcp_and_nothing_else`](../../tests/browser/browser_vimma_api_record_seen.ts).
  The commands, each refusal before the notice, the notice and its `y` and `n`, and the stop:
  [`each_refusal_says_why_before_any_question`](../../tests/browser/browser_vimma_api_record.ts),
  [`the_question_the_mark_and_the_stop`](../../tests/browser/browser_vimma_api_record.ts).
- RA2. While a recording runs, the status bar of every window **must** show its mark with the
  name and the number of seen operations (`● rec shop 9 seen`), for as long as any request is
  observed (behaviour 3). The observer is made after nothing can refuse the start, and it is
  destroyed before the mark goes:
  [`the_question_the_mark_and_the_stop`](../../tests/browser/browser_vimma_api_record.ts).
- RA3. A recording **must** end by itself: at its caps of time and of observed requests (30
  minutes and 1,000 requests by default, `record_max_minutes` and `record_max_requests` within
  the bounds of F12, which no value lifts), when the tab it started on closes, when the agent
  workspace is closed or removed, when Vimma quits, and when MCP is turned off.
  A running recording keeps the caps it started with, and a stop for any reason but the command
  shows a notice that names the reason (behaviours 4, 33 to 35, decisions 2 and 17). A close of
  the agent workspace is told from a close of the tab by the tabs of its container that close
  in the same task. The stop at quit has no test, since a test cannot quit the browser it runs
  in; its raw traffic is in memory only (RA6), which the quit ends either way.
  [`each_stop_names_its_reason`](../../tests/browser/browser_vimma_api_record.ts),
  [`the_caps_stop_a_recording`](../../tests/browser/browser_vimma_api_record.ts).
  A recording that an agent asked for ends with its agent's task or connection and not with a
  tab (RA14).
- RA4. Only the agent containers and the site's own hosts are observed, **never** another
  workspace or a private window. The agent containers are the agent workspace's own and each
  conversation's own (M80), whose tabs show in the agent workspace. `:api record` is refused on
  a tab outside them, on a page that is not `https`, on a local address and in a private window.
  A request is observed only when it comes from a tab of an agent container whose top-level page
  is on the site, goes to
  `https` on one of the site's own hosts (the registrable domain and the hosts under it), was
  made by a page's script with `fetch` or `XMLHttpRequest`, and has a JSON reply (content type `application/json` or a type ending in `+json`, or one of the text and script types `text/plain`, `text/json`, `text/javascript`, `application/javascript`, `application/x-javascript` and `application/x-json` whose whole body within 512 KiB parses as a JSON object or array; never HTML, XML, an image or no type; the type as Firefox reports it after its own sniffing, and for a call's reply its `Content-Type` header); documents,
  images, scripts, fonts, beacons, WebSockets and requests to other sites are ignored
  (behaviours 1, 7 and 32, decisions 2 and 36). Every recording, yours and one an agent asked
  for, observes all the agent containers, because agents open tabs in whichever of them is
  theirs, and a recording of one would miss the work done in another; the containers of your
  own workspaces hold your own sign-ins and stay out. Vimma's own requests are
  **never** observed: the document that made a request must be https on the site, so a request
  whose loading or triggering principal is the system's, an add-on's or a frame of another site
  inside the site's page is turned away, as is one that comes from no tab (the parent's API
  channel, a service worker's own request). A request a service worker passes on is therefore
  kept once, as the page's. Each request is decided once, at its first notification.
  [`a_frame_of_another_site_and_a_large_upload_are_not_observed`](../../tests/browser/browser_vimma_api_record_scope.ts),
  [`what_a_recording_does_not_observe`](../../tests/browser/browser_vimma_api_record_scope.ts),
  [`a_request_a_service_worker_passes_on_is_kept_once`](../../tests/browser/browser_vimma_api_record_scope.ts),
  [`every_agent_container_is_observed_and_no_other`](../../tests/browser/browser_vimma_api_record_scope.ts),
  [`each_refusal_says_why_before_any_question`](../../tests/browser/browser_vimma_api_record.ts).
- RA5. No value is kept, only shapes: the method, the host, a path template, the names of query
  parameters, the names and JSON types of body and reply fields to three levels, the reply's
  status, and for GraphQL the operation's name, type, variable names and types, the
  persisted-query hash, and the query document only when it holds no string literal. A path
  segment stays literal only when it is 1 to 32 characters of letters, `-` and `_`, or an API
  version (`v2`, `v1.3`: `v` or `V`, one to three digits, up to two dotted parts), and was seen with
  one value in its operation; every other segment becomes a parameter. Vimma **never** keeps a
  query, body or reply value, a cookie, or the value of any header, but the values RA15 keeps (a
  script-set `Accept` as a media type, and the values that pass its filter, beside the shapes and
  never in the description); of the headers a page's script set it keeps the names (behaviours 9 and
  10, decision 5). A literal seen with three or more values at one place becomes a parameter when
  their replies hold the same names (RA18). A field, query or variable name that reads as data (a
  dot, digits at two places or more than two, a run of hex with a digit, a mixed case no program
  name has, or more than 64 names in one object) is not kept: the object is the plain `object` and
  the query name is dropped. A query name may carry up to three bracketed parts
  (`filter[q]`) within 64 characters, each part and the whole name held to the same rule, so
  that a part that reads as an id (`sort[<id>]`), or digits spread over parts, are dropped too.
  Of the headers a page's script set, those a call never sends (`browserSetsHeader`: `Range`,
  the method-override and `X-Forwarded-` ones) are not kept either, so that one such request
  cannot make the description unreadable and the recording lost. A GraphQL document is kept only without a string or number
  literal, a comment, or a name outside its definitions.
  [`markers in every value position never appear`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`markers at random depths of bodies and replies never appear`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`names that look like ids, addresses or tokens are not kept`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a map whose names are data is the plain object (gap G6)`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a document with a string or number literal is not kept; without a hash, not callable`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a literal seen with three values at one place becomes a parameter (gap G1)`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`an API version stays literal: v and a number, with up to two dotted parts`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`bracketed query names are kept as names; data inside the brackets is not`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a bracketed name is held to a plain name's rules as a whole: length, data, parts`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a header a call may never send is not kept, so the recording still reads back`](../../packages/vimma-core/test/recorded-shape.test.ts).
  The recorder's part, that nothing but these shapes leaves it:
  [`no_value_of_the_traffic_is_kept`](../../tests/browser/browser_vimma_api_record_memory.ts).
  RA15 lets a recording keep a script-set `Accept` and the constant values that pass its
  filter, beside the shapes; RA16 says where they go.
- RA6. Raw traffic (addresses with their values, headers, bodies) **must** stay in the parent
  process's memory while the recording runs and be dropped when it stops. It **never** reaches
  the profile, a file, the browser console, `:mcp log`, a tool result or a model. After the stop
  the seen list, shapes and RA15's kept values, stays in memory until Vimma quits, `:api remove
<name>` or a new recording of that name (behaviours 13 and 14, decision 5). A request's bodies
  are held only from its start to the end of its reply, except the text of a reply that is not
  JSON, which the shapes keep until the stop to search it for values (test 2 of RA15, at most
  4 MiB): a request whose upload is over 512 KiB
  is not observed, so the parent never reads it, a reply over 512 KiB is shaped without its
  body, and at most 64 requests are observed at once. A reply still coming in at the stop is
  read to its end by Firefox's observer, which cannot let go of it earlier, but is never kept;
  an agent's own stop first waits for such replies, at most 6 seconds (RA14).
  An error the recorder logs names no value.
  [`no_value_of_the_traffic_is_kept`](../../tests/browser/browser_vimma_api_record_memory.ts).
  The seen list also holds the values RA15's filter kept, beside the shapes and never in the
  description, and is dropped with them; the counts and host names of what a recording did not
  cover (RA20) are kept with the shapes, and in the description. (Since changed: a seen list
  that no service file holds also waits in the profile for 7 days, its shapes and RA15's
  values in a file of its own, mode 0600; RA24.)
- RA7. Order, checkout and payment requests leave no shape: a request whose path, GraphQL
  operation name, top-level body field names or GraphQL write's variable names hold one of the
  words order, checkout, pay, payment, purchase, buy, billing or card, or a phrase of `PAY_PHRASES`, matched as the agent APIs match words, or that is made while the tab's page shows a payment card field in any frame (M33's card-field signal), is **never** recorded. It gets no id, so no
  proposal, picker or call can name it; the seen list gives only the number of such requests
  (behaviours 8 and 16, decision 6). A body is read for these names whatever its content type,
  each request of a GraphQL batch and every element of a JSON list body is read, however long
  the list (within the recorder's body limit of 512 KiB), a write's whole GraphQL document is read, the host's
  labels left of the site count as part of the path, and GraphQL whose kind cannot be told (a
  persisted query with no name) is left out too. A GraphQL read's variable names are not read,
  since they choose what to read (`order: "desc"`): a read is an operation whose document says
  `query`, or one sent by `GET` with no document that defines another kind, which GraphQL over
  HTTP keeps to queries, and neither a `GET` that repeats a GraphQL parameter nor a document
  with two operations of the requested name is one. The variable names of a mutation, a
  subscription, a persisted query posted by its hash alone and any other GraphQL whose kind
  cannot be told are read (decision 37).
  [`a GraphQL read's variable names are not read: they choose what to read`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
  [`a mutation's variable names are read as before, and so is a GraphQL kind not told`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
  [`it is counted, and nothing of it is in the description`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
  [`every phrase of PAY_PHRASES in a path or a field name`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
  [`a JSON body sent with another type is read for names`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
  [`each request of a batch is read`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
  [`every element of a list body is read, past the first hundred too`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
  [`a persisted query without a name is left out: its kind cannot be told`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
  [`the payment signal of the page`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts).
  The recorder's part, the payment signal of the tab's page at the time of the request: each
  observed request asks every frame of its tab, as it starts, whether it shows a card field,
  and a frame that has not answered within 3 seconds is waited for 3 seconds more. A frame's
  answer within the 6 seconds counts as it says, a card field or none; a frame that has still
  not answered then, one that goes away (navigates, or its process ends) or whose check throws
  at any time, a tab with no frame to ask, and a check that fails as a whole each count as a
  card field, so that a doubt leaves the request out. The requests a tab makes in the first
  3 seconds of its check share it; a later one starts a check of its own, so that no request is
  judged by answers older than that.
  [`order_and_payment_requests_leave_no_shape`](../../tests/browser/browser_vimma_api_record_payment.ts),
  [`a_frame_that_answers_late_is_waited_for_once`](../../tests/browser/browser_vimma_api_record_payment.ts),
  [`a_request_after_the_first_wait_starts_its_own_check`](../../tests/browser/browser_vimma_api_record_payment.ts),
  [`agent_cards_waits_once_more_for_a_late_frame`](../../tests/browser/browser_vimma_api_record_payment.ts).
  RA18 reads `card` and `checkout` more narrowly in a path and leaves telemetry writes out.
- RA8. A proposal **must** name only operations Vimma recorded, on the site's own hosts. An agent
  supplies no part of a recorded description: `vimma_api_propose` on a recorded name is refused
  before anything is asked when a recording of that name still runs, when an id is not in the
  seen list, when an operation's host is not one of the site's own hosts, and when `spec` or
  `base` is given. It asks one question every time, under any grant, with `t`, `k` and `n`
  only, and `r` where RA19 offers it, naming every proposed operation; a tried recorded service only reads, a wider proposal asks again, and an agent's proposal **never** relabels a write as a read: only you do, in the picker or with RA19's `r` (behaviours 16 to 20,
  decisions 4, 7 and 20). A proposal that gives one of `spec` and `base`, or ids of other
  characters than a recorded id's, is refused by the socket's validator:
  [`spec without base, or base without spec, is refused for that`](../../packages/vimma-core/test/control-api.test.ts),
  [`without spec and base, only is required: 1 to 20 ids of the recording's characters`](../../packages/vimma-core/test/control-api.test.ts).
  `k` keeps the service without a `proposed` line and turns on the writes the question
  lists: the file says `write = true` when a kept operation is a write, the question names
  each such operation by its method and path under `changes, asked each time`, and its hint
  offers `k keep` beside `t try, reads only`, so that no `:api confirm` and no
  `:api set <name> write on` follows (behaviours 17 to 19 and 21, decision 27). `:api keep <name>` after a try keeps in the
  same way. A widening of a kept recorded service offers `k` too, which writes what `:api keep`
  would; the gate takes it only where the question it froze offers it, and that is only when
  the keep adds to the file exactly the operations the question lists, so never over a
  widening the agent tried before (decision 70). A keep **never** turns on a write the question
  did not list: a kept widening sets `write = true` only when it adds a write to an `only`
  that held none; a widening that adds a write which its keep leaves off says
  `off until :api set <name> write on` in its list; and a try-only widening's hint names
  `:api keep` with `changes asked each time` whenever it adds a write and `write` is `true`
  after the keep. A try **never** writes, nor does an operation a tried widening adds until you keep
  it, also when the kept file has writes on: its write is a tool error, never a write's
  question (behaviour 19). Each write still asks (M89).
  Even you **cannot** relabel a `DELETE`, `PUT` or `PATCH`, a GraphQL mutation or subscription, or
  a GraphQL operation of unknown type (only ever sent as a persisted-query hash, with no document
  to read, so nobody can see what it does): each stays a write and asks as a write does (M89),
  but for one that the recording wrote as a read because it only ever saw it sent by `GET`
  as its hash (RA18).
  An agent without a grant learns nothing of your recordings before your yes: a proposal or a
  find that a check of a recording refuses (no recording of that name, one that still runs, an
  id it does not hold, a name a published service holds) is said only after the question every
  command asks such an agent (M1); a find of a name that holds nothing asks that question too,
  for a published service's name as for a recording's, and so does a call of a kept recorded service
  that a check
  refuses (an operation outside `only`, an argument, a stale mark, no sign-in); a call over the
  day's cap is `busy` before anything is asked, as a call over the rates is. Such an agent cannot tell which seen lists there are, whether a recording runs
  or which ids it holds. A conversation of the built-in agent with a model, whose tool list
  reaches the model before any question, is offered the API tools for a seen list only when
  its task was sent with `Enter`, under the conversation's grant, with MCP on,
  `[mcp] api_propose` not `"off"` and a seen list whose name nothing else holds; a task sent with `ctrl+Enter` gets them only while a
  service is in force, as before, so its tool list says nothing of a seen list (spec behaviour
  45, decision 28). The tool list decides nothing else: such a conversation's find,
  proposal and calls pass the same checks and questions as an MCP agent's:
  [`a_conversation_proposes_a_first_recording_from_its_own_tools`](../../tests/browser/browser_vimma_api_record_chat.ts),
  [`a_task_without_the_grant_is_not_offered_them_for_a_seen_list`](../../tests/browser/browser_vimma_api_record_chat.ts),
  [`mcp_off_or_proposals_off_offer_no_api_tool_for_a_seen_list`](../../tests/browser/browser_vimma_api_record_chat.ts),
  [`no_api_tool_without_a_seen_list_or_a_service`](../../tests/browser/browser_vimma_api_record_chat.ts),
  [`a_seen_list_whose_name_is_taken_offers_no_api_tool`](../../tests/browser/browser_vimma_api_record_chat.ts). The name of a kept recorded service is as visible to it as a published
  one's: a proposal of a taken name is refused as taken before anything is asked (agent-apis
  behaviour 22). A proposal that passes the checks asks its own question alone, which it asks
  every time anyway, so an agent under a grant, and a proposal that passes, are asked no more
  than before. The cost is one question, before a tool error, for an agent you have not allowed
  that names a recording wrongly. Accepted: a conversation's checkpoint waits for your answer
  while its task runs and the question before a refusal does not, so a conversation whose
  questions you leave unanswered can tell the two apart by whether its call ends.
  Tests:
  [`an id the recording does not hold is refused`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`an operation off the site's own hosts is refused, by its host or by its page's`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`an operation Vimma cannot send is refused`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`a recording that still runs is refused`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`the proposal names the site, the purpose and every operation, reads first`](../../packages/vimma-core/test/agent-prompt.test.ts),
  [`the hint offers the keep first, and says that a try reads only`](../../packages/vimma-core/test/agent-prompt.test.ts),
  [`the proposal leads with the purpose and names each request by method and path`](../../packages/vimma-core/test/agent-prompt.test.ts),
  [`a widening's hint names :api keep with writes on when the keep gives writes`](../../packages/vimma-core/test/agent-prompt.test.ts),
  [`a keep of a proposal with a write says write = true and has no proposed line`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`a relabelled write alone leaves write = false`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`a kept widening sets write = true only when it adds a write to an only that held none`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`a widening adds the ids not in force; one that adds nothing is refused (behaviour 19)`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`read_ops never relabels a hash-only GraphQL operation of unknown type`](../../packages/vimma-core/test/recorded-index.test.ts),
  [`an index that calls a GraphQL operation of unknown type a read is refused`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`the_question_names_every_operation_and_a_no_keeps_nothing`](../../tests/browser/browser_vimma_api_record_propose.ts),
  [`k_keeps_both_files_and_turns_the_listed_writes_on`](../../tests/browser/browser_vimma_api_record_propose.ts),
  [`k_on_reads_only_keeps_write_off`](../../tests/browser/browser_vimma_api_record_propose.ts),
  [`t_tries_and_api_keep_writes_what_k_would_have`](../../tests/browser/browser_vimma_api_record_propose.ts),
  [`a_kept_widening_turns_writes_on_only_when_only_held_none`](../../tests/browser/browser_vimma_api_record_propose.ts),
  [`k_keeps_a_widening_of_a_kept_service`](../../tests/browser/browser_vimma_api_record_propose.ts),
  [`a_widening_over_a_tried_widening_offers_no_k`](../../tests/browser/browser_vimma_api_record_propose.ts),
  [`a kept service's widening offers k keep, with the values its requests send`](../../packages/vimma-core/test/agent-prompt.test.ts),
  [`a_tried_widening_refuses_the_write_it_adds`](../../tests/browser/browser_vimma_api_record_call.ts),
  [`an_agent_without_a_grant_learns_nothing_before_a_yes`](../../tests/browser/browser_vimma_api_record_propose.ts).
  The picker is yours alone: `p` on a seen list's row or in its view in `:api` opens it, and no
  agent command reaches it, within what `:control on` grants (S13). Its rows and notices name
  each operation by its method and path, the host shown when it is not the site's, two that
  share both told apart by their ids, and the selected row's detail adds its full host and its
  id (decision 71):
  [`two operations on the same method and path are told apart by their ids`](../../packages/vimma-core/test/api-record-pick.test.ts),
  [`p_on_a_seen_list_row_opens_the_picker_from_the_list`](../../tests/browser/browser_vimma_api_record_picker.ts). Its Enter keeps the operations you marked with the purpose you type (empty: the site and the day of the recording) and asks nothing
  more, since marking them is the choice (decision 8); it checks what a proposal's keep checks
  (ids the seen list holds, on the site's own hosts, that Vimma can send, at most 100, a
  service file's cap), writes
  the same two files, and refuses a seen list that a new recording replaced while you picked.
  `r` there labels a seen write a read, written as `read_ops`, and only where `read_ops` would
  make it one, so the picker never shows a label the index drops. It says that the operation
  will run without a question, and on a write that Vimma does not read as a search sent by
  `POST` (RA19's reading) the first `r` only warns and a second press of `r` at once labels it
  (a held `r` is one press, and a key between them, the purpose prompt included, drops it), so that a
  basket's `POST` is not labelled by one key (decision 65):
  [`r on a write that does not read as a search asks for r again first (decision 65)`](../../packages/vimma-core/test/api-record-pick.test.ts). A write you leave unlabelled
  turns writes on as `k` on a proposal does. Only Esc on the purpose prompt shows the picker
  again: a close for any other reason leaves `:api` closed, so that it never stands over the tab
  you went to or a question that took the line, and a held Enter neither types into the prompt
  nor keeps with the default purpose.
  `p` in a kept recorded service's view opens the same picker on its kept description, with
  `only` marked and `read_ops` labelled (decision 63); its Enter writes the marks and labels at
  once, with the same checks and the same rule for `write` (a write that `only` did not hold, marked anew, turns writes
  on, none left turns them off), keeps the purpose, asks nothing, and refuses a file, `only`,
  `read_ops` or description that changed after it opened, a running recording of the name and
  a hand-written `proposed = true`. Only this keep may add a label to `read_ops` through the
  line editor, and only for an id of the `only` it writes:
  [`the picker of a kept service may label an id of the edited only, and no other`](../../packages/vimma-core/test/apis-file.test.ts),
  [`p_on_a_kept_service_adds_and_drops_operations`](../../tests/browser/browser_vimma_api_record_picker.ts),
  [`taking_a_label_off_leaves_writes_off`](../../tests/browser/browser_vimma_api_record_picker.ts). A label taken off turns no write on, and a picker keep and a `y` to a new recording of the same name never run at once.
  `:api confirm` on a file with a hand-written `proposed = true` asks with the purpose first, in
  quotes with quote look-alikes and bidi controls escaped as a proposal's are, then each
  operation by its method and path, reads before changes, and an id the description does not
  hold by its id, so that nothing in it reads as Vimma's own words (decision 71):
  [`:api confirm's recorded question escapes the purpose and names an unknown id`](../../packages/vimma-core/test/api-list.test.ts),
  [`api_commands_on_a_recorded_service`](../../tests/browser/browser_vimma_api_record_propose.ts).
  No key renames an id, because a new recording's diff compares ids (RA13):
  [`the refusal agrees with the index: a label is refused exactly when read_ops would not apply`](../../packages/vimma-core/test/api-record-pick.test.ts),
  [`a label the index would not apply is refused, as is one outside only`](../../packages/vimma-core/test/api-record-pick.test.ts),
  [`no key renames an id: every other key leaves the rows as they were`](../../packages/vimma-core/test/api-record-pick.test.ts),
  [`r_labels_a_seen_write_a_read_and_r_again_takes_it_off`](../../tests/browser/browser_vimma_api_record_picker.ts),
  [`enter_keeps_the_marked_and_a_relabelled_operation_runs_as_a_read`](../../tests/browser/browser_vimma_api_record_picker.ts),
  [`a_kept_unlabelled_write_turns_writes_on`](../../tests/browser/browser_vimma_api_record_picker.ts),
  [`no_key_renames_an_id`](../../tests/browser/browser_vimma_api_record_picker.ts),
  [`only_esc_on_the_purpose_brings_the_picker_back`](../../tests/browser/browser_vimma_api_record_picker.ts),
  [`a_seen_list_replaced_while_picking_is_not_kept`](../../tests/browser/browser_vimma_api_record_picker.ts).
  RA19 adds the key `r` to a proposal's question for the `POST` searches that
  Vimma picks, and RA18 makes a GraphQL operation that was only ever sent by `GET` a read.
  RA20 counts two kinds of request that leave no shape, and keeps nothing else of them.
- RA9. A recorded request **must** go only to `https` on one of the site's own hosts, built from
  the recorded host and path template with each path argument encoded as one segment, the
  declared query parameters, and top-level body fields among the recorded ones, in the body shape
  recorded (a JSON object, sent as JSON or as `text/plain` as recorded, or a form of plain
  values), under the content type the page sent it with when RA15 kept one: the agent cannot
  pick another shape or content type, and a form value that is an
  object, a list or null, which would send names the page never sent, is refused. A body the
  page sent as a JSON list (spec decision 53) is recorded only when it holds 1 to 100
  elements, each an object of plain field names, never a GraphQL request; it is called only
  with a list of 1 to 32 objects, each element's top-level names among the recorded ones, and
  an object body is never sent where a list was recorded, nor a list where an object was. A write with a
  form body offers no standing allowance and asks every time. A GET or HEAD with a body, which a
  tampered file could hold, is refused when the file is read and again when the call is built.
  GraphQL sent as `text/plain` is never kept as a JSON body, so that the agent cannot write its
  document (gap G3). A tRPC endpoint is recorded as `/trpc/{p1}`, since a procedure name with a
  dot is not a literal segment: every procedure of that path is one write operation, which asks
  every time and shows the address, and the path argument is held to RA7's words.
  An operation outside `only` and an argument the shape does not hold are tool errors before anything is asked,
  and a redirect is **never** followed (behaviour 23, decision 11).
  `buildRecordedRequest` builds the request through `buildRequest`, with `https://` and the
  recorded host as its base, and checks each index entry again as if it were tampered with: the
  recorded host and the page's host are lower-case host names (not an address) of the service's
  site, only the ids in `only` are callable (an empty `only` approves none), a kept GraphQL
  document must define exactly the one operation its shape names, of its type, and a derived
  value names a header a page's script may set and a cookie or a read's field. The path
  template must name each parameter as a whole segment, `{p1}`, `{p2}` and so on in order, as
  the description's reader requires, so that the checks on path arguments below see every
  parameter. A GraphQL
  operation recorded with only a persisted-query hash is sent as the type the recording read
  from its traffic, which Vimma cannot check against the server's stored query.
  [`whatever the agent passes, every request is https on an own host`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`a path argument is one encoded segment`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`an argument the shape does not hold is refused`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`a form body is sent form-encoded, each value plain`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`a JSON list body is not callable unless it is 1 to 100 objects with plain names`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a list body and an object body of one operation are not one shape to send`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a list body is sent as a list of objects whose names are among its elements' (decision 53)`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`a list body is refused where the page sent an object, and in a form`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`a_list_body_is_callable_and_asks_every_time`](../../tests/browser/browser_vimma_api_record_bodies.ts),
  [`a form body offers no m: each such write asks; JSON sent as text/plain does`](../../packages/vimma-core/test/api-allowance.test.ts),
  [`each_request_shape_is_recorded_and_called_as_sent`](../../tests/browser/browser_vimma_api_record_bodies.ts),
  [`a body key outside the recorded fields is refused before anything is built`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`an operation outside only is refused`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`a template whose parameters are not each a whole {pN} segment, in order, is not usable`](../../packages/vimma-core/test/recorded-request-checks.test.ts),
  [`the operation's servers in the index are not where the request goes`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`a document whose named operation is a mutation is never sent as a query`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`a derived value from a read's field is kept, with nothing else`](../../packages/vimma-core/test/recorded-request.test.ts)
  Two checks are made on path arguments, since a segment recorded as a parameter (RA5) takes
  any value the agent passes: a call whose method is not `GET` or `HEAD` and whose path
  argument holds a word or phrase of RA7 **must** be refused, also when you labelled the
  operation a read, and so **must** any call whose path argument equals, without regard to
  case, a literal segment that another operation of the description has at that place for the
  same method and host, each before anything is asked (behaviour 23, decision 6). A `GET` or
  `HEAD` **must** be refused, before anything is asked or sent, when the path its arguments
  make holds a word or phrase of RA7 as a recording reads a `GET`'s path (RA18's narrowing of
  `card` included), checked as sent and decoded once and twice, each also in both case folds
  (lower case, and upper case then lower case, after NFKC) without invisible characters, as
  some servers route a path, because a recorded read's path arguments are checked for the same
  words as its address (decision 59). The first two checks compare each argument in both case
  folds too. A product's name that holds one of the words is then read through the site's pages.
  [`a POST whose path argument holds an order or payment word is refused, also when labelled a read`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`a GET's path argument is refused when the path it makes holds an order or payment word`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`a_reads_path_argument_that_names_orders_or_payment_is_refused`](../../tests/browser/browser_vimma_api_record_call.ts),
  [`a path argument equal to another operation's literal at that place is refused, in any case of letters`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`a path argument is checked in both case folds`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`property: a path argument holding a word of behaviour 8 is refused, a write's and a read's`](../../packages/vimma-core/test/recorded-request.test.ts)
  The host makes the call from that request alone, and checks it once more where it is sent
  (`ApiHost.call`): a session goes **only** with a request `buildRecordedRequest` made for a
  service whose file says `source = "recorded"`, to `https` with no port or user name on one of
  the site's own hosts, from a page of one; the session channel follows no redirect, and the 3xx
  comes back as it is, counted as a reply of another
  status class (RA11):
  [`an_mcp_agents_read_carries_the_agent_workspaces_session`](../../tests/browser/browser_vimma_api_record_call.ts),
  [`a_session_request_follows_no_redirect`](../../tests/browser/browser_vimma_api_record_net.ts).
- RA10. A recorded service is capped by day: at most 1,000 reads and 200 writes by default
  (`recorded_reads_per_day` and `recorded_writes_per_day`, within the bounds of F12), counted
  for each service across connections over the 24 hours before the call and across restarts. A
  call over a cap is denied as `busy` with the time it frees, before anything is asked or sent, and the error says to use the pages.
  No setting turns a cap off; `0` writes a day lets no recorded service write. Writes and
  batches run at one request a second, reads at the published reads' rates, the site's back-off
  is kept, and Vimma **never** makes a scheduled or background call to a recorded service
  (behaviours 28, 33 and 34, decisions 15, 17 and 18). A write that a standing allowance
  covers (M89) is counted, capped and paced as any write, and a covered write over a cap is
  denied as `busy` with nothing sent (behaviour 40). The counts are the times of the calls
  sent, in `<profile>/vimma/api-recorded-calls.json`, and nothing else; a call refused before
  it is sent (no sign-in, a stale mark, the cap itself) counts nothing. The cap is checked
  before anything is asked and again after a question's wait, right before the read is sent:
  [`one count for a service, whichever connection made the calls`](../../packages/vimma-core/test/recorded-caps.test.ts),
  [`over_the_days_cap_a_read_is_busy_before_anything_is_sent`](../../tests/browser/browser_vimma_api_record_call.ts),
  [`a_container_without_a_cookie_sends_nothing`](../../tests/browser/browser_vimma_api_record_call.ts),
  [`the_days_cap_of_writes_refuses_before_anything_is_asked`](../../tests/browser/browser_vimma_api_record_call.ts),
  [`a_batch_asks_once_and_is_sent_one_request_a_second`](../../tests/browser/browser_vimma_api_record_call.ts),
  [`m_sends_the_write_and_the_next_writes_run_unasked`](../../tests/browser/browser_vimma_api_record_allowance.ts),
  [`over_the_days_cap_a_covered_write_is_busy_and_the_allowance_stays`](../../tests/browser/browser_vimma_api_record_allowance.ts).
  A write's turn of the pace is taken after the name lookup that a call with a session makes,
  so that a slow lookup of one request cannot bring the next closer than a second; the cap is
  checked and the call counted in the same step. The name is looked up again after the pace's
  wait and before the turn, from the cache while the address is still there, so that an answer
  that changed during the wait (a rebinding to a local address) is refused before the channel
  opens as the first is
  ([`a_name_that_turns_local_during_ready_is_refused_before_the_open`](../../tests/browser/browser_vimma_api_record_net.ts)),
  and nothing waits between the turn and the open, so that the second counts from the channel's
  open
  ([`the_channel_opens_with_no_wait_after_readys_last_step`](../../tests/browser/browser_vimma_api_record_net.ts)).
  When another request took the turn during that lookup, the wait and the lookup run again
  before the turn is taken. The second is then counted again from the moment the channel has
  opened, so that the main thread held between the turn and the open (a garbage collection, a
  busy machine) cannot bring the next request closer than a second either
  ([`a_channel_held_at_its_open_still_leaves_a_second_before_the_next`](../../tests/browser/browser_vimma_agent_apis_batch.ts)).
- RA11. A stale operation **must** be refused before anything is sent. An operation becomes stale when a
  call's reply has another status class than the recorded one, is not JSON (an HTML page or a
  challenge) with the recorded status class, lacks a top-level field the shape holds (counted
  only when the recording saw three requests of the operation or more), or reports an unknown
  persisted query;
  it stays refused until the service is recorded again, and the error sends the agent back to
  the pages (behaviour 29, decision 14). `vimma_api_find` ends a stale operation's line with
  `stale:` and the same next step
  ([`a_find_marks_a_stale_operation`](../../tests/browser/browser_vimma_api_record_stale.ts)), so
  that an agent does not call it first; the mark is a hint, not the control: a site's text that
  imitates it inside the untrusted delimiters can only send an agent to the pages, and the
  refusal is what holds. A standing allowance for the operation ends with the
  mark, and with the first covered write whose reply is one of these signals (M89).
  The user is told of the mark once, by the call that made it, and of each refusal in the
  call's own notice (spec decision 66). Both texts are Vimma's: the reason a refused call gives
  is chosen by the check that refused it, never taken from the agent's arguments or error, and
  the operation is named by the method and path of the recording, cleaned of control and bidi
  characters and cut to one line as any recorded name is.
  A reply of the recorded status class that is not JSON and an unknown persisted query mark the
  operation at once; replies of another status class or without a field the shape holds mark it
  at the third in a row, JSON or not, so that one wrong id or argument, one or two calls with an
  argument that selects fewer fields, or a single error page, costs no new recording; a covered
  write's allowance ends on a missing field whatever the count. A 4xx to a call that carried a
  value the agent chose (a path argument, a query parameter, a body field or a variable) counts
  towards no run and leaves the count as it is, so that an agent's wrong arguments never put an
  operation out of use; a call whose every value is the recording's own (a kept default, a
  fetched derived value) counts its 4xx, and a 5xx, a missing field, another kind, a page of the
  recorded class, an unknown persisted query and a GraphQL error that rejects the document
  (`GRAPHQL_VALIDATION_FAILED`, `GRAPHQL_PARSE_FAILED`) count or mark whatever the arguments
  (spec decision 58). Which values are the agent's is set where the request is built, from the
  agent's own `args` and `body` before Vimma fills in anything (an empty list, which sends
  nothing, is none), and no agent argument names it. The stale error of a write says first
  what became of the change, so that the agent does not make it again through the pages:
  made after a 2xx JSON reply, may have been made (check the pages) after a redirect or a 2xx
  page, nothing after an unknown persisted query, which the site did not run. A reply that is
  not JSON never reaches the agent, whatever its status: a failed
  one comes back as its status alone, a 2xx one as a tool error (for a write, one that says the
  change was made, so that the agent does not send it again), because a page of the site may
  hold what its pages show a signed-in user. JSON is told as RA4 tells it, a JSON object or
  array under a text or script type included, within the reply limit of 5 MiB
  ([`a recorded call's reply that is not JSON is never shown: a failed one keeps its status`](../../packages/vimma-core/test/api-agent.test.ts),
  [`a recorded call's JSON under a text or script type is shown as JSON`](../../packages/vimma-core/test/api-agent.test.ts)); a 401 or 403 marks nothing and says where to sign in, by
  the call's container; when its JSON reply holds a message, that message alone, folded and cut
  to one line of at most 200 characters, is told inside the untrusted-content delimiters, with
  sign-in left as the advice for when it asks for it; a message that spells a derived value the
  call sent, comes from a derived value's source field or reads as a token is not told (RA12);
  the message is checked whole before it is cut, as a reply is scrubbed whole before its cut,
  so that a value running past the 200th character is found
  ([`a 401 or 403 with a message says what the site said, inside the delimiters`](../../packages/vimma-core/test/api-agent.test.ts),
  [`a site's message with a sent value across its cut is withheld`](../../packages/vimma-core/test/api-agent-edges.test.ts),
  [`a site's message with a sent value percent-encoded across its cut is withheld`](../../packages/vimma-core/test/api-agent-edges.test.ts),
  [`a site's message with a token-like run across its cut is withheld`](../../packages/vimma-core/test/api-agent-edges.test.ts));
  a back-off marks nothing. The marks are kept in
  `<profile>/vimma/api-recorded-stale.json`, ids only, with a hash of the description they were
  made under, so that they hold across restarts and a new recording clears them; `ApiHost`
  holds them and each operation's run in one `StaleMarks` of
  `packages/vimma-core/src/api/stale-marks.ts`
  ([`a mark under another description replaces the older description's marks`](../../packages/vimma-core/test/stale-marks.test.ts),
  [`an entry that is not a service's name, or has no description or ids, is skipped`](../../packages/vimma-core/test/stale-marks.test.ts),
  [`a mark ends the run of its operation and of no other`](../../packages/vimma-core/test/stale-marks.test.ts)). The mark is
  read before anything is asked and again right before the read is sent:
  [`not JSON of the recorded class and an unknown persisted query: at once`](../../packages/vimma-core/test/recorded-drift.test.ts),
  [`a missing field or a reply of another kind counts towards the three in a row`](../../packages/vimma-core/test/recorded-drift.test.ts),
  [`a covered write's reply without a field does not fit, whatever the count`](../../packages/vimma-core/test/recorded-drift.test.ts),
  [`a_field_missing_from_an_operation_seen_twice_marks_nothing`](../../tests/browser/browser_vimma_api_record_stale.ts),
  [`a_stale_write_that_reached_the_site_says_the_change_was_made`](../../tests/browser/browser_vimma_api_record_allowance.ts),
  [`one JSON 404 or 422 marks nothing; the third reply of another class in a row does`](../../packages/vimma-core/test/recorded-drift.test.ts),
  [`a reply that is not JSON of another class counts towards the three in a row`](../../packages/vimma-core/test/recorded-drift.test.ts),
  [`a 401, a 403 and a back-off mark nothing and leave the count as it is`](../../packages/vimma-core/test/recorded-drift.test.ts),
  [`three 400s in a row, and 404s and 422s, leave the count as it is`](../../packages/vimma-core/test/recorded-drift.test.ts),
  [`a 5xx, a missing field and another kind still count towards the three`](../../packages/vimma-core/test/recorded-drift.test.ts),
  [`without an argument the agent chose, a 4xx counts as before`](../../packages/vimma-core/test/recorded-drift.test.ts),
  [`a GraphQL document the server no longer validates counts, whatever the variables`](../../packages/vimma-core/test/recorded-drift.test.ts),
  [`a redirect, a 401, a 403 and a 429 are as before`](../../packages/vimma-core/test/recorded-drift.test.ts),
  [`a call made of the recording's own values carries none of the agent's`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`an_agents_wrong_arguments_leave_the_operation_fresh`](../../tests/browser/browser_vimma_api_record_stale.ts),
  [`a_changed_reply_still_marks_a_call_with_arguments_stale`](../../tests/browser/browser_vimma_api_record_stale.ts),
  [`each_drift_signal_marks_the_operation_stale`](../../tests/browser/browser_vimma_api_record_stale.ts),
  [`three_replies_of_another_class_in_a_row_mark_it`](../../tests/browser/browser_vimma_api_record_stale.ts),
  [`an_html_error_page_counts_towards_the_three`](../../tests/browser/browser_vimma_api_record_stale.ts),
  [`a_401_says_where_to_sign_in_and_marks_nothing`](../../tests/browser/browser_vimma_api_record_stale.ts),
  [`a_stale_mark_made_by_another_caller_ends_it`](../../tests/browser/browser_vimma_api_record_allowance.ts),
  [`a_covered_write_that_fails_ends_the_allowance`](../../tests/browser/browser_vimma_api_record_allowance.ts).
- RA12. A value the site derives (an anti-forgery token, a cookie echoed as a header) **must**
  be fetched fresh for one call and **never** stored: the recorded description holds only where
  it comes from, a field of another recorded reply or a cookie's name. A call whose derived value
  cannot be fetched is a tool error that says to use the pages (behaviour 27, decision 12).
  A header, of a read or a write, is described as derived only when, in every request of its
  operation that carried it, its value equalled a cookie of that request or a string field of
  an earlier 2xx reply of another callable read of the site (on any of its hosts), whose shape
  already names that field, outside arrays and within three levels. Only a value of 8 to 4,096
  printable characters without a space is matched. A cookie without a name (which Firefox keeps
  only with `network.cookie.valueless_cookie` off, and sends as its value alone) is named `""`
  and held to the same rules as any other cookie, here and at call time (recorded-apis
  decision 76); an empty part of a Cookie header is no cookie. A cookie or field name that
  reads as data, by the rule of RA5, is never named, and a read whose own value comes from
  another read is no source, so a call fetches one read and never a chain. The values compared stay in the parent
  process's memory, bounded, only for operations the recording holds, until the recording's
  seen list is cleared.
  Tests (the description's half):
  [`a header that echoes a cookie of the same request`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a header that echoes a cookie without a name, like any other cookie`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a header that echoes a string field of an earlier reply of a read`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a header that matched once and not again is not derived`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a field whose name reads as data is never named`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`the description reads back and holds no value`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`no value of any traffic reaches the description (property)`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a value that cannot be a header's value as it is, is missing`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a cookie whose name reads as data is never named`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`candidates per header, headers and parameters per operation and indexed values`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a_recording_describes_where_each_derived_value_comes_from`](../../tests/browser/browser_vimma_api_record_derived.ts).
  The call's part: the values are fetched after the question's yes and step 5's checks, for
  that one request (and again for each write an allowance covers, or each write of a batch),
  and go nowhere but its headers. A field's value comes from a read Vimma makes itself in the
  call's container: any read of the kept description, in `only` or not, that needs no argument
  and is not marked stale, sent as a recorded read is (RA9), checked against the day's cap of
  reads (RA10) with the call's own read before anything is asked, counted towards that cap and
  the agent's rates when it is sent, and logged in `:mcp log` as Vimma's own; a back-off the
  site asks for on it is `busy`, which leaves a standing allowance (M89); the write's question names it
  (`with a token from get-session`). A cookie is taken only from the cookies that the jar of the
  call's container (M87: the caller's own, or the agent container for a conversation's call of
  a service you let use that sign-in) sends to the operation's own URL, never one of that name
  of another host or path, and never an HttpOnly cookie, which no page script could have copied
  into a header; and a derived value never reaches the agent, including when a read's reply
  echoes the header, and when the agent itself calls the read the value comes from, whose reply
  then lacks that field, and holds its value nowhere else; a reply that cannot be read as a JSON
  object to take the field out is not shown (a failed one keeps its status), nor is a
  redirect's target. Such a value may hold any character, so the scrub that withholds it (the
  token's, [12-agents-mcp.md](12-agents-mcp.md)) matches a character beyond ASCII also
  percent-encoded once or twice as its UTF-8 bytes, up to U+00FF as its one Latin-1 byte, and
  JSON-escaped as its UTF-16 units; a value over 6,000 UTF-16 units as taken or folded
  (`MAX_SECRET_CHARS`, above every form of a token) withholds every text of the call, since a
  pattern the engine cannot build fails with an error that quotes it. Tests:
  [`a character beyond ASCII matches as its UTF-8 bytes encoded once or twice`](../../packages/vimma-core/test/api-reply.test.ts),
  [`a character up to U+00FF also matches as its one Latin-1 byte`](../../packages/vimma-core/test/api-reply.test.ts),
  [`a character beyond ASCII matches as its JSON escape, past the BMP as a surrogate pair`](../../packages/vimma-core/test/api-reply.test.ts),
  [`a next page's address and a redirect's target are scrubbed of every such spelling`](../../packages/vimma-core/test/api-reply.test.ts),
  [`a secret longer than MAX_SECRET_CHARS, as given or folded, withholds every text`](../../packages/vimma-core/test/api-reply.test.ts),
  [`every spelling of any character, in any mix, is replaced`](../../packages/vimma-core/test/fuzz/api-reply.fuzz.test.ts),
  [`the field is left out, and its value is withheld wherever else the reply holds it`](../../packages/vimma-core/test/api-agent.test.ts),
  [`a reply that cannot be read as a JSON object is not shown`](../../packages/vimma-core/test/api-agent.test.ts),
  [`a failed reply that cannot be read keeps its status and problem, without its body`](../../packages/vimma-core/test/api-agent.test.ts),
  [`a next page's address and a redirect's target do not carry the value`](../../packages/vimma-core/test/api-agent.test.ts),
  [`the fields a description's derived values come from, by the operation that supplies them`](../../packages/vimma-core/test/api-agent.test.ts),
  [`a cookie of the host, or of a domain the host is in, on a path the address is under`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`never one of another host or path, nor an HttpOnly one`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`the first of a name in the browser's order: the longest path, then the oldest`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a write that needs a token from a read names that read in its question`](../../packages/vimma-core/test/api-agent.test.ts),
  [`the read Vimma makes for a derived value is logged as its own, for the write`](../../packages/vimma-core/test/api-agent.test.ts),
  [`a write's question names the read a token comes from`](../../packages/vimma-core/test/agent-prompt.test.ts),
  [`a_cookie_value_comes_from_the_jar_of_each_callers_container`](../../tests/browser/browser_vimma_api_record_derived.ts),
  [`a_token_from_a_read_is_fetched_fresh_in_each_callers_container`](../../tests/browser/browser_vimma_api_record_derived.ts),
  [`a_value_that_cannot_be_fetched_sends_nothing`](../../tests/browser/browser_vimma_api_record_derived.ts),
  [`a_back_off_on_the_tokens_read_is_busy_and_keeps_the_allowance`](../../tests/browser/browser_vimma_api_record_derived.ts),
  [`under_a_shared_sign_in_the_values_come_from_the_agent_workspace`](../../tests/browser/browser_vimma_api_record_derived.ts),
  [`a_batch_reads_a_token_for_each_of_its_writes`](../../tests/browser/browser_vimma_api_record_derived.ts).
  RA17 derives a parameter in the same way.
- RA13. Recording a kept service again is your act, and a new recording replaces the operations
  it saw only on your `y` to the diff shown at the stop (operations new and changed, by id, and
  a count of those it did not see); `n` keeps the old description. An operation the new
  recording did not see stays in the description, in `only` and in `read_ops` as it was, with
  its stale mark, because a recording that did not see it says nothing about it (decision 62;
  [`what the new recording did not see keeps its mark under the new description`](../../packages/vimma-core/test/stale-marks.test.ts),
  [`marks made under a description older than the one replaced go`](../../packages/vimma-core/test/stale-marks.test.ts));
  an id of `only` that the kept description does not hold is listed and removed from `only`, and a new
  recording **never** adds an operation to `only` (behaviour 30, decision 14). The description
  a `y` writes holds at most the cap of one description, and goes without a cookie only when
  every operation in it was recorded without one. Your `y` ends every standing allowance for the service, on every
  connection, because each was given for the description it replaces (M89; behaviour 39,
  decision 23). Only a recording on the kept service's own site is compared, and the `y` is
  refused when the service file, the kept description or the new recording changed after the
  question was asked: the kept description is read again before `only` is touched, and the new
  one must read back within the description's cap. `only` then loses the gone ids before the
  description is replaced, so that a failure between the two leaves a narrower service, never a
  new description under ids it no longer holds. `read_ops` loses, in the same step, the label of
  every id whose operation changed or is new, which the question names
  (`no longer labelled reads`), because your label was given for the operation you saw and a
  changed one may no longer be a read (decision 20); this edit of `read_ops` never adds an id,
  and the line editor of service files refuses any edit of `read_ops` that adds an id or
  touches a published service's file (agent-apis decision 50), but for your Enter in the picker
  of a kept recorded service (RA8), which may label only an id of the `only` it writes; a
  list written over several lines is rewritten on one line, without the comments inside it. `write`, the site and every other line stay as you wrote them, but for the lines of
  `[headers]` and `[defaults]` that the question listed (RA16); when the new
  recording holds none of
  the ids `only` names, nothing is asked or replaced. The description is never written through a
  link, checked again in the writer's queue. A stop that is not `:api record stop` makes the diff
  at once and asks once no field of the window has the keys, and not at all when a newer
  recording took its place; on both paths `y` counts only as typed (`Y` answers nothing) and not
  within the arming delay, so that a key meant for a page does not answer. The day's counts
  stay, so a new recording never resets a cap (RA10). Tests:
  [`drop the labels of ids changed, gone or new, in read_ops' order, and keep the rest`](../../packages/vimma-core/test/recorded-diff.test.ts),
  [`Vimma narrows a recorded file's read_ops and never widens it`](../../packages/vimma-core/test/apis-file.test.ts),
  [`the diff names what changed, counts what was not seen, and narrows nothing`](../../packages/vimma-core/test/recorded-diff.test.ts),
  [`goes without a cookie only when every operation was recorded without one`](../../packages/vimma-core/test/recorded-diff.test.ts),
  [`a_yes_keeps_the_read_label_of_an_operation_not_seen`](../../tests/browser/browser_vimma_api_record_stale.ts),
  [`a_stale_operation_not_seen_again_stays_stale`](../../tests/browser/browser_vimma_api_record_stale.ts),
  [`a_mark_made_while_the_question_waits_stays`](../../tests/browser/browser_vimma_api_record_stale.ts),
  [`never adds an id: not an added one, not a changed one, not one gone twice (RA13)`](../../packages/vimma-core/test/recorded-diff.test.ts),
  [`a_new_recording_shows_its_diff_and_replaces_only_on_yes`](../../tests/browser/browser_vimma_api_record_stale.ts),
  [`a_stop_by_closing_its_tab_asks_too`](../../tests/browser/browser_vimma_api_record_stale.ts),
  [`a_yes_after_the_file_changed_replaces_nothing`](../../tests/browser/browser_vimma_api_record_stale.ts),
  [`a_kept_service_records_again_only_on_its_site`](../../tests/browser/browser_vimma_api_record_stale.ts).
- RA14. An agent may ask you to start a recording, and only your `y`, or the grant you gave that
  agent, starts it (spec behaviours 46 to 55, decisions 29 to 36;
  [agent-one-question](../specs/agent-one-question.md) row 23, M122). `vimma_api_record`
  (`agent-api-record`, M94) with `start` **must** run under the caller's grant, and without one
  ask each time with `y` and `n` only, in the words of `:api record`'s notice with the agent's
  name in front; nothing is observed before the `y` or the grant, and the `y` makes and
  lengthens no grant. A start **must** be refused, with no question of
  its own, for a tab that is not the caller's (M2), a page that is not `https`, a local
  address, a name that is taken, a recording that already runs, a conversation's start for a
  service whose calls use the agent workspace's sign-in (M87), MCP off and
  `[mcp] api_propose = "off"`. It is checked again after the `y` or the grant, with the site, and records
  nothing when the tab shows another site by then (M8). Starts are counted, 3 a minute and
  10 in a conversation's task or on an MCP connection, whether asked or refused, and after
  your `n` no start for that site is asked again in that task or on that connection, so that
  an agent a page steers cannot wear you down with the question; a new task, which only you
  send, and a new connection count again.
  Every recording, this one and yours, **must** observe only the agent containers, across
  their tabs on the site: the agent workspace's own and each conversation's own (M80), so
  that it follows agents into the tabs they open (decision 36, RA4). It **never** observes
  another workspace or a private window. RA2 and RA5 to RA8 hold for it unchanged:
  the mark shows, only shapes are kept, order and payment requests leave no shape, and
  nothing is callable before your answer to a proposal or your keep in the picker.
  It **must** end when the caller stops it, on your `:api record stop`, when the
  conversation's task ends or the caller's connection closes, when its container is no longer
  an agent's, when MCP is turned off, at quit and at the caps of RA3; it does not end with a
  tab, since an agent closes tabs as it works, nor with a grant or at a mute, since it rests
  on its own `y`. The caller's stop observes no request sent after it, and ends the recording
  once the requests observed before it have ended, or after 6 seconds, so that the replies to
  what its last step's page sent as it loaded are recorded and nothing later is:
  [`an_agents_stop_waits_for_the_searches_its_new_tabs_sent_as_they_loaded`](../../tests/browser/browser_vimma_api_record_agent.ts).
  An agent stops **only** the recording it asked for, with no question, and
  an agent without a grant learns of no other: a stop's error says only that the caller
  started none, and a start refused because a recording already runs names neither its name
  nor its site and is said to such an agent only after the question every command asks it,
  whose `n` holds for the site as a start's own does (M1, RA8). No page starts,
  stops or approves a recording, and no control-socket command but the agent role's
  `agent-api-record` names one.
  The question with who asks, nothing observed before its `y`, the recording across tabs that
  outlives the first one, a stop that asks nothing and gives the counts, the connection's close
  and the task's end:
  [`a_recording_starts_under_a_grant`](../../tests/browser/browser_vimma_api_record_agent.ts),
  [`how_an_agents_recording_ends`](../../tests/browser/browser_vimma_api_record_agent.ts),
  [`a_conversations_recording_ends_with_its_task`](../../tests/browser/browser_vimma_api_record_agent.ts).
  A conversation of the built-in agent with a model asks through the same command: its
  question waits while the task runs, its recording observes its own container and ends with
  its task, at once on your stop of the task and with the conversation's deletion, an `n`
  holds for the rest of the task, and a later task may ask again; its model is offered the API
  tools because of a recording that the conversation itself asked for, and because of yours
  only for a task sent with `Enter` under its grant that could propose it (RA8, spec behaviour
  45), and once offered they reach the seen lists as for any agent under a grant (RA8, M94). A
  start whose result the login wait withholds (M93) stops the recording it began, since its
  agent is told that it failed:
  [`a_conversation_records_finds_and_its_task_end_stops_it`](../../tests/browser/browser_vimma_api_record_agent_chat.ts),
  [`the_users_stop_of_the_task_ends_its_recording_at_once`](../../tests/browser/browser_vimma_api_record_agent_chat.ts),
  [`a_no_holds_for_the_task_and_deletion_ends_the_recording`](../../tests/browser/browser_vimma_api_record_agent_chat.ts),
  [`a_start_the_login_wait_withholds_records_nothing`](../../tests/browser/browser_vimma_api_record_agent_chat.ts).
  The refusals before the question, the question of any command first for an agent without a
  grant, a no that holds and the counts:
  [`the_refusals_come_before_the_question`](../../tests/browser/browser_vimma_api_record_agent.ts),
  [`a_no_holds_for_the_site_and_starts_are_counted`](../../tests/browser/browser_vimma_api_record_agent.ts),
  [`a_tab_that_left_the_site_while_asked_records_nothing`](../../tests/browser/browser_vimma_api_record_agent.ts),
  [`an MCP connection counts 10 starts in all, then refuses each`](../../packages/vimma-core/test/record-ask.test.ts),
  [`an n holds for the site until the task changes or the connection ends`](../../packages/vimma-core/test/record-ask.test.ts),
  [`y and n answer it; a count, a, m and x do not`](../../packages/vimma-core/test/record-ask.test.ts).
- RA15. Beside shapes (RA5), a recording **must** keep a value of the traffic only in these
  two cases, and **never** any other (spec behaviours 56 to 58, decisions 38 and 39):
  - two media types with their operation, as part of its shape: the `Accept` that a page's
    script set (any value but `*/*`) and the `Content-Type` of a body a call sends again (a JSON
    object, GraphQL by `POST`, JSON sent as text or a form). Each is at most 128
    characters, one to eight media ranges (one, for a `Content-Type`) of `type/subtype` with
    `;name=value` parameters, in which every part is an RFC 9110 token and none a quoted string;
    each type, subtype and parameter value passes test 4 below as a value without a name (three
    digits at most) and each parameter name test 3, each word of a type or subtype (between `.`,
    `+` and `-`) is at most 20 characters, each parameter value at most 16, and no part mixes
    cases past a leading capital, so that no part has the form of a credential (a lower-case run
    of up to 16 letters in a value, or 20 in a word of a subtype, still passes, and the question
    that names the type is the second line); it was the same in every request of the operation
    that carried one (for an `Accept`, one a script set), one such request being enough, since
    test 1's count across the host does not apply to a media type; and it passes test 2. A
    `Content-Type` **must** also name the format its body was read as (`application/json` or an
    `application/` type ending in `+json`, `text/plain` or a form's), with a `charset` only of
    UTF-8, no `boundary`, no parameter named twice and none in RFC 2231's extended form
    (`charset*`), so that a call's body never reaches a
    parser of another format or encoding (multipart, UTF-7), and the description's reader and
    the call hold it to that again; one equal to the type Vimma sends anyway is not written;
  - the value of a header a page's script set, or the plain value (a string, an integer or a
    boolean) of a query parameter, of a top-level field of a JSON object body or of a GraphQL
    variable, and only when it passes **all four** tests:
    1. **Constant.** The same value in every request of the recording that carried that
       header or parameter name on that host, in at least 3 requests, counted across
       operations; for a parameter whose name holds a word of the site's edition (locale,
       lang, language, version, build, assortment), in at least 1, because the page sends
       such a value as part of its own setup rather than as what you typed or picked
       (decision 61). A parameter's name that two operations sent with two values is kept
       with each operation whose own requests all sent one value, in as many requests as the
       name needs, and that no request outside the operations sent otherwise; a keep writes
       it only when every operation it keeps that sent the name kept that one value (one that
       sent the name without a kept value disagrees), and the cap keeps or drops a name's
       values together, so that it goes only with an operation that the site's own page sent
       it with.
    2. **Not a credential by origin.** It does not equal, contain or sit inside a cookie
       value the recording saw (sent or set), the value of a header on the never-list
       (`Authorization`, `Cookie`, `Proxy-Authorization`, and every header the browser
       sets), or a value already described as derived (RA12). A value that came from a
       cookie is derived, not kept.
    3. **Not a credential or a person by name.** The header, parameter or field name, split
       into words as the agent APIs split an id (M86), holds none of: auth, authorization,
       bearer, token, jwt, key, secret, credential, session, sid, cookie, csrf, xsrf, nonce,
       sig, signature, hmac, otp, ticket; the account words of M89 (password, email,
       phone, login, username and their short forms); user, customer, member, account,
       profile, visitor, device, fingerprint, ip, address, street, zip, postal, lat, lon,
       birth, ssn, iban; cart, basket, guest, client, anonymous; human, bot, captcha,
       challenge, sensor; and the method-override names of M89. A code is refused only where it is a
       sign-in's, one worth money or an address's: a name whose letters and digits, in lower case,
       are `code` alone, and a name whose letters and digits, in lower case and without breaks, hold
       `code` and one of auth, otp, mfa, 2fa, twofactor, verif, confirm, access, secur, reset,
       recover, activat, invit, sms, signin, onetime, backup, unlock, pair, grant, pincode, voucher,
       gift, coupon, promo, redeem, redem, discount, referral, reward, post or zip (`authCode`,
       `otpCode`, `verificationCode`, `pinCode`, `discountCode`, `postcode`, `zipcode`). `code`
       beside another word is not refused for `code` (`storeCode`, `countryCode`, `langCode`), and
       test 4 judges its value.
    4. **Not a credential by form.** 1 to 32 printable ASCII characters without a space; no
       `@`; not a UUID; no run of 16 or more hex characters; not three dot-joined base64url
       parts (a JWT); no run of 20 or more base64 characters that mixes cases and digits;
       and at most 3 digits in all, unless the name holds a word for a part of the site
       (store, shop, branch, outlet, warehouse, market, region, country, company, tenant,
       channel, catalog, locale, lang, currency, version, build, release, revision), where
       up to 12 digits pass.

  The form of a JWT is three parts joined by two dots, each of 8 or more letters, digits,
  `-` and `_`. Test 3 is read strictly: a name **must** also pass the rule the file's reader holds
  its table to (F11), which finds a credential's word anywhere in a name, so that a keep **never**
  writes a line its reader refuses; and a word of five letters or more, and `user`, are matched
  anywhere in a name, a shorter one as a word only (`cartId` is refused, `cartid` is not). Test 2
  compares whole values and parts of 8 characters or more, the shortest value RA12 matches: a value
  that long fails when it equals or sits inside one of those values, and any value fails when it
  contains one of them that is 8 characters or longer. A shorter value is not compared, since `1` is
  part of some cookie by chance and a value under 8 characters could not be derived either; tests 3
  and 4 judge it. A cookie's value is one a request sent or a reply set.
  A parameter named for a search's words **must never** be kept, whatever the four tests say
  (decision 51), because a word searched three times is yours and not the site's: a name, in
  any case, with a part (split at every character that is not a letter or a digit and at every
  change of case) that is `q`, `s`, `k`, `kw`, `wd`, `nkw`, `ntt`, `kwd`, `kws`, `qs` or `qry`
  (`filter[q]`, `_nkw`), or that, split into words as M86 splits an id, holds search, query,
  queries, keyword, term, text, phrase, find, lookup, suggest or autocomplete with an ending, or
  whose letters hold search, query, queries, keyword, phrase, lookup, suggest or autocomplete
  anywhere (`searchterm`), in a query, a top-level body field or a GraphQL variable; unless its
  last word names a setting of the search (spec behaviour 57's list: `searchType`, `queryId`,
  `textFormat`), which stays to the four tests.
  A paging parameter **must never** be kept either (decision 68), because a page number or an
  offset kept would page every later call that leaves it out: a name that, split into words as
  M86 splits an id, has offset, page, limit, first or skip as a whole word (`pageSize`,
  `per_page`, `page[number]`). The description names, and a call then requires, a paging name
  that every request of an operation seen at least three times sent in its query (decision 74), so that a site that
  refuses a search without one is not first answered with an error: it holds that name only,
  as it holds every query name, and **never** its value
  ([`a paging name every request of an operation sent is named, never its value`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a paging list that names no paging name of its query, or none`](../../packages/vimma-core/test/recorded-description.test.ts)).
  Nor is a value that only writes' bodies sent (decision 68),
  because a write's body is what the agent fills (`quantity 1` of three basket adds): at least
  one request that carried it **must** be a read's, a search's sent by `POST` (a path whose last
  literal segment, or the one before a last word that names no change or payment, holds a
  search's word), or carry it in its query; a write's body still counts
  for test 1 and still refuses another value. A value kept with one operation is never a
  write's body's alone, and a write whose body sent the same value is named with it, so that a
  keep of both writes it.
  **Never** kept: a path segment's value, a field below a body's top level, a list, an
  object, a number that is not an integer, any value of a reply, and any value of a request
  that RA7 or RA18 left out. A name is kept **only** when no request on any of the site's
  own hosts carried it with another value. At most 8 header values and 16 parameter values
  are kept for a recording. The values are compared in the parent process's memory while
  the recording runs, as RA12's are, and the raw traffic is dropped at the stop as RA6
  says.

  The kept `Accept` of the first case is built:
  [`a site's own media type is kept from one request, its spaces dropped`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`the browser's */*, or none, keeps nothing, and leaves a script's value alone`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`two values in one operation keep neither`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a value against the grammar or the filter keeps nothing, and its operation still works`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`test 2: a value that holds a cookie's or a sign-in header's is not kept`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`the description reads it back, and refuses one that breaks the rule`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`whatever a script sets, what is kept is tokens joined by , ; = and /`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`a_search_in_the_sites_own_media_type_is_kept_and_called`](../../tests/browser/browser_vimma_api_record_keep.ts).
  The second case is built: the values that pass are held in memory with the seen list, and
  RA16 says where they are written, shown and sent.
  [`test 1: a value constant in three requests is kept, in two it is not`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`a fourth request with another value drops it, and two values in one request too`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`requests are counted across the operations of a host; another host must agree`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`JSON types: a number and a boolean are kept as such, two types or a float are not`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`tests 2 to 4 refuse by origin, name and form`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`the caps keep the values most requests carried, the first by name among equals`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`past 64 header and 256 parameter names a host, a name is not followed`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`q oat searched three times is not kept; storeId K204 sent with it still is`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`the words are not counted among the values past the caps`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`quantity 1 of three basket adds is not kept; the store's id the searches sent is`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`a write's body still counts towards a read's value, and still refuses another one`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`a value kept with an operation is never a write's alone; a write that agrees keeps it`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`the paging name %s is never kept`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`a name a write's request sent in its query and its body is the query's`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`a write's body is not kept, a POST search's is; a paging name is never kept`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a_search_word_searched_three_times_is_never_kept_or_sent`](../../tests/browser/browser_vimma_api_record_send.ts),
  [`no credential form planted in any position is ever returned (property)`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`a request left out (order or payment) is not read, nor is a reply's value`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`test 2: a value a reply's Set-Cookie set, or a cookie sent, is refused`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a_constant_is_kept_with_the_seen_list_and_a_set_cookie_value_is_not`](../../tests/browser/browser_vimma_api_record_keep.ts).
  Test 2 compares a value with the cookies the recording's requests sent and its replies set,
  the cookies the recording's container holds for the site's hosts at the stop, the values of
  `Authorization` and `Proxy-Authorization` and of each part of them, the values of the headers
  the browser sets and of script-set headers whose names test 3 refuses, every script-set
  header's value that matched a cookie or an earlier reply, and every parameter's value that
  equalled a string of an earlier reply of a read, at any depth (past 16,384 such strings, every
  value of 8 characters or more; and after a read's reply too large or deep to read in full,
  past 64 levels, 300,000 values or the recorder's body limit of 512 KiB, every later value of 8
  characters or more, since its unread part may hold the value; a read past the cap on operations
  included), which is more than the values described as derived, unless a
  request of the recording carried that value before any reply of a read held it, and before any
  other reply of the site's own hosts held it (a write's, one past the cap, or one that is not
  JSON, read as its runs between quotes, spaces and markup): the page had the value first and the
  reply names it back (a store's id that each reply's store carries), so the site's reply did not
  hand it out (decision 61). Past 16,384 values sent first, or 16,384 strings of other replies, no
  further value is counted as sent first, nor after a reply of the site's own hosts too large or
  deep to read in full (past 64 levels, 300,000 values, or the recorder's body limit). A reply is
  read as JSON also behind a prefix that keeps a script tag from running it (`)]}'`, `while(1);`,
  `for(;;);`, `{}&&`) and as one JSON text per line (NDJSON, JSON Lines). Any other reply text is
  kept whole in memory for the recording's length and searched for each value, and its JSON
  strings with an escape in them are read as JSON reads them, in one pass; past 4 MiB of such
  text in all, every later value counts as one a reply held, as past the other bounds. A request
  has its first 32 distinct values searched for in the kept text, each once, so that no request
  costs more; while any text is kept, a further value counts as one a reply held. The reply of any read of the
  site's own hosts (GET or HEAD, or a GraphQL query sent by POST), also one that left no shape,
  and of any request left out
  of the recording (behaviour 8's words, behaviour 66's telemetry, whatever its method), is read
  as a read's is: the request is left out, but its reply still handed its values to the page. A
  style sheet, image (other than SVG), font, audio or video reply cut at the body limit is not
  taken as past the bounds, since it hands no value to a page's script. A reply that is a page (behaviour 69, RA20)
  or that the observer hands over as binary is not read. The walks keep their own stack, so no
  depth of nesting can overflow it, and the body limit caps their work. The values of a parameter
  that the description says
  come from page storage (RA23) are test 2's also when they were sent first, since a call reads
  them from the page storage and they are not also kept as fixed values; the recorder holds up
  to 8 such values of each parameter, of at most 32 characters, and 4,096 in all, and a further
  value that matched page storage is test 2's at once. A header's value is never described so (RA23). A value
  longer than 32 characters is never held, since test 4 refuses it. An own host's request that
  left no shape counts for no name, and refuses one it carried with another value. At most 1,024
  names are followed across hosts, and past that nothing is kept.
  [`a parameter's value that an earlier reply held is refused, as a derived one is`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`addOrigin: the container's cookies at the stop are test 2's too`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`an own-host request that left no shape still refuses a name it carried with another value`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`planted credential forms in every parameter position are never kept (property)`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`past the bound on names across hosts, nothing is kept`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`a value the page sent before any reply held it is kept, though later replies name it`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a value a reply held before the page first sent it is still refused`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a value a write's reply, or a reply that is not JSON, handed out first is still refused`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a_store_id_the_replies_name_back_is_kept_and_sent`](../../tests/browser/browser_vimma_api_record_send.ts),
  [`a value past the depth of the walk is refused`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a value past the count of values the walk reads is refused`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a read past the cap on operations still has its reply read, a write's is not`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a reply at the bounds is read in full; one past them refuses later values`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a read's reply cut at the recorder's body limit counts as one past the bounds`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a value a write's reply handed out past the bounds of the walk is not sent first`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a write's reply at the bounds is read in full; after one past them, none is sent first`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a value past the text a reply that is not JSON is read for is not sent first`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a reply nested far past the depth of the walk is taken whole and refuses later values`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a value of a reply that does not parse at all is refused`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a value inside any text of a reply that is not JSON is refused`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a text of many words, or a style sheet cut short, still keeps later values`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`past the text kept of replies that are not JSON, later values are refused`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a read of the site's own host that left no shape has its reply read`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a GraphQL query sent by POST whose reply is not JSON has its reply read`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a text of quotes and escapes is read in linear time`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`past the searches of one request in the kept texts, a value counts as held`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a value a request repeats is searched for once`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a value a write's such reply handed out is not sent first`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a read left out for its words has its reply read`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a write left out for its words or as telemetry has its reply read`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`after_a_reply_too_long_to_read_the_store_id_is_not_kept`](../../tests/browser/browser_vimma_api_record_send.ts).
  An edition's value from one request, and the values kept per operation, are built:
  [`a name of the site's edition needs one request; a filter, a page or a store three`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`a name two operations send with two values is kept with each operation`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`an operation that sent two values of a name keeps none for it`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`a request that left no shape and sent another value refuses the name for every operation`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`an operation that sent the name but kept no value for it disagrees with the others`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`the cap keeps or drops every value of one name together`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`a search's words and the four tests hold for a value kept with an operation`](../../packages/vimma-core/test/recorded-constants.test.ts),
  [`the keep writes the value of the operations it names, and drops the rest`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`operations that sent two values of a name keep none of it`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`a value kept per operation is listed when the marked operations agree on it (decision 61)`](../../packages/vimma-core/test/api-record-pick.test.ts),
  [`a_search_sent_once_keeps_its_editions_values`](../../tests/browser/browser_vimma_api_record_send.ts).
  The `Content-Type` of the first case is built:
  [`a site's own JSON type is kept from one request, its spaces dropped, and stays callable`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`JSON as text and a form keep their own type too, with its charset`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`the type Vimma sends anyway is not written`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a type of another format keeps nothing, and its body is still not sent`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a charset other than UTF-8, a repeated or boundary parameter, or JSON under another top type keeps nothing`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a type against the grammar or the filter keeps nothing, and its call sends Vimma's own`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`test 2: a type that holds a cookie's value is not kept`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`the description reads it back, and refuses one that breaks the rule or its body`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`each_request_shape_is_recorded_and_called_as_sent`](../../tests/browser/browser_vimma_api_record_bodies.ts).

- RA16. A kept value (RA15) **must** be written only to the service's own file, shown to you
  before it is written, sent only to the site it came from, and **never** sent to a model by
  Vimma (spec behaviours 59 to 62, decision 40):
  - **Where it is.** Until a keep, the kept values are in memory with the seen list (RA6),
    and are dropped with it; a try holds a copy of the description and the values as its
    question showed them, and a keep after it writes those. A keep,
    or your `y` to a new recording's diff (RA13), writes them to `apis/<name>.toml` as the
    tables `[headers]` and `[defaults]`, mode 0600, through F1's writer (F11). The recorded
    description (`<name>.recorded.json`) holds **no** kept value, and neither does an
    OpenAPI export, nor the profile but for the waiting file of a recording not kept yet
    (RA24); the description holds the two media types of RA15, with
    their operation. No agent command, proposal, agent text or page writes a line of the
    tables; you may edit them by hand, and a line you write is held to the reader's rules
    (F11), not to RA15's filter. The reader refuses in `[headers]` a name the browser sets,
    `Authorization`, `Cookie`, `Proxy-Authorization` and a name that reads as a
    credential's, and in `[defaults]` a name that reads as a credential's and a
    method-override name. A `y` to a diff removes no line and writes none past a table's
    cap.
  - **What you see.** The question of a proposal lists the values a keep writes, by name
    and value, after the operations and before the agent's purpose, with the number of those
    that did not fit, and names a proposed operation's kept media types; `:mcp request`
    shows each whole; the picker lists every one above its purpose prompt; the diff of a new
    recording lists each value it adds or changes with the old and the new one. `:api` lists
    a service's kept values. Each name and value comes from the site and is cut and escaped
    as an id is (M90). The notice before a recording says that a few values the site sends
    every time are kept.
  - **Where it is sent.** A kept header goes only with a call of an operation whose shape
    lists that header's name, and a kept default fills only a parameter of that name that
    the agent's arguments left out, and **never** one named for a search's words (RA15): such a
    line, which a keep wrote before that rule or you wrote, is read and is no error, is not
    sent, is not marked in `vimma_api_find`, and `:api` marks it as never sent; it still
    counts toward the table's cap until you delete it. Each goes in a
    request built as RA9 builds every recorded request:
    to `https` on one of the site's own hosts. A kept value **never** goes to another host,
    with another service's call or along a redirect, and the session channel still refuses
    a request that sets `Authorization`, `Cookie` or `Proxy-Authorization` itself (M87). A
    kept `Accept` and `Content-Type` take the place of Vimma's own on their operation's
    calls.
  - **What no model is sent.** `vimma_api_find` says of such a parameter only that Vimma
    sends the recorded value when it is left out, and names no header and no media type. No
    tool result and no tool error of Vimma's own wording holds a kept value, and neither
    does a line of a conversation's record that a later task's model is sent: where such a
    text gives a call's address or fields, a parameter Vimma filled in is named without its
    value. Your own surfaces show the request as it is sent: a write's question, which
    shows it whole and says that headers go with it (M72), `:mcp request`, `:mcp log` and
    the notices of a call.

  A change of either table is a change of the service's file, so it ends every standing
  allowance of the service and denies a waiting question of it (M89).

  The kept `Accept` and `Content-Type` of RA15 are built: a call sends them in place of
  Vimma's own, also the read that fetches a derived value; the proposal's question names them,
  as do `:mcp request`, the view of a write's request, the operation's row in `:api`, the
  picker and the diff of a new recording (`get-x sends Accept <type>`,
  `no longer sends Content-Type`); and `vimma_api_find` does not.
  [`the request carries the operation's media type for the call to send`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`an index entry whose media type breaks the rule is not used`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`a proposal names each media type the recording kept, before the agent's words`](../../packages/vimma-core/test/agent-prompt.test.ts),
  [`the what names each kept media type, and a widening those of what it adds`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`names each operation whose media type a y would change, the new one or none`](../../packages/vimma-core/test/recorded-diff.test.ts),
  [`a kept media type is never in what an agent reads (recorded-apis behaviour 56)`](../../packages/vimma-core/test/api-agent.test.ts),
  [`a recorded call's kept Accept is shown first, as it is sent (recorded-apis behaviour 56)`](../../packages/vimma-core/test/api-agent.test.ts),
  [`a body is sent under the type its page sent it with`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`an index entry whose Content-Type breaks the rule or names another format is not used`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`the what names each kept Content-Type after the Accept of its operation`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`a proposal names each kept Content-Type, grouped apart from an Accept of the same type`](../../packages/vimma-core/test/agent-prompt.test.ts),
  [`names each operation whose body's Content-Type a y would change`](../../packages/vimma-core/test/recorded-diff.test.ts),
  [`a recorded call's kept Content-Type is shown after its Accept, as it is sent`](../../packages/vimma-core/test/api-agent.test.ts),
  [`a kept Accept and a body's kept Content-Type are named (recorded-apis behaviour 60)`](../../packages/vimma-core/test/api-record-pick.test.ts),
  [`a_search_in_the_sites_own_media_type_is_kept_and_called`](../../tests/browser/browser_vimma_api_record_keep.ts).
  A try already holds the description its question showed.
  Where the kept values are and what you see of them are built: the proposal carries the seen
  list's values (a widening none), a try holds them with its proposal, and a keep or `:api keep`
  writes them as `[headers]` and `[defaults]`, read back before the file is written; the
  question lists them before the agent's purpose, cut and escaped, with the rest counted,
  `:mcp request` shows each whole, the picker lists every one on a line above its purpose
  prompt, which leaves the prompt's own line its room for the purpose and counts them there (the
  line above is at most half the window, so its start and the field stay on screen, and the
  seen list's view behind the picker lists every one too), the keep's notice counts them and
  `:api` lists them, marking one no operation takes.
  [`a proposal of a seen list carries its values; a widening carries none`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`the file holds them as [headers] and [defaults], and reads back as written`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`a proposal names the values a keep writes, cut and escaped, before the media types`](../../packages/vimma-core/test/agent-prompt.test.ts),
  [`the values the keep writes are listed above k's purpose prompt, every one (behaviour 60)`](../../packages/vimma-core/test/api-record-pick.test.ts),
  [`the_purpose_prompt_lists_the_values_the_keep_writes`](../../tests/browser/browser_vimma_api_record_picker.ts),
  [`the_most_values_a_keep_writes_stay_on_screen_above_the_prompt`](../../tests/browser/browser_vimma_api_record_picker.ts),
  [`a seen list's view: every seen operation, and no file`](../../packages/vimma-core/test/api-list.test.ts),
  [`a header by its name in any case, a default by a query, body or variable name`](../../packages/vimma-core/test/recorded-index.test.ts),
  [`k_writes_the_values_the_question_showed_and_the_description_none`](../../tests/browser/browser_vimma_api_record_keep.ts).
  The diff of a new recording is built for the values too: it lists every value the new
  recording adds or changes by name, with the new value and the old one or `(new)`, each
  escaped as an id is (M90) but never cut and none left to count, because no other surface
  shows a new recording's values of a kept service and a `y` writes each whole; a default's
  string that reads as a number or a boolean is quoted. It counts the values a full table
  leaves out (`1 value not written: [defaults] is full`) and those whose line the file's reader
  would refuse (`[headers] refuses its name`), so that a `y` never fails on them; and the `y`
  writes exactly the lines listed, in the same edit of the file as the narrowing of `only` and
  `read_ops` and only while the file still reads as the service the question was about,
  removing none. When the description cannot be written after that edit, the values stay
  written beside the old description and the notice says so. The agent that stopped the
  recording is told only that the question was asked (`replace_asked`), never the values.
  [`lists each value added or changed with the old one, and removes none`](../../packages/vimma-core/test/recorded-diff.test.ts),
  [`a value past a full table's cap is not written and is counted`](../../packages/vimma-core/test/recorded-diff.test.ts),
  [`every value is listed whole, none counted, each name and value escaped (M90)`](../../packages/vimma-core/test/recorded-diff.test.ts),
  [`a value whose line the file's reader refuses is counted, never written`](../../packages/vimma-core/test/recorded-diff.test.ts),
  [`a name or value is shown whole, and a string that reads as a number in quotes`](../../packages/vimma-core/test/recorded-diff.test.ts),
  [`the y to a new recording's diff writes the kept values it listed, line by line`](../../packages/vimma-core/test/apis-file.test.ts),
  [`a_new_recordings_diff_shows_its_values_and_a_yes_writes_them`](../../tests/browser/browser_vimma_api_record_stale.ts).
  Where they are sent and what no model is sent are built: a call of a kept service sends its
  file's values, a tried one its try's, and so does the read that fetches a derived value; a
  kept header goes only with an operation whose shape names it and is left to a derived
  value of the same name, a kept default fills only a query parameter, a JSON body's
  top-level field or a GraphQL variable that the agent left out, never a path segment, a
  form's field or a field of a JSON list body's elements (spec decision 53), and a table that
  the reader would refuse refuses the call, naming no value.
  `vimma_api_find`'s signature marks such a parameter, and a call's result names it in its
  address as `[recorded]`, also for a redirect and a reply whose body is not shown. The rule
  against the same read again tells a filled value from the agent's own, so that its refusal
  never confirms a value the agent guessed.
  [`goes with a call of an operation whose shape names it, in any case, and no other`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`a header the description derives is sent with its derived value, not the table's`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`a table that holds a credential's or the browser's header refuses the call`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`fills a query parameter the agent left out, as its text`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`an argument the agent passes is sent as it is`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`fills a top-level field of a JSON body with the table's JSON type`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`fills a GraphQL variable, by POST and by GET`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`fills no path parameter, no form field and no name the shape does not hold`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`a default never fills a list body, nor marks its elements' fields (decision 53)`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`a table that holds a credential's name or another method refuses the call`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`goes only to the operation's own host on the site, never to another`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`a call that leaves q out sends no q, and the store is still filled in`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`nor in a JSON body or a GraphQL variable`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`the signature marks no search's words as filled in`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`the agent's address names a filled parameter without its value`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`a call's result header holds none, for a reply, a redirect and a withheld body`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`the rule against the same read tells a filled value from the agent's own`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`a table past its cap, or with a name twice, refuses the call`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`a default named __proto__ fills a field of that name, never the prototype`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`the signature marks a parameter with a default, and names no value and no header`](../../packages/vimma-core/test/recorded-send.test.ts),
  [`a_kept_header_and_default_are_sent_and_never_told_to_the_agent`](../../tests/browser/browser_vimma_api_record_send.ts),
  [`a_try_sends_the_values_its_question_showed`](../../tests/browser/browser_vimma_api_record_send.ts),
  [`the_read_for_a_derived_value_carries_the_kept_values`](../../tests/browser/browser_vimma_api_record_send.ts).

- RA17. A query parameter, a path parameter or a top-level field of a JSON object body may
  be derived as RA12 derives a header: described by its source, a cookie's name or a field
  of an earlier read's reply, when its operation carried it in at least 3 requests and its
  value equalled that source in every one, by RA12's rules (8 to 4,096 printable
  characters, a read that needs no argument, one read and never a chain). The value **must**
  be fetched fresh for one call, in the call's container, and **never** stored. Under a
  grant it is fetched before the call's own question, so that a write's question **must**
  show the request whole, the fetched value included, with the read it came from, and a
  check that fails after the yes sends nothing; a fetched value is held to RA9's checks of a
  path argument and is compared under a standing allowance as any argument is (M89). Without a grant nothing is fetched: a call that leaves
  the parameter out is refused after the question M1 asks, as a wrong argument is (RA8),
  with nothing fetched or sent; a grant revoked while a call fetches stops its next read. Vimma sends a fetched
  value to no model: it is withheld from the call's reply and from the read it comes from,
  and a text of Vimma's own that a model is sent names the parameter without its value. The
  agent may pass the parameter itself, and its argument is then sent under RA9's checks. A
  derived parameter is not kept (RA15, test 2), and a GraphQL variable is not derived this
  way (spec behaviour 63, decision 41). A form body's field is derived as a JSON body's
  top-level field is, and a derived parameter takes no kept default (RA16). The values the
  recording compares stay where RA12's do, bounded per operation. A request built without the
  value of a parameter the agent left out holds a stand-in and is **never** sent: the host
  refuses it whatever reached it. The address the agent is told, and a line of a
  conversation's record, hold `{p1}` (percent-encoded in a record line, `%7Bp1%7D`) and
  `[fetched]` in a fetched value's place. A request counts once towards the three, and one
  whose value matched nothing, in any form, counts against the parameter. Tests (the
  description's half):
  [`a path parameter from a read's field, a query parameter and a body field from cookies`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a form's field is derived as a JSON body's top-level field is`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`the reader refuses one among its elements' fields`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`seen in two requests, a parameter is not derived`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a parameter that matched twice and not a third time is not derived`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a request whose value matched nothing counts against it, whatever its form`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a name repeated in one request counts once, and twice with two values matches none`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a read that needs an argument is no source`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a GraphQL variable is not derived`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a derived parameter is never also a kept value`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`the description reads back with its derived parameters and holds no value`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a path, a query and a body parameter of the operation`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`a_recording_derives_the_baskets_id_and_its_cookies`](../../tests/browser/browser_vimma_api_record_derived.ts).
  The call's part:
  [`left out and not fetched, the request is pending: never one to send`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`fetched, each value goes to its place, and the request says which it filled`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`the address an agent is told names each fetched parameter without its value`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`no result's header names a fetched or kept value, in any spelling`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`an argument the agent passes is sent as it is, and nothing is fetched for it`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`a fetched path value is checked as an agent's path argument is`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`a derived parameter takes no kept default: the fetched value is sent`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`whatever is fetched, the request stays https on the operation's own host (property)`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`a value that cannot be sent as it is, is missing, named by its source`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`derivedSourceFields counts a parameter's source as a header's`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`each line says Vimma fetches it when left out, from where, never a value`](../../packages/vimma-core/test/recorded-index.test.ts),
  [`the question shows the address whole and names the read a value came from`](../../packages/vimma-core/test/api-agent.test.ts),
  [`the record of the write and of a no to it hold no fetched value`](../../packages/vimma-core/test/api-agent.test.ts),
  [`the call's result holds neither value, also when the reply echoes them`](../../packages/vimma-core/test/api-agent.test.ts),
  [`under_a_grant_the_parameters_are_fetched_before_the_question`](../../tests/browser/browser_vimma_api_record_derived.ts),
  [`without_a_grant_a_left_out_parameter_is_refused`](../../tests/browser/browser_vimma_api_record_derived.ts),
  [`a_check_that_fails_after_the_yes_sends_nothing`](../../tests/browser/browser_vimma_api_record_derived.ts),
  [`a_batch_fetches_for_each_request_before_its_question`](../../tests/browser/browser_vimma_api_record_derived.ts).
- RA18. What a recording leaves out, merges and reads as a read changes in these places
  (spec behaviours 64 to 67 and 70, decisions 42 to 45 and 54), and in no other:
  - `card` in the path of a `GET` or `HEAD` no longer leaves the request out by itself. It
    still **must** when the path also holds credit, debit, payment, bank or saved, when it
    is in the plural in a segment after one that holds account, profile, user, customer,
    member, wallet, `me` or `my`, in the path of any other method, in a host label, in a
    field name and in a GraphQL operation's name.
  - `checkout` does not count when the path segment right after it holds cart, basket,
    sidebar or minicart. Such a request **must** be recorded as a write whatever its method
    and **never** labelled a read. `checkout` anywhere else, in a host label, or beside
    another word or phrase of RA7 leaves no shape, and RA9's refusal of a write's path
    argument that holds one of the words is unchanged; a basket under `checkout`, and any
    operation not called a read, is checked as a write there whatever its method. A read's
    path arguments **must not** make the path a basket under `checkout`, turn the template's
    `card` into a form that stays out (`/api/{p1}/cards` with `me`), or make it hold any other
    word or phrase of RA7 (RA9, decision 59). A basket's two segments
    stay literal in its template and are never merged into a parameter; one that would not
    stay literal leaves no shape.
    [`card alone in a GET's or a HEAD's path %s is recorded`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
    [`card beside credit, debit, bank or saved in a GET's path %s is left out`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
    [`cards after an account's segment %s is left out`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
    [`card in a %s's path is left out`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
    [`card in a host label, a field name or a GraphQL name is left out`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
    [`checkout anywhere else, or beside another word, %s is left out`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
    [`a basket under checkout is a write whatever its method`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
    [`read_ops never relabels a basket under checkout, whatever its method`](../../packages/vimma-core/test/recorded-index.test.ts),
    [`a basket under checkout checks its path argument as a write's, also by GET`](../../packages/vimma-core/test/recorded-request.test.ts),
    [`a GET recorded as a write checks its path argument as a write's`](../../packages/vimma-core/test/recorded-request.test.ts),
    [`a read's path arguments never make a saved card's path or a basket`](../../packages/vimma-core/test/recorded-request.test.ts),
    [`a basket whose segments would not stay literal in its template %s is left out`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
    [`baskets at one place are never merged into a parameter`](../../packages/vimma-core/test/recorded-shape-exclude.test.ts),
    [`product_tiles_read_and_a_basket_under_checkout_asks`](../../tests/browser/browser_vimma_api_record_call.ts).
  - A write (never a `GET` or `HEAD`, and never GraphQL) is left out as telemetry, counted
    apart, when its path has more segments that are not literal than literal ones, or when
    its path or a label of its host left of the site holds otlp, trace, telemetry, metric, beacon, rum, sentry,
    analytics, collect, pixel or impression, as a whole word alone or with a final `s` that
    leads its segment or label, in a path with no basket, cart, bag, list, wishlist,
    favourite or favorite, and its reply holds no data (empty, a bare value, or objects
    whose values are only booleans, `null` and empty objects or lists, four levels deep at
    most), or when it is a `POST` whose body is JSON sent as `text/plain` to a host of the
    site other than the page's with no header but those the browser sets (cookies included)
    and `Content-Language`, and neither a top-level field of its body nor a literal segment
    of its path is named for a search's words (decision 54). GraphQL by a bare id is never
    telemetry, and an order or payment request in any of these forms is left out as one
    (RA7), since that exclusion is read first. Such a request gets no id, so no
    proposal or call can name an anti-bot sensor's post. A reply too long to read, or that
    does not parse, is not judged empty. The count
    is in the seen list, the kept description, `:api`'s view, the stop's notice and the
    result of an agent's stop, which hold no path or value of such a request.
    [`a write with more segments that are not literal than literal ones %s`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a write to %s whose reply holds no named field`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a write to %s whose reply only acknowledges`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a reply with a value beside its acknowledgement keeps the write`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a tracker's text/plain JSON to another host, no script header %s`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`the site's own writes in the beacon's other forms are kept`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`the beacon's form is read only for a POST that is no search`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`an order or payment request in the beacon's form is left out as one`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a shop's write to %s is not telemetry by a product's name`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a shop's write %s is never telemetry`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`words are matched whole, alone or with a final s`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a GET or HEAD is never telemetry`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`GraphQL is never telemetry`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`the description counts them, and says nothing when there were none`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`the stop's result gives the counts, a reason when it had ended, and the diff`](../../packages/vimma-core/test/record-ask.test.ts),
    [`telemetry_posts_leave_no_shape_and_are_counted`](../../tests/browser/browser_vimma_api_record_payment.ts),
    [`acknowledged_exports_and_tracker_beacons_are_telemetry`](../../tests/browser/browser_vimma_api_record_payment.ts),
    [`a_recording_starts_under_a_grant`](../../tests/browser/browser_vimma_api_record_agent.ts).
  - Literal segments seen with three values at one place (RA5) become a parameter only when the
    replies have the same top-level names, or, for replies that are lists, the same names that every
    element of every request held, kept by RA5's rules for field names (elements with none in common
    compare as alike); an operation whose lists were always empty joins its list siblings when they
    agree, and stays apart when they do not. The names must be the same, not alike. The merge reads
    only the replies' names, never a value of them, and its element names stay in the recording: the
    description gains no key. Three values of data at one place whose replies differ in a name every
    element held stay literal in the description, as one or two such values always did (decision
    42). Literals right after an API version or the segment `api` stay apart when each one's
    requests carry a set of query names of its own and none of them shows in the address of a page
    that sent it (decision 64), because there they name the API's resources; a search's words, user
    names and slugs there usually share their query names or show in the page's address, and then
    still merge. Only whether each literal showed in the address is held, and the address is never
    kept. This is a heuristic: words of data at that place that were each sent with query names of
    their own while no page's address showed them (a search that leaves the address as it was, a
    user name fetched for each row of a list) stay literal in the description and in the ids, as one
    or two such values always did, which departs from decision 51 for those words.
    [`siblings right after an API version or api stay literal when they are resources`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`words right after an API version or api that are data still become a parameter`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a_versioned_searchs_siblings_stay_apart_with_their_words`](../../tests/browser/browser_vimma_api_record_keep.ts),
    [`siblings whose list replies hold other names stay apart with their literal segments`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`siblings whose list replies hold the same names merge into a parameter`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`an operation whose lists were empty joins siblings that agree, and only those`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a list and an object at one place stay apart, as replies of other types did`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a literal seen with three values at one place becomes a parameter (gap G1)`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`sibling_endpoints_with_list_replies_are_separate_operations`](../../tests/browser/browser_vimma_api_record_call.ts).
  - A GraphQL operation of unknown type (RA8) is a read when no request of it carried a
    document, each carried a persisted-query hash and every one was a `GET`, and is then
    called by `GET` alone; any other stays a write that cannot be labelled. A request that
    names it in any body (a batch, a form, a text or GraphQL body, a definition among
    several, or a bare id's `operationName`) counts as a `POST`, and a `GET`
    that repeats a GraphQL parameter does not count. A description, an index or a request
    that calls a read of unknown type is refused unless it is sent by `GET` as its hash
    alone. The description cannot say whether every request was a `GET`, so its `read` is
    trusted as the recorder wrote it: a hand edit of the file can make such an operation a
    read, as an edit of its type to `query` always could (F10).
    [`a GraphQL operation of unknown type is a read when every request was a GET with a hash and no document`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a GraphQL operation of unknown type is a write when one request was a POST`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a GraphQL operation of unknown type is a write when one request carried a document`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a document or a POST of the name in a batch, a text body or a GraphQL body keeps it a write`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`the name in a form's document, among several definitions, or beside variables alone keeps it a write`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`past the names a recording remembers, no hash sent by GET is a read`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a GET that repeats one of its GraphQL parameters is not a read by its hash`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`graphql that is callable without hash or document, or a read that is not a query`](../../packages/vimma-core/test/recorded-description.test.ts),
    [`an operation of unknown type sent only by GET is a read, and one sent by POST is never one, also under read_ops`](../../packages/vimma-core/test/recorded-index.test.ts),
    [`a read of unknown type is sent by GET only, and an index that calls one sent by POST a read is refused`](../../packages/vimma-core/test/recorded-request.test.ts),
    [`graphql_sent_by_get_with_its_hash_reads_and_a_posted_one_asks`](../../tests/browser/browser_vimma_api_record_call.ts).
  - GraphQL that is sent by a bare id (`variables` with no `query`, or an empty or null one,
    and no persisted-query hash, in an object body, in any element of a list body, in a form
    body or in the query string, whatever the id beside it is called) **must** be recorded as
    an operation that is not sent and that no proposal can name, since that id would choose
    what runs. Every element of a list body is read for it, however long the list, because a
    list body can be called (RA9).
    [`GraphQL by a bare id in %s is an operation Vimma does not send`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`GraphQL by a bare id under %s in a query string is an operation Vimma does not send`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a bare id seen once keeps the operation one Vimma does not send`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a bare id beside %s is an operation Vimma does not send`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a bare id beside a query of null or an empty string in a body, or in a form, is not sent`](../../packages/vimma-core/test/recorded-shape.test.ts),
    [`a list body is read whole: the name past its hundredth element keeps it a write`](../../packages/vimma-core/test/recorded-shape.test.ts).
    A form that posts a GraphQL document is a body Vimma does not send, as a JSON one is:
    [`a form that sends a GraphQL document is a body Vimma does not send (gap G3)`](../../packages/vimma-core/test/recorded-shape.test.ts).

- RA19. Only you label a write as a read (RA8). The question of a proposal **may** offer the
  key `r`, which keeps as `k` does and writes to `read_ops` the ids of the proposed searches
  that are sent by `POST`. Vimma picks those candidates and an agent **never** does: a REST
  `POST` of which every request got a 2xx reply and none a 201 or 202, sent with no
  method-override header, whose last literal path segment holds search, autocomplete,
  suggest, lookup, query, find or filter as a whole word, whose id and path template hold
  none of RA7's words, none of the words that withhold `m` (M86) and none of save, add,
  create, update, set, submit, subscribe, alert, history, clear, reset, follow, vote, report,
  reserve, apply or register, whose body has no field named for an action, whose path, query
  names and body field names hold no account word and no method-override name (M89), and
  that is neither a basket under `checkout` nor GraphQL by a bare id (RA18). The question names each candidate with its method and path
  template, apart from the other writes. `k` keeps them as writes, a try reads only, a
  widening's question has no `r`, and a proposal without a candidate has none. No agent
  command, agent key or page reaches `r`, within what `:control on` grants (S13), and a
  proposal still carries no label. A labelled `POST` is still checked by its method where
  RA9 checks a call's path arguments, and its path arguments are refused too when they hold
  one of those words of a change or of M86 (spec behaviour 68, decision 46). The labels `r` writes
  are the ones Vimma held for the question, equal to the ids the question named, checked again as the picker's labels are, and the
  gate takes `r` only on a question whose frozen copy lists a candidate among its writes.
  [`a candidate is named with its method and path, apart from the other writes`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`a widening offers no candidate: the picker labels what is kept that way`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`%s is no candidate`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`r writes the candidates to read_ops, and write by the writes left as writes`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`an operation with a reply that was not 2xx says so; one with only 2xx replies does not`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`the question names each search with its method and path, and offers r`](../../packages/vimma-core/test/agent-prompt.test.ts),
  [`no r without a search, on a widening, or for a search that is not a listed write`](../../packages/vimma-core/test/agent-prompt.test.ts),
  [`a path from the site is escaped and cut as an id is`](../../packages/vimma-core/test/agent-prompt.test.ts),
  [`a labelled POST search refuses such words and says to search on the site's pages`](../../packages/vimma-core/test/recorded-request.test.ts),
  [`r_keeps_a_search_sent_by_post_as_a_read_and_a_basket_write_still_asks`](../../tests/browser/browser_vimma_api_record_keep.ts).
- RA20. A recording counts two kinds of script request that leave no shape: one to the site's
  own hosts whose reply is HTML or React Server Components (`text/html`, `text/x-component`),
  and one from the site's page to a host that is not one of the site's own, with a JSON reply
  by its media type. Each must otherwise be a request RA4 would observe: `fetch` or
  `XMLHttpRequest` from a top-level page on the site in an agent container, to `https`. The
  first goes to an own host, so Firefox's observer reads it as it reads every such request
  (RA6): its reply's body is dropped unread and nothing of it is shaped, while the request
  still goes to RA15's filter, which keeps nothing of it but refuses a name it carried with
  another value, as before it was counted. The second is **never**
  observed: Vimma reads its host name and its reply's media type, and **never** a header or a
  body. Its address is read once, in memory, only to tell whether it is a search's (a path
  segment or a query name holding search, query, queries, suggest, suggestions or
  autocomplete, or a query named `q`), and nothing of it is held but that answer for its host.
  Of the second it holds the number for each host, at most 64 hosts by name (a request to a
  host past them, or to one whose name is outside a host name's characters, counts as gone
  elsewhere), and the description keeps three hosts, those a search went to first, then
  those with the most requests, listed by their requests so that the file does not say which
  was a search, and the sum of the rest (decision 55). The address is read only while its
  answer can change the hosts named. A page can only choose
  which of its own hosts are named, as it always could by sending more requests. The stop's notice, the seen list's view in `:api`,
  the head of what `vimma_api_find` returns for the name, the result of `vimma_api_record`'s
  stop and the kept description carry that line; a host's name is untrusted content there,
  held to the characters of a host name (lower-case letters, digits, `-` and `.`), cut at 60
  columns, inside the untrusted-content delimiters in a tool result (M90). The description's
  reader refuses a `notCovered` outside that form, so a hand-edited file cannot put other text
  in the line. A recording still observes, and a call still reaches, only the site's own
  hosts (RA4, RA9; spec behaviours 69 and 70, decisions 47 and 55).
  [`a_stop_says_what_the_recording_did_not_cover`](../../tests/browser/browser_vimma_api_record_uncovered.ts),
  [`an_agents_stop_and_find_say_what_was_not_covered`](../../tests/browser/browser_vimma_api_record_uncovered.ts),
  [`a_page_data_request_still_refuses_a_value_it_sent_otherwise`](../../tests/browser/browser_vimma_api_record_uncovered.ts),
  [`a_search_host_is_named_before_busier_ones`](../../tests/browser/browser_vimma_api_record_uncovered.ts),
  [`names the hosts a search went to before busier ones`](../../packages/vimma-core/test/recorded-uncovered.test.ts),
  [`%s is a search's`](../../packages/vimma-core/test/recorded-uncovered.test.ts),
  [`%s is not`](../../packages/vimma-core/test/recorded-uncovered.test.ts),
  [`a search is asked of an address only while its answer counts, and clear forgets it`](../../packages/vimma-core/test/recorded-uncovered.test.ts),
  [`a host outside a host name's characters is counted, never named`](../../packages/vimma-core/test/recorded-uncovered.test.ts),
  [`past MAX_COUNTED_HOSTS hosts a new one is counted without its name`](../../packages/vimma-core/test/recorded-uncovered.test.ts),
  [`anything outside its form is refused`](../../packages/vimma-core/test/recorded-description.test.ts),
  [`the head of a find says what the recording did not cover, inside the delimiters`](../../packages/vimma-core/test/api-agent.test.ts),
  [`the stop says what the recording did not cover, inside the delimiters`](../../packages/vimma-core/test/agent-results.test.ts).

- RA21. Only you export a recorded description, and the file holds its shapes and nothing else
  (spec [recorded-api-export](../specs/recorded-api-export.md), behaviours 1 to 6 and 15,
  decisions 1, 8, 10 and 15). `:api export <name>` is a command of the command line, which agent
  keys do not have; it asks nothing, because you typed it. No control-socket command of any role
  and no MCP tool names an export or takes an argument that asks for one, and an export is no
  row of `:mcp log` and is told no model. Full control (`:control on`, S13) can type the
  command as it can any key. The export follows these rules:
  - **Its only input is the description.** A kept service's `apis/<name>.recorded.json`, read
    and checked as a call reads it (F11: a link is not followed, a file outside the format is
    refused with the reader's reason), or the seen list of a stopped recording, or the one a
    try of it holds. Never the
    service's file: its `purpose`, `only`, `read_ops`, switches and the values it keeps in
    `[headers]` and `[defaults]` (RA15, RA16) **must not** reach the document. A list that is
    still recording, a published service and a file with errors are refused, and nothing is
    written.
  - **Names and types only.** The description holds no value (RA5, RA6), and the document
    writes its ids, hosts, path templates, query, header and field names, JSON types, statuses
    and the day of the recording by a fixed mapping that infers no format, enum or example. A
    derived value is its header's name and its source's name (a cookie's, or an operation's id
    and a field path), never a value (RA12). A body's media type is written without its
    parameters, which can hold a value of one request (a multipart `boundary`).
  - **What describes your use stays out.** The host of the page a request came from, a kept
    `Accept` or `Content-Type`, a GraphQL operation's name, hash, document and variables, the
    counts of requests seen, excluded and dropped, and what a recording did not cover
    (behaviour 15).
  - **A file of yours, written once.** It goes to Firefox's download folder with mode 0600
    under a new name (` (1)`, ` (2)` …), never replacing a file, and is listed as your own
    download, without the agent mark; Vimma sends it nowhere. No command reads an OpenAPI
    document back as a recorded service: the file returns to Vimma only as a published service,
    whose requests carry no cookie (agent-apis decision 5).
    [`no command of any role or version names an export`](../../packages/vimma-core/test/control-api.test.ts),
    [`no API command takes an argument that asks for an export`](../../packages/vimma-core/test/control-api.test.ts),
    [`no_tool_takes_an_argument_that_asks_for_an_export`](../../tools/vimma-ctl/src/mcp/tool_list.rs),
    [`every string of the document is a fixed word or a string of the description`](../../packages/vimma-core/test/recorded-export.test.ts),
    [`no schema holds a keyword that states a value`](../../packages/vimma-core/test/recorded-export.test.ts),
    [`a media type is written without its parameters, which can hold a value`](../../packages/vimma-core/test/recorded-export.test.ts),
    [`the service's settings and the recording's counts stay out`](../../packages/vimma-core/test/recorded-export.test.ts),
    [`a_recording_exports_its_shapes_and_none_of_its_values`](../../tests/browser/browser_vimma_api_record_export.ts),
    [`a_kept_service_exports_without_its_kept_values_and_refusals_write_nothing`](../../tests/browser/browser_vimma_api_record_export.ts),
    [`a_list_of_graphql_alone_exports_nothing`](../../tests/browser/browser_vimma_api_record_export.ts).
- RA22. A call **must** be refused before anything is sent when its container holds no cookie
  for any of the site's own hosts (M87), unless the service's recording sent none: when no
  request that the recording observed to one of the site's own hosts carried a `Cookie` header,
  also one that left no shape, no container it observed held a cookie for the site when a reply
  ended, and the recording's container held none at its stop, the description says
  `"withoutCookie": true`, and its calls go from a container without a cookie, carrying none
  (spec decision 57). The jar is read as well as the headers because a request a service worker
  answers shows the recorder no `Cookie` header. A recording that sent one, an observation whose
  address cannot be read but that carried one, and a description without the key (every one kept
  before it) need a cookie, and a value of the key other than `true` is refused when the file is
  read. The key adds no reach: a call it lets through carries no cookie, every other check of
  the call is made as before, a write is asked as any write is, and a container that does hold a
  cookie for the site sends it as M87 says. The key is the recording's, written by the recorder
  and replaced by a new recording with the description, whose diff names a change of it either
  way (RA13); no agent tool or argument sets it:
  [`says so when no request to the site's own hosts carried one`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`one cookie on any request to an own host takes it away`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`an observation that cannot be read but carried a cookie takes it away`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`a container that held a cookie for the site takes it away, header or not`](../../packages/vimma-core/test/recorded-shape.test.ts),
  [`is listed when the new recording sent no cookie and the kept one did, and back`](../../packages/vimma-core/test/recorded-diff.test.ts),
  [`any other value is refused`](../../packages/vimma-core/test/recorded-description.test.ts),
  [`needsCookie: every description but one that says withoutCookie`](../../packages/vimma-core/test/recorded-description.test.ts),
  [`a_service_recorded_without_a_cookie_is_called_without_one`](../../tests/browser/browser_vimma_api_record_call.ts),
  [`a_service_recorded_with_a_cookie_still_needs_one`](../../tests/browser/browser_vimma_api_record_call.ts),
  [`a_container_without_a_cookie_sends_nothing`](../../tests/browser/browser_vimma_api_record_call.ts).
- RA23. A parameter may come from the site's own page storage as RA17 derives one from a
  cookie (spec behaviour 71, decision 60): described by an entry's key, the host of the page
  that holds it and a field of its JSON, never by the value, when every one of at least three
  requests carried a value equal to that entry of the page storage of the top-level page that
  sent it. The recorder reads only that page's `localStorage`, an `https` page on one of the
  site's own hosts in the request's agent container, in the page's own process through
  Vimma's actor, and holds only the values that can be a derived value, bounded per page, in
  the parent's memory until the stop, as RA12's compared values are; each entry of a content
  process's reply **must** be checked again in the parent against the rules of a derived value,
  at most 256 per read, and a reply that breaks them gives none. A key is named only when it
  has a name's characters and no part of it, nor any name of its field, reads as data; a
  description reads at most 16 entries of one page. A header is **never** described as coming from page storage. The
  reader **must** refuse a source on a host that is not one of the site's own. At call time,
  under a grant and only for a parameter the agent left out, Vimma reads the entry from a
  top-level page of `https://<host>` (the default port, outside private browsing, not
  partitioned) open in the call's container, the first such tab only, and from no other
  container, frame or origin;
  the value goes only into that call's request to the operation's own host, is checked as
  RA17 checks a fetched value, is withheld from the agent as RA17 says, and is never stored.
  Without such a page nothing is read or sent, and the tool error says to open the site.
  No question is added: the value is the site's own, sent only to the site from the container
  whose sign-in the call already carries, and a write still asks (RA8):
  [`three searches that sent the storage's value describe its key and field`](../../packages/vimma-core/test/recorded-storage.test.ts),
  [`a key that reads as data is never named`](../../packages/vimma-core/test/recorded-storage.test.ts),
  [`a header that sent the storage's value is not derived from it`](../../packages/vimma-core/test/recorded-storage.test.ts),
  [`the value is never kept as a value the site sends every time`](../../packages/vimma-core/test/recorded-storage.test.ts),
  [`a parameter read from the page's storage is derived and not kept as a default`](../../packages/vimma-core/test/recorded-storage.test.ts),
  [`a body field read from the page's storage is derived and not kept as a default`](../../packages/vimma-core/test/recorded-storage.test.ts),
  [`a value echoed by later replies is still not kept when it is derived from storage`](../../packages/vimma-core/test/recorded-storage.test.ts),
  [`the same value is kept where no parameter is described as read from storage`](../../packages/vimma-core/test/recorded-storage.test.ts),
  [`a value many operations send from a page whose storage holds it is still kept`](../../packages/vimma-core/test/recorded-storage.test.ts),
  [`past 8 values of one parameter, request names the ones that matched the page's storage`](../../packages/vimma-core/test/recorded-derive-sources.test.ts),
  [`past 4,096 values in all, or past 32 characters, a value that matched storage is unheld`](../../packages/vimma-core/test/recorded-derive-sources.test.ts),
  [`a header is never derived from page storage`](../../packages/vimma-core/test/recorded-storage.test.ts),
  [`another host's entry of the same key is never read`](../../packages/vimma-core/test/recorded-storage.test.ts),
  [`a description whose storage source is another site's host cannot be called`](../../packages/vimma-core/test/recorded-storage.test.ts),
  [`fetched, the value goes to the operation's own host, and the agent is told none`](../../packages/vimma-core/test/recorded-storage.test.ts),
  [`a_recording_derives_the_session_id_from_page_storage`](../../tests/browser/browser_vimma_api_record_storage.ts),
  [`a_call_reads_the_value_from_the_sites_page_in_its_container`](../../tests/browser/browser_vimma_api_record_storage.ts),
  [`without_the_sites_page_open_nothing_is_sent`](../../tests/browser/browser_vimma_api_record_storage.ts).

- RA24. A stopped recording that was not kept **may** wait in the profile, so that a quit does
  not lose it (spec behaviour 14, decision 67). Its seen list, the shapes of RA5 and the values
  RA15's filter kept, is written to `vimma/api-recordings/<name>.json` in the profile, the
  profile's own so that another profile never shows it, in a file made empty with mode 0600
  before any text is in it and moved into place, in a folder of mode 0700 (a wider folder is
  narrowed), and **never** in `apis/`, where it would read as a service. A recording that saw
  no operation holds no seen list and writes no file (decision 72), and an earlier file of the
  name, which it did not replace, stays as it was
  ([`the_question_the_mark_and_the_stop`](../../tests/browser/browser_vimma_api_record.ts)). It holds nothing a
  kept service's two files do not hold together: no raw traffic (RA6), no value the filter
  refused, and no address, header or body value outside RA15's; the values are the same ones a
  keep would write to `apis/<name>.toml` with the same mode, and still go to no model (RA16).
  The file goes when you forget the recording (`:api remove <name>`, or `d` in `:api`, which
  now ask y/N, since nothing brings it back), when a keep writes the service's files, when a
  new recording of the name replaces it, within an hour after its 7 days (or at the next start
  when Vimma was not running), and when 20 others stopped later. A list read back whose name a service file holds
  by then (a keep whose removal a crash cut short) is a stale copy: it is dropped with its file
  and never compared with the kept description. A file is read back only at the start, and
  only when it holds to the format: a service's name that is its file's name, one of the stop
  reasons, a stop time no later than a day ahead and within 7 days, a description that
  `readDescription` accepts whose site is the file's, and values within RA15's caps and types
  (8 headers, 16 parameters, 4,096 characters each, a header's at most 256), with no control
  or direction character, a header name that is a token the browser does not set, and no name
  that RA15's test 3 refuses, with no other field; anything else, an expired file and a write
  cut short are removed, and a file of another name is left alone. Firefox's "Clear recent
  history" and `privacy.clearOnShutdown` do not remove these files, as they do not remove
  `apis/`; `:api remove` does. An agent under a grant sees the recording in
  `vimma_api_find`'s list of seen lists (gap G4) for as long as it waits, as it did until a
  quit before, and never as a recording it asked for itself (RA14). A file read back gives nothing an agent
  could not already use: a proposal still asks and names each operation, and a keep still
  shows every value before it writes it (RA8, RA16). A stop at quit is written before the
  profile closes. The accepted threat is RA16's: a value the filter does not recognise as a
  credential or a personal id is on disk for up to 7 days, in your profile, without a keep;
  it is shown in `:api`'s view of the recording, and `:api remove` takes it away:
  [`its text reads back as it was written`](../../packages/vimma-core/test/recorded-waiting.test.ts),
  [`an expired one is not read`](../../packages/vimma-core/test/recorded-waiting.test.ts),
  [`anything else that does not hold to the format is refused`](../../packages/vimma-core/test/recorded-waiting.test.ts),
  [`a stray field is refused, so that nothing else is carried in the file`](../../packages/vimma-core/test/recorded-waiting.test.ts),
  [`a_recording_that_was_not_kept_comes_back_after_a_restart`](../../tests/browser/browser_vimma_api_record_waiting.ts),
  [`an_expired_or_unreadable_file_is_removed_at_the_start`](../../tests/browser/browser_vimma_api_record_waiting.ts),
  [`at_most_twenty_wait_and_a_newer_stop_drops_the_oldest`](../../tests/browser/browser_vimma_api_record_waiting.ts),
  [`api_remove_asks_before_it_forgets_a_recording`](../../tests/browser/browser_vimma_api_record_waiting.ts),
  [`a_start_with_the_old_pref_off_keeps_the_waiting_files`](../../tests/browser/browser_vimma_api_record_waiting.ts),
  [`a value the filter would never keep is refused, whatever the file says`](../../packages/vimma-core/test/recorded-waiting.test.ts),
  [`k_writes_the_values_the_question_showed_and_the_description_none`](../../tests/browser/browser_vimma_api_record_keep.ts),
  [`no_value_of_the_traffic_is_kept`](../../tests/browser/browser_vimma_api_record_memory.ts).

**Limits.** These rules do not cover:

- A value inside a short, letter-only path segment, such as a user name in a path, is kept as a
  literal when the recording saw it with one value only (RA5). So is a short letter-only name
  that is data (a map keyed by user names such as `john_doe`), and a bare enum value written
  into a GraphQL document (`user(name: johnsmith)`).
- An export (RA21) carries what a shape can still hold: a user name kept as a literal path
  segment and a map keyed by short letter-only data are names of the document like any other,
  since no rule tells them from names the site's program chose. A file kept in your folder
  shows them to no one; read an exported file before you pass it on.
- Every name in an export (paths, field, header and query names) is text the site chose, and
  pages an agent drove may have chosen it. JSON escaping keeps the file's own structure, but a
  tool that reads the export (a client generator, documentation, another agent) reads those
  names as untrusted text, as Vimma treats page text, and must handle them as such.
- A `GET` that changes state, on a site that misuses the method, runs as a read and is not asked
  each time. That holds for the read Vimma makes for a derived value too (RA12), which may be one
  outside `only`; a write's question names that read by its id, not by its address.
- A derived value whose source is a write you relabelled as a read (`read_ops`) is never fetched:
  each call of the write that needs it is asked, then fails and says to use the pages.
- The word filter of RA7 misses an order or payment operation worded otherwise, or with its words
  run together (`/api/createorder`); matching inside words would leave out `discard` and
  `border`. Such an
  operation still asks as a write (M89), unless its method makes it a read (the limit above) or you relabel it as one; when you answer its question with `m`, up to 50 more of it run without a question.
- A derived value the page changes before sending (encoded, signed, or a part of a longer
  value), one shorter than 8 characters, one in a cookie whose name reads as data by RA5's rule
  (a dot, as in `next-auth.csrf-token`, or more than two digits), or one in a field inside an
  array, is not recognised as derived (RA12): its header stays a name without a source, a call
  sends no value for it, and the site's refusal comes back as any refusal does.
- An action that was never recorded and holds none of RA7's words (`/cart/submit`), one left
  out for the page's payment signal included, can be named by a path argument of an operation
  whose segment was recorded as a parameter (RA9). It then asks as a single write that shows
  its whole address, or runs without a question when the operation is a `POST` you labelled a
  read.
- The words that withhold `m` (M89) are English and never complete: a write that reads as
  harmless may still not be undone, and an action that a site names in a path argument
  holding a digit, or in a value of the body, is not read at all. `write_allowance = false` in the service's file is your
  answer for a site where no write should repeat unseen.
- A standing allowance follows the sign-in of its container, whichever account that is when
  each covered write is sent: Vimma keeps no value by which it could tell one account from
  another (RA5). `shared_sign_in` (M87) follows the agent workspace's container in the same
  way.
- Once you allow a service the agent workspace's sign-in (M87), a page that steers any
  conversation can read through that service's approved reads with that sign-in, under the
  conversation's grant and with no further question; its writes still ask, or run under an
  allowance you gave in that conversation. A conversation's own pages get no sign-in from
  it. `:api set <name> shared_sign_in off` ends it.
- A reply of an approved read may itself hold a credential of the site, such as a session
  token or a key in a field. The agent that reads it then holds it, beyond the approved
  operations, which matters most for a conversation whose own pages lack the sign-in (M87).
  Vimma withholds only a field it knows as a derived value (RA12); which reads you approve
  is the bound. A site's public key that its pages fetch for any visitor stays a read the
  agent may call, such as the search key of a shop's `GET /api/algolia/signed-api-key`,
  because it gives the agent nothing that a signed-out visitor's page does not get.
- A conversation can bring up the sign-in question of M87 by calling a kept service, and
  the notice that names `:api set <name> shared_sign_in on`. Both are Vimma's own text, the
  question is asked once for a service, and the answer and the command are yours.
- `k` on a proposal turns on the writes its question lists (RA8), and so does `r` for the
  writes it leaves unlabelled (RA19). A `k` given without
  reading the list leaves them on, each still asked before it is sent, until
  `:api set <name> write off`.
- A site that changes an operation so that every call of it gets a 4xx never marks an
  operation stale while the agent calls it with its own arguments (RA11): each call returns the
  site's 4xx, within the rates, the loop breaker of five failures in a row and the day's cap,
  until the agent turns to the pages.
- A conversation whose container opened the site without signing in holds a cookie, so its
  call is sent signed out and the sign-in question of M87 is not asked; a 401 or 403 then
  says to sign in, and a notice names the remedy.
- A service recorded without the site's cookie (RA22) is called signed out from every
  container that holds none, also when an operation of it needs a sign-in that the recording
  did not have: a 401 or 403 then says to sign in, a sign-in page marks the operation stale for
  every caller, and the sign-in question of M87 is not asked. A recording gets the key this way
  on a site that sets no cookie, and also when an agent drives it from a container that never
  opened the site or the site's page sends its requests without credentials; the diff of a new
  recording names the change. Recording it again signed in removes the key.
- A page that steers an agent can make it ask for a recording, and a `y` given without reading
  starts one in the agent containers, with the mark showing, until the agent's task or
  connection ends, a cap is reached or you stop it. Such a recording also observes a page of
  the site that you opened by hand in an agent container, and the site's requests of any other
  agent at work on the site meanwhile, shapes only (decision 36); and it replaces a seen list
  of the same name that was not kept, as your own command does.
- Once RA15 and RA16 are built: the filter's lists are English and never complete, so a credential
  or a personal id under a name and a form it does not know is kept, written to the service's file
  and sent back to the site that issued it; Vimma sends it to no other host and to no model. The
  plainest case is a short id without the look of a token under a name the lists do not hold (a
  list's id of ten letters under `listId`, a basket's under `cartid` written without a break): a
  call then sends it from every container that calls the service, which lets the site link them, and
  a kept basket id points every caller's write at the recorded basket. You see such a value in the
  question of the keep, and a line you delete from the file is not sent. A word you typed that every
  request of a recording carried (the one search word of a recording that searched three times for
  it) passes as a constant in the same way when its name is none that RA15 reads as a search's
  words (`w`, `input`). A line you write into `[headers]` or `[defaults]` by
  hand is not held to the filter. A page that a recording observes can plant a kept value by sending
  three requests with it, one under a name of the site's edition (decision 61), and a media type
  with one; the value is shown to you and goes back only to that site. A filter you clicked once
  under such a name (a language of a book shop's listing) is kept the same way, and you see it at
  the keep. A per-visitor id that the page made itself, and a value the page read from a reply it
  read while still streaming, from a redirect's address or from its own document, which the
  recorder does not observe, is no longer refused when a later reply names it back, so it is
  judged by its name and form alone, as a value from the page's own storage is. A document
  version or a translation's language a person picked once is kept as an edition's value. A code under a word the filter's list does not hold (a discount code of a few letters
  that a checkout repeated) is judged by its form alone, and you see it at the keep. A site's reply
  may echo a kept value, which the agent then reads.
- An identity value that a page keeps in its own storage, which no cookie and no reply
  supplies, is read from the site's page as RA23 says only when it is a parameter; one sent
  as a header, or kept in `sessionStorage`, is neither kept nor derived, and such an
  operation fails and the agent uses the pages. A page of the site can make the recorder
  name an entry of its own storage by sending its value in three requests, as it can a
  cookie; the entry's value then goes only to that site's host. Under a grant, a call that leaves a derived parameter out makes
  Vimma's own read before any question of that call, as a read under a grant is made.
- A read of saved cards that the remaining forms of `card` miss can be recorded, and reaches an
  agent only when you approve that operation; an order placed at `/checkout/cart/<word>` with
  none of the other words is recorded as a write that asks, and `m` on its question lets up to
  50 more of it run without a question (RA18, M89). A write that a task needs can be left
  out as telemetry, which only the count shows (RA18).
- Once the rest of RA18 is built: three values of data at one place whose replies differ in a
  name stay literal; and a GraphQL server that changes state on a `GET` runs such an operation
  as a read.
- A `POST` that reads like a search, changes something, and that you kept with `r` runs
  without a question from then on (RA19). The agent chooses the values of its body's fields
  and its path arguments within RA19's checks, as it does for any read.
- The name of another company's host is shown to you and to the agent as the page's script
  wrote it (RA20), so a host label that a page chose, or one that holds an identifier, is
  shown too, held to a host name's characters and cut. A page can also make the line name
  hosts of its choosing, up to three, or push a real search host out of the three with many
  requests to others: the line is a hint for using the pages, never a basis for a call.
- A site may treat any automated use as a breach of its terms, whatever the pace. Vimma says so
  before a recording starts; the risk to the account is yours
  ([11-out-of-scope-and-trust-boundaries.md](11-out-of-scope-and-trust-boundaries.md)).

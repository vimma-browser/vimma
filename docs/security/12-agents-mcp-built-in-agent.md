### The built-in agent (`agent/AgentChat.sys.mts`, `agent/AgentKeys.sys.mts`, `agent/AgentStore.sys.mts`)

Vimma's own agent ([builtin-agent](../specs/builtin-agent.md),
[ADR-023](../adr/023-in-browser-model-client.md)): a model the user picks, local or hosted, runs
tasks the user types in Vimma, through the same agent commands and gate as an MCP agent. The
window opens with `ctrl+b i` or `:agent`; what is in force:

**Reach:** the agent workspace's tabs that its conversation owns, through `runAgentCommand` in
the browser's process, so every rule above holds for it, with no `:mcp on` and no socket. It
has no shell, files or network of its own: the agent workspace and the model's endpoint are its
only ways to send anything. Page text reaches the model inside the untrusted-content delimiters,
a mitigation and not a guarantee (M7), so a page can steer it; a steered model under its
conversation's grant can do what any grant allows (above), within its own tabs and its budget.

**The conversation grant.** A task the user sends from Vimma's own chat window is known to come
from the user, so sending it with `Enter` grants that conversation's connection, with no
question and no timer, until that task ends, however it ends (B18). A checkpoint it asks waits
for the user's answer with no timeout (M74). Between tasks a
conversation holds no grant, so the status bar's `◇ agent granted` means an agent is working. Nothing but Vimma's chrome calls it: the
control socket has no command that sends a task, and page key events never reach chrome. The
steps that cannot be taken back still ask under it. `[mcp] ask` applies to this grant as to an
MCP agent's ([12-agents-mcp](12-agents-mcp.md) M117): in the default mode `"start"` a form with
text or personal details and a new public site run under it, and its steps show no notice; the
user's own hosts, a script's button beside an entered secret, and the refusals ask or refuse as
before. The task's message is its start, so no start question is drawn.

**The model's endpoint.** Requests carry the system text, the tool definitions, the user's
messages and the tool results (page text, element lists, console entries, screenshots for a
model with vision) to the endpoint the user configured, and nowhere else. Only the latest results
are sent whole, in blocks of `[agent] keep_results` (unset: 6 for a hosted provider, 20 for one
on this machine), so between one and two blocks' worth; older ones are sent
shortened to their first line and a note (M50), so earlier page text stops reaching the model
with each request. The conversation kept in memory still holds them whole. A hosted provider's
own terms decide what it keeps. A server on 127.0.0.1 may itself forward to a hosted model;
Vimma sees only the address.

**The tool profile.** With `vimma.feature.agent_tools_core` on, `tools` in a provider's table,
else `[agent] tools`, can give a conversation's tasks the `core` profile
([agent-tools-core](../specs/agent-tools-core.md)): the core tools and `vimma_save` in short
texts and the `core` instructions as the system text, fixed for the task. It sends less to the
endpoint and changes no rule: a call goes through `runAgentCommand` and the gate as in `full`,
and a call to a tool the request did not offer is refused before it runs, as for any tool
(`checkToolCall`). The API sentences join the system text with the API tools, request by
request. Where each rule
the long descriptions carried lives now is in 12-agents-mcp.md, under agent-tools-core.
[`a_provider_with_tools_core_sends_the_core_list`](../../tests/browser/browser_vimma_agent_tools_core.ts),
[`with_the_pref_off_tools_is_not_read`](../../tests/browser/browser_vimma_agent_tools_core.ts)

**Tools added during a `core` task.** The five tools `core` leaves out (`vimma_hover`,
`vimma_press`, `vimma_console`, `vimma_inspect`, `vimma_bookmarklet`) join a task's list, in
their `full` texts, when one of Vimma's own facts says they can apply (agent-tools-core
behaviour 6, `agent-tools-offer.ts`): a click whose result has an empty `changed` list and no
new page, a call whose own `kinds` asked for `hover`, an element list in which the actor gave an
element the kind `widget` or `slider`, the task's last tab on an http(s) address of the user's
own machine or network (a loopback, private, link-local or unique-local address, `localhost`, a
name under a local suffix such as `.local`, `.internal` or `.home.arpa`, or a name with no dot;
`isDevAddress`, agent-tools-core decision 22), or `[bookmarks] bookmarklets = "agent"` at the task's start. No condition reads a page's words: a
widget is known by the kind the actor computed from the element's role, not by its line's text,
and the facts are kept for the built-in agent's own connections only. A page can still cause
some of them (it can hold a listbox, make a click change nothing, or send the task's tab to a
local address by a redirect or a link); that adds a definition and
nothing else, since every call of an added tool is asked, granted, limited and logged as in
`full`, and `vimma_bookmarklet` still refuses unless the user's setting allows it (M63). A tool
once added stays for the task and goes with it. A call to one of the five before it was added is
refused before it runs, in the one refusal form that names `tools = "core"` and `tools =
"full"`, and the tool is added (behaviour 7): the refusal reaches no runner and no question, and
counts toward the repeated-refusal stop as any refusal does.
[`a click that changed nothing adds hover and press`](../../packages/vimma-core/test/agent-tools-offer.test.ts),
[`page words alone add nothing`](../../packages/vimma-core/test/agent-tools-offer.test.ts),
[`a call to a tool not offered is refused in the one form and then offered`](../../packages/vimma-core/test/agent-tools-offer.test.ts),
[`a_listed_widget_that_takes_keys_adds_hover_and_press`](../../tests/browser/browser_vimma_agent_tools_core.ts),
[`a_call_to_a_tool_not_offered_is_refused_and_then_offered`](../../tests/browser/browser_vimma_agent_tools_core.ts)

**API keys.** A key is a login of the origin `chrome://vimma-agent` whose password is the key,
with the endpoint origin it was entered for, encrypted with OSKeyStore. Such a login is listed in `about:logins`, exported with the other
passwords and synced when the user syncs passwords; those copies hold only the ciphertext.
OSKeyStore uses libsecret whenever the library loads. With a desktop keyring answering (GNOME
Keyring, KWallet) its secret lives outside the profile, so a copied profile does not reveal the
key; on a system without libsecret it lives in `key4.db`, protected by the primary password like
saved passwords, and readable by anyone who reads the profile when no primary password is set.
Where libsecret loads but no keyring runs, a key can be neither stored nor read, and setup says
the key could not be stored; it never falls back to another key (stored conversations do,
below). Behind an unlock prompt, a key's store or read waits for it, without the conversations'
30-second limit. Other processes running as the user are out of scope
(§11). The tokens of the services of `apis/` ([agent-apis](../specs/agent-apis.md)) are kept the
same way, as logins of the origin `chrome://vimma-api`, each holding the token and the origin of
the service's `base` it was entered for, and are protected by the same secret in each of these
cases (12-agents-mcp.md M71).

**Stored conversations.** Each conversation is one file in `<profile>/vimma/agent/`, named by a
random UUID, holding the user's messages, each task's final reply, the conversation's title, provider
and model, a summary per task that Vimma writes (outcome, step and token counts, the hosts
the task was asked about), and the task's record lines, also Vimma's: one per checkpoint the
user answered, naming its kind, its host and the answer (`pay on shop.example: yes`), and one
per API write, naming its method, host, path without the query and status; at most 50 a task.
A save is named by its type, not by the name the model gave it; a path can name a resource (an
issue number). The files are encrypted with the same OSKeyStore secret as the keys. OSKeyStore
uses libsecret whenever the library loads, whether or not a keyring answers, so where it fails or
does not answer within 30 seconds a file is encrypted with the key of Firefox's saved passwords in
`key4.db` instead (the secret decoder ring), and the conversation says so in a line; with a
primary password set and not entered, the fallback does not ask for it, and the conversation
stays in memory with a line that says so. Opening the window reads such files, and asks once for
a primary password not yet entered when there are any. Each file marks which key wrote it and is
read with that key, so a keyring away for a session leaves its files for its return; the next save
after the keyring answers stores the conversation with it again. A reopened
conversation's model reads the record lines with the summary, so that it knows what the user
already allowed or refused. The record lists the questions the user answered, not every step:
a form sent under a grant without a question, or under an `a` allowance, has no line. They hold no
page text, tool result, element list, screenshot or step line, and not the text that comes with
the model's tool calls, which most often restates the page. A final reply may still quote what a
page said, an injection included: a reopened or cleared conversation sends it to the model again
as a note of Vimma's that names it an earlier reply which may quote web pages, never as the
model's own words (agent-chat-v2 V33), so a later task reads it as page text; a model that
follows such text anyway can still be steered by it. The hosts are a partial history of the
agent workspace. They are not in Sync, the
session store or `about:logins`. With a desktop keyring a copied profile does not reveal them;
without one, or while it does not answer, they are as safe as saved passwords. A deleted file is
removed, not overwritten. A reopened or cleared conversation sends its provider the stored text
again, and nothing else from before. Setup writes the provider it set up to `config.toml` by
name, kind, endpoint, model and vision; its key stays in login storage. The user can save a conversation or a reply as a
Markdown file in Firefox's download folder (`e`, `E`, `:agent export`; M78): that copy holds
what the store holds, in plain text, readable by the user alone, and stays until the user
deletes it.

- M35. The built-in agent **must** act only through `runAgentCommand`, on one gate connection per
  conversation (`builtin:<n>`, an id no socket connection can have), with the arguments checked
  as a socket request's, so every rule of §12 applies to it; it **must** work with MCP off, and
  `:mcp off` **must not** end its grants.
  [`test_works_with_mcp_off_and_enter_grants_without_a_question`](../../tests/browser/browser_vimma_agent_conversations.ts),
  [`a built-in connection's grant does not cover another conversation`](../../packages/vimma-core/test/agent-gate.test.ts),
  [`:mcp off ends the MCP grants and leaves a conversation's`](../../packages/vimma-core/test/agent-gate.test.ts),
  [`the built-in connection ids are the only ones that say built-in`](../../packages/vimma-core/test/agent-gate.test.ts),
  [`every agent tool has its command, and nothing else does`](../../packages/vimma-core/test/agent-results.test.ts)
- M36. A conversation **must** see and act only on the agent tabs it owns (opened, given, or
  opened from one it owns) and **must** be refused another tab with the error a tab outside the
  agent workspace gets (of those, it closes only the tabs it opened, never one the user gave it,
  M113; its first open reuses the idle tab reopened in its container, M6; a task's end closes
  the tabs that task opened, M115); an MCP agent **must** see and act only on the agent tabs no conversation
  owns. Ownership is kept in memory by tab, so a tab keeps its owner when it is unloaded and when
  its opener closes; its rules are vimma-core's `TabOwners` (`agent/agent-owners.ts`), which
  `ctl/agent-tabs.mts` builds over the tab elements, so the core tests cited here test the code
  the browser runs; after a restart no tab is owned until the user says so (M77). Only the user
  moves a tab between owners: `P` gives a tab no conversation owns, and `:agent release`
  (Behaviour 18 of agent-chat-v2) makes the open conversation's own tab owned by none, never
  another's, and never until that conversation's task has ended (a stopped task's last step
  included). A release **must** move exactly that tab: it stays owned by none when its opener is
  still the conversation's, and the tabs opened from it stay the conversation's. Giving or
  releasing a tab ends the hover of the connection that no longer sees it (M67). A given tab is
  reopened by its address in the conversation's own container, and a released one in the agent
  workspace's own container, each without its history or the logins it had (M80). The
  refusal the user sees for another conversation's tab names that conversation; the model's error
  for it names no one (agent-chat-v2 V10). A released tab loses its conversation's mark (M77).
  [`test_two_conversations_see_only_their_tabs`](../../tests/browser/browser_vimma_agent_conversations.ts),
  [`test_an_unloaded_tab_stays_its_conversations`](../../tests/browser/browser_vimma_agent_conversations.ts),
  [`test_tabs_opened_from_an_owned_tab_stay_owned`](../../tests/browser/browser_vimma_agent_conversations.ts),
  [`test_mcp_agent_sees_only_unowned_tabs`](../../tests/browser/browser_vimma_agent_conversations.ts),
  [`test_release_hands_the_tab_back_to_mcp_agents`](../../tests/browser/browser_vimma_agent_tabs.ts),
  [`test_a_released_tab_opened_from_an_owned_one_stays_released`](../../tests/browser/browser_vimma_agent_tabs.ts),
  [`test_another_conversations_tab_names_its_owner`](../../tests/browser/browser_vimma_agent_tabs.ts),
  [`test_releasing_a_parent_keeps_the_tabs_opened_from_it`](../../tests/browser/browser_vimma_agent_tabs.ts),
  [`test_release_waits_for_a_stopped_tasks_last_step`](../../tests/browser/browser_vimma_agent_tabs.ts),
  [`test_releasing_ends_the_conversations_hover`](../../tests/browser/browser_vimma_agent_tabs.ts),
  [`test_giving_ends_an_mcp_agents_hover`](../../tests/browser/browser_vimma_agent_tabs.ts),
  [`another conversation's tab names its owner`](../../packages/vimma-core/test/agent-chat-tabs.test.ts),
  [`a tab belongs to the conversation that opened it`](../../packages/vimma-core/test/agent-owners.test.ts),
  [`a tab a page opened belongs to its opener's conversation`](../../packages/vimma-core/test/agent-owners.test.ts),
  [`a tab's owner goes with the tab, not its id`](../../packages/vimma-core/test/agent-owners.test.ts),
  [`a released tab belongs to none, and its opener's conversation does not take it back`](../../packages/vimma-core/test/agent-owners.test.ts),
  [`the tabs opened from a released tab stay the conversation's`](../../packages/vimma-core/test/agent-owners.test.ts),
  [`only the conversation that owns a tab releases it`](../../packages/vimma-core/test/agent-owners.test.ts),
  [`a forgotten conversation's tabs belong to none`](../../packages/vimma-core/test/agent-owners.test.ts)
- M77. After a restart a tab **must not** be owned until the user answers `y` to the reopened
  conversation's offer ([agent-chat-v2](../specs/agent-chat-v2.md) Behaviour 20, V12): the
  restored tabs stay owned by none, and, being in the conversation's container, reach no agent
  at all until then (M80). A tab marked before conversations had containers, in the agent
  workspace's own container, is not offered and stays the MCP agents', as M36 has it. An owned tab
  carries only its conversation's stored id, a random string, in the session's custom tab value
  `vimma-agent-conversation` (V11); no page data and nothing about tabs **must** go into the
  conversation's file. The offer **must** be answered once per restart, at an open of the
  conversation, and only for tabs that carry its id, are in the agent workspace of a normal
  window and belong to no conversation; a tab moved out was reopened without the value. Keys
  within a second of the question showing **must not** answer it, so a task being typed as the
  window opens does not. `y` **must** give only the tabs the question counted that still qualify
  at the answer; `n`, `Esc` or a question closed unanswered **must** leave them owned by none and
  remove the value. Deleting the conversation **must** remove the value from every open tab that
  carries it; a closed tab kept for undo keeps it, and so does a tab Firefox duplicates from an
  owned one, which no conversation owns: either is at most offered again after a restart, and
  still needs the `y`. A page, a model or an MCP client cannot write the value: only
  `agent-tabs.mts` sets it, and an extension's session values carry its own prefix. A session
  file edited by another local process can name a conversation's id, which still only leads to
  the question.
  [`test_an_owned_tab_carries_its_conversation_and_y_gives_it_back`](../../tests/browser/browser_vimma_agent_tabs_restart.ts),
  [`test_n_leaves_the_tabs_to_no_one_and_removes_the_marks`](../../tests/browser/browser_vimma_agent_tabs_restart.ts),
  [`test_a_tab_moved_out_of_the_agent_workspace_is_not_offered`](../../tests/browser/browser_vimma_agent_tabs_restart.ts),
  [`test_deleting_the_conversation_removes_the_marks`](../../tests/browser/browser_vimma_agent_tabs_restart.ts),
  [`test_a_released_tab_loses_its_mark`](../../tests/browser/browser_vimma_agent_tabs_restart.ts),
  [`the question names how many tabs`](../../packages/vimma-core/test/agent-owners.test.ts)
- M37. A conversation's grant **must** be made only by the user sending a task without asking
  every step (`Enter`) or by an answer to its question; it **must** have no timer, **must** end
  when the task it was made for ends (done, stopped, at its budget or on an error), on a send
  that asks every step (`ctrl+Enter`), on stopping the conversation, on
  `ctrl+b shift+a`, on `:mcp revoke` and when the conversation is deleted, and **must never**
  cover another conversation. Form submissions that M28 makes ask and the
  downloads that always ask **must** ask under it (M28), and `vimma_show` runs under it only as a
  hand-off that marks the tab and changes no view (M19); a payment step, and a send of a
  form that holds a secret the user entered, is refused and its tab handed to the user, as for
  every agent (M111, M112, M116). A write through a service runs under it as an MCP agent's does
  under its grant, and one that reads as paying is refused, in either mode of `[mcp] ask`
  (M128).
  [`test_ctrl_enter_asks_every_step_and_ends_the_grant`](../../tests/browser/browser_vimma_agent_conversations.ts),
  [`test_grant_ends_with_its_task_and_enter_grants_again`](../../tests/browser/browser_vimma_agent_conversations.ts),
  [`test_a_checkpoint_asks_and_a_show_is_handed_over_under_the_grant`](../../tests/browser/browser_vimma_agent_conversations.ts),
  [`test_enter_grant_covers_cli_steps_and_a_show_is_handed_over`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`a conversation grant has no expiry and ends on stop`](../../packages/vimma-core/test/agent-gate.test.ts),
  [`a conversation grant leaves checkpoints asking`](../../packages/vimma-core/test/agent-gate.test.ts),
  [`:mcp revoke ends a conversation grant as any other`](../../packages/vimma-core/test/agent-gate.test.ts)
- M74. A checkpoint asked on a conversation's connection (`builtin:<n>`, a model's or an agent
  CLI's ticket connection) while its task runs, that is a question its grant does not cover
  (M37), **must** wait without the ask timeout until the user answers it, a stop withdraws it
  (M61, builtin-agent Behaviour 16) or Vimma restarts ([agent-chat-v2](../specs/agent-chat-v2.md)
  V1). A stop **must** withdraw every question of the conversation, a download's too, which asks
  after the step that started it; a question still waiting when the task ends **must** get the
  ask timeout from then. Every other question **must** keep `[mcp] ask_timeout` (M3): an MCP
  client's, whose connection id is a number and so never `builtin:`, checkpoints included; a
  conversation's step questions under `ctrl+Enter`; a harmless form, which its grant runs; a
  token service's read, which asks until `a` covers the service. Untimed questions **must**
  count toward the queue's limits (4 per connection, 16 in all), at most 8 of them at once (one
  more is asked with the timeout), so half the places always free in time for MCP clients, a
  page's downloads and full control; questions with a deadline **must** be asked before them
  (V2). Its yes runs the step only after the checks when it runs (decision 19), however long it
  waited. (Since changed: a payment step is no longer asked but refused (M111), so a later one
  in a `vimma_keys` call stops the call at once.) The time an agent CLI's checkpoint waits **must not** count toward its
  `max_minutes` (V3): its clock stands only while every call it has in flight waits on such a
  checkpoint, a download's question holding none, and starts again at its next command or line
  of output. `agent-ping`, vimma-ctl's keep-alive
  while a call waits, **must not** count as a step. `vimma-ctl mcp` run with a ticket, and the
  CLI with its call limit set to about 23 days, wait as long; the CLI's turn may still end on
  its own, taking the task, and its checkpoint, with it. (Since changed: a conversation whose
  CLI ends a call sooner, Mistral Vibe, has every question end at 50 s, M119.)
  [`a conversation's checkpoint has no time limit`](../../packages/vimma-core/test/agent-gate.test.ts),
  [`an MCP client's questions keep the timeout, checkpoints included`](../../packages/vimma-core/test/agent-gate.test.ts),
  [`a conversation's per-step questions under ctrl+Enter keep the timeout`](../../packages/vimma-core/test/agent-gate.test.ts),
  [`questions with a time limit come first, each kind oldest first`](../../packages/vimma-core/test/agent-gate.test.ts),
  [`an untimed checkpoint still counts towards the queue's limits`](../../packages/vimma-core/test/agent-gate.test.ts),
  [`only while the conversation's task runs: its end gives the rest the timeout`](../../packages/vimma-core/test/agent-gate.test.ts),
  [`at most 8 wait without a time limit in all; more ask with the timeout`](../../packages/vimma-core/test/agent-gate.test.ts),
  [`test_stop_withdraws_a_conversations_download_question`](../../tests/browser/browser_vimma_agent_checkpoint_wait.ts),
  [`test_a_question_left_at_the_tasks_end_gets_the_ask_timeout`](../../tests/browser/browser_vimma_agent_checkpoint_wait.ts),
  [`test_a_later_key_step_that_pays_stops_the_call`](../../tests/browser/browser_vimma_mcp_handoff.ts),
  [`test_a_tickets_keep_alive_is_not_a_step`](../../tests/browser/browser_vimma_agent_cli.ts),
  [`test_a_ticket_counts_its_calls_in_flight`](../../tests/browser/browser_vimma_agent_cli.ts),
  [`the clock stands while every call in flight waits on a checkpoint`](../../packages/vimma-core/test/agent-budget.test.ts),
  [`the time a checkpoint waits is left out of max_minutes`](../../packages/vimma-core/test/agent-budget.test.ts),
  [`is about 23 days, inside what a Node timer holds`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`test_a_conversations_checkpoint_waits_past_the_ask_timeout`](../../tests/browser/browser_vimma_agent_checkpoint_wait.ts),
  [`test_stop_withdraws_the_waiting_checkpoint`](../../tests/browser/browser_vimma_agent_checkpoint_wait.ts),
  [`test_an_mcp_clients_checkpoint_keeps_the_ask_timeout`](../../tests/browser/browser_vimma_agent_checkpoint_wait.ts),
  [`test_a_per_step_question_under_ctrl_enter_keeps_the_ask_timeout`](../../tests/browser/browser_vimma_agent_checkpoint_wait.ts),
  [`test_a_timed_question_is_asked_before_a_waiting_checkpoint`](../../tests/browser/browser_vimma_agent_checkpoint_wait.ts)
- M130. In Vimma's own agent, once a call that named an element by a match (its `match`, or a
  field's) is refused, denied or not run, the calls after it in the same model turn that act on a
  page (`vimma_activate`, `vimma_fill`, `vimma_press`, `vimma_hover`, `vimma_keys`; it has no
  bookmarklet tool) **must not** run: each is answered "Not run: an earlier call of this turn was
  refused." Reads still run, and so does `vimma_open`, which loads a page rather than acting on one.
  A turn written as "fill the search field, then press Search" thus never presses on a field that
  was not filled, and a page that makes a match ambiguous stops the turn's later actions rather than
  letting them act on whatever the page then shows
  ([agent-act-by-match](../specs/agent-act-by-match.md) behaviour 14, decision 10). The rule ends
  with the turn, and a refused call named by a label stops nothing, as before. An MCP agent's
  `vimma_batch` stops at its first failed step (M102).
  [`a refused match stops the turn's later actions and not its reads`](../../packages/vimma-core/test/agent-match-builtin.test.ts),
  [`a refused call named by a label stops nothing`](../../packages/vimma-core/test/agent-match-builtin.test.ts),
  [`the_builtin_agent_reads_an_ambiguous_match_as_a_refusal`](../../tests/browser/browser_vimma_agent_match_builtin.ts),
  [`the_builtin_agent_clicks_by_match`](../../tests/browser/browser_vimma_agent_match_builtin.ts)
  Not covered: calls of an MCP agent's one turn reach Vimma as separate requests, which Vimma
  cannot group into turns, so an MCP agent's own client decides whether its later calls run.
- M38. An `agent-hello` whose client name starts with `built-in` (in any case, with any
  separator or none, after invisible characters or in compatibility forms) **must** be shown
  with ` (mcp)` after it, so no other program passes as the built-in agent in a question, a
  notice or `:mcp log`. A conversation that runs an agent CLI is labelled with the CLI's id
  (`claude-code · Weekly groceries`), so the user knows which program asks, and an MCP client's
  name that starts as such a label does (a CLI's id, then any character but a letter, digit,
  `-` or `_`, under the same folding) **must** get ` (mcp)` too; the CLIs' own names over MCP
  (`claude-code`, `codex-mcp-client`) stay as they are. Invisible characters include the
  default-ignorable ones (variation selectors, fillers), not only format characters.
  Look-alike letters of other scripts are not caught; the name is a label and grants nothing.
  A question, and a notice after it, splits the label into the program and the quoted title
  (`claude-code ("Weekly groceries")`) only for a `builtin:` connection, so an MCP client's
  name, ` (mcp)` included, is always shown whole.
  [`an MCP client's name stays whole, even one shaped as a conversation's`](../../packages/vimma-core/test/agent-prompt.test.ts),
  [`an MCP client's name stays whole in a notice`](../../packages/vimma-core/test/agent-prompt.test.ts),
  [`a client named built-in over MCP is shown with (mcp)`](../../packages/vimma-core/test/agent-gate.test.ts),
  [`a conversation that runs an agent CLI is named after the CLI`](../../packages/vimma-core/test/agent-gate.test.ts),
  [`a client named as a CLI conversation over MCP is shown with (mcp)`](../../packages/vimma-core/test/agent-gate.test.ts),
  [`test_the_label_follows_the_conversations_provider`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_mcp_agent_sees_only_unowned_tabs`](../../tests/browser/browser_vimma_agent_conversations.ts)
- M39. Model requests **must** go only to the configured endpoint, `https://` unless on a
  loopback address, with `credentials: "omit"` and `redirect: "error"`; `[agent] local_only`
  **must** refuse every endpoint off this machine, in config.toml and at each request. Setup's
  probe **must** ask only 127.0.0.1 on the local servers' ports and the configured providers'
  own loopback endpoints, with a timeout of 1 s, and only while the model picker is open. The
  check before a task that a local model is still listed **must** ask only the conversation's
  own loopback endpoint, and never an endpoint off this machine. Setup's look at where a picked
  local model runs **must** ask only Ollama's port on this machine, once, after the pick, with a
  generate request that names the model and carries no prompt, then `/api/ps`.
  [`test_requests_only_to_the_endpoint_without_credentials_or_redirects`](../../tests/browser/browser_vimma_agent_conversations.ts),
  [`posts to the endpoint without credentials or redirects, and parses the reply`](../../packages/vimma-core/test/agent-providers.test.ts),
  [`a refused endpoint makes no request`](../../packages/vimma-core/test/agent-providers.test.ts),
  [`local_only refuses a remote endpoint`](../../packages/vimma-core/test/config-agent.test.ts),
  [`an endpoint off this machine must be https, and carry no user name`](../../packages/vimma-core/test/config-agent.test.ts),
  [`lists the models of the servers that answer, with no cookies and no redirects`](../../packages/vimma-core/test/agent-setup.test.ts),
  [`the probe also asks the configured local endpoints, once each, never a remote one`](../../packages/vimma-core/test/agent-setup.test.ts),
  [`a provider off this machine, or Anthropic's API, gets no request`](../../packages/vimma-core/test/agent-setup.test.ts),
  [`its server lists it, or no longer does`](../../packages/vimma-core/test/agent-setup.test.ts),
  [`loads the model with no prompt, then reads its GPU share and context from ps`](../../packages/vimma-core/test/agent-setup.test.ts),
  [`asks only Ollama on this machine`](../../packages/vimma-core/test/agent-setup.test.ts),
  [`test_probe_only_on_setup_and_only_loopback`](../../tests/browser/browser_vimma_agent_conversations.ts)
- M40. An API key **must** be stored only as a `chrome://vimma-agent` login holding the key and
  the endpoint origin it was entered for, encrypted with OSKeyStore, and **must** be sent only to
  that origin (a provider whose endpoint config.toml changes gets no key), and **must never** be
  in a pref, config.toml (a key field there is a
  config error that does not repeat the value), a file of Vimma's, `:mcp log`, a notice, the
  conversation or an error text (a provider's error is cut at 200 characters with the key
  replaced by `•••`); it goes only into the provider's request header.
  [`test_key_stored_as_a_login_only`](../../tests/browser/browser_vimma_agent_keys.ts),
  [`test_stored_login_holds_only_the_keystore_ciphertext`](../../tests/browser/browser_vimma_agent_keys.ts),
  [`test_key_never_in_log_notice_or_error`](../../tests/browser/browser_vimma_agent_keys.ts),
  [`test_key_deleted`](../../tests/browser/browser_vimma_agent_keys.ts),
  [`test_a_key_goes_only_to_the_endpoint_it_was_stored_for`](../../tests/browser/browser_vimma_agent_keys.ts),
  [`a key field in [agent] is an error, with its line`](../../packages/vimma-core/test/config-agent.test.ts),
  [`the key's value never appears in the error`](../../packages/vimma-core/test/config-agent.test.ts),
  [`a provider error is cut and never contains the key`](../../packages/vimma-core/test/agent-providers.test.ts)
- M41. At most `[agent] max_running` conversations (default 3) **must** run a task at once. A
  task **must** stop at its budget (`max_tokens`, `max_cost`, and `max_steps` when the user
  sets it; it has no default, issue #2672), which nothing the model writes raises (cache reads
  count a tenth, never more than the input reported with them, and a reply that reports no
  input at all is estimated, so that `max_tokens` bounds a task on a server that counts none),
  and after the same call has its arguments refused or is denied three times in a row;
  `ctrl+b shift+a` with no question waiting **must** stop every running task.
  [`test_max_running`](../../tests/browser/browser_vimma_agent_conversations.ts),
  [`test_ctrl_b_shift_a_stops_every_task`](../../tests/browser/browser_vimma_agent_conversations.ts),
  [`a task stops at max_steps`](../../packages/vimma-core/test/agent-budget.test.ts),
  [`with no max_steps the other limits still stop a task`](../../packages/vimma-core/test/agent-budget.test.ts),
  [`an input count of 0, with no cache reads, is estimated`](../../packages/vimma-core/test/agent-providers.test.ts),
  [`an input count of %s is estimated instead`](../../packages/vimma-core/test/agent-providers.test.ts),
  [`an output count of %s is estimated instead`](../../packages/vimma-core/test/agent-providers.test.ts),
  [`a usage count of %s adds nothing`](../../packages/vimma-core/test/agent-budget.test.ts),
  [`cache reads of %s take nothing off the input`](../../packages/vimma-core/test/agent-budget.test.ts),
  [`cache reads count no more than the input they are part of`](../../packages/vimma-core/test/agent-budget.test.ts),
  [`a task ends after the same call is refused three times in a row`](../../packages/vimma-core/test/agent-loop.test.ts),
  [`max_running and keep_days parse within their bounds`](../../packages/vimma-core/test/config-agent.test.ts)

**The chat window** (`ui/agent-chat.mts`; `ui/agent-chat-view.mts`, which builds its box and
draws every value in it as text; `ui/agent-chat-markdown.mts`, which draws an agent's reply from
core's Markdown tree, `agent-markdown.ts`; `ui/agent-chat-nav.mts`, find, the input's history,
`Y` and `gx` on a reply's links, by core's `agent-chat-nav.ts` and `agent-chat-links.ts`;
`ui/agent-chat-key.mts`, the API key entry and its masked field;
`ui/agent-chat-models.mts`, the model picker and setup, which checks a new endpoint with
`checkEndpoint` and asks for its key only through the window, and whose `RESTRICTED` entry in
`tools/layering/layers.ts` lets only `ui/agent-chat.mts` import it; `host/agent-chat-ops.mts`,
`host/agent-ui.mts`):
Vimma's own chrome, a box in the side panel's slot, never a page. It shows the user's messages,
the model's replies, a line per step and the gate's questions of its open conversation, so it
holds text a page may have written (a reply quoting it, a tab's title or a button's words in a
step) with chrome privileges. The rules keep that text inert and keep the model from answering
for the user.

- M42. The chat window **must** set every value as text: no Markdown, HTML, image or link the
  model or a page wrote becomes markup, a request or a link; C0, C1 and bidi control characters
  are removed from the user's and the model's text, and the line and paragraph separators U+2028
  and U+2029 become line feeds, because the window and the notices draw them as nothing, which
  would run the words on either side together (`asLines` of
  `packages/vimma-core/src/text/unsafe-chars.ts`, which the agent CLI's notices share;
  [`test_a_line_separator_in_a_reply_breaks_the_line`](../../tests/browser/browser_vimma_agent_chat.ts)), and the
  model's lines sit indented under the `agent` label, never at the window's edge where Vimma's own lines start. A step's line is built
  from the loop's and the gate's events, never from a tool's result, so no page text a result
  carries reaches the window, and a tool name the model made up is shown on one line, cut.
  A reply's Markdown is drawn (builtin-agent Behaviour 13) only through core's parser, which reads
  it into a tree of plain strings, and the window builds that tree from a fixed set of elements
  (`div`, `span`, `strong`, `em`, `del`, `code`, `pre` and a table's) made with `createElementNS`,
  each given only a class of Vimma's, with every string set as a text node or `textContent`: the
  reply **must never** reach `innerHTML`, `insertAdjacentHTML`, `DOMParser` or any other markup
  parser, nor give an element an attribute but the entry's `data-text`, the text `y` copies, set
  as a value with `setAttribute`. A link is drawn as its text and its URL, never as an
  `<a>`, and an image as its description and URL, never as an `<img>`, so a `javascript:` URL is
  characters and an image that would carry what the model read to its host is never fetched.
  A link is followed only by `gx` on the selected reply (agent-chat-v2 Behaviour 33, V19): the
  whole URL, as the URL parser writes it (a host in other scripts as punycode), is shown on the
  prompt line and opens only after the user's `y`; only an absolute `http` or `https` URL without
  a user name or password opens, checked in core and again in `host/agent-chat-ops.mts` where it
  opens; it opens as the conversation's tab in the agent workspace's container, loaded with a
  null principal as an agent's `vimma_open` is, never in the user's own workspaces, so a link a
  page talked the model into writing reaches no cookie of the user's and nothing the agent could
  not already open; like `vimma_open`, that includes `localhost` and addresses on the local
  network, after the user's `y` to the whole URL. A `javascript:`, `data:`, `file:`, `about:` or
  `chrome:` link, a relative one and one over 2,048 characters (`MAX_LINK_CHARS`, so the question
  stays a few lines) are refused with a notice. The hint labels over several links are elements
  of Vimma's with fixed text, added beside the drawn links. The parse is bounded against a reply a page wrote: quotes and emphasis nest at most four deep, a
  list's depth is clamped, a table keeps 24 columns and 200 rows, a reply draws at most 5,000
  table cells in all, and the parse runs in linear time, every search for a closing mark and
  every pattern included, without garbage for each mark that stays text; each reply is parsed
  and built once and copied on later redraws.
  URLs, code spans and table cells are bidi-isolated, so right-to-left letters in them cannot
  reorder the characters the window puts around them. An agent CLI's own tool step shows the tool and one argument cut to 60
  characters, and its whole input only on `Enter`, as indented JSON, plain and cut.
  [`test_reply_rendered_as_text`](../../tests/browser/browser_vimma_agent_chat.ts),
  [`test_reply_markdown_drawn_from_text_and_fixed_elements`](../../tests/browser/browser_vimma_agent_chat.ts),
  [`HTML stays the characters it was written as`](../../packages/vimma-core/test/agent-markdown.test.ts),
  [`a link keeps its URL as text, a javascript: one included; an image is never one`](../../packages/vimma-core/test/agent-markdown.test.ts),
  [`a huge table keeps MAX_ROWS rows and MAX_COLUMNS columns and says what it left out`](../../packages/vimma-core/test/agent-markdown.test.ts),
  [`a list indented a thousand levels deep is drawn at most MAX_LIST_DEPTH deep`](../../packages/vimma-core/test/agent-markdown.test.ts),
  [`quotes and emphasis nested past MAX_DEPTH are read as text, without deep recursion`](../../packages/vimma-core/test/agent-markdown.test.ts),
  [`unmatched marks parse in linear time, up to 3,200,000 characters`](../../packages/vimma-core/test/agent-markdown.test.ts),
  [`marks closed only at the reply's end, and a heading's trailing spaces, parse in linear time`](../../packages/vimma-core/test/agent-markdown.test.ts),
  [`a reply of marks that stay text parses without garbage per mark`](../../packages/vimma-core/test/agent-markdown.test.ts),
  [`a reply of many full tables draws at most MAX_CELLS cells; the rest stays text`](../../packages/vimma-core/test/agent-markdown.test.ts),
  [`test_gx_opens_a_replys_link_as_the_conversations_agent_tab`](../../tests/browser/browser_vimma_agent_chat.ts),
  [`test_gx_never_opens_a_javascript_or_relative_link`](../../tests/browser/browser_vimma_agent_chat.ts),
  [`%s does not open`](../../packages/vimma-core/test/agent-chat-links.test.ts),
  [`a URL longer than MAX_LINK_CHARS is refused, so the question it would need fits`](../../packages/vimma-core/test/agent-chat-links.test.ts),
  [`user name and password in a URL are refused, so none is sent unseen`](../../packages/vimma-core/test/agent-chat-links.test.ts),
  [`a host in other scripts is shown as its punycode, as the address bar would`](../../packages/vimma-core/test/agent-chat-links.test.ts),
  [`an own-tool line names one argument, cut, and its whole input is its detail`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`bidi overrides and control characters go; line breaks and tabs stay`](../../packages/vimma-core/test/agent-chat.test.ts),
  [`every bidi control goes, the Arabic letter mark among them`](../../packages/vimma-core/test/agent-chat.test.ts),
  [`a line or paragraph separator is a line break, which the window draws (#2399)`](../../packages/vimma-core/test/agent-chat.test.ts),
  [`%j as lines is %j`](../../packages/vimma-core/test/unsafe-chars.test.ts),
  [`leaves no code point of UNSAFE_IN_LINES and no separator, every one alone or doubled`](../../packages/vimma-core/test/unsafe-chars.test.ts),
  [`a reply line starting with a question glyph is indented under the agent label`](../../packages/vimma-core/test/agent-chat.test.ts),
  [`a step the gate says nothing of shows the loop's own name for it`](../../packages/vimma-core/test/agent-chat.test.ts),
  [`a tool name the model made up stays on one line, cut short`](../../packages/vimma-core/test/agent-chat.test.ts)
- M43. A question of the open conversation **must** show only in the window's prompt slot, an
  element outside the transcript that only `host/agent-ui.mts` fills from `AgentGate`, and in
  one place at a time (the question line when the window is closed or open on another
  conversation). The slot **must** take keys only while focus is in the window and only once
  armed (`security.dialog_enable_delay`, M4), arming again whenever focus comes into the window
  from outside it; while it shows, the input **must** be read-only and
  `Enter` **must not** send; nothing typed in the input and nothing the model writes **must**
  answer a question, make a grant or fill the slot. `Esc` in the slot **must** refuse the
  question, never grant it, and leaves the input for the transcript, so that the key typed next
  is a window key rather than text for the model.
  [`test_question_in_the_prompt_slot_and_never_answered_by_the_input`](../../tests/browser/browser_vimma_agent_chat.ts),
  [`test_question_on_the_question_line_when_closed`](../../tests/browser/browser_vimma_agent_chat.ts),
  [`test_slot_arms_again_when_focus_comes_back_into_the_window`](../../tests/browser/browser_vimma_agent_chat.ts),
  [`test_shift_enter_adds_a_line_and_ctrl_enter_asks`](../../tests/browser/browser_vimma_agent_chat.ts),
  [`test_esc_on_a_question_leaves_the_input_so_n_starts_anew`](../../tests/browser/browser_vimma_agent_chat.ts)
- M44. Giving a tab to a conversation (`P`, `:agent give`) **must** move a tab of another
  workspace to the agent workspace only after a `y`, reopened there with the agent workspace's
  container and without its history, and only if that tab is still selected and the agent
  workspace unchanged at the answer; a tab another conversation owns **must not** be given.
  Opening the window from a workspace **must not** let the agent read that workspace's tabs
  where they are: only a tab moved to the agent workspace reaches it.
  [`test_give_moves_the_tab_after_y_and_makes_it_the_conversations`](../../tests/browser/browser_vimma_agent_chat.ts),
  [`test_opened_from_another_workspace_reads_none_of_its_tabs`](../../tests/browser/browser_vimma_agent_chat.ts)
- M45. Before a conversation's first task to an endpoint off this machine (and again after its
  provider changes), the window **must** say where page text, field values, screenshots and the
  user's messages go and send nothing without a `y` to that endpoint; `AgentChat.send` itself
  **must** refuse a task the notice was not answered for. A message whose provider's key is
  still being read when the user leaves the transcript **must not** be sent, nor its notice
  asked: it stays in the input, and a notice says so. A second Enter while that key is read
  **must not** send the message again (nor as steering into the task the first one starts): it
  stays in the input, and a notice says so. A message edited while its key is read **must
  not** be sent, neither the text of the first Enter nor the edit: the edit stays in the input,
  and a notice says so. Text in the input belongs to the conversation it
  was typed in: switching conversations keeps each one's input apart, and a message that was
  not sent or was refused goes back to its own conversation's input, never to the one shown
  after a switch, so Enter sends nothing to a provider it was not written for; a notice names
  the conversation that keeps it. Text put back goes before what the user typed since, never
  over it, and the notice says where it is. A conversation deleted while its message waits
  takes the message with it, and `:agent forget all` leaves no text for the next conversation.
  [`test_external_provider_notice_before_first_task`](../../tests/browser/browser_vimma_agent_chat.ts),
  [`test_a_send_waiting_for_its_key_hint_is_sent_only_if_the_user_stayed`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_second_enter_while_a_send_reads_its_key_sends_nothing_twice`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_message_kept_unsent_stays_with_its_own_conversation`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_refused_send_keeps_both_its_message_and_what_was_typed_since`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_message_edited_while_its_key_is_read_is_not_sent`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_conversation_deleted_while_its_key_is_read_takes_its_message`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_forget_all_leaves_no_text_for_the_next_conversation`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`the notice before the first task names the host and, when known, who runs it`](../../packages/vimma-core/test/agent-chat.test.ts)
- M46. A hosted provider's key **must** be typed only into the window's password field
  (`ui/agent-chat-key.mts` builds it and stores, clears and deletes the key; its `RESTRICTED`
  entry in `tools/layering/layers.ts` lets only `ui/agent-chat.mts` and `ui/agent-chat-view.mts`
  import it), which hands it to `AgentKeys` (M40) and is emptied at once; the key **must not** be drawn in the
  window, the transcript, the status bar or a notice (which may show its last four characters),
  nor kept in a pref or the conversation, and an error storing it **must not** be shown with its
  text, nor recorded in Vimma's key log or its debug output. The field **must not** reveal the
  key: it has no reveal button, cancels every reveal a user can ask for (`MozWillToggleReveal`), opens no context
  menu, and gives up nothing to copy, cut or drag; it never holds a stored key, so changing a
  key means entering it again. Any way out of the field (Esc, closing the window or the
  browser window, another view or conversation, another provider's key field) empties it and
  forgets which provider it was for, leaving nothing to bring back with an undo. A model pick,
  a send, a send's refusal or a key's store that answers after the user left the list or the
  field it came from (a key hint can wait on the keyring, a local model's preparation for a
  minute; a prompt line a picker row opens, and focus moving out of the window to a page, the
  address bar or anywhere else, count as leaving; the browser window losing OS focus, as to a
  keyring prompt, does not) **must not** switch the view or move focus, so it never opens the
  key field or the picker over another view nor takes focus from the field, prompt or page the
  user is typing in: the pick is not used, the message is not sent (or, refused, stays in the
  input), each with a notice, and the stored key changes no conversation's model, which its
  notice says, with how to use the key (unless the key was asked for the shown conversation's
  own model) and never the key's text; of two picks, the later is used. A key stored after focus left the window leaves the transcript shown, unfocused,
  instead of an empty key field for no provider. Opening the window the first time, which
  waits for the stored conversations to be decrypted, **must not** take focus from a user who
  moved meanwhile to another field of the window's chrome (the address bar, the command line)
  or to another tab: it opens without focus, and what was to follow is not done, with a notice
  (`:agent give`'s question is not asked; `:agent forget all`'s y/N is not asked, so a typed y
  deletes nothing). A move between two fields of the same page, or inside one shadow host, is
  not seen by this check, as the chrome document's focused element stays the same. A second key entered while one is being stored is
  not stored, and a notice without its text says so. A provider that needs a key and has none
  for its endpoint **must** be asked for it, and `AgentChat.send` **must** refuse it, before any
  request is sent; an endpoint **must not** carry a query or a fragment; `x` in the picker
  deletes a key after a `y`. The window reaches the keys only through what the host hands it
  from `host/host-services.mts`: `AgentKeys` narrowed to `hint`, `set` and `delete`, never the
  call that returns a key, passed straight through so that the registry holds no key, and
  provided once by `vimma.js` and never replaced (D4 says what the caller check is worth). Asked
  for before it is provided, no key is known, stored or deleted. `vimma.js` hands it over as a
  loader from `agent/host-loaders.mts`, which the registry calls on first use, so that
  `AgentKeys` is not loaded before the window's first paint (startup-lazy-modules decision 5); a
  loader too is provided once, and if `AgentKeys` fails to load, or loads without the three,
  the registry serves the unprovided keys: none is known, stored or deleted.
  [`test_hosted_openai_compatible_provider_set_up_in_the_window`](../../tests/browser/browser_vimma_agent_chat.ts),
  [`test_the_picker_shows_a_keys_end_and_x_deletes_it_after_y`](../../tests/browser/browser_vimma_agent_host.ts),
  [`test_the_keys_service_is_agentkeys_without_a_way_to_read_a_key`](../../tests/browser/browser_vimma_host_services.ts),
  [`test_code_named_vimma_js_cannot_replace_the_chat_windows_services`](../../tests/browser/browser_vimma_host_services.ts),
  [`test_before_it_is_provided_each_service_does_the_least`](../../tests/browser/browser_vimma_host_services.ts),
  [`test_a_loaded_service_is_imported_on_first_use_not_when_provided`](../../tests/browser/browser_vimma_host_services.ts),
  [`test_a_service_that_fails_to_load_does_the_least`](../../tests/browser/browser_vimma_host_services.ts),
  [`test_each_loader_is_provided_once`](../../tests/browser/browser_vimma_host_services.ts),
  [`test_hosted_anthropic_provider_asks_for_its_key_before_the_task`](../../tests/browser/browser_vimma_agent_chat.ts),
  [`test_a_key_typed_and_left_is_dropped_and_no_task_goes_keyless`](../../tests/browser/browser_vimma_agent_chat.ts),
  [`test_an_entered_key_is_never_shown_again_nor_copied_out`](../../tests/browser/browser_vimma_agent_chat.ts),
  [`test_every_way_out_of_the_key_field_empties_it`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_pick_left_while_its_model_is_prepared_leaves_the_key_field_alone`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_pick_whose_window_closed_while_it_was_prepared_is_not_used`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_the_later_of_two_picks_wins_whichever_is_ready_first`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_pick_left_before_its_key_hint_opens_no_key_field`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_key_stored_after_the_field_was_left_switches_nothing`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_key_deleted_as_the_picker_opens_again_is_shown_gone`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_refused_send_opens_the_picker_only_if_the_user_stayed`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_prompt_opened_from_the_picker_ends_a_pick_still_waiting`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_second_key_entered_while_one_is_stored_is_said_dropped`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_send_whose_key_hint_fails_asks_for_the_key_only_if_the_user_stayed`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_failed_preparation_replaced_by_a_later_pick_says_nothing`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_pick_on_a_list_reloaded_after_a_key_deletion_says_so`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_pick_answering_after_focus_left_the_window_takes_no_focus`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_pick_whose_browser_window_lost_os_focus_is_still_used`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_send_or_refusal_answering_after_focus_left_moves_nothing`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_key_stored_after_focus_left_the_window_takes_no_focus`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_key_stored_after_the_field_was_left_says_the_model_is_unchanged`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_opening_on_first_use_takes_focus_only_from_a_user_who_stayed`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_agent_give_on_first_use_gives_nothing_after_focus_moved`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_forget_all_on_first_use_asks_only_a_user_who_stayed`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_key_asked_by_a_send_says_nothing_of_an_unchanged_model`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`test_a_refused_add_provider_leaves_a_waiting_pick_alone`](../../tests/browser/browser_vimma_agent_picker_race.ts),
  [`an endpoint with a query or a fragment is refused`](../../packages/vimma-core/test/agent-providers.test.ts)
- M47. A stored conversation **must** hold only the user's messages, each task's final reply,
  Vimma's own task summaries and record lines (with its title, provider, model and times), never
  a tool result, page text, an element list, a screenshot, a step line or an API key, and
  **must** be written
  only encrypted, as a 0600 file in a 0700 folder: with OSKeyStore, or, when OSKeyStore fails or
  does not answer within 30 seconds, with the saved passwords' key (the secret decoder ring), a
  fallback that **must not** ask for a primary password; a record neither can encrypt stays in
  memory and nothing is written. That fallback may rewrite a file the keyring wrote, so while the
  keyring does not answer that conversation is protected only as saved passwords are. Where
  libsecret is missing, OSKeyStore itself keeps its key in `key4.db` and may ask for a primary
  password not yet entered, as it did before the fallback existed. A conversation not stored with
  OSKeyStore **must** say so in a line, once until that changes, again when it is read back after
  a restart, and once more when it is stored with the keyring again; a file **must** be read
  with the key that wrote it, and one that cannot be read **must** be left as it is, with
  OSKeyStore asked once per read when it cannot reach the keyring at all and the saved
  passwords' files decrypted in one call (so opening the window asks for a primary password not
  yet entered at most once, when such files exist); the folder is set to 0700 at every save, and a
  record over 400,000 bytes keeps its newest entries, so OSKeyStore can decrypt it. A quit
  **must** wait for the saves under way, those a task that ends meanwhile starts included, with
  the same keys and nothing in clear: a blocker of `AsyncShutdown.appShutdownConfirmed`
  (quit-application), because from profile-change-teardown the login manager has let go of its
  storage and the saved passwords' key no longer encrypts. At a quit every save waits for the
  keyring until one deadline 20 seconds after the quit began, then uses the saved passwords'
  key, and the quit waits at most 40 seconds in all, under AsyncShutdown's 60-second crash; a
  save still under way then is lost, as before this rule, and the error console says so. A record
  read back **must** be checked
  (version, a UUID id, known entry kinds, a provider of a known kind with an http or https
  endpoint) and fields it does not know dropped. A reopened conversation, and one whose context
  is cleared, **must** send the model only those entries, with no grant until a task is sent,
  and each stored reply as a note of Vimma's, never as the model's own message. An agent CLI's
  task text **must** label each stored reply and summary `Vimma:`, never `User:`, and an
  entry's text **must** lose the line that opens the user's new message and have its later
  lines indented, so that a reply quoting a page can neither pose as that message nor start a
  turn of its own.
  [`test_stored_file_is_encrypted_and_holds_no_tool_output`](../../tests/browser/browser_vimma_agent_store.ts),
  [`test_nothing_written_in_clear_when_it_cannot_be_encrypted`](../../tests/browser/browser_vimma_agent_store.ts),
  [`test_without_a_keyring_it_is_stored_with_the_saved_passwords_key`](../../tests/browser/browser_vimma_agent_store_keyring.ts),
  [`test_a_keyring_that_answers_late_is_not_waited_for`](../../tests/browser/browser_vimma_agent_store_keyring.ts),
  [`test_a_keyring_file_waits_for_its_keyring`](../../tests/browser/browser_vimma_agent_store_keyring.ts),
  [`test_reopened_conversation_starts_with_a_clean_context`](../../tests/browser/browser_vimma_agent_store.ts),
  [`test_clear_context`](../../tests/browser/browser_vimma_agent_store.ts),
  [`a reopened conversation sends messages, replies and summaries, each reply as a note`](../../packages/vimma-core/test/agent-store.test.ts),
  [`a stored conversation's replies and summaries are labelled as Vimma's notes`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`a stored reply cannot stand in for the user's message or a turn`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`test_only_the_final_reply_is_stored_and_temp_files_go`](../../tests/browser/browser_vimma_agent_store.ts),
  [`test_a_quit_waits_for_the_save_under_way`](../../tests/browser/browser_vimma_agent_chat_shutdown.ts),
  [`test_a_keyring_that_never_answers_holds_the_quit_only_until_its_deadline`](../../tests/browser/browser_vimma_agent_chat_shutdown.ts),
  [`a long conversation keeps its newest entries within MAX_RECORD_BYTES`](../../packages/vimma-core/test/agent-store.test.ts),
  [`a single entry over MAX_RECORD_BYTES is cut`](../../packages/vimma-core/test/agent-store.test.ts),
  [`a stored conversation holds messages, replies and summaries, never tool output`](../../packages/vimma-core/test/agent-store.test.ts),
  [`the provider keeps its prices and never a key`](../../packages/vimma-core/test/agent-store.test.ts),
  [`refuses another version, a bad provider or an unknown entry`](../../packages/vimma-core/test/agent-store.test.ts),
  [`a task summary names outcome, counts and hosts, and no page text`](../../packages/vimma-core/test/agent-store.test.ts),
  [`http and https hosts only, once each, in order`](../../packages/vimma-core/test/agent-store.test.ts)
- M79. A task's record line (agent-chat-v2 Behaviours 21-23) **must** be written by Vimma from
  the gate's event alone: for a checkpoint answered (paying, sending a form, a save, a proposal
  for `apis/`, an API write answered no) or a download answered, its kind, a host only when
  it has a host's shape (a save: its type), and `yes` or `no`; for an API write, its method,
  its host and its path cut at 200 characters, every character but letters, digits and
  `._~%/-` percent-encoded, without the query, the fragment or a user name, and its status. An
  API write's line **must** be made only for a write the conversation's own connection was
  allowed, when its call ends, from the request as asked and sent and the reply's status alone,
  carried to the conversation by the gate's `wrote` event, which only a built-in connection's
  write makes: the status, or `no reply` when the request reached the network and no reply came
  (a timeout, a network error such as a refused connection, a reply too large to read). A write
  that never reached the network (the entry changed, no token, the service's pause, an address
  check that refused its name, Firefox's refusal of a local address before the request was
  written, a port Firefox refuses) **must not** make one, so the record never says a service may
  have been written to when it was not; one that did **must** make one, also with a status
  outside HTTP's range (Firefox reads 000 to 999) or a host a line cannot show
  (`PUT to a host not shown → 201`). The line goes to the task that asked the write, also when
  that task was stopped and the next one began before the call ended, while the stopped task
  has not ended; once it has, the line joins the record of the last task that ended, as a
  download answered late does. A stopped task's lines stay in the file while it finishes. A
  write's line is stored when its call ends, so a crash while it is out leaves none. It
  **must not** hold page text, the page's total, a button's text, a field's name or value, a
  download's or a save's name, a request body or text the model wrote. The writes a standing
  allowance covered in a running task **must** be one line for that allowance, rewritten with
  their count and statuses as each ends
  (`POST shop.example/api/basket/lines: 43 writes under m, all → 200`; the operation's path
  template from the host, a published service's base path first, cut at 80 characters between
  characters, every character but letters, digits, `._~%/{}-` percent-encoded as its UTF-8
  bytes; a host Vimma does not show is said as `POST to a host not shown`), so that they never
  push a checkpoint's line out of the 50 (agent-chat-v2 V32). A task keeps at most 50 lines,
  then `and N more`; a line is stored when the user answers, so it survives a crash,
  goes to the task the question was asked in even when answered after it ended, and a reopened
  conversation shows it under the task's summary and sends it to the model in the summary's
  note.
  [`a checkpoint answered names its kind, its host and the answer, never the page`](../../packages/vimma-core/test/agent-store.test.ts),
  [`a host that is not one is left out rather than quoted`](../../packages/vimma-core/test/agent-store.test.ts),
  [`an API write names its method, host, path and status, never the query or the body`](../../packages/vimma-core/test/agent-store.test.ts),
  [`an API write's path cannot close Vimma's note or carry spaces`](../../packages/vimma-core/test/agent-store.test.ts),
  [`a line answered after its task ended joins that task's record, within the cap`](../../packages/vimma-core/test/agent-store.test.ts),
  [`at most 50 lines a task, then one that counts the rest`](../../packages/vimma-core/test/agent-store.test.ts),
  [`the covered writes of one allowance are one line with their count and statuses`](../../packages/vimma-core/test/agent-store.test.ts),
  [`a payment after 60 covered writes is kept in the task's 50 lines`](../../packages/vimma-core/test/agent-store.test.ts),
  [`test_covered_writes_are_one_line_and_leave_room_for_a_checkpoint`](../../tests/browser/browser_vimma_agent_store.ts),
  [`test_a_checkpoint_answered_is_recorded_and_shown_when_reopened`](../../tests/browser/browser_vimma_agent_store.ts),
  [`test_a_record_is_written_when_answered_and_kept_after_a_quit`](../../tests/browser/browser_vimma_agent_store.ts),
  [`a reply's status, also a redirect's and one whose body the result refused`](../../packages/vimma-core/test/api-agent.test.ts),
  [`no status when the write went out but no reply came`](../../packages/vimma-core/test/api-agent.test.ts),
  [`test_an_api_write_is_recorded_with_its_status_and_shown_when_reopened`](../../tests/browser/browser_vimma_agent_store.ts),
  [`not sent unless ApiHost.call says so, whatever the network's kind`](../../packages/vimma-core/test/api-agent.test.ts),
  [`a write that went out is a line whatever status Firefox read and whatever its host`](../../packages/vimma-core/test/agent-store.test.ts),
  [`test_a_write_out_when_its_task_stops_joins_that_tasks_record`](../../tests/browser/browser_vimma_agent_store.ts),
  [`test_a_write_refused_before_it_is_sent_leaves_no_line`](../../tests/browser/browser_vimma_agent_store.ts)
- M48. `d` in the conversation list (after a `y`) **must** remove that conversation's file;
  `:agent forget all` (after a `y` naming the count) **must** stop running tasks and remove every
  file of the store, those it cannot read and a save's temporary files included; `[agent] keep_days` **must** remove the files
  not written for that many days, at start, when it changes and once a day, from the files' times
  alone, so it never needs the keyring. A deleted conversation's task that ends afterwards
  **must not** write its file again. The store **must not** be read or decrypted before the
  window first opens, so a user who never opens it is never asked to unlock the keyring.
  [`test_a_new_window_reads_no_stored_conversation`](../../tests/browser/browser_vimma_agent_store.ts),
  [`test_delete_and_forget_all_remove_files`](../../tests/browser/browser_vimma_agent_store.ts),
  [`test_a_deleted_conversations_task_writes_nothing_after`](../../tests/browser/browser_vimma_agent_store.ts),
  [`test_keep_days`](../../tests/browser/browser_vimma_agent_store.ts),
  [`only with keep_days, and only when unused for longer`](../../packages/vimma-core/test/agent-store.test.ts)
- M78. Saving a conversation or a reply to a file ([agent-export](../specs/agent-export.md)
  Delivery 1) **must** start only from the user's `e` or `E` in the chat window or
  `:agent export [reply]` on the command line; no agent command or tool reaches it. It **must**
  write only the entries the store's record holds of that conversation (M47, cut to its newest
  entries as the record is), without a task still running, with control and bidi characters
  removed, and with a `\` before a line of the user's or the model's text that would read as
  the file's own `## You` or `## Agent` heading or as Vimma's task summary, so a steered reply
  cannot pose as a message of the user's. The file **must** be a new one in Firefox's download folder,
  created 0600 before any text is written and never replacing a file, a link included; a write
  that fails **must** remove the file it created. It **must** ask nothing and add no `:mcp log`
  row, and the file **must** be listed as the user's own download, without the agent mark, in
  history too, so a restart keeps it in the list. That history entry (the file's address, its
  name as the title, which holds the conversation's title) stays until history is cleared or `d`
  removes it, as a page's download does: deleting the conversation does not remove it. A
  reply is written as the model's Markdown: a viewer that loads remote images may fetch an
  image address a reply holds when the user opens the file, as it would for any Markdown file.
  [`test_E_and_e_save_markdown_files_listed_as_the_users_own`](../../tests/browser/browser_vimma_agent_export.ts),
  [`test_an_export_stays_listed_after_a_restart`](../../tests/browser/browser_vimma_agent_export.ts),
  [`test_commands_and_nothing_to_export`](../../tests/browser/browser_vimma_agent_export.ts),
  [`a running task is left out; one left unfinished by a crash is kept`](../../packages/vimma-core/test/agent-export.test.ts),
  [`control and bidi characters are removed; line breaks and tabs stay`](../../packages/vimma-core/test/agent-export.test.ts),
  [`a name never leaves the folder`](../../packages/vimma-core/test/agent-export.test.ts),
  [`a reply's line that reads as a heading of the file or a summary is escaped`](../../packages/vimma-core/test/agent-export.test.ts),
  [`test_a_failed_write_says_so_and_leaves_no_file`](../../tests/browser/browser_vimma_agent_export.ts)
- M80. Each conversation of the built-in agent **must** have a container of its own inside the
  agent workspace ([agent-chat-v2](../specs/agent-chat-v2.md) Behaviours 36-41, V22-V28), made
  with its first tab, a link it is given or its first API call, and named
  `vimma agent <stored id>` after the conversation's random id. A conversation's commands
  **must** see and act only on the tabs it owns in its own container, and an MCP connection only
  on the tabs of the agent workspace's own container that no conversation owns (M2, M36), so a
  tab of a conversation's container that no one owns (after a restart, until the user's `y`,
  M77) is no agent's. No cookie **must** be copied into a conversation's container, and a tab
  that changes hands **must** be reopened by its address in the container it moves to (`P` the
  conversation's, `:agent release` the agent workspace's own), so no login goes with it. Every
  check that keeps agent pages apart (M6's background opens, M10's permissions and sandbox,
  M11's downloads, M24's outside opens, pop-ups, the console, and M69's requests, which a
  conversation makes in its own container) **must** count a conversation's container as the
  agent workspace's. One exception to "its own container" is the user's to make, for one
  recorded service at a time: a conversation's call of a service whose file says
  `shared_sign_in = true` is made in the agent workspace's own container; it copies no
  cookie and gives no page of the conversation that sign-in (M87). Deleting a conversation (`d`,
  `:agent forget all`, `[agent] keep_days`)
  **must** remove its file, then close its container's tabs and delete the container through
  `ContextualIdentityService.remove`, which deletes its cookies, storage and cache. At startup
  a container named for a conversation that has no file, as after a crash between the two
  deletions, **must** be deleted, unless the conversation is in memory (once the first window
  has started up and the main thread is idle, and no quit has begun, `vimma.js` loads
  `AgentChat` whether or not the agent is used, startup-lazy-modules decision 5; `keep_days`
  runs then too; if `AgentChat` fails to load, neither runs that session and the error console
  says so); the files are judged by their names alone, so a keyring that cannot be read never
  makes a stored conversation's logins look orphaned. `:mcp forget` **must** delete the site data of every conversation's
  container with the agent workspace's, and keep the containers. Vimma **must** delete only a
  container that still has the name it gave and that no workspace owns, never container 0.
  Emptying the agent workspace (`ctrl+b shift+d`) closes its conversations' tabs and keeps
  their containers. The containers are ordinary public containers, as temporary ones are:
  Firefox's Settings and its container menus list them, so the user can open a page of their
  own in one, which no agent reaches (owned by none) but whose login is then the
  conversation's; the guide says not to. Settings lists them, an extension with the `contextualIdentities` permission can see, rename or remove
  them (a removed one's tabs then belong to no workspace, a renamed one is no conversation's),
  and one could give a container a stored conversation's name; such an extension already runs
  with the user's rights.
  [`test_two_conversations_have_their_own_containers_and_cookies`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_mcp_agents_see_no_conversations_tab_even_after_a_restart`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_p_reopens_the_tab_signed_out_in_the_conversations_container`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_a_released_tab_is_reopened_in_the_shared_container`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_deleting_a_conversation_deletes_its_container`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_clear_keeps_the_container`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_mcp_forget_clears_every_container`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_a_conversations_pages_are_the_agent_workspaces`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_a_link_from_a_reply_opens_in_the_conversations_container`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_a_container_without_its_conversation_is_deleted_at_startup`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_keep_days_deletes_the_container_with_the_conversation`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_two_first_opens_asked_at_once_share_the_new_container`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_emptying_the_agent_workspace_closes_its_conversations_tabs`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_forget_all_deletes_every_conversations_container`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_p_from_a_user_workspace_reopens_signed_out_in_the_conversation`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_another_conversation_does_not_reach_a_restored_tab`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_a_window_of_only_the_conversations_tabs_keeps_a_new_tab`](../../tests/browser/browser_vimma_agent_containers.ts),
  [`test_a_conversations_container_asks_for_nothing_and_opens_no_popup`](../../tests/browser/browser_vimma_mcp_agent_pages.ts),
  [`a_conversations_tab_stays_loaded_while_an_agent_is_connected`](../../tests/browser/browser_vimma_agent_tab_sleep.ts),
  [`a_conversations_call_carries_its_own_container`](../../tests/browser/browser_vimma_agent_apis.ts),
  [`a conversation's container is named by its id`](../../packages/vimma-core/test/agent-owners.test.ts),
  [`a tab in a conversation's container is listed for that conversation only`](../../packages/vimma-core/test/agent-owners.test.ts),
  [`a container whose conversation is no longer stored is deleted at startup`](../../packages/vimma-core/test/agent-owners.test.ts),
  [`the_conversations_load_after_startup`](../../tests/browser/browser_vimma_startup_modules.ts)
- M49. Setup **must** write to `config.toml` only the provider's name, kind, endpoint, model,
  vision and prices, never its key, and only when the file parses before and after the edit, with
  every other key unchanged.
  [`test_setup_writes_the_provider_and_default_to_config`](../../tests/browser/browser_vimma_agent_store.ts),
  [`test_setup_creates_a_missing_config_with_the_provider`](../../tests/browser/browser_vimma_agent_store.ts),
  [`never writes a key, and refuses a file that does not parse`](../../packages/vimma-core/test/agent-config.test.ts),
  [`keeps every other line of the file`](../../packages/vimma-core/test/agent-config.test.ts)
- M50. Shortening older results (`[agent] keep_results`) **must** only take text out of a
  request, never add page text or move it out of the untrusted-content delimiters: a shortened
  result keeps only its first text item's first line and Vimma's note that the rest was left
  out, and a result that starts with Vimma's `Untrusted web content from …` line keeps that line
  whole, so a page title that breaks the line never loses the warning after it. A result no
  longer than its shortened form is sent whole. The user's messages, the model's replies and
  every error result (`isError`: refused arguments, failures and the user's no, a checkpoint's
  among them) **must** be sent whole, and a shortened result **must** keep its call's id, so each
  step stays paired with what it did. The gate's rules do not depend on what the model still
  sees: a refusal stays enforced after its result is shortened.
  [`the loop leaves out results older than keep_results in blocks, keeping their first line`](../../packages/vimma-core/test/agent-loop.test.ts),
  [`a page's line keeps its warning even when the page's title breaks the line`](../../packages/vimma-core/test/agent-loop.test.ts),
  [`the user's messages, the replies and refusals, the user's no among them, stay whole`](../../packages/vimma-core/test/agent-loop.test.ts),
  [`a request's prefix changes only when a block is left out`](../../packages/vimma-core/test/agent-loop.test.ts)

**Agent CLIs** ([builtin-agent-cli](../specs/builtin-agent-cli.md), on by default;
`vimma.agent.cli.enabled = false` turns them off): a conversation can run an agent CLI the user has, Claude Code
or Codex, whose `vimma-ctl mcp` acts on the browser as that conversation. The way in is a
one-time ticket that binds one `vimma-ctl mcp` connection to the conversation's gate
connection. It reaches only what the conversation already reaches, so a process of the user's
that reads it from the CLI's environment gains nothing the conversation does not have, and
only until the run ends. Codex has no MCP configuration file Vimma can give it, so its ticket
is in the Codex process's own environment, which its server table passes on by name; its own
shell commands get both variables set empty, but the programs its own configuration runs
outside its shell (`notify`, `hooks`) and a process of the user's that reads
`/proc/<pid>/environ` of the Codex process still reach the ticket, with the reach above.

**Reach of the CLI itself:** everything the user can do. The CLI keeps the shell, file and web
tools its own settings allow, and Vimma does not approve, refuse, count or confine them: they
act with the user's rights, under the CLI's permission model only. A page that steers the CLI's
model can make it use them, for example to read a file the user can read and send it to the
CLI's provider, or to run a command. What bounds that is the CLI's own settings; what Vimma adds
is that the first task's notice says those tools are not confined, the header lists the ones
the CLI reported for the run, and each use is a marked line in the transcript. Page text goes to
the CLI and from it to whatever model the CLI uses; Vimma cannot see where, so `local_only`
refuses every CLI. A shell command the CLI started may outlive a stop: Firefox signals the CLI's
own process, not a process group.

- M51. A ticket **must** be 256 random bits, made only by chrome code for one conversation's
  connection, good until it is revoked (when its conversation is stopped or deleted, and when
  the run it was made for ends), for one connection at a time: the first
  connection's
  `vimma-ctl mcp` session id is the only way back in after that connection drops. A second
  connection while one lives, a later one without that session id, and one after a first that
  sent none **must** be refused, with the notice
  `a second program used <cli>'s ticket and was refused`. A revoked or unknown ticket's hello
  **must** be refused before any proof is sent. A request id still in flight on the connection
  **must not** be taken again, so every waiting question stays reachable by `agent-cancel` and
  by the connection's end.
  [`test_second_connection_with_a_ticket_is_refused`](../../tests/browser/browser_vimma_agent_cli.ts),
  [`test_a_request_id_in_flight_is_not_reused`](../../tests/browser/browser_vimma_agent_cli.ts),
  [`test_ticket_listener_with_mcp_off_takes_only_tickets`](../../tests/browser/browser_vimma_agent_cli.ts),
  [`test_cli_that_ignores_sigterm_is_killed_and_takes_no_step`](../../tests/browser/browser_vimma_agent_cli_run.ts)
  A message sent during a task of a CLI with no live input (Codex) **must** be held, never
  written to that run, and **must** start a run only after a task that ended done; after a
  stop, a budget or a failure it is dropped with a notice, so a stop is never followed by a
  run the user did not send again.
  [`test_a_message_during_the_task_is_held_for_the_next_run`](../../tests/browser/browser_vimma_agent_cli_codex.ts),
  [`test_a_held_message_is_not_sent_after_a_stop`](../../tests/browser/browser_vimma_agent_cli_codex.ts)
- M52. A ticket's connection **must** act as its conversation's connection (M35-M37): asked
  about under the conversation's label, covered by its grant and by no other, on the tabs it
  owns. Its `agent-hello` **must not** register an MCP agent or change the label, and its
  closing **must** withdraw only the questions it was waiting on, leaving the conversation, its
  grant and its tabs.
  [`test_ticket_connection_acts_as_the_conversation`](../../tests/browser/browser_vimma_agent_cli.ts)
- M53. Vimma **must never** write a ticket to a pref, `config.toml`, the discovery file or any
  file of the profile, a log, a notice or `:mcp log`; the one file that holds it is the run's
  0600 MCP configuration (M56). What the CLI itself logs of that configuration is its matter:
  a ticket is good for one run, and revoked when the run ends. `vimma-ctl mcp` **must** take it only
  from `VIMMA_AGENT_TICKET` (with the port from `VIMMA_AGENT_PORT`), never print it, and with a
  ticket **must not** read the discovery file, so that process never holds the token. When its
  ticket's task has ended it **must** tell the model so, and **never** to turn MCP on.
  [`test_ticket_never_in_prefs_files_notices_or_log`](../../tests/browser/browser_vimma_agent_cli.ts),
  [`mcp_connects_with_a_ticket_from_the_environment`](../../tools/vimma-ctl/tests/mcp.rs),
  [`the_ticket_is_never_printed`](../../tools/vimma-ctl/tests/mcp.rs),
  [`a_ticket_whose_task_ended_never_says_to_turn_on_mcp`](../../tools/vimma-ctl/tests/mcp.rs)
- M54. Stopping or deleting a conversation **must** revoke its tickets and close their
  connections at once, before its grant ends, so no command a CLI sends after the stop reaches
  the browser; a question the connection waited on is withdrawn, and a step already past its
  question finishes, as any stopped task's does (Behaviour 16 of builtin-agent).
  [`test_stop_and_delete_close_the_ticket_connection`](../../tests/browser/browser_vimma_agent_cli.ts)
- M55. An agent CLI **must** be started only when the user sends a task in the chat window, and
  only as the program at the path picked in setup (a pref, never `config.toml`), kept as `PATH`
  held it, links included, and run by that path, so a version manager's shim sees the CLI's
  name, checked before each run: an absolute path, resolved one entry at a time as the kernel
  does, to a regular executable file owned by the user or root that no other user can write;
  every link on the way owned by the user or root; and every folder the resolution looks an entry
  up in (above the file, above each link and each hop of a chain) the user's or root's and not
  writable by other users unless sticky, so that only the user or root can repoint a link or
  replace the file. A stored path that names a version manager's dispatcher itself, other than
  through a link named as the CLI, **must** be refused, since started as itself it runs the
  wrong program. Its arguments **must** come from the
  CLI's fixed builder, with the provider's model the only value in them (a model that starts
  with `-`, holds any control character (a tab or a line break included) or is longer than 200
  characters is refused, by one rule where setup's prompt line takes
  it, where `config.toml` gives it and when the command line is built), the task and the conversation before it **must** go to its standard
  input and never into an argument, and there is no shell. Its environment is Vimma's without
  the `MOZ_`, `VIMMA_`, `XRE_` and `XUL_` variables. It **must** run in a new 0700 folder of
  the user's (in `$XDG_RUNTIME_DIR`, else `~/.cache/vimma-agent-cli`), outside the profile,
  with no folder above it that another user owns or can write, sticky ones included, since the
  CLI reads instruction files from every folder above its working folder; the folder is removed
  with the run. Nothing **must** start before a task is sent but setup's `--version`, of a
  program that passes these checks, and on macOS the login shell that gives setup its `PATH`;
  nothing at all while `vimma.agent.cli.enabled` is off,
  when the model picker does not look at a CLI's file either. The picker's list of a CLI's models
  is Vimma's own and starts nothing; a model picked or typed there **must** pass the same rule
  before it is used. The checks cover the file the
  path names: when that file is a script, its `#!` interpreter (such as `node` through
  `/usr/bin/env`) is found on the user's `PATH` as it is in a terminal, so a `PATH` entry
  other users can write lets them choose it, there as here; and a version manager's shim (mise,
  asdf, volta) runs the real tool from the manager's own install folder and configuration, which
  Vimma does not check (a group-writable `MISE_DATA_DIR`, for example). On macOS, where an app the
  Dock starts gets launchd's `PATH`, setup searches the login shell's `PATH`, then Vimma's own,
  then `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`, and the CLI runs with that
  `PATH`: `$SHELL` **must** pass the checks above before it is run, at most once per session,
  only when setup searches or a task starts and Vimma's `PATH` holds only launchd's folders,
  with `-l -i -c` and a fixed command, the CLI's environment, no input and a 10 s limit after
  which the shell is killed, and only the one line between two random marks, with
  no control character and at most 32 KiB, is taken; its absolute entries alone are searched.
  The shell's startup files are the user's own, read by every terminal they open; every program
  found on the result is checked as above before it is listed and before each run. The three
  folders come after the login shell's `PATH`, so they supply only a name (such as `node`) the
  terminal's `PATH` lacks; where several admins share a Mac, `/usr/local/bin` may be writable by
  the admin group, which the checks refuse for a CLI found there but not for an interpreter. A run **must** end, and
  revoke its ticket, when the CLI's work is done even if a child of it keeps its output open.
  A CLI that records its runs **must** be asked not to (`--no-session-persistence`,
  `--ephemeral`, for Mistral Vibe `[session_logging] enabled = false` in the run folder's
  configuration and `VIBE_SESSION_LOGGING__ENABLED=false` in its environment, which outranks
  that file and `$VIBE_HOME/.env`; a Vibe run whose report says session logging was on all the
  same, as an agent profile, a managed file or an administrator's configuration ranks above both,
  **must** fail its task with an error that says the session may be in Vibe's logs, and one whose
  report does not say **must** fail too); Gemini CLI, which cannot be asked, **must** have what it recorded of a run
  removed when the run ends, a stop included: the project folders in its `tmp/` and `history/`
  whose `.project_root` marker names the run's folder (its session files, the whole
  conversation with the page text, among them) and the registry entry in `projects.json`,
  edited under Gemini CLI's own lock, which is waited for and never broken. At each start Vimma
  **must** remove the same of every run of its own whose folder is gone, and of every run folder
  a crash left, with the folder: one whose marked process is gone (Linux), that its own
  process id marks while unused, or older than a day and an hour; a registry that is a link
  is not edited. A project is Vimma's only when its path is a run folder's name directly in a
  folder runs are made in, so no project of the user's is ever touched. Gemini CLI's `TMPDIR` is the run's
  folder, since its error reports hold the conversation. Between a run's start and its end,
  and after a crash until the next start, the conversation is on disk in Gemini CLI's folder
  (`docs/limits.md`). The chat window reaches `AgentCli` only through what the host hands it
  from `host/host-services.mts`, narrowed to `enabled`, `find`, `noneFound` and `use`: neither
  the window nor any host module can start a CLI through the registry. The host and the window
  reach `AgentChat` there the same way, without `issueTicket` (M51), `reset` or `prune`.
  [`test_setup_lists_only_found_clis_and_stores_the_path`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_the_cli_service_is_agentcli_without_a_way_to_start_one`](../../tests/browser/browser_vimma_host_services.ts),
  [`test_the_conversations_service_is_agentchat_without_tickets_or_reset`](../../tests/browser/browser_vimma_host_services.ts),
  [`test_path_checks_refuse_a_file_others_can_write`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_a_shim_runs_as_the_cli_it_is_named_after`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_on_macos_setup_searches_the_login_shells_path`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_on_macos_the_cli_runs_with_the_login_shells_path`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_on_macos_a_login_shell_others_can_write_is_not_run`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_elsewhere_the_login_shell_is_never_run`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`what an rc file prints around it is ignored`](../../packages/vimma-core/test/agent-cli-login-path.test.ts),
  [`no answer when a mark is missing, the line is broken or too long, or holds nothing`](../../packages/vimma-core/test/agent-cli-login-path.test.ts),
  [`a link on the way to it is judged by its owner`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`a program that runs a tool by the name it is started as is a dispatcher`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`test_no_process_before_a_task`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_task_on_stdin_and_fixed_arguments`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_runs_in_an_empty_private_directory_removed_after`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_turned_off_starts_nothing`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_the_picker_lists_the_clis_models_and_uses_one`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_a_run_folder_others_can_write_above_is_refused`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_a_child_holding_the_output_does_not_keep_the_run`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`claude-code's arguments are the fixture, with the model only from the provider`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`the task is never an argument`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`codex's arguments are the fixture`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`vimma-ctl's path is a TOML string whatever it holds`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`the task is never an argument, and goes to stdin, which then closes`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`test_task_on_stdin_which_closes_and_fixed_arguments`](../../tests/browser/browser_vimma_agent_cli_codex.ts),
  [`test_setup_finds_codex_with_its_version`](../../tests/browser/browser_vimma_agent_cli_codex.ts),
  [`a model that looks like an option is refused, not passed`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`a typed model is checked with the rule the arguments use`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`a cli provider's model is refused by the rule its run uses`](../../packages/vimma-core/test/config-agent.test.ts),
  [`test_setup_asks_the_clis_model_and_saves_it`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`the environment is Vimma's, minus the variables Vimma and Firefox set`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`anything else is refused, with the reason`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`gemini's arguments are the fixture`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`test_setup_finds_gemini_with_its_version`](../../tests/browser/browser_vimma_agent_cli_gemini.ts),
  [`test_task_on_stdin_fixed_arguments_and_the_folders_settings`](../../tests/browser/browser_vimma_agent_cli_gemini.ts),
  [`test_gemini_keeps_nothing_of_the_run_after_it`](../../tests/browser/browser_vimma_agent_cli_gemini.ts),
  [`test_a_stopped_run_keeps_nothing_either`](../../tests/browser/browser_vimma_agent_cli_gemini.ts),
  [`test_a_rejected_key_is_the_runs_error_and_its_report_goes`](../../tests/browser/browser_vimma_agent_cli_gemini.ts),
  [`test_leftovers_of_runs_a_crash_ended_go_at_the_next_start`](../../tests/browser/browser_vimma_agent_cli_gemini.ts),
  [`test_a_run_folder_a_crash_left_goes_with_its_records`](../../tests/browser/browser_vimma_agent_cli_gemini.ts),
  [`test_a_linked_registry_is_left_a_link`](../../tests/browser/browser_vimma_agent_cli_gemini.ts),
  [`test_a_lock_gemini_holds_is_waited_for_not_broken`](../../tests/browser/browser_vimma_agent_cli_gemini.ts),
  [`only a run folder of vimma's is one of its runs`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`the registry keeps every other project, and names the runs' folders`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`a slug that is not a plain folder name is never a folder to remove`](../../packages/vimma-core/test/agent-cli.test.ts)
- M56. The ticket **must** reach the CLI's `vimma-ctl mcp` only through the MCP configuration's
  `env`, in a file that is 0600 in that 0700 folder (for Gemini CLI, `.gemini/settings.json`
  there, in a 0700 `.gemini` folder, which it reads from its working directory once
  `GEMINI_CLI_TRUST_WORKSPACE=true` in its environment trusts that folder) and removed with it,
  or, for a CLI whose
  servers are arguments (Codex), through the CLI's own environment, passed to the server by
  name (`env_vars`) and set empty for the CLI's own shell commands
  (`shell_environment_policy.set`, which keeps the user's policy); **never** through a
  command line. The CLI **must** be given no MCP server but Vimma's, so that it reaches pages
  only through the gate: `--strict-mcp-config`; for Gemini CLI `--allowed-mcp-server-names`
  naming its server alone (`vimma_chat`, whose entry in the run folder's settings replaces a
  user's entry of that name whole), its extensions off (`-e none`), its subagents off
  (`experimental.enableAgents: false` in that file, since a user's subagent may declare a
  server named `vimma_chat`, which the allow-list would start and merge into Vimma's entry; the
  system settings, an administrator's, come after the run folder's and could turn them back on,
  as they could already replace Vimma's entry), and a tool of any other MCP
  server that ran ending the run, as does a call to one that has no id to match its result by,
  one still unanswered at the run's `result` or the stream's end, and a call that reuses the id
  of one still open (its result could be either's);
  for Mistral Vibe its server in the run folder's `.vibe/config.toml` (0600, in a 0700 `.vibe`
  folder), read because `--trust` trusts that folder for the run only, beside an `AGENTS.md`
  (0600), under the name `vimma_chat`, whose entry replaces
  a user's entry of that name whole; each of the user's own servers, whose names Vimma reads
  from Vibe's `config.toml` and `config.d/*.toml` (`VIBE_HOME`, else `~/.vibe`; regular files of
  at most 1 MiB, 64 fragments; only read, **never** written), turned off by name in that file
  (a name Vibe would make `vimma_chat` excepted, so Vimma's entry stays); Mistral's hosted
  connectors off (`enable_connectors = false`); every `VIBE_*` variable of Vimma's own environment
  but `VIBE_HOME` left out of the run's, and `VIBE_ENABLE_CONNECTORS=false` and
  `VIBE_MCP_SERVERS` (the same entries turned off by name) set in it, since a variable outranks
  the file and a `.env` line, while the ticket stays out of Vibe's environment (Vibe merges the
  variable's servers with the file's by name); a run whose report says connectors or a server
  other than `vimma_chat` were on failing its task; only Vimma's tools allowed unasked
  (`[tools.vimma_chat_<tool>] permission = "always"`, one table for each tool of Vimma's list,
  and no other); no approval policy or tool filter passed; and a call of any other MCP server
  that the stream shows was not refused (`tool_denied`) ending the run, a server's tools being
  told by the exact prefix `mcp_vimma_chat.` (a server name holds no `.`), which catches a server
  a plugin, an agent profile or an administrator's file adds, and a call of a hosted connector
  (`connector_<alias>.<tool>`) that ran ending it alike (Vibe keys a tool's permission table by
  `<server>_<tool>`, so a server such a file adds, named to share a key with one of Vimma's
  tables, would have one call run unasked before the stream ends the run);
  or for Codex each server its own list names
  turned off by name, its apps, plugins and a skill's MCP server installs off with
  `--disable` (which fails on a feature name the version does not know), its server named apart from any the user may
  have (`vimma_chat`, whose name in the list refuses the run, as does a name that is not
  letters, digits, `_` or `-`, or a list Vimma does not read), and a call it reports to any
  other server ending the run. That `vimma-ctl` **must** be the one in the
  folder of Vimma's running binary (Linux reads it from `/proc/self/exe`), else the one the pref
  `vimma.agent.cli.vimmaCtl` names, never one found on `PATH`. The pref's file is checked as
  the CLI is (M55). The one beside the binary has its own file checked in full, but not the
  folders above it: they hold Vimma's binary, so a user who can swap one can already change
  Vimma itself, and on macOS `/Applications` is writable by the admin group. That exception
  covers only a file in the binary's own folder, and only the folders on the way to the binary
  and the links in them: a link there to a file elsewhere has every folder judged in full, and a
  chain of links that passes through another folder has that folder and its links judged even
  when it ends beside the binary, since the kernel follows the chain again at each run.
  [`test_ticket_never_in_cmdline_prefs_or_log`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_vimma_ctl_beside_the_binary_is_judged_as_the_binary_is`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_a_link_beside_the_binary_is_judged_where_it_leads`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`a link through a hop in another folder has that folder and link judged`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`test_only_vimmas_mcp_server_is_given`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`the mcp configuration names only vimma-ctl, with the ticket in its environment`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`the ticket reaches vimma-ctl through codex's environment, never its arguments`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`codex's own commands get the ticket's variables empty, the user's policy kept`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`every other mcp server of codex's configuration is off for the run`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`codex's features that add mcp servers are off, and fail the run once renamed`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`a server name that is not a plain word, or is vimma's own, refuses the run`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`codex's own mcp servers are read from its list`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`a call to any other mcp server ends the run`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`test_ticket_by_name_in_codexs_environment_never_an_argument`](../../tests/browser/browser_vimma_agent_cli_codex.ts),
  [`test_every_other_server_of_codexs_configuration_is_off`](../../tests/browser/browser_vimma_agent_cli_codex.ts),
  [`test_a_server_named_as_vimmas_refuses_the_run`](../../tests/browser/browser_vimma_agent_cli_codex.ts),
  [`test_a_call_to_a_server_not_vimmas_ends_the_run`](../../tests/browser/browser_vimma_agent_cli_codex.ts),
  [`vimma's server is in the run folder's settings file, the ticket in its env`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`gemini's subagents are off, so none brings a server named as vimma's (M56)`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`gemini trusts the run folder from its environment, and keeps its reports there`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`a tool of another mcp server that ran ends the run; one never offered does not`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`a tool of another mcp server called without an id ends the run (M56)`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`a call to another mcp server left unanswered ends the run (M56)`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`an id reused while its call is open ends the run (M56)`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`only the prefix mcp_vimma_chat_ marks vimma's tools (M56)`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`each of vimma's tools keeps its name through gemini's tool names`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`vibe arguments are fixed and carry no ticket`](../../packages/vimma-core/test/agent-cli-vibe.test.ts),
  [`vibe's run configuration names one server, allows only Vimma's tools and keeps no session`](../../packages/vimma-core/test/agent-cli-vibe.test.ts),
  [`each of the user's other servers is turned off by name (D7)`](../../packages/vimma-core/test/agent-cli-vibe.test.ts),
  [`the user's servers are read from vibe's files, vimma's own left out`](../../packages/vimma-core/test/agent-cli-vibe.test.ts),
  [`a file vimma cannot read adds no names, and a name out of shape is skipped`](../../packages/vimma-core/test/agent-cli-vibe.test.ts),
  [`another server's call that ran ends the run; a refused one is an own line`](../../packages/vimma-core/test/agent-cli-vibe.test.ts),
  [`a server named like vimma's but longer is another server`](../../packages/vimma-core/test/agent-cli-vibe.test.ts),
  [`test_vibe_task_runs_through_the_gate`](../../tests/browser/browser_vimma_agent_cli_vibe.ts),
  [`test_vibe_run_folder_config_is_private_and_removed`](../../tests/browser/browser_vimma_agent_cli_vibe.ts),
  [`test_vibe_user_servers_are_turned_off`](../../tests/browser/browser_vimma_agent_cli_vibe.ts),
  [`test_vibe_other_server_call_ends_the_run`](../../tests/browser/browser_vimma_agent_cli_vibe.ts),
  [`a VIBE_ variable cannot turn back on what the run turns off`](../../packages/vimma-core/test/agent-cli-vibe.test.ts),
  [`a hosted connector's call that ran ends the run; a refused one is an own line`](../../packages/vimma-core/test/agent-cli-vibe.test.ts),
  [`a run whose own settings turned back on what the run turns off fails (D9)`](../../packages/vimma-core/test/agent-cli-vibe.test.ts),
  [`test_vibe_settings_hold_against_the_users_vibe_variables`](../../tests/browser/browser_vimma_agent_cli_vibe.ts),
  [`test_a_managed_setting_that_keeps_vibe_sessions_fails_the_task`](../../tests/browser/browser_vimma_agent_cli_vibe.ts)
- M57. A CLI's steps in the browser **must** be the conversation's: asked and granted as its
  own (the `Enter` grant covers them, checkpoints still ask, and `vimma_show` is a hand-off, M19),
  and shown from the gate's record, never from the CLI's account of them. A CLI's output **must** be rendered as
  text and **must never** answer a question, make a grant or fill the prompt slot. A step the
  CLI takes with a tool of its own **must** be a marked line of its own (`◆`), never a step in
  the browser.
  [`test_enter_grant_covers_cli_steps_and_a_show_is_handed_over`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_own_tool_lines_are_marked`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`mcp__vimma tool calls in the stream are not transcript steps`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`text is passed as written, and the window renders it as text`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`each gate event of the conversation is a step, asked or run under the grant`](../../packages/vimma-core/test/agent-chat.test.ts),
  [`a form that ran under the grant is a step run under the grant, not a checkpoint`](../../packages/vimma-core/test/agent-chat.test.ts),
  [`an own-tool line is marked, muted, and says when the cli's settings refused it`](../../packages/vimma-core/test/agent-chat.test.ts),
  [`mcp tool calls of vimma's server are not transcript steps`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`test_codexs_own_commands_and_files_are_its_own_lines`](../../tests/browser/browser_vimma_agent_cli_codex.ts),
  [`a recorded gemini stream maps to replies, own-tool lines and usage`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`a step its policy refuses is marked refused`](../../packages/vimma-core/test/agent-cli.test.ts)
- M58. A CLI's own shell, file and web tools are **outside** Vimma's gate (above). Before a
  conversation's first task with a CLI (and after a provider change), the window **must** say
  where page text goes and that those tools are not confined, and send nothing without a `y`;
  `AgentChat.send` **must** refuse a task the notice was not answered for. The header **must**
  list the tools the CLI reported as enabled for its run: every tool but Vimma's own, those of
  any other MCP server included, and each use of those is a `◆` line; for a CLI that reports
  no tool list (Codex), it **must** say `as its configuration allows`, never a list. That shell
  can read the control socket's token, so while a CLI's ticket is live a new `full` connection
  **must** ask the user first, MCP on or off (S13). A CLI whose model is not given the MCP
  server's instructions (Mistral Vibe) **must** be given them in the run folder's `AGENTS.md`,
  with the rules on untrusted page text, so that they reach its model as they reach the others'.
  [`the run folder carries Vimma's instructions for the model (D8)`](../../packages/vimma-core/test/agent-cli-vibe.test.ts),
  [`test_vibe_run_folder_has_vimma_instructions`](../../tests/browser/browser_vimma_agent_cli_vibe.ts)
  [`test_first_task_notice_says_the_clis_own_tools_are_not_confined`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_header_lists_the_clis_own_tools_from_its_init`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`an agent CLI: its name, the model it reported, and that it decides where data goes`](../../packages/vimma-core/test/agent-chat.test.ts),
  [`test_another_mcp_servers_tools_are_listed_as_its_own`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`tools of another mcp server are the cli's own, listed and marked, not hidden`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`a run with no reported tool list says its configuration decides`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`test_header_and_start_line_name_codexs_configuration`](../../tests/browser/browser_vimma_agent_cli_codex.ts),
  [`test_full_control_asks_while_an_agent_ticket_is_live`](../../tests/browser/browser_vimma_agent_cli.ts)
- M59. A CLI task's steps **must** be counted where they reach the gate, and the next one
  refused at `max_steps` when the user sets it, so a CLI cannot under-report them;
  `max_minutes` (default 30), less the time its checkpoints wait for the user (M74), **must**
  stop it; tokens the CLI
  reports (cached input included, as for a hosted provider: cache reads a tenth, everything
  else in full) count toward `max_tokens` at each model call, so
  that limit **must** stop a turn still running, not only end it. `max_cost` is not
  enforced for a CLI, whose reported cost is shown as its own estimate (`≈`), and the first task
  says so. More than 64 MiB of output **must** end the run. A stream line over 1 MiB **must**
  be read as it comes and never held whole: only the few keys the readers use, at the top level
  and in its top-level objects, with values of at most 256 characters. It **must** end the run
  unless it is a whole JSON object of a kind the reader ignores at any length, such as a tool's
  result echoed back, Vimma's own tool calls or a command's end whose start was shown; a line
  cut short, one of no kind it can tell, a reply, a tool call of the CLI's own and a call or a
  result of another MCP server **must** still end it. So
  **must** a report file over 1 MiB (Mistral Vibe, whose tokens come only from it, at the run's
  end, and whose report naming `vimma_chat` as not connected **must** fail the task).
  [`vibe's report gives tokens with the cached part, cost and outcome`](../../packages/vimma-core/test/agent-cli-vibe.test.ts),
  [`a report that names vimma_chat as not connected fails the task`](../../packages/vimma-core/test/agent-cli-vibe.test.ts),
  [`no report, one out of shape or one too long gives no result`](../../packages/vimma-core/test/agent-cli-vibe.test.ts),
  [`test_vibe_tokens_come_from_its_report`](../../tests/browser/browser_vimma_agent_cli_vibe.ts),
  [`test_vibe_without_vimmas_server_fails_the_task`](../../tests/browser/browser_vimma_agent_cli_vibe.ts)
  [`test_max_steps_counted_by_the_gate`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_max_minutes_stops_the_task`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_max_tokens_stops_a_turn_before_it_ends`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_cache_reads_count_a_tenth_toward_max_tokens`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`each model call's usage counts as it comes, once, and the result adds only the rest`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`a runaway that writes new input still stops at max_tokens`](../../packages/vimma-core/test/agent-budget.test.ts),
  [`cached input counts as input, as a hosted provider's does, its reads apart`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`test_max_cost_set_is_reported_as_not_applying`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`a cli task stops at max_minutes`](../../packages/vimma-core/test/agent-budget.test.ts),
  [`reported cost is shown and max_cost does not stop a cli task`](../../packages/vimma-core/test/agent-budget.test.ts),
  [`a line over 1 MiB ends the run`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`a screenshot's result echoed back is skipped and the task goes on`](../../packages/vimma-core/test/agent-cli-long-line.test.ts),
  [`a message over 1 MiB ends the run with what to do next`](../../packages/vimma-core/test/agent-cli-long-line.test.ts),
  [`a 60 MiB line is skipped holding at most the limit, and 64 MiB still stops the run`](../../packages/vimma-core/test/agent-cli-long-line.test.ts),
  [`keys and values the reader keeps are cut short, however long`](../../packages/vimma-core/test/agent-cli-long-line.test.ts),
  [`a line of many keys keeps only the ones the readers use`](../../packages/vimma-core/test/agent-cli-long-line.test.ts),
  [`a line cut short, or with more after its object, ends the run`](../../packages/vimma-core/test/agent-cli-long-line.test.ts),
  [`a result whose id is too long to keep ends the run at once`](../../packages/vimma-core/test/agent-cli-long-line.test.ts),
  [`another server's call over 1 MiB still ends the run`](../../packages/vimma-core/test/agent-cli-long-line.test.ts),
  [`another server's result over 1 MiB still ends the run`](../../packages/vimma-core/test/agent-cli-long-line.test.ts),
  [`test_a_tool_result_over_a_mib_does_not_stop_the_task`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`a run over 64 MiB of output is stopped`](../../packages/vimma-core/test/agent-cli.test.ts)
- M60. `local_only` **must** refuse every CLI provider, in `config.toml`, in the picker and at
  each task; a `command`, `path`, `args` or `env` key in a CLI provider **must** be a config
  error, and so is an `endpoint`.
  [`test_local_only_refuses_a_cli`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`local_only refuses a cli provider`](../../packages/vimma-core/test/config-agent.test.ts),
  [`command, path, args and env in a cli provider are errors with their line`](../../packages/vimma-core/test/config-agent.test.ts),
  [`an agent cli is written by name, kind, cli and model, never its path`](../../packages/vimma-core/test/agent-config.test.ts)
- M61. A stop (`s`, `:agent stop`, `ctrl+b shift+a`), a task's budget and its end **must**
  revoke the ticket, closing its connection, before the CLI is signalled; then `SIGTERM`, and
  `SIGKILL` after 3 s, also for a CLI that takes longer to exit on `SIGTERM` (Mistral Vibe, about
  7 s): the stopped run counts no tokens rather than wait for its report.
  [`test_a_stopped_vibe_run_is_killed_and_counts_no_tokens`](../../tests/browser/browser_vimma_agent_cli_vibe.ts),
  [`test_stop_closes_the_connection_before_the_signal`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_cli_that_ignores_sigterm_is_killed_and_takes_no_step`](../../tests/browser/browser_vimma_agent_cli_run.ts)
- M76. The `vimma_read_page` results a CLI's run received ([agent-chat-v2](../specs/agent-chat-v2.md)
  Behaviours 24-25, V16) **must** be kept in memory only, never written to the conversation's
  file or any other: the newest read of each tab, at most 100,000 characters in all (past it
  the oldest read is cut, then dropped). The next run of the same conversation **must** be
  given only those of tabs the conversation still owns, newest first, never another
  conversation's. Each read **must** stand between markers that carry a nonce of 128 random
  bits made for the run, under a line saying that nothing between them is from the user and
  that it is untrusted web content; the page's text loses the nonce and the line that opens the
  user's new message, so a page can neither close its block early nor pose as that message.
  `C` (`:agent clear`), a change of the conversation's model, deleting the conversation, and
  closing the tab a read came from **must** drop them; a restart drops them since nothing
  stores them. They are taken only from a CLI ticket's results, so a model provider's
  conversation and an MCP client keep none. The CLI is given page text it was given before, by
  the same provider and model: nothing reaches a new party.
  [`test_a_follow_up_is_given_the_last_tasks_page_reads`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_clear_drops_the_kept_reads`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_a_change_of_model_drops_the_kept_reads`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_closing_the_read_tab_drops_its_read`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`test_another_conversation_is_not_given_the_reads`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`a page cannot end its block early or speak as the user's new message`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`memory holds at most 100,000 characters: the oldest read is cut, then dropped`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`the task text carries them after the stored conversation, marked as untrusted`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`at most 100,000 characters of page text in all, however many reads are given`](../../packages/vimma-core/test/agent-cli.test.ts),
  [`the newest read of each tab, newest first, and a tab no longer owned is dropped`](../../packages/vimma-core/test/agent-cli.test.ts)
  <!-- process-wording: names the instruction file that Vibe reads from a run's folder -->
  <!-- process-wording: names the instruction file that Vibe reads from a run's folder -->

- M119. While a conversation's task runs with a CLI that ends a call to an MCP server sooner
  than a question may wait (Mistral Vibe, at the end of its code tool program's 60 s, with no
  setting), every question of that
  conversation, a checkpoint (M74) and a step's question under `ctrl+Enter` alike, **must** end
  unanswered at that CLI's limit (50 s), as at `[mcp] ask_timeout`: the step does not run and the
  model reads Vimma's refusal, so that no step runs after the CLI gave up on its call. The limit
  **must** be the provider's, passed to the gate when the task starts and dropped when it ends,
  so that no other conversation's question changes; a question still waiting at the task's end
  gets the ask timeout from then, its earlier timer cleared. The budget is the program's, so a
  question in a program whose earlier calls used part of it can still outlast it; vimma-ctl
  withdraws a question whose call its client cancels. The line of a page the task shows under its
  grant ([12-agents-mcp](12-agents-mcp.md) M112) closes at the same limit, the tab staying marked.
  [`a vibe conversation's questions end at 50 s; the other clis' wait`](../../packages/vimma-core/test/agent-cli-vibe.test.ts),
  [`test_vibe_question_ends_unanswered_at_50s`](../../tests/browser/browser_vimma_agent_cli_vibe.ts),
  [`test_a_show_line_waits_no_longer_than_its_tasks_question_limit`](../../tests/browser/browser_vimma_mcp_handoff.ts)

- M140. Vimma's own agent **must** be offered `vimma_help` ([agent-help](../specs/agent-help.md)
  behaviours 12 and 24, decisions 12 and 21) only while `vimma.feature.agent_help` is on and
  `[agent] help = true`, both read at each request, and only from the first request after a message
  that the user typed in the chat window names Vimma; only that typed text is tested, never a page
  the user gave, a tool's result or a reply, so that a page cannot add the tool. Before such a
  message no request of the conversation holds anything of the feature. The transcript's step line
  and the line that lists the sections a task read **must** be built from the calls' own results,
  never from the model's reply, and `gx` **must** open such a section without the full-address
  question only when its address is a section of `about:vimma-guide` as the index built it, in the
  workspace the chat window was opened from and never the agent workspace; every link of a reply is
  asked about as before (M42). Under the same condition, for every provider of the chat window,
  agent CLIs included (behaviour 30, decision 29), Vimma **must** put the guide's answer to the
  typed message into the task's first turn itself, with no tool call, question or grant: text
  built only from the documents the build carries and the rows M139 allows, between two marker
  lines that carry a nonce made for that message, from which the nonce and the line that opens
  the user's message are removed, so that the text can neither end its block early nor stand in
  for the user. No page's text, tool result or reply is ever in the block, and page text keeps
  its own untrusted markers (M74, M76), so a page cannot pass for the guide: it never knows the
  nonce. The conversation keeps the message as typed, and a later run is not given the block.
  [`guide_brief_marks_the_build_text_with_the_message_nonce`](../../packages/vimma-core/test/guide-help.test.ts),
  [`a_guide_text_cannot_close_its_block_or_speak_as_the_user`](../../packages/vimma-core/test/guide-help.test.ts),
  [`a_brief_needs_the_message_nonce`](../../packages/vimma-core/test/guide-help.test.ts),
  [`a_vimma_question_is_answered_in_one_step_from_the_guide`](../../tests/browser/browser_vimma_agent_help.ts),
  [`test_a_vimma_question_reaches_the_cli_with_the_guides_answer`](../../tests/browser/browser_vimma_agent_cli_run.ts),
  [`a_typed_message_that_names_vimma_adds_the_tool_in_both_profiles`](../../packages/vimma-core/test/agent-help.test.ts),
  [`a message that does not name vimma adds nothing`](../../packages/vimma-core/test/agent-help.test.ts),
  [`source_lines_are_built_from_the_calls_not_the_reply`](../../packages/vimma-core/test/agent-help.test.ts),
  [`gx opens only a section's address of Vimma's, built from the index`](../../packages/vimma-core/test/agent-help.test.ts),
  [`no_request_holds_the_tool_before_the_user_names_vimma`](../../tests/browser/browser_vimma_agent_help.ts),
  [`with_the_setting_or_the_flag_off_no_tool_is_offered`](../../tests/browser/browser_vimma_agent_help.ts),
  [`the_section_opens_in_the_users_workspace`](../../tests/browser/browser_vimma_agent_help.ts),
  [`test_gx_opens_a_section_of_the_source_line_without_a_question`](../../tests/browser/browser_vimma_agent_chat.ts)

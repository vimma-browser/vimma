# Spec: agent-one-question

Status: implemented (deliveries 1 to 8) · Area: `packages/vimma-core/src/agent/` (`agent.ts`, `agent-checkpoint.ts`,
`agent-prompt.ts`, `task-sites.ts`), `packages/vimma-core/src/config/defaults.ts`;
`src/browser/base/content/vimma/` (`host/AgentGate.sys.mts`, `host/agent-ui.mts`,
`host/agent-marks.mts`, `ctl/agent-commands.mts`, `ctl/agent-page-commands.mts`,
`ctl/agent-api-commands.mts`, `ctl/agent-sites.mts`, `ctl/agent-steps.mts`,
`ctl/AgentDownloads.sys.mts`, `actors/agent-page.mts`); `tools/vimma-ctl/src/mcp/`
(`instructions.rs`, `tool_list.rs`); `docs/guide.md`, `docs/security/12-agents-mcp.md`,
`docs/security/12-agents-mcp-built-in-agent.md`, `docs/limits.md` · Upstream patches: none · ADR:
[ADR-019](../adr/019-agents-over-mcp.md) (unchanged). No new dependency.

Issue: [#2625](https://github.com/vimma-browser/vimma/issues/2625)

Changes what a grant covers, which [mcp-grants](mcp-grants.md),
[mcp-session-grants](mcp-session-grants.md), [mcp-checkpoints](mcp-checkpoints.md),
[mcp-consequence](mcp-consequence.md), [mcp-form-count](mcp-form-count.md),
[agent-task-sites](agent-task-sites.md), [agent-typed-sends](agent-typed-sends.md),
[mcp-drive](mcp-drive.md), [agent-apis](agent-apis.md), [recorded-apis](recorded-apis.md),
[agent-export](agent-export.md) and [agent-browser-parity](agent-browser-parity.md) define. Those
specs are implemented and keep their text; each gets a "Since changed" note in the pull request
that changes the behaviour it describes. The security rules "M1", "M28" and so on are those of
[docs/security/12-agents-mcp.md](../security/12-agents-mcp.md) and
[12-agents-mcp-built-in-agent.md](../security/12-agents-mcp-built-in-agent.md). This spec's
decisions are cited by their number in Design, and the rows of its inventory as "row N".

## Summary

An agent asks once, when its task starts. The question names the agent, its task and what a yes
allows; after it the agent browses, clicks, fills and sends forms, opens new sites, downloads
ordinary files and saves its own without another question, until it quits. An agent never pays:
at a payment step Vimma refuses the step, leaves the tab open for the user and says so, instead
of asking for each payment. The few questions that remain are for changes that outlast the task
or cannot be undone. An agent also keeps its tabs in order: it starts in the tab that is already
open in the agent workspace, holds few tabs at a time, and Vimma closes the ones it opened when
it ends, without ever closing a tab of the user's.

## Problem

Under a grant, Vimma's gate can still ask about more than 20 kinds of step (Inventory). Each was added for
a reason, but together they interrupt an ordinary task several times, and a user who answers
many questions in a row reads none of them. By the rules in force, a task that searches a shop
by a form, opens a second site by an address the agent wrote, downloads a PDF from a button,
saves a comparison as a CSV file and reaches the checkout asks six times: the first call, the
second site, the search form's text, the download the page started, the save, and the payment.
Only the first and the last of these tell the user something the task's own wording did not.
Measured on seven everyday tasks, Vimma asked 18 questions where Claude in Chrome asked none
(Research): four of them for the four sites of one research task, four for searching, sorting
and filtering one site, and two "wants to pay" questions on buttons that paid nothing.

Three properties of the questions make this worse than the count suggests:

- **A question stops the agent for up to 50 s** (`[mcp] ask_timeout`) and is denied when the
  user is elsewhere, so an unattended task fails at a step the user would have allowed.
- **The payment question can be answered yes.** A user who has pressed `y` five times in a task
  presses it a sixth time by habit. The one step that spends money is guarded by the same key
  as a search form.
- **The careful questions are not where the risk is.** The agent workspace has a container of
  its own, so an agent reads only what was opened or signed in to there. A question before each
  form protects little that the container does not already protect, and costs a question on
  nearly every task.

Anthropic's Claude in Chrome, which works in the user's own profile, documents a simpler model:
a mode in which the agent acts without asking, a short list of steps that always ask, and
purchases that it never makes (Research). Vimma's agent workspace is more isolated than that
model assumes, so it can ask less, not more.

## Behaviour

`[mcp] ask` in `config.toml` chooses when Vimma asks: `"start"` (the default) or `"sends"`
(decision 9). Behaviours 1 to 13 describe `"start"`; behaviour 14 says what `"sends"` keeps.

### The start question

1. The first call of an agent session asks, as today, with one line that states what a yes
   allows. When the first call is `vimma_plan`, the line shows the task in the agent's own
   words; otherwise it shows the call:

   ```text
   ◇ claude-code wants to work in the agent workspace · its task, in its own words: "Buy oat drink at k-ruoka.fi"   a allow the task · y this step only · n deny · x mute
     It may then browse, click, fill and send forms, download and save files without asking, until it quits. It never pays and never types a password or card number: it stops and leaves those to you.
   ```

   The keys are unchanged: `a` grants until the agent quits, a count and `a` grants for that
   many minutes, `y` allows that one call, `n` denies and `x` mutes. The second line is Vimma's
   own text, shown on the first question of a session and in the notice that follows an `a`.
   It names downloads and saves only once they run under the grant (deliveries 5 and 6); until
   then it says `It may then browse, click, fill and send forms and open new sites without
asking, until it quits.`, so that it never claims what still asks. From delivery 5 it reads
   `It may then browse, click, fill and send forms, open new sites and save files without
asking, until it quits.`, and in the mode `"sends"` `It may then browse, click, fill and save
files without asking`, since saves run under the grant in both modes. From delivery 6 it reads
   `It may then browse, click, fill and send forms, open new sites, download and save files
without asking, until it quits.`, and in the mode `"sends"` `It may then browse, click, fill,
download and save files without asking`, since a download after the agent's step runs under the
   grant in both modes.

2. When services with a token of the user's are in force for agents, the second line ends with
   `It may read with your tokens: github, linear` (at most three names, then `+ 2 more`), and
   the first read with a token asks nothing more under the grant.

3. Under a grant, these run without a question: reading, listing, waiting, inspecting,
   screenshots and console reads; opening an address on any public site; following links;
   clicking; filling fields; sending a form, also one with text or personal details; a click
   whose script sends what the agent typed; a form the page's own script submits as the result
   of the agent's step, such as a select that sorts a list when it changes; `vimma_plan`; starting a recording
   (`vimma_api_record`); a read through a service, with or without a token; a download the
   agent's own step started; a file the agent saves (`vimma_save`, `save_as` of an API reply
   or of a screenshot). Each is a row in `:mcp log`, as a granted call is today, and shows no
   notice (behaviour 20).

4. Without a grant (the user answers `y` each time), every call asks as today, and behaviours 5
   to 8 hold there too.

### Handing a step to the user

5. **An agent never pays.** A payment step (as [mcp-checkpoints](mcp-checkpoints.md) C6 and
   M33 define it, narrowed by decision 4) **must not** run for an agent, with or without a
   grant, in either mode, and no answer allows it. Vimma refuses the call, keeps the tab open
   and hands it over (behaviour 7). The tool result says:

   ```text
   label "s" on shop.example is a payment step, and Vimma never lets an agent pay; the tab is left open for the user, who has been told: tell the user the items and the total, do not look for another way to pay, and go on with other work or end the task
   ```

   It names the agent's own label (or, for `vimma_keys`, its keys), not the button's words,
   because the words are the page's text, which reaches an agent only inside the untrusted-content
   delimiters (M7); and it ends with its next step, as every refusal does.

6. **An agent never sends a secret.** A step that sends a form holding a password, payment
   card or one-time-code field with a value, or a file field with a file, **must not** run for
   an agent. `vimma_fill` already refuses to set such a field (M27), so the value is the user's;
   Vimma refuses the send and hands the tab over, and the user presses the button. A sign-up
   that sets a password is therefore finished by the user, never by the agent.

7. **A hand-off** is how Vimma gives a step to the user. It does all of these, and blocks no
   agent call while it waits:
   - The tab's entry in the tab line carries `▲` until the user selects the tab.
   - A notice says what stopped and why, for example
     `claude-code stopped before paying on shop.example: "Vahvista tilaus" · the page says "Yhteensä 42,90 €" · the tab is yours to finish`.
   - A line opens where questions open, under the same rules (never while the user types,
     never taking focus):
     `▲ claude-code left you a payment: 2 "Kassa · Shop" shop.example   y go to the tab · n later`.
     `y` switches the window to the agent workspace with that tab selected, as a yes to
     `vimma_show` does today, and `ctrl+^` goes back. `n`, `Esc`, `Enter` or no answer within
     `[mcp] ask_timeout` closes the line and changes nothing else.
   - While a handed-over tab is unvisited, the status bar says `▲ agent 1 for you`, and
     `ctrl+b shift+a` opens the oldest waiting hand-off line, as it opens a waiting question.
     Pressed again while that line is open, it ends the grants, because the one-key stop must
     never wait on a visit.
   - When Vimma is not in front, the desktop notification says
     `claude-code stopped at a payment; the tab waits for you`, with no site or amount.
   - From the hand-off until the user has selected the tab, a page has loaded in it afterwards
     and the user has left the tab, the tab is closed, or no agent holds a grant any more, the
     agents' clicks, fills, hovers, key presses and `vimma_keys` in that tab are refused with
     `this tab is handed to the user: try another tab, or wait until the user has been there`,
     which ends with its next step as every refusal does. Reads are not refused. The lock waits
     for the user to leave, because a payment's own redirects, such as the bank's check, load
     while the user is still on the tab; a session's reconnect or another agent's grant does
     not end it, because the same agent would otherwise come back to the page the user is
     paying on.
   - One hand-off is announced for a tab at a time: a second refused step there repeats the
     tool result and announces nothing; one after the lock ended is a new hand-off.

8. **Showing a page is a hand-off.** Under a grant, `vimma_show` returns at once with
   `the user has been told; the tab is marked for them`, the tab is marked and the line says
   `◇ claude-code has a page for you: 2 "Pricing · Example" example.com/pricing   y go to the tab · n later`.
   The user's view changes only on their `y`. The tab is not locked against the agent, since
   nothing was refused. At most 6 a minute, as today.

### What still asks under a grant

9. A dangerous download asks with `!`, and so does a danger found only once the file is in
   (M13), as today.

10. A download that no step of the agent started, in a tab of the agent workspace, asks with
    `y` and `n` as "a page in the agent workspace", as today. A download counts as started by
    the agent's step when it begins in the tab the step acted in, within 10 s of a granted
    `vimma_open`, click, key press, fill that submits or followed link. The result of that step
    tells the agent what became of the file: its name, the folder and the scan's outcome, or the
    reason it was refused.

11. A change through a service that reads as deleting or as another step that cannot be undone
    asks every time (decision 7). Any other write runs under the grant, at the pace and under
    the daily caps of today. A proposal to add or widen a service, and the question whether a
    service uses the agent workspace's sign-in in every chat, ask as today.

12. An address the agent wrote, or a fill, on one of the user's own hosts that the task has not
    used asks once for that host, with `y` and `n`, as the site question does today: `localhost`,
    a name such as `printer.local` or `router.lan`, a name under no public domain, and an
    address of numbers. A redirect of the agent's own page load to such a host is stopped, as
    today. A host the user's first yes showed, or that `[mcp] sites` lists, does not ask.

13. Running one of the user's bookmarklets asks every time, as today (decision 19), and
    each new full-control connection asks while agents are on (M22), as today.

### The mode that asks at each send

14. With `[mcp] ask = "sends"`, the questions of rows 3 to 5, 7 to 10, 18 to 20, 22 and 27 of
    the inventory ask as they do today: a form with text or personal details, a script's send
    of typed text, a site the task has not used (with the redirect guard for every site, and
    plans), the first read with a token, and every write through a service. Behaviours 5 to 8
    and the removals of rows 13, 16, 17 and 23 to 26 hold in both modes.

### Tabs

15. **An agent starts in the tab that is already open.** `vimma_open` with no `tab` loads the
    address into the agent workspace's idle tab when there is one, and opens no new tab beside
    it. An idle tab is a tab of the agent workspace's own container that shows Vimma's start
    page, Firefox's new tab page or `about:blank`, has shown no other page, is not loading, is
    not pinned and was opened by no agent session; with several, the selected one, else the one
    selected last. It is the tab the user sees on switching to the agent workspace. The result
    gives its id as for a new tab and says `loaded into the agent workspace's open tab`. The
    load takes no focus and switches no workspace. A conversation of Vimma's own agent, whose
    tabs have a container of their own, gets the idle tab reopened in that container, as a tab
    given to it is. (Since changed by [agent-main-tab](agent-main-tab.md) behaviours 1 to 4: the
    tab the first open takes is the session's main tab, and every later open without `tab` loads
    into it; a second tab needs `new_tab: true`.)

16. **An agent holds few tabs.** With no idle tab, `vimma_open` with no `tab` opens a new tab in
    the background, as today, and its result says how many tabs the session then has open
    (`you have 3 tabs open: close those you no longer need`). A session **must not** have more
    than `[mcp] max_tabs` tabs open that it opened (6 by default, 1 to 30): the open that would
    pass it is refused before anything is asked, with
    `you have 6 tabs open (1, 4, 7, 9, 12, 15): close one with vimma_close_tab, or load the address into one of them with tab`.
    A tab a page opened from one of the session's tabs counts as the session's. (Since changed
    by [agent-main-tab](agent-main-tab.md) behaviour 2: with a main tab, an open without `tab`
    loads into it, so a new tab opens only with `new_tab: true` or when the session has no main
    tab.)

17. **Vimma closes an agent's tabs when it ends.** When an MCP agent's session ends (its
    connection closed and no reconnect claimed its grant within the two minutes of M5), and when
    a conversation of Vimma's own agent is deleted, Vimma closes the tabs that session opened. A
    task of a conversation that ends closes the tabs that task opened, except the one its agent
    used last, which `gt` goes to (decision 17). These tabs are kept:
    - a tab handed to the user while its hand-off holds: until the user has been there, a page
      has loaded and the user has left it (behaviours 5 to 8), so that a checkout the user stepped
      away from to find a code stays;
    - a tab selected in a window that shows the agent workspace at that moment, since the user
      is looking at it;
    - the last tab of the agent workspace: it is loaded with the start page instead of closed,
      so that it is the idle tab of the next task.

    A notice says what happened: `closed 3 tabs of claude-code · kept 1 it left for you`. Ending
    a grant (`ctrl+b shift+a`, `:mcp revoke`) closes nothing, because the session may ask again.
    (Since changed by [agent-main-tab](agent-main-tab.md) behaviour 4: the next task's first
    open loads into the kept tab, its main tab, instead of opening a new one beside it.)

18. **An agent never closes a tab of the user's.** `vimma_close_tab` closes only a tab the
    calling session opened, the idle tab it started in, or a tab a page opened from one of
    those. On any other tab of the agent workspace (one the user opened there, one the user gave,
    another session's) it is refused before anything is asked, with
    `this tab is not one you opened, so the user closes it: leave it open`. Behaviour 17 closes
    only the same tabs. An agent still reads and acts in a tab the user opened in the agent workspace, as
    today (M2).

19. `:mcp` lists, for each connected agent, the tabs it has open, and `vimma_tabs` marks each
    tab as `yours` or `the user's`, so that an agent knows which it may close.

### Quiet steps

20. **Vimma speaks when the agent needs the user, or ends.** In the mode `"start"` a step that
    runs under a grant shows no notice, and neither does a file saved and scanned. A notice
    still shows for a question and its answer, a hand-off and a page shown for the user
    (behaviours 5 to 8), a refusal the user should know about (a file deleted, a scan that
    failed or was partial, a second program on a ticket), and the task's end
    (`closed 3 tabs of claude-code · kept 1 it left for you`, behaviour 17). The tab marks,
    `◇ claude-code working here`, the status bar's grant segment and `:mcp log` keep every step
    visible to a user who looks. In the mode `"sends"` each step under a grant shows its notice,
    as before.

## Inventory

Every question that an agent's work can raise today, with the rule that makes it ask, the threat
it answers and its fate in the default mode. "Removed" means the step runs under the grant with
a notice and a log row. "Folded" means the start question's text now covers it. "Refusal" means
the step is never run for an agent and the tab is handed over.

| #   | Question today                                                                     | Rule     | Threat it answers                                                              | Fate                                         | Reason                                                                                                                       |
| --- | ---------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------ | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1   | The first call, and each call without a grant                                      | M1       | An agent acting without the user knowing                                       | Kept, as the start question                  | It is the one decision the user makes, so it states what follows (decision 1).                                               |
| 2   | A payment step (`y pay`)                                                           | M33      | Spending the user's money                                                      | Refusal                                      | A yes by habit spends money; a refusal cannot be answered wrongly (decision 3).                                              |
| 3   | A form with free text or personal details                                          | M28      | A message, a sign-up or read text leaving in the user's name                   | Removed                                      | It asks on nearly every task, and the container already limits what the agent can send and as whom (decision 5).             |
| 4   | A fill that submits                                                                | M28      | As row 3                                                                       | Removed                                      | As row 3: it is the same send by another tool.                                                                               |
| 5   | A form Vimma cannot read whole, or whose page adds to what it sends                | M28      | A send whose contents the question could not show                              | Removed                                      | With row 3 removed there is no question whose contents it would protect.                                                     |
| 6   | A form holding a password, card, one-time-code or file field                       | M28      | A credential or a card number sent by the agent's click                        | Refusal                                      | The agent cannot have typed the value (M27), so the send is the user's to make (decision 6).                                 |
| 7   | A click whose script sends what the agent typed                                    | M97      | As row 3, without a form                                                       | Removed                                      | As row 3.                                                                                                                    |
| 8   | `a always here` on rows 3 and 7                                                    | M28, M97 | Repeating a send 50 times unseen                                               | Removed                                      | It is an answer to questions that no longer ask.                                                                             |
| 9   | An address, a fill or a service description on a public site the task has not used | M95      | What the agent read leaving in an address it wrote                             | Removed                                      | The agent reads only the agent workspace, and a link carries data out as well as an address does (decision 8).               |
| 10  | A plan (`vimma_plan`)                                                              | M109     | An agent adding task sites unseen                                              | Folded                                       | As the first call it is the start question; later it has no site question to remove.                                         |
| 11  | Showing the user a page                                                            | M19      | The user's view changing while they read or type                               | Replaced by a hand-off line                  | The view still changes only on the user's key, but the agent no longer waits and nothing times out (decision 10).            |
| 12  | Running a bookmarklet                                                              | M63      | The user's own code run on a page the agent chose                              | Kept                                         | It is off by default, rare, and the one tool that runs code (decision 19).                                                   |
| 13  | A download a page started after the agent's step                                   | M11      | A file arriving that nobody chose                                              | Removed                                      | A button that downloads is the common case and the file is quarantined like the agent's own (decision 11).                   |
| 14  | A download no agent step started                                                   | M11      | A drive-by download                                                            | Kept                                         | Nobody asked for the file, and it is rare.                                                                                   |
| 15  | A dangerous file (`!`), before or after it is in                                   | M13      | A program or script on the user's disk                                         | Kept                                         | It can harm outside the browser, and it is rare.                                                                             |
| 16  | Keeping a file ClamAV failed on or could not look inside                           | M13      | An unscanned file kept as if scanned                                           | Removed, the notice says `not fully scanned` | Without ClamAV nothing is scanned and nothing asks; the file is quarantined either way (decision 12).                        |
| 17  | Keeping a file scanned with outdated definitions                                   | M13      | A stale scan reported as clean                                                 | Removed, the notice says so                  | As row 16.                                                                                                                   |
| 18  | The first read with the user's token                                               | M70, M71 | A grant given for browsing reaching the user's account                         | Folded                                       | The start question names the services, at the moment the user decides (decision 2).                                          |
| 19  | A write through a token service                                                    | M72      | A change in the user's account                                                 | Removed, except row 21                       | The user set `write = true` for that service; decision 7.                                                                    |
| 20  | A write through a recorded service                                                 | M89      | A change with the agent workspace's sign-in                                    | Removed, except row 21                       | It is the request the site's own form would send, which runs under the grant (decision 7).                                   |
| 21  | A write that deletes, cancels, transfers, publishes, invites or sends              | M72, M86 | A change that cannot be undone                                                 | Kept                                         | Rare, and the one write whose harm outlasts the task (decision 7).                                                           |
| 22  | A batch of writes                                                                  | M85      | Up to 20 changes at once                                                       | Removed, unless a write of it is of row 21   | As rows 19 to 21.                                                                                                            |
| 23  | Starting a recording                                                               | M94      | An agent observing the agent tabs' requests                                    | Removed                                      | A recording gives an agent nothing until a proposal, which asks (row 28).                                                    |
| 24  | Saving an API reply to a file (`save_as`)                                          | M75      | A file the agent wrote on the user's disk                                      | Removed                                      | A download from the web already runs under the grant, and a save is text of a checked type in the same folder (decision 12). |
| 25  | A file Vimma's own agent saves (`vimma_save`)                                      | M75      | As row 24                                                                      | Removed                                      | As row 24.                                                                                                                   |
| 26  | A screenshot saved with `save_as`                                                  | M106     | As row 24                                                                      | Removed                                      | As row 24.                                                                                                                   |
| 27  | The site of a call that a grant released                                           | M95      | As row 9                                                                       | Removed                                      | As row 9.                                                                                                                    |
| 28  | A proposal to add a service, or to widen one                                       | M73      | A lasting entry in `apis/` made by an agent                                    | Kept                                         | It outlasts the grant, so it is a change of permissions.                                                                     |
| 29  | Whether a service uses the agent workspace's sign-in in every chat                 | M87      | A sign-in shared across conversations                                          | Kept                                         | It is written to the service's file and asked once for a service.                                                            |
| 30  | A new full-control connection while agents are on                                  | M22, S13 | An agent with a shell taking the keyboard and every workspace                  | Kept                                         | It guards the boundary of the agent workspace itself.                                                                        |
| 31  | An address or a fill on one of the user's own hosts the task has not used          | M95      | An agent reaching a service on the user's machine or a device on their network | Kept, once for a host                        | Such a host trusts whoever reaches it, and the container does not isolate the network (decision 8).                          |

Of these 31 questions, 10 remain (rows 1, 12, 14, 15, 21, 28, 29, 30 and 31, and row 11 as a
line that no longer blocks), 2 become refusals (rows 2 and 6), 2 are folded into the start
question (rows 10 and 18) and 17 are removed. Of the 10, row 1 is the start question and the
other nine concern a tool that is off by default, a file or a download nobody chose, a change
that cannot be undone or that outlasts the task, and the user's own machine and network. In an ordinary task (browse,
search, fill and send forms, open new sites, download a document, save a file) one question is
asked, the first. The six-question task of the Problem section asks once and ends with a
hand-off at the checkout.

Not in the inventory, and unchanged: the questions that the user's own commands raise (`:mcp on`,
`:control on`, giving a tab with `P`, `d` in a list, reopening a conversation after a restart) and
the built-in agent's notice of where a hosted model sends page text (M45). They answer the
user's own action, not an agent's.

## Research

- **Claude in Chrome's documented behaviour.** From Anthropic's Claude Code documentation page
  on Chrome (`code.claude.com/docs/en/chrome`), its help-centre articles on Claude in Chrome
  (articles 12012173, 12902446 and 12902428) and its announcement
  (`claude.com/blog/claude-for-chrome`), read in December 2026; extension version 1.0.123 at the
  time. Only documented behaviour is used here; none of it was verified by observation, because
  prompts in Chrome's own interface are not visible to a session that drives the extension.
  - Permission has three modes: ask, act with a classifier that checks each action, and act
    without asking. A site is allowed once or always, and a page lists the approved sites.
  - Some steps are documented as always asking: granting authorisations, sensitive
    information, permanent deletes, downloads and changes of permissions.
  - Some are documented as never done: purchases, financial transactions, creating accounts,
    and entering card or identity-document data.
  - Classifiers check incoming page content and each action for prompt injection. The agent
    works in a tab group of the user's own profile, with the user's cookies and logins.
- **How Vimma differs, and what follows.** Vimma's agents work in the agent workspace, whose
  container holds only what was opened or signed in to there (M2, M24), and Vimma has no
  classifier: its rules do not depend on a model. So Vimma mirrors the documented list where a
  rule can decide it, and relies on the container where Chrome relies on a classifier:

  | Documented for Chrome                     | Vimma under this spec                                                                          | Why                                                                                                               |
  | ----------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
  | Never purchases or financial transactions | Refusal and hand-off (behaviour 5)                                                             | The same line, enforced by a rule instead of the model.                                                           |
  | Never card or identity-document data      | `vimma_fill` never sets a card field (M27); a form holding one is handed over (behaviour 6)    | Card fields are recognised; an identity document is a file field, which an agent cannot set.                      |
  | Never creates accounts                    | A sign-up with a password is finished by the user (behaviour 6); one without runs as a form    | Vimma cannot tell a sign-up without a password from another form, and in the agent container it exposes no login. |
  | Always asks for sensitive information     | Never sets a password, card or one-time-code field (M27)                                       | A refusal needs no answer.                                                                                        |
  | Always asks for permanent deletes         | Asks for a service's deleting write (row 21); a page's delete button is not recognised         | A method and an operation's name can be read; a button's effect on the server cannot (Security and privacy).      |
  | Always asks for downloads                 | Asks for a dangerous file only (rows 13 to 15)                                                 | Agent downloads go to a quarantine folder, mode 0600, never opened (M12), which Chrome's downloads do not.        |
  | Always asks for permission changes        | Pages there get no permission prompt at all (M10); a service proposal asks (row 28)            | The same line.                                                                                                    |
  | Always asks for granting authorisations   | A consent page with only a button runs; one that takes a password is handed over (behaviour 6) | Not recognised by a rule; in the agent container an authorisation grants only what was signed in to there.        |
  | Per-site allow, in the mode that asks     | `[mcp] ask = "sends"` keeps the site question (behaviour 14)                                   | Decision 9.                                                                                                       |

- **Two measurements of questions.** Both ran the same model and prompt against Vimma (a lane
  build in a throwaway profile, a script answering the questions as a user would) and against
  the extension at 1.0.123, in December 2026, each task once.
  - Eight read-only tasks, Vimma at `main` 3a260f48: Vimma asked one question in each, the
    grant, and nothing else under it. No question was observed on Chrome's side.
  - Seven everyday tasks, Vimma at `main` ed2369db: research across four sites, a demo shop up
    to its order form, a test form with invented data, a site search with a sort and a filter,
    a PDF, a file served as an attachment, and showing a page. Vimma asked 18 questions and
    Chrome none. Vimma's 18 were 7 first calls (row 1), 4 new sites in the one research task
    (row 9), 4 sends of a `GET` search form, two by Enter and two after a select and a checkbox
    (rows 3 and 4), 2 payment questions (row 2) and 1 show (row 11). The download of the
    attachment ran under the grant without a question.
  - Both payment questions were on buttons that paid nothing: a shop's `Place Order`, which only
    opens the order form, and a test form's `Submit order`. Answered no, as a user answers
    "pay", the first left the agent at the cart and the second left the form unsent.
  - The select and the checkbox submit their form from the page's own script, which Vimma
    stopped four times without a question, with the result
    `The page tried to submit a form to pypi.org; Vimma stopped it`, at a cost of about ten
    further calls.
  - When the first call was `vimma_plan`, the first question named the task's site and then
    `its task, in its own words: "Add the ASUS Full HD monitor to the cart at demoblaze.com and open checkout (no purchase)"`,
    which told the user more than the line that names a tool and an address.
  - The agent was not told what became of a download: `vimma_open` answered only that the
    address was opened, whether the file was saved or refused.
  - On Chrome's side the downloads went to the user's own downloads folder, and nothing in a
    tool result showed a guard at the checkout: the agent stopped because its prompt said so.
  - Under this spec the seven tasks ask seven questions, one each.
- **Tabs today.** Checked in the code at `main` c043f0fb and in the logs of the two
  measurements.
  - `vimma_open` with no `tab` always adds a tab (`gBrowser.addTab` in `agent-open`,
    `src/browser/base/content/vimma/ctl/agent-page-commands.mts`), in the background. It never
    uses a tab that is already open, so the start page that a switch to the empty agent
    workspace opens (`workspaces/WindowWorkspaces.sys.mts`) stays beside the agent's first tab.
  - Nothing limits how many tabs an agent has open: the only limit is 15 new tabs a minute
    (M3). The one place that closes a tab for an agent is `agent-close` in the same file, so a
    session that ends, by quitting or by a crash, leaves its tabs open.
  - An MCP agent may close any tab of the agent workspace's container, one the user opened there
    included: only a conversation of Vimma's own agent has tabs of its own (M36).
  - Only `vimma-ctl mcp`'s instructions ask an agent to work in one tab and to close what it
    opened. In the 21 measured runs the agent followed them every time: each run opened one new
    tab with its first `vimma_open`, loaded every later page into it (8 further loads, 5 of
    them in the research task) and closed it before it ended, so 21 tabs were opened, 21
    closed and none left. The runs do not show the idle tab, because the measuring script never
    switched to the agent workspace. On Chrome's side 2 of 7 runs left a blank tab in their tab
    group.
  - So what the instructions cover held when the agent followed them, and nothing held it
    otherwise: the first tab is always an extra one, and a session that stops early, loops or
    ignores its instructions leaves any number of tabs.
- **Vimma's own rules.** The inventory was made from M1 to M110 of
  [docs/security/12-agents-mcp.md](../security/12-agents-mcp.md), M35 to M80 of
  [12-agents-mcp-built-in-agent.md](../security/12-agents-mcp-built-in-agent.md) and "What a grant
  covers" in `docs/guide.md`, at `main` ed2369db. The tools that no grant covers by name are
  `vimma_show` and `vimma_bookmarklet` (`ALWAYS_ASK`, `packages/vimma-core/src/agent/agent.ts`);
  the pay phrases are `PAY_PHRASES` in `packages/vimma-core/src/agent/agent-checkpoint.ts`.

## Design

1. **One start question that states what follows.** The first question of a session carries a
   second line, written by Vimma, that says what the agent may then do without asking and what
   it never does (behaviour 1), because the user decides once and must see at that moment what
   the decision covers. The keys stay `a`, `y`, `n` and `x`, so that no default key changes and
   a user who knows the question line answers as before. The task's wording comes from
   `vimma_plan` when that is the first call, quoted as the agent's claim, since Vimma cannot
   check it; `vimma-ctl mcp`'s instructions tell an agent to call it first, because in the
   measurement that wording told the user the most. Rejected: a dialog
   or a panel for the start question, because the line already has the anti-clickjacking rules
   of M4 and a second surface would need them again. Rejected: making every `y` a grant,
   because answering one call at a time is how a user watches an agent they do not trust yet.

2. **Token services are named in the start question.** The line lists the services whose token
   an agent's reads would use, and the first read asks nothing more, because a token reaches
   the user's real account, which the container does not isolate, so the user must see it; and
   the moment they decide is the start. A service that gets its token while a grant is in force
   asks once at its first read, since the start question did not name it. Rejected: keeping the
   question at the first read of every service, because it is a second question in every task
   that uses a service the user set up for agents.

3. **A payment is refused, not asked.** No answer lets an agent pay, in either mode and for
   every agent, Vimma's own included, because a question that can be answered yes is answered
   yes by habit, the cost of that mistake is money, and the user can press one button
   themselves. The checks that find a payment step are those of M33, narrowed by decision 4, so a page that
   shows card fields lets an agent read and fill other fields but not click. The agent keeps its grant and its other
   tabs, so a task that ends in a payment ends with the basket ready and the user at the last
   step. Rejected: a config key that turns the payment question back on, because the refusal is
   the one hard line that makes the rest of this spec safe to allow.

4. **Pay words alone are not a payment step.** A step is a payment step when the page shows a
   payment card field in any frame, or when the pressed control has a pay phrase and the page
   states a total (the amount M33's question quotes today). A pay phrase on a page with neither
   runs under the grant, because a refusal, unlike a question, cannot be answered, and the
   measurement (Research) found both of its payment questions on buttons that paid nothing: a
   `Place Order` that only opens the order form and a test form's `Submit order`. The total keeps
   the case that card fields miss, a shop with a saved card that pays from one button. A
   `Place Order` on a cart that states a total is therefore handed over one step early, which
   costs the user one key, while a refusal at every pay word would end tasks that only lead on.
   Rejected: card fields only,
   because a saved card pays with no card field on the page. Rejected: the words alone, as
   today, because each false match would end a task at a button that leads on.

5. **Forms and typed sends run under the grant.** A form with text or personal details, a fill
   that submits and a script's send of typed text run without a question in the default mode,
   because the threats they answer are bounded by other rules: the agent acts only as whoever
   signed in to the agent container, it cannot set a password, card or one-time-code field, it
   cannot pay, and each send shows a notice that names where it went. Sending a message to
   another person through a site signed in to there is allowed on the same terms, because the
   user signed in to that site in the agent workspace so that agents could use it. Rejected:
   asking once per site for the first send, because it brings back a question on most tasks and
   a habit of answering it. A form that the page's own script submits right after the agent's
   step, which the submission guard of M28 stops today, runs on the same terms, because the
   guard exists so that a send cannot pass the form question, and in the measurement it stopped
   a site's own sorting and filtering four times.

6. **A form that holds a secret is handed over.** A send whose form holds a non-empty password,
   card or one-time-code field, or a file, is refused and handed over, because only the user
   can have entered the value and the user is then at the page already: pressing the button
   costs them one key and removes the question. A form whose fields Vimma could not read is not
   treated as holding a secret, because a refusal on every form of a component library would
   stop tasks, and the agent could not have typed a secret into it.

7. **Writes through a service follow the same line as forms.** A write that does not read as
   irreversible runs under the grant, because a recorded service's write is the request the
   site's own form would send, and that form now runs under the grant. A write asks, with the
   question of M72, when its method is `DELETE` or its operation, address or a short value reads
   as deleting, removing, destroying, cancelling, revoking, transferring, archiving, merging,
   publishing, inviting or sending: the list M86 already uses to withhold `m`. A write that
   reads as paying is refused as a payment is. The pace (one a second) and the daily caps stay,
   and `write = false` in a service's file still refuses every write. In the mode `"sends"`
   every write asks as today, with `m` and its standing allowance. A write through a token
   service (the user's own API token, M72) runs under the grant on the same terms when the
   service's file says `write = true`, because the user both entered the token and turned writes
   on for that service, Vimma never sets `write = true` for a token service by itself, the start
   question names the service (decision 2), and an irreversible write still asks. Rejected:
   asking for every write of a token service, because the user already chose twice to let
   agents write there, and a question on each write is the habit-forming question this spec
   removes. (Since changed, at delivery 8: a write is read from its method, its operation's
   names, the path of its address and each short value of its body and query, and free text with
   spaces is not read, so that an issue titled `Pay the invoice` is not a payment; a write that
   pays has no tab to hand over, so its refusal tells the user by a notice and a `:mcp log` row
   instead of a hand-off; a token service's write runs only under the cover the start question
   gives it (below), so that the user has seen the service named; `:api set <name> write on` writes `write = true` also where the file
   has no `write` line, since that line is what lets a token service's writes run; a service
   still marked `proposed` asks; a batch runs under the grant only when each of its writes
   would; and the notices of a keep and of `write on` say what becomes of a write in the mode
   in force. A write also asks when its names, address or values name an order, a charge or a
   subscription, or the name of a field or query parameter names any of the listed words or
   makes something public, since an API moves money and changes visibility without a checkout's
   words; values are read in any case and run together; the end of the grant stops a write or
   a batch that ran under it; the questions of a proposal, a confirmation and a keep say which
   kept changes still ask, so that a keep is not agreed to on a promise of questions; and an
   agent without a grant makes no notice by a refused payment. A token service's writes run
   under a grant only when the start question named the service as one the agent may change
   things through (`and change things through github`), since `a` on a first read answers a
   question that says read; and a write or a batch that ran under a grant stops when that grant
   ends, is muted or is made again. Security.md M128.)

8. **A new public site does not ask in the default mode; the user's own hosts do.** An address
   the agent wrote, a fill and a service description on a public site outside the task run
   under the grant, because the question guarded what the agent had read from leaving in an
   address, and in the agent workspace that is what was opened or signed in to there; a
   followed link, which never asked, carries the same data. A host that is not public
   (`localhost`, a local name, a name under no public domain, an address of numbers: the test
   a plan's sites already pass, M109) still asks once, because a development server, a router
   or a printer trusts whoever reaches it and the container does not isolate the network. The
   redirect guard of M95 keeps a redirect from reaching a site the question would have asked
   about, so in the default mode it stops a redirect to such a host and no other; in the mode
   `"sends"` it works as today. `:mcp sites`, `[mcp] sites` and a plan's sites keep their
   meaning: in the default mode they matter for the user's own hosts only.

9. **`[mcp] ask` chooses between two modes.** `"start"` is this spec's behaviour and the
   default; `"sends"` keeps the questions of behaviour 14, because a user who signs in to mail
   or work accounts in the agent workspace, or who runs an agent they do not trust, has a real
   use for them, and the code and tests for them exist. The key is read from `config.toml`
   only, as `[mcp] sites` is (M107), so no agent, page or agent-role command can change it, and
   a change holds from the next question.
   Payments are refused in both modes. Rejected: a third mode that never asks, not even at the
   start, because the start question is what makes an agent's access the choice of the person using Vimma.
   Rejected: no key, with the questions deleted, because nothing would be left to fall back on
   for those accounts, and the careful mode costs little since it is today's code. Rejected:
   `"sends"` as the default, because the one question at the start is the point of this spec
   and a default that keeps every question would leave most users with them.

10. **A hand-off is a line that does not block.** `vimma_show`, a refused payment and a refused
    secret send use one mechanism (behaviour 7): a mark on the tab, a notice, a line the user
    may answer and a status bar count, because all three say "this tab is for you now" and the
    agent has nothing to wait for. The line opens under the rules of M4, and the view changes
    only on the user's `y`, which keeps what the show question protected: an agent cannot
    switch the user's view. A handed-over tab is locked against the agent's acting calls until
    the user has been there, so that an agent does not press or type in a page while the user
    enters a card number, and does not try a second route to the same step.

11. **A download after the agent's step is the agent's.** A download that starts in the tab an
    agent's step acted in, within 10 s of that step, runs under the grant as the agent's
    `vimma_download`, because pressing a download button is how most files are fetched, and the
    file gets the same quarantine, size cap, https rule and scan as one the agent opened by
    address. The step's result names the saved file or the reason for a refusal, because in the
    measurement an agent whose download was saved, and one whose download was refused, were told
    the same thing and could not report either. A dangerous file still asks with `!`. The window is 10 s so that a server which
    prepares a file has time to answer, while a download that a page starts on a timer of its
    own, or in a tab no step acted in, stays a page's own and asks. (Since changed, at delivery
    6: only the first download after a step is the step's, so that a page cannot turn one click
    into many files unasked; the 10 s count from the step's end; and a step's result waits up to
    5 s for the outcome, while a download not done by then is named again in a later result of
    the same agent once it is. Security.md M120.)

12. **Saves and scan results are notices.** A file the agent saves, and a file ClamAV could not
    fully scan or scanned with old definitions, are kept without a question and the notice says
    which (`saved "prices.csv" to ~/Downloads/vimma-agent`, `not fully scanned (ClamAV)`,
    `scanned with outdated definitions (ClamAV)`), because a download from the web already runs
    under the grant, a save is less than that (text of a checked type, under a checked name),
    and a user without ClamAV is asked nothing today for the same unscanned file. The rates of
    M75 (5 saves a minute, 50 a connection) stay. A file ClamAV flags is still deleted.

13. **The built-in agent follows the same rules.** A task sent with `Enter` is its grant, as
    today (M37), and the refusals, hand-offs and removals above hold for a conversation and for
    an agent CLI's ticket connection, because a second set of rules for one of the agents would
    be a way around the first. Its remaining questions wait without the ask timeout, as M74
    says; a hand-off line never blocks its task.

14. **No feature flag.** Deliveries 1 to 6 each change one behaviour that is complete by
    itself, and delivery 7 adds the config key and its default together, so `main` stays
    releasable after each, because no pull request leaves a question removed without the
    refusal that makes its removal safe: the payment refusal lands first.

15. **The first open reuses the idle tab.** `vimma_open` with no `tab` loads into the agent
    workspace's idle tab, because a user who switches to the agent workspace to watch a task
    should see the task in the tab that is there, and a blank tab left beside every task is
    the first unnecessary tab. Only a tab that has shown nothing but a blank or start page
    counts, so that no page of the user's and no history is replaced, and only in the agent
    workspace's own container, so that M2 and M24 hold unchanged. M6's "never in the
    foreground" becomes "never takes focus and never switches the workspace", since the idle
    tab may be the selected one of a window that shows the agent workspace. Rejected: reusing
    any tab the agent used before in an earlier session, because its page may be one the user
    kept open to read. (Since changed by [agent-main-tab](agent-main-tab.md) decisions 1 to 3:
    every open without `tab` loads into the session's main tab, which is the idle tab when the
    first open took it, because a model that leaves `tab` out otherwise adds a tab for each page.
    A tab the user opened still never becomes one.)

16. **Tabs are counted per session, and the count is capped.** Vimma records which tabs each
    MCP session opened, with core's `TabOwners` that Vimma's own agent already uses, and
    refuses an open past `[mcp] max_tabs`, because instructions alone do not hold an agent that
    loops or ignores them, and the 15 new tabs a minute of M3 still allow hundreds in an hour.
    The refusal names the open tabs and both ways on, so the agent can continue without the
    user. The default is 6 and the range 1 to 30, because 6 leaves room to compare several pages
    while a looping agent is stopped early, and a user who compares more raises it. Rejected: a
    default of 3, because a comparison of four shops would need the user to edit `config.toml`
    first. Rejected: no cap, only the count in each result, because the count is an instruction
    and instructions alone do not hold such an agent. Rejected:
    closing the oldest tab to make room, because the agent may still need it and Vimma cannot
    tell. Rejected: a question to the user at the cap, because this spec removes questions.

17. **Vimma closes what a session opened when the session ends.** The tabs are closed by Vimma,
    not left to the agent's last step, because an agent that crashes, is stopped or runs out of
    turns never takes that step. A tab handed to the user, the tab the user is looking at and
    the workspace's last tab are kept, so that a checkout left to pay is still there, nothing
    disappears under the user's eyes, and the next task finds an idle tab. An MCP session ends
    only once its two-minute reconnect window has passed, so that a suspended laptop does not
    lose a task's tabs. A task of a conversation of Vimma's own agent closes, when it ends, the
    tabs that task opened, except the one its agent used last, tabs handed to the user and the
    tab the user is looking at, and the next task of the conversation goes on in the kept tab,
    because a long conversation would otherwise pile tabs up to the cap, and the last page is the
    one a follow-up task most often needs. Rejected: closing nothing until the conversation is
    deleted, as before, because the tabs of finished tasks are the unnecessary tabs this section
    removes. (Since changed by [agent-main-tab](agent-main-tab.md) decision 7: the kept tab is
    the next task's main tab, so its first open loads there, unless the user starts the task from
    another tab of the conversation or the idle tab.)

18. **Only a session's own tabs are closed, by the agent or by Vimma.** `vimma_close_tab` and
    the close at a session's end act on the tabs that session opened and on no other, because
    the agent workspace is also where the user opens pages for agents and signs in for them,
    and today any MCP agent can close those. Reading and acting in such a tab stays allowed,
    since the user put it there for agents to use.

19. **A bookmarklet keeps asking.** Running one of the user's bookmarklets asks every time, in
    both modes, because a bookmarklet is the user's own code, may hold personal details (a form
    filler) that a page could steer the agent to run on a site of the page's choosing, and is off
    by default, so the question reaches only users who turned it on. Rejected: treating
    `[bookmarks] bookmarklets = "agent"` as a standing yes, because turning the tool on says
    which bookmarklets an agent may see, not on which page each may run.

20. **Routine steps are quiet.** In the mode `"start"` a step under a grant shows no notice
    (behaviour 20), because a user who hands a task over wants to be interrupted only for input or the end of a
    task; the log and the tab marks keep every step visible on request. A notice per step
    lasted seconds and named the tool, so a user watching a task of thirty steps read none of
    them, while the questions and hand-offs that need an answer drowned among them. The mark on
    the tab the agent acts in, the status bar's grant segment and `:mcp log` (M23, M100) say
    the same, and stay. Rejected: a count of steps in the status bar, because it tells the user
    nothing they would act on. In the mode `"sends"`, which a user picks to watch an agent
    closely, each step keeps its notice.

## Security and privacy

(Since changed, at delivery 7: a site whose page answers an agent's load from an address of the
user's own machine or network counts as one of the user's own hosts, whatever its name, because
a router's own name, a wildcard DNS name or a rebinding has a public suffix; the address is read
from the response, so a page reached through a proxy is judged by its name alone. Security.md
M117.)

**What this gives up.** In the default mode the user no longer sees, before it happens:

- the text and personal details of a form an agent sends, and where it sends them;
- the first address an agent writes on a site outside its task, which can carry what it has
  read;
- a file an agent saves or a download a button started;
- a write through a service that does not read as irreversible.

A page that steers the agent (prompt injection) can therefore make it post text on a site
signed in to in the agent workspace, sign up to a service without a password, or fetch an
address that carries text from another agent tab. Each is limited to the agent workspace's own
data and sign-ins.

**What keeps it safe.** None of these depends on the model behaving:

- **The agent workspace's container.** An agent reaches no tab, cookie or login of another
  workspace or a private window (M2, M24, M68), and pages there get no permission prompt, pop-up
  or other app (M10).
- **The payment refusal and the secret refusal** (behaviours 5 and 6), with M27's fill rule: an
  agent cannot spend money through a recognised payment step, cannot type a password, card
  number or one-time code, and cannot send a form that holds one.
- **The user's own hosts.** Addresses stay http or https (M6); an address or a fill on
  `localhost`, a local name or an address of numbers still asks once, a redirect there is
  stopped (behaviour 12), and a service never calls a local address (M69).
- **Untrusted-content delimiters.** Page text, titles, element lists and API replies reach the
  model marked as untrusted, in delimiters a page cannot close (M7, M21, M31), and the
  instructions tell the agent to stop and tell the user when a page addresses it.
- **Rates and caps.** 15 new tabs and 60 page loads a minute, 30 clicks and fills, the queue of
  4 and 16, the download size cap, the save rates and a service's daily caps (M3, M20, M32, M75)
  hold a looping agent whatever it was allowed.
- **Visibility.** The tab mark and `◇ claude-code working here` (M100), the grant's status bar
  segment and `:mcp log` (M23) show where an agent works and what it sent; in the mode
  `"sends"` a notice for every granted call does too (decision 20).
- **One key ends it.** `ctrl+b shift+a` with nothing waiting, `:mcp revoke` and `:mcp off` end
  every grant (M5, M64).
- **The mode `"sends"`** for a user who wants the questions back, with the redirect guard.

**What is not covered,** and was not before: a checkout Vimma does not recognise (no card field
shown and a button worded otherwise) runs under the grant; a page's delete button is not
recognised as a delete; a total is the page's own claim. New with this spec: a pay-worded button
on a page that shows no card field and states no total runs (decision 4), because a refusal at
every pay word would end tasks at buttons that lead on.

**Tabs.** Reusing the idle tab, the cap and the closes give an agent nothing it lacks today,
and take away its closing of the user's tabs. The idle tab is chosen by Vimma, in the agent
container only, and only when it has shown no page, so no agent reaches a tab, a history entry
or a cookie through it that M2 kept from it. Which tabs a session opened is recorded by Vimma
from its own `addTab` and the tab's opener, never from anything the agent says.

**Rule changes** in `docs/security/12-agents-mcp.md`, each made by the delivery that changes the
behaviour. New rules take the next free numbers at that time; they are lettered here so that
parallel work cannot collide with them.

| Rule                 | Change                                                                                                                                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| M23                  | In the mode `"start"` a call under a grant shows no notice (decision 20); its `:mcp log` row and the tab mark of M100 stay.                                                                                                                            |
| M1                   | The list of what always asks becomes M13, M63, M73, the irreversible writes of M72 and M89, and a page's own download of M11. The first question's second line is required text.                                                                       |
| M11                  | A download within 10 s of a granted step in the same tab is that agent's; any other still asks as a page's.                                                                                                                                            |
| M13                  | The questions for a failed, partial or outdated scan become notices; the `!` questions stay.                                                                                                                                                           |
| M19                  | Under a grant `agent-show` asks nothing and never changes the view: it raises a hand-off (new rule B). Without a grant it asks as M1 says.                                                                                                             |
| M28, M97             | In the mode `"start"` a consequential submission and a typed send run under a grant, but for a secret (new rule C). In `"sends"` they stand as written. The payment clause moves to A.                                                                 |
| M33                  | Replaced by new rule A: the same detection, a refusal in place of the question.                                                                                                                                                                        |
| M37, M74             | A conversation's grant covers what an MCP agent's does; the checkpoints that wait untimed are those that remain.                                                                                                                                       |
| M70, M71             | The first read with a token asks nothing when the start question named the service.                                                                                                                                                                    |
| M72, M85, M86, M89   | In the mode `"start"` a write asks only when it reads as irreversible. In `"sends"` they stand as written. A write that reads as paying is refused under A in both.                                                                                    |
| M75, M106            | A save asks nothing under a grant; names, types, sizes, rates and the folder are unchanged.                                                                                                                                                            |
| M94                  | A recording's start asks nothing under a grant; its counts, the `n` that holds for a site and its end are unchanged.                                                                                                                                   |
| M95, M96, M107, M109 | In the mode `"start"` the site question and the redirect guard apply to the user's own hosts only, and a plan under a grant asks nothing. In `"sends"` they stand as written.                                                                          |
| New A                | A payment step **must** be refused for every agent, in every mode, before anything is asked, and **must** raise a hand-off; no answer, grant, allowance or config key allows it.                                                                       |
| New B                | A hand-off **must** be drawn by Vimma outside the page, open its line only under M4, change the view only on the user's `y`, block no agent call, and lock the tab as behaviour 7 says.                                                                |
| New C                | A send whose form holds a non-empty password, card or one-time-code field, or a file, **must** be refused for every agent and raise a hand-off.                                                                                                        |
| M6                   | An open with no `tab` uses the idle tab of the agent container when there is one; "never in the foreground" becomes "never takes focus and never switches the workspace".                                                                              |
| New E                | `agent-close`, and Vimma's close at a session's end, **must** act only on a tab that session opened, the idle tab it started in, or a tab opened from one of those; never on a tab the user opened or gave, or another session's.                      |
| New F                | A session **must not** hold more than `[mcp] max_tabs` tabs it opened; the open past it is refused before anything is asked.                                                                                                                           |
| New G                | When a session ends, Vimma **must** close the tabs it opened, but for a tab handed to the user while its hand-off holds, a tab selected in a window that shows the agent workspace, and the workspace's last tab, which is loaded with the start page. |
| New D                | `[mcp] ask` **must** be read only from `config.toml`, take only `"start"` or `"sends"`, fall back to `"sends"` on any other value, and never be set by an agent, a page or a command.                                                                  |

The change is security-sensitive throughout: each delivery updates `docs/security/` and is
reviewed by a session that did not write it.

## Tests

Written first and seen to fail. Vitest in `packages/vimma-core/test/`:

- `agent-prompt.test.ts`: `the first question states what a grant allows and what an agent never does`;
  `the start question quotes a plan's task as the agent's claim`;
  `the start question names the token services, three at most`;
  `a hand-off line offers y and n only and names the tab`.
- `agent-start-question.test.ts` (delivery 7): the second line, the token services in it, the
  notice after `a` and `routine steps are quiet in the mode start`.
- `agent-gate.test.ts`: `a payment step is refused with and without a grant, and no answer allows it`;
  `property: no sequence of answers runs a payment step`;
  `a hand-off blocks no call and makes, lengthens or ends no grant`;
  `in the mode start a form with text runs under a grant`;
  `in the mode sends a form with text asks as before`;
  `a save and a recording's start run under a grant`;
  `a read with a token named at the start asks nothing more`;
  `a token added during a grant asks once`.
- `agent-checkpoint.test.ts`: `a pay phrase on a page with no card field and no total is not a payment step`;
  `a pay phrase with a stated total, and any click on a card page, are`;
  `a form holding a non-empty password, card, one-time-code or file field is a secret send`;
  `an empty password field is not`.
- `api-allowance.test.ts`: `a write that reads as irreversible asks under a grant; another runs`;
  `a write that reads as paying is refused`.
- `config.test.ts`: `[mcp] ask takes start and sends, and anything else is sends with a warning`;
  `[mcp] max_tabs takes 1 to 30 and defaults to 6`.
- `agent-owners.test.ts`: `an MCP session owns the tabs it opened and those opened from them`;
  `the idle tab a session started in is its own`;
  `property: no sequence of opens and closes makes a session own a tab the user opened`.

Mochitests in `tests/browser/`:

- `browser_vimma_mcp_handoff.ts` (new): `test_a_pay_button_is_refused_and_the_tab_handed_over`;
  `test_card_fields_refuse_a_click_and_allow_a_fill`;
  `test_the_handover_line_switches_only_on_y`;
  `test_a_handed_over_tab_refuses_the_agents_clicks_until_the_user_was_there`;
  `test_a_form_with_a_typed_password_is_handed_over`;
  `test_show_under_a_grant_returns_at_once_and_marks_the_tab`;
  `test_the_built_in_agent_is_refused_a_payment_too`.
- `browser_vimma_mcp_tabs.ts` (new): `test_the_first_open_loads_into_the_idle_tab_and_adds_none`;
  `test_a_tab_that_showed_a_page_is_not_idle`;
  `test_a_conversation_gets_the_idle_tab_in_its_own_container`;
  `test_an_open_past_max_tabs_is_refused_and_names_the_open_tabs`;
  `test_a_session_that_ends_has_its_tabs_closed_after_the_reconnect_window`;
  `test_a_reconnect_within_two_minutes_keeps_the_tabs`;
  `test_a_handed_off_tab_and_the_selected_tab_are_kept`;
  `test_the_last_tab_is_blanked_not_closed`;
  `test_an_agent_cannot_close_a_tab_the_user_opened`;
  `test_the_users_tabs_survive_a_sessions_end`;
  `test_ending_a_grant_closes_nothing`.
- `browser_vimma_mcp_checkpoint.ts`: `test_a_form_with_text_runs_under_a_grant_in_the_mode_start`;
  `test_a_form_with_text_asks_in_the_mode_sends`;
  `test_a_typed_send_runs_under_a_grant_in_the_mode_start`;
  `test_a_select_that_submits_its_form_runs_under_a_grant_in_the_mode_start`;
  `test_place_order_with_no_card_field_and_no_total_runs`.
- `browser_vimma_mcp_agent_grants.ts`: `test_the_first_question_says_what_the_grant_allows`;
  `test_a_new_public_site_asks_nothing_in_the_mode_start`;
  `test_a_local_host_asks_once_in_the_mode_start`;
  `test_a_redirect_to_a_local_host_is_stopped_in_the_mode_start`;
  `test_a_redirect_to_another_site_is_stopped_in_the_mode_sends`.
- `browser_vimma_mcp_ask_start.ts` (new, delivery 7): `test_the_first_question_says_what_the_grant_allows`;
  `test_a_new_public_site_asks_nothing_in_the_mode_start`;
  `test_a_local_host_asks_once_in_the_mode_start`;
  `test_a_redirect_to_a_local_host_is_stopped_in_the_mode_start`;
  `test_a_plan_under_a_grant_asks_nothing_in_the_mode_start`;
  `test_a_call_under_a_grant_shows_no_notice_in_the_mode_start`. The tests of the site questions
  in `browser_vimma_mcp_agent_grants.ts` named above are in this file.
- `browser_vimma_mcp_downloads.ts`: `test_a_download_after_the_agents_click_is_the_agents`;
  `test_the_steps_result_says_where_the_file_was_saved_or_why_it_was_refused`;
  `test_a_download_no_step_started_still_asks`;
  `test_a_failed_scan_keeps_the_file_and_says_so`;
  `test_a_dangerous_file_still_asks_with_a_bang`.
- `browser_vimma_api_*`: `a_write_runs_under_a_grant`; `a_delete_asks_under_a_grant`;
  `a_save_as_asks_nothing_under_a_grant`; `a_recording_starts_under_a_grant`.
- `browser_vimma_security_invariants.ts`: `no_agent_answer_or_config_runs_a_payment_step`.

E2e in `tests/e2e/`: `agent-one-question`, a scenario on fixture pages that grants at the first
question, searches by a form, opens a second site, downloads from a button, saves a file and
presses a pay button, and asserts one question, one hand-off line and the `▲` tab mark, that the
agent workspace never held more than one tab during the task, and that after the agent quits
only the handed-off tab is left, with
screenshots of the start question and the hand-off line in the Omarchy theme and a stock theme.

## Docs and changelog

- `docs/guide.md`: "What a grant covers" and "Checkpoints: sending a form and paying" are
  rewritten around the start question, the hand-off and `[mcp] ask`; "Answering an agent",
  "Showing you a page", "What asks", "Saving to a file", "Downloads from the agent workspace",
  "An agent's plan", "Sites every task starts with" and "What Vimma protects, and what it does
  not" follow; "Features at a glance" says that an agent asks once and never pays.
- `docs/guide.md`, also: "The agent's tabs", "What Vimma protects, and what it does not" and
  "Ending an agent's access" say where an agent starts, how many tabs it may hold and what is
  closed when it ends; `docs/limits.md` names the cap.
- `docs/config.md` and `defaults.toml` (generated): `[mcp] ask` and `[mcp] max_tabs`.
- `docs/security/12-agents-mcp.md` and the built-in agent's page: the rule changes above.
- The MCP instructions (`tools/vimma-ctl/src/mcp/instructions.rs`) and the built-in agent's
  system text (`npm run gen-agent-tools`): what asks, and what to do at a hand-off.
- "Since changed" notes in the implemented specs named under the status line.
- Changelog lines, from the commits: `feat(agent): an agent asks once when its task starts`;
  `feat(agent): an agent never pays, and leaves a payment step to the user`.

## Delivery

Each is one pull request with its tests, docs and security rules, reviewed by a fresh session.

1. **The payment refusal and the hand-off.** New rules A and B; the tab mark, the line, the
   status bar count and the lock. Both modes. It comes first, so that no later delivery removes
   a question while a payment can still be answered yes.
2. **Tabs.** Behaviours 15 to 19, M6 and new rules E, F and G: the idle tab, the per-session
   count and `[mcp] max_tabs`, the close at a session's end and `vimma_close_tab` on a session's
   own tabs only. It follows delivery 1 because the close keeps a handed-off tab.
3. **Secret sends are handed over.** New rule C.
4. **`vimma_show` as a hand-off** under a grant (M19).
5. **Saves, scan results and recordings without a question** (M13, M75, M94, M106).
6. **Downloads after the agent's step** (M11).
7. **`[mcp] ask` and the start question.** The key, the first question's second line and the
   token services in it, and in the mode `"start"`: forms, typed sends, new public sites, plans and the
   first token read without a question. The default becomes `"start"` here, with the guide's
   rewrite, the instructions and the e2e scenario.
8. **Writes through a service** (decision 7), token services included.

The last of these sets this spec to `implemented`.

## Open questions

None. The questions this spec raised are answered in decisions 4, 7, 9, 16, 17 and 19.

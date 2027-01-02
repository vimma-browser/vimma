# Spec: agent-task-sites

Status: implemented · Area: `packages/vimma-core/src/agent/` (`task-sites.mjs` new, `agent.mjs`,
`agent-prompt.mjs`); `src/browser/base/content/vimma/` (`ctl/agent-sites.mjs` new,
`ctl/agent-commands.mjs`, `ctl/AgentAct.sys.mjs`, `host/AgentGate.sys.mjs`, `host/agent-ui.mjs`,
`agent/AgentChat.sys.mjs`, `actors/AgentActors.sys.mjs`, `actors/VimmaChild.sys.mjs`,
`actors/agent-page.mjs`, `actors/agent-fields.mjs`, `search/SearchHost.sys.mjs`) · Upstream
patches: none · ADR: [ADR-019](../adr/019-agents-over-mcp.md) (unchanged). No new dependency,
pref or feature flag.

Issue: [#2039](https://github.com/vimma-browser/vimma/issues/2039)

Since changed: in the default mode `[mcp] ask = "start"` the site question and the redirect guard apply only to the user's own hosts (local names, addresses of numbers, names under no public suffix); `ask = "sends"` keeps them for every site ([agent-one-question](agent-one-question.md) behaviours 3, 12 and 20, decisions 9 and 20, security.md M117, [#2625](https://github.com/vimma-browser/vimma/issues/2625)).

Changes [vimma-mcp](vimma-mcp.md) decision 12 and [mcp-grants](mcp-grants.md) G1 (what a grant
covers), [mcp-drive](mcp-drive.md) D2 (the show question) and
[mcp-checkpoints](mcp-checkpoints.md) C3 (the pay question), which are implemented and keep their
text with a "Since changed" note. This spec's decisions are "T1", "T2", and so on. Security rules:
[§12](../security/12-agents-mcp.md) M95 and M96.

## Summary

Reading the web stays free, and writing to a new site asks once. Under a grant, an address an
agent writes itself to a site its task has not used asks the user once for that site; `y` adds
the site to the task until the grant ends. A task starts with the sites the user named or gave
it, the sites of the services in `apis/` and the default search engine, so a shop the user names
asks nothing more. A link the page offers is followed without a question, as before. The show
and pay questions say when the page is on a site the task has not used, and when it asks for a
password or a payment card.

## Problem

- **An address is text the agent wrote.** Under a grant, every `vimma_open` runs unasked: a grant
  is a grant to fetch any http or https address ([§12](../security/12-agents-mcp.md),
  mcp-grants). An agent can put anything it has read into an address's path, query or host
  labels, so what a task holds could reach any site with nothing but a notice afterwards. Page
  text is untrusted and can ask an agent to open an address; the instructions tell agents not to
  follow it, which no browser can check.
- **The same holds for text an agent types.** A fill on a page of any site, and the download of a
  description a proposal names, run unasked under a grant.
- **The show and pay questions name the page, not how it came to be there.** Asked to show a page
  or to pay, the question names the tab and the site, but not whether the task ever meant to be
  on that site, nor that the page asks for a password or a card.

## Behaviour

1. A task's sites are registrable domains (eTLD+1, the host itself for an address). Without a
   grant nothing changes: every call asks as before (M1).
2. Under a grant, `vimma_open` (into a new tab or an agent tab), `vimma_fill` without `submit`
   (once for each site of the frames it types into, an about:srcdoc or about:blank frame by the
   site of its document's principal), and the description download of `vimma_api_propose` ask
   when their site is not the task's:

   `◇ claude-code wants vimma_open: https://`**`new.example`**`/path?q=… · a site this task has not used   y allow this site · n deny`

   `y` runs the call and adds the site for the rest of the grant: the calls of that site waiting
   behind it run, and later ones run unasked. `n` denies it; `x` is a plain no; `a` and counts
   answer nothing. Its notice: `◇ claude-code: new.example is one of this task's sites until the
grant ends`.

3. Not asked: following a link the page offers (`f`, a click on a link), back, forward, `gu`,
   `gU`, reloads, and any call on a page of a task site.
4. A redirect of a load the agent addressed itself, to a site that is neither the one it
   addressed nor the task's, is stopped before the redirect's request is sent. A `vimma_open` that waits for
   its page (`elements` or `read`) fails with `Vimma stopped a redirect to <host>, a site this task
has not used; open that address with vimma_open to ask the user`; every such stop is a `:mcp
log` row (`stopped`, `redirect`).
5. The show question and the pay question add, in the warning colour, ` · a site this task has
not used` when the page's site is not the task's under a grant, and ` · asks for a password`,
   ` · asks for a payment card` or both when a frame of the page shows such a field.

## Research

Read at `origin/main` `d2c6328f`, Firefox 161.0.1.

- `AgentQueue` (`packages/vimma-core/src/agent/agent.mjs`) already keeps, per connection, a set of
  allowance keys made under the grant in force and ended with it (`allowed`, mcp-consequence K5):
  a request with `always` and `covered: "<key>"` runs under the grant when the set holds the key,
  and asks otherwise; `a` on a form checkpoint adds its key and releases the waiting requests with
  the same key.
- The site of a tab is `Services.eTLD.getBaseDomain` of its URI (`siteOfTab`,
  `ctl/agent-tabs.mjs`), which the form allowance already uses.
- A redirect is handled after its response is examined: `nsHttpChannel::ProcessResponse`
  (`netwerk/protocol/http/nsHttpChannel.cpp`) notifies `http-on-examine-response`
  (`http-on-examine-cached-response` for a cached one, `http-on-examine-merged-response` for a
  304 that confirms one), then `ContinueProcessResponse1` processes
  a 3xx, so a request cancelled by an observer of that notification never follows its
  `Location`. A top-level document load's redirect target, opened by the parent's
  `DocumentLoadListener`, was not seen by an `http-on-opening-request` observer in a browser
  test, so the guard does not rely on it.
- The built-in agent's conversations keep the user's messages (`c.stored`, kind `user`).

## Design

**T1. The principle: reading is free, writing to a new site asks once,** because an address, a
filled field and a proposed description are the agent's own bytes, while a link the page offers
carries none of them. Asking for every new site, links included, was rejected: a shop reaches its
payment provider and a sign-in provider by links (one or two more questions a shop), and research
across sites reaches most of them by links (five to ten more), to stop only the few bits a choice
among a page's links can carry, which the load rate already slows. A notice alone was rejected:
it tells the user afterwards, when the request has been sent.

**T2. A task starts with:** the hosts in the user's own messages of a conversation (an address, a
bare name such as `shop.example`, an e-mail address's domain; at most 64 a message), because the
user named them; the sites of tabs the user gave a conversation (`P`, `:agent give`), because those
are the tabs meant for the task; the sites of the services in force for the connection in `apis/` (a recorded
service's site, the host of `base`, each of `sites`), because the user kept them; and the site of
the default search engine's results, because a search sends words to the search engine set as the
default, and leaving it out would add a question to most tasks. An agent's reply, page text and a
followed link never add one, since each could be steered by a page. These live with the
conversation (`ctl/agent-sites.mjs`), and end when it closes.

**T3. The user's yes adds** the site of the address each question the user answers yes
showed, with or without a grant, for as long as the connection lasts (an MCP agent's session, a
conversation), because the user saw that address: an MCP agent's first open or read of the
shop's page, answered `y` or `a`, makes the shop the task's. A show's or a checkpoint's yes adds
nothing, since it is a yes to look at a page or to send one step, not to let the agent write to
that site. A site question's `y` is an allowance key `site:<site>` of the gate's `allowed` set
(mcp-consequence K5), so it ends with the grant and is never parked for a reconnect. The sites of
the other tabs a connection sees when its grant is made are not added, because an earlier link
the page offered may have taken a tab to any site; an MCP agent whose first call lists its tabs
asks once for the shop. A conversation's `Enter` makes its grant anew and so ends its site
questions' allowances, as it ends its form allowances; the hosts the user named, the tabs the
user gave and the addresses answered yes stay. Everything is held in memory only.

**T4. The check runs in the browser,** in `agent-commands.mjs` before the gate is asked
(`askAddress`): a call whose site is not the task's goes to the gate with `always` and
`covered: "site:<site>"`, so the queue asks it under any grant until the key is held. A call that a
grant let run without its own question (a grant made while it waited, or released by another
answer) asks for its site then, so no off-task address runs unseen.

**T5. The question is one `y` or `n`,** because a site allowance must not hide behind the habit of
`a`: `a` and counts answer nothing on it, `y` adds the site (the gate answers it as K5's `here`
with the site's key), and `x` is a plain no, as on every question that makes no grant. A fill names
the site it types into in bold; an open and a proposal show the whole address with its host in
bold, as before.

**T6. A redirect is the server's choice, not the agent's,** but the agent chose the first address,
and a redirector on a task site would otherwise forward its query to any site unasked. The guard
watches the tab's load from the open until its first document arrives (30 s at most), only under a
grant, and only the 3xx responses of top-level document requests (from the network, the cache, or
a cached redirect confirmed by a 304); a redirect within the same site
(`www.` to the bare name, http to https) passes. Script redirects and meta refreshes are new loads
of the page's own, which the page offers, and are not watched.

**T7. The show and pay questions warn,** because they are where the user is handed a page to
type a password or a card into, and a password manager's refusal to fill on the wrong site does
not protect a card typed by hand. The fields are judged by each frame's child: a shown input of
type `password` or with a `*-password` autocomplete, and the payment card fields of
mcp-checkpoints C6. A frame that does not answer in 5 s adds nothing, since the words warn and no
step waits on them.

**T8. `[mcp]` gets no switch for this,** because a switch back to unasked writes is a way to turn
the rule off that a page's text could ask the user to use; the friction measured below is one
question in the case it targets.

## Friction

Measured with the scripted model of the browser tests (`browser_vimma_agent_task_sites.js`): a
weekly shop in Vimma's own agent that searches the shop by address and opens a product.

| Task                                                        | Questions before | After |
| ----------------------------------------------------------- | ---------------- | ----- |
| The user's message names the shop                           | 0                | 0     |
| The agent writes the shop's address itself (no site named)  | 0                | 1     |
| An MCP agent whose grant came on a read of the shop's tab   | 0                | 0     |
| A link the page offers to another site (a payment provider) | 0                | 0     |

The pay question and the form questions of the shop are unchanged.

## Security and privacy

- What stays open: a choice among the links of a page leaks a few bits per load; a redirector or
  reflector on a task site that transforms what it forwards, or redirects by script, a meta
  refresh or a `Refresh` header, or through a service worker's synthetic redirect; text sent to
  the task's own sites, searches included; clicks on an off-task page's own controls, and a form
  there that sends only numbers or the page's own choices (mcp-consequence K2's harmless form);
  hosts in text the user pastes into a message, which count as named. Each needs a
  payload written for the site at hand. A page that sends a field as it changes is
  [mcp-forms](mcp-forms.md) F17's, unchanged here.
- The registrable domain is the unit, as for K5: a site's subdomains are one site.
- Nothing is written to disk; the task's sites end with the grant or the conversation.

## Tests

### Vitest (`packages/vimma-core`)

- `test/task-sites.test.ts`: the hosts of a message (T2); the queue's `allow` and `allows`, under
  a grant only and ended with it, and `here` on a site key releasing the same site's calls (T3,
  T4); the site question's line, hint and keys, and its notice (T5); the show and pay words (T7).

### Mochitests (`tests/browser/`)

- `browser_vimma_agent_task_sites.js`: the two weekly shops of the Friction table; an MCP agent's
  open of a new site under a grant (asked once, `y` adds it, `n` denies, the page whose question
  made the grant is the task's, another tab there at the grant is not); no grant asks as before; a redirect to another site stopped and logged (T6); a
  fill on a new site asks, a fill in an about:srcdoc frame by its page's site; the show question's words (T7); the default search engine's site.

## Docs and changelog

`docs/guide.md` (the agent section: what a grant still asks), `docs/security/12-agents-mcp.md`
(M95, M96, the mcp-grants paragraph), "Since changed" notes in the specs above.

## Delivery

One pull request.

## Open questions

None.

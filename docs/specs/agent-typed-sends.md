# Spec: agent-typed-sends

Status: implemented · Area: `packages/vimma-core/src/agent/agent-prompt.mjs`;
`src/browser/base/content/vimma/` (`ctl/agent-commands.mjs`, `ctl/AgentAct.sys.mjs`,
`actors/AgentActors.sys.mjs`, `actors/agent-page.mjs`, `actors/agent-fields.mjs`) · Upstream
patches: none · ADR: [ADR-019](../adr/019-agents-over-mcp.md) (unchanged). No new dependency,
pref or feature flag.

Issue: [#2042](https://github.com/vimma-browser/vimma/issues/2042)

Since changed: in the default mode `[mcp] ask = "start"` a typed send runs under a grant, but for a button or key beside a secret the user entered (M116), which asks every time; `ask = "sends"` keeps this spec as written ([agent-one-question](agent-one-question.md) behaviours 3, 12 and 20, decisions 9 and 20, security.md M117, [#2625](https://github.com/vimma-browser/vimma/issues/2625)).

Changes [mcp-forms](mcp-forms.md) F17 and [mcp-consequence](mcp-consequence.md) K2 and K5, which
are implemented and keep their text with a "Since changed" note. This spec's decisions are "Y1",
"Y2", and so on. Security rule: [§12](../security/12-agents-mcp.md) M97.

## Summary

Many pages have no form: their fields are sent by a button's script. Under a grant, a click on
such a button after the agent typed text or personal details into the page now asks as a form
that sends them does, showing what was typed, with `a` for that button on that site. A search
field and a small quantity stay unasked, as in a form, and so does a click with nothing typed.

## Problem

- **A form asks; the same fields without a form do not.** Under a grant, a form that sends text
  or personal details asks (mcp-consequence K2), but a click on a button that is not a form's
  submit button is an ordinary click. An account page whose "Save" button sends its fields by
  script, or a review box whose "Post" button does, runs unasked after a fill, and mcp-forms F17
  lists it as not covered.
- **The pay question does not show it.** A delivery address changed this way is not on the pay
  question, which names the site and the total.

## Behaviour

1. Each document remembers the fields the agent's fills set there, and the value each had when
   a click the user allowed with it ran.
2. A `vimma_activate` click on a button that submits no form, or on a link that leads to no
   other document (`javascript:`, or the same page with another fragment), that is not a payment
   step, asks as a checkpoint, also under a grant, when the document of the element holds such a
   field whose value is not empty and not the one already allowed, and which holds free text (a
   textarea, an editable element, or a text-like input other than `type=search`, whose value is
   not a quantity of at most three digits) or a person's identity, contact or address; also when
   the page does not say what its fields hold:

   `▲ claude-code wants to send what it typed: "Save" on `**`shop.example`**`  street "Example St 1"   y send it · a always here · n stop`

3. `y` runs the click, and the values it showed count as allowed, so another click while they
   stay the same does not ask; `n` stops it and allows nothing, so the next such click asks
   again; under a grant, `a` allows that button (its text) on that site for the rest of the
   grant, as K5's `a` on a form does. Without a grant the question has `y` and `n`. A fill that
   comes while the question waits makes the click refuse to run after the yes, and the next click
   shows the new text.
4. A click with nothing typed, with only a search's words or a quantity, or on a clickable that
   is neither a button nor such a link (an option of a suggestion list, a tab), runs under the
   grant as before.

## Research

Read at `origin/main` `d2c6328f` with [agent-task-sites](agent-task-sites.md) on top.

- A form's fields are marked `text` and `identity` by `sentFieldsOf` (`actors/agent-fields.mjs`),
  and `isConsequential` and `mayAllowHere` (`packages/vimma-core/src/agent/agent-checkpoint.mjs`)
  judge them: the same functions judge what was typed here, so a form and a script-sent click ask
  for the same values.
- Form autofill's address heuristics (`FormAutofillHeuristics.getFormInfo`) take a form-like of a
  field with no form too (`AutofillFormFactory.createFromField`).
- A fill is set by the frame's child after its reply (`#agentFillField`, `actors/agent-page.mjs`),
  which can keep the element it set; one child serves one document, so the memory ends with it.

## Design

**Y1. The fields are remembered by the document's child, and judged at the click,** because what
counts is what the page's script can read when the button is pressed, and the page may change a
field after the fill. The judgement is K2's for a form's fields, with the same caps, so a page
cannot avoid the question by dropping its `<form>`. Boxes and options a click sets are choices,
not typed text, and are left out, as a basket's quantity selector is.

**Y2. It is a checkpoint,** because it sends text or personal details the user has not seen, as a
form does: `▲`, one `y` or `n` that makes no grant, and the values shown as the form's question
shows them. The site is the tab's, since a script sends from the page the user would look at.

**Y3. `a` allows the button on the site,** with the form allowance's key (K5) made of the site,
`script` for the method, the page's address without its query, and the button's text, because a
task that saves an address on one page usually saves it more than once; a value cut short, as on a
form, offers no `a`. (Since changed: like a form's, the allowance covers 50 sends;
[mcp-form-count](mcp-form-count.md) FC1.)

**Y4. A yes allows the values it showed,** because the user judged them; a new value after it is
new text and asks. The child keeps each field's allowed value, and the click names the
generation of the fills its question showed: a fill after the question makes the child skip the
press, checked when the click arrives and again just before it, so a yes never sends text the
user did not see. A no allows nothing, so the agent cannot get past the question by clicking
again. Another button that sends the same allowed values does not ask again: tying a yes to its
button would ask again on every page that saves with one button and confirms with another, for
values the user already saw.

**Y5. Buttons and script links of the clicked element's document,** because a script reads the
fields of its own document and pages send from buttons and from links that lead nowhere
(`href="#"`, `javascript:`); a frame of another site cannot read them. A link to another document
is followed or clicked under M29 and is left out, as are other clickables (an option of an address
suggestion list, a tab), since asking for every pick after typing a street would cost a question
at each step of an address form while such a pick sends nothing of its own.

## Friction

| Task (under a grant)                                             | Questions before | After |
| ---------------------------------------------------------------- | ---------------- | ----- |
| Search by address (vimma_open), add to basket, pay               | 1 (pay)          | 1     |
| Type a search into a `type=search` box and press its script's Go | 0                | 0     |
| Set a quantity of 2 and press Add                                | 0                | 0     |
| Type a delivery address into a script-sent account page, Save    | 0                | 1     |
| The same page saved again after `a`                              | 0                | 0     |
| Pick a suggestion under a typed street                           | 0                | 0     |

## Security and privacy

- What stays open: a page that sends a field as it changes or loses focus, before any click; a
  selection among saved addresses, which types nothing; a script that sends from a link to another
  document, from a clickable that is not a button, or on a hover; a click in another document of
  the same site; another button that sends values the user already allowed; text the user typed.
  Each is listed in M97.
- Nothing is kept beyond the document: its child's memory goes with it.

## Tests

### Vitest (`packages/vimma-core`)

- `test/typed-sends.test.ts`: the question's line, hint and keys, its notice, and which typed
  values are consequential (Y1-Y3).

### Mochitests (`tests/browser/`)

- `browser_vimma_agent_typed_sends.js`: an MCP agent under a grant: a click with nothing typed
  runs; after a fill of a street it asks, `n` stops it and asks again, `a` allows the button and
  the next save runs unasked; a search field's and a quantity's clicks run; a note asks once and a
  yes allows it; a script link asks; a fill while the question waits makes the yes click nothing,
  and the next click shows the new text. Vimma's own agent asks the same.

## Docs and changelog

`docs/guide.md` (what a grant still asks), `docs/security/12-agents-mcp.md` (M97, M28's "not
covered"), "Since changed" notes in the specs above.

## Delivery

One pull request.

## Open questions

None.

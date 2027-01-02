# Spec: mcp-form-count

Status: implemented · Area: `packages/vimma-core/src/agent/` (`agent.mjs`, `agent-prompt.mjs`,
`agent-checkpoint.mjs`, `task-sites.mjs`) · Upstream patches: none · ADR:
[ADR-019](../adr/019-agents-over-mcp.md) (unchanged). No new dependency, pref or feature flag.

Since changed: a click on a purchase's last step (FC2) is refused, not asked with `y pay · n stop`,
and only where the page states a total or shows a card field
([agent-one-question](agent-one-question.md) behaviour 5 and decision 4, security.md M111).

Changes [mcp-consequence](mcp-consequence.md) K5 (how long `a` on a form lasts) and K6, and
[mcp-checkpoints](mcp-checkpoints.md) C6 (the pay phrases), which are implemented and keep their
text with a "Since changed" note; [agent-typed-sends](agent-typed-sends.md) Y3 uses the same
allowance. This spec's decisions are "FC1" and "FC2". Security rules:
[§12](../security/12-agents-mcp.md) M28, M33 and M97.

## Summary

`a always here` on a form's question now covers the next 50 sends of that button on that site,
as the write allowance `m` is counted, instead of every send until the grant ends; the next one
asks again and offers `a` again. More words of a purchase's last step make a click ask as
paying, in the six languages of the list.

## Problem

- **One answer stood for a whole session.** A grant can last hours, and `a` on a form let that
  button on that site send every later form of the grant without a question, whatever text or
  personal details each carried. The write allowance `m` already had a count (agent-apis
  behaviour 39); the form allowance had none.
- **Some last-step buttons did not ask.** A checkout with a saved card shows no card field, so
  the button's words are the only signal; a button worded `Place my order`, `Bestellung
abschicken` or `Slutför beställning` matched no phrase of the list and ran under the grant
  like any other click.

## Behaviour

1. After `a` on a form's question, under a grant, the same button on the same site sends 50
   more times without a question; the 51st asks as before and offers `a` again, which starts a
   new count of 50. The notice says `allowed "Add to basket" on shop.example for 50 sends in this
grant`. A new grant starts with no allowance, as before.
2. A click on a button whose words are those of a purchase's last step (FC2) asks as paying,
   with `y pay · n stop`, under any grant.
3. A button that only leads to a checkout (`Checkout`, `Zur Kasse`, `Siirry kassalle`) does not
   ask by its words, as before.

## Research

- The write allowance `m` counts its writes, 10 by default and at most 50 for a recorded
  operation (agent-apis behaviours 39 to 42, recorded-apis behaviour 36), in `AgentQueue`
  (`agent.mjs`, `MAX_WRITE_ALLOWANCE`).
- A connection has at most 4 questions waiting (`QUEUE_LIMITS.perConnection`), so one `a`
  releases at most 3 waiting sends.
- The EU Consumer Rights Directive (2011/83/EU, Art. 8(2)) asks that the button that places an
  order be labelled with words meaning "order with obligation to pay"; its French and Spanish
  versions word it `commande avec obligation de paiement` and `pedido con obligación de pago`,
  the German `zahlungspflichtig bestellen`, already on the list.

## Design

1. **`a` on a form covers 50 sends (FC1),** as `m`'s write allowance is counted, because a grant
   can last hours and one `a` otherwise stood for every later send of that button, whatever
   text or personal details each carried. The count is of the sends the allowance runs without
   a question after the one `a` answered, the waiting ones it releases at once included
   (`FORM_ALLOWANCE_SENDS` in `agent.mjs`); after the last the allowance ends, so the next send
   asks as mcp-consequence K5's question does and offers `a` again, which starts a new count and
   never adds to one. A send admitted under the allowance counts even when it then fails, so
   the count is a bound. The allowance of a script-sent click (agent-typed-sends Y3) is the same
   allowance and is counted the same way. A token service's read cover (agent-apis behaviour 16)
   and a task's site (agent-task-sites T5) are not form sends and keep lasting for the grant;
   the queue tells a site's key by its `site:` prefix, which a form's key, a JSON array, never
   has. Rejected: a count per minute, because the grant's rates already pace the sends, and what
   a count bounds is how many sends one answer stands for; a smaller count, because a weekly
   shop of 40 lines whose basket form sends a postcode would then ask twice.
2. **More phrases of a purchase's last step (FC2).** The list of mcp-checkpoints C6 gains
   `place my order`, `purchase now`, `complete checkout`, `vahvista ostos`,
   `slutför beställning`, `slutför beställningen`, `bekräfta köpet`, `bekräfta beställningen`,
   `lägg beställning`, `lägg beställningen`, `skicka beställning`, `skicka beställningen`,
   `bestellung abschicken`, `bestellung absenden`, `kauf bestätigen`, `zahlung bestätigen`,
   `confirmer le paiement`, `obligation de paiement`, `confirmar compra`, `confirmar pago` and
   `obligación de pago`, because a checkout with a saved card sends on such a button with no
   card field on screen, and each adds a question only where a purchase is placed.
   `confirm and pay`, `order and pay`, `maksa nyt` and `tilaa ja maksa` already ask, through
   `pay` and `maksa`. Rejected: the words of a button that only leads to a checkout
   (`checkout`, `proceed to checkout`, `siirry kassalle`, `siirry maksamaan`, `till kassan`,
   `gå till kassan`, `zur Kasse`), because every shop has one on the way to paying, so each would
   add a question to every shop and name a payment where none is made, while the step that pays
   still asks; `passer la commande` and `finalizar pedido`, because French and Spanish shops
   also word their basket's way to the checkout so; and a button with a confirm or continue word
   on a page that shows a total, because basket, delivery and payment pages all show a total
   and a "Continue", which would add one or two questions to every shop with no answer that
   lets them pass. A checkout whose last button is worded otherwise is still not recognised
   (mcp-checkpoints' threat table); a missed phrase is added to the list for everyone.

## Security and privacy

FC1 narrows what one answer allows: at most 50 sends, where there was no bound but the grant's
end. FC2 only adds questions. Neither changes what a question shows or what a grant covers
otherwise; the rules are M28, M33 and M97 of [§12](../security/12-agents-mcp.md).

## Tests

- `agent-gate.test.ts`: `an allowance covers 50 sends, then the next asks again`,
  `a new grant starts without the old allowance or its count`,
  `a token service's read cover and a task's site are not counted as sends`.
- `agent-checkpoint.test.ts`: `the words of a purchase's last step are pay phrases`,
  `a button that only leads to a checkout is not a pay phrase`.
- `agent-prompt.test.ts`: `the allowance's notice and log outcome` (the notice's count).
- `browser_vimma_mcp_checkpoint.js`: `test_a_allows_that_button_on_that_site` (the notice).

## Docs and changelog

- `docs/guide.md`, "Checkpoints: sending a form and paying" and "What Vimma does not protect";
  `docs/limits.md`; the README's agent line; `docs/security/12-agents-mcp.md` M28, M33 and M97.
- `CHANGELOG.md`: written by release-please from the commit.

## Delivery

One pull request: `fix(mcp): the form allowance covers 50 sends, and more last-step pay
phrases ask`.

## Open questions

None.

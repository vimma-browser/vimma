// docs/specs/toolbar-toggle.md decision 11a: Firefox's permission prompts (doorhangers) from the
// keyboard. `y` runs the prompt's main action and `n` its secondary one, only once the prompt is
// armed; `Tab` moves focus into the prompt; nothing typed in a field ever answers it.
import { describe, test, expect } from "vitest";
import {
  barHint,
  barKey,
  dialogHint,
  dialogKey,
  doorhangerButtons,
  doorhangerHint,
  doorhangerKey,
  popupBarHint,
  popupBarKey,
} from "../src/keys/prompt-keys.mjs";

/** An open, armed prompt, focus in the page (normal mode), no key sequence under way. */
const base = { open: true, armed: true, inField: false, inPrompt: false, pending: false };

describe("doorhangerKey", () => {
  test("y allows and n blocks an armed prompt", () => {
    expect(doorhangerKey("y", base)).toEqual({ kind: "allow" });
    expect(doorhangerKey("n", base)).toEqual({ kind: "block" });
  });

  test("before the prompt is armed, y and n are swallowed and start the delay again", () => {
    expect(doorhangerKey("y", { ...base, armed: false })).toEqual({ kind: "wait" });
    expect(doorhangerKey("n", { ...base, armed: false })).toEqual({ kind: "wait" });
  });

  test("a held key never answers", () => {
    expect(doorhangerKey("y", { ...base, repeat: true })).toEqual({ kind: "wait" });
    expect(doorhangerKey("n", { ...base, repeat: true })).toEqual({ kind: "wait" });
  });

  test("only the lower-case letters answer", () => {
    for (const key of ["Y", "N", "shift+y", "ctrl+y", "alt+n", "enter", "space", "a"]) {
      expect(doorhangerKey(key, base)).toEqual({ kind: "pass" });
    }
  });

  test("Tab moves focus into the prompt; inside it, Tab is Firefox's", () => {
    expect(doorhangerKey("tab", base)).toEqual({ kind: "focus" });
    expect(doorhangerKey("tab", { ...base, armed: false })).toEqual({ kind: "focus" });
    expect(doorhangerKey("tab", { ...base, inPrompt: true })).toEqual({ kind: "pass" });
  });

  test("Esc is left to Firefox, whose prompt runs its own Esc action", () => {
    expect(doorhangerKey("esc", base)).toEqual({ kind: "pass" });
  });

  test("keys typed in a field never answer a prompt", () => {
    for (const key of ["y", "n", "tab"]) {
      expect(doorhangerKey(key, { ...base, inField: true })).toEqual({ kind: "pass" });
    }
  });

  test("with focus in the prompt, y and n answer it", () => {
    const inPrompt = { ...base, inField: true, inPrompt: true };
    expect(doorhangerKey("y", inPrompt)).toEqual({ kind: "allow" });
    expect(doorhangerKey("n", inPrompt)).toEqual({ kind: "block" });
  });

  test("keys typed in the prompt's own text field are the field's", () => {
    // The password prompt's username and password fields: a username with a y in it is typed,
    // and Tab is Firefox's, to the next field or the buttons.
    const field = { ...base, inField: true, inPrompt: true, promptField: true };
    for (const key of ["y", "n", "tab", "Y", "esc"]) {
      expect(doorhangerKey(key, field)).toEqual({ kind: "pass" });
    }
  });

  // Issue #868: the post-install notice ("<name> was added") has a checkbox, "Pin extension to
  // toolbar", that p toggles under the same guards as y.
  test("p toggles the prompt's checkbox, once armed, only where the prompt has one", () => {
    const pin = { ...base, toggle: true };
    expect(doorhangerKey("p", pin)).toEqual({ kind: "toggle" });
    expect(doorhangerKey("p", { ...pin, inField: true, inPrompt: true })).toEqual({
      kind: "toggle",
    });
    expect(doorhangerKey("p", { ...pin, armed: false })).toEqual({ kind: "wait" });
    expect(doorhangerKey("p", { ...pin, repeat: true })).toEqual({ kind: "wait" });
    expect(doorhangerKey("p", { ...pin, inField: true })).toEqual({ kind: "pass" });
    expect(doorhangerKey("p", { ...pin, pending: true })).toEqual({ kind: "pass" });
    expect(doorhangerKey("P", pin)).toEqual({ kind: "pass" });
    expect(doorhangerKey("p", base)).toEqual({ kind: "pass" });
  });

  test("a notice with no secondary button leaves n to Vimma", () => {
    expect(doorhangerKey("n", { ...base, secondary: false })).toEqual({ kind: "pass" });
    expect(doorhangerKey("n", { ...base, secondary: false, armed: false })).toEqual({
      kind: "pass",
    });
    expect(doorhangerKey("y", { ...base, secondary: false })).toEqual({ kind: "allow" });
  });

  // Issue #2106: Firefox gives the post-install notice no Esc of its own (its panel never takes
  // focus), so Esc presses its OK, once armed. In a page Vimma does not reach (an add-on's own
  // welcome page, which stays in insert), Esc is the only key that can: Vimma's Esc leaves no
  // field there, and y and p are the field's.
  test("Esc closes a notice without an Esc of its own, once armed", () => {
    const notice = { ...base, secondary: false, toggle: true, escCloses: true };
    expect(doorhangerKey("esc", notice)).toEqual({ kind: "close" });
    expect(doorhangerKey("esc", { ...notice, inField: true, inPrompt: true })).toEqual({
      kind: "close",
    });
    expect(doorhangerKey("esc", { ...notice, armed: false })).toEqual({ kind: "pass" });
    expect(doorhangerKey("esc", { ...notice, repeat: true })).toEqual({ kind: "pass" });
    expect(doorhangerKey("esc", { ...notice, pending: true })).toEqual({ kind: "pass" });
    expect(doorhangerKey("esc", { ...notice, listOpen: true })).toEqual({ kind: "pass" });
    // In a field Vimma reaches, Esc leaves the field first; the notice stays open.
    expect(doorhangerKey("esc", { ...notice, inField: true })).toEqual({ kind: "pass" });
    // In a page Vimma does not reach, Esc closes the notice; y and p stay the field's.
    const unreached = { ...notice, inField: true, unreached: true };
    expect(doorhangerKey("esc", unreached)).toEqual({ kind: "close" });
    // An input method's Esc cancels its composition.
    expect(doorhangerKey("esc", { ...unreached, composing: true })).toEqual({ kind: "pass" });
    expect(doorhangerKey("esc", { ...unreached, armed: false })).toEqual({ kind: "pass" });
    for (const key of ["y", "p", "tab"]) {
      expect(doorhangerKey(key, unreached)).toEqual({ kind: "pass" });
    }
    // A prompt Firefox answers on Esc itself keeps it.
    expect(doorhangerKey("esc", { ...base, unreached: true, inField: true })).toEqual({
      kind: "pass",
    });
  });

  test("no prompt open, or a key sequence under way: every key passes", () => {
    for (const key of ["y", "n", "tab"]) {
      expect(doorhangerKey(key, { ...base, open: false })).toEqual({ kind: "pass" });
      expect(doorhangerKey(key, { ...base, pending: true })).toEqual({ kind: "pass" });
    }
  });
});

describe("doorhangerHint", () => {
  test("names the prompt's own buttons", () => {
    expect(doorhangerHint({ main: "Allow", secondary: "Block" })).toBe(
      "y allow · n block · Tab buttons",
    );
    expect(doorhangerHint({ main: "Allow", secondary: "Don’t allow" })).toBe(
      "y allow · n don’t allow · Tab buttons",
    );
  });

  test("a prompt without a secondary button offers only y", () => {
    expect(doorhangerHint({ main: "OK", secondary: "" })).toBe("y ok · Tab buttons");
  });

  test("a prompt with a checkbox names p after the checkbox's label", () => {
    expect(doorhangerHint({ main: "OK", secondary: "", toggle: "Pin extension to toolbar" })).toBe(
      "y ok · p pin extension to toolbar · Tab buttons",
    );
    expect(
      doorhangerHint({ main: "OK", secondary: "", toggle: "Pin to toolbar", inField: true }),
    ).toBe("Esc, then y ok · p pin to toolbar");
  });

  test("in a page Vimma does not reach, a notice that Esc closes offers Esc alone", () => {
    expect(
      doorhangerHint({
        main: "OK",
        secondary: "",
        toggle: "Pin extension to toolbar",
        inField: true,
        escCloses: true,
        unreached: true,
      }),
    ).toBe("Esc ok");
    expect(
      doorhangerHint({ main: "OK", secondary: "", toggle: "Pin", inField: true, escCloses: true }),
    ).toBe("Esc, then y ok · p pin");
    expect(doorhangerHint({ main: "OK", secondary: "", escCloses: true, unreached: false })).toBe(
      "y ok · Tab buttons",
    );
  });

  test("Esc alone needs both a notice Esc closes and a main button with a label", () => {
    // Unreached alone keeps y: Esc closing the notice is never assumed.
    expect(doorhangerHint({ main: "OK", secondary: "", unreached: true })).toBe(
      "y ok · Tab buttons",
    );
    expect(
      doorhangerHint({ main: "  ", secondary: "Block", escCloses: true, unreached: true }),
    ).toBe("n block · Tab buttons");
  });

  test("with focus in a field outside the prompt, it says to leave the field first", () => {
    expect(doorhangerHint({ main: "Save", secondary: "Not now", inField: true })).toBe(
      "Esc, then y save · n not now",
    );
    expect(doorhangerHint({ main: "Save", secondary: "Not now", inField: false })).toBe(
      "y save · n not now · Tab buttons",
    );
  });

  test("labels are trimmed and kept short", () => {
    const long = "Allow this site to do something with a very long label indeed";
    const hint = doorhangerHint({ main: `  ${long} `, secondary: "Block" });
    expect(hint.startsWith("y allow this site")).toBe(true);
    expect(hint).toContain("…");
    expect(hint.split(" · ")[0]?.length).toBeLessThanOrEqual(26);
  });
});

// docs/specs/webauthn-prompts.md: which button y and n press. `n` is the button Esc runs, and `y`
// the other one, so that in a passkey prompt, whose main button is Cancel, `y` never cancels.
describe("doorhangerButtons", () => {
  test("a permission prompt: y the main button, n the secondary one", () => {
    expect(
      doorhangerButtons({
        popupid: "geolocation",
        escAction: "secondarybuttoncommand",
        secondary: true,
      }),
    ).toEqual({ yes: "main", no: "secondary" });
    expect(doorhangerButtons({ popupid: "addon-installed", secondary: false })).toEqual({
      yes: "main",
      no: null,
    });
  });

  test("a prompt whose Esc runs its main button: n the main button, y the secondary one", () => {
    // Choosing a passkey: Cancel is the main button, the first passkey the secondary one.
    expect(
      doorhangerButtons({
        popupid: "webauthn-prompt-select-sign-result",
        escAction: "buttoncommand",
        secondary: true,
      }),
    ).toEqual({ yes: "secondary", no: "main" });
    // Touch your security key: Cancel alone.
    expect(
      doorhangerButtons({
        popupid: "webauthn-prompt-presence",
        escAction: "buttoncommand",
        secondary: false,
      }),
    ).toEqual({ yes: null, no: "main" });
  });

  test("a passkey notice with only Cancel: n cancels, y has no button", () => {
    for (const id of ["selectDevice", "deviceBlocked", "pinNotSet", "uvInvalid"]) {
      expect(
        doorhangerButtons({
          popupid: `webauthn-prompt-${id}`,
          escAction: "secondarybuttoncommand",
          secondary: false,
        }),
      ).toEqual({ yes: null, no: "main" });
    }
  });

  test("passkey prompts with two answers keep y main and n secondary", () => {
    for (const id of ["register-direct", "related-origin-request"]) {
      expect(
        doorhangerButtons({
          popupid: `webauthn-prompt-${id}`,
          escAction: "secondarybuttoncommand",
          secondary: true,
        }),
      ).toEqual({ yes: "main", no: "secondary" });
    }
  });
});

describe("doorhangerKey with the prompt's list open", () => {
  test("y and n are the list's: they neither answer nor are swallowed", () => {
    const listOpen = { ...base, inPrompt: true, listOpen: true };
    expect(doorhangerKey("y", listOpen)).toEqual({ kind: "pass" });
    expect(doorhangerKey("n", listOpen)).toEqual({ kind: "pass" });
    expect(doorhangerKey("y", { ...listOpen, armed: false })).toEqual({ kind: "pass" });
  });
});

describe("doorhangerHint for passkey prompts", () => {
  test("a prompt with no button for y names only n", () => {
    expect(doorhangerHint({ main: "", secondary: "Cancel" })).toBe("n cancel · Tab buttons");
    expect(doorhangerHint({ main: "", secondary: "Cancel", inField: true })).toBe(
      "Esc, then n cancel",
    );
  });

  test("a prompt with more answers in a list says how to reach them", () => {
    expect(doorhangerHint({ main: "alice", secondary: "Cancel", more: true })).toBe(
      "y alice · n cancel · Tab, ↓ more",
    );
  });
});

// docs/specs/popup-blocked.md: Firefox's pop-up blocked bar takes the same keys, with the same
// guards: `y` allows the site, `n` blocks it, `Esc` closes the bar; never from a field.
describe("popupBarKey", () => {
  const bar = { open: true, armed: true, inField: false, pending: false };

  test("y allows, n blocks and Esc closes an armed bar", () => {
    expect(popupBarKey("y", bar)).toEqual({ kind: "allow" });
    expect(popupBarKey("n", bar)).toEqual({ kind: "block" });
    expect(popupBarKey("esc", bar)).toEqual({ kind: "close" });
  });

  test("before the bar is armed, y and n are swallowed and Esc stays the page's", () => {
    expect(popupBarKey("y", { ...bar, armed: false })).toEqual({ kind: "wait" });
    expect(popupBarKey("n", { ...bar, armed: false })).toEqual({ kind: "wait" });
    expect(popupBarKey("esc", { ...bar, armed: false })).toEqual({ kind: "pass" });
  });

  test("a held key never answers", () => {
    expect(popupBarKey("y", { ...bar, repeat: true })).toEqual({ kind: "wait" });
    expect(popupBarKey("esc", { ...bar, repeat: true })).toEqual({ kind: "pass" });
  });

  test("keys typed in a field, during a key sequence or with no bar are not the bar's", () => {
    for (const s of [
      { ...bar, inField: true },
      { ...bar, pending: true },
      { ...bar, open: false },
    ]) {
      for (const key of ["y", "n", "esc"]) expect(popupBarKey(key, s)).toEqual({ kind: "pass" });
    }
  });

  test("Tab never moves focus onto the bar, and other keys pass", () => {
    for (const key of ["tab", "Y", "shift+y", "ctrl+n", "enter", "j"]) {
      expect(popupBarKey(key, bar)).toEqual({ kind: "pass" });
    }
  });

  test("a locked dom.disable_open_during_load leaves y and n alone; Esc still closes", () => {
    const locked = { ...bar, locked: true };
    expect(popupBarKey("y", locked)).toEqual({ kind: "pass" });
    expect(popupBarKey("n", locked)).toEqual({ kind: "pass" });
    expect(popupBarKey("esc", locked)).toEqual({ kind: "close" });
  });

  test("in the agent workspace nothing answers the bar", () => {
    for (const key of ["y", "n", "esc"]) {
      expect(popupBarKey(key, { ...bar, agent: true })).toEqual({ kind: "pass" });
    }
  });
});

describe("popupBarHint", () => {
  test("the permission prompt's line, with Esc to close", () => {
    expect(popupBarHint({})).toBe("y allow · n block · Esc close");
  });

  test("from a field (or hint, copy and element mode) it starts with the way out", () => {
    expect(popupBarHint({ inField: true })).toBe("Esc, then y allow · n block");
  });

  test("with the pop-up pref locked, only the way to close is named", () => {
    expect(popupBarHint({ locked: true })).toBe("Esc close");
    expect(popupBarHint({ inField: true, locked: true })).toBe("Esc, then Esc close");
  });
});

// docs/specs/notification-bars.md: Firefox's other notification bars over a page (the private
// window's "Site looks broken? Reload", a crashed plugin's, a blocked redirect's) take Tab, which
// moves focus onto their buttons, and Esc, which closes them, with the pop-up bar's guards.
describe("barKey", () => {
  const bar = { open: true, armed: true, inField: false, pending: false, buttons: true };
  const closable = { ...bar, dismissable: true };

  test("Tab moves focus onto an armed bar's buttons, and Esc closes it", () => {
    expect(barKey("tab", closable)).toEqual({ kind: "focus" });
    expect(barKey("esc", closable)).toEqual({ kind: "close" });
  });

  test("before the bar is armed, or held down, Tab and Esc stay the page's", () => {
    for (const s of [
      { ...closable, armed: false },
      { ...closable, repeat: true },
    ]) {
      for (const key of ["tab", "esc"]) expect(barKey(key, s)).toEqual({ kind: "pass" });
    }
  });

  test("keys typed in a field, during a key sequence, with no bar or in the agent workspace pass", () => {
    for (const s of [
      { ...closable, inField: true },
      { ...closable, pending: true },
      { ...closable, open: false },
      { ...closable, agent: true },
    ]) {
      for (const key of ["tab", "esc"]) expect(barKey(key, s)).toEqual({ kind: "pass" });
    }
  });

  test("Esc leaves a bar without a close button alone; Tab still reaches its buttons", () => {
    expect(barKey("esc", bar)).toEqual({ kind: "pass" });
    expect(barKey("tab", bar)).toEqual({ kind: "focus" });
  });

  test("a bar with neither buttons nor a close button takes no key", () => {
    const bare = { ...bar, buttons: false };
    for (const key of ["tab", "esc"]) expect(barKey(key, bare)).toEqual({ kind: "pass" });
  });

  test("Tab reaches the close button of a bar with no other button", () => {
    expect(barKey("tab", { ...closable, buttons: false })).toEqual({ kind: "focus" });
  });

  test("with focus on the bar, Esc closes it and Firefox keeps Tab, Enter and Space", () => {
    const inBar = { ...closable, inField: true, inBar: true };
    expect(barKey("esc", inBar)).toEqual({ kind: "close" });
    for (const key of ["tab", "shift+tab", "enter", "space"]) {
      expect(barKey(key, inBar)).toEqual({ kind: "pass" });
    }
    expect(barKey("esc", { ...bar, inField: true, inBar: true })).toEqual({ kind: "pass" });
  });

  // macOS Firefox leaves Enter on a focused XUL button to the window's default button
  // (XULButtonElement::PostHandleEvent), so Vimma presses the bar's button itself.
  test("Enter presses the bar button that has focus, on every platform", () => {
    const onButton = { ...closable, inField: true, inBar: true, onButton: true };
    expect(barKey("enter", onButton)).toEqual({ kind: "press" });
    expect(barKey("enter", { ...onButton, dismissable: false })).toEqual({ kind: "press" });
    for (const key of ["space", "tab", "shift+tab", "y"]) {
      expect(barKey(key, onButton)).toEqual({ kind: "pass" });
    }
  });

  test("Enter is Firefox's on the close button, held down, mid-sequence or in the agent workspace", () => {
    const onButton = { ...closable, inField: true, inBar: true, onButton: true };
    for (const s of [
      { ...onButton, onButton: false },
      { ...onButton, repeat: true },
      { ...onButton, pending: true },
      { ...onButton, agent: true },
    ]) {
      expect(barKey("enter", s)).toEqual({ kind: "pass" });
    }
  });

  test("in the agent workspace Esc leaves the bar alone with focus on it too", () => {
    const inBar = { ...closable, inField: true, inBar: true, agent: true };
    expect(barKey("esc", inBar)).toEqual({ kind: "pass" });
  });

  test("other keys pass: y and n stay the page's", () => {
    for (const key of ["shift+tab", "y", "n", "enter", "space", "j"]) {
      expect(barKey(key, closable)).toEqual({ kind: "pass" });
    }
  });
});

describe("barHint", () => {
  test("names Tab for the buttons and Esc to close", () => {
    expect(barHint({ dismissable: true })).toBe("Tab buttons · Esc close");
  });

  test("a bar without a close button names only Tab", () => {
    expect(barHint({})).toBe("Tab buttons");
  });

  test("from a field (or hint, copy and element mode) it starts with the way out", () => {
    expect(barHint({ dismissable: true, inField: true })).toBe("Esc, then Tab buttons");
  });

  test("with focus on the bar it names Firefox's Enter and the way to close", () => {
    expect(barHint({ dismissable: true, inField: true, inBar: true })).toBe(
      "Enter press · Esc close",
    );
    expect(barHint({ inField: true, inBar: true })).toBe("Enter press");
  });
});

// docs/specs/firefox-dialogs.md: Firefox's dialogs over a tab or over the window (a page's alert,
// confirm and prompt, "Leave page?", a sign-in) take the same keys: `y` the main button, `n` the
// button Esc runs (the safe choice), once the dialog is armed, never from its text fields.
describe("dialogKey", () => {
  /** An armed two-button dialog, focus on its buttons. */
  const dialog = { armed: true, inField: false, pending: false, accept: true, cancel: true };

  test("y runs the main button and n the cancel button of an armed dialog", () => {
    expect(dialogKey("y", dialog)).toEqual({ kind: "accept" });
    expect(dialogKey("n", dialog)).toEqual({ kind: "cancel" });
  });

  test("before it is armed, or held down, y and n wait", () => {
    for (const s of [
      { ...dialog, armed: false },
      { ...dialog, repeat: true },
    ]) {
      expect(dialogKey("y", s)).toEqual({ kind: "wait" });
      expect(dialogKey("n", s)).toEqual({ kind: "wait" });
    }
  });

  test("typing in the dialog's own fields is never an answer", () => {
    for (const key of ["y", "n"]) {
      expect(dialogKey(key, { ...dialog, inField: true })).toEqual({ kind: "pass" });
    }
  });

  test("an alert has no cancel button: n is not its key", () => {
    const alert = { ...dialog, cancel: false };
    expect(dialogKey("y", alert)).toEqual({ kind: "accept" });
    expect(dialogKey("n", alert)).toEqual({ kind: "pass" });
  });

  test("Esc, Enter, Tab and the rest stay Firefox's; a key sequence passes", () => {
    for (const key of ["esc", "enter", "tab", "Y", "shift+y", "ctrl+n", "j"]) {
      expect(dialogKey(key, dialog)).toEqual({ kind: "pass" });
    }
    expect(dialogKey("y", { ...dialog, pending: true })).toEqual({ kind: "pass" });
  });
});

describe("dialogHint", () => {
  test("named after the dialog's own buttons", () => {
    expect(dialogHint({ accept: "Leave page", cancel: "Stay on page" })).toBe(
      "y leave page · n stay on page",
    );
    expect(dialogHint({ accept: "OK", cancel: "" })).toBe("y ok");
  });

  test("with a text field the letters type: Enter and Esc answer", () => {
    expect(dialogHint({ accept: "OK", cancel: "Cancel", field: true })).toBe(
      "Enter ok · Esc cancel",
    );
  });
});

describe("hint labels", () => {
  test("a label's runs of white space become one space", () => {
    expect(doorhangerHint({ main: "Allow \n  now", secondary: "Block" })).toBe(
      "y allow now · n block · Tab buttons",
    );
  });

  test("a blank main, secondary or checkbox label names no key", () => {
    expect(doorhangerHint({ main: "OK", secondary: "  ", toggle: " " })).toBe("y ok · Tab buttons");
    expect(doorhangerHint({ main: "  ", secondary: "Block" })).toBe("n block · Tab buttons");
    expect(dialogHint({ accept: "OK", cancel: "  " })).toBe("y ok");
  });
});
